/**
 * Browser-side streaming ASR controller (zero DOM, unit-testable in Node and real Chromium).
 *
 * Streams 100 ms 16 kHz mono Int16 PCM frames from an AudioWorklet over same-origin WebSocket.
 *
 * Capture/continuity design (PR #15 remediation):
 *  - The worklet MessagePort handler is attached the moment the node exists and feeds a bounded PCM ring buffer
 *    (PcmRing, 45 s). Frames produced while the socket/worker is still starting are HELD there; they are never
 *    forwarded as a burst after `begun` (at most a small voiced pre-roll is forwarded).
 *  - On any fallback (worker failure, backlog, socket disconnect, startup timeout) the socket is torn down but the
 *    audio graph is kept alive ("bridging") whenever voiced audio exists that streaming never finalized. The bridge
 *    keeps filling the ring until the speaker pauses (or a hard cap), then hands the unfinalized PCM to the app
 *    (`onBridge`) for Whisper — same tab capture, no new permission, no duplicated finals (only audio AFTER the last
 *    delivered final is replayed, and events after fallback are ignored), bounded memory/time.
 */
import { PcmRing, FRAME_MS, splitPcm } from './pcm-ring.mjs';

export const PCM_FRAME_BYTES = 3200; // 100 ms @ 16 kHz * 2 bytes
export const DEFAULT_MAX_WS_BUFFER = PCM_FRAME_BYTES * 30; // 3 s bounded client buffer
const DEFAULT_START_TIMEOUT_MS = 12_000;
const SLOW_START_MS = 3000;          // early warning so the app can pre-warm Whisper
const PREROLL_FRAMES = 5;            // at most 500 ms of voiced audio (the word onset) is forwarded right after `begun`
const GRACEFUL_STOP_MS = 1500;       // flush window for stop({ immediate: false })
const FINAL_KEYS_MAX = 1000;
const MIN_BRIDGE_VOICED_MS = 300;    // less voiced audio than this is not worth a Whisper job
const BRIDGE_SILENCE_MS = 700;       // speaker paused: close the bridge segment (matches Endpointer silenceMs)
const BRIDGE_MAX_MS = 12_000;        // hard cap for one continuous bridged utterance
const BRIDGE_SAFETY_MS = 20_000;     // bridge can never outlive this even if frames stop arriving
const FINAL_GUARD_FRAMES = 1;        // replay starts 100 ms before the last final's audio position
const LINE_ID = /^[\w:.-]{1,64}$/;

const defaultSetTimer = (fn, ms) => globalThis.setTimeout(fn, ms);
const defaultClearTimer = id => globalThis.clearTimeout(id);
const isObject = v => v !== null && typeof v === 'object' && !Array.isArray(v);

export class StreamingAsrClient {
  #setTimer;
  #clearTimer;
  #ws = null;
  #ctx = null;
  #sourceNode = null;
  #workletNode = null;
  #phase = 'idle';           // idle | starting | streaming | stopping | bridging | closed
  #fallenBack = false;
  #begun = false;
  #startTimer = null;
  #slowTimer = null;
  #stopTimer = null;
  #bridgeTimer = null;
  #startReject = null;
  #streamId = null;
  #finalizedLines = new Set();
  #lastPartialAt = null;
  #ring;
  #firstStreamSeq = null;
  #framesFed = 0;
  #lastFinalAudioMs = null;
  #anon = 0;
  #maxBacklogMs = 0;
  #pressured = new Set();
  #bridgeFrom = 0;

  constructor({
    wsUrl,
    language = 'en',
    workletUrl = '/pcm-worklet.js',
    maxWsBuffer = DEFAULT_MAX_WS_BUFFER,
    startTimeoutMs = DEFAULT_START_TIMEOUT_MS,
    ringFrames,
    now = () => performance.now(),
    setTimer = defaultSetTimer,
    clearTimer = defaultClearTimer,
    createWebSocket = url => new WebSocket(url),
    createAudioContext = () => new AudioContext({ sampleRate: 16000, latencyHint: 'interactive' }),
    createWorkletNode = (ctx, name, opts) => new AudioWorkletNode(ctx, name, opts),
    onReady = () => {},
    onPartial = () => {},
    onFinal = () => {},
    onReset = () => {},
    onFallback = () => {},
    onBridge = () => {},
    onStartupGap = () => {},
    onPressure = () => {},
  } = {}) {
    this.#setTimer = setTimer === globalThis.setTimeout ? defaultSetTimer : (fn, ms) => setTimer(fn, ms);
    this.#clearTimer = clearTimer === globalThis.clearTimeout ? defaultClearTimer : id => clearTimer(id);
    this.#ring = new PcmRing(ringFrames ? { maxFrames: ringFrames } : {});
    Object.assign(this, {
      wsUrl, language, workletUrl, maxWsBuffer, startTimeoutMs, now,
      createWebSocket, createAudioContext, createWorkletNode,
      onReady, onPartial, onFinal, onReset, onFallback, onBridge, onStartupGap, onPressure,
    });
    this.stats = {
      startedAt: null,
      framesSent: 0,
      prerollFrames: 0,
      partials: 0,
      finals: 0,
      resets: 0,
      stalePartials: 0,
      malformedMessages: 0,
      malformedLines: 0,
      firstPartialMs: null,
      partialGapsMs: [],
      lastBacklogMs: 0,
      engine: null,
      fallbackReason: null,
      bridge: null,
    };
  }

