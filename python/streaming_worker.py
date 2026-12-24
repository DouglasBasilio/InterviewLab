"""Persistent local streaming-ASR worker using Moonshine Voice (feature-flagged).

stdin  (binary frames):  <type:1 byte><length:uint32 LE><payload>
    'B' begin stream   payload = JSON {"streamId": str, "language": "en"}
    'A' audio          payload = PCM int16 LE, mono, 16 kHz (typically 100 ms = 3200 bytes)
    'E' end stream     payload empty -> flush engine, emit final for any open line, emit ended
    'Q' quit           payload empty -> close engine and exit 0

stdout (JSON lines):
    {"ev":"ready","engine":...,"loadSeconds":...,"tuning":...}
    {"ev":"partial"|"final","streamId","line","text","audioMs","wallMs"}
    {"ev":"progress","streamId","audioMs","chunkMs","wallMs"}
    {"ev":"reset","streamId","gen","resetMs","audioMs","wallMs"}
    {"ev":"ended","streamId","wallMs"}
    {"ev":"error","code","message","wallMs"}

All audio processing stays 100% local. No raw audio or transcripts are logged.
"""
from array import array
import json
import math
import os
import socket
import struct
import sys
import threading
import time
from collections import deque

os.environ.setdefault("OMP_WAIT_POLICY", "PASSIVE")

try:
    import numpy as _np
except ImportError:  # pragma: no cover - stdlib fallback for minimal test environments
    _np = None

try:
    from transcriber import tune_worker_process
except ImportError:  # pragma: no cover - fallback when executed via package import
    sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
    from transcriber import tune_worker_process

ALLOWED_ENGINES = {
    "moonshine-small": "small",
    "moonshine-tiny": "tiny",
}
SAMPLE_RATE = 16000
MAX_FRAME_BYTES = 1 << 20  # 1 MiB safety limit per binary frame
DEFAULT_UPDATE_INTERVAL = 0.3
DEFAULT_RESET_SILENCE_MS = 1000.0
DEFAULT_VOICE_RMS = 0.012
PROGRESS_INTERVAL_MS = 500.0
SLOW_CHUNK_MS = 150.0
# Bounds for long-running streams (noisy calls, thermal throttling, stuck lines).
DEFAULT_MAX_GEN_MS = 30000.0       # force a reset when a generation exceeds this much audio and no line is active
DEFAULT_MAX_LINE_MS = 45000.0      # a single line open this long is treated as a stalled engine (typed recoverable error)
SLOWDOWN_WINDOW = 10               # chunks in the moving average of processing time
SLOWDOWN_RATIO = 0.6               # avg processing time / chunk audio duration that counts as "falling behind"
MAX_TRACKED_FINALS = 1024          # hard cap for per-generation dedupe state
DEFAULT_LOAD_TIMEOUT_S = 120.0


def clamp_float(raw, default, lo, hi):
    try:
        val = float(raw)
    except (TypeError, ValueError):
        return default
    if not math.isfinite(val):
        return default
    return max(lo, min(hi, val))


def pcm16_to_float_and_rms(payload):
    """Convert mono 16-bit little-endian PCM bytes to float32 list [-1, 1] and RMS."""
    if not payload or (len(payload) % 2) != 0:
        raise ValueError("PCM payload must be non-empty with an even byte length.")
    if _np is not None:
        samples = _np.frombuffer(payload, dtype="<i2").astype(_np.float32) / 32768.0
        rms = float(_np.sqrt(_np.mean(samples * samples)))
        return samples.tolist(), rms
    arr = array("h")
    arr.frombytes(payload)
    if sys.byteorder != "little":
        arr.byteswap()
    scale = 1.0 / 32768.0
    out = [s * scale for s in arr]
    sq = sum(v * v for v in out)
    rms = math.sqrt(sq / len(out)) if out else 0.0
    return out, rms


def read_exact(stream, count):
    buf = b""
    while len(buf) < count:
        chunk = stream.read(count - len(buf))
        if not chunk:
            return None
        buf += chunk
    return buf


