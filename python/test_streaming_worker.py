"""Unit tests for the local streaming ASR worker (stdlib only, no model download or network)."""
import io
import json
import os
import socket
import struct
import sys
import unittest
from pathlib import Path
from types import SimpleNamespace

sys.path.insert(0, str(Path(__file__).resolve().parent))
from streaming_worker import (  # noqa: E402
    ALLOWED_ENGINES,
    MAX_TRACKED_FINALS,
    MoonshineStreamSession,
    block_network,
    load_bounded,
    pcm16_to_float_and_rms,
    serve_frames,
)


def make_pcm_chunk(ms=100, amplitude=0):
    count = int(16 * ms)
    return struct.pack(f"<{count}h", *([amplitude] * count))


def pack_frame(kind, payload=b""):
    return kind.encode("latin1") + struct.pack("<I", len(payload)) + payload


class FakeTranscriber:
    """Deterministic in-memory stand-in for moonshine_voice.transcriber.Transcriber."""

    def __init__(self, script=None):
        self.listeners = []
        self.starts = 0
        self.stops = 0
        self.closes = 0
        self.chunks_fed = 0
        self.script = script or {}

    def remove_all_listeners(self):
        self.listeners.clear()

    def add_listener(self, listener):
        self.listeners.append(listener)

    def start(self):
        self.starts += 1

    def stop(self):
        self.stops += 1
        on_stop = self.script.get("on_stop")
        if callable(on_stop):
            on_stop(self)

    def close(self):
        self.closes += 1

    def emit_event(self, method, line_id, text=""):
        ev = SimpleNamespace(line=SimpleNamespace(line_id=line_id, text=text))
        for listener in list(self.listeners):
            fn = getattr(listener, method, None)
            if fn:
                fn(ev)

    def add_audio(self, samples, sample_rate):
        assert sample_rate == 16000
        self.chunks_fed += 1
        cb = self.script.get(self.chunks_fed)
        if callable(cb):
            cb(self)


