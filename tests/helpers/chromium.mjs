// Shared real-Chromium harness (zero-dependency CDP driver over the `ws` package) for the streaming browser tests.
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { WebSocket } from 'ws';

function findChromiumBinary() {
  const candidates = [
    process.env.CHROME_PATH,
    process.env.CHROMIUM_PATH,
    'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
    'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
    'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
    'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
    '/usr/bin/google-chrome',
    '/usr/bin/google-chrome-stable',
    '/usr/bin/chromium',
    '/usr/bin/chromium-browser',
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  ].filter(Boolean);
  return candidates.find(p => existsSync(p)) || null;
}

export const CHROME_BIN = findChromiumBinary();

function raceTimeout(promise, ms, message) {
  let timer;
  return Promise.race([
    promise,
    new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Error(message)), ms);
      timer.unref?.();
    }),
  ]).finally(() => clearTimeout(timer));
}

function sleep(ms) {
  return new Promise(resolve => {
    setTimeout(resolve, ms);
  });
}

function waitWithTimeout(promise, ms) {
  let timer;
  return Promise.race([
    promise,
    new Promise(resolve => {
      timer = setTimeout(resolve, ms);
    }),
  ]).finally(() => clearTimeout(timer));
}

function openWebSocket(url, timeoutMs) {
  const ws = new WebSocket(url);
  let onOpen;
  let onError;
  let onClose;
  const openPromise = new Promise((resolve, reject) => {
    onOpen = () => resolve(ws);
    onError = err => reject(err instanceof Error ? err : new Error(String(err)));
    onClose = code => reject(new Error(`WebSocket closed before open (${code})`));
    ws.once('open', onOpen);
    ws.once('error', onError);
    ws.once('close', onClose);
  }).finally(() => {
    ws.off('open', onOpen);
    ws.off('error', onError);
    ws.off('close', onClose);
  });
  return raceTimeout(openPromise, timeoutMs, `CDP WebSocket open timeout (${url})`).catch(err => {
    try { ws.terminate(); } catch { /* ignore */ }
    throw err;
  });
}

async function waitForChromeCdpReady(wsUrl, deadlineMs) {
  let port;
  try {
    port = new URL(wsUrl).port;
  } catch {
    return wsUrl;
  }
  if (!port) return wsUrl;
  const versionUrl = `http://127.0.0.1:${port}/json/version`;
  let lastError = null;
  while (Date.now() < deadlineMs) {
    const remaining = deadlineMs - Date.now();
    if (remaining <= 0) break;
    try {
      const res = await fetch(versionUrl, {
        signal: AbortSignal.timeout(Math.min(remaining, 2_000)),
      });
      if (res.ok) {
        const info = await res.json();
        if (typeof info?.webSocketDebuggerUrl === 'string' && info.webSocketDebuggerUrl.startsWith('ws://')) {
          return info.webSocketDebuggerUrl;
        }
        return wsUrl;
      }
      lastError = new Error(`CDP /json/version returned HTTP ${res.status}`);
    } catch (err) {
      lastError = err;
    }
    const waitMs = Math.min(100, Math.max(0, deadlineMs - Date.now()));
    if (waitMs > 0) await sleep(waitMs);
  }
  throw lastError || new Error(`CDP /json/version readiness timeout (${versionUrl})`);
}

async function openWebSocketWithRetry(url, totalTimeoutMs, { retryOnTransient = false } = {}) {
  if (!retryOnTransient) return openWebSocket(url, totalTimeoutMs);
  const deadline = Date.now() + totalTimeoutMs;
  let lastErr = null;
  while (Date.now() < deadline) {
    const remaining = deadline - Date.now();
    if (remaining <= 0) break;
    const attemptTimeout = Math.min(remaining, 8_000);
    try {
      return await openWebSocket(url, attemptTimeout);
    } catch (err) {
      lastErr = err;
      const afterErr = deadline - Date.now();
      if (afterErr <= 200) break;
      await sleep(Math.min(150, afterErr - 100));
    }
  }
  throw lastErr || new Error(`CDP WebSocket open timeout (${url})`);
}

function rejectPendingMap(map, reason) {
  for (const [, entry] of map) {
    clearTimeout(entry.timer);
    entry.reject(reason);
  }
  map.clear();
}

