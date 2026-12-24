import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { spawn } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createApp } from '../server/app.mjs';
import { ModelUnavailableError } from '../server/errors.mjs';
import { hostAllowed, originAllowed, allowedNames, parseHostHeader } from '../server/security.mjs';
import { redactText } from '../server/log.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const SENTINEL = 'ZXQ-SENTINEL-4471';
const JSON_TYPE = { 'content-type': 'application/json' };
const QUESTION = JSON.stringify({ question: 'Explain dependency injection in two sentences.', language: 'en' });

function listen(options) {
  return new Promise(resolve => {
    const server = createApp(options).listen(0, '127.0.0.1', () => resolve({ server, port: server.address().port }));
  });
}
const request = (port, method, route, { headers = {}, body } = {}) => new Promise(resolve => {
  const req = http.request({ host: '127.0.0.1', port, method, path: route, headers }, res => {
    const chunks = []; res.on('data', c => chunks.push(c));
    res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks) }));
  });
  req.on('error', error => resolve({ status: `ERR ${error.code}`, headers: {}, body: Buffer.alloc(0) }));
  if (body) req.write(body);
  req.end();
});
const text = r => r.body.toString('utf8');

test('host and origin parsing is strict', () => {
  const names = allowedNames({});
  assert.deepEqual(parseHostHeader('LocalHost:3000'), { name: 'localhost', port: 3000 });
  assert.equal(parseHostHeader('evil.com/x'), null);
  assert.equal(hostAllowed('127.0.0.1:3000', 3000, names), true);
  assert.equal(hostAllowed('[::1]:3000', 3000, names), true);
  assert.equal(hostAllowed('127.0.0.1:3001', 3000, names), false);
  assert.equal(hostAllowed('127.0.0.1', 3000, names), false);
  assert.equal(hostAllowed('127.0.0.1.evil.com:3000', 3000, names), false);
  assert.equal(originAllowed('http://localhost:3000', 3000, names), true);
  assert.equal(originAllowed('https://localhost:3000', 3000, names), false);
  assert.equal(originAllowed('null', 3000, names), false);
  assert.equal(originAllowed('http://user@localhost:3000', 3000, names), false);
  assert.equal(originAllowed('http://localhost.evil.com:3000', 3000, names), false);
  assert.equal(hostAllowed('intranet.example:3000', 3000, allowedNames({ INTERVIEWLAB_ALLOWED_HOSTS: 'intranet.example' })), true);
});

test('DNS rebinding and cross-origin requests are rejected; local requests keep working', async () => {
  const answer = async () => 'Synthetic answer.';
  const { server, port } = await listen({ answer });
  try {
    assert.equal((await request(port, 'GET', '/api/tuning')).status, 200);
    assert.equal((await request(port, 'GET', '/api/tuning', { headers: { host: `localhost:${port}` } })).status, 200);
    assert.equal((await request(port, 'GET', '/api/tuning', { headers: { host: `evil.example:${port}` } })).status, 421);
    assert.equal((await request(port, 'GET', '/', { headers: { host: 'evil.example' } })).status, 421);
    assert.equal((await request(port, 'GET', '/api/tuning', { headers: { host: `127.0.0.1:${port + 1}` } })).status, 421);
    const post = headers => request(port, 'POST', '/api/answer', { headers: { ...JSON_TYPE, ...headers }, body: QUESTION });
    assert.equal((await post({ origin: 'http://evil.example' })).status, 403);
    assert.equal((await post({ origin: 'null' })).status, 403);
    assert.equal((await post({ origin: `http://localhost:${port + 1}` })).status, 403);
    assert.equal((await post({ 'sec-fetch-site': 'cross-site' })).status, 403);
    assert.equal((await post({ 'sec-fetch-site': 'same-site' })).status, 403);
    assert.equal((await post({ origin: `http://127.0.0.1:${port}`, 'sec-fetch-site': 'same-origin' })).status, 200);
    assert.equal((await post({})).status, 200);
    const simple = await request(port, 'POST', '/api/answer', { headers: { 'content-type': 'text/plain' }, body: QUESTION });
    assert.equal(simple.status, 415);
    const preflight = await request(port, 'OPTIONS', '/api/answer', { headers: { origin: 'http://evil.example', 'access-control-request-method': 'POST' } });
    assert.equal(preflight.status, 403);
    assert.equal(preflight.headers['access-control-allow-origin'], undefined);
  } finally { server.close(); }
});

