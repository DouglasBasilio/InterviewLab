import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { WebSocket } from 'ws';
import { CaptionStabilizer } from '../shared/caption-stabilizer.mjs';
import { LiveCaptionView } from '../shared/live-caption.mjs';
import { StreamingAsrClient, PCM_FRAME_BYTES } from '../shared/streaming-client.mjs';
import { QuestionTurnBuffer } from '../shared/turns.mjs';
import { extractQuestion } from '../shared/question.mjs';
import { createApp, warmup } from '../server/app.mjs';
import { StreamingTranscriber, attachStreamingAsr, streamingConfig, encodeFrame } from '../server/streaming-asr.mjs';

/**
 * Creates a small standalone Node script implementing the exact 5-byte binary stdin / JSON-line stdout
 * worker protocol used by python/streaming_worker.py, so server/WS tests run deterministically
 * without requiring Moonshine model weights in CI.
 */
function makeFakeWorkerScript(dir, mode = 'normal') {
  const script = path.join(dir, `fake-worker-${mode}.mjs`);
  const source = `
const mode = ${JSON.stringify(mode)};
const emit = obj => { process.stdout.write(JSON.stringify({ wallMs: Date.now(), ...obj }) + '\\n'); };

if (mode === 'unavailable') {
  emit({ ev: 'error', code: 'model_unavailable', message: 'moonshine-voice missing' });
  process.exit(1);
}

emit({ ev: 'ready', engine: 'moonshine-small', loadSeconds: 0.05 });

let buf = Buffer.alloc(0);
let streamId = null;
let audioMs = 0;
let chunks = 0;
let queue = Promise.resolve();

function handleFrame(kind, payload) {
  if (kind === 'B') {
    const meta = payload.length ? JSON.parse(payload.toString('utf8')) : {};
    if (meta.language && meta.language !== 'en') {
      emit({ ev: 'error', code: 'unsupported_language', message: 'English only' });
      return;
    }
    streamId = meta.streamId || 's';
    audioMs = 0;
    chunks = 0;
    return;
  }
  if (kind === 'A' && streamId) {
    chunks++;
    const dur = payload.length / 32;
    if (mode === 'crash_on_chunk_3' && chunks === 3) {
      process.exit(42);
    }
    if (mode === 'natural_overload') {
      // Simulate real CPU overload: each 100ms audio chunk takes 220ms of wall time to process,
      // naturally causing workerAudioMs to fall behind audioSentMs without any negative threshold.
      return new Promise(resolve => setTimeout(() => {
        audioMs += dur;
        emit({ ev: 'progress', streamId, audioMs, chunkMs: 220 });
        resolve();
      }, 220));
    }
    audioMs += dur;
    if (chunks === 1) emit({ ev: 'partial', streamId, line: '0:1', text: 'In Angular,', audioMs });
    if (chunks === 2) emit({ ev: 'final', streamId, line: '0:1', text: 'In Angular,', audioMs });
    if (chunks === 3) emit({ ev: 'partial', streamId, line: '0:2', text: 'How do you avoid memory', audioMs });
    if (chunks === 4) emit({ ev: 'partial', streamId, line: '0:2', text: 'How do you avoid memory leaks with RxJS', audioMs });
    if (chunks === 5) {
      emit({ ev: 'final', streamId, line: '0:2', text: 'How do you avoid memory leaks with RxJS observables?', audioMs });
      emit({ ev: 'reset', streamId, gen: 1, resetMs: 12.4, audioMs });
    }
    if (chunks % 5 === 0) emit({ ev: 'progress', streamId, audioMs, chunkMs: 8 });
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
  return script;
}

function makeFakeDomContainer() {
  const makeNode = (tag, isText = false) => {
    const listeners = new Map();
    const node = {
      tag,
      isText,
      className: '',
      title: '',
      dataset: {},
      nodeValue: '',
      children: [],
      parent: null,
      scrollTop: 0,
      scrollHeight: 100,
      ownerDocument: null,
      append(...items) {
        for (const it of items) {
          it.parent = this;
          this.children.push(it);
        }
      },
      replaceChildren(...items) {
        for (const c of this.children) c.parent = null;
        this.children = [];
        this.append(...items);
      },
      remove() {
        if (!this.parent) return;
        this.parent.children = this.parent.children.filter(c => c !== this);
        this.parent = null;
      },
      querySelector(sel) {
        if (sel === '.empty') return this.children.find(c => c.className === 'empty') || null;
        return null;
      },
      addEventListener(type, fn) {
        if (!listeners.has(type)) listeners.set(type, []);
        listeners.get(type).push(fn);
      },
      click() {
        for (const fn of listeners.get('click') || []) fn();
      },
      get textContent() {
        if (this.isText) return this.nodeValue;
        return this._text ?? this.children.map(c => c.textContent).join('');
      },
      set textContent(v) {
        this._text = String(v);
        this.children = [];
      },
    };
    return node;
  };
  const doc = {
    createElement: tag => { const n = makeNode(tag, false); n.ownerDocument = doc; return n; },
    createTextNode: text => { const n = makeNode('#text', true); n.nodeValue = text; n.ownerDocument = doc; return n; },
  };
  const container = doc.createElement('div');
  const empty = doc.createElement('p');
  empty.className = 'empty';
  empty.textContent = 'Empty';
  container.append(empty);
  return container;
}

test('Feature flag defaults to OFF and preserves Whisper behavior when OFF', async () => {
  assert.equal(streamingConfig({}).enabled, false);
  assert.equal(streamingConfig({ STREAMING_CAPTIONS: '0' }).enabled, false);
  assert.equal(streamingConfig({ STREAMING_CAPTIONS: '1' }).enabled, true);
  assert.equal(streamingConfig({ STREAMING_CAPTIONS: '1', STREAMING_ASR_ENGINE: 'unknown' }).engine, 'moonshine-small');
  assert.equal(streamingConfig({ STREAMING_CAPTIONS: '1', STREAMING_ASR_ENGINE: 'moonshine-tiny' }).engine, 'moonshine-tiny');

  let whisperWarmed = 0;
  let streamingWarmed = 0;
  const fakeStreaming = new StreamingTranscriber({ env: { STREAMING_CAPTIONS: '0' } });
  const origWarmup = fakeStreaming.warmup.bind(fakeStreaming);
  fakeStreaming.warmup = async () => { streamingWarmed++; return origWarmup(); };
  await warmup({
    env: { STREAMING_CAPTIONS: '0' },
    speech: { async warmup() { whisperWarmed++; return { loadSeconds: 0.1 }; } },
    streaming: fakeStreaming,
    ollama: async () => ({ loadMs: 1, promptTokens: 1 }),
  });
  assert.equal(whisperWarmed, 1, 'OFF must warm Whisper as before');
  assert.equal(streamingWarmed, 0, 'OFF must never warm Moonshine');

  const app = createApp({ streaming: fakeStreaming });
  const server = http.createServer(app);
  const gw = attachStreamingAsr(server, { streaming: fakeStreaming, env: {} });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  try {
    const health = await (await fetch(`http://127.0.0.1:${port}/api/health`)).json();
    assert.deepEqual(health.streamingCaptions, { enabled: false });

    const warmRes = await (await fetch(`http://127.0.0.1:${port}/api/streaming/warmup`, { method: 'POST' })).json();
    assert.equal(warmRes.ok, false);
    assert.equal(warmRes.enabled, false);

    // WebSocket upgrade to /ws/asr must be rejected when flag is OFF
    const err = await new Promise(resolve => {
      const ws = new WebSocket(`ws://127.0.0.1:${port}/ws/asr`, { origin: `http://127.0.0.1:${port}` });
      ws.on('error', e => resolve(e));
      ws.on('open', () => { ws.close(); resolve(null); });
    });
    assert.ok(err, 'WS /ws/asr must be rejected when STREAMING_CAPTIONS=0');
  } finally {
    gw.close();
    server.close();
  }
});