  get active() { return this.#phase === 'starting' || this.#phase === 'streaming'; }
  get closed() { return this.#phase === 'closed'; }
  get bridging() { return this.#phase === 'bridging'; }
  get phase() { return this.#phase; }
  get streamId() { return this.#streamId; }
  get ring() { return this.#ring; }

  #cancel(id) { if (id != null) { try { this.#clearTimer(id); } catch { /* ignore */ } } }

  #clearTimers() {
    this.#cancel(this.#startTimer); this.#cancel(this.#slowTimer); this.#cancel(this.#stopTimer); this.#cancel(this.#bridgeTimer);
    this.#startTimer = this.#slowTimer = this.#stopTimer = this.#bridgeTimer = null;
  }

  #closeSocket() {
    const ws = this.#ws;
    this.#ws = null;
    if (!ws) return;
    try { ws.onopen = ws.onmessage = ws.onerror = ws.onclose = null; } catch { /* ignore */ }
    try { if (ws.readyState === 0 || ws.readyState === 1) ws.close(); } catch { /* ignore */ }
  }

  #closeAudio() {
    const worklet = this.#workletNode;
    this.#workletNode = null;
    if (worklet) {
      try { worklet.port.onmessage = null; } catch { /* ignore */ }
      try { worklet.port.postMessage({ type: 'stop' }); } catch { /* ignore */ }
      try { worklet.disconnect(); } catch { /* ignore */ }
    }
    const src = this.#sourceNode;
    this.#sourceNode = null;
    if (src) { try { src.disconnect(); } catch { /* ignore */ } }
    const ctx = this.#ctx;
    this.#ctx = null;
    if (ctx) { try { ctx.close?.().catch?.(() => {}); } catch { /* ignore */ } }
  }

  /** Releases every resource (idempotent) and settles a pending start() so it never hangs. */
  #dispose() {
    this.#phase = 'closed';
    this.#clearTimers();
    const reject = this.#startReject;
    this.#startReject = null;
    reject?.(Object.assign(new Error('Streaming start aborted'), { code: 'aborted', recoverable: true }));
    this.#closeSocket();
    this.#closeAudio();
  }

  /** Public: release the audio graph after a bridge or when the app is done with this client. */
  dispose() { this.#dispose(); }

  #pressure(reason, extra = {}) {
    if (this.#pressured.has(reason)) return;
    this.#pressured.add(reason);
    try { this.onPressure({ reason, ...extra }); } catch { /* ignore */ }
  }

  /** First ring sequence number whose audio the streaming engine has NOT finalized. */
  #unfinalizedFromSeq() {
    const base = this.#firstStreamSeq ?? this.#ring.tail;
    if (this.#lastFinalAudioMs == null) return Math.max(base, this.#ring.tail);
    const covered = Math.min(this.#framesFed, Math.round(this.#lastFinalAudioMs / FRAME_MS));
    return Math.max(base, this.#ring.tail, base + covered - FINAL_GUARD_FRAMES);
  }

  #triggerFallback(reason, recoverable = true) {
    if (this.#phase === 'closed' || this.#phase === 'bridging' || this.#phase === 'idle' || this.#fallenBack) return;
    if (this.#phase === 'stopping') { this.#dispose(); return; }
    this.#fallenBack = true;
    this.stats.fallbackReason = reason;
    this.#clearTimers();
    const reject = this.#startReject;
    this.#startReject = null;
    reject?.(Object.assign(new Error(reason), { code: 'aborted', recoverable }));
    this.#closeSocket();
    const from = this.#unfinalizedFromSeq();
    const pendingVoicedMs = this.#workletNode ? this.#ring.voicedMs(from) : 0;
    if (pendingVoicedMs >= MIN_BRIDGE_VOICED_MS) {
      this.#phase = 'bridging';
      this.#bridgeFrom = from;
      this.#bridgeTimer = this.#setTimer(() => this.#completeBridge('safety'), BRIDGE_SAFETY_MS);
      this.onFallback({ reason, recoverable, bridging: true, stats: { ...this.stats } });
      this.#checkBridge();
      return;
    }
    this.#dispose();
    this.onFallback({ reason, recoverable, bridging: false, stats: { ...this.stats } });
  }

  #checkBridge() {
    if (this.#phase !== 'bridging') return;
    const spanMs = (this.#ring.head - this.#bridgeFrom) * FRAME_MS;
    if (this.#ring.trailingSilenceMs(this.#bridgeFrom) >= BRIDGE_SILENCE_MS) this.#completeBridge('speech_ended');
    else if (spanMs >= BRIDGE_MAX_MS) this.#completeBridge('max_duration');
  }

  #completeBridge(why) {
    if (this.#phase !== 'bridging') return;
    const ex = this.#ring.extract(this.#bridgeFrom, { padMs: 300, minVoicedMs: 200 });
    const segments = ex ? splitPcm(ex.pcm, { maxMs: BRIDGE_MAX_MS }) : [];
    this.stats.bridge = ex
      ? { why, voicedMs: ex.voicedMs, durationMs: ex.durationMs, segments: segments.length, truncated: ex.truncated, ringDropped: this.#ring.dropped }
      : { why, voicedMs: 0, durationMs: 0, segments: 0, truncated: false, ringDropped: this.#ring.dropped };
    this.#dispose();
    this.onBridge({ segments, speechEndAgoMs: ex?.trailingSilenceMs ?? 0, why, stats: { ...this.stats } });
  }

  #onPcm(data) {
    if (this.#phase === 'closed' || this.#phase === 'idle') return;
    const seq = this.#ring.push(data);
    if (seq < 0) return;
    if (this.#phase === 'streaming') this.#sendFrame(seq);
    else if (this.#phase === 'bridging') this.#checkBridge();
    // 'starting' / 'stopping': frames are only held in the bounded ring (never forwarded as a startup burst).
  }

  #sendFrame(seq) {
    const ws = this.#ws;
    if (!ws || ws.readyState !== 1) return;
    if (ws.bufferedAmount > this.maxWsBuffer) { this.#triggerFallback('client_backlog', true); return; }
    const frame = this.#ring.frameAt(seq);
    if (!frame) return;
    try {
      ws.send(frame);
      this.stats.framesSent++;
      this.#framesFed++;
    } catch {
      this.#triggerFallback('ws_send_failed', true);
    }
  }

  #onBegun(msg) {
    this.#phase = 'streaming';
    this.#begun = true;
    this.stats.engine = typeof msg.engine === 'string' ? msg.engine.slice(0, 64) : null;
    this.#maxBacklogMs = Number.isFinite(msg.maxBacklogMs) ? msg.maxBacklogMs : 0;
    this.#cancel(this.#startTimer); this.#cancel(this.#slowTimer);
    this.#startTimer = this.#slowTimer = null;
    const head = this.#ring.head, tail = this.#ring.tail;
    const prerollFrom = Math.max(tail, head - PREROLL_FRAMES);
    const prerollVoiced = this.#ring.voicedMs(prerollFrom, head) > 0;
    this.#firstStreamSeq = prerollVoiced ? prerollFrom : head;
    // Speech that happened while the stream was still starting (older than the pre-roll) goes to Whisper once.
    if (this.#firstStreamSeq > tail) {
      const gap = this.#ring.extract(tail, { toSeq: this.#firstStreamSeq, padMs: 300, minVoicedMs: 400 });
      if (gap) {
        try { this.onStartupGap({ segments: splitPcm(gap.pcm, { maxMs: BRIDGE_MAX_MS }), voicedMs: gap.voicedMs, truncated: gap.truncated }); } catch { /* ignore */ }
      }
    }
    if (prerollVoiced) {
      for (let seq = prerollFrom; seq < head && this.#phase === 'streaming'; seq++) {
        this.#sendFrame(seq);
        this.stats.prerollFrames++;
      }
    }
  }

  async start(audioStream) {
    if (this.#phase !== 'idle') return false;
    this.#phase = 'starting';
    this.stats.startedAt = this.now();
    this.#streamId = typeof crypto?.randomUUID === 'function' ? crypto.randomUUID() : `s-${Date.now()}`;

    try {
      const ctx = this.createAudioContext();
      this.#ctx = ctx;
      await ctx.audioWorklet.addModule(this.workletUrl);
      if (this.#phase !== 'starting') { this.#dispose(); return false; }
      const worklet = this.createWorkletNode(ctx, 'pcm-frame', { numberOfInputs: 1, numberOfOutputs: 0 });
      this.#workletNode = worklet;
      // Attach BEFORE anything else can delay us: frames are held in the ring, never queued inside the MessagePort.
      worklet.port.onmessage = ({ data }) => this.#onPcm(data);
      const src = ctx.createMediaStreamSource(audioStream);
      this.#sourceNode = src;
      src.connect(worklet);
      if (typeof ctx.resume === 'function') await ctx.resume();
      if (this.#phase !== 'starting') { this.#dispose(); return false; }

      const ws = this.createWebSocket(this.wsUrl);
      ws.binaryType = 'arraybuffer';
      this.#ws = ws;

      let settled = false;
      await new Promise((resolve, reject) => {
        this.#startReject = err => { if (!settled) { settled = true; reject(err); } };
        this.#startTimer = this.#setTimer(() => {
          if (settled) return;
          settled = true;
          reject(Object.assign(new Error('Streaming start timeout'), { code: 'start_timeout', recoverable: true }));
        }, this.startTimeoutMs);
        if (this.startTimeoutMs > SLOW_START_MS) this.#slowTimer = this.#setTimer(() => this.#pressure('slow_start'), SLOW_START_MS);

        ws.onopen = () => {
          if (this.#phase !== 'starting') return;
          try {
            ws.send(JSON.stringify({ type: 'begin', streamId: this.#streamId, language: this.language }));
          } catch {
            if (!settled) { settled = true; reject(Object.assign(new Error('WS send failed'), { code: 'ws_error', recoverable: true })); }
          }
        };

        ws.onerror = () => {
          if (!settled) {
            settled = true;
            reject(Object.assign(new Error('WS connection failed'), { code: 'ws_error', recoverable: true }));
          } else {
            this.#triggerFallback('ws_error', true);
          }
        };

        ws.onclose = () => {
          if (!settled) {
            settled = true;
            reject(Object.assign(new Error('WS closed before ready'), { code: 'socket_closed', recoverable: true }));
          } else if (this.#phase === 'stopping') {
            this.#dispose();
          } else {
            this.#triggerFallback('socket_closed', true);
          }
        };

        ws.onmessage = ev => {
          if (this.#phase === 'closed' || this.#phase === 'bridging') return;
          const msg = this.#parse(ev?.data);
          if (!msg) return;

          if (msg.type === 'begun' && this.#phase === 'starting') {
            if (!settled) { settled = true; resolve(); }
            this.#onBegun(msg);
            this.onReady({ streamId: this.#streamId, engine: this.stats.engine });
            return;
          }

          if (!settled && (msg.type === 'error' || msg.type === 'busy' || msg.type === 'lagged')) {
            settled = true;
            const code = typeof (msg.reason || msg.code) === 'string' ? (msg.reason || msg.code) : msg.type;
            reject(Object.assign(new Error(code), { code, recoverable: msg.recoverable !== false }));
            return;
          }

          this.#handleServerMessage(msg);
        };
      });

      this.#startReject = null;
      if (this.#phase === 'closed') return false;
      return true;
    } catch (error) {
      this.#startReject = null;
      if (this.#phase === 'starting' || this.#phase === 'streaming') {
        const code = typeof error?.code === 'string' ? error.code : 'start_failed';
        const recoverable = error?.recoverable !== false && code !== 'model_unavailable';
        this.#triggerFallback(code === 'aborted' ? 'start_aborted' : code, recoverable);
      }
      return false;
    }
  }

  #parse(raw) {
    let msg;
    try { msg = JSON.parse(typeof raw === 'string' ? raw : String(raw)); }
    catch { this.stats.malformedMessages++; return null; }
    if (!isObject(msg) || typeof msg.type !== 'string') { this.stats.malformedMessages++; return null; }
    return msg;
  }

  #lineId(msg, kind) {
    if (typeof msg.line === 'number' && Number.isFinite(msg.line)) return String(msg.line);
    if (typeof msg.line === 'string' && LINE_ID.test(msg.line)) return msg.line;
    this.stats.malformedLines++;
    return kind === 'final' ? `anon:${++this.#anon}` : null;
  }

  #handleServerMessage(msg) {
    if (this.#phase === 'closed' || this.#phase === 'bridging') return;
    const stopping = this.#phase === 'stopping';
    const now = this.now();
    if (Number.isFinite(msg.backlogMs)) {
      this.stats.lastBacklogMs = msg.backlogMs;
      if (this.#maxBacklogMs > 0 && msg.backlogMs >= this.#maxBacklogMs * 0.5) this.#pressure('backlog', { backlogMs: msg.backlogMs });
    }

    if (msg.type === 'partial') {
      if (stopping || typeof msg.text !== 'string' || !msg.text.trim()) return;
      const line = this.#lineId(msg, 'partial');
      const key = `${msg.streamId || this.#streamId}:${line}`;
      if (line !== null && this.#finalizedLines.has(key)) { this.stats.stalePartials++; return; }  // delayed partial after its final
      this.stats.partials++;
      if (this.stats.firstPartialMs === null && this.stats.startedAt != null) {
        this.stats.firstPartialMs = now - this.stats.startedAt;
      }
      if (this.#lastPartialAt !== null) {
        const gap = now - this.#lastPartialAt;
        if (gap >= 0 && this.stats.partialGapsMs.length < 200) this.stats.partialGapsMs.push(gap);
      }
      this.#lastPartialAt = now;
      this.onPartial({ text: msg.text, line, audioMs: msg.audioMs, backlogMs: this.stats.lastBacklogMs });
      return;
    }

    if (msg.type === 'final') {
      if (typeof msg.text !== 'string' || !msg.text.trim()) return;
      const line = this.#lineId(msg, 'final');
      const key = line.startsWith('anon:') ? `anon:${msg.audioMs}:${msg.text}` : `${msg.streamId || this.#streamId}:${line}`;
      if (this.#finalizedLines.has(key)) return;
      this.#finalizedLines.add(key);
      if (this.#finalizedLines.size > FINAL_KEYS_MAX) this.#finalizedLines.delete(this.#finalizedLines.values().next().value);
      if (Number.isFinite(msg.audioMs)) this.#lastFinalAudioMs = Math.max(this.#lastFinalAudioMs ?? 0, msg.audioMs);
      this.stats.finals++;
      this.#lastPartialAt = null;
      this.onFinal({ text: msg.text, line, audioMs: msg.audioMs, backlogMs: this.stats.lastBacklogMs });
      return;
    }

    if (msg.type === 'ended') {
      if (stopping) this.#dispose();
      return;
    }

    if (stopping) {
      if (msg.type === 'lagged' || msg.type === 'busy' || msg.type === 'error') this.#dispose();
      return;
    }

    if (msg.type === 'reset') {
      this.stats.resets++;
      this.onReset({ gen: msg.gen, resetMs: msg.resetMs, audioMs: msg.audioMs });
      return;
    }

    if (msg.type === 'lagged' || msg.type === 'busy' || msg.type === 'error') {
      const reason = typeof (msg.reason || msg.code) === 'string' ? (msg.reason || msg.code) : msg.type;
      this.#triggerFallback(reason, msg.recoverable !== false);
    }
  }

  /**
   * stop({ immediate: true }) releases everything now. stop({ immediate: false }) asks the server to flush: the
   * audio stops, the socket stays open (up to 1.5 s) so the engine's closing finals are still delivered, then it closes.
   */
  stop({ immediate = true } = {}) {
    if (this.#phase === 'closed' || this.#phase === 'stopping') return;
    const ws = this.#ws;
    const canFlush = !immediate && this.#phase === 'streaming' && ws && ws.readyState === 1 && this.#begun;
    if (canFlush) {
      this.#phase = 'stopping';
      const worklet = this.#workletNode;
      if (worklet) { try { worklet.port.postMessage({ type: 'stop' }); } catch { /* ignore */ } }
      try { ws.send(JSON.stringify({ type: 'end' })); } catch { this.#dispose(); return; }
      this.#stopTimer = this.#setTimer(() => this.#dispose(), GRACEFUL_STOP_MS);
      return;
    }
    try {
      if (ws && ws.readyState === 1 && this.#begun) ws.send(JSON.stringify({ type: 'end' }));
    } catch { /* ignore */ }
    this.#dispose();
  }
}