test('security headers are present and no CORS headers are emitted', async () => {
  const { server, port } = await listen({});
  try {
    const res = await request(port, 'GET', '/');
    assert.match(res.headers['content-security-policy'], /default-src 'self'.*frame-ancestors 'none'/);
    assert.match(res.headers['content-security-policy'], /script-src 'self'(?!.*unsafe)/);
    assert.equal(res.headers['x-content-type-options'], 'nosniff');
    assert.equal(res.headers['referrer-policy'], 'no-referrer');
    assert.equal(res.headers['access-control-allow-origin'], undefined);
    assert.equal((await request(port, 'GET', '/api/tuning')).headers['cache-control'], 'no-store');
    assert.equal((await request(port, 'GET', '/profiles/x.json')).status, 404);
  } finally { server.close(); }
});

test('errors use a stable safe contract and never leak internals', async () => {
  const leak = `C:\\Users\\${SENTINEL}\\secret.txt at Object.<anonymous> (node_modules/x.js:1:1)`;
  let mode = 'internal';
  const answer = async () => { if (mode === 'model') throw new ModelUnavailableError('O Ollama não está acessível.'); throw new Error(leak); };
  const { server, port } = await listen({ answer, match: () => null, answerStream: async () => { throw new Error(leak); } });
  const quiet = console.log; console.log = () => {};
  try {
    const bodyOf = async (method, route, options) => { const r = await request(port, method, route, options); return { ...r, json: JSON.parse(text(r)) }; };
    const internal = await bodyOf('POST', '/api/answer', { headers: JSON_TYPE, body: QUESTION });
    assert.equal(internal.status, 500);
    assert.equal(internal.json.code, 'internal_error');
    assert.ok(internal.json.requestId);
    assert.equal(text(internal).includes(SENTINEL), false);
    assert.doesNotMatch(text(internal), /node_modules|Users|at Object/);
    const stream = await bodyOf('POST', '/api/answer-stream', { headers: JSON_TYPE, body: QUESTION });
    assert.equal(stream.status, 500);
    assert.equal(text(stream).includes(SENTINEL), false);
    mode = 'model';
    const model = await bodyOf('POST', '/api/answer', { headers: JSON_TYPE, body: QUESTION });
    assert.deepEqual([model.status, model.json.code], [503, 'model_unavailable']);
    const malformed = await bodyOf('POST', '/api/answer', { headers: JSON_TYPE, body: '{bad' });
    assert.deepEqual([malformed.status, malformed.json.code], [400, 'invalid_json']);
    const huge = await bodyOf('POST', '/api/answer', { headers: JSON_TYPE, body: JSON.stringify({ question: 'x'.repeat(300_000) }) });
    assert.deepEqual([huge.status, huge.json.code], [413, 'payload_too_large']);
    assert.equal((await bodyOf('POST', '/api/answer', { headers: JSON_TYPE, body: '{}' })).status, 400);
    const missing = await bodyOf('GET', '/api/does-not-exist');
    assert.deepEqual([missing.status, missing.json.code], [404, 'not_found']);
    const upload = await bodyOf('POST', '/api/transcribe', { headers: { 'content-type': 'multipart/form-data; boundary=x' }, body: '--x--' });
    assert.equal(upload.status, 400);
  } finally { console.log = quiet; server.close(); }
});

