// MOCKED evidence only: these tests drive StreamingAsrClient / PcmRing with fake WebSocket, AudioContext and AudioWorklet
// objects and a manual clock. Real-Chromium behaviour is covered by tests/streaming-fallback-browser.test.mjs.
import test from 'node:test';
import assert from 'node:assert/strict';
import { StreamingAsrClient, PCM_FRAME_BYTES } from '../shared/streaming-client.mjs';
import { PcmRing, encodeWavPcm16, parseWavHeader, splitPcm, FRAME_SAMPLES } from '../shared/pcm-ring.mjs';

const SPEECH = 3000;   // RMS ~0.09: voiced
const frame = (marker = 0) => { const f = new Int16Array(FRAME_SAMPLES); f.fill(marker ? SPEECH + marker : 0); return f.buffer; };
const silent = () => frame(0);

function harness(opts = {}) {
  const timers = new Map();
  let nextTimer = 1;
  const env = { ws: null, port: null, closedAudio: false, events: { partial: [], final: [], fallback: [], bridge: [], gap: [], pressure: [], ready: 0 }, sentText: [] };
  env.tick = ms => {                                   // fire due timers (manual clock)
    for (const [id, t] of [...timers]) { t.at -= ms; if (t.at <= 0) { timers.delete(id); t.fn(); } }
  };
  env.pendingTimers = () => timers.size;
  const client = new StreamingAsrClient({
    wsUrl: 'ws://127.0.0.1/ws/asr',
    setTimer: (fn, ms) => { const id = nextTimer++; timers.set(id, { fn, at: ms }); return id; },
    clearTimer: id => timers.delete(id),
    createAudioContext: () => ({
      audioWorklet: { async addModule() {} },
      createMediaStreamSource: () => ({ connect() {}, disconnect() {} }),
      async resume() {},
      async close() { env.closedAudio = true; },
    }),
    createWorkletNode: () => ({ port: (env.port = { onmessage: null, postMessage() {} }), disconnect() {} }),
    createWebSocket: () => (env.ws = {
      readyState: 1, bufferedAmount: 0, sent: [],
      send(d) { if (typeof d === 'string') env.sentText.push(JSON.parse(d)); else this.sent.push(d); },
      close() { this.readyState = 3; },
    }),
    onReady: () => env.events.ready++,
    onPartial: e => env.events.partial.push(e),
    onFinal: e => env.events.final.push(e),
    onFallback: e => env.events.fallback.push(e),
    onBridge: e => env.events.bridge.push(e),
    onStartupGap: e => env.events.gap.push(e),
    onPressure: e => env.events.pressure.push(e),
    ...opts,
  });
  env.client = client;
  env.pcm = data => env.port.onmessage?.({ data });     // a disposed worklet no longer delivers frames
  env.server = msg => env.ws.onmessage({ data: typeof msg === 'string' ? msg : JSON.stringify(msg) });
  env.begin = () => { env.ws.onopen(); env.server({ type: 'begun', engine: 'moonshine-small', maxBacklogMs: 2500 }); };
  env.startAndBegin = async () => {
    const p = client.start({});
    await new Promise(r => setImmediate(r));          // let addModule/resume resolve and the socket be created
    env.begin();
    assert.equal(await p, true);
  };
  env.markerOf = pcm => { const seen = []; for (let i = 0; i < pcm.length; i += FRAME_SAMPLES) seen.push(pcm[i]); return seen; };
  return env;
}

