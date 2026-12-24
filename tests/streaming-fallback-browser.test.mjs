// REAL Chromium (CDP) + REAL AudioWorklet/AudioContext/MediaRecorder/WebSocket + the real server gateway.
// NOT real: the ASR model. A fake Node worker speaks the real worker protocol, and the Whisper backend is a recording stub,
// so these tests prove audio continuity / ordering / de-duplication, never recognition accuracy.
// Unlike the first fallback test, the interviewer keeps speaking CONTINUOUSLY through every fallback trigger.
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { spawn } from 'node:child_process';
import { appendFileSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createApp } from '../server/app.mjs';
import { StreamingTranscriber, attachStreamingAsr } from '../server/streaming-asr.mjs';
import { parseWavHeader } from '../shared/pcm-ring.mjs';
import { CHROME_BIN, launchChromium, SYNTHETIC_CAPTURE_SCRIPT, teardownResources } from './helpers/chromium.mjs';

const sleep = ms => new Promise(r => setTimeout(r, ms));
async function waitUntil(predicate, timeoutMs, what) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) { if (predicate()) return; await sleep(50); }
  throw new Error(`Timed out: ${what}`);
}

/** Fake worker implementing the real protocol; behaviour is driven by a JSON config file written by the test. */
function writeWorker(dir, config) {
  const script = path.join(dir, 'fake-worker.mjs');
  const cfgFile = path.join(dir, 'worker-config.json');
  const logFile = path.join(dir, 'worker-log.jsonl');
  writeFileSync(cfgFile, JSON.stringify(config), 'utf8');
  writeFileSync(logFile, '', 'utf8');
  writeFileSync(script, `
import { readFileSync, appendFileSync } from 'node:fs';
const cfg = JSON.parse(readFileSync(${JSON.stringify(cfgFile)}, 'utf8'));
const log = o => { const line = JSON.stringify({ t: Date.now(), ...o }) + '\\n'; for (let i = 0; i < 20; i++) { try { appendFileSync(${JSON.stringify(logFile)}, line); return; } catch { /* transient Windows file lock (AV/indexer): retry, never kill the frame queue */ } } };
log({ k: 'start', pid: process.pid });
const emit = o => process.stdout.write(JSON.stringify({ wallMs: Date.now(), ...o }) + '\\n');
if (cfg.neverReady) { setInterval(() => {}, 1000); }
else setTimeout(() => emit({ ev: 'ready', engine: 'moonshine-small', loadSeconds: 0.04 }), cfg.readyDelayMs || 0);
let buf = Buffer.alloc(0), streamId = null, audioMs = 0, voicedMs = 0, chunks = 0, finalDone = false;
function rms(payload) { let s = 0; const n = payload.length >> 1; for (let i = 0; i < n; i++) { const v = payload.readInt16LE(i * 2) / 32768; s += v * v; } return Math.sqrt(s / Math.max(1, n)); }
function frame(kind, payload) {
  if (kind === 'B') { streamId = (payload.length ? JSON.parse(payload.toString('utf8')).streamId : null) || 's'; audioMs = voicedMs = chunks = 0; finalDone = false; log({ k: 'B' }); return; }
  if (kind === 'A' && streamId) {
    chunks++; const dur = payload.length / 32; audioMs += dur; const voiced = rms(payload) >= 0.012; if (voiced) voicedMs += dur;
    log({ k: 'A', audioMs, voicedMs });
    if (cfg.finalAtVoicedMs && !finalDone && voicedMs >= cfg.finalAtVoicedMs) { finalDone = true; emit({ ev: 'final', streamId, line: '0:1', text: cfg.firstFinal || 'What is dependency injection?', audioMs }); }
    else if (voiced && !finalDone && chunks % 3 === 0) emit({ ev: 'partial', streamId, line: '0:1', text: 'What is dependency', audioMs });
    else if (voiced && finalDone && chunks % 3 === 0) emit({ ev: 'partial', streamId, line: '0:2', text: 'And how does that interact with', audioMs });
    if (chunks % 2 === 0) emit({ ev: 'progress', streamId, audioMs, chunkMs: 5 });   // like the real worker: progress even during silence
    if (cfg.crashAtVoicedMs && voicedMs >= cfg.crashAtVoicedMs) { log({ k: 'crash' }); process.exit(1); }
    return;
  }
  if (kind === 'E' && streamId) { const id = streamId; streamId = null; emit({ ev: 'ended', streamId: id }); return; }
  if (kind === 'Q') process.exit(0);
}
let queue = Promise.resolve();
process.stdin.on('data', chunk => {
  buf = Buffer.concat([buf, chunk]);
  while (buf.length >= 5) {
    const len = buf.readUInt32LE(1); if (buf.length < 5 + len) break;
    const kind = buf.subarray(0, 1).toString('latin1'), payload = buf.subarray(5, 5 + len); buf = buf.subarray(5 + len);
    queue = queue.then(() => frame(kind, payload));
  }
});
`, 'utf8');
  const readLog = () => readFileSync(logFile, 'utf8').split('\n').filter(Boolean).map(l => JSON.parse(l));
  return { script, readLog };
}

