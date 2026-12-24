"""Processo persistente de transcrição local com faster-whisper.

Lê uma requisição JSON por linha e devolve JSON por linha. O modelo fica carregado
na memória durante toda a sessão. Os bytes WebM nunca são enviados à nuvem.
"""
import base64
import ctypes
import io
import json
import os
import re
import sys
import time

os.environ.setdefault("OMP_WAIT_POLICY", "PASSIVE")


def tune_worker_process():
    """Apply priority, HighQoS and hybrid P-core affinity inside the actual Python worker.

    On Windows, .venv\\Scripts\\python.exe is a launcher stub that spawns a grandchild python.exe.
    Setting priority on the launcher PID does not propagate to the grandchild, leaving Whisper
    under NORMAL priority / EcoQoS and eligible for E-core scheduling on hybrid CPUs.
    """
    info = {"applied": False, "priority": False, "highQos": False, "pcoreCount": 0, "affinityApplied": False}
    if sys.platform != "win32":
        return info
    try:
        from ctypes import wintypes

        k32 = ctypes.windll.kernel32
        k32.GetCurrentProcess.restype = wintypes.HANDLE
        k32.SetPriorityClass.argtypes = [wintypes.HANDLE, wintypes.DWORD]
        k32.SetPriorityClass.restype = wintypes.BOOL
        k32.SetProcessInformation.argtypes = [wintypes.HANDLE, wintypes.DWORD, ctypes.c_void_p, wintypes.DWORD]
        k32.SetProcessInformation.restype = wintypes.BOOL
        k32.SetProcessAffinityMask.argtypes = [wintypes.HANDLE, ctypes.c_size_t]
        k32.SetProcessAffinityMask.restype = wintypes.BOOL
        k32.GetLogicalProcessorInformationEx.argtypes = [
            wintypes.DWORD, ctypes.c_void_p, ctypes.POINTER(wintypes.DWORD)
        ]
        k32.GetLogicalProcessorInformationEx.restype = wintypes.BOOL

        proc = k32.GetCurrentProcess()
        info["priority"] = bool(k32.SetPriorityClass(proc, 0x00008000))  # ABOVE_NORMAL_PRIORITY_CLASS

        class ProcessPowerThrottlingState(ctypes.Structure):
            _fields_ = [("Version", wintypes.ULONG), ("ControlMask", wintypes.ULONG), ("StateMask", wintypes.ULONG)]

        # Disable EcoQoS (PROCESS_POWER_THROTTLING_EXECUTION_SPEED = 0x1, StateMask = 0).
        ppt = ProcessPowerThrottlingState(1, 0x1, 0)
        info["highQos"] = bool(k32.SetProcessInformation(proc, 4, ctypes.byref(ppt), ctypes.sizeof(ppt)))

        if os.environ.get("WHISPER_SKIP_AFFINITY") != "1" and ctypes.sizeof(ctypes.c_void_p) == 8:
            k32.GetProcessAffinityMask.argtypes = [wintypes.HANDLE, ctypes.POINTER(ctypes.c_size_t), ctypes.POINTER(ctypes.c_size_t)]
            k32.GetProcessAffinityMask.restype = wintypes.BOOL
            min_threads = max(1, int(os.environ.get("WHISPER_CPU_THREADS", "4")))
            buf_len = wintypes.DWORD(0)
            k32.GetLogicalProcessorInformationEx(0, None, ctypes.byref(buf_len))
            if buf_len.value > 0:
                buf = (ctypes.c_byte * buf_len.value)()
                if k32.GetLogicalProcessorInformationEx(0, buf, ctypes.byref(buf_len)):
                    raw = bytes(buf)
                    off = 0
                    cores = []
                    while off + 8 <= len(raw):
                        rel = int.from_bytes(raw[off:off + 4], "little")
                        size = int.from_bytes(raw[off + 4:off + 8], "little")
                        if size == 0 or off + size > len(raw):
                            break
                        if rel == 0 and size >= 42:
                            eff = raw[off + 9]
                            group = int.from_bytes(raw[off + 40:off + 42], "little")
                            if group == 0:
                                mask = int.from_bytes(raw[off + 32:off + 40], "little")
                                cores.append((eff, mask))
                        off += size
                    effs = {eff for eff, _ in cores}
                    if len(effs) > 1:
                        max_eff = max(effs)
                        pcores = [mask for eff, mask in cores if eff == max_eff]
                        pcore_mask = 0
                        for mask in pcores:
                            pcore_mask |= mask
                        proc_mask = ctypes.c_size_t(0)
                        sys_mask = ctypes.c_size_t(0)
                        if k32.GetProcessAffinityMask(proc, ctypes.byref(proc_mask), ctypes.byref(sys_mask)) and proc_mask.value:
                            pcore_mask &= proc_mask.value
                        info["pcoreCount"] = len(pcores)
                        if pcore_mask and pcore_mask.bit_count() >= min_threads:
                            info["affinityApplied"] = bool(k32.SetProcessAffinityMask(proc, pcore_mask))

        info["applied"] = info["priority"] or info["highQos"] or info["affinityApplied"]
    except Exception:
        return info
    return info