test('PcmRing is bounded, trims silence and round-trips through a valid WAV', () => {
  const ring = new PcmRing({ maxFrames: 20 });
  for (let i = 0; i < 50; i++) ring.push(i % 7 === 0 ? frame(1) : silent());
  assert.equal(ring.size, 20);
  assert.equal(ring.dropped, 30);
  assert.ok(ring.bytes <= 20 * FRAME_SAMPLES * 2);
  const ex = ring.extract(ring.tail, { padMs: 100 });
  assert.ok(ex.voicedMs >= 200);
  const wav = encodeWavPcm16(ex.pcm);
  const hdr = parseWavHeader(wav);
  assert.deepEqual({ rate: hdr.sampleRate, ch: hdr.channels, bits: hdr.bits }, { rate: 16000, ch: 1, bits: 16 });
  assert.equal(hdr.samples, ex.pcm.length);
  assert.equal(new PcmRing().extract(0), null, 'nothing voiced -> null');
  assert.equal(parseWavHeader(new Uint8Array(10)), null);
  assert.equal(parseWavHeader(Uint8Array.from([...encodeWavPcm16(ex.pcm)].map((b, i) => (i === 8 ? 0 : b)))), null, 'no WAVE tag');
});

test('splitPcm cuts long audio at the quietest frame and loses nothing', () => {
  const pcm = new Int16Array(FRAME_SAMPLES * 300).fill(SPEECH);        // 30 s of speech
  pcm.fill(0, FRAME_SAMPLES * 110, FRAME_SAMPLES * 111);               // a dip at 11 s
  const parts = splitPcm(pcm, { maxMs: 12_000 });
  assert.equal(parts.reduce((n, p) => n + p.length, 0), pcm.length);
  assert.ok(parts.every(p => p.length <= 16000 * 12));
  assert.equal(parts[0].length, FRAME_SAMPLES * 111, 'first cut lands right after the quiet frame');
});

test('audio produced before `begun` is held, not burst into the worker', async () => {
  const env = harness();
  const p = env.client.start({});
  await new Promise(r => setImmediate(r));
  for (let i = 0; i < 60; i++) env.pcm(i < 30 ? silent() : frame(i));      // 6 s of startup delay: 3 s quiet then 3 s speech
  env.begin();
  assert.equal(await p, true);
  assert.equal(env.ws.sent.length <= 5, true, `at most the 500 ms pre-roll is forwarded, got ${env.ws.sent.length}`);
  assert.ok(env.ws.sent.every(f => f.byteLength === PCM_FRAME_BYTES));
  assert.equal(env.events.gap.length, 1, 'older startup speech is handed to Whisper once');
  assert.ok(env.events.gap[0].voicedMs >= 400);
  // live frames then flow one-to-one
  const before = env.ws.sent.length;
  env.pcm(frame(99));
  assert.equal(env.ws.sent.length, before + 1);
});

test('worker failure mid-sentence bridges only the audio after the last final (no duplicates, nothing lost)', async () => {
  const env = harness();
  await env.startAndBegin();
  for (let i = 1; i <= 20; i++) env.pcm(frame(i));                           // 2 s of speech, frames 1..20
  env.server({ type: 'final', line: '0:1', text: 'First sentence.', audioMs: 1500 });   // covers frames 1..15
  for (let i = 21; i <= 30; i++) env.pcm(frame(i));                          // speaker keeps talking
  env.server({ type: 'error', reason: 'worker_crashed', recoverable: true });
  assert.equal(env.events.fallback.length, 1);
  assert.equal(env.events.fallback[0].bridging, true);
  assert.equal(env.client.bridging, true);
  assert.equal(env.ws.readyState, 3, 'socket released immediately');
  assert.equal(env.closedAudio, false, 'audio graph stays alive while bridging');
  for (let i = 31; i <= 35; i++) env.pcm(frame(i));                          // still talking after the fallback
  assert.equal(env.events.bridge.length, 0, 'bridge waits for the speaker to pause');
  for (let i = 0; i < 7; i++) env.pcm(silent());                             // 700 ms pause
  assert.equal(env.events.bridge.length, 1);
  const { segments } = env.events.bridge[0];
  const markers = env.markerOf(segments[0]).filter(v => v >= SPEECH).map(v => v - SPEECH);
  assert.ok(markers.includes(35), 'speech after the fallback is preserved');
  assert.ok(markers.includes(21) && markers.includes(16), 'unfinalized speech is preserved');
  assert.ok(Math.min(...markers) >= 15, `already-finalized audio is not replayed (earliest marker ${Math.min(...markers)})`);
  assert.equal(env.closedAudio, true, 'resources released after the bridge');
  // events after fallback never produce finals
  env.ws.onmessage?.({ data: JSON.stringify({ type: 'final', line: '0:2', text: 'ghost', audioMs: 3000 }) });
  assert.equal(env.events.final.length, 1);
  assert.equal(env.client.phase, 'closed');
});

