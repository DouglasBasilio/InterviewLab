import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { spawn, spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const stop = (port, ...extra) => spawnSync(process.execPath, ['scripts/stop-server.mjs', '--port', String(port), ...extra], { cwd: root, encoding: 'utf8' });
const listenOn = (port, handler) => new Promise(resolve => { const s = http.createServer(handler).listen(port, '127.0.0.1', () => resolve(s)); });
const alive = port => fetch(`http://127.0.0.1:${port}/`).then(() => true, () => false);

test('Windows launchers never stop processes by image name and delegate to the ownership check', () => {
  for (const name of ['iniciar-windows.cmd', 'reiniciar-windows.cmd']) {
    const body = readFileSync(new URL(`../${name}`, import.meta.url), 'utf8');
    assert.doesNotMatch(body, /taskkill/i, name);
    assert.doesNotMatch(body, /\/im\b/i, name);
    assert.doesNotMatch(body, /\bnetstat\b/i, name);
    assert.match(body, /stop-server\.mjs/);
  }
});

test('stop script: nothing running, then refuses a foreign listener and leaves it running', async () => {
  const free = stop(3951);
  assert.equal(free.status, 0);
  const foreign = await listenOn(3952, (_req, res) => res.end('{"app":"something-else"}'));
  const lookalike = await listenOn(3953, (_req, res) => res.setHeader('content-type', 'application/json').end(JSON.stringify({ ok: true, app: 'interview-lab', instance: { pid: process.pid, root: 'deadbeefdeadbeef' } })));
  try {
    for (const port of [3952, 3953]) {
      const result = stop(port);
      assert.equal(result.status, 3, result.stderr);
      assert.equal(stop(port, '--check').status, 3);
      assert.equal(await alive(port), true, 'foreign listener must survive');
    }
    assert.ok(process.pid > 0); // the lookalike named this very process; it was not killed
  } finally { foreign.close(); lookalike.close(); }
});

test('stop script stops this application only after verifying its fingerprint', async () => {
  const env = { ...process.env, PORT: '3954', SKIP_WARMUP: '1', LOG_FILE: '0', INTERVIEWLAB_DATA_MODE: 'generic' };
  delete env.NODE_TEST_CONTEXT;
  const child = spawn(process.execPath, ['server/index.mjs'], { cwd: root, env, stdio: 'ignore' });
  try {
    for (let i = 0; i < 60 && !(await alive(3954)); i++) await new Promise(r => setTimeout(r, 200));
    assert.equal(stop(3954, '--check').status, 20);
    assert.equal(stop(3954).status, 0);
    assert.equal(await alive(3954), false);
  } finally { child.kill(); }
});

test('stop script rejects invalid ports', () => {
  assert.equal(stop('abc').status, 2);
  assert.equal(stop(70000).status, 2);
});