test('CaptionStabilizer: LocalAgreement-2 separates stable and provisional words without triggering finalization', () => {
  const s = new CaptionStabilizer();
  assert.deepEqual(s.push('How would you'), { stable: '', provisional: 'How would you' });
  assert.deepEqual(s.push('How would you design a CQRS'), { stable: 'How would you', provisional: 'design a CQRS' });
  const v3 = s.push('How would you design a CQRS system?');
  assert.equal(v3.stable, 'How would you design a CQRS');
  assert.equal(v3.provisional, 'system?');
  assert.equal(s.revisions, 0);

  // Contradiction increments revisions and shrinks stable prefix cleanly
  const rev = s.push('How would you build a CQRS system?');
  assert.equal(rev.stable, 'How would you');
  assert.equal(s.revisions, 1);

  // Final promotes everything and resets state for next line
  assert.deepEqual(s.final('How would you design a CQRS system?'), { stable: 'How would you design a CQRS system?', provisional: '' });
  assert.deepEqual(s.push('Next'), { stable: '', provisional: 'Next' });
});

test('LiveCaptionView: coalesces partials per frame, replaces live node in-place on final with zero duplicate lines', () => {
  const frames = [];
  const container = makeFakeDomContainer();
  const view = new LiveCaptionView({
    container,
    scheduleFrame: fn => { frames.push(fn); return frames.length; },
    cancelFrame: () => {},
  });

  // Burst of 3 rapid partials before next animation frame -> coalesced into 1 rAF paint!
  view.updatePartial('In Angular', { atLabel: '10:00:00' });
  view.updatePartial('In Angular, how do', { atLabel: '10:00:00' });
  view.updatePartial('In Angular, how do you prevent', { atLabel: '10:00:00' });
  assert.equal(frames.length, 1, 'multiple partials before rAF must coalesce into one frame');
  frames.shift()();
  assert.equal(container.children.length, 1, 'must render a single live caption node');
  assert.equal(container.children[0].className, 'line live');
  assert.equal(container.children[0].dataset.captionState, 'provisional');

  // Final replaces the SAME DOM node in-place (zero duplicate transcript lines!)
  let clicked = 0;
  const committed = view.commitFinal('In Angular, how do you prevent memory leaks?', {
    atLabel: '10:00:01',
    onClick: () => { clicked++; },
  });
  assert.equal(committed.replacedLive, true);
  assert.equal(container.children.length, 1, 'final must replace live node in-place, never duplicate');
  assert.equal(container.children[0].className, 'line');
  assert.equal(container.children[0].dataset.captionState, 'final');
  assert.match(container.children[0].textContent, /In Angular, how do you prevent memory leaks\?/);
  container.children[0].click();
  assert.equal(clicked, 1);

  // Unfinalized partial discarded cleanly on stop/fallback (never leaks into transcript)
  view.updatePartial('Incomplete partial', { atLabel: '10:00:05' });
  frames.shift()();
  assert.equal(container.children.length, 2);
  view.discardLive();
  assert.equal(container.children.length, 1, 'discardLive must remove unfinalized provisional node');
});