function voicedMsOfWav(bytes) {
  const hdr = parseWavHeader(bytes);
  assert.ok(hdr, 'Whisper must receive a valid PCM16 mono WAV');
  assert.equal(hdr.sampleRate, 16000);
  const pcm = new Int16Array(bytes.buffer.slice(bytes.byteOffset + 44, bytes.byteOffset + 44 + hdr.samples * 2));
  let voiced = 0;
  for (let i = 0; i + 1600 <= pcm.length; i += 1600) {
    let s = 0; for (let j = 0; j < 1600; j++) { const v = pcm[i + j] / 32768; s += v * v; }
    if (Math.sqrt(s / 1600) >= 0.012) voiced += 100;
  }
  return { voicedMs: voiced, seconds: hdr.seconds };
}

async function scenario({ workerConfig, env = {}, whisperTexts = [] }, body) {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'il-fb-'));
  const { script, readLog } = writeWorker(dir, workerConfig);
  const fullEnv = { STREAMING_CAPTIONS: '1', STREAMING_PYTHON_EXE: process.execPath, ...env };
  const streaming = new StreamingTranscriber({ env: fullEnv, scriptPath: script, spawnFn: (exe, args, opts) => spawn(exe, args.filter(a => a !== '-u'), opts) });
  const whisper = { calls: [], warmups: 0 };
  const speech = {
    status: 'pronto', queueDepth: 0,
    async warmup() { whisper.warmups++; return { status: 'pronto', loadSeconds: 0.05 }; },
    async transcribe(buffer) {
      const bytes = new Uint8Array(buffer);
      const isWav = String.fromCharCode(...bytes.subarray(0, 4)) === 'RIFF';
      whisper.calls.push({ at: Date.now(), isWav, bytes: isWav ? bytes : null, size: bytes.length });
      const text = whisperTexts[whisper.calls.length - 1] ?? 'Whisper text number ' + whisper.calls.length + '.';
      return { text, seconds: 0.1, decodeMs: 5, inferMs: 50, audioSeconds: 1, queueWaitMs: 0, serverTotalMs: 60, profile: 'interview' };
    },
  };
  // Answer generation is injected so these tests never depend on (or are hidden by) a locally running Ollama.
  // The stub also records which questions reach the answer pipeline, proving only finalized text can trigger one.
  const answers = { questions: [] };
  const ndjson = lines => (async function* () { for (const l of lines) yield Buffer.from(JSON.stringify(l) + '\n'); })();
  const answerStream = async request => {
    answers.questions.push(request.question);
    return ndjson([{ message: { content: 'Stub answer.' } }, { done: true, eval_count: 2, eval_duration: 1e6, prompt_eval_count: 1, prompt_eval_duration: 1e6, total_duration: 2e6, load_duration: 0 }]);
  };
  const answer = async request => { answers.questions.push(request.question); return 'Stub answer.'; };
  const health = async () => ({ online: true, modelInstalled: true });
  const app = createApp({ speech, streaming, match: () => null, answer, answerStream, health });
  const server = http.createServer(app);
  const gw = attachStreamingAsr(server, { streaming, env: fullEnv });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  const chrome = await launchChromium();
  const page = {
    snapshot: () => chrome.evaluate('window.__interviewLabStreaming.snapshot()'),
    lines: () => chrome.evaluate(`[...document.querySelectorAll('#transcript .line')].map(l => ({ live: l.classList.contains('live'), text: l.querySelector('span')?.textContent || '' }))`),
    finalTexts: async () => (await page.lines()).filter(l => !l.live).map(l => l.text),
    voice: on => chrome.evaluate(`window.__setVoiceActive(${on})`),
    /** Total time the synthetic interviewer was audible, timestamped inside the page (immune to Node-side scheduling jitter under load). */
    voicedMsSoFar: () => chrome.evaluate(`(() => { let on = null, total = 0; for (const [t, a] of window.__voiceEvents) { if (a && on === null) on = t; else if (!a && on !== null) { total += t - on; on = null; } } return on !== null ? total + performance.now() - on : total; })()`),
    async start() {
      await chrome.goto(`http://127.0.0.1:${port}/`);
      await chrome.waitFor('typeof window.__interviewLabStreaming?.snapshot === "function"');
      await chrome.waitFor('window.__interviewLabStreaming.snapshot().enabled === true');
      await chrome.evaluate(`
        ${SYNTHETIC_CAPTURE_SCRIPT}
        window.__sockets = []; const NativeWS = window.WebSocket;
        window.WebSocket = class extends NativeWS { constructor(...a) { super(...a); window.__sockets.push(this); } };
        { const orig = window.__setVoiceActive; window.__voiceEvents = []; window.__setVoiceActive = on => { window.__voiceEvents.push([performance.now(), Boolean(on)]); orig(on); }; }
        window.__unhandled = []; addEventListener('unhandledrejection', e => window.__unhandled.push(String(e.reason)));
        document.getElementById('resume').value = 'Senior Engineer using C# and Angular.';
        document.getElementById('consent').checked = true;
        document.getElementById('startBtn').click();`);
      await chrome.waitFor('window.__interviewLabStreaming.snapshot().active === true');
    },
  };
  try { await body({ chrome, page, whisper, readLog, streaming, gw, answers }); }
  catch (error) {                                                  // make any flake self-diagnosing
    let diag = {};
    try { diag = { snapshot: await page.snapshot(), workerTail: readLog().slice(-5), workerTimeline: (() => { const l = readLog(), a = l.filter(e => e.k === 'A'); let gap = 0; for (let i = 1; i < a.length; i++) gap = Math.max(gap, a[i].t - a[i - 1].t); return { events: l.length, frames: a.length, maxFrameGapMs: gap, firstB: l.find(e => e.k === 'B')?.t, lastA: a.at(-1)?.t, now: Date.now() }; })(), metrics: await chrome.evaluate('window.__interviewLabMetrics.slice(-8)'), whisperCalls: whisper.calls.length, answerQuestions: answers.questions, consoleErrors: chrome.consoleErrors }; } catch { /* page already gone */ }
    error.message += `
DIAG ${JSON.stringify(diag)}`;
    throw error;
  } finally {
    await teardownResources(
      () => chrome.close(),
      () => gw.close(),
      () => streaming.close(),
      () => { server.closeAllConnections?.(); server.close(); },
      () => rmSync(dir, { recursive: true, force: true }),
    );
  }
}

