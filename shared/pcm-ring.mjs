/**
 * Bounded PCM16 rolling buffer + WAV encoder (zero DOM, unit-testable in Node and Chromium).
 *
 * The streaming ASR client keeps the most recent audio here (frames of 100 ms @ 16 kHz mono) so that, when the
 * streaming path fails or overloads, the speech that was still in flight can be replayed to Whisper without
 * asking for a new tab-capture permission and without re-recording. Memory is bounded: at most `maxFrames`
 * frames (default 450 = 45 s = 1.44 MB) are retained; older frames are dropped (`truncated` is reported).
 */
export const SAMPLE_RATE = 16000;
export const FRAME_SAMPLES = 1600;           // 100 ms
export const FRAME_MS = 100;
export const DEFAULT_RING_FRAMES = 450;      // 45 s
export const DEFAULT_VOICE_RMS = 0.012;      // same threshold as the capture Endpointer (SEGMENT_DEFAULTS.voiceRms)

/** RMS of an Int16 frame normalised to [-1, 1]. */
export function frameRms(samples) {
  if (!samples?.length) return 0;
  let sum = 0;
  for (let i = 0; i < samples.length; i++) { const v = samples[i] / 32768; sum += v * v; }
  return Math.sqrt(sum / samples.length);
}

/** Encodes mono Int16 PCM into a canonical 44-byte-header RIFF/WAVE file (what faster-whisper/PyAV decodes natively). */
export function encodeWavPcm16(samples, sampleRate = SAMPLE_RATE) {
  const pcm = samples instanceof Int16Array ? samples : Int16Array.from(samples);
  const dataBytes = pcm.length * 2;
  const out = new ArrayBuffer(44 + dataBytes);
  const view = new DataView(out);
  const ascii = (offset, text) => { for (let i = 0; i < text.length; i++) view.setUint8(offset + i, text.charCodeAt(i)); };
  ascii(0, 'RIFF'); view.setUint32(4, 36 + dataBytes, true); ascii(8, 'WAVE');
  ascii(12, 'fmt '); view.setUint32(16, 16, true); view.setUint16(20, 1, true); view.setUint16(22, 1, true);
  view.setUint32(24, sampleRate, true); view.setUint32(28, sampleRate * 2, true); view.setUint16(32, 2, true); view.setUint16(34, 16, true);
  ascii(36, 'data'); view.setUint32(40, dataBytes, true);
  new Int16Array(out, 44, pcm.length).set(pcm);   // platform endianness == little on every supported target
  return new Uint8Array(out);
}

/** Minimal header parse used by the server-side validator and tests. Returns null when not a PCM16 mono WAV. */
export function parseWavHeader(bytes) {
  const u8 = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  if (u8.length < 44) return null;
  const text = (o, n) => String.fromCharCode(...u8.subarray(o, o + n));
  if (text(0, 4) !== 'RIFF' || text(8, 4) !== 'WAVE' || text(12, 4) !== 'fmt ' || text(36, 4) !== 'data') return null;
  const view = new DataView(u8.buffer, u8.byteOffset, u8.byteLength);
  const format = view.getUint16(20, true), channels = view.getUint16(22, true), sampleRate = view.getUint32(24, true), bits = view.getUint16(34, true);
  const dataBytes = view.getUint32(40, true);
  if (format !== 1 || channels !== 1 || bits !== 16 || dataBytes > u8.length - 44) return null;
  return { sampleRate, channels, bits, samples: dataBytes / 2, seconds: dataBytes / 2 / sampleRate };
}

export class PcmRing {
  #frames = [];            // { seq, samples: Int16Array, rms }
  #head = 0;               // next sequence number
  #dropped = 0;

  constructor({ maxFrames = DEFAULT_RING_FRAMES, voiceRms = DEFAULT_VOICE_RMS } = {}) {
    this.maxFrames = Math.max(10, maxFrames | 0);
    this.voiceRms = voiceRms;
  }