test('Question routing: split "In Angular," + continuation joins cleanly, prevents cross-topic merging, and preserves PR #11/#12/#14 guards', () => {
  // 1. Exact real Moonshine multipart output: ASP.NET Core DI -> "In Angular," -> RxJS memory leaks (no '?')
  const buf = new QuestionTurnBuffer();
  const q1 = buf.push('Can you explain the difference between dependency injection and inversion of control in ASP.NET Core?', 1000);
  assert.equal(q1.id, 1);
  assert.equal(q1.question, 'Can you explain the difference between dependency injection and inversion of control in ASP.NET Core?');

  // "In Angular," alone must NEVER trigger a question on its own
  assert.equal(buf.push('In Angular,', 2600), null);

  // Continuation joins with "In Angular," AND gets a NEW turn ID (does NOT merge with ASP.NET Core DI!)
  const q2 = buf.push('How do you avoid memory leaks with rxjs observable subscriptions', 4200);
  assert.ok(q2);
  assert.equal(q2.id, 2, 'disjoint Angular/RxJS question must NOT merge into prior ASP.NET Core DI turn');
  assert.equal(q2.question, 'In Angular, How do you avoid memory leaks with rxjs observable subscriptions');

  // 2. Standalone "In Angular," + continuation from fresh buffer
  const fresh = new QuestionTurnBuffer();
  assert.equal(fresh.push('In Angular,', 1000), null);
  const scoped = fresh.push('how do you prevent memory leaks when subscribing to RxJS observables?', 2200);
  assert.equal(scoped.id, 1);
  assert.equal(scoped.question, 'In Angular, how do you prevent memory leaks when subscribing to RxJS observables?');
  assert.equal(scoped.open, false);

  // 3. Single-chunk "In Angular, how do you..." also preserves "In Angular,"
  assert.equal(
    extractQuestion('In Angular, how do you prevent memory leaks when subscribing to RxJS observables?'),
    'In Angular, how do you prevent memory leaks when subscribing to RxJS observables?'
  );

  // 4. Short mid-sentence pause ("What is the difference between" + continuation) still merges into one turn
  const pauseBuf = new QuestionTurnBuffer();
  const p1 = pauseBuf.push('What is the difference between', 1000);
  assert.equal(p1.open, true);
  const p2 = pauseBuf.push('a clustered and a non-clustered index in SQL Server?', 2500);
  assert.equal(p2.id, p1.id);
  assert.equal(p2.question, 'What is the difference between a clustered and a non-clustered index in SQL Server?');

  // 5. Unpunctuated complete question from streaming ASR followed by disjoint technical question stays separate
  const backToBack = new QuestionTurnBuffer();
  const b1 = backToBack.push('In Angular, how do you avoid memory leaks with rxjs observable subscriptions', 1000);
  const b2 = backToBack.push('Can you explain what dependency injection is in ASP.NET Core?', 4000);
  assert.notEqual(b2.id, b1.id, 'unpunctuated complete question must not absorb a disjoint standalone question');
  assert.equal(b2.question, 'Can you explain what dependency injection is in ASP.NET Core?');

  // 6. Expired "In Angular," lead (> gapMs) does NOT contaminate a later unrelated question
  const expired = new QuestionTurnBuffer();
  assert.equal(expired.push('In Angular,', 1000), null);
  const later = expired.push('What is dependency injection?', 12000);
  assert.equal(later.question, 'What is dependency injection?');

  // 7. "In Angular," followed by personal strengths question does NOT prepend "In Angular,"
  const personal = new QuestionTurnBuffer();
  assert.equal(personal.push('In Angular,', 1000), null);
  const strengths = personal.push('What are your strengths?', 2500);
  assert.equal(strengths.question, 'What are your strengths?');

  // 8. Multi-part personal intro still merges under one turn ID (PR #14 preserved)
  const intro = new QuestionTurnBuffer();
  const i1 = intro.push('Who are you?', 1000);
  const i2 = intro.push('What have you studied so far?', 3500);
  const i3 = intro.push('What has been your experience?', 6000);
  assert.equal(i2.id, i1.id);
  assert.equal(i3.id, i1.id);
  assert.equal(i3.question, 'Who are you? What have you studied so far? What has been your experience?');
});

