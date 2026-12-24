import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { WebSocketServer } from 'ws';
import { allowedNames, hostAllowed, originAllowed } from './security.mjs';
import { log, logContent } from './log.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const defaultVenv = process.platform === 'win32'
  ? path.join(root, '.venv', 'Scripts', 'python.exe')
  : path.join(root, '.venv', 'bin', 'python');

const ALLOWED_ENGINES = new Set(['moonshine-small', 'moonshine-tiny']);
const BYTES_PER_MS = 32; // 16 kHz * 2 bytes (PCM16 mono)
const DEFAULT_MAX_BACKLOG_MS = 4000;
const DEFAULT_MAX_PAYLOAD = 64 * 1024;
const END_TIMEOUT_MS = 3000;
const RESPAWN_COOLDOWN_MS = 2000;
const MAX_COOLDOWN_MS = 60_000;
const DEFAULT_STARTUP_TIMEOUT_MS = 30_000;
const DEFAULT_RESTART_LIMIT = 5;
const HEALTHY_UPTIME_MS = 60_000;
const CLOSE_GRACE_MS = 1500;
const LINE_ID = /^[A-Za-z0-9:_.-]{1,64}$/;
const MAX_TEXT_CHARS = 2000;
const MAX_TRACKED_FINALS = 1024;

function clampInt(raw, fallback, min, max) {
  if (raw === undefined || raw === null || raw === '') return fallback;
  const n = Number(raw);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(min, Math.min(max, Math.round(n)));
}

function clampFloat(raw, fallback, min, max) {
  const n = Number(raw);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(min, Math.min(max, n));
}

export function isStreamingEnabled(env = process.env) {
  const raw = String(env.STREAMING_CAPTIONS ?? '').trim().toLowerCase();
  return raw === '1' || raw === 'true';
}

export function streamingConfig(env = process.env) {
  const enabled = isStreamingEnabled(env);
  const requested = String(env.STREAMING_ASR_ENGINE || 'moonshine-small').trim().toLowerCase();
  const engine = ALLOWED_ENGINES.has(requested) ? requested : 'moonshine-small';
  const maxBacklogMs = clampInt(env.STREAMING_MAX_BACKLOG_MS, DEFAULT_MAX_BACKLOG_MS, 200, 15000);
  const updateInterval = clampFloat(env.STREAMING_UPDATE_INTERVAL, 0.3, 0.1, 1.0);
  const resetSilenceMs = clampInt(env.STREAMING_RESET_SILENCE_MS, 1000, 400, 5000);
  const pythonExe = env.STREAMING_PYTHON_EXE || env.PYTHON_EXE || (fs.existsSync(defaultVenv) ? defaultVenv : 'python');
  const modelCache = env.MOONSHINE_VOICE_CACHE || '';
  const startupTimeoutMs = clampInt(env.STREAMING_STARTUP_TIMEOUT_MS, DEFAULT_STARTUP_TIMEOUT_MS, 1000, 120_000);
  return { enabled, engine, maxBacklogMs, updateInterval, resetSilenceMs, pythonExe, modelCache, startupTimeoutMs };
}

export function encodeFrame(kind, payload = Buffer.alloc(0)) {
  const body = Buffer.isBuffer(payload) ? payload : Buffer.from(payload);
  const head = Buffer.allocUnsafe(5);
  head.write(kind, 0, 1, 'latin1');
  head.writeUInt32LE(body.length, 1);
  return body.length ? Buffer.concat([head, body]) : head;
}

const finiteOrUndefined = v => (Number.isFinite(v) ? v : undefined);

export class StreamingTranscriber {
  #env;
  #scriptPath;
  #spawnFn;
  #maxBacklogMsOverride;
  #respawnCooldownMs;
  #endTimeoutMs;
  #restartLimit;
  #startupTimeoutOverride;
  #closeGraceMs;
  #child = null;
  #ready = false;
  #readyAt = 0;
  #starting = null;
  #startupResolve = null;
  #startupReject = null;
  #startTimer = null;
  #buffer = '';
  #loadSeconds = null;
  #tuning = null;
  #lastErrorCode = null;
  #permanentFailure = false;
  #lastFailureAt = 0;
  #consecutiveFailures = 0;
  #totalFailures = 0;
  #active = null; // { streamId, onEvent, audioSentMs, workerAudioMs, ending, endTimer, healthy, anon, finalized }
  #resets = 0;

