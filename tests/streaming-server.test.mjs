import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { mkdtempSync, writeFileSync, rmSync, existsSync, readFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { WebSocket } from 'ws';
import { StreamingTranscriber, attachStreamingAsr, streamingConfig } from '../server/streaming-asr.mjs';

// ---------------------------------------------------------------------------------------------
// Fake worker: one Node script speaking the exact worker protocol; behavior selected by FAKE_MODE.
// No Moonshine, no network, no Python.
// ---------------------------------------------------------------------------------------------
function makeWorker(dir) {
  const script = path.join(dir, 'fake-worker.mjs');
  writeFileSync(script, `
import fs from 'node:fs';
const mode = process.env.FAKE_MODE || 'normal';
const marker = process.env.FAKE_MARKER || '';
const emit = o => process.stdout.write(JSON.stringify({ wallMs: Date.now(), ...o }) + '\\n');
const mark = text => { if (marker) fs.appendFileSync(marker, text + '\\n'); };
if (process.env.FAKE_PIDFILE) fs.writeFileSync(process.env.FAKE_PIDFILE, String(process.pid));

if (mode === 'crash_on_start') process.exit(1);
if (mode === 'crash_first_time') {
  if (!fs.existsSync(marker)) { mark('crashed'); process.exit(1); }
}
if (mode === 'never_ready') setInterval(() => {}, 1000);
else if (mode === 'slow_ready') setTimeout(() => emit({ ev: 'ready', engine: 'moonshine-small', loadSeconds: 0.3 }), 400);
else emit({ ev: 'ready', engine: 'moonshine-small', loadSeconds: 0.01 });

let buf = Buffer.alloc(0);
let streamId = null;
let chunks = 0;
function frame(kind, payload) {
  if (kind === 'Q') { mark('quit'); process.exit(0); }
  if (kind === 'B') { streamId = JSON.parse(payload.toString('utf8')).streamId; chunks = 0; mark('begin'); return; }
  if (kind === 'A' && streamId) {
    chunks++;
    if (mode === 'bad_events' && chunks === 1) {
      emit({ ev: 'partial', streamId, line: '0:1', text: 12345, audioMs: 100 });
      emit({ ev: 'partial', streamId, line: '0:1', text: '   ', audioMs: 100 });
      emit({ ev: 'partial', streamId, line: '0:1', text: '  hello world  ', audioMs: 100 });
      emit({ ev: 'final', streamId, text: 'no line one', audioMs: 100 });
      emit({ ev: 'final', streamId, line: { a: 1 }, text: 'object line', audioMs: 100 });
      emit({ ev: 'final', streamId, line: '../bad id"', text: 'bad chars', audioMs: 100 });
      emit({ ev: 'final', streamId, line: 'x'.repeat(200), text: 'too long id', audioMs: 100 });
      emit({ ev: 'final', streamId, line: 7, text: 'numeric id', audioMs: 100 });
      emit({ ev: 'final', streamId, line: '0:1', text: 'hello world.', audioMs: 100 });
      emit({ ev: 'partial', streamId, line: '0:1', text: 'hello world again', audioMs: 100 }); // stale partial after final
      emit({ ev: 'final', streamId, line: '0:1', text: 'dup final', audioMs: 100 });          // duplicate final
      emit({ ev: 'partial', streamId, line: '0:2', text: 'x'.repeat(5000), audioMs: 100 });
    } else if (mode !== 'bad_events') {
      if (chunks === 1) emit({ ev: 'partial', streamId, line: '0:1', text: 'In Angular', audioMs: 100 });
      if (chunks === 2) emit({ ev: 'final', streamId, line: '0:1', text: 'In Angular,', audioMs: 200 });
      emit({ ev: 'progress', streamId, audioMs: chunks * 100, chunkMs: 5 });
    }
    return;
  }
  if (kind === 'E' && streamId) {
    const id = streamId;
    streamId = null;
    mark('end');
    if (mode === 'flush') {
      setTimeout(() => emit({ ev: 'final', streamId: id, line: '0:8', text: 'flushed one', audioMs: 300 }), 40);
      setTimeout(() => emit({ ev: 'final', streamId: id, line: '0:9', text: 'flushed two', audioMs: 300 }), 80);
      setTimeout(() => emit({ ev: 'ended', streamId: id }), 120);
    } else if (mode === 'no_ended') {
      setTimeout(() => emit({ ev: 'final', streamId: id, line: '0:8', text: 'last words', audioMs: 300 }), 20);
    } else {
      emit({ ev: 'ended', streamId: id });
    }
  }
}
process.stdin.on('data', c => {
  buf = Buffer.concat([buf, c]);
  while (buf.length >= 5) {
    const len = buf.readUInt32LE(1);
    if (buf.length < 5 + len) break;
    const kind = buf.subarray(0, 1).toString('latin1');
    const payload = buf.subarray(5, 5 + len);
    buf = buf.subarray(5 + len);
    frame(kind, payload);
  }
});
`, 'utf8');
  return script;
}

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const pcm = (ms = 100) => Buffer.alloc(ms * 32);
const alive = pid => { try { process.kill(pid, 0); return true; } catch { return false; } };

async function until(predicate, timeoutMs = 4000, stepMs = 15) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await predicate()) return true;
    await sleep(stepMs);
  }
  return false;
}