function isProcessGroupAlive(pgid) {
  if (!Number.isInteger(pgid) || pgid <= 0 || process.platform === 'win32') return false;
  try {
    process.kill(-pgid, 0);
    return true;
  } catch (err) {
    return err?.code === 'EPERM';
  }
}

function killProcessGroupOrPid(proc, signal) {
  if (!proc?.pid) return;
  if (process.platform !== 'win32') {
    try { process.kill(-proc.pid, signal); } catch { /* process group may already be gone */ }
  }
  if (proc.exitCode === null && proc.signalCode === null) {
    try { proc.kill(signal); } catch { /* process may already be gone */ }
  }
}

async function waitUntilSettled(predicate, timeoutMs, intervalMs = 25) {
  const deadline = Date.now() + timeoutMs;
  while (predicate() && Date.now() < deadline) {
    await sleep(intervalMs);
  }
}

const WIN_TOOLHELP_DESCENDANTS_PY = `
import ctypes, ctypes.wintypes as w, os, sys
root = int(sys.argv[1])
cutoff_ms = float(sys.argv[2])
self_pid = os.getpid()
node_pid = int(sys.argv[3])
TH32CS_SNAPPROCESS = 0x00000002
PROCESS_QUERY_LIMITED_INFORMATION = 0x1000
PROCESS_TERMINATE = 0x0001
INVALID_HANDLE_VALUE = w.HANDLE(-1).value
class PE32(ctypes.Structure):
    _fields_ = [
        ('dwSize', w.DWORD), ('cntUsage', w.DWORD), ('th32ProcessID', w.DWORD),
        ('th32DefaultHeapID', ctypes.c_void_p), ('th32ModuleID', w.DWORD),
        ('cntThreads', w.DWORD), ('th32ParentProcessID', w.DWORD),
        ('pcPriClassBase', w.LONG), ('dwFlags', w.DWORD), ('szExeFile', w.WCHAR * 260),
    ]
class FILETIME(ctypes.Structure):
    _fields_ = [('dwLowDateTime', w.DWORD), ('dwHighDateTime', w.DWORD)]
k = ctypes.WinDLL('kernel32', use_last_error=True)
k.CreateToolhelp32Snapshot.argtypes = [w.DWORD, w.DWORD]
k.CreateToolhelp32Snapshot.restype = w.HANDLE
k.Process32FirstW.argtypes = [w.HANDLE, ctypes.POINTER(PE32)]
k.Process32FirstW.restype = w.BOOL
k.Process32NextW.argtypes = [w.HANDLE, ctypes.POINTER(PE32)]
k.Process32NextW.restype = w.BOOL
k.OpenProcess.argtypes = [w.DWORD, w.BOOL, w.DWORD]
k.OpenProcess.restype = w.HANDLE
k.GetProcessTimes.argtypes = [
    w.HANDLE, ctypes.POINTER(FILETIME), ctypes.POINTER(FILETIME),
    ctypes.POINTER(FILETIME), ctypes.POINTER(FILETIME),
]
k.GetProcessTimes.restype = w.BOOL
k.TerminateProcess.argtypes = [w.HANDLE, w.UINT]
k.TerminateProcess.restype = w.BOOL
k.CloseHandle.argtypes = [w.HANDLE]
k.CloseHandle.restype = w.BOOL
snap = k.CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0)
if not snap or snap == INVALID_HANDLE_VALUE:
    sys.exit(1)
children = {}
pe = PE32()
pe.dwSize = ctypes.sizeof(PE32)
try:
    if k.Process32FirstW(snap, ctypes.byref(pe)):
        while True:
            children.setdefault(pe.th32ParentProcessID, []).append(pe.th32ProcessID)
            if not k.Process32NextW(snap, ctypes.byref(pe)):
                break
finally:
    k.CloseHandle(snap)
found = []
seen = {root, self_pid, node_pid}
stack = list(children.get(root, ()))
while stack:
    pid = stack.pop()
    if pid in seen or pid <= 0:
        continue
    seen.add(pid)
    h = k.OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, False, pid)
    if not h:
        continue
    try:
        ct, et, kt, ut = FILETIME(), FILETIME(), FILETIME(), FILETIME()
        if k.GetProcessTimes(h, ctypes.byref(ct), ctypes.byref(et), ctypes.byref(kt), ctypes.byref(ut)):
            ft = (ct.dwHighDateTime << 32) | ct.dwLowDateTime
            created_ms = (ft - 116444736000000000) / 10000.0
            if created_ms >= cutoff_ms:
                found.append(pid)
                stack.extend(children.get(pid, ()))
    finally:
        k.CloseHandle(h)
for pid in reversed(found):
    ht = k.OpenProcess(PROCESS_TERMINATE, False, pid)
    if ht:
        try:
            k.TerminateProcess(ht, 1)
        finally:
            k.CloseHandle(ht)
    print(pid)
`.trim();

function isWindowsPidAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error?.code === 'EPERM';
  }
}

function runBoundedCapture(bin, args, env, timeoutMs) {
  return new Promise(resolve => {
    let stdout = '';
    let stderr = '';
    let settled = false;
    let timedOut = false;
    let child = null;
    const finish = result => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (child) {
        try { child.stdout?.destroy(); } catch { /* ignore */ }
        try { child.stderr?.destroy(); } catch { /* ignore */ }
        try { child.removeAllListeners(); } catch { /* ignore */ }
        try { child.unref(); } catch { /* ignore */ }
      }
      resolve(result);
    };
    try {
      child = spawn(bin, args, {
        stdio: ['ignore', 'pipe', 'pipe'],
        env,
        windowsHide: true,
      });
    } catch (error) {
      return finish({ status: null, error, stdout: '', stderr: '', timedOut: false });
    }
    const timer = setTimeout(() => {
      timedOut = true;
      try { child.kill('SIGKILL'); } catch { /* ignore */ }
      finish({ status: null, error: new Error(`ETIMEDOUT after ${timeoutMs}ms`), stdout, stderr, timedOut: true });
    }, timeoutMs);
    timer.unref?.();
    child.stdout?.on('data', chunk => { stdout += chunk.toString('utf8'); });
    child.stderr?.on('data', chunk => { stderr += chunk.toString('utf8'); });
    child.once('error', error => finish({ status: null, error, stdout, stderr, timedOut }));
    child.once('close', status => finish({ status, error: null, stdout, stderr, timedOut }));
  });
}

function resolveWindowsPythonCandidates() {
  const candidates = [];
  const seen = new Set();
  const add = (bin, prefixArgs = []) => {
    if (!bin) return;
    const key = bin.toLowerCase();
    if (seen.has(key)) return;
    seen.add(key);
    candidates.push({ bin, prefixArgs });
  };
  if (process.env.PYTHON) add(process.env.PYTHON);
  if (process.env.pythonLocation) {
    const hostedPy = path.join(process.env.pythonLocation, 'python.exe');
    if (existsSync(hostedPy)) add(hostedPy);
  }
  add('python');
  add('py', ['-3']);
  return candidates;
}

function parsePidLines(stdout) {
  return String(stdout || '')
    .split(/\r?\n/)
    .map(line => Number(line.trim()))
    .filter(pid => Number.isInteger(pid) && pid > 0 && pid !== process.pid);
}

