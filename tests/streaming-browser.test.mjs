import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createApp } from '../server/app.mjs';
import { StreamingTranscriber, attachStreamingAsr } from '../server/streaming-asr.mjs';

import { CHROME_BIN, launchChromium, SYNTHETIC_CAPTURE_SCRIPT, teardownResources } from './helpers/chromium.mjs';

function makeBrowserWorkerScript(dir) {
  const script = path.join(dir, 'browser-worker.mjs');
  const modeFile = path.join(dir, 'mode.txt');
  writeFileSync(modeFile, 'normal', 'utf8');
  const source = `
import { readFileSync } from 'node:fs';
const modeFile = ${JSON.stringify(modeFile)};
const emit = obj => process.stdout.write(JSON.stringify({ wallMs: Date.now(), ...obj }) + '\\n');
emit({ ev: 'ready', engine: 'moonshine-small', loadSeconds: 0.04 });

let buf = Buffer.alloc(0);
let streamId = null;
let audioMs = 0;
let chunks = 0;
let queue = Promise.resolve();

function mode() {
  try { return readFileSync(modeFile, 'utf8').trim(); } catch { return 'normal'; }
}

function handleFrame(kind, payload) {
  if (kind === 'B') {
    const meta = payload.length ? JSON.parse(payload.toString('utf8')) : {};
    streamId = meta.streamId || 's';
    audioMs = 0;
    chunks = 0;
    return;
  }
  if (kind === 'A' && streamId) {
    chunks++;
    const dur = payload.length / 32;
    const m = mode();
    if (m === 'slow_after_first_final') {
      if (chunks === 1) {
        audioMs += dur;
        emit({ ev: 'partial', streamId, line: '0:1', text: 'What is', audioMs });
        return;
      }
      if (chunks === 2) {
        audioMs += dur;
        emit({ ev: 'final', streamId, line: '0:1', text: 'What is CQRS?', audioMs });
        return;
      }
      if (chunks === 3) {
        audioMs += dur;
        emit({ ev: 'partial', streamId, line: '0:2', text: 'Unfinished partial before lag', audioMs });
      }
      return new Promise(resolve => setTimeout(() => {
        audioMs += dur;
        emit({ ev: 'progress', streamId, audioMs, chunkMs: 260 });
        resolve();
      }, 260));
    }
    audioMs += dur;
    // Stage 1: partial only for "In Angular," (chunks 2..3), final at chunk 5
    if (chunks === 2) emit({ ev: 'partial', streamId, line: '0:1', text: 'In', audioMs });
    if (chunks === 3) emit({ ev: 'partial', streamId, line: '0:1', text: 'In Angular,', audioMs });
    if (chunks === 5) emit({ ev: 'final', streamId, line: '0:1', text: 'In Angular,', audioMs });
    // Stage 2: continuation partials (chunks 7..9), final at chunk 11
    if (chunks === 7) emit({ ev: 'partial', streamId, line: '0:2', text: 'How do you avoid', audioMs });
    if (chunks === 8) emit({ ev: 'partial', streamId, line: '0:2', text: 'How do you avoid memory leaks', audioMs });
    if (chunks === 9) emit({ ev: 'partial', streamId, line: '0:2', text: 'How do you avoid memory leaks with rxjs', audioMs });
    if (chunks === 11) emit({ ev: 'final', streamId, line: '0:2', text: 'How do you avoid memory leaks with rxjs observable subscriptions', audioMs });
    // Stage 3: stream reset event + disjoint back-to-back question at chunk 38 (~3.8s later, after first settles)
    if (chunks === 20) emit({ ev: 'reset', streamId, gen: 1, resetMs: 11.2, audioMs });
    if (chunks === 36) emit({ ev: 'partial', streamId, line: '1:1', text: 'What is dependency', audioMs });
    if (chunks === 38) emit({ ev: 'final', streamId, line: '1:1', text: 'What is dependency injection?', audioMs });
    if (chunks % 4 === 0) emit({ ev: 'progress', streamId, audioMs, chunkMs: 7 });
    return;
  }
  if (kind === 'E' && streamId) {
    const id = streamId;
    streamId = null;
    emit({ ev: 'ended', streamId: id });
    return;
  }
  if (kind === 'Q') process.exit(0);
}

process.stdin.on('data', chunk => {
  buf = Buffer.concat([buf, chunk]);
  while (buf.length >= 5) {
    const len = buf.readUInt32LE(1);
    if (buf.length < 5 + len) break;
    const kind = buf.subarray(0, 1).toString('latin1');
    const payload = buf.subarray(5, 5 + len);
    buf = buf.subarray(5 + len);
    queue = queue.then(() => handleFrame(kind, payload));
  }
});
`;
  writeFileSync(script, source, 'utf8');
  return { script, modeFile };
}