function fixture(mode, extra = {}, options = {}) {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'il-stream-srv-'));
  const script = makeWorker(dir);
  const marker = path.join(dir, 'marker.txt');
  const pidfile = path.join(dir, 'pid.txt');
  const env = {
    STREAMING_CAPTIONS: '1',
    STREAMING_PYTHON_EXE: process.execPath,
    FAKE_MODE: mode,
    FAKE_MARKER: marker,
    FAKE_PIDFILE: pidfile,
    ...extra,
  };
  const transcriber = new StreamingTranscriber({
    env,
    scriptPath: script,
    spawnFn: spawnStripped,
    respawnCooldownMs: 0,
    ...options,
  });
  const markerLines = () => (existsSync(marker) ? readFileSync(marker, 'utf8').split('\n').filter(Boolean) : []);
  const pid = () => Number(readFileSync(pidfile, 'utf8'));
  const cleanup = () => {
    try { transcriber.close({ force: true }); } catch { /* ignore */ }
    try { rmSync(dir, { recursive: true, force: true }); } catch { /* ignore */ }
  };
  return { dir, transcriber, markerLines, pid, cleanup, marker, env };
}

function spawnStripped(cmd, args, opts) {
  return spawn(cmd, args.filter(a => a !== '-u'), opts);
}

// ---------------------------------------------------------------------------------------------
// Service: lifecycle / robustness
// ---------------------------------------------------------------------------------------------
test('close() writes the quit frame BEFORE dropping the child (worker observes `quit`)', async () => {
  const f = fixture('normal');
  try {
    await f.transcriber.warmup();
    f.transcriber.close();
    assert.ok(await until(() => f.markerLines().includes('quit')), 'worker must receive the Q frame and exit gracefully');
  } finally { f.cleanup(); }
});

test('close() rejects a pending warmup with a typed `closed` error and kills the starting worker', async () => {
  const f = fixture('slow_ready');
  try {
    const pending = f.transcriber.warmup();
    assert.ok(await until(() => existsSync(path.join(f.dir, 'pid.txt'))));
    const pid = f.pid();
    f.transcriber.close();
    await assert.rejects(pending, error => error.code === 'closed');
    assert.ok(await until(() => !alive(pid), 6000), 'worker must not outlive close()');
  } finally { f.cleanup(); }
});