async function terminateWindowsOrphanedDescendants(parentPid, procStartedAtMs, childEnv) {
  if (!Number.isInteger(parentPid) || parentPid <= 0) return;
  const cutoffMs = Math.max(0, procStartedAtMs - 2_000);
  let pids = [];
  let pythonAttempted = false;
  let pythonSucceeded = false;

  // Primary zero-WMI path: native Win32 CreateToolhelp32Snapshot + GetProcessTimes + TerminateProcess
  // via Python ctypes with explicit 64-bit HANDLE signatures (terminates descendants in one pass).
  for (const { bin, prefixArgs } of resolveWindowsPythonCandidates()) {
    const pyArgs = [...prefixArgs, '-I', '-c', WIN_TOOLHELP_DESCENDANTS_PY, String(parentPid), String(cutoffMs), String(process.pid)];
    const res = await runBoundedCapture(bin, pyArgs, childEnv, 7_000);
    if (res.error?.code === 'ENOENT') continue;
    pythonAttempted = true;
    if (!res.error && res.status === 0) {
      pythonSucceeded = true;
      pids = parsePidLines(res.stdout);
      break;
    }
    const detail = res.error?.message || `exit=${res.status}`;
    const errOut = String(res.stderr || '').trim().slice(0, 200);
    process.stderr.write(`[chromium-helper] Windows Toolhelp32 sweep (${bin}) failed: ${detail}${errOut ? ` (${errOut})` : ''}\n`);
    break;
  }

  // Fallback path only when Python is unavailable on the host: PowerShell CIM query.
  if (!pythonAttempted) {
    const cutoffIso = new Date(cutoffMs).toISOString();
    const cmd = `$cutoff = [DateTimeOffset]::Parse('${cutoffIso}').UtcDateTime; Get-CimInstance Win32_Process -Filter "ParentProcessId = ${parentPid}" | Where-Object { $_.CreationDate -and $_.CreationDate.ToUniversalTime() -ge $cutoff } | Select-Object -ExpandProperty ProcessId`;
    for (const shellBin of ['pwsh.exe', 'powershell.exe']) {
      const res = await runBoundedCapture(shellBin, ['-NoProfile', '-NonInteractive', '-Command', cmd], childEnv, 6_500);
      if (res.error?.code === 'ENOENT') continue;
      if (!res.error && res.status === 0) {
        pids = parsePidLines(res.stdout);
      } else {
        const detail = res.error?.message || `exit=${res.status}`;
        process.stderr.write(`[chromium-helper] Windows CIM fallback (${shellBin}) failed: ${detail}\n`);
      }
      break;
    }
  }

  if (pids.length === 0) return;

  // If the fallback path discovered PIDs (or if any PID survived TerminateProcess),
  // force-terminate them in-process via Node's SIGKILL (Win32 TerminateProcess) and taskkill /T /F.
  const remaining = () => pids.filter(isWindowsPidAlive);
  if (!pythonSucceeded || remaining().length > 0) {
    const alive = remaining();
    if (alive.length > 0 && !pythonSucceeded) {
      try {
        const args = alive.flatMap(pid => ['/PID', String(pid)]);
        args.push('/T', '/F');
        spawnSync('taskkill', args, {
          stdio: 'ignore',
          env: childEnv,
          windowsHide: true,
          timeout: 2_500,
        });
      } catch { /* ignore */ }
    }
    for (const pid of remaining()) {
      try { process.kill(pid, 'SIGKILL'); } catch { /* ignore */ }
    }
  }

  // TerminateProcess / taskkill may return before Windows finishes reaping the process handle.
  await waitUntilSettled(() => pids.some(isWindowsPidAlive), 1_500);
}

const LOCKED_DIR_ERROR_CODES = new Set(['EBUSY', 'EPERM', 'ENOTEMPTY']);

/**
 * Removes a temporary browser profile directory with retry backoff.
 * On Windows, security scanners or lingering Chromium file handles can keep a cache file
 * locked past the retry deadline even after the browser process tree has exited; when
 * `tolerateLockedDir` is true, those lock errors warn and resolve cleanly instead of
 * aborting test teardown.
 */
export async function removeProfileDir(
  dir,
  {
    timeoutMs = 3_000,
    retryDelayMs = 150,
    onRetryAttempt = null,
    tolerateLockedDir = false,
    rmFn = rm,
  } = {},
) {
  const deadline = Date.now() + timeoutMs;
  for (let attempt = 0; ; attempt++) {
    try {
      await rmFn(dir, { recursive: true, force: true });
      return { removed: true, errorCode: null };
    } catch (error) {
      if (Date.now() >= deadline) {
        if (tolerateLockedDir && LOCKED_DIR_ERROR_CODES.has(error?.code)) {
          process.stderr.write(`[chromium-helper] Warning: temp profile cleanup hit ${error.code} after deadline; continuing\n`);
          return { removed: false, errorCode: error.code };
        }
        throw error;
      }
    }
    if (typeof onRetryAttempt === 'function') {
      await onRetryAttempt(attempt);
    }
    await sleep(retryDelayMs);
  }
}

/**
 * Runs every teardown callback in order even if an earlier one throws (for example,
 * browser cleanup rejecting before HTTP server shutdown), then rethrows the first error.
 */
export async function teardownResources(...closers) {
  let firstError = null;
  for (const close of closers) {
    if (typeof close !== 'function') continue;
    try {
      await close();
    } catch (error) {
      if (!firstError) firstError = error;
    }
  }
  if (firstError) throw firstError;
}