const skip = !CHROME_BIN;

test('Real Chromium: worker crash while the interviewer keeps talking bridges the unfinalized speech to Whisper exactly once', { skip }, async () => {
  await scenario({
    workerConfig: { finalAtVoicedMs: 1500, crashAtVoicedMs: 3000, firstFinal: 'What is dependency injection?' },
    whisperTexts: ['And how does that interact with scoped lifetimes?', 'A later question about caching.'],
  }, async ({ chrome, page, whisper, readLog, answers }) => {
    await page.start();
    await chrome.waitFor('window.__interviewLabStreaming.snapshot().stats?.engine === "moonshine-small"', 15_000);
    await page.voice(true);                                        // continuous speech: no silence anywhere around the failure
    await chrome.waitFor('window.__interviewLabStreaming.snapshot().asrMode === "whisper-fallback"', 15_000);
    await sleep(900);                                              // still talking after the fallback
    await page.voice(false);
    const totalVoicedMs = await page.voicedMsSoFar();
    await chrome.waitFor('window.__interviewLabStreaming.snapshot().bridging === false && window.__interviewLabStreaming.snapshot().transcriptCount >= 2', 15_000);
    await sleep(300);

    assert.ok(readLog().some(e => e.k === 'crash'), 'the worker really died mid-speech');
    assert.equal(whisper.calls.length, 1, 'one bridged utterance -> exactly one Whisper job (no seam, no duplicate)');
    assert.equal(whisper.calls[0].isWav, true);
    const { voicedMs } = voicedMsOfWav(whisper.calls[0].bytes);
    const expected = totalVoicedMs - 1500;                         // speech after the last streaming final
    assert.ok(voicedMs >= expected - 600, `bridge must contain all unfinalized speech: ${voicedMs} ms voiced vs ~${expected} ms expected`);
    assert.ok(voicedMs <= expected + 600, `bridge must not replay already-finalized speech: ${voicedMs} ms voiced vs ~${expected} ms expected`);
    assert.deepEqual(await page.finalTexts(), ['What is dependency injection?', 'And how does that interact with scoped lifetimes?'],
      'already-finalized streaming text kept, bridged text appended once, no phantom provisional line');
    assert.equal((await page.lines()).some(l => l.live), false, 'frozen provisional caption replaced by the Whisper result');
    const snap = await page.snapshot();
    assert.equal(snap.transcriptCount, 2, 'no duplicate transcript entries');
    await chrome.waitFor('document.querySelectorAll("#answers .answer-card").length >= 1', 10_000);
    const finals = new Set(['What is dependency injection?', 'And how does that interact with scoped lifetimes?']);
    assert.ok(answers.questions.length >= 1 && answers.questions.every(q => [...finals].some(f => q.includes(f.replace(/[?]$/, '')))),
      `only finalized, validated text may reach the answer pipeline: ${JSON.stringify(answers.questions)}`);

    // After the bridge the normal MediaRecorder path takes over.
    await page.voice(true); await sleep(1500); await page.voice(false);
    await chrome.waitFor('document.querySelectorAll("#transcript .line").length >= 3', 12_000);
    assert.equal(whisper.calls.length, 2);
    assert.equal(whisper.calls[1].isWav, false, 'post-bridge audio flows through the existing WebM recorder');
    assert.deepEqual(await chrome.evaluate('window.__unhandled'), []);
    assert.deepEqual(chrome.consoleErrors, []);
  });
});