class StreamingWorkerTests(unittest.TestCase):
    def test_pcm_conversion_and_validation(self):
        silence, rms_sil = pcm16_to_float_and_rms(make_pcm_chunk(100, 0))
        self.assertEqual(len(silence), 1600)
        self.assertAlmostEqual(rms_sil, 0.0, places=6)

        loud, rms_loud = pcm16_to_float_and_rms(make_pcm_chunk(100, 16384))
        self.assertEqual(len(loud), 1600)
        self.assertAlmostEqual(rms_loud, 0.5, places=3)

        with self.assertRaises(ValueError):
            pcm16_to_float_and_rms(b"")
        with self.assertRaises(ValueError):
            pcm16_to_float_and_rms(b"\x00\x01\x02")

    def test_reset_policy_waits_for_completed_line_and_silence_without_splitting_in_flight(self):
        events = []
        fake = FakeTranscriber({
            1: lambda t: (
                t.emit_event("on_line_started", 1, ""),
                t.emit_event("on_line_text_changed", 1, "What is"),
            ),
            2: lambda t: t.emit_event("on_line_completed", 1, "What is dependency injection?"),
            # Chunk 14 starts a NEW line right before a 1s pause -> must NOT reset while line 2 is in flight!
            14: lambda t: (
                t.emit_event("on_line_started", 2, ""),
                t.emit_event("on_line_text_changed", 2, "In Angular,"),
            ),
            26: lambda t: t.emit_event("on_line_completed", 2, "In Angular, how do you prevent memory leaks?"),
        })
        session = MoonshineStreamSession(fake, events.append, reset_silence_ms=1000.0)
        session.begin("s1", "en")
        self.assertEqual(fake.starts, 1)

        # Speech chunks 1..2 -> line 1 completes
        session.feed_pcm16(make_pcm_chunk(100, 4000))
        session.feed_pcm16(make_pcm_chunk(100, 4000))
        self.assertEqual(session.resets, 0)

        # 900 ms of silence (chunks 3..11) -> below 1000 ms threshold, no reset yet
        for _ in range(9):
            session.feed_pcm16(make_pcm_chunk(100, 0))
        self.assertEqual(session.resets, 0)

        # 10th silence chunk (chunk 12, 1000 ms silence after completed line 1) -> reset triggers!
        session.feed_pcm16(make_pcm_chunk(100, 0))
        self.assertEqual(session.resets, 1)
        self.assertEqual(session.gen, 1)
        self.assertEqual(fake.stops, 1)
        self.assertEqual(fake.starts, 2)

        # Another silence chunk (chunk 13) with no newly completed line -> no redundant reset
        session.feed_pcm16(make_pcm_chunk(100, 0))
        self.assertEqual(session.resets, 1)

        # Chunk 14 starts line 2 (in-flight), followed by 1100 ms of silence (chunks 15..25):
        # Must NOT reset while line 2 is active/in-flight!
        session.feed_pcm16(make_pcm_chunk(100, 4000))
        for _ in range(11):
            session.feed_pcm16(make_pcm_chunk(100, 0))
        self.assertEqual(session.resets, 1, "must never reset while a line is still in flight")

        # Chunk 26 completes line 2; then 1000 ms silence resets cleanly to gen=2
        session.feed_pcm16(make_pcm_chunk(100, 4000))
        for _ in range(10):
            session.feed_pcm16(make_pcm_chunk(100, 0))
        self.assertEqual(session.resets, 2)
        self.assertEqual(session.gen, 2)

        finals = [e for e in events if e["ev"] == "final"]
        self.assertEqual(len(finals), 2)
        self.assertEqual(finals[0]["line"], "0:1")
        self.assertEqual(finals[0]["text"], "What is dependency injection?")
        self.assertEqual(finals[1]["line"], "1:2")
        self.assertEqual(finals[1]["text"], "In Angular, how do you prevent memory leaks?")

        session.end()
        session.close()
        self.assertEqual(fake.closes, 1)

    def test_duplicate_final_for_same_generation_and_line_is_deduplicated(self):
        events = []
        fake = FakeTranscriber({
            1: lambda t: (
                t.emit_event("on_line_completed", 7, "What is CQRS?"),
                t.emit_event("on_line_completed", 7, "What is CQRS?"),
            ),
        })
        session = MoonshineStreamSession(fake, events.append)
        session.begin("dup", "en")
        session.feed_pcm16(make_pcm_chunk(100, 5000))
        finals = [e for e in events if e["ev"] == "final"]
        self.assertEqual(len(finals), 1)
        self.assertEqual(finals[0]["text"], "What is CQRS?")

    def test_frame_protocol_begin_audio_end_quit_and_language_guard(self):
        events = []
        fake = FakeTranscriber({
            1: lambda t: t.emit_event("on_line_text_changed", 1, "How does"),
            2: lambda t: t.emit_event("on_line_completed", 1, "How does GC work?"),
        })
        session = MoonshineStreamSession(fake, events.append)
        frames = b"".join([
            pack_frame("B", json.dumps({"streamId": "pt-1", "language": "pt"}).encode("utf-8")),
            pack_frame("B", json.dumps({"streamId": "en-1", "language": "en"}).encode("utf-8")),
            pack_frame("A", make_pcm_chunk(100, 5000)),
            pack_frame("A", make_pcm_chunk(100, 5000)),
            pack_frame("E"),
            pack_frame("Q"),
        ])
        rc = serve_frames(io.BytesIO(frames), session, events.append)
        self.assertEqual(rc, 0)
        self.assertEqual(events[0]["ev"], "error")
        self.assertEqual(events[0]["code"], "unsupported_language")
        self.assertTrue(any(e["ev"] == "partial" and e["text"] == "How does" for e in events))
        self.assertTrue(any(e["ev"] == "final" and e["text"] == "How does GC work?" for e in events))
        self.assertTrue(any(e["ev"] == "ended" and e["streamId"] == "en-1" for e in events))
        self.assertEqual(fake.closes, 1)

    def test_oversized_frame_is_rejected_cleanly(self):
        events = []
        fake = FakeTranscriber()
        session = MoonshineStreamSession(fake, events.append)
        bad = b"A" + struct.pack("<I", 2 * 1024 * 1024)
        rc = serve_frames(io.BytesIO(bad), session, events.append)
        self.assertEqual(rc, 2)
        self.assertEqual(events[0]["ev"], "error")
        self.assertEqual(events[0]["code"], "frame_too_large")
        self.assertEqual(fake.closes, 1)

    def test_allowed_engines_are_restricted_to_moonshine_small_and_tiny(self):
        self.assertEqual(set(ALLOWED_ENGINES.keys()), {"moonshine-small", "moonshine-tiny"})