class MoonshineStreamSession:
    """Manages stream lifecycle, safe resets, deduplication, and progress reporting around a Transcriber."""

    def __init__(
        self,
        transcriber,
        emit_fn,
        listener_base=object,
        reset_silence_ms=DEFAULT_RESET_SILENCE_MS,
        voice_rms=DEFAULT_VOICE_RMS,
        progress_interval_ms=PROGRESS_INTERVAL_MS,
        max_gen_ms=DEFAULT_MAX_GEN_MS,
        max_line_ms=DEFAULT_MAX_LINE_MS,
    ):
        self.max_gen_ms = float(max_gen_ms)
        self.max_line_ms = float(max_line_ms)
        self.gen_audio_ms = 0.0
        self.line_open_ms = 0.0
        self.recent_ratio = deque(maxlen=SLOWDOWN_WINDOW)
        self.t = transcriber
        self.emit = emit_fn
        self.listener_base = listener_base
        self.reset_silence_ms = float(reset_silence_ms)
        self.voice_rms = float(voice_rms)
        self.progress_interval_ms = float(progress_interval_ms)

        self.stream_id = None
        self.active = False
        self.audio_ms = 0.0
        self.last_progress_audio_ms = 0.0
        self.completed = 0
        self.last_reset = 0
        self.gen = 0
        self.quiet_ms = 0.0
        self.active_lines = set()
        self.emitted_finals = set()
        self.resets = 0

    def _make_listener(self):
        session = self

        class Listener(self.listener_base):
            def on_line_started(self, event):
                line = getattr(event, "line", None)
                if line is not None:
                    session.active_lines.add(line.line_id)

            def on_line_text_changed(self, event):
                line = getattr(event, "line", None)
                if line is None:
                    return
                if (session.gen, line.line_id) in session.emitted_finals:
                    return  # late partial for a line that already finalized: never resurrect it
                session.active_lines.add(line.line_id)
                text = (getattr(line, "text", "") or "").strip()
                if text and session.active:
                    session.emit({
                        "ev": "partial",
                        "streamId": session.stream_id,
                        "line": f"{session.gen}:{line.line_id}",
                        "text": text,
                        "audioMs": round(session.audio_ms, 1),
                    })

            def on_line_completed(self, event):
                line = getattr(event, "line", None)
                if line is None:
                    return
                session.active_lines.discard(line.line_id)
                session.completed += 1
                key = (session.gen, line.line_id)
                if key in session.emitted_finals:
                    return
                if len(session.emitted_finals) >= MAX_TRACKED_FINALS:
                    session.emitted_finals.clear()  # bounded; a generation never legitimately gets near this
                session.emitted_finals.add(key)
                text = (getattr(line, "text", "") or "").strip()
                if text:
                    session.emit({
                        "ev": "final",
                        "streamId": session.stream_id,
                        "line": f"{session.gen}:{line.line_id}",
                        "text": text,
                        "audioMs": round(session.audio_ms, 1),
                    })

        return Listener()

    def begin(self, stream_id, language="en"):
        if language and language != "en":
            raise ValueError(f"unsupported_language:{language}")
        if self.active:
            self.end(emit_ended=False)
        self.stream_id = str(stream_id or "stream")[:64]
        self.active = True
        self.audio_ms = 0.0
        self.last_progress_audio_ms = 0.0
        self.completed = 0
        self.last_reset = 0
        self.gen = 0
        self.quiet_ms = 0.0
        self.active_lines.clear()
        self.emitted_finals.clear()
        self.resets = 0
        self.gen_audio_ms = 0.0
        self.line_open_ms = 0.0
        self.recent_ratio.clear()
        if hasattr(self.t, "remove_all_listeners"):
            self.t.remove_all_listeners()
        self.t.add_listener(self._make_listener())
        self.t.start()

    def _reset(self, reason):
        t_reset = time.perf_counter()
        self.t.stop()
        self.gen += 1
        self.active_lines.clear()
        self.emitted_finals.clear()
        self.last_reset = self.completed
        self.quiet_ms = 0.0
        self.gen_audio_ms = 0.0
        self.line_open_ms = 0.0
        self.recent_ratio.clear()
        self.resets += 1
        self.t.start()
        reset_ms = round((time.perf_counter() - t_reset) * 1000.0, 2)
        self.emit({
            "ev": "reset",
            "streamId": self.stream_id,
            "gen": self.gen,
            "resetMs": reset_ms,
            "audioMs": round(self.audio_ms, 1),
            "reason": reason,
        })

    def feed_pcm16(self, payload):
        if not self.active:
            return
        samples, rms = pcm16_to_float_and_rms(payload)
        chunk_audio_ms = (len(samples) / float(SAMPLE_RATE)) * 1000.0
        self.audio_ms += chunk_audio_ms

        started = time.perf_counter()
        self.t.add_audio(samples, SAMPLE_RATE)
        chunk_ms = (time.perf_counter() - started) * 1000.0

        self.gen_audio_ms += chunk_audio_ms
        self.recent_ratio.append(chunk_ms / chunk_audio_ms if chunk_audio_ms > 0 else 0.0)
        self.line_open_ms = self.line_open_ms + chunk_audio_ms if self.active_lines else 0.0
        if rms < self.voice_rms:
            self.quiet_ms += chunk_audio_ms
        else:
            self.quiet_ms = 0.0

        # Long-lived Moonshine streams slow down monotonically as audio accumulates in one generation.
        # Reset ONLY when no line is in flight (never split speech). Triggers:
        #   silence : >=1 line completed since the last reset and >=reset_silence_ms of quiet (normal path)
        #   max_gen : the generation exceeded max_gen_ms of audio (continuous background noise never goes quiet)
        #   slowdown: moving-average processing time exceeds SLOWDOWN_RATIO of real time (thermal throttling)
        reason = None
        if not self.active_lines:
            if self.completed > self.last_reset and self.quiet_ms >= self.reset_silence_ms:
                reason = "silence"
            elif self.gen_audio_ms >= self.max_gen_ms:
                reason = "max_gen"
            elif (
                len(self.recent_ratio) >= SLOWDOWN_WINDOW
                and (sum(self.recent_ratio) / len(self.recent_ratio)) > SLOWDOWN_RATIO
            ):
                reason = "slowdown"
        if reason:
            self._reset(reason)

        if self.active_lines and self.line_open_ms >= self.max_line_ms:
            # A line that never completes means the engine is stalled on this input; surface a typed,
            # recoverable error so the browser falls back to Whisper instead of lagging without bound.
            self.emit({
                "ev": "error",
                "code": "stream_stalled",
                "message": "A transcription line stayed open too long.",
            })
            self.end(emit_ended=False)
            return

        if (
            chunk_ms >= SLOW_CHUNK_MS
            or (self.audio_ms - self.last_progress_audio_ms) >= self.progress_interval_ms
        ):
            self.last_progress_audio_ms = self.audio_ms
            self.emit({
                "ev": "progress",
                "streamId": self.stream_id,
                "audioMs": round(self.audio_ms, 1),
                "chunkMs": round(chunk_ms, 2),
            })

    def end(self, emit_ended=True):
        if not self.active:
            return
        stream_id = self.stream_id
        try:
            self.t.stop()
        finally:
            self.active = False
            self.active_lines.clear()
            if emit_ended:
                self.emit({"ev": "ended", "streamId": stream_id})

    def close(self):
        if self.active:
            try:
                self.t.stop()
            except Exception:
                pass
            self.active = False
        if hasattr(self.t, "close"):
            try:
                self.t.close()
            except Exception:
                pass


