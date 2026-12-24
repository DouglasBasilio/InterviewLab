// Guards the goto() readiness contract and bounded Chromium/HTTP cleanup on startup, CDP, and navigation failures.
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { spawn } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { WebSocketServer } from 'ws';
import { CHROME_BIN, launchChromium, removeProfileDir, teardownResources } from './helpers/chromium.mjs';

const PAGE = `<!doctype html><html><body><script type="module">window.__hook = { ready: true };</script></body></html>`;
const RESPONSE_DELAY_MS = 400;                          // the outgoing document stays current (and "complete") while the server is slow

function isPidAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return err?.code === 'EPERM';
  }
}

async function closeServerCleanly(server, timers = []) {
  for (const t of timers) clearTimeout(t);
  server.closeAllConnections?.();
  if (!server.listening) return;
  await new Promise(resolve => server.close(() => resolve()));
}

test('goto() resolves only after the new document has run its module scripts', { skip: !CHROME_BIN }, async () => {
  const timers = [];
  const server = http.createServer((_req, res) => {
    res.setHeader('content-type', 'text/html');
    const t = setTimeout(() => {
      if (!res.destroyed && !res.writableEnded) res.end(PAGE);
    }, RESPONSE_DELAY_MS);
    t.unref?.();
    timers.push(t);
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const url = `http://127.0.0.1:${server.address().port}/`;
  let chrome = null;
  try {
    chrome = await launchChromium();
    for (let i = 0; i < 4; i++) {                      // first from about:blank, then re-navigating to the very same URL
      await chrome.goto(url);
      assert.equal(await chrome.evaluate('typeof window.__hook === "object" && window.__hook.ready === true'), true, `navigation #${i + 1}: hook must exist immediately after goto()`);
    }
    assert.deepEqual(chrome.consoleErrors, []);
  } finally {
    await chrome?.close();
    await closeServerCleanly(server, timers);
  }
  assert.equal(server.listening, false);
  if (chrome?.userDataDir) assert.equal(existsSync(chrome.userDataDir), false);
});

test('launchChromium cleans up child process and temp profile on CDP startup timeout', async () => {
  const workDir = mkdtempSync(path.join(os.tmpdir(), 'il-chrome-test-'));
  const pidFile = path.join(workDir, 'child.pid');
  const profileDir = mkdtempSync(path.join(os.tmpdir(), 'il-chrome-profile-'));
  try {
    const stubCode = `
      const fs = require('node:fs');
      fs.writeFileSync(${JSON.stringify(pidFile)}, String(process.pid));
      setInterval(() => {}, 1000);
    `;
    await assert.rejects(
      () => launchChromium({
        binary: process.execPath,
        args: ['-e', stubCode],
        startupTimeoutMs: 250,
        userDataDir: profileDir,
      }),
      /Chromium CDP startup timeout/,
    );
    assert.equal(existsSync(profileDir), false, 'temporary browser profile directory must be deleted on startup timeout');
    if (existsSync(pidFile)) {
      const childPid = Number(readFileSync(pidFile, 'utf8').trim());
      assert.equal(isPidAlive(childPid), false, `spawned child pid ${childPid} must not remain orphaned after startup timeout`);
    }
  } finally {
    rmSync(workDir, { recursive: true, force: true });
    rmSync(profileDir, { recursive: true, force: true });
  }
});

test('launchChromium cleans up child process, WebSocket, and temp profile on CDP connection failure and partial CDP timeout', async () => {
  const workDir = mkdtempSync(path.join(os.tmpdir(), 'il-chrome-cdp-'));
  try {
    // Case A: DevTools URL points to a closed/unreachable port
    const probeServer = http.createServer();
    await new Promise(resolve => probeServer.listen(0, '127.0.0.1', resolve));
    const closedPort = probeServer.address().port;
    await new Promise(resolve => probeServer.close(resolve));

    const pidFileA = path.join(workDir, 'childA.pid');
    const profileA = mkdtempSync(path.join(os.tmpdir(), 'il-chrome-profileA-'));
    const stubA = `
      const fs = require('node:fs');
      fs.writeFileSync(${JSON.stringify(pidFileA)}, String(process.pid));
      console.error('DevTools listening on ws://127.0.0.1:${closedPort}/devtools/browser/fake');
      setInterval(() => {}, 1000);
    `;
    await assert.rejects(
      () => launchChromium({
        binary: process.execPath,
        args: ['-e', stubA],
        startupTimeoutMs: 2_000,
        connectTimeoutMs: 500,
        userDataDir: profileA,
      }),
    );
    assert.equal(existsSync(profileA), false, 'profile dir must be removed on CDP connection failure');
    const pidA = Number(readFileSync(pidFileA, 'utf8').trim());
    assert.equal(isPidAlive(pidA), false, `child pid ${pidA} must be terminated on CDP connection failure`);

    // Case B: CDP WebSocket connects, but Target.createTarget never replies (partial init timeout)
    const wsServer = http.createServer();
    const wss = new WebSocketServer({ server: wsServer });
    let connectedSockets = 0;
    wss.on('connection', ws => {
      connectedSockets++;
      ws.on('close', () => { connectedSockets--; });
    });
    await new Promise(resolve => wsServer.listen(0, '127.0.0.1', resolve));
    const wsPort = wsServer.address().port;

    const pidFileB = path.join(workDir, 'childB.pid');
    const profileB = mkdtempSync(path.join(os.tmpdir(), 'il-chrome-profileB-'));
    const stubB = `
      const fs = require('node:fs');
      fs.writeFileSync(${JSON.stringify(pidFileB)}, String(process.pid));
      console.error('DevTools listening on ws://127.0.0.1:${wsPort}/devtools/browser/hang');
      setInterval(() => {}, 1000);
    `;
    try {
      await assert.rejects(
        () => launchChromium({
          binary: process.execPath,
          args: ['-e', stubB],
          startupTimeoutMs: 2_000,
          connectTimeoutMs: 1_000,
          cdpTimeoutMs: 200,
          userDataDir: profileB,
        }),
        /CDP timeout waiting for Target\.createTarget/,
      );
      assert.equal(existsSync(profileB), false, 'profile dir must be removed on partial CDP timeout');
      const pidB = Number(readFileSync(pidFileB, 'utf8').trim());
      assert.equal(isPidAlive(pidB), false, `child pid ${pidB} must be terminated on partial CDP timeout`);
      await new Promise(r => setTimeout(r, 80));
      assert.equal(connectedSockets, 0, 'CDP WebSocket must be closed after partial init failure');
    } finally {
      wss.close();
      await closeServerCleanly(wsServer);
      rmSync(profileB, { recursive: true, force: true });
    }
  } finally {
    rmSync(workDir, { recursive: true, force: true });
  }
});

test('navigation timeout cleans up Chromium, temp profile, and HTTP server cleanly', { skip: !CHROME_BIN }, async () => {
  const hungResponses = [];
  const server = http.createServer((_req, res) => {
    res.writeHead(200, { 'content-type': 'text/html' });
    res.write('<!doctype html><html><body>waiting...');
    hungResponses.push(res);
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const url = `http://127.0.0.1:${server.address().port}/slow`;
  let chrome = null;
  try {
    chrome = await launchChromium();
    await assert.rejects(
      () => chrome.goto(url, { timeoutMs: 350 }),
      /Timed out waiting for/,
    );
  } finally {
    for (const r of hungResponses) { try { r.destroy(); } catch {} }
    await chrome?.close();
    await closeServerCleanly(server);
  }
  assert.equal(server.listening, false, 'HTTP server must be closed after navigation timeout');
  assert.equal(isPidAlive(chrome.pid), false, 'Chromium process must exit after close()');
  assert.equal(existsSync(chrome.userDataDir), false, 'temporary browser profile must be deleted after close()');
});

test('failed Chromium startup inside try/finally leaves zero active handles blocking Node worker exit', async () => {
  const helperUrl = new URL('./helpers/chromium.mjs', import.meta.url).href;
  const script = `
    import http from 'node:http';
    import { launchChromium } from ${JSON.stringify(helperUrl)};
    const server = http.createServer((_req, res) => res.end('ok'));
    await new Promise(r => server.listen(0, '127.0.0.1', r));
    let chrome = null;
    try {
      chrome = await launchChromium({
        binary: process.execPath,
        args: ['-e', 'setInterval(() => {}, 1000)'],
        startupTimeoutMs: 200,
      });
    } catch (err) {
      if (!/Chromium CDP startup timeout/.test(err.message)) throw err;
    } finally {
      await chrome?.close();
      server.closeAllConnections?.();
      await new Promise(r => server.close(r));
    }
  `;
  const worker = spawn(process.execPath, ['--input-type=module', '-e', script], {
    cwd: path.dirname(fileURLToPath(import.meta.url)),
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: true,
  });
  let stderr = '';
  worker.stderr.on('data', c => { stderr += c.toString('utf8'); });
  const exitCode = await new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      try { worker.kill('SIGKILL'); } catch {}
      reject(new Error(`Node worker hung with active handles after failed launchChromium: ${stderr}`));
    }, 5_000);
    worker.once('exit', code => { clearTimeout(timer); resolve(code); });
    worker.once('error', err => { clearTimeout(timer); reject(err); });
  });
  assert.equal(exitCode, 0, `Worker exited with ${exitCode}: ${stderr}`);
});