class StreamingRobustnessTests(unittest.TestCase):
    def _session(self, fake, events, **kw):
        session = MoonshineStreamSession(fake, events.append, **kw)
        session.begin("s", "en")
        return session

    def test_forced_reset_after_max_gen_under_continuous_noise(self):
        # Loud continuous input never goes quiet and never completes a line -> only max_gen can reset.
        events = []
        fake = FakeTranscriber()
        session = self._session(fake, events, max_gen_ms=1000.0, reset_silence_ms=1000.0)
        for _ in range(9):
            session.feed_pcm16(make_pcm_chunk(100, 8000))
        self.assertEqual(session.resets, 0)
        session.feed_pcm16(make_pcm_chunk(100, 8000))
        self.assertEqual(session.resets, 1)
        resets = [e for e in events if e["ev"] == "reset"]
        self.assertEqual([r["reason"] for r in resets], ["max_gen"])
        self.assertEqual(resets[0]["gen"], 1)
        self.assertEqual(fake.starts, 2)
        for _ in range(10):  # the per-generation counter restarts
            session.feed_pcm16(make_pcm_chunk(100, 8000))
        self.assertEqual(session.resets, 2)

    def test_forced_reset_never_splits_a_line_in_flight(self):
        events = []
        fake = FakeTranscriber({1: lambda t: t.emit_event("on_line_started", 1, "")})
        session = self._session(fake, events, max_gen_ms=500.0, max_line_ms=60000.0)
        for _ in range(12):
            session.feed_pcm16(make_pcm_chunk(100, 8000))
        self.assertEqual(session.resets, 0, "an open line must never be reset mid-speech")
        fake.emit_event("on_line_completed", 1, "Done speaking.")
        session.feed_pcm16(make_pcm_chunk(100, 8000))
        self.assertEqual(session.resets, 1)
        self.assertEqual([e["reason"] for e in events if e["ev"] == "reset"], ["max_gen"])

    def test_slowdown_reset_when_processing_falls_behind_real_time(self):
        events = []
        clock = {"now": 0.0}

        class SlowTranscriber(FakeTranscriber):
            def add_audio(self, samples, sample_rate):
                clock["now"] += 0.08  # 80 ms of processing per 100 ms chunk -> ratio 0.8 (> 0.6)
                super().add_audio(samples, sample_rate)

        import streaming_worker as sw
        real = sw.time.perf_counter
        sw.time.perf_counter = lambda: clock["now"]
        try:
            session = self._session(SlowTranscriber(), events, max_gen_ms=300000.0, reset_silence_ms=5000.0)
            for _ in range(9):
                session.feed_pcm16(make_pcm_chunk(100, 8000))
            self.assertEqual(session.resets, 0, "needs a full moving-average window first")
            session.feed_pcm16(make_pcm_chunk(100, 8000))
        finally:
            sw.time.perf_counter = real
        self.assertEqual(session.resets, 1)
        self.assertEqual([e["reason"] for e in events if e["ev"] == "reset"], ["slowdown"])

    def test_fast_processing_never_triggers_slowdown_reset(self):
        events = []
        session = self._session(FakeTranscriber(), events, max_gen_ms=300000.0, reset_silence_ms=5000.0)
        for _ in range(40):
            session.feed_pcm16(make_pcm_chunk(100, 8000))
        self.assertEqual(session.resets, 0)

    def test_silence_reset_reports_reason_silence(self):
        events = []
        fake = FakeTranscriber({1: lambda t: t.emit_event("on_line_completed", 1, "Hello there.")})
        session = self._session(fake, events, reset_silence_ms=500.0)
        session.feed_pcm16(make_pcm_chunk(100, 8000))
        for _ in range(5):
            session.feed_pcm16(make_pcm_chunk(100, 0))
        self.assertEqual([e["reason"] for e in events if e["ev"] == "reset"], ["silence"])

    def test_stuck_line_emits_typed_recoverable_error_and_ends_stream(self):
        events = []
        fake = FakeTranscriber({1: lambda t: t.emit_event("on_line_started", 1, "")})
        session = self._session(fake, events, max_gen_ms=300000.0, max_line_ms=1000.0)
        for _ in range(12):
            session.feed_pcm16(make_pcm_chunk(100, 8000))
            if not session.active:
                break
        errors = [e for e in events if e["ev"] == "error"]
        self.assertEqual([e["code"] for e in errors], ["stream_stalled"])
        self.assertFalse(session.active)
        self.assertFalse([e for e in events if e["ev"] == "ended"], "the error is the terminal signal")
        self.assertEqual(fake.chunks_fed, 10, "stops feeding exactly when the line exceeded the cap")

    def test_stale_partial_after_final_is_not_emitted_and_sets_stay_bounded(self):
        events = []
        fake = FakeTranscriber({
            1: lambda t: (
                t.emit_event("on_line_started", 1, ""),
                t.emit_event("on_line_completed", 1, "Final text."),
                t.emit_event("on_line_text_changed", 1, "Final text. late"),
                t.emit_event("on_line_completed", 1, "Final text. dup"),
            ),
        })
        session = self._session(fake, events)
        session.feed_pcm16(make_pcm_chunk(100, 8000))
        kinds = [(e["ev"], e["text"]) for e in events if e["ev"] in ("partial", "final")]
        self.assertEqual(kinds, [("final", "Final text.")])
        self.assertNotIn(1, session.active_lines, "a late partial must not re-open the finished line")

        for i in range(MAX_TRACKED_FINALS + 50):
            fake.emit_event("on_line_completed", 1000 + i, f"t{i}")
        self.assertLessEqual(len(session.emitted_finals), MAX_TRACKED_FINALS)

    def test_begin_resets_per_stream_counters(self):
        events = []
        session = self._session(FakeTranscriber(), events, max_gen_ms=1000.0)
        for _ in range(10):
            session.feed_pcm16(make_pcm_chunk(100, 8000))
        self.assertEqual(session.resets, 1)
        session.begin("s2", "en")
        self.assertEqual(
            (session.gen_audio_ms, session.line_open_ms, session.resets, len(session.recent_ratio)),
            (0.0, 0.0, 0, 0),
        )

    def test_load_bounded_cancels_watchdog_and_restores_socket_timeout(self):
        class FakeTimer:
            def __init__(self, timeout, fn):
                self.timeout, self.fn, self.daemon = timeout, fn, False
                self.started = self.cancelled = False

            def start(self):
                self.started = True

            def cancel(self):
                self.cancelled = True

        timers = []

        def factory(timeout, fn):
            timers.append(FakeTimer(timeout, fn))
            return timers[-1]

        before = socket.getdefaulttimeout()
        calls = []
        result = load_bounded(lambda: calls.append("loaded") or "model", 42.0, lambda: calls.append("timeout"), timer_factory=factory)
        self.assertEqual(result, "model")
        self.assertEqual(calls, ["loaded"])
        self.assertTrue(timers[0].started and timers[0].cancelled and timers[0].daemon)
        self.assertEqual(timers[0].timeout, 42.0)
        self.assertEqual(socket.getdefaulttimeout(), before)

        def boom():
            raise RuntimeError("load failed")

        with self.assertRaises(RuntimeError):
            load_bounded(boom, 10.0, lambda: None, timer_factory=factory)
        self.assertTrue(timers[1].cancelled, "watchdog is cancelled even when the load raises")
        self.assertEqual(socket.getdefaulttimeout(), before)

    def test_offline_mode_blocks_network_access(self):
        saved_connect, saved_ex, saved_gai = socket.socket.connect, socket.socket.connect_ex, socket.getaddrinfo
        saved_env = dict(os.environ)
        try:
            block_network()
            with self.assertRaises(OSError):
                socket.getaddrinfo("example.com", 443)
            probe = socket.socket()
            try:
                with self.assertRaises(OSError):
                    probe.connect(("127.0.0.1", 9))
            finally:
                probe.close()
            self.assertEqual(os.environ.get("HF_HUB_OFFLINE"), "1")
        finally:
            socket.socket.connect, socket.socket.connect_ex, socket.getaddrinfo = saved_connect, saved_ex, saved_gai
            for key in ("HF_HUB_OFFLINE", "TRANSFORMERS_OFFLINE", "HF_DATASETS_OFFLINE"):
                if key not in saved_env:
                    os.environ.pop(key, None)


if __name__ == "__main__":
    unittest.main()
