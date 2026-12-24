/** Um trabalho ativo, no máximo um trecho pendente por fonte. O áudio recente substitui o antigo. */
export class TranscriptionQueue {
  constructor({ process, now = () => performance.now(), maxAgeMs = 12_000, onDrop = () => {}, onError = () => {}, onChange = () => {},
    maxPendingPerSource = 1, retryDelaysMs = [], shouldRetry = () => false, sleep = ms => new Promise(resolve => setTimeout(resolve, ms)) }) {
    Object.assign(this, { process, now, maxAgeMs, onDrop, onError, onChange, maxPendingPerSource, retryDelaysMs, shouldRetry, sleep });
    this.waiting = []; this.busy = false; this.closed = false; this.idleWaiters = [];
  }
  get pending() { return this.waiting.length; }
  push(job) {
    if (this.closed) return false;
    job.enqueuedAt ??= this.now();
    while (this.waiting.filter(item => item.source === job.source).length >= this.maxPendingPerSource) {
      const old = this.waiting.findIndex(item => item.source === job.source);
      this.onDrop(this.waiting.splice(old, 1)[0], 'superseded');
    }
    this.waiting.push(job); this.onChange(); void this.drain(); return true;
  }
  async drain() {
    if (this.busy || this.closed) return;
    this.busy = true;
    try {
      while (!this.closed && this.waiting.length) {
        const priority = this.waiting.findIndex(item => item.source === 'interviewer');
        const job = this.waiting.splice(priority < 0 ? 0 : priority, 1)[0]; this.onChange();
        job.dequeuedAt = this.now();
        job.queueWaitMs = Math.max(0, job.dequeuedAt - (job.enqueuedAt ?? job.dequeuedAt));
        if (this.now() - job.cutAt > this.maxAgeMs) { this.onDrop(job, 'expired'); continue; }
        let attempt = 0;
        while (!this.closed) {
          try { await this.process(job); break; }
          catch (error) {
            const delay = this.retryDelaysMs[attempt++];
            if (delay == null || !this.shouldRetry(error, job)) { this.onError(error); break; }
            await this.sleep(delay);
            if (this.closed) break;
            // Se chegou áudio mais novo da mesma origem, ele representa melhor a conversa atual.
            if (this.waiting.some(item => item.source === job.source)) { this.onDrop(job, 'superseded'); break; }
            if (this.now() - job.cutAt > this.maxAgeMs) { this.onDrop(job, 'expired'); break; }
          }
        }
      }
    } finally {
      this.busy = false; this.onChange();
      this.idleWaiters.splice(0).forEach(resolve => resolve());
    }
  }
  whenIdle() { return !this.busy && !this.pending ? Promise.resolve() : new Promise(resolve => this.idleWaiters.push(resolve)); }
  close() { this.closed = true; this.waiting = []; this.onChange(); }
}

/**
 * Overlapping MediaRecorder rollover controller (zero-DOM, unit-testable).
 * Starts the replacement recorder before stopping the previous one to eliminate blind gaps,
 * while tracking in-flight `finalizing` segments until after `onSegment` enqueues the blob so
 * auto-answer readiness never fires prematurely during asynchronous `stop` flushing.
 */
const defaultSetTimer = (fn, ms) => globalThis.setTimeout(fn, ms);
const defaultClearTimer = id => globalThis.clearTimeout(id);

export class SegmentCapture {
  #setTimer;
  #clearTimer;

  constructor({ createRecorder, now = () => performance.now(), setTimer = defaultSetTimer, clearTimer = defaultClearTimer,
    minBlobBytes = 400, guardBufferMs = 2500, getState = () => ({ mode: 'interview', epoch: 0 }),
    onSegment = () => {}, onFatal = () => {} }) {
    // Never invoke native browser setTimeout/clearTimeout as methods on `this` (causes TypeError: Illegal invocation in Chromium).
    this.#setTimer = setTimer === globalThis.setTimeout ? defaultSetTimer : (fn, ms) => setTimer(fn, ms);
    this.#clearTimer = clearTimer === globalThis.clearTimeout ? defaultClearTimer : id => clearTimer(id);
    Object.assign(this, { createRecorder, now, minBlobBytes, guardBufferMs, getState, onSegment, onFatal });
    this.active = true;
    this.seq = 0;
    this.finalizing = 0;
    this.recorders = new Set();
  }

  #clearGuard(recorder) {
    if (!recorder || recorder.guard == null) return;
    const id = recorder.guard;
    recorder.guard = null;
    try { this.#clearTimer(id); } catch {}
  }