test('launchChromium cleanup terminates surviving descendant when parent exits and descendant ignores SIGTERM', async () => {
  const workDir = mkdtempSync(path.join(os.tmpdir(), 'il-chrome-tree-'));
  const cleanupPids = [];
  const cleanupProfiles = [];
  const detachDescendant = process.platform === 'win32';
  const maxBoundedMs = process.platform === 'win32' ? 10_000 : 5_000;

  const makeDescendantCode = pidFile => `
    const fs = require('node:fs');
    process.on('SIGTERM', () => {});
    const tmp = ${JSON.stringify(pidFile)} + '.tmp';
    fs.writeFileSync(tmp, String(process.pid));
    fs.renameSync(tmp, ${JSON.stringify(pidFile)});
    setInterval(() => {}, 1000);
  `;

  try {
    // Sub-case A: parent is alive when cleanup begins; on POSIX parent exits on SIGTERM while
    // descendant in the same process group ignores SIGTERM; on Windows taskkill /T /F runs
    // before proc.kill() so detached descendant is terminated with the tree.
    const probeServer = http.createServer();
    await new Promise(resolve => probeServer.listen(0, '127.0.0.1', resolve));
    const closedPort = probeServer.address().port;
    await new Promise(resolve => probeServer.close(resolve));

    const parentPidFileA = path.join(workDir, 'parentA.pid');
    const descendantPidFileA = path.join(workDir, 'descendantA.pid');
    const profileA = mkdtempSync(path.join(os.tmpdir(), 'il-chrome-treeA-'));
    cleanupProfiles.push(profileA);
    const parentCodeA = `
      const { spawn } = require('node:child_process');
      const fs = require('node:fs');
      const child = spawn(process.execPath, ['-e', ${JSON.stringify(makeDescendantCode(descendantPidFileA))}], {
        stdio: 'ignore',
        windowsHide: true,
        detached: ${JSON.stringify(detachDescendant)},
      });
      if (${JSON.stringify(detachDescendant)}) child.unref();
      const iv = setInterval(() => {
        if (!fs.existsSync(${JSON.stringify(descendantPidFileA)})) return;
        clearInterval(iv);
        fs.writeFileSync(${JSON.stringify(parentPidFileA)}, String(process.pid));
        console.error('DevTools listening on ws://127.0.0.1:${closedPort}/devtools/browser/tree-a');
      }, 15);
      setInterval(() => {}, 1000);
    `;

    const startedA = Date.now();
    await assert.rejects(() => launchChromium({
      binary: process.execPath,
      args: ['-e', parentCodeA],
      startupTimeoutMs: 5_000,
      connectTimeoutMs: 500,
      userDataDir: profileA,
    }));
    const elapsedA = Date.now() - startedA;

    assert.equal(existsSync(parentPidFileA), true, 'parent A must have started before cleanup');
    assert.equal(existsSync(descendantPidFileA), true, 'descendant A must have started before cleanup');
    const parentPidA = Number(readFileSync(parentPidFileA, 'utf8').trim());
    const descendantPidA = Number(readFileSync(descendantPidFileA, 'utf8').trim());
    cleanupPids.push(parentPidA, descendantPidA);

    assert.equal(isPidAlive(parentPidA), false, `parent A (${parentPidA}) must not remain alive`);
    assert.equal(isPidAlive(descendantPidA), false, `surviving descendant A (${descendantPidA}) must be terminated even after parent exits`);
    assert.equal(existsSync(profileA), false, 'profile A must be deleted');
    assert.ok(elapsedA < maxBoundedMs, `cleanup A must complete within ${maxBoundedMs}ms (took ${elapsedA}ms)`);

    // Sub-case B: parent exits on its own before cleanup starts, leaving a surviving descendant
    // that ignores SIGTERM. Cleanup must still eliminate the descendant within a bounded deadline.
    const parentPidFileB = path.join(workDir, 'parentB.pid');
    const descendantPidFileB = path.join(workDir, 'descendantB.pid');
    const profileB = mkdtempSync(path.join(os.tmpdir(), 'il-chrome-treeB-'));
    cleanupProfiles.push(profileB);
    const parentCodeB = `
      const { spawn } = require('node:child_process');
      const fs = require('node:fs');
      const child = spawn(process.execPath, ['-e', ${JSON.stringify(makeDescendantCode(descendantPidFileB))}], {
        stdio: 'ignore',
        windowsHide: true,
        detached: ${JSON.stringify(detachDescendant)},
      });
      if (${JSON.stringify(detachDescendant)}) child.unref();
      const iv = setInterval(() => {
        if (!fs.existsSync(${JSON.stringify(descendantPidFileB)})) return;
        clearInterval(iv);
        fs.writeFileSync(${JSON.stringify(parentPidFileB)}, String(process.pid));
        process.exit(0);
      }, 15);
    `;

    const startedB = Date.now();
    await assert.rejects(
      () => launchChromium({
        binary: process.execPath,
        args: ['-e', parentCodeB],
        startupTimeoutMs: 5_000,
        userDataDir: profileB,
      }),
      /Chromium exited \(0\)/,
    );
    const elapsedB = Date.now() - startedB;

    assert.equal(existsSync(parentPidFileB), true, 'parent B must have started before exiting');
    assert.equal(existsSync(descendantPidFileB), true, 'descendant B must have started before parent exited');
    const parentPidB = Number(readFileSync(parentPidFileB, 'utf8').trim());
    const descendantPidB = Number(readFileSync(descendantPidFileB, 'utf8').trim());
    cleanupPids.push(parentPidB, descendantPidB);

    assert.equal(isPidAlive(parentPidB), false, `parent B (${parentPidB}) must have exited`);
    assert.equal(isPidAlive(descendantPidB), false, `orphaned descendant B (${descendantPidB}) must be terminated after parent exit`);
    assert.equal(existsSync(profileB), false, 'profile B must be deleted');
    assert.ok(elapsedB < maxBoundedMs, `cleanup B must complete within ${maxBoundedMs}ms (took ${elapsedB}ms)`);
  } finally {
    for (const pid of cleanupPids) {
      if (isPidAlive(pid)) {
        try { process.kill(pid, 'SIGKILL'); } catch {}
      }
    }
    for (const dir of cleanupProfiles) rmSync(dir, { recursive: true, force: true });
    rmSync(workDir, { recursive: true, force: true });
  }
});