test('a worker that never prints ready is killed by the bounded startup timeout (startup_timeout)', async () => {
  // Generous bound: under a loaded full-suite run Node itself can take several hundred ms to boot the fake worker.
  const f = fixture('never_ready', {}, { startupTimeoutMs: 1200 });
  try {
    const started = Date.now();
    await assert.rejects(f.transcriber.warmup(), error => error.code === 'startup_timeout');
    assert.ok(Date.now() - started < 6000);
    assert.equal(f.transcriber.lastErrorCode, 'startup_timeout');
    assert.ok(await until(() => existsSync(path.join(f.dir, 'pid.txt')), 5000), 'worker did boot (and then hang)');
    const pid = f.pid();
    assert.ok(await until(() => !alive(pid), 6000), 'hung worker must be killed');
    const begin = await f.transcriber.beginStream('x', { onEvent() {} });
    assert.deepEqual([begin.ok, begin.code], [false, 'startup_timeout'], 'beginStream reports the typed timeout instead of hanging');
    assert.equal(f.transcriber.consecutiveFailures, 2);
  } finally { f.cleanup(); }
});

test('STREAMING_STARTUP_TIMEOUT_MS is clamped to 1000..120000 and defaults to 30000', () => {
  assert.equal(streamingConfig({}).startupTimeoutMs, 30000);
  assert.equal(streamingConfig({ STREAMING_STARTUP_TIMEOUT_MS: '5' }).startupTimeoutMs, 1000);
  assert.equal(streamingConfig({ STREAMING_STARTUP_TIMEOUT_MS: '9999999' }).startupTimeoutMs, 120000);
  assert.equal(streamingConfig({ STREAMING_STARTUP_TIMEOUT_MS: 'abc' }).startupTimeoutMs, 30000);
});

test('restarts back off exponentially and become permanent (worker_restart_limit) after N consecutive crashes', async () => {
  const f = fixture('crash_on_start', {}, { respawnCooldownMs: 120, restartLimit: 3 });
  const t = f.transcriber;
  try {
    const a = await t.beginStream('a', { onEvent() {} });
    assert.equal(a.ok, false);
    assert.equal(a.code, 'worker_exited');
    assert.equal(t.consecutiveFailures, 1);

    const immediate = await t.beginStream('b', { onEvent() {} });
    assert.equal(immediate.code, 'worker_cooldown', 'no instant respawn storm');
    assert.equal(t.consecutiveFailures, 1, 'cooldown rejections are not new failures');

    await sleep(200);
    const second = await t.beginStream('c', { onEvent() {} });
    assert.equal(second.code, 'worker_exited');
    assert.equal(t.consecutiveFailures, 2);

    await sleep(150);
    assert.equal((await t.beginStream('d', { onEvent() {} })).code, 'worker_cooldown', 'cooldown doubled to 240 ms');
    await sleep(320);
    const third = await t.beginStream('e', { onEvent() {} });
    assert.equal(third.code, 'worker_exited');
    assert.equal(t.consecutiveFailures, 3);
    assert.equal(t.lastErrorCode, 'worker_restart_limit');
    assert.equal(t.available, false);
    assert.equal(third.recoverable, false);

    const health = t.healthSummary();
    assert.equal(health.consecutiveFailures, 3);
    assert.equal(health.totalFailures, 3);
    assert.equal(health.restartLimit, 3);
    assert.equal(health.available, false);
    assert.equal(health.lastErrorCode, 'worker_restart_limit');

    await assert.rejects(t.warmup(), error => error.code === 'worker_restart_limit');
  } finally { f.cleanup(); }
});

test('a healthy stream resets the consecutive-failure counter', async () => {
  const f = fixture('crash_first_time', {}, { respawnCooldownMs: 60, restartLimit: 5 });
  const t = f.transcriber;
  try {
    assert.equal((await t.beginStream('a', { onEvent() {} })).ok, false);
    assert.equal(t.consecutiveFailures, 1);
    await sleep(90);

    const events = [];
    const begun = await t.beginStream('b', { onEvent: e => events.push(e) });
    assert.equal(begun.ok, true);
    t.sendAudio('b', pcm());
    t.sendAudio('b', pcm());
    assert.ok(await until(() => events.some(e => e.type === 'final')));
    t.endStream('b');
    assert.ok(await until(() => events.some(e => e.type === 'ended')));
    assert.equal(t.consecutiveFailures, 0);
    assert.equal(t.healthSummary().totalFailures, 1, 'total counter keeps history');
  } finally { f.cleanup(); }
});