test('CV export validates input (400) and still produces a PDF for valid input', async () => {
  const { server, port } = await listen({ cvProfile: null });
  try {
    for (const body of ['{}', '{"cv":5}', '{"cv":[]}', '{"cv":"x"}', 'null']) {
      const res = await request(port, 'POST', '/api/cv/pdf', { headers: JSON_TYPE, body });
      assert.equal(res.status, 400, body);
      assert.ok(['invalid_cv', 'invalid_json'].includes(JSON.parse(text(res)).code), body);
    }
    const incomplete = await request(port, 'POST', '/api/cv/pdf', { headers: JSON_TYPE, body: JSON.stringify({ cv: { identity: { name: 'Pat Example' } } }) });
    assert.equal(incomplete.status, 422);
    assert.equal(JSON.parse(text(incomplete)).code, 'incomplete_cv');
    const cv = { identity: { name: 'Pat Example', title: 'Engineer' }, professionalSummary: 'Synthetic.', skillGroups: [], education: [],
      experiences: [{ role: 'Developer', company: 'Example Co', dates: '2020-2024', bullets: [{ text: 'Built synthetic things.' }], tech: ['Node.js'] }] };
    const ok = await request(port, 'POST', '/api/cv/pdf', { headers: JSON_TYPE, body: JSON.stringify({ cv }) });
    assert.equal(ok.status, 200);
    assert.equal(ok.body.subarray(0, 5).toString(), '%PDF-');
  } finally { server.close(); }
});

test('health exposes a non-path instance fingerprint for the Windows stop script', async () => {
  const { server, port } = await listen({});
  try {
    const json = JSON.parse(text(await request(port, 'GET', '/api/health')));
    assert.equal(json.app, 'interview-lab');
    assert.equal(json.instance.pid, process.pid);
    assert.match(json.instance.root, /^[0-9a-f]{16}$/);
  } finally { server.close(); }
});

test('redaction removes paths, e-mail addresses and token-like strings', () => {
  const synthGsk = 'gsk_synthetic0123456789abcdef012345';
  const synthApiKey = 'synthetic_api_secret_9876543210';
  const out = redactText(
    `open C:\\Users\\${SENTINEL}\\a.json and /home/${SENTINEL}/x.json by pat@example.com ` +
    `Bearer abcdefgh12345678 sk-abcdefghijklmnopqrstuv ${synthGsk} ` +
    `Authorization: Bearer ${synthGsk} x-api-key: ${synthApiKey} GROQ_API_KEY=${synthGsk}`
  );
  assert.equal(/Users|home|pat@|abcdefgh12345678|sk-abc|gsk_synthetic|synthetic_api_secret/.test(out), false, out);
  assert.equal(out.includes(SENTINEL), false);
});

function runServer(extraEnv) {
  const env = { ...process.env };
  for (const key of [
    'INTERVIEWLAB_DATA_MODE',
    'INTERVIEWLAB_DATA_DIR',
    'INTERVIEWLAB_LOG_DIR',
    'INTERVIEWLAB_LOG_CONTENT',
    'INTERVIEWLAB_LOG_DIAGNOSTICS',
    'LOG_FILE',
    'LOG_PERF',
    'NODE_TEST_CONTEXT',
  ]) {
    delete env[key];
  }
  Object.assign(env, extraEnv, { SKIP_WARMUP: '1', OLLAMA_MODEL: 'sentinel-missing-model:0b' });
  const child = spawn(process.execPath, ['server/index.mjs'], { cwd: root, env, stdio: ['ignore', 'pipe', 'pipe'] });
  let output = '';
  child.stdout.on('data', d => { output += d; }); child.stderr.on('data', d => { output += d; });
  return { child, output: () => output };
}
async function waitHealth(port) {
  for (let i = 0; i < 80; i++) {
    const r = await request(port, 'GET', '/api/tuning');
    if (r.status === 200) return;
    await new Promise(r => setTimeout(r, 150));
  }
  throw new Error('server did not start');
}