def load_moonshine_transcriber(engine_name, update_interval=DEFAULT_UPDATE_INTERVAL):
    size = ALLOWED_ENGINES.get(engine_name)
    if not size:
        raise ValueError(f"Unsupported streaming engine: {engine_name}")
    from moonshine_voice import ModelArch, get_model_for_language
    from moonshine_voice.transcriber import Transcriber, TranscriptEventListener

    arch_map = {
        "tiny": ModelArch.TINY_STREAMING,
        "small": ModelArch.SMALL_STREAMING,
    }
    model_path, arch = get_model_for_language("en", arch_map[size])
    transcriber = Transcriber(model_path=model_path, model_arch=arch, update_interval=update_interval)
    return transcriber, TranscriptEventListener


def block_network():
    """Make outbound socket connections fail immediately (STREAMING_MODEL_OFFLINE=1).

    moonshine_voice fetches model weights on first use when they are not cached; offline mode guarantees
    that never happens silently. Assumption: moonshine_voice downloads through the stdlib socket layer.
    The package is not installed in the dev .venv, so this could not be verified against it and the
    tests only exercise this helper itself.
    """
    def _refuse(*_args, **_kwargs):
        raise OSError("network access disabled (STREAMING_MODEL_OFFLINE=1)")

    socket.socket.connect = _refuse
    socket.socket.connect_ex = _refuse
    socket.getaddrinfo = _refuse
    for name in ("HF_HUB_OFFLINE", "TRANSFORMERS_OFFLINE", "HF_DATASETS_OFFLINE"):
        os.environ[name] = "1"


def load_bounded(loader, timeout_s, on_timeout, timer_factory=threading.Timer):
    """Run loader() under a watchdog so a hung load/download cannot block startup forever."""
    previous = socket.getdefaulttimeout()
    socket.setdefaulttimeout(max(1.0, min(timeout_s, 30.0)))  # per-operation bound for stalled downloads
    watchdog = timer_factory(timeout_s, on_timeout)
    watchdog.daemon = True
    watchdog.start()
    try:
        return loader()
    finally:
        watchdog.cancel()
        socket.setdefaulttimeout(previous)