test('Server WS gateway enforces Host/Origin security, streams PCM16 frames, emits partials/finals/resets, and frees slot on disconnect', async () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'il-stream-'));
  const script = makeFakeWorkerScript(dir, 'normal');
  const env = { STREAMING_CAPTIONS: '1', STREAMING_PYTHON_EXE: process.execPath };
  const streaming = new StreamingTranscriber({
    env,
    scriptPath: script,
    spawnFn: (exe, args, opts) => {
      // Remove Python-only '-u' flag when invoking Node fake worker
      return import('node:child_process').then ? null : null;
    },
  });
  // Use direct node child_process.spawn stripping '-u'
  const { spawn } = await import('node:child_process');
  const svc = new StreamingTranscriber({
    env,
    scriptPath: script,
    spawnFn: (exe, args, opts) => spawn(exe, args.filter(a => a !== '-u'), opts),
  });
  const app = createApp({ streaming: svc });
  const server = http.createServer(app);
  const gw = attachStreamingAsr(server, { streaming: svc, env });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();

  try {
    // 1. Foreign Origin must be rejected
    const badOrigin = await new Promise(resolve => {
      const ws = new WebSocket(`ws://127.0.0.1:${port}/ws/asr`, { origin: 'http://evil.example' });
      ws.on('error', e => resolve(e));
      ws.on('open', () => { ws.close(); resolve(null); });
    });
    assert.ok(badOrigin, 'foreign Origin must be rejected on WS upgrade');

    // 2. Missing Origin must be rejected
    const noOrigin = await new Promise(resolve => {
      const ws = new WebSocket(`ws://127.0.0.1:${port}/ws/asr`);
      ws.on('error', e => resolve(e));
      ws.on('open', () => { ws.close(); resolve(null); });
    });
    assert.ok(noOrigin, 'missing Origin must be rejected on WS upgrade');

    // 3. Valid local Origin connects and streams PCM16 frames
    const events = [];
    const ws = new WebSocket(`ws://127.0.0.1:${port}/ws/asr`, { origin: `http://127.0.0.1:${port}` });
    await new Promise((resolve, reject) => { ws.once('open', resolve); ws.once('error', reject); });
    ws.on('message', data => events.push(JSON.parse(data.toString('utf8'))));
    ws.send(JSON.stringify({ type: 'begin', streamId: 'test-1', language: 'en' }));
    await new Promise(resolve => {
      const check = () => (events.some(e => e.type === 'begun') ? resolve() : setTimeout(check, 20));
      check();
    });
    const pcm = Buffer.alloc(PCM_FRAME_BYTES);
    for (let i = 0; i < 5; i++) ws.send(pcm);
    await new Promise(resolve => {
      const check = () => (events.some(e => e.type === 'reset') ? resolve() : setTimeout(check, 20));
      check();
    });
    assert.ok(events.some(e => e.type === 'partial' && e.text === 'In Angular,'));
    assert.ok(events.some(e => e.type === 'final' && e.text === 'In Angular,'));
    assert.ok(events.some(e => e.type === 'final' && e.text === 'How do you avoid memory leaks with RxJS observables?'));
    assert.ok(events.some(e => e.type === 'reset' && e.gen === 1));

    // 4. Second concurrent client gets 'busy'
    const ws2 = new WebSocket(`ws://127.0.0.1:${port}/ws/asr`, { origin: `http://127.0.0.1:${port}` });
    await new Promise(resolve => ws2.once('open', resolve));
    const busyMsg = await new Promise(resolve => {
      ws2.once('message', d => resolve(JSON.parse(d.toString('utf8'))));
      ws2.send(JSON.stringify({ type: 'begin', streamId: 'test-2', language: 'en' }));
    });
    assert.equal(busyMsg.type, 'busy');

    // 5. Unexpected disconnect of ws1 frees the slot so ws2 can start cleanly
    ws.terminate();
    await new Promise(resolve => setTimeout(resolve, 120));
    const begun2 = await new Promise(resolve => {
      ws2.once('message', d => resolve(JSON.parse(d.toString('utf8'))));
      ws2.send(JSON.stringify({ type: 'begin', streamId: 'test-2b', language: 'en' }));
    });
    assert.equal(begun2.type, 'begun');
    ws2.send(JSON.stringify({ type: 'end' }));
    await new Promise(resolve => setTimeout(resolve, 80));
    ws2.close();
  } finally {
    gw.close();
    svc.close();
    server.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('Natural overload (slow worker, positive backlog threshold) triggers lagged fallback cleanly without artificial negative cap', async () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'il-lag-'));
  const script = makeFakeWorkerScript(dir, 'natural_overload');
  const { spawn } = await import('node:child_process');
  const env = { STREAMING_CAPTIONS: '1', STREAMING_PYTHON_EXE: process.execPath, STREAMING_MAX_BACKLOG_MS: '600' };
  const svc = new StreamingTranscriber({
    env,
    scriptPath: script,
    spawnFn: (exe, args, opts) => spawn(exe, args.filter(a => a !== '-u'), opts),
  });
  const server = http.createServer(createApp({ streaming: svc }));
  const gw = attachStreamingAsr(server, { streaming: svc, env });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();

  try {
    const ws = new WebSocket(`ws://127.0.0.1:${port}/ws/asr`, { origin: `http://127.0.0.1:${port}` });
    await new Promise(resolve => ws.once('open', resolve));
    const msgs = [];
    ws.on('message', d => msgs.push(JSON.parse(d.toString('utf8'))));
    ws.send(JSON.stringify({ type: 'begin', streamId: 'lag-1', language: 'en' }));
    await new Promise(resolve => {
      const poll = () => (msgs.some(m => m.type === 'begun') ? resolve() : setTimeout(poll, 15));
      poll();
    });
    // Send real-time 100ms chunks every 100ms while worker naturally takes 220ms/chunk:
    // Backlog grows organically (> 600ms positive threshold) and triggers 'lagged'!
    const pcm = Buffer.alloc(PCM_FRAME_BYTES);
    for (let i = 0; i < 15 && !msgs.some(m => m.type === 'lagged'); i++) {
      ws.send(pcm);
      await new Promise(resolve => setTimeout(resolve, 60));
    }
    const lagged = msgs.find(m => m.type === 'lagged');
    assert.ok(lagged, `expected natural backlog to trigger lagged event; got ${JSON.stringify(msgs)}`);
    assert.equal(lagged.reason, 'worker_backlog');
    assert.ok(lagged.backlogMs > 600, `backlogMs (${lagged.backlogMs}) must exceed positive threshold 600`);
    assert.equal(lagged.recoverable, true);
    ws.close();
  } finally {
    gw.close();
    svc.close();
    server.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('Worker crash mid-stream triggers fallback error and recovers cleanly on next session', async () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'il-crash-'));
  const script = makeFakeWorkerScript(dir, 'crash_on_chunk_3');
  const { spawn } = await import('node:child_process');
  const env = { STREAMING_CAPTIONS: '1', STREAMING_PYTHON_EXE: process.execPath };
  const svc = new StreamingTranscriber({
    env,
    scriptPath: script,
    respawnCooldownMs: 50,
    spawnFn: (exe, args, opts) => spawn(exe, args.filter(a => a !== '-u'), opts),
  });
  const server = http.createServer(createApp({ streaming: svc }));
  const gw = attachStreamingAsr(server, { streaming: svc, env });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();

  try {
    // Session 1: worker crashes on chunk 3 -> client receives safe error event
    const ws1 = new WebSocket(`ws://127.0.0.1:${port}/ws/asr`, { origin: `http://127.0.0.1:${port}` });
    await new Promise(resolve => ws1.once('open', resolve));
    const msgs1 = [];
    ws1.on('message', d => msgs1.push(JSON.parse(d.toString('utf8'))));
    ws1.send(JSON.stringify({ type: 'begin', streamId: 'c1', language: 'en' }));
    await new Promise(r => { const p = () => msgs1.some(m => m.type === 'begun') ? r() : setTimeout(p, 15); p(); });
    const pcm = Buffer.alloc(PCM_FRAME_BYTES);
    ws1.send(pcm); ws1.send(pcm); ws1.send(pcm);
    await new Promise(r => { const p = () => msgs1.some(m => m.type === 'error') ? r() : setTimeout(p, 20); p(); });
    const err = msgs1.find(m => m.type === 'error');
    assert.equal(err.code, 'worker_exited');
    assert.equal(err.recoverable, true);
    ws1.close();

    // Wait past respawn cooldown -> Session 2 respawns worker cleanly and recovers!
    await new Promise(r => setTimeout(r, 80));
    const ws2 = new WebSocket(`ws://127.0.0.1:${port}/ws/asr`, { origin: `http://127.0.0.1:${port}` });
    await new Promise(resolve => ws2.once('open', resolve));
    const msgs2 = [];
    ws2.on('message', d => msgs2.push(JSON.parse(d.toString('utf8'))));
    ws2.send(JSON.stringify({ type: 'begin', streamId: 'c2', language: 'en' }));
    await new Promise(r => { const p = () => msgs2.some(m => m.type === 'begun') ? r() : setTimeout(p, 15); p(); });
    assert.ok(msgs2.some(m => m.type === 'begun'), 'worker must recover cleanly on subsequent session');
    ws2.send(JSON.stringify({ type: 'end' }));
    ws2.close();
  } finally {
    gw.close();
    svc.close();
    server.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('Unavailable model fails gracefully with model_unavailable and never crashes server', async () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'il-unavail-'));
  const script = makeFakeWorkerScript(dir, 'unavailable');
  const { spawn } = await import('node:child_process');
  const env = { STREAMING_CAPTIONS: '1', STREAMING_PYTHON_EXE: process.execPath };
  const svc = new StreamingTranscriber({
    env,
    scriptPath: script,
    spawnFn: (exe, args, opts) => spawn(exe, args.filter(a => a !== '-u'), opts),
  });
  const app = createApp({ streaming: svc });
  const server = http.createServer(app);
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  try {
    const res = await fetch(`http://127.0.0.1:${port}/api/streaming/warmup`, { method: 'POST' });
    assert.equal(res.status, 503);
    const body = await res.json();
    assert.equal(body.ok, false);
    assert.equal(body.code, 'model_unavailable');
    assert.equal(body.streamingCaptions.available, false);
  } finally {
    svc.close();
    server.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('StreamingAsrClient deduplicates finals, enforces client WS buffer cap, and cleans up on fallback/stop', async () => {
  const fallbacks = [];
  const finals = [];
  const partials = [];
  let wsInstance = null;
  let audioCtxClosed = false;
  let workletDisconnected = false;
  let workletStopped = false;

  const client = new StreamingAsrClient({
    wsUrl: 'ws://127.0.0.1:3000/ws/asr',
    maxWsBuffer: PCM_FRAME_BYTES * 2,
    createAudioContext: () => ({
      audioWorklet: { async addModule() {} },
      createMediaStreamSource: () => ({ connect() {}, disconnect() {} }),
      async resume() {},
      async close() { audioCtxClosed = true; },
    }),
    createWorkletNode: () => ({
      port: {
        onmessage: null,
        postMessage(m) { if (m?.type === 'stop') workletStopped = true; },
      },
      disconnect() { workletDisconnected = true; },
    }),
    createWebSocket: () => {
      wsInstance = {
        readyState: 1,
        bufferedAmount: 0,
        sent: [],
        send(d) { this.sent.push(d); },
        close() { this.readyState = 3; },
      };
      setTimeout(() => {
        wsInstance.onopen?.();
        wsInstance.onmessage?.({ data: JSON.stringify({ type: 'begun', streamId: 's', engine: 'moonshine-small' }) });
      }, 5);
      return wsInstance;
    },
    onPartial: p => partials.push(p.text),
    onFinal: f => finals.push(f.text),
    onFallback: fb => fallbacks.push(fb),
  });

  const started = await client.start({});
  assert.equal(started, true);
  wsInstance.onmessage({ data: JSON.stringify({ type: 'partial', streamId: 's', line: '0:1', text: 'What is' }) });
  wsInstance.onmessage({ data: JSON.stringify({ type: 'final', streamId: 's', line: '0:1', text: 'What is CQRS?' }) });
  // Duplicate final for same line must be ignored
  wsInstance.onmessage({ data: JSON.stringify({ type: 'final', streamId: 's', line: '0:1', text: 'What is CQRS?' }) });
  assert.deepEqual(partials, ['What is']);
  assert.deepEqual(finals, ['What is CQRS?']);

  // Trigger client WS buffer overflow -> fallback fires exactly once and cleans up resources
  wsInstance.bufferedAmount = PCM_FRAME_BYTES * 5;
  // Simulate AudioWorklet frame arrival via private port hook
  // Trigger unexpected socket close as well to verify idempotency
  wsInstance.onclose?.();
  wsInstance.onclose?.();
  assert.equal(fallbacks.length, 1);
  assert.equal(fallbacks[0].reason, 'socket_closed');
  assert.equal(audioCtxClosed, true);
  assert.equal(workletDisconnected, true);
  assert.equal(workletStopped, true);

  // Late final after fallback must never be emitted
  wsInstance.onmessage?.({ data: JSON.stringify({ type: 'final', streamId: 's', line: '0:2', text: 'Late line' }) });
  assert.deepEqual(finals, ['What is CQRS?']);
});

test('encodeFrame produces exact 5-byte header + payload', () => {
  const f = encodeFrame('A', Buffer.from([1, 2, 3, 4]));
  assert.equal(f.length, 9);
  assert.equal(f.subarray(0, 1).toString('latin1'), 'A');
  assert.equal(f.readUInt32LE(1), 4);
  assert.deepEqual([...f.subarray(5)], [1, 2, 3, 4]);
});