test('Real Chromium: flag OFF preserves Whisper MediaRecorder path with zero WS streaming', { skip: !CHROME_BIN }, async () => {
  let transcribeCalls = 0;
  const fakeSpeech = {
    status: 'pronto',
    queueDepth: 0,
    async warmup() { return { status: 'pronto', loadSeconds: 0.05 }; },
    async transcribe() {
      transcribeCalls++;
      return { text: 'What is dependency injection?', seconds: 0.1, decodeMs: 5, inferMs: 80, audioSeconds: 1.5, queueWaitMs: 0, serverTotalMs: 90, profile: 'interview' };
    },
  };
  const streaming = new StreamingTranscriber({ env: { STREAMING_CAPTIONS: '0' } });
  const app = createApp({
    speech: fakeSpeech,
    streaming,
    match: q => q.toLowerCase().includes('dependency injection')
      ? { intent: 'dependency_injection', kind: 'concept', confidence: 0.98, mode: 'direct', answer: 'DI supplies dependencies externally.', blend: false, follow: [], latencyMs: 1 }
      : null,
  });
  const server = http.createServer(app);
  const gw = attachStreamingAsr(server, { streaming, env: {} });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  const chrome = await launchChromium();

  try {
    await chrome.goto(`http://127.0.0.1:${port}/`);
    await chrome.waitFor('document.getElementById("apiStatus").textContent.length > 0');
    await chrome.evaluate(`
      ${SYNTHETIC_CAPTURE_SCRIPT}
      document.getElementById('resume').value = 'Senior Engineer using C# and Angular.';
      document.getElementById('consent').checked = true;
      document.getElementById('startBtn').click();
    `);
    await chrome.waitFor('window.__interviewLabStreaming.snapshot().active === true');
    const snap = await chrome.evaluate('window.__interviewLabStreaming.snapshot()');
    assert.equal(snap.enabled, false);
    assert.equal(snap.asrMode, 'whisper');

    // Produce 1.4s of synthetic voice then 1.0s silence -> Endpointer cuts WebM -> /api/transcribe
    await chrome.evaluate('window.__setVoiceActive(true)');
    await new Promise(r => setTimeout(r, 1500));
    await chrome.evaluate('window.__setVoiceActive(false)');
    await chrome.waitFor('document.querySelectorAll("#transcript .line").length >= 1', 8000);
    assert.ok(transcribeCalls >= 1, 'Whisper /api/transcribe must handle audio when flag is OFF');

    // Stop cleans up all tracks & restores buttons
    await chrome.evaluate('document.getElementById("stopBtn").click()');
    await chrome.waitFor('document.getElementById("startBtn").disabled === false');
    const ended = await chrome.evaluate('window.__synthTracks.every(t => t.readyState === "ended")');
    assert.equal(ended, true, 'all captured MediaStream tracks must stop on Stop');
  } finally {
    await teardownResources(
      () => chrome.close(),
      () => gw.close(),
      () => streaming.close(),
      () => { server.closeAllConnections?.(); server.close(); },
    );
  }
});