test('Real Chromium: delayed worker startup does not burst audio after `begun` and does not cause a false backlog fallback', { skip }, async () => {
  await scenario({
    workerConfig: { readyDelayMs: 3000 },
    // The cap must sit well above scheduler/GC/AV stalls of the shared CI runner (a 1.5 s cap tripped once on a loaded machine: the fake worker
    // drained a 1.6 s backlog in 1 ms after a stall). It still sits far below the 5 s+ burst the old code produced, and the burst is asserted directly below.
    env: { STREAMING_MAX_BACKLOG_MS: '3000' },
    whisperTexts: ['Tell me about your experience with Angular.'],
  }, async ({ chrome, page, whisper, readLog }) => {
    await page.start();
    await page.voice(true);                                        // interviewer speaks while the worker is still loading
    await sleep(2200);
    await page.voice(false);
    await chrome.waitFor('window.__interviewLabStreaming.snapshot().stats?.engine === "moonshine-small"', 15_000);
    await sleep(1200);
    // Synchronize on the real condition (the worker has processed the stream-begin frame) instead of assuming `begun` implies it.
    await waitUntil(() => readLog().some(e => e.k === 'B'), 10_000, 'worker never logged the stream-begin frame');
    const log = readLog();
    const b = log.find(e => e.k === 'B');
    assert.ok(b, 'worker received the stream');
    const burst = log.filter(e => e.k === 'A' && e.t - b.t <= 250).length;
    assert.ok(burst <= 6, `no burst of buffered PCM right after begun (got ${burst} frames within 250 ms)`);
    const snap = await page.snapshot();
    assert.equal(snap.asrMode, 'streaming', `startup delay must not cause fallback (got ${snap.fallbackReason})`);
    assert.ok(snap.stats.prerollFrames <= 5);
    // Speech older than the pre-roll is recovered through Whisper once instead of being dropped.
    await chrome.waitFor('document.querySelectorAll("#transcript .line").length >= 1', 12_000);
    assert.equal(whisper.calls.length, 1);
    assert.equal(whisper.calls[0].isWav, true);
    assert.ok(voicedMsOfWav(whisper.calls[0].bytes).voicedMs >= 1000, 'startup speech preserved');
    assert.ok(whisper.warmups >= 1, 'Whisper was warmed on demand because of the slow startup');
    assert.deepEqual(chrome.consoleErrors, []);
  });
});