test('endStream keeps forwarding flush finals until `ended`', async () => {
  const f = fixture('flush');
  const events = [];
  try {
    await f.transcriber.beginStream('f', { onEvent: e => events.push(e) });
    f.transcriber.sendAudio('f', pcm());
    f.transcriber.endStream('f');
    assert.ok(await until(() => events.some(e => e.type === 'ended')));
    const types = events.map(e => e.type);
    const finals = events.filter(e => e.type === 'final').map(e => e.text);
    assert.deepEqual(finals, ['flushed one', 'flushed two']);
    assert.ok(types.indexOf('ended') > types.lastIndexOf('final'), 'every flush final precedes ended');
    assert.equal(f.transcriber.busy, false);
  } finally { f.cleanup(); }
});

test('endStream timeout synthesizes `ended` (and still forwards finals that arrived) so the slot is released', async () => {
  const f = fixture('no_ended', {}, { endTimeoutMs: 250 });
  const events = [];
  try {
    await f.transcriber.beginStream('n', { onEvent: e => events.push(e) });
    f.transcriber.sendAudio('n', pcm());
    f.transcriber.endStream('n');
    assert.ok(await until(() => events.some(e => e.type === 'ended')));
    assert.ok(events.some(e => e.type === 'final' && e.text === 'last words'));
    assert.equal(f.transcriber.busy, false);
    const again = await f.transcriber.beginStream('n2', { onEvent() {} });
    assert.equal(again.ok, true, 'a new stream can start after the synthesized ended');
  } finally { f.cleanup(); }
});

test('worker events are normalized: string text only, safe line ids else anon:N, stale/duplicate finals dropped', async () => {
  const f = fixture('bad_events');
  const events = [];
  try {
    await f.transcriber.beginStream('v', { onEvent: e => events.push(e) });
    f.transcriber.sendAudio('v', pcm());
    assert.ok(await until(() => events.some(e => e.type === 'partial' && e.line === '0:2')));
    await sleep(60);

    const texts = events.filter(e => e.type === 'partial' || e.type === 'final').map(e => `${e.type}:${e.line}:${e.text.length > 100 ? 'LONG' : e.text}`);
    assert.deepEqual(texts, [
      'partial:0:1:hello world',
      'final:anon:1:no line one',
      'final:anon:2:object line',
      'final:anon:3:bad chars',
      'final:anon:4:too long id',
      'final:7:numeric id',
      'final:0:1:hello world.',
      'partial:0:2:LONG',
    ]);
    const longEvent = events.find(e => e.line === '0:2');
    assert.ok(longEvent.text.length <= 2000, 'text is capped');
    for (const e of events.filter(x => x.type === 'partial' || x.type === 'final')) {
      assert.equal(typeof e.text, 'string');
      assert.match(e.line, /^[A-Za-z0-9:_.-]{1,64}$/);
    }
    const lines = events.filter(e => e.type === 'final').map(e => e.line);
    assert.equal(new Set(lines).size, lines.length, 'no colliding finals');
  } finally { f.cleanup(); }
});

test('events arriving after close() are ignored (stale worker output never reaches the client)', async () => {
  const f = fixture('normal');
  const events = [];
  try {
    await f.transcriber.beginStream('z', { onEvent: e => events.push(e) });
    f.transcriber.sendAudio('z', pcm());
    f.transcriber.sendAudio('z', pcm());
    f.transcriber.close({ force: true });
    const countAtClose = events.length;
    await sleep(250);
    const last = events.at(-1);
    assert.equal(last.type, 'error');
    assert.equal(last.code, 'closed');
    assert.equal(events.length, countAtClose, 'nothing delivered after close');
    assert.equal(f.transcriber.busy, false);
    assert.equal(f.transcriber.status, 'não iniciado');
  } finally { f.cleanup(); }
});