test('Real Chromium: AudioWorklet -> WS streaming renders provisional captions, replaces finals in-place, groups "In Angular," and aligns answers without cross-topic merge', { skip: !CHROME_BIN }, async () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'il-browser-'));
  const { script } = makeBrowserWorkerScript(dir);
  const env = { STREAMING_CAPTIONS: '1', STREAMING_PYTHON_EXE: process.execPath };
  const streaming = new StreamingTranscriber({
    env,
    scriptPath: script,
    spawnFn: (exe, args, opts) => spawn(exe, args.filter(a => a !== '-u'), opts),
  });
  const answeredQuestions = [];
  const fakeSpeech = {
    status: 'pronto',
    queueDepth: 0,
    async warmup() { return { status: 'pronto', loadSeconds: 0.05 }; },
    async transcribe() { throw new Error('Whisper should not run while streaming is healthy'); },
  };
  const app = createApp({
    speech: fakeSpeech,
    streaming,
    match: q => {
      answeredQuestions.push(q);
      if (q.toLowerCase().includes('rxjs')) {
        return { intent: 'rxjs_memory', kind: 'concept', confidence: 0.96, mode: 'direct', answer: 'In Angular, unsubscribe using takeUntilDestroyed or the async pipe.', blend: false, follow: [], latencyMs: 1 };
      }
      if (q.toLowerCase().includes('dependency injection')) {
        return { intent: 'dependency_injection', kind: 'concept', confidence: 0.98, mode: 'direct', answer: 'DI supplies dependencies externally.', blend: false, follow: [], latencyMs: 1 };
      }
      return null;
    },
  });
  const server = http.createServer(app);
  const gw = attachStreamingAsr(server, { streaming, env });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  const chrome = await launchChromium();

  try {
    await chrome.goto(`http://127.0.0.1:${port}/`);
    await chrome.waitFor('window.__interviewLabStreaming.snapshot().enabled === true');
    await chrome.evaluate(`
      ${SYNTHETIC_CAPTURE_SCRIPT}
      window.__observedLiveNode = false;
      window.__observedAnswersWhileProvisional = 0;
      const obs = new MutationObserver(() => {
        const live = document.querySelector('#transcript .line.live[data-caption-state="provisional"]');
        if (live) {
          window.__observedLiveNode = true;
          if (document.querySelectorAll('#answers .answer-card').length > 0 && document.querySelectorAll('#transcript .line[data-caption-state="final"]').length === 0) {
            window.__observedAnswersWhileProvisional++;
          }
        }
      });
      obs.observe(document.getElementById('transcript'), { childList: true, subtree: true, characterData: true, attributes: true });
      document.getElementById('resume').value = 'Senior Engineer using C# and Angular.';
      document.getElementById('consent').checked = true;
      document.getElementById('startBtn').click();
    `);

    // Wait for both questions (Angular/RxJS grouped with "In Angular," AND disjoint DI question) to render as separate cards
    if (process.env.STUDIO_SCREENSHOT_DIR) {
      await chrome.send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 940, deviceScaleFactor: 1, mobile: false });
      await chrome.waitFor("document.querySelector('#transcript .line.live')");
      const { data } = await chrome.send('Page.captureScreenshot');
      writeFileSync(path.join(process.env.STUDIO_SCREENSHOT_DIR, 'live-transcription.png'), Buffer.from(data, 'base64'));
    }
    await chrome.waitFor('document.querySelectorAll("#answers .answer-card").length >= 2', 14_000);
    const state = await chrome.evaluate(`({
      liveObserved: window.__observedLiveNode,
      answersWhileProvisional: window.__observedAnswersWhileProvisional,
      liveRemaining: document.querySelectorAll('#transcript .line.live').length,
      finalLines: [...document.querySelectorAll('#transcript .line[data-caption-state="final"] span')].map(s => s.textContent),
      cardQuestions: [...document.querySelectorAll('#answers .answer-question')].map(el => el.textContent),
      snap: window.__interviewLabStreaming.snapshot(),
    })`);

    assert.equal(state.liveObserved, true, 'must render provisional .line.live node in real Chromium DOM');
    assert.equal(state.answersWhileProvisional, 0, 'provisional captions must NEVER trigger an interview answer');
    assert.equal(state.liveRemaining, 0, 'all finalized captions must replace live node in-place');
    assert.deepEqual(state.finalLines, [
      'In Angular,',
      'How do you avoid memory leaks with rxjs observable subscriptions',
      'What is dependency injection?',
    ], 'finals must appear in exact order with zero duplicate lines');
    assert.equal(state.snap.asrMode, 'streaming');
    assert.ok(state.snap.stats.framesSent >= 30, `real AudioWorklet must send PCM16 frames (sent=${state.snap.stats.framesSent})`);
    assert.equal(state.snap.stats.resets, 1, 'stream reset metadata must propagate');

    // Cards are prepended (newest first): verify BOTH separate questions exist and "In Angular," was preserved!
    assert.ok(
      state.cardQuestions.some(q => q.includes('In Angular, How do you avoid memory leaks with rxjs observable subscriptions')),
      `expected grouped "In Angular," question card; got ${JSON.stringify(state.cardQuestions)}`
    );
    assert.ok(
      state.cardQuestions.some(q => q.includes('What is dependency injection?') && !q.includes('Angular')),
      `expected separate DI question card without cross-topic merge; got ${JSON.stringify(state.cardQuestions)}`
    );

    // Stop & verify browser resource cleanup
    await chrome.evaluate('document.getElementById("stopBtn").click()');
    await chrome.waitFor('document.getElementById("startBtn").disabled === false');
    const cleaned = await chrome.evaluate(`({
      tracksEnded: window.__synthTracks.every(t => t.readyState === 'ended'),
      active: window.__interviewLabStreaming.snapshot().active,
    })`);
    assert.equal(cleaned.tracksEnded, true);
    assert.equal(cleaned.active, false);
    assert.deepEqual(chrome.consoleErrors, [], `unexpected browser console errors: ${chrome.consoleErrors.join('; ')}`);
  } finally {
    await teardownResources(
      () => chrome.close(),
      () => gw.close(),
      () => streaming.close(),
      () => { server.closeAllConnections?.(); server.close(); },
      () => rmSync(dir, { recursive: true, force: true }),
    );
  }
});