def serve_frames(stdin_stream, session, emit_fn):
    """Process length-prefixed binary frames until EOF or 'Q'."""
    while True:
        head = read_exact(stdin_stream, 5)
        if head is None:
            session.close()
            return 0
        kind = head[:1]
        length = struct.unpack("<I", head[1:])[0]
        if length > MAX_FRAME_BYTES:
            emit_fn({"ev": "error", "code": "frame_too_large", "message": "Frame exceeds maximum allowed size."})
            session.close()
            return 2
        payload = read_exact(stdin_stream, length) if length else b""
        if payload is None:
            session.close()
            return 0
        try:
            if kind == b"B":
                meta = json.loads(payload.decode("utf-8")) if payload else {}
                session.begin(meta.get("streamId", "stream"), meta.get("language", "en"))
            elif kind == b"A":
                if session.active:
                    session.feed_pcm16(payload)
            elif kind == b"E":
                if session.active:
                    session.end(emit_ended=True)
            elif kind == b"Q":
                session.close()
                return 0
            else:
                emit_fn({"ev": "error", "code": "unknown_frame", "message": "Unknown control frame."})
        except ValueError as exc:
            msg = str(exc)
            if msg.startswith("unsupported_language:"):
                emit_fn({"ev": "error", "code": "unsupported_language", "message": "Streaming ASR currently supports English only."})
            else:
                emit_fn({"ev": "error", "code": "bad_frame", "message": "Invalid streaming audio frame."})
        except Exception:
            emit_fn({"ev": "error", "code": "worker_error", "message": "Streaming transcription error."})
            if session.active:
                try:
                    session.end(emit_ended=False)
                except Exception:
                    session.active = False


def main():
    out_lock = threading.Lock()

    def emit(obj):
        obj.setdefault("wallMs", round(time.time() * 1000.0, 1))
        with out_lock:
            sys.stdout.write(json.dumps(obj, ensure_ascii=False) + "\n")
            sys.stdout.flush()

    engine_name = os.environ.get("STREAMING_ASR_ENGINE", "moonshine-small").strip().lower()
    update_interval = clamp_float(os.environ.get("STREAMING_UPDATE_INTERVAL"), DEFAULT_UPDATE_INTERVAL, 0.1, 1.0)
    reset_silence_ms = clamp_float(os.environ.get("STREAMING_RESET_SILENCE_MS"), DEFAULT_RESET_SILENCE_MS, 400.0, 5000.0)
    voice_rms = clamp_float(os.environ.get("STREAMING_VOICE_RMS"), DEFAULT_VOICE_RMS, 0.002, 0.1)
    max_gen_ms = clamp_float(os.environ.get("STREAMING_MAX_GEN_MS"), DEFAULT_MAX_GEN_MS, 5000.0, 300000.0)

    offline = os.environ.get("STREAMING_MODEL_OFFLINE", "").strip().lower() in ("1", "true")
    load_timeout_s = clamp_float(os.environ.get("STREAMING_MODEL_LOAD_TIMEOUT_S"), DEFAULT_LOAD_TIMEOUT_S, 5.0, 900.0)
    if offline:
        block_network()

    def load_timed_out():
        emit({"ev": "error", "code": "startup_failed", "message": "Streaming ASR model load timed out."})
        os._exit(1)

    try:
        tuning = tune_worker_process()
        started = time.perf_counter()
        transcriber, listener_base = load_bounded(
            lambda: load_moonshine_transcriber(engine_name, update_interval=update_interval),
            load_timeout_s,
            load_timed_out,
        )
        load_seconds = round(time.perf_counter() - started, 3)
        emit({"ev": "ready", "engine": engine_name, "loadSeconds": load_seconds, "tuning": tuning})
    except ImportError:
        emit({"ev": "error", "code": "model_unavailable", "message": "moonshine-voice is not installed in the Python environment."})
        return 1
    except Exception:
        if offline:
            emit({"ev": "error", "code": "model_unavailable", "message": "Streaming ASR model is not cached and offline mode forbids downloading it."})
        else:
            emit({"ev": "error", "code": "startup_failed", "message": "Failed to initialize streaming ASR model."})
        return 1

    session = MoonshineStreamSession(
        transcriber,
        emit,
        listener_base=listener_base,
        reset_silence_ms=reset_silence_ms,
        voice_rms=voice_rms,
        max_gen_ms=max_gen_ms,
    )
    return serve_frames(sys.stdin.buffer, session, emit)


if __name__ == "__main__":
    sys.exit(main())