test('removeProfileDir retries transient EBUSY and tolerates persistent Windows-style locks past deadline', async () => {
  let calls = 0;
  const transient = await removeProfileDir('/tmp/fake-transient', {
    timeoutMs: 300,
    retryDelayMs: 10,
    tolerateLockedDir: true,
    rmFn: async () => {
      calls++;
      if (calls < 3) {
        const err = new Error('EBUSY: resource busy');
        err.code = 'EBUSY';
        throw err;
      }
    },
  });
  assert.deepEqual(transient, { removed: true, errorCode: null });
  assert.equal(calls, 3);

  const persistent = await removeProfileDir('/tmp/fake-locked', {
    timeoutMs: 40,
    retryDelayMs: 10,
    tolerateLockedDir: true,
    rmFn: async () => {
      const err = new Error('EBUSY: resource busy');
      err.code = 'EBUSY';
      throw err;
    },
  });
  assert.deepEqual(persistent, { removed: false, errorCode: 'EBUSY' });

  await assert.rejects(
    () => removeProfileDir('/tmp/fake-strict', {
      timeoutMs: 30,
      retryDelayMs: 10,
      tolerateLockedDir: false,
      rmFn: async () => {
        const err = new Error('EBUSY: resource busy');
        err.code = 'EBUSY';
        throw err;
      },
    }),
    /EBUSY/,
  );
});

test('teardownResources closes the HTTP server even when browser cleanup throws', async () => {
  const server = http.createServer((_req, res) => res.end('ok'));
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  assert.equal(server.listening, true);

  let serverClosed = false;
  await assert.rejects(
    () => teardownResources(
      async () => {
        const err = new Error('EBUSY: simulated chrome cleanup failure');
        err.code = 'EBUSY';
        throw err;
      },
      async () => {
        server.closeAllConnections?.();
        await new Promise(resolve => server.close(() => { serverClosed = true; resolve(); }));
      },
    ),
    /EBUSY/,
  );
  assert.equal(serverClosed, true);
  assert.equal(server.listening, false);
});
