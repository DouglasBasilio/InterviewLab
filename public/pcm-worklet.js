// AudioWorkletProcessor: packs 16 kHz mono Float32 render quanta into 100 ms Int16 frames
// (1600 samples = 3200 bytes) and transfers one ArrayBuffer per frame to the main thread.
const FRAME_SAMPLES = 1600;

class PcmFrameProcessor extends AudioWorkletProcessor {
  constructor() {
    super();
    this.buf = new Int16Array(FRAME_SAMPLES);
    this.n = 0;
    this.stopped = false;
    this.port.onmessage = ev => {
      if (ev?.data?.type === 'stop') this.stopped = true;
    };
  }

  process(inputs) {
    if (this.stopped) return false;
    const ch = inputs[0]?.[0];
    if (!ch) return true;
    for (let i = 0; i < ch.length; i++) {
      const s = Math.max(-1, Math.min(1, ch[i]));
      this.buf[this.n++] = s < 0 ? s * 0x8000 : s * 0x7fff;
      if (this.n === FRAME_SAMPLES) {
        const out = this.buf.buffer;
        this.port.postMessage(out, [out]);
        this.buf = new Int16Array(FRAME_SAMPLES);
        this.n = 0;
      }
    }
    return true;
  }
}

registerProcessor('pcm-frame', PcmFrameProcessor);