def collapse_repetition(text, keep=2, min_run=4):
    """Reduz laço de decodificação ("you know" dezenas de vezes) sem tocar em repetições curtas legítimas."""
    words = text.split()
    out, i = [], 0
    while i < len(words):
        collapsed = False
        for size in range(1, 5):
            gram = [re.sub(r"\W+", "", w).lower() for w in words[i:i + size]]
            if len(gram) < size or not all(gram):
                continue
            run = 1
            while [re.sub(r"\W+", "", w).lower() for w in words[i + run * size:i + (run + 1) * size]] == gram:
                run += 1
            if run >= min_run:
                out.extend(words[i:i + keep * size])
                i += run * size
                collapsed = True
                break
        if not collapsed:
            out.append(words[i])
            i += 1
    return " ".join(out)


def transcript_text(segments):
    parts = []
    for segment in segments:
        text = segment.text.strip()
        if not text or re.fullmatch(r"(?:thank you|thanks) for watching[.!]?", text, re.I):
            continue
        if getattr(segment, "compression_ratio", 0) > 2.4 and getattr(segment, "avg_logprob", 0) < -0.7:
            continue
        if getattr(segment, "no_speech_prob", 0) > 0.6 and getattr(segment, "avg_logprob", 0) < -0.8:
            continue
        parts.append(text)
    return collapse_repetition(" ".join(parts))

DEFAULT_HOTWORDS = """
software engineering C# .NET ASP.NET Core Angular dependency injection inversion of control
SOLID single responsibility open closed Liskov substitution interface segregation dependency inversion
REST API microservices Clean Architecture domain driven design DDD CQRS Entity Framework SQL Server
RabbitMQ MassTransit Task Thread Process race condition covering index Observable Promise RxJS subscription cleanup
Docker Kubernetes Azure AWS unit testing integration testing design patterns repository pattern distributed systems
""".strip()


DEFAULT_WHISPER_MODEL = "small"
ENGLISH_ONLY_MULTILINGUAL_FALLBACK = {
    "tiny.en": "tiny",
    "base.en": "base",
    "small.en": "small",
    "medium.en": "medium",
}


def resolve_configured_model(env=None):
    source = os.environ if env is None else env
    raw = str(source.get("WHISPER_MODEL", "") or "").strip()
    return raw or DEFAULT_WHISPER_MODEL


def resolve_model_for_language(configured_model, language):
    model = str(configured_model or DEFAULT_WHISPER_MODEL).strip() or DEFAULT_WHISPER_MODEL
    if language == "en":
        return model
    lower = model.lower()
    if lower in ENGLISH_ONLY_MULTILINGUAL_FALLBACK:
        return ENGLISH_ONLY_MULTILINGUAL_FALLBACK[lower]
    if lower.endswith(".en"):
        return DEFAULT_WHISPER_MODEL
    return model


def emit(payload):
    print(json.dumps(payload, ensure_ascii=False), flush=True)


def clean_hints(value):
    if not value:
        return ""
    value = re.sub(r"[^A-Za-z0-9#+.\-_/ ]+", " ", str(value))
    value = re.sub(r"\s+", " ", value).strip()
    # O servidor já envia só termos-chave (nomes próprios, siglas, C#, .NET...). Dicas longas
    # aumentam o prompt do decodificador a cada trecho e pioram a latência.
    return value[:500]