/** Minimal zero-dependency Chrome DevTools Protocol (CDP) driver over `ws`. */
export async function launchChromium({
  binary = CHROME_BIN,
  args: customArgs = null,
  extraArgs = [],
  startupTimeoutMs = process.platform === 'win32' ? 45_000 : 20_000,
  cdpTimeoutMs = 15_000,
  connectTimeoutMs = process.platform === 'win32' ? 20_000 : 10_000,
  userDataDir: providedUserDataDir = null,
} = {}) {
  // Never inherit NODE_V8_COVERAGE into spawned browser/stub child processes:
  // force-killing stub Node processes mid-write corrupts V8 coverage JSON files.
  const childEnv = { ...process.env };
  delete childEnv.NODE_V8_COVERAGE;
  const isRealChrome = !customArgs && binary === CHROME_BIN;
  const userDataDir = providedUserDataDir || mkdtempSync(path.join(os.tmpdir(), 'il-chrome-'));
  const args = customArgs ?? [
    '--headless=new',
    '--disable-gpu',
    '--disable-gpu-shader-disk-cache',
    '--disable-background-networking',
    '--disable-component-update',
    '--disable-sync',
    '--disable-crash-reporter',
    '--no-first-run',
    '--no-default-browser-check',
    '--autoplay-policy=no-user-gesture-required',
    '--disable-background-timer-throttling',
    '--disable-renderer-backgrounding',
    '--remote-debugging-port=0',
    `--user-data-dir=${userDataDir}`,
    ...extraArgs,
    'about:blank',
  ];
  if (!customArgs && process.platform === 'linux' && binary === CHROME_BIN) {
    args.push('--no-sandbox', '--disable-dev-shm-usage');
  }

  let proc = null;
  let procStartedAtMs = 0;
  let browserWs = null;
  let pageWs = null;
  const pending = new Map();
  const pagePending = new Map();
  let cleanupPromise = null;
  let exitedPromise = Promise.resolve();

  const cleanup = () => {
    if (cleanupPromise) return cleanupPromise;
    cleanupPromise = (async () => {
      const closedErr = new Error('Chromium CDP connection closed');
      rejectPendingMap(pending, closedErr);
      rejectPendingMap(pagePending, closedErr);

      let gracefulCloseSucceeded = false;
      const windowsBrowser = process.platform === 'win32' && binary === CHROME_BIN && !customArgs;
      if (browserWs && browserWs.readyState === WebSocket.OPEN) {
        try {
          await raceTimeout(
            new Promise(resolve => {
              try {
                browserWs.send(JSON.stringify({ id: 999_999, method: 'Browser.close', params: {} }), () => resolve());
              } catch { resolve(); }
            }),
            300,
            'Browser.close send timeout',
          ).catch(() => {});
          // A launcher that already exited cannot signal shutdown of the actual browser.
          if (windowsBrowser && proc.exitCode === 0 && browserWs.readyState !== WebSocket.CLOSED) {
            await waitWithTimeout(new Promise(resolve => browserWs.once('close', resolve)), 5_000);
          } else {
            await waitWithTimeout(exitedPromise, windowsBrowser ? 5_000 : 350);
          }
          if (proc && proc.exitCode === 0 && proc.signalCode === null && browserWs.readyState === WebSocket.CLOSED) {
            gracefulCloseSucceeded = true;
          }
        } catch { /* ignore */ }
      }

      for (const ws of [pageWs, browserWs]) {
        if (!ws) continue;
        try { ws.removeAllListeners(); } catch { /* ignore */ }
        try { ws.close(); } catch { /* ignore */ }
        try { ws.terminate(); } catch { /* ignore */ }
      }

      let winOrphanSweepRan = false;
      if (proc) {
        try { proc.stdout?.removeAllListeners('data'); } catch { /* ignore */ }
        try { proc.stderr?.removeAllListeners('data'); } catch { /* ignore */ }

        const isParentAlive = () => proc.exitCode === null && proc.signalCode === null;

        if (process.platform === 'win32') {
          let taskkillWalkedRoot = false;
          if (isParentAlive() && proc.pid) {
            try {
              const res = spawnSync('taskkill', ['/PID', String(proc.pid), '/T', '/F'], {
                stdio: ['ignore', 'pipe', 'pipe'],
                encoding: 'utf8',
                env: childEnv,
                windowsHide: true,
                timeout: 3_000,
              });
              // taskkill /T /F exits 0 when every node was terminated, and may exit 128 or 255
              // if a child exited mid-walk while still terminating processes (non-empty stdout).
              // If the root PID was already gone or taskkill timed out, fall back to orphan sweep.
              taskkillWalkedRoot = !res.error && (
                res.status === 0 || (typeof res.stdout === 'string' && res.stdout.trim().length > 0)
              );
            } catch { /* ignore */ }
            if (isParentAlive()) {
              await waitWithTimeout(exitedPromise, 500);
            }
          }
          // Ensure the parent process is terminated (closing Chromium's Windows Job Object)
          // before any orphan-descendant sweep so Chromium cannot respawn helper processes.
          if (isParentAlive()) {
            killProcessGroupOrPid(proc, 'SIGKILL');
            await waitWithTimeout(exitedPromise, 2_000);
          }
          if (!taskkillWalkedRoot && !gracefulCloseSucceeded && proc.pid) {
            winOrphanSweepRan = true;
            await terminateWindowsOrphanedDescendants(proc.pid, procStartedAtMs, childEnv);
          }
        } else {
          const isGroupOrParentAlive = () => isParentAlive() || isProcessGroupAlive(proc.pid);
          if (isGroupOrParentAlive()) {
            killProcessGroupOrPid(proc, 'SIGTERM');
            await waitUntilSettled(isGroupOrParentAlive, 300);
          }
          if (isGroupOrParentAlive()) {
            killProcessGroupOrPid(proc, 'SIGKILL');
            await waitUntilSettled(isGroupOrParentAlive, 300);
          }
        }

        try { proc.stdout?.destroy(); } catch { /* ignore */ }
        try { proc.stderr?.destroy(); } catch { /* ignore */ }
        try { proc.removeAllListeners(); } catch { /* ignore */ }
        try { proc.unref(); } catch { /* ignore */ }
      }

      // Windows can retain mapped profile databases after the browser exits.
      // Async removal lets independent subdirectories drain concurrently.
      await removeProfileDir(userDataDir, {
        timeoutMs: windowsBrowser ? 60_000 : 3_000,
        retryDelayMs: 150,
        tolerateLockedDir: windowsBrowser,
        onRetryAttempt: async attempt => {
          if (attempt === 5 && process.platform === 'win32' && !winOrphanSweepRan && proc?.pid) {
            winOrphanSweepRan = true;
            await terminateWindowsOrphanedDescendants(proc.pid, procStartedAtMs, childEnv);
          }
        },
      });
    })();
    return cleanupPromise;
  };

  try {
    if (!binary) throw new Error('Chromium binary not found');
    procStartedAtMs = Date.now();
    const startupDeadline = procStartedAtMs + startupTimeoutMs;
    proc = spawn(binary, args, {
      stdio: ['ignore', 'pipe', 'pipe'],
      env: childEnv,
      windowsHide: true,
      detached: process.platform !== 'win32',
    });
    exitedPromise = new Promise(resolve => {
      if (proc.exitCode !== null || proc.signalCode !== null) return resolve();
      proc.once('exit', () => resolve());
      proc.once('error', () => resolve());
    });

    let stderr = '';
    const wsUrl = await new Promise((resolve, reject) => {
      let settled = false;
      const done = (fn, value) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        proc.stderr?.off('data', onData);
        clearInterval(portPoll);
        proc.stdout?.off('data', onData);
        proc.off('exit', onExit);
        proc.off('error', onError);
        fn(value);
      };
      const timer = setTimeout(() => {
        done(reject, new Error(`Chromium CDP startup timeout (binary=${binary}, launcherExit=${proc.exitCode}, portFile=${existsSync(path.join(userDataDir, 'DevToolsActivePort'))}): ${stderr.slice(-400)}`));
      }, startupTimeoutMs);
      timer.unref?.();
      const onData = chunk => {
        stderr += chunk.toString('utf8');
        const m = /DevTools listening on (ws:\/\/[^\s]+)/.exec(stderr);
        if (m) done(resolve, m[1]);
      };
      const onExit = code => {
        // A Windows launcher can exit before its successor publishes CDP.
        // Only wait for a fresh, harness-owned profile, within the original deadline.
        if (code === 0 && process.platform === 'win32' && portPoll) return;
        done(reject, new Error(`Chromium exited (${code}): ${stderr.slice(-400)}`));
      };
      const onError = err => done(reject, new Error(`Chromium spawn error: ${err.message}`));
      // Chrome also publishes its endpoint here when stderr delivery is delayed.
      const portPoll = customArgs || providedUserDataDir ? undefined : setInterval(() => {
        try {
          const [port, endpoint] = readFileSync(path.join(userDataDir, 'DevToolsActivePort'), 'utf8').trim().split(/\r?\n/);
          if (/^\d+$/.test(port) && /^\/devtools\/browser\/[a-f0-9-]{36}$/i.test(endpoint)) {
            done(resolve, 'ws://127.0.0.1:' + port + endpoint);
          }
        } catch (error) {
          if (error.code !== 'ENOENT' && error.code !== 'EBUSY') done(reject, error);
        }
      }, 100);
      proc.stderr.on('data', onData);
      proc.stdout.on('data', onData);
      proc.once('exit', onExit);
      proc.once('error', onError);
    });

    const readyWsUrl = isRealChrome
      ? await waitForChromeCdpReady(wsUrl, Math.max(startupDeadline, Date.now() + connectTimeoutMs))
      : wsUrl;
    browserWs = await openWebSocketWithRetry(readyWsUrl, connectTimeoutMs, { retryOnTransient: isRealChrome });
    let nextId = 1;
    const makeSender = (ws, map) => (method, params = {}) => new Promise((resolve, reject) => {
      if (ws.readyState !== WebSocket.OPEN) {
        return reject(new Error(`CDP WebSocket not open for ${method}`));
      }
      const id = nextId++;
      const timer = setTimeout(() => {
        if (map.delete(id)) reject(new Error(`CDP timeout waiting for ${method}`));
      }, cdpTimeoutMs);
      timer.unref?.();
      map.set(id, { resolve, reject, timer });
      ws.send(JSON.stringify({ id, method, params }), err => {
        if (err && map.delete(id)) {
          clearTimeout(timer);
          reject(err);
        }
      });
    });

    const cdpSend = makeSender(browserWs, pending);
    browserWs.on('message', raw => {
      let msg;
      try { msg = JSON.parse(raw.toString('utf8')); } catch { return; }
      if (msg.id && pending.has(msg.id)) {
        const p = pending.get(msg.id);
        pending.delete(msg.id);
        clearTimeout(p.timer);
        if (msg.error) p.reject(new Error(msg.error.message || JSON.stringify(msg.error)));
        else p.resolve(msg.result);
      }
    });
    browserWs.on('close', () => rejectPendingMap(pending, new Error('Browser CDP WebSocket closed')));
    browserWs.on('error', err => rejectPendingMap(pending, err instanceof Error ? err : new Error(String(err))));

    const { targetId } = await cdpSend('Target.createTarget', { url: 'about:blank' });
    const port = new URL(wsUrl).port;
    const targetsRes = await fetch(`http://127.0.0.1:${port}/json/list`, {
      signal: AbortSignal.timeout(connectTimeoutMs),
    });
    if (!targetsRes.ok) throw new Error(`CDP /json/list failed with HTTP ${targetsRes.status}`);
    const targets = await targetsRes.json();
    const pageTarget = targets.find(t => t.id === targetId);
    if (!pageTarget?.webSocketDebuggerUrl) {
      throw new Error(`CDP target ${targetId} missing webSocketDebuggerUrl`);
    }

    pageWs = await openWebSocketWithRetry(pageTarget.webSocketDebuggerUrl, connectTimeoutMs, { retryOnTransient: isRealChrome });
    const consoleErrors = [];
    pageWs.on('message', raw => {
      let msg;
      try { msg = JSON.parse(raw.toString('utf8')); } catch { return; }
      if (msg.id && pagePending.has(msg.id)) {
        const p = pagePending.get(msg.id);
        pagePending.delete(msg.id);
        clearTimeout(p.timer);
        if (msg.error) p.reject(new Error(msg.error.message || JSON.stringify(msg.error)));
        else p.resolve(msg.result);
      } else if (msg.method === 'Runtime.exceptionThrown') {
        consoleErrors.push(msg.params?.exceptionDetails?.text || 'Runtime exception');
      } else if (msg.method === 'Log.entryAdded' && msg.params?.entry?.level === 'error') {
        const url = String(msg.params.entry.url || '');
        if (!url.endsWith('/favicon.ico')) consoleErrors.push(`${msg.params.entry.text}${url ? ` (${url})` : ''}`);
      }
    });
    pageWs.on('close', () => rejectPendingMap(pagePending, new Error('Page CDP WebSocket closed')));
    pageWs.on('error', err => rejectPendingMap(pagePending, err instanceof Error ? err : new Error(String(err))));

    const send = makeSender(pageWs, pagePending);
    await send('Page.enable');
    await send('Runtime.enable');
    await send('Log.enable');

    const evaluate = async expression => {
      const res = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
      if (res.exceptionDetails) {
        // Self-diagnosing: say which document the expression ran against (wrong/unloaded document vs. a genuine page bug).
        let where = '';
        try {
          const probe = await send('Runtime.evaluate', { expression: '({ href: location.href, readyState: document.readyState, stale: window.__staleDocument === true, hooks: typeof window.__interviewLabStreaming })', returnByValue: true });
          where = ` [page: ${JSON.stringify(probe.result?.value)}]`;
        } catch { /* page gone */ }
        throw new Error(`Browser eval failed: ${res.exceptionDetails.exception?.description || res.exceptionDetails.text}${where}`);
      }
      return res.result?.value;
    };

    const waitFor = async (expression, timeoutMs = 10_000) => {
      const deadline = Date.now() + timeoutMs;
      while (Date.now() < deadline) {
        const v = await evaluate(expression);
        if (v) return v;
        await sleep(80);
      }
      throw new Error(`Timed out waiting for: ${expression}`);
    };

    return {
      pid: proc.pid,
      userDataDir,
      send,
      evaluate,
      waitFor,
      consoleErrors,
      /**
       * Navigate and wait for the NEW document. `document.readyState === "complete"` alone is racy: right after Page.navigate the
       * previous document (about:blank, or the same page on a re-navigation) is still current and already "complete", so callers could
       * evaluate against a page whose module scripts (and window.__interviewLab* hooks) had not run yet. The outgoing document is marked,
       * and we wait until a different, fully loaded document at the target URL is current.
       */
      async goto(url, { timeoutMs = 20_000 } = {}) {
        await evaluate('window.__staleDocument = true');
        const nav = await send('Page.navigate', { url });
        if (nav.errorText) throw new Error(`Navigation to ${url} failed: ${nav.errorText}`);
        const target = new URL(url);
        await waitFor(`window.__staleDocument !== true && location.origin === ${JSON.stringify(target.origin)} && location.pathname === ${JSON.stringify(target.pathname)} && document.readyState === "complete"`, timeoutMs);
      },
      async close() {
        await cleanup();
      },
    };
  } catch (error) {
    await cleanup();
    throw error;
  }
}