// ---------------------------------------------------------------------------------------------
// Gateway: validation, timeouts, caps
// ---------------------------------------------------------------------------------------------
function stubStreaming(overrides = {}) {
  const calls = { begin: [], end: [], audio: 0 };
  const stub = {
    enabled: true,
    config: { maxBacklogMs: 4000 },
    calls,
    async beginStream(streamId, opts) {
      calls.begin.push({ streamId, ...opts });
      return { ok: true, streamId: streamId || 'auto', engine: 'moonshine-small' };
    },
    sendAudio() { calls.audio++; return { ok: true, backlogMs: 0 }; },
    endStream(id) { calls.end.push(id); },
    ...overrides,
  };
  return stub;
}

async function gateway(streaming, limits = {}) {
  const server = http.createServer((req, res) => { res.statusCode = 404; res.end(); });
  const gw = attachStreamingAsr(server, { streaming, env: {}, ...limits });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  const open = [];
  const connect = (extraHeaders = {}) => new Promise((resolve, reject) => {
    const ws = new WebSocket(`ws://127.0.0.1:${port}/ws/asr`, { headers: { Origin: `http://127.0.0.1:${port}`, ...extraHeaders } });
    ws.messages = [];
    ws.closed = null;
    ws.on('message', (d, isBinary) => { if (!isBinary) ws.messages.push(JSON.parse(d.toString())); });
    ws.on('close', code => { ws.closed = code; });
    ws.on('error', reject);
    ws.on('unexpected-response', (_req, res) => { res.resume(); reject(Object.assign(new Error('rejected'), { status: res.statusCode })); });
    ws.on('open', () => resolve(ws));
    open.push(ws);
  });
  const stop = async () => {
    for (const ws of open) { try { ws.terminate(); } catch { /* ignore */ } }
    gw.close();
    await new Promise(resolve => server.close(resolve));
  };
  return { port, connect, stop, gw };
}

test('gateway: JSON null / arrays / non-object / missing type are rejected with a warning, never crash the handler', async () => {
  const stub = stubStreaming();
  const g = await gateway(stub);
  try {
    const ws = await g.connect();
    for (const payload of ['null', '[]', '42', '"str"', '{}', '{"type":5}', 'not json{']) ws.send(payload);
    assert.ok(await until(() => ws.messages.length >= 7));
    assert.ok(ws.messages.every(m => m.type === 'warning'), JSON.stringify(ws.messages));
    assert.deepEqual(ws.messages.map(m => m.code), [
      'invalid_message', 'invalid_message', 'invalid_message', 'invalid_message', 'invalid_message', 'invalid_message', 'invalid_json',
    ]);
    assert.equal(ws.closed, null, 'below the malformed limit the socket stays usable');
    ws.send(JSON.stringify({ type: 'begin', streamId: 'ok' }));
    assert.ok(await until(() => ws.messages.some(m => m.type === 'begun')));
  } finally { await g.stop(); }
});