test('Real Chromium: natural worker backlog triggers live Whisper fallback without duplicate finals and recovers cleanly on restart', { skip: !CHROME_BIN }, async () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'il-fallback-'));
  const { script, modeFile } = makeBrowserWorkerScript(dir);
  writeFileSync(modeFile, 'slow_after_first_final', 'utf8');
  const env = { STREAMING_CAPTIONS: '1', STREAMING_PYTHON_EXE: process.execPath, STREAMING_MAX_BACKLOG_MS: '500' };
  const streaming = new StreamingTranscriber({
    env,
    scriptPath: script,
    spawnFn: (exe, args, opts) => spawn(exe, args.filter(a => a !== '-u'), opts),
  });
  let whisperCalls = 0;
  const fakeSpeech = {
    status: 'pronto',
    queueDepth: 0,
    async warmup() { return { status: 'pronto', loadSeconds: 0.05 }; },
    async transcribe() {
      whisperCalls++;
      return { text: 'What is SOLID?', seconds: 0.1, decodeMs: 5, inferMs: 60, audioSeconds: 1.4, queueWaitMs: 0, serverTotalMs: 70, profile: 'interview' };
    },
  };
  const app = createApp({
    speech: fakeSpeech,
    streaming,
    match: q => ({ intent: 'concept_test', kind: 'concept', confidence: 0.95, mode: 'direct', answer: `Answer for ${q}`, blend: false, follow: [], latencyMs: 1 }),
  });
  const server = http.createServer(app);
  const gw = attachStreamingAsr(server, { streaming, env });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  const chrome = await launchChromium();

  try {
    await chrome.goto(`http://127.0.0.1:${port}/`);
    await chrome.waitFor('window.__interviewLabStreaming.snapshot().enabled === true');
    await chrome.evaluate(`
      ${SYNTHETIC_CAPTURE_SCRIPT}
      document.getElementById('resume').value = 'Senior Engineer.';
      document.getElementById('consent').checked = true;
      document.getElementById('startBtn').click();
    `);

    // Natural backlog triggers server 'lagged' -> browser switches seamlessly to whisper-fallback!
    await chrome.waitFor('window.__interviewLabStreaming.snapshot().asrMode === "whisper-fallback"', 10_000);
    const afterFallback = await chrome.evaluate(`({
      snap: window.__interviewLabStreaming.snapshot(),
      displayMediaCalls: window.__displayMediaCalls,
      liveRemaining: document.querySelectorAll('#transcript .line.live').length,
      lines: [...document.querySelectorAll('#transcript .line span')].map(s => s.textContent),
      statsText: document.getElementById('captureStats').textContent,
    })`);
    assert.equal(afterFallback.snap.fallbackReason, 'worker_backlog');
    assert.equal(afterFallback.snap.fallbackRecoverable, true);
    assert.equal(afterFallback.displayMediaCalls, 1, 'fallback must reuse existing tab stream without re-prompting user');
    assert.equal(afterFallback.liveRemaining, 0, 'unfinalized provisional line must be discarded on fallback');
    assert.deepEqual(afterFallback.lines, ['What is CQRS?'], 'finalized line before fallback must remain once with zero duplicates');
    assert.match(afterFallback.statsText, /Whisper \(fallback: worker_backlog\)/);

    // Speak after fallback -> real MediaRecorder captures WebM -> Whisper /api/transcribe produces next line without duplicating CQRS!
    await chrome.evaluate('window.__setVoiceActive(true)');
    await new Promise(r => setTimeout(r, 1500));
    await chrome.evaluate('window.__setVoiceActive(false)');
    await chrome.waitFor('document.querySelectorAll("#transcript .line").length >= 2', 8000);
    const linesAfterWhisper = await chrome.evaluate('[...document.querySelectorAll("#transcript .line span")].map(s => s.textContent)');
    assert.ok(whisperCalls >= 1, 'Whisper must take over seamlessly after fallback');
    assert.equal(linesAfterWhisper.filter(l => l === 'What is CQRS?').length, 1, 'no duplicate CQRS line after fallback');
    assert.ok(linesAfterWhisper.includes('What is SOLID?'), 'Whisper fallback must continue transcribing the active session');

    // Stop -> worker becomes healthy -> Start again recovers cleanly on streaming!
    await chrome.evaluate('document.getElementById("stopBtn").click()');
    await chrome.waitFor('document.getElementById("startBtn").disabled === false');
    writeFileSync(modeFile, 'normal', 'utf8');
    await chrome.evaluate('document.getElementById("startBtn").click()');
    await chrome.waitFor('window.__interviewLabStreaming.snapshot().asrMode === "streaming" && window.__interviewLabStreaming.snapshot().stats?.framesSent > 0', 8000);
    const recovered = await chrome.evaluate('window.__interviewLabStreaming.snapshot()');
    assert.equal(recovered.asrMode, 'streaming', 'next capture session must recover cleanly to streaming');
    assert.equal(recovered.fallbackReason, null);
    await chrome.evaluate('document.getElementById("stopBtn").click()');
  } finally {
    await teardownResources(
      () => chrome.close(),
      () => gw.close(),
      () => streaming.close(),
      () => { server.closeAllConnections?.(); server.close(); },
      () => rmSync(dir, { recursive: true, force: true }),
    );
  }
});