test('real client_backlog (bufferedAmount over the cap) triggers a lossless bridge', async () => {
  const env = harness({ maxWsBuffer: PCM_FRAME_BYTES * 2 });
  await env.startAndBegin();
  for (let i = 1; i <= 5; i++) env.pcm(frame(i));
  env.ws.bufferedAmount = PCM_FRAME_BYTES * 5;
  env.pcm(frame(6));
  assert.equal(env.events.fallback[0].reason, 'client_backlog');
  assert.equal(env.events.fallback[0].bridging, true);
  for (let i = 7; i <= 9; i++) env.pcm(frame(i));
  for (let i = 0; i < 7; i++) env.pcm(silent());
  const markers = env.markerOf(env.events.bridge[0].segments[0]).filter(v => v >= SPEECH).map(v => v - SPEECH);
  assert.deepEqual([1, 6, 9].map(m => markers.includes(m)), [true, true, true], 'frames from before, at, and after the overflow all survive');
});

test('socket disconnect while the interviewer is speaking bridges; with no speech it just releases', async () => {
  const speaking = harness();
  await speaking.startAndBegin();
  for (let i = 1; i <= 8; i++) speaking.pcm(frame(i));
  speaking.ws.onclose();
  assert.equal(speaking.events.fallback[0].reason, 'socket_closed');
  assert.equal(speaking.events.fallback[0].bridging, true);

  const quiet = harness();
  await quiet.startAndBegin();
  for (let i = 0; i < 8; i++) quiet.pcm(silent());
  quiet.ws.onclose();
  assert.equal(quiet.events.fallback[0].bridging, false);
  assert.equal(quiet.closedAudio, true);
});

test('startup timeout with speech already captured is bridged to Whisper', async () => {
  const env = harness({ startTimeoutMs: 12_000 });
  const p = env.client.start({});
  await new Promise(r => setImmediate(r));
  env.ws.onopen();
  for (let i = 1; i <= 25; i++) env.pcm(frame(i));                           // worker never answers
  env.tick(3000);
  assert.equal(env.events.pressure.some(e => e.reason === 'slow_start'), true, 'early Whisper warm-up signal');
  env.tick(9000);                                                            // 12 s start timeout
  assert.equal(await p, false);
  assert.equal(env.events.fallback[0].reason, 'start_timeout');
  assert.equal(env.events.fallback[0].bridging, true);
  for (let i = 0; i < 7; i++) env.pcm(silent());
  const markers = env.markerOf(env.events.bridge[0].segments[0]).filter(v => v >= SPEECH).map(v => v - SPEECH);
  assert.ok(markers.includes(1) && markers.includes(25), 'every frame since capture start is kept');
});

test('bridge cannot outlive its safety timer or grow past its cap', async () => {
  const env = harness();
  await env.startAndBegin();
  for (let i = 1; i <= 5; i++) env.pcm(frame(i));
  env.ws.onclose();
  assert.equal(env.client.bridging, true);
  for (let i = 0; i < 125; i++) env.pcm(frame(1 + (i % 50)));               // 12.5 s of continuous speech
  assert.equal(env.events.bridge.length, 1);
  assert.equal(env.events.bridge[0].why, 'max_duration');
  assert.ok(env.events.bridge[0].segments.every(s => s.length <= 16000 * 12));

  const stuck = harness();
  await stuck.startAndBegin();
  for (let i = 1; i <= 5; i++) stuck.pcm(frame(i));
  stuck.ws.onclose();
  stuck.tick(20_000);                                                        // frames stop arriving entirely
  assert.equal(stuck.events.bridge.length, 1);
  assert.equal(stuck.events.bridge[0].why, 'safety');
  assert.equal(stuck.pendingTimers(), 0);
});