  /** Sequence number the next pushed frame will receive. */
  get head() { return this.#head; }
  /** Oldest retained sequence number (== head when empty). */
  get tail() { return this.#frames.length ? this.#frames[0].seq : this.#head; }
  get size() { return this.#frames.length; }
  get dropped() { return this.#dropped; }
  get bytes() { return this.#frames.length * FRAME_SAMPLES * 2; }

  /** Accepts an ArrayBuffer or Int16Array holding one frame. Returns its sequence number (or -1 if malformed). */
  push(data) {
    const samples = data instanceof Int16Array ? data : (data instanceof ArrayBuffer ? new Int16Array(data) : null);
    if (!samples || samples.length === 0 || samples.length > FRAME_SAMPLES * 4) return -1;
    const seq = this.#head++;
    this.#frames.push({ seq, samples, rms: frameRms(samples) });
    while (this.#frames.length > this.maxFrames) { this.#frames.shift(); this.#dropped++; }
    return seq;
  }

  #range(fromSeq, toSeq) {
    const from = Math.max(fromSeq ?? this.tail, this.tail);
    const to = Math.min(toSeq ?? this.#head, this.#head);
    if (to <= from || !this.#frames.length) return [];
    return this.#frames.slice(from - this.tail, to - this.tail);
  }

  /** The Int16 samples of one retained frame, or null when it was never pushed or already dropped. */
  frameAt(seq) {
    const f = this.#frames[seq - this.tail];
    return f && f.seq === seq ? f.samples : null;
  }

  /** Number of voiced milliseconds inside [fromSeq, toSeq). */
  voicedMs(fromSeq, toSeq) {
    let ms = 0;
    for (const f of this.#range(fromSeq, toSeq)) if (f.rms >= this.voiceRms) ms += f.samples.length / SAMPLE_RATE * 1000;
    return ms;
  }

  /** Milliseconds of continuous silence at the end of the buffer (0 if the last frame is voiced). */
  trailingSilenceMs(fromSeq = this.tail) {
    let ms = 0;
    const frames = this.#range(fromSeq, this.#head);
    for (let i = frames.length - 1; i >= 0 && frames[i].rms < this.voiceRms; i--) ms += frames[i].samples.length / SAMPLE_RATE * 1000;
    return ms;
  }

  /**
   * Concatenates [fromSeq, toSeq) into one Int16Array, trimming leading/trailing silence down to `padMs` of context.
   * Returns { pcm, fromSeq, toSeq, voicedMs, durationMs, truncated, trailingSilenceMs } or null when nothing voiced.
   */
  extract(fromSeq, { toSeq = this.#head, padMs = 300, minVoicedMs = 0, maxMs = Infinity } = {}) {
    const requested = fromSeq ?? this.tail;
    const truncated = requested < this.tail;
    let frames = this.#range(requested, toSeq);
    const firstVoiced = frames.findIndex(f => f.rms >= this.voiceRms);
    if (firstVoiced < 0) return null;
    let lastVoiced = frames.length - 1;
    while (lastVoiced > firstVoiced && frames[lastVoiced].rms < this.voiceRms) lastVoiced--;
    const pad = Math.ceil(padMs / FRAME_MS);
    const trailingSilence = (frames.length - 1 - lastVoiced) * FRAME_MS;
    frames = frames.slice(Math.max(0, firstVoiced - pad), Math.min(frames.length, lastVoiced + 1 + pad));
    const maxFrames = Number.isFinite(maxMs) ? Math.max(1, Math.floor(maxMs / FRAME_MS)) : Infinity;
    if (frames.length > maxFrames) frames = frames.slice(frames.length - maxFrames);
    const voicedMs = frames.reduce((acc, f) => acc + (f.rms >= this.voiceRms ? FRAME_MS : 0), 0);
    if (voicedMs < minVoicedMs) return null;
    const pcm = new Int16Array(frames.length * FRAME_SAMPLES);
    let offset = 0;
    for (const f of frames) { pcm.set(f.samples, offset); offset += f.samples.length; }
    return {
      pcm: offset === pcm.length ? pcm : pcm.subarray(0, offset),
      fromSeq: frames[0].seq, toSeq: frames.at(-1).seq + 1,
      voicedMs, durationMs: offset / SAMPLE_RATE * 1000, truncated, trailingSilenceMs: trailingSilence,
    };
  }

  clear() { this.#frames = []; }
}

/**
 * Splits PCM longer than `maxMs` into consecutive chunks, cutting each at the quietest 100 ms frame found in the last
 * `searchMs` of the chunk (so a long monologue is never cut in the middle of a word when avoidable).
 */
export function splitPcm(pcm, { maxMs = 12_000, searchMs = 2000 } = {}) {
  const maxSamples = Math.floor(maxMs / 1000 * SAMPLE_RATE);
  if (pcm.length <= maxSamples) return [pcm];
  const out = [];
  let start = 0;
  while (pcm.length - start > maxSamples) {
    const hi = start + maxSamples, lo = Math.max(start + FRAME_SAMPLES, hi - Math.floor(searchMs / 1000 * SAMPLE_RATE));
    let cut = hi, best = Infinity;
    for (let f = lo; f + FRAME_SAMPLES <= hi; f += FRAME_SAMPLES) {
      const rms = frameRms(pcm.subarray(f, f + FRAME_SAMPLES));
      if (rms < best) { best = rms; cut = f + FRAME_SAMPLES; }
    }
    out.push(pcm.subarray(start, cut));
    start = cut;
  }
  out.push(pcm.subarray(start));
  return out;
}