test('gateway: typed validation, sanitized streamId, oversized control messages, unknown types', async () => {
  const stub = stubStreaming();
  const g = await gateway(stub);
  try {
    const ws = await g.connect();
    ws.send(JSON.stringify({ type: 'begin', streamId: { $ne: 1 } }));
    ws.send(JSON.stringify({ type: 'begin', streamId: 'x'.repeat(500) }));
    ws.send(JSON.stringify({ type: 'begin', language: 42 }));
    ws.send(JSON.stringify({ type: 'nope' }));
    ws.send(JSON.stringify({ type: 'begin', pad: 'p'.repeat(5000) }));
    assert.ok(await until(() => ws.messages.length >= 5));
    assert.deepEqual(ws.messages.map(m => m.code), ['invalid_stream_id', 'invalid_stream_id', 'invalid_language', 'unknown_message', 'message_too_large']);
    assert.equal(stub.calls.begin.length, 0, 'invalid begins never reach the transcriber');

    ws.send(JSON.stringify({ type: 'begin', streamId: 'a b/../c<script>' }));
    assert.ok(await until(() => ws.messages.some(m => m.type === 'begun')));
    assert.equal(stub.calls.begin[0].streamId, 'abcscript');
    assert.match(ws.messages.find(m => m.type === 'begun').streamId, /^[a-zA-Z0-9_-]+$/);

    ws.send(JSON.stringify({ type: 'begin' }));
    assert.ok(await until(() => ws.messages.some(m => m.type === 'busy' && m.reason === 'stream_already_open')));
  } finally { await g.stop(); }
});

test('gateway: too many malformed messages closes with 1008', async () => {
  const g = await gateway(stubStreaming(), { maxMalformed: 3 });
  try {
    const ws = await g.connect();
    for (let i = 0; i < 6; i++) ws.send('null');
    assert.ok(await until(() => ws.closed !== null));
    assert.equal(ws.closed, 1008);
    assert.ok(ws.messages.some(m => m.type === 'error' && m.code === 'too_many_malformed'));
  } finally { await g.stop(); }
});

test('gateway: a connection that never sends begin is closed with 4408 (begin_timeout)', async () => {
  const g = await gateway(stubStreaming(), { beginTimeoutMs: 120, idleTimeoutMs: 5000 });
  try {
    const ws = await g.connect();
    assert.ok(await until(() => ws.closed !== null, 3000));
    assert.equal(ws.closed, 4408);
    assert.ok(ws.messages.some(m => m.type === 'error' && m.code === 'begin_timeout'));
  } finally { await g.stop(); }
});

test('gateway: a stream that stops sending audio hits idle_timeout (4408) and the stream is ended', async () => {
  const stub = stubStreaming();
  const g = await gateway(stub, { beginTimeoutMs: 5000, idleTimeoutMs: 150 });
  try {
    const ws = await g.connect();
    ws.send(JSON.stringify({ type: 'begin', streamId: 'idle1' }));
    assert.ok(await until(() => ws.messages.some(m => m.type === 'begun')));
    assert.ok(await until(() => ws.closed !== null, 3000));
    assert.equal(ws.closed, 4408);
    assert.ok(ws.messages.some(m => m.code === 'idle_timeout'));
    assert.ok(stub.calls.end.includes('idle1'), 'worker slot released');
  } finally { await g.stop(); }
});

test('gateway: audio activity keeps the idle timer alive', async () => {
  const stub = stubStreaming();
  const g = await gateway(stub, { beginTimeoutMs: 5000, idleTimeoutMs: 500 });
  try {
    const ws = await g.connect();
    ws.send(JSON.stringify({ type: 'begin', streamId: 'live1' }));
    assert.ok(await until(() => ws.messages.some(m => m.type === 'begun')));
    const started = performance.now();
    let sent = 0;
    while (sent < 8 || performance.now() - started < 750) {
      ws.send(pcm(100));
      sent += 1;
      await sleep(50);
    }
    assert.equal(ws.closed, null, 'active stream must not be killed by the idle timer');
    assert.ok(stub.calls.audio >= 6);
  } finally { await g.stop(); }
});