test('Real Chromium: worker startup timeout while the interviewer is already speaking still reaches Whisper', { skip }, async () => {
  await scenario({
    workerConfig: { neverReady: true },
    env: { STREAMING_STARTUP_TIMEOUT_MS: '1500' },
    whisperTexts: ['Why do you want this job?'],
  }, async ({ chrome, page, whisper }) => {
    await page.start();
    await page.voice(true);
    await chrome.waitFor('window.__interviewLabStreaming.snapshot().asrMode === "whisper-fallback"', 20_000);
    await sleep(700);
    await page.voice(false);
    await chrome.waitFor('document.querySelectorAll("#transcript .line").length >= 1', 15_000);
    assert.equal(whisper.calls.length, 1);
    assert.ok(voicedMsOfWav(whisper.calls[0].bytes).voicedMs >= 1800, 'speech from before the timeout and after it is one continuous clip');
    assert.deepEqual(await page.finalTexts(), ['Why do you want this job?']);
    assert.deepEqual(chrome.consoleErrors, []);
  });
});

for (const trigger of ['client_backlog', 'socket_closed']) {
  test(`Real Chromium: ${trigger} mid-sentence is lossless`, { skip }, async () => {
    await scenario({
      workerConfig: { finalAtVoicedMs: 1200 },
      whisperTexts: ['How does that interact with scoped lifetimes?'],
    }, async ({ chrome, page, whisper }) => {
      await page.start();
      await chrome.waitFor('window.__interviewLabStreaming.snapshot().stats?.engine === "moonshine-small"', 15_000);
      await page.voice(true);
      await chrome.waitFor('window.__interviewLabStreaming.snapshot().stats.finals >= 1', 10_000);
      await sleep(600);
      if (trigger === 'client_backlog') {
        // Real WebSocket, real worklet: only the congestion signal is forced, by making bufferedAmount report a full buffer.
        await chrome.evaluate('Object.defineProperty(window.__sockets.at(-1), "bufferedAmount", { get: () => 1e7 })');
      } else {
        await chrome.evaluate('window.__sockets.at(-1).close()');
      }
      await chrome.waitFor('window.__interviewLabStreaming.snapshot().asrMode === "whisper-fallback"', 10_000);
      await sleep(800);
      await page.voice(false);
      const totalVoicedMs = await page.voicedMsSoFar();
      await chrome.waitFor('window.__interviewLabStreaming.snapshot().transcriptCount >= 2 && window.__interviewLabStreaming.snapshot().bridging === false', 15_000);
      const snap = await page.snapshot();
      assert.equal(snap.fallbackReason, trigger);
      assert.equal(whisper.calls.length, 1);
      const { voicedMs } = voicedMsOfWav(whisper.calls[0].bytes);
      assert.ok(Math.abs(voicedMs - (totalVoicedMs - 1200)) <= 700, `bridge holds the unfinalized speech only (${voicedMs} ms vs ~${totalVoicedMs - 1200})`);
      assert.equal(snap.transcriptCount, 2);
      assert.equal((await page.finalTexts()).length, 2);
      assert.deepEqual(await chrome.evaluate('window.__unhandled'), []);
    });
  });
}