test('default logs contain no content, paths or secrets; opt-in content logging works; files rotate', async () => {
  const base = mkdtempSync(path.join(os.tmpdir(), `interviewlab-log-${SENTINEL}-`));
  const logDir = path.join(base, 'logs');
  const secretQuestion = `Explain ${SENTINEL} caching strategy for our ${SENTINEL} service.`;
  const ask = port => request(port, 'POST', '/api/answer', { headers: JSON_TYPE, body: JSON.stringify({ question: secretQuestion, language: 'en' }) });
  const readLogs = () => readdirSync(logDir).map(f => readFileSync(path.join(logDir, f), 'utf8')).join('\n');
  try {
    const a = runServer({ PORT: '3941', INTERVIEWLAB_LOG_DIR: logDir, LOG_MAX_BYTES: '600', INTERVIEWLAB_DATA_MODE: 'generic' });
    try {
      await waitHealth(3941);
      for (let i = 0; i < 6; i++) await ask(3941);
      await request(3941, 'POST', '/api/answer', { headers: JSON_TYPE, body: '{bad' });
      await new Promise(r => setTimeout(r, 400));
    } finally { a.child.kill(); }
    const logged = readLogs() + a.output();
    assert.equal(logged.includes(SENTINEL), false, 'sentinel leaked into default logs');
    assert.equal(logged.includes(base), false, 'path leaked into logs');
    assert.match(logged, /\[Question\] \d+ caracteres/);
    const files = readdirSync(logDir);
    assert.ok(files.includes('interview-lab.log'));
    assert.ok(files.length >= 2 && files.length <= 4, `rotation expected, got ${files.join(',')}`);

    const logDir2 = path.join(base, 'content-logs');
    const b = runServer({ PORT: '3942', INTERVIEWLAB_LOG_DIR: logDir2, INTERVIEWLAB_LOG_CONTENT: '1', INTERVIEWLAB_DATA_MODE: 'generic' });
    try {
      await waitHealth(3942);
      await request(3942, 'POST', '/api/answer', { headers: JSON_TYPE, body: JSON.stringify({ question: secretQuestion, language: 'en' }) });
      await new Promise(r => setTimeout(r, 400));
    } finally { b.child.kill(); }
    assert.match(b.output(), /AVISO DE PRIVACIDADE/);
    assert.equal(readdirSync(logDir2).map(f => readFileSync(path.join(logDir2, f), 'utf8')).join('').includes(SENTINEL), true);
  } finally { rmSync(base, { recursive: true, force: true }); }
});

test('an invalid private dataset refuses to start without printing its path or contents', async () => {
  const base = mkdtempSync(path.join(os.tmpdir(), `interviewlab-bad-${SENTINEL}-`));
  try {
    mkdirSync(path.join(base, 'data'));
    writeFileSync(path.join(base, 'data', 'dataset.v1.json'), `{"version":1,"leak":"${SENTINEL}-content"`);
    const run = runServer({ PORT: '3943', INTERVIEWLAB_DATA_DIR: path.join(base, 'data'), LOG_FILE: '0' });
    const code = await new Promise(resolve => { run.child.on('exit', resolve); setTimeout(() => { run.child.kill(); resolve('timeout'); }, 15000); });
    assert.equal(code, 1);
    assert.equal(run.output().includes(SENTINEL), false, 'dataset path or content leaked');
  } finally { rmSync(base, { recursive: true, force: true }); }
});

test('SPA entry routes still serve index.html inside dot-prefixed directories while dotfiles inside publicDir stay blocked', async () => {
  const base = mkdtempSync(path.join(os.tmpdir(), 'interviewlab-dotparent-'));
  const dotPublic = path.join(base, '.dot-workspace', 'public');
  mkdirSync(dotPublic, { recursive: true });
  writeFileSync(path.join(dotPublic, 'index.html'), '<!doctype html><html><body>dot-ok</body></html>', 'utf8');
  writeFileSync(path.join(dotPublic, '.hidden-secret'), 'never-serve', 'utf8');
  const { server, port } = await listen({ publicDir: dotPublic });
  try {
    for (const route of ['/', '/playbook.html', '/study.html', '/cv.html']) {
      const res = await request(port, 'GET', route);
      assert.equal(res.status, 200, `${route} must return 200 even under a dot-prefixed parent directory`);
      assert.match(text(res), /dot-ok/);
    }
    const hidden = await request(port, 'GET', '/.hidden-secret');
    assert.equal(hidden.status, 404, 'dotfiles inside publicDir must remain blocked');
  } finally {
    server.close();
    rmSync(base, { recursive: true, force: true });
  }
});