test('gateway: connection cap rejects extra sockets with HTTP 503; existing security checks stay intact', async () => {
  const g = await gateway(stubStreaming(), { maxConnections: 2 });
  try {
    await g.connect();
    await g.connect();
    await assert.rejects(g.connect(), error => error.status === 503);

    await assert.rejects(g.connect({ Origin: 'http://evil.example' }), error => error.status === 403 || error.status === 503);
    const noOrigin = new WebSocket(`ws://127.0.0.1:${g.port}/ws/asr`);
    await assert.rejects(new Promise((resolve, reject) => {
      noOrigin.on('open', resolve);
      noOrigin.on('error', reject);
      noOrigin.on('unexpected-response', (_q, res) => reject(Object.assign(new Error('x'), { status: res.statusCode })));
    }), error => error.status === 403);
    const badPath = new WebSocket(`ws://127.0.0.1:${g.port}/ws/other`, { headers: { Origin: `http://127.0.0.1:${g.port}` } });
    await assert.rejects(new Promise((resolve, reject) => {
      badPath.on('open', resolve);
      badPath.on('error', reject);
      badPath.on('unexpected-response', (_q, res) => reject(Object.assign(new Error('x'), { status: res.statusCode })));
    }), error => error.status === 404);
  } finally { await g.stop(); }
});

test('gateway: a closed socket frees its connection slot', async () => {
  const g = await gateway(stubStreaming(), { maxConnections: 1 });
  try {
    const first = await g.connect();
    first.close();
    assert.ok(await until(() => first.closed !== null));
    await sleep(30);
    const second = await g.connect();
    assert.equal(second.readyState, WebSocket.OPEN);
  } finally { await g.stop(); }
});

test('gateway: `end` that arrives before begin completes is honored (no begun, worker slot released)', async () => {
  const f = fixture('slow_ready');
  const g = await gateway(f.transcriber, { beginTimeoutMs: 600, idleTimeoutMs: 5000 });
  try {
    const ws = await g.connect();
    ws.send(JSON.stringify({ type: 'begin', streamId: 'early' }));
    await sleep(30);
    ws.send(JSON.stringify({ type: 'end' }));
    assert.ok(await until(() => f.transcriber.status === 'pronto', 6000), 'worker finishes starting');
    assert.ok(await until(() => f.markerLines().includes('end') || !f.transcriber.busy, 3000));
    await sleep(100);
    assert.equal(ws.messages.some(m => m.type === 'begun'), false, 'client asked to end; it must not be told a stream began');
    assert.equal(ws.closed, null, 'cold start must not trip the begin deadline while begin is in flight');
    assert.ok(await until(() => !f.transcriber.busy, 3000), 'slot is released');
    ws.send(JSON.stringify({ type: 'begin', streamId: 'after' }));
    assert.ok(await until(() => ws.messages.some(m => m.type === 'begun' && m.streamId === 'after')), 'a following begin works');
  } finally { await g.stop(); f.cleanup(); }
});

test('gateway: socket closing while begin is in flight does not leak the worker slot', async () => {
  const f = fixture('slow_ready');
  const g = await gateway(f.transcriber);
  try {
    const ws = await g.connect();
    ws.send(JSON.stringify({ type: 'begin', streamId: 'gone' }));
    await sleep(30);
    ws.terminate();
    assert.ok(await until(() => f.transcriber.status === 'pronto', 6000));
    assert.ok(await until(() => !f.transcriber.busy, 3000), 'orphaned stream released');
  } finally { await g.stop(); f.cleanup(); }
});

test('gateway end-to-end over the real service: begin, audio, finals, flush on end, ended', async () => {
  const f = fixture('flush');
  const g = await gateway(f.transcriber);
  try {
    const ws = await g.connect();
    ws.send(JSON.stringify({ type: 'begin', streamId: 'e2e' }));
    assert.ok(await until(() => ws.messages.some(m => m.type === 'begun'), 6000));
    ws.send(pcm());
    ws.send(pcm());
    assert.ok(await until(() => ws.messages.some(m => m.type === 'final')));
    ws.send(JSON.stringify({ type: 'end' }));
    assert.ok(await until(() => ws.messages.some(m => m.type === 'ended')));
    const finals = ws.messages.filter(m => m.type === 'final').map(m => m.text);
    assert.deepEqual(finals, ['In Angular,', 'flushed one', 'flushed two']);
  } finally { await g.stop(); f.cleanup(); }
});