  #releaseFinalizing(recorder) {
    if (!recorder.finalizingCounted) return;
    recorder.finalizingCounted = false;
    this.finalizing = Math.max(0, this.finalizing - 1);
  }

  startSegment(channel) {
    if (!this.active) return null;
    const { mode: recordedMode, epoch: recordedEpoch } = this.getState();
    const traceId = `seg-${++this.seq}`;
    const recorder = this.createRecorder(channel);
    const chunks = [];
    recorder.addEventListener('dataavailable', e => { if (e.data?.size) chunks.push(e.data); });
    recorder.addEventListener('error', () => {
      this.#clearGuard(recorder);
      this.recorders.delete(recorder);
      this.#releaseFinalizing(recorder);
      if (!this.active) return;
      this.onFatal('Erro ao gravar. Reinicie a captura.');
    });
    recorder.addEventListener('stop', () => {
      this.#clearGuard(recorder);
      this.recorders.delete(recorder);
      if (!this.active) {
        this.#releaseFinalizing(recorder);
        return;
      }
      const finalizedAt = this.now();
      const blob = new Blob(chunks, { type: 'audio/webm' });
      const cutAt = recorder.cutAt ?? finalizedAt;
      const finalizeMs = recorder.cutTriggeredAt != null ? Math.max(0, finalizedAt - recorder.cutTriggeredAt) : 0;
      try {
        if (!recorder.rolledOver) {
          try { this.startSegment(channel); }
          catch (error) { this.onFatal(error?.message || 'Erro ao gravar.'); return; }
        }
        if (recorder.discard || blob.size < this.minBlobBytes) return;
        const snap = recorder.endpointerSnapshot || {};
        this.onSegment({
          blob, cutAt, traceId, source: channel.source, channel, mode: recordedMode, epoch: recordedEpoch,
          enqueuedAt: finalizedAt,
          stageMetrics: {
            speechDurationMs: snap.speechDurationMs,
            leadingSilenceMs: snap.leadingSilenceMs,
            silenceWaitMs: snap.silenceWaitMs,
            finalizeMs
          }
        });
      } finally {
        // Release AFTER onSegment enqueues so pending/busy is already set before finalizing drops to 0.
        this.#releaseFinalizing(recorder);
      }
    });
    // Start before mutating channel.recorder/endpointer so start() failures never corrupt live state.
    recorder.start();
    this.recorders.add(recorder);
    channel.recorder = recorder;
    channel.endpointer.reset(this.now());
    try {
      const guardMs = channel.endpointer.cfg.maxSegmentMs + (channel.endpointer.cfg.idleMs ?? 3000) + this.guardBufferMs;
      recorder.guard = this.#setTimer(() => {
        const discard = channel.endpointer.speechMs < channel.endpointer.cfg.minSpeechMs;
        this.finishSegment(recorder, discard, channel.endpointer.lastVoiceAt, channel);
      }, guardMs);
    } catch (error) {
      this.recorders.delete(recorder);
      if (channel.recorder === recorder) channel.recorder = null;
      recorder.discard = true;
      try { if (recorder.state === 'recording') recorder.stop(); } catch {}
      throw error;
    }
    return recorder;
  }

  finishSegment(recorder, discard = false, cutAt = this.now(), channel = null) {
    if (!recorder || recorder.state !== 'recording') return;
    const now = this.now();
    this.#clearGuard(recorder);
    recorder.discard = discard;
    recorder.cutAt = cutAt;
    recorder.cutTriggeredAt = now;
    if (channel?.endpointer) recorder.endpointerSnapshot = channel.endpointer.snapshot(now);
    if (!discard && this.active && !recorder.finalizingCounted) {
      this.finalizing++;
      recorder.finalizingCounted = true;
    }
    // Start replacement before stopping current recorder to eliminate blind inter-segment gaps.
    if (this.active && channel && channel.recorder === recorder) {
      try {
        this.startSegment(channel);
        recorder.rolledOver = true;
      } catch (error) {
        recorder.discard = true;
        this.#releaseFinalizing(recorder);
        try { if (recorder.state === 'recording') recorder.stop(); } catch {}
        this.onFatal(error?.message || 'Erro ao gravar.');
        return;
      }
    }
    try { recorder.stop(); }
    catch {
      this.recorders.delete(recorder);
      this.#releaseFinalizing(recorder);
    }
  }

  stopAll(channels = []) {
    this.active = false;
    for (const recorder of [...this.recorders]) {
      this.#clearGuard(recorder);
      recorder.discard = true;
      this.#releaseFinalizing(recorder);
      try { if (recorder.state === 'recording') recorder.stop(); } catch {}
    }
    this.recorders.clear();
    this.finalizing = 0;
    for (const channel of channels || []) {
      if (channel?.recorder) {
        this.#clearGuard(channel.recorder);
        channel.recorder.discard = true;
        try { if (channel.recorder.state === 'recording') channel.recorder.stop(); } catch {}
        channel.recorder = null;
      }
    }
  }
}