  constructor({
    env = process.env,
    scriptPath = path.join(root, 'python', 'streaming_worker.py'),
    spawnFn = spawn,
    maxBacklogMs = null,
    respawnCooldownMs = RESPAWN_COOLDOWN_MS,
    endTimeoutMs = END_TIMEOUT_MS,
    restartLimit = DEFAULT_RESTART_LIMIT,
    startupTimeoutMs = null,
    closeGraceMs = CLOSE_GRACE_MS,
  } = {}) {
    this.#env = env;
    this.#scriptPath = scriptPath;
    this.#spawnFn = spawnFn;
    this.#maxBacklogMsOverride = maxBacklogMs;
    this.#respawnCooldownMs = respawnCooldownMs;
    this.#endTimeoutMs = endTimeoutMs;
    this.#restartLimit = Math.max(1, restartLimit);
    this.#startupTimeoutOverride = startupTimeoutMs;
    this.#closeGraceMs = closeGraceMs;
  }

  get config() {
    const cfg = streamingConfig(this.#env);
    if (Number.isFinite(this.#maxBacklogMsOverride)) cfg.maxBacklogMs = this.#maxBacklogMsOverride;
    if (Number.isFinite(this.#startupTimeoutOverride)) cfg.startupTimeoutMs = this.#startupTimeoutOverride;
    return cfg;
  }

  get enabled() { return this.config.enabled; }
  get engine() { return this.config.engine; }
  get loadSeconds() { return this.#loadSeconds; }
  get workerTuning() { return this.#tuning; }
  get lastErrorCode() { return this.#lastErrorCode; }
  get busy() { return Boolean(this.#active); }
  get resets() { return this.#resets; }
  get consecutiveFailures() { return this.#consecutiveFailures; }

  get available() {
    if (!this.enabled) return false;
    return !this.#permanentFailure;
  }

  get status() {
    if (!this.enabled) return 'desativado';
    if (this.#permanentFailure) return 'indisponível';
    if (this.#child) return this.#ready ? 'pronto' : 'carregando modelo';
    return this.#lastErrorCode ? 'degradado' : 'não iniciado';
  }

  healthSummary() {
    const cfg = this.config;
    if (!cfg.enabled) return { enabled: false };
    return {
      enabled: true,
      engine: cfg.engine,
      status: this.status,
      available: this.available,
      loadSeconds: this.#loadSeconds,
      maxBacklogMs: cfg.maxBacklogMs,
      resets: this.#resets,
      consecutiveFailures: this.#consecutiveFailures,
      totalFailures: this.#totalFailures,
      restartLimit: this.#restartLimit,
      ...(this.#lastErrorCode ? { lastErrorCode: this.#lastErrorCode } : {}),
    };
  }

  backlogMs() {
    const pipeMs = this.#child?.stdin ? this.#child.stdin.writableLength / BYTES_PER_MS : 0;
    const active = this.#active;
    const lagMs = active ? Math.max(0, active.audioSentMs - active.workerAudioMs) : 0;
    return Math.round(Math.max(pipeMs, lagMs));
  }

  /** Respawn cooldown grows exponentially with consecutive failures (capped at 60 s). */
  #cooldownMs() {
    if (this.#consecutiveFailures <= 0) return this.#respawnCooldownMs;
    return Math.min(MAX_COOLDOWN_MS, this.#respawnCooldownMs * 2 ** (this.#consecutiveFailures - 1));
  }

  #writeFrame(kind, payload = Buffer.alloc(0)) {
    if (!this.#child?.stdin || this.#child.stdin.destroyed || !this.#child.stdin.writable) return false;
    try {
      this.#child.stdin.write(encodeFrame(kind, payload));
      return true;
    } catch {
      return false;
    }
  }

  #clearStartTimer() {
    if (this.#startTimer) clearTimeout(this.#startTimer);
    this.#startTimer = null;
  }

  #killChild(child, { sync = false } = {}) {
    try { child.stdin?.destroy?.(); } catch { /* ignore */ }
    if (process.platform === 'win32' && child.pid) {
      const args = ['/PID', String(child.pid), '/T', '/F'];
      // If tree cleanup is denied, still close our own worker via its original process handle.
      const stopWorker = () => {
        if (child.exitCode !== null || child.signalCode !== null || child.killed) return;
        try { child.kill(); } catch { /* already closed */ }
      };
      try {
        const options = { windowsHide: true, stdio: 'ignore', timeout: 5000 };
        if (sync) {
          if (spawnSync('taskkill.exe', args, options).status !== 0) stopWorker();
        } else {
          const killer = spawn('taskkill.exe', args, options);
          killer.once('error', stopWorker);
          killer.once('exit', code => { if (code !== 0) stopWorker(); });
          killer.unref();
        }
      } catch { stopWorker(); }
    } else {
      try { child.kill(); } catch { /* ignore */ }
    }
  }

  async #start() {
    if (!this.enabled) {
      const err = new Error('Streaming captions disabled');
      err.code = 'disabled';
      throw err;
    }
    if (this.#ready && this.#child) return;
    if (this.#starting) return this.#starting;
    if (this.#permanentFailure) {
      const err = new Error('Streaming ASR model unavailable');
      err.code = this.#lastErrorCode || 'model_unavailable';
      throw err;
    }
    const sinceFail = Date.now() - this.#lastFailureAt;
    if (this.#lastFailureAt && sinceFail < this.#cooldownMs()) {
      const err = new Error('Streaming ASR worker cooling down after failure');
      err.code = 'worker_cooldown';
      throw err;
    }

    const cfg = this.config;
    const workerEnv = {
      ...this.#env,
      PYTHONUNBUFFERED: '1',
      PYTHONIOENCODING: 'utf-8',
      OMP_WAIT_POLICY: this.#env.OMP_WAIT_POLICY || 'PASSIVE',
      STREAMING_ASR_ENGINE: cfg.engine,
      STREAMING_UPDATE_INTERVAL: String(cfg.updateInterval),
      STREAMING_RESET_SILENCE_MS: String(cfg.resetSilenceMs),
    };
    if (cfg.modelCache) workerEnv.MOONSHINE_VOICE_CACHE = cfg.modelCache;

    const child = this.#spawnFn(cfg.pythonExe, ['-u', this.#scriptPath], {
      env: workerEnv,
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true,
    });

    this.#child = child;
    this.#ready = false;
    this.#readyAt = 0;
    this.#buffer = '';
    this.#lastErrorCode = null;
    try { if (child.pid) os.setPriority(child.pid, os.constants.priority.PRIORITY_ABOVE_NORMAL); } catch { /* ignore */ }

    this.#starting = new Promise((resolve, reject) => {
      this.#startupResolve = resolve;
      this.#startupReject = reject;
    });
    this.#starting.catch(() => {}); // never an unhandled rejection even if every awaiter went away

    // Bounded startup: covers a worker that spawns but never prints `ready` (hung model load / download).
    this.#startTimer = setTimeout(() => {
      this.#startTimer = null;
      if (this.#child !== child || this.#ready) return;
      log('StreamingASR', `startup timeout after ${cfg.startupTimeoutMs} ms`);
      this.#failChild(child, 'startup_timeout', false, { kill: true });
    }, cfg.startupTimeoutMs);
    this.#startTimer.unref?.();

    child.stdout.setEncoding('utf8');
    child.stdout.on('data', chunk => {
      if (this.#child !== child) return; // stale output from a closed/replaced worker
      this.#buffer += chunk;
      let idx;
      while ((idx = this.#buffer.indexOf('\n')) >= 0) {
        const line = this.#buffer.slice(0, idx).trim();
        this.#buffer = this.#buffer.slice(idx + 1);
        if (!line) continue;
        try { this.#handleWorkerEvent(JSON.parse(line)); }
        catch { log('StreamingASR', 'resposta inválida do worker'); }
      }
    });

    child.stderr.setEncoding('utf8');
    child.stderr.on('data', chunk => {
      const cleaned = chunk.trim();
      if (cleaned) log('StreamingASR', `stderr (${cleaned.length} chars)`);
    });
    child.stdin?.on?.('error', () => {}); // EPIPE after the worker dies must never become an uncaught error

    child.on('error', () => this.#failChild(child, 'worker_spawn_failed', true));
    child.on('exit', code => {
      const permanent = this.#lastErrorCode === 'model_unavailable' || this.#lastErrorCode === 'startup_failed';
      const errCode = this.#lastErrorCode || 'worker_exited';
      if (this.#child === child) log('StreamingASR', `worker exited code=${code ?? 'null'} reason=${errCode}`);
      this.#failChild(child, errCode, permanent);
    });

    return this.#starting;
  }

  /** Single failure path: startup rejection, active-stream error, failure counting, bounded restarts. */
  #failChild(child, code, permanent = false, { kill = false } = {}) {
    if (this.#child !== child) return;
    this.#clearStartTimer();
    const uptime = this.#readyAt ? Date.now() - this.#readyAt : 0;
    this.#child = null;
    this.#ready = false;
    this.#readyAt = 0;
    if (kill) this.#killChild(child);

    if (uptime >= HEALTHY_UPTIME_MS) this.#consecutiveFailures = 0; // it ran healthily for a long time before dying
    this.#consecutiveFailures++;
    this.#totalFailures++;
    this.#lastErrorCode = code;
    this.#lastFailureAt = Date.now();
    let isPermanent = permanent;
    if (!isPermanent && this.#consecutiveFailures >= this.#restartLimit) {
      isPermanent = true;
      this.#lastErrorCode = 'worker_restart_limit';
      log('StreamingASR', `restart limit reached (${this.#consecutiveFailures} consecutive failures)`);
    }
    if (isPermanent) this.#permanentFailure = true;

    const err = new Error(`Streaming ASR worker failed (${code})`);
    err.code = code;
    const rejectStart = this.#startupReject;
    this.#startupResolve = null;
    this.#startupReject = null;
    this.#starting = null;
    rejectStart?.(err);

    const active = this.#active;
    if (active) {
      this.#clearActive();
      active.onEvent({ type: 'error', code, reason: code, recoverable: !isPermanent });
    }
  }

  #clearActive() {
    const active = this.#active;
    if (!active) return;
    if (active.endTimer) clearTimeout(active.endTimer);
    this.#active = null;
  }

  /** Validated line id; missing/malformed ids get a unique per-stream `anon:N` id so finals are never dropped or colliding. */
  #lineId(active, msg, isFinal) {
    const raw = typeof msg.line === 'number' && Number.isFinite(msg.line) ? String(msg.line) : msg.line;
    if (typeof raw === 'string' && LINE_ID.test(raw)) return raw;
    const id = `anon:${active.anon + 1}`;
    if (isFinal) active.anon++; // a partial and its final (both without ids) share one anon id
    return id;
  }

  #handleWorkerEvent(msg) {
    if (!msg || typeof msg !== 'object' || Array.isArray(msg)) return;
    if (msg.ev === 'ready') {
      this.#clearStartTimer();
      this.#ready = true;
      this.#readyAt = Date.now();
      this.#loadSeconds = msg.loadSeconds ?? null;
      this.#tuning = msg.tuning ?? null;
      this.#lastErrorCode = null;
      this.#permanentFailure = false;
      log('StreamingASR', `pronto engine=${msg.engine || this.engine} load=${this.#loadSeconds ?? '?'}s`);
      const resolve = this.#startupResolve;
      this.#startupResolve = null;
      this.#startupReject = null;
      resolve?.();
      return;
    }

    if (msg.ev === 'error') {
      const code = typeof msg.code === 'string' && /^[a-z0-9_]{1,40}$/i.test(msg.code) ? msg.code : 'worker_error';
      this.#lastErrorCode = code;
      if (code === 'model_unavailable' || code === 'startup_failed') {
        this.#permanentFailure = true;
        this.#clearStartTimer();
        const reject = this.#startupReject;
        this.#startupResolve = null;
        this.#startupReject = null;
        this.#starting = null;
        const err = new Error(typeof msg.message === 'string' ? msg.message : 'Streaming ASR unavailable');
        err.code = code;
        reject?.(err);
      }
      log('StreamingASR', `worker error code=${code}`);
      const active = this.#active;
      if (active) {
        if (code !== 'bad_frame') this.#clearActive();
        active.onEvent({
          type: 'error',
          code,
          reason: code,
          recoverable: !this.#permanentFailure && code !== 'unsupported_language',
        });
      }
      return;
    }

    const active = this.#active;
    if (!active || (msg.streamId && msg.streamId !== active.streamId)) return;

    if (Number.isFinite(msg.audioMs) && msg.audioMs > active.workerAudioMs) {
      active.workerAudioMs = msg.audioMs;
    }

    if (msg.ev === 'progress') {
      if (active.workerAudioMs > 0) active.healthy = true;
      return;
    }

    if (msg.ev === 'reset') {
      this.#resets++;
      active.healthy = true;
      log('StreamingASR', `stream reset gen=${msg.gen} reason=${msg.reason ?? 'n/a'} resetMs=${msg.resetMs} audioMs=${msg.audioMs}`);
      active.onEvent({
        type: 'reset',
        streamId: active.streamId,
        gen: finiteOrUndefined(msg.gen),
        resetMs: finiteOrUndefined(msg.resetMs),
        audioMs: finiteOrUndefined(msg.audioMs),
        reason: typeof msg.reason === 'string' ? msg.reason.slice(0, 24) : undefined,
        backlogMs: this.backlogMs(),
      });
      return;
    }

    if (msg.ev === 'partial' || msg.ev === 'final') {
      const text = typeof msg.text === 'string' ? msg.text.trim().slice(0, MAX_TEXT_CHARS) : '';
      if (!text) return; // empty/non-string text is never forwarded
      const isFinal = msg.ev === 'final';
      const line = this.#lineId(active, msg, isFinal);
      if (active.finalized.has(line)) return; // stale partial or duplicate final for a finalized line
      if (isFinal) {
        if (active.finalized.size >= MAX_TRACKED_FINALS) active.finalized.delete(active.finalized.values().next().value);
        active.finalized.add(line);
        logContent('StreamingTranscript', text);
      }
      active.healthy = true;
      active.onEvent({
        type: msg.ev,
        streamId: active.streamId,
        line,
        text,
        audioMs: finiteOrUndefined(msg.audioMs),
        wallMs: finiteOrUndefined(msg.wallMs),
        serverMs: Date.now(),
        backlogMs: this.backlogMs(),
      });
      return;
    }

    if (msg.ev === 'ended') {
      this.#clearActive();
      if (active.healthy) this.#consecutiveFailures = 0; // a stream that produced output and ended normally proves the worker is healthy
      active.onEvent({ type: 'ended', streamId: active.streamId });
    }
  }

  async warmup() {
    if (!this.enabled) return { enabled: false, status: 'desativado' };
    await this.#start();
    return this.healthSummary();
  }

  async beginStream(streamId, { language = 'en', onEvent } = {}) {
    if (!this.enabled) return { ok: false, code: 'disabled', recoverable: false };
    if (language && language !== 'en') return { ok: false, code: 'unsupported_language', recoverable: true };
    if (this.#active) return { ok: false, code: 'busy', recoverable: true };
    try {
      await this.#start();
    } catch (error) {
      return { ok: false, code: error?.code || 'startup_failed', recoverable: !this.#permanentFailure };
    }
    if (this.#active) return { ok: false, code: 'busy', recoverable: true };

    const fallbackId = `s-${Date.now()}`;
    const cleanId = String(typeof streamId === 'string' ? streamId : fallbackId).replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 64) || fallbackId;
    this.#active = {
      streamId: cleanId,
      onEvent: typeof onEvent === 'function' ? onEvent : () => {},
      audioSentMs: 0,
      workerAudioMs: 0,
      ending: false,
      endTimer: null,
      healthy: false,
      anon: 0,
      finalized: new Set(),
    };
    const written = this.#writeFrame('B', Buffer.from(JSON.stringify({ streamId: cleanId, language: 'en' })));
    if (!written) {
      this.#clearActive();
      return { ok: false, code: 'worker_write_failed', recoverable: true };
    }
    log('StreamingASR', `stream started engine=${this.engine}`);
    return { ok: true, streamId: cleanId, engine: this.engine };
  }

  sendAudio(streamId, pcmBuffer) {
    const active = this.#active;
    if (!active || active.streamId !== streamId || active.ending) {
      return { ok: false, code: 'no_active_stream' };
    }
    if (!Buffer.isBuffer(pcmBuffer) || pcmBuffer.length === 0 || (pcmBuffer.length % 2) !== 0) {
      return { ok: false, code: 'invalid_pcm' };
    }
    const backlog = this.backlogMs();
    const maxBacklog = this.config.maxBacklogMs;
    if (backlog > maxBacklog) {
      log('StreamingASR', `backlog exceeded backlogMs=${backlog} maxBacklogMs=${maxBacklog}`);
      this.endStream(streamId);
      return { ok: false, lagged: true, backlogMs: backlog, maxBacklogMs: maxBacklog };
    }
    active.audioSentMs += pcmBuffer.length / BYTES_PER_MS;
    if (!this.#writeFrame('A', pcmBuffer)) {
      this.#clearActive();
      return { ok: false, code: 'worker_write_failed' };
    }
    return { ok: true, backlogMs: backlog };
  }

  /**
   * Graceful end: flush the engine and keep forwarding the worker's final events until `ended`
   * (or a bounded timeout, after which `ended` is synthesized so the stream slot is always released).
   */
  endStream(streamId) {
    const active = this.#active;
    if (!active || (streamId && active.streamId !== streamId) || active.ending) return;
    active.ending = true;
    this.#writeFrame('E');
    active.endTimer = setTimeout(() => {
      if (this.#active === active) {
        this.#clearActive();
        active.onEvent({ type: 'ended', streamId: active.streamId });
      }
    }, this.#endTimeoutMs);
    active.endTimer.unref?.();
  }

  /**
   * Stops the worker. The quit frame is written BEFORE the child reference is dropped; the worker gets a short
   * grace period to exit by itself (stdin EOF also makes it exit) and is then force-killed.
   * `force: true` kills immediately and synchronously (process shutdown).
   */
  close({ force = false } = {}) {
    this.#clearStartTimer();
    const active = this.#active;
    this.#clearActive();
    const rejectStart = this.#startupReject;
    this.#startupResolve = null;
    this.#startupReject = null;
    this.#starting = null;
    if (active) {
      try { active.onEvent({ type: 'error', code: 'closed', reason: 'closed', recoverable: true }); } catch { /* ignore */ }
    }
    if (rejectStart) {
      const err = new Error('Streaming ASR transcriber closed');
      err.code = 'closed';
      rejectStart(err);
    }
    const child = this.#child;
    if (!child) return;
    this.#writeFrame('Q'); // must happen while #child is still set
    this.#child = null;
    this.#ready = false;
    this.#readyAt = 0;
    try { child.stdin?.end?.(); } catch { /* ignore */ }
    if (force) {
      this.#killChild(child, { sync: true });
      return;
    }
    const timer = setTimeout(() => this.#killChild(child), this.#closeGraceMs);
    timer.unref?.();
    child.once('exit', () => clearTimeout(timer));
  }
}

function rejectUpgrade(socket, status, text) {
  try { socket.on('error', () => {}); } catch { /* ignore */ }
  try {
    socket.write(`HTTP/1.1 ${status} ${text}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`);
  } catch { /* ignore */ }
  socket.destroy();
}

const MAX_CONTROL_BYTES = 4096;
const MAX_STREAM_ID_CHARS = 128;
const MAX_LANGUAGE_CHARS = 16;

/** Gateway limits (env-configurable, always clamped). */
export function gatewayLimits(env = process.env, overrides = {}) {
  const pick = (opt, key, fallback, min, max) => clampInt(overrides[opt] ?? env[key], fallback, min, max);
  return {
    maxConnections: pick('maxConnections', 'STREAMING_WS_MAX_CONNECTIONS', 4, 1, 16),
    beginTimeoutMs: pick('beginTimeoutMs', 'STREAMING_WS_BEGIN_TIMEOUT_MS', 10_000, 50, 60_000),
    idleTimeoutMs: pick('idleTimeoutMs', 'STREAMING_WS_IDLE_MS', 30_000, 50, 300_000),
    maxMalformed: pick('maxMalformed', 'STREAMING_WS_MAX_MALFORMED', 8, 1, 100),
  };
}

const isPlainObject = v => v !== null && typeof v === 'object' && !Array.isArray(v);

export function attachStreamingAsr(httpServer, {
  streaming,
  env = process.env,
  maxPayload = DEFAULT_MAX_PAYLOAD,
  ...limitOverrides
} = {}) {
  const names = allowedNames(env);
  const limits = gatewayLimits(env, limitOverrides);
  const wss = new WebSocketServer({ noServer: true, maxPayload });
  wss.on('error', () => {});

  const onUpgrade = (req, socket, head) => {
    let pathname = '';
    try { pathname = new URL(req.url, 'http://127.0.0.1').pathname; }
    catch { return rejectUpgrade(socket, 400, 'Bad Request'); }
    if (pathname !== '/ws/asr') return rejectUpgrade(socket, 404, 'Not Found');

    const port = req.socket?.localPort;
    if (!hostAllowed(req.headers.host, port, names)) return rejectUpgrade(socket, 421, 'Misdirected Request');
    const site = req.headers['sec-fetch-site'];
    if (site && site !== 'same-origin' && site !== 'none') return rejectUpgrade(socket, 403, 'Forbidden');
    const origin = req.headers.origin;
    if (!origin || !originAllowed(origin, port, names)) return rejectUpgrade(socket, 403, 'Forbidden');

    if (!streaming?.enabled) return rejectUpgrade(socket, 404, 'Not Found');
    if (wss.clients.size >= limits.maxConnections) return rejectUpgrade(socket, 503, 'Service Unavailable');

    wss.handleUpgrade(req, socket, head, ws => wss.emit('connection', ws, req));
  };

  httpServer.on('upgrade', onUpgrade);

  wss.on('connection', ws => {
    let streamId = null;
    let beginning = false;      // beginStream in flight (worker may still be starting)
    let endRequested = false;   // `end` or socket close arrived while begin was in flight
    let closed = false;
    let malformed = 0;
    let lastActivity = Date.now();
    let terminateTimer = null;

    const send = payload => {
      try { if (ws.readyState === 1) ws.send(JSON.stringify(payload)); } catch { /* socket gone */ }
    };
    const endCurrent = () => {
      if (!streamId) return;
      const id = streamId;
      streamId = null;
      try { streaming.endStream(id); } catch { /* ignore */ }
    };
    const closeSocket = (code, reason) => {
      try { ws.close(code, reason); } catch { try { ws.terminate(); } catch { /* ignore */ } }
      if (!terminateTimer) {
        terminateTimer = setTimeout(() => { try { ws.terminate(); } catch { /* ignore */ } }, 2000);
        terminateTimer.unref?.();
      }
    };
    const fail = (code, closeCode) => {
      send({ type: 'error', code, reason: code, recoverable: true });
      endCurrent();
      closeSocket(closeCode, code);
    };
    const bad = code => {
      malformed++;
      send({ type: 'warning', code, reason: code });
      if (malformed > limits.maxMalformed) fail('too_many_malformed', 1008);
    };

    // Idle/never-begin watchdog: one cheap unref'd interval per socket, cleared on close.
    const tickMs = Math.max(25, Math.min(1000, Math.floor(Math.min(limits.beginTimeoutMs, limits.idleTimeoutMs) / 4)));
    const watchdog = setInterval(() => {
      if (closed || beginning) return; // begin may legitimately wait for a cold worker (bounded by the startup timeout)
      const waited = Date.now() - lastActivity;
      if (streamId) {
        if (waited > limits.idleTimeoutMs) fail('idle_timeout', 4408);
      } else if (waited > limits.beginTimeoutMs) {
        fail('begin_timeout', 4408);
      }
    }, tickMs);
    watchdog.unref?.();

    const cleanup = () => {
      if (closed) return;
      closed = true;
      clearInterval(watchdog);
      if (terminateTimer) { clearTimeout(terminateTimer); terminateTimer = null; }
      if (beginning) endRequested = true; // the in-flight begin ends its stream as soon as it resolves
      endCurrent();
    };

    const handleBegin = async msg => {
      if (streamId || beginning) { send({ type: 'busy', reason: 'stream_already_open' }); return; }
      const rawId = msg.streamId;
      if (rawId !== undefined && (typeof rawId !== 'string' || rawId.length > MAX_STREAM_ID_CHARS)) return bad('invalid_stream_id');
      const rawLang = msg.language;
      if (rawLang !== undefined && (typeof rawLang !== 'string' || rawLang.length > MAX_LANGUAGE_CHARS)) return bad('invalid_language');
      const requestedId = typeof rawId === 'string' ? rawId.replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 64) : undefined;
      const language = rawLang || 'en';

      beginning = true;
      endRequested = false;
      lastActivity = Date.now();
      let result;
      try {
        result = await streaming.beginStream(requestedId, {
          language,
          onEvent: event => {
            if (event.type === 'ended' && event.streamId === streamId) streamId = null;
            if (event.type === 'error' && event.code !== 'bad_frame') streamId = null;
            send(event);
          },
        });
      } catch {
        result = { ok: false, code: 'begin_failed', recoverable: true };
      } finally {
        beginning = false;
      }
      lastActivity = Date.now();
      if (!result?.ok) {
        if (result?.code === 'busy') send({ type: 'busy', reason: 'stream_busy' });
        else send({ type: 'error', code: result?.code || 'begin_failed', reason: result?.code || 'begin_failed', recoverable: Boolean(result?.recoverable) });
        return;
      }
      if (closed || endRequested || ws.readyState !== 1) {
        // `end`/close arrived while the worker was still starting: release the single worker slot right away.
        try { streaming.endStream(result.streamId); } catch { /* ignore */ }
        return;
      }
      streamId = result.streamId;
      send({ type: 'begun', streamId, engine: result.engine, maxBacklogMs: streaming.config.maxBacklogMs });
    };

    const handleMessage = async (data, isBinary) => {
      if (closed) return;
      if (isBinary) {
        if (!streamId) return; // late frames after end/lag/error are expected and harmless
        const buf = Buffer.isBuffer(data) ? data : Buffer.concat((Array.isArray(data) ? data : [Buffer.from(data)]).map(b => Buffer.from(b)));
        const sent = streaming.sendAudio(streamId, buf);
        if (sent.ok) { lastActivity = Date.now(); return; }
        if (sent.lagged) {
          streamId = null;
          send({ type: 'lagged', reason: 'worker_backlog', backlogMs: sent.backlogMs, maxBacklogMs: sent.maxBacklogMs, recoverable: true });
        } else if (sent.code !== 'no_active_stream') {
          if (sent.code === 'invalid_pcm') malformed++;
          else streamId = null;
          send({ type: 'error', code: sent.code, reason: sent.code, recoverable: true });
          if (malformed > limits.maxMalformed) fail('too_many_malformed', 1008);
        }
        return;
      }

      const raw = Buffer.isBuffer(data) ? data : Buffer.concat((Array.isArray(data) ? data : [Buffer.from(data)]).map(b => Buffer.from(b)));
      if (raw.length > MAX_CONTROL_BYTES) return bad('message_too_large');
      let msg;
      try { msg = JSON.parse(raw.toString('utf8')); }
      catch { return bad('invalid_json'); }
      if (!isPlainObject(msg) || typeof msg.type !== 'string') return bad('invalid_message');

      if (msg.type === 'begin') return handleBegin(msg);
      if (msg.type === 'end') {
        lastActivity = Date.now();
        if (beginning) endRequested = true;
        else endCurrent();
        return;
      }
      return bad('unknown_message');
    };

    ws.on('message', (data, isBinary) => {
      handleMessage(data, isBinary).catch(() => {
        log('StreamingASR', 'erro ao tratar mensagem do cliente');
        try { endCurrent(); } catch { /* ignore */ }
      });
    });

    ws.on('close', cleanup);
    ws.on('error', () => { cleanup(); try { ws.terminate(); } catch { /* ignore */ } });
  });

  return {
    wss,
    limits,
    close() {
      httpServer.off('upgrade', onUpgrade);
      for (const client of wss.clients) {
        try { client.close(); } catch { /* ignore */ }
        try { client.terminate(); } catch { /* ignore */ }
      }
      wss.close();
    },
  };
}