test('Real Chromium: slow /api/tuning does not block app.js module init or window.__interviewLabStreaming readiness', { skip: !CHROME_BIN }, async () => {
  const streaming = new StreamingTranscriber({ env: { STREAMING_CAPTIONS: '0' } });
  const app = createApp({
    streaming,
    speech: { status: 'pronto', queueDepth: 0, async warmup() { return { status: 'pronto', loadSeconds: 0.01 }; } },
  });
  let tuningServed = false;
  const server = http.createServer((req, res) => {
    if (req.url === '/api/tuning') {
      setTimeout(() => { tuningServed = true; app(req, res); }, 250);
      return;
    }
    app(req, res);
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  const chrome = await launchChromium();
  try {
    await chrome.goto(`http://127.0.0.1:${port}/`);
    // Immediately after goto(), hooks and DOM wiring must already exist even while /api/tuning is still pending.
    const immediate = await chrome.evaluate(`({
      hasStreamingHook: typeof window.__interviewLabStreaming?.snapshot === 'function',
      hasLlmHook: typeof window.__interviewLabLlm?.snapshot === 'function',
      snap: window.__interviewLabStreaming.snapshot(),
    })`);
    assert.equal(immediate.hasStreamingHook, true, 'window.__interviewLabStreaming must exist immediately after goto()');
    assert.equal(immediate.hasLlmHook, true, 'window.__interviewLabLlm must exist immediately after goto()');
    assert.equal(immediate.snap.enabled, false);
    assert.equal(immediate.snap.active, false);
    await chrome.waitFor('document.getElementById("apiStatus").textContent.length > 0', 8000);
    await new Promise(r => setTimeout(r, 300));
    assert.equal(tuningServed, true, '/api/tuning must still complete asynchronously');
    assert.deepEqual(chrome.consoleErrors, [], `unexpected browser console errors: ${chrome.consoleErrors.join('; ')}`);
  } finally {
    await teardownResources(
      () => chrome.close(),
      () => streaming.close(),
      () => { server.closeAllConnections?.(); server.close(); },
    );
  }
});