def transcription_options(language, hints, mode="interview", extra_hotwords=""):
    user_hints = clean_hints(hints)
    extra = clean_hints(extra_hotwords)
    meeting = mode == "meeting"
    hotwords = user_hints if meeting or language == "pt" else f"{DEFAULT_HOTWORDS} {extra} {user_hints}".strip()
    prompt = (
        "A professional software development meeting in English. People discuss code, databases, feature flags, tickets, QA, frontend, backend and project names. Preserve names and acronyms from the hotwords exactly."
        if meeting and language != "pt" else
        "Uma reunião de trabalho com perguntas, tarefas e discussão."
        if meeting else
        "This is a software engineering technical and behavioral interview. "
        "The conversation may mention software architecture, cloud, databases and engineering practices."
        if language != "pt" else
        "Esta é uma entrevista para engenharia de software, com perguntas técnicas e comportamentais."
    )
    options = dict(language=language, beam_size=1 if meeting else 2, vad_filter=True,
                   condition_on_previous_text=False, hotwords=hotwords or None, initial_prompt=prompt)
    if meeting:
        # Baixa latência, mas com fallback de temperatura: um valor escalar desliga o retry por compression_ratio,
        # que é o que interrompe laços de repetição. O retry só custa quando um trecho falha nos limiares.
        options.update(temperature=(0.0, 0.2, 0.4), max_new_tokens=128, compression_ratio_threshold=2.4)
    return options


def main():
    try:
        tuning = tune_worker_process()
        import numpy as np
        from faster_whisper import WhisperModel
        from faster_whisper.audio import decode_audio
        from faster_whisper.vad import get_speech_timestamps
        started = time.perf_counter()
        configured_model = resolve_configured_model()
        cpu_threads = int(os.environ.get("WHISPER_CPU_THREADS", "4"))

        def load_model(name):
            return WhisperModel(
                name,
                device="cpu",
                compute_type="int8",
                cpu_threads=cpu_threads,
            )

        models = {configured_model: load_model(configured_model)}
        try:
            # Warm up Silero VAD ONNX session during startup so the first real utterance avoids cold-load latency.
            get_speech_timestamps(np.zeros(16000, dtype=np.float32))
        except Exception:
            pass
        emit({
            "ready": True,
            "model": configured_model,
            "loadSeconds": round(time.perf_counter() - started, 3),
            "tuning": tuning,
        })
    except Exception as exc:
        emit({"ready": False, "error": str(exc)})
        return 1

    for line in sys.stdin:
        request = {}
        try:
            request = json.loads(line)
            audio = base64.b64decode(request["audio"], validate=True)
            if not audio or len(audio) > 20 * 1024 * 1024:
                raise ValueError("Trecho vazio ou acima de 20 MB.")
            language = request.get("language")
            if language not in ("en", "pt"):
                language = None
            mode = request.get("mode", "interview")
            options = transcription_options(language, request.get("hints"), mode, request.get("extra_hotwords"))
            target_model = resolve_model_for_language(configured_model, language)
            active_model = models.get(target_model)
            if active_model is None:
                active_model = load_model(target_model)
                models[target_model] = active_model
            started = time.perf_counter()
            pcm = decode_audio(io.BytesIO(audio), sampling_rate=16000)
            decode_ms = round((time.perf_counter() - started) * 1000, 1)
            audio_seconds = round(len(pcm) / 16000.0, 3)
            infer_started = time.perf_counter()
            segments, _ = active_model.transcribe(pcm, **options)
            text = transcript_text(segments)
            infer_ms = round((time.perf_counter() - infer_started) * 1000, 1)
            total_seconds = round(time.perf_counter() - started, 3)
            emit({
                "id": request["id"],
                "text": text,
                "model": target_model,
                "seconds": total_seconds,
                "decodeMs": decode_ms,
                "inferMs": infer_ms,
                "audioSeconds": audio_seconds,
                "profile": "meeting" if mode == "meeting" else "interview",
            })
        except Exception as exc:
            emit({"id": request.get("id"), "error": str(exc)})
    return 0


if __name__ == "__main__":
    sys.exit(main())