test('stop() during start() settles the start promise and releases everything', async () => {
  const env = harness();
  const p = env.client.start({});
  await new Promise(r => setImmediate(r));
  env.ws.onopen();
  env.client.stop();
  const result = await Promise.race([p, new Promise(r => setTimeout(() => r('HUNG'), 500))]);
  assert.equal(result, false);
  assert.equal(env.closedAudio, true);
  assert.equal(env.pendingTimers(), 0);
  assert.equal(env.events.fallback.length, 0, 'a user stop is not a fallback');
});

test('graceful stop keeps the socket open long enough to deliver closing finals', async () => {
  const env = harness();
  await env.startAndBegin();
  env.pcm(frame(1));
  env.client.stop({ immediate: false });
  assert.deepEqual(env.sentText.at(-1), { type: 'end' });
  assert.equal(env.ws.readyState, 1, 'socket still open for the flush');
  const sentBeforeStopFrame = env.ws.sent.length;
  env.pcm(frame(2));
  assert.equal(env.ws.sent.length, sentBeforeStopFrame, 'no new audio is sent after stop');
  env.server({ type: 'partial', line: '0:1', text: 'ignored partial' });
  env.server({ type: 'final', line: '0:1', text: 'Closing final.', audioMs: 100 });
  assert.deepEqual(env.events.final.map(f => f.text), ['Closing final.']);
  assert.equal(env.events.partial.length, 0, 'no new provisional text while stopping');
  env.server({ type: 'ended' });
  assert.equal(env.client.closed, true);
  assert.equal(env.closedAudio, true);

  const slow = harness();
  await slow.startAndBegin();
  slow.client.stop({ immediate: false });
  slow.tick(1500);                                                           // server never answers: bounded
  assert.equal(slow.client.closed, true);
});

test('malformed server messages never throw and never reach callbacks', async () => {
  const env = harness();
  await env.startAndBegin();
  for (const raw of ['null', '[]', '42', '"str"', '{}', '{"type":5}', '{not json', 'true']) assert.doesNotThrow(() => env.server(raw));
  env.server({ type: 'partial', text: 123 });
  env.server({ type: 'final', text: '   ' });
  assert.equal(env.events.partial.length + env.events.final.length, 0);
  assert.ok(env.client.stats.malformedMessages >= 7);
  assert.equal(env.client.phase, 'streaming');
});

test('a delayed partial after its final is dropped, and finals without a usable id are still unique', async () => {
  const env = harness();
  await env.startAndBegin();
  env.server({ type: 'partial', line: '0:3', text: 'What is' });
  env.server({ type: 'final', line: '0:3', text: 'What is CQRS?', audioMs: 900 });
  env.server({ type: 'partial', line: '0:3', text: 'What is CQRS' });         // stale
  assert.equal(env.events.partial.length, 1);
  assert.equal(env.client.stats.stalePartials, 1);
  env.server({ type: 'final', text: 'No id one.', audioMs: 1500 });
  env.server({ type: 'final', line: { x: 1 }, text: 'Bad id two.', audioMs: 2100 });
  env.server({ type: 'final', text: 'No id one.', audioMs: 1500 });            // replay of the same anonymous final
  assert.deepEqual(env.events.final.map(f => f.text), ['What is CQRS?', 'No id one.', 'Bad id two.']);
  assert.ok(env.events.final.every(f => typeof f.line === 'string' && f.line.length));
});

test('slow-start and backlog pressure each fire exactly once (early Whisper warm-up, not continuous)', async () => {
  const env = harness();
  await env.startAndBegin();
  env.server({ type: 'partial', line: '0:1', text: 'a', backlogMs: 1400 });
  env.server({ type: 'partial', line: '0:1', text: 'ab', backlogMs: 1800 });
  assert.equal(env.events.pressure.filter(e => e.reason === 'backlog').length, 1);
});