/**
 * Installs a synthetic local tab-audio MediaStream into navigator.mediaDevices.getDisplayMedia
 * using real Web Audio Oscillator + GainNode + MediaStreamAudioDestinationNode + Canvas video track
 * (with displaySurface: 'browser') so the REAL AudioWorklet, AnalyserNode, Endpointer, and MediaRecorder run natively.
 */
export const SYNTHETIC_CAPTURE_SCRIPT = `(() => {
  window.__displayMediaCalls = 0;
  window.__synthTracks = [];
  window.__setVoiceActive = active => {
    if (window.__synthGain) window.__synthGain.gain.value = active ? 0.25 : 0.0;
  };
  navigator.mediaDevices.getDisplayMedia = async () => {
    window.__displayMediaCalls++;
    const ctx = new AudioContext();
    await ctx.resume();
    const osc = ctx.createOscillator();
    osc.frequency.value = 260;
    const gain = ctx.createGain();
    gain.gain.value = 0.0; // start silent; tests toggle speech envelopes explicitly
    const dest = ctx.createMediaStreamDestination();
    osc.connect(gain);
    gain.connect(dest);
    osc.start();
    window.__synthGain = gain;
    window.__synthCtx = ctx;

    const canvas = document.createElement('canvas');
    canvas.width = 64; canvas.height = 36;
    const c2d = canvas.getContext('2d');
    c2d.fillStyle = '#223344'; c2d.fillRect(0, 0, 64, 36);
    const vTrack = canvas.captureStream(1).getVideoTracks()[0];
    const origSettings = vTrack.getSettings.bind(vTrack);
    vTrack.getSettings = () => ({ ...origSettings(), displaySurface: 'browser' });
    const aTrack = dest.stream.getAudioTracks()[0];
    const stream = new MediaStream([vTrack, aTrack]);
    window.__synthTracks.push(vTrack, aTrack);
    return stream;
  };
})();`;
