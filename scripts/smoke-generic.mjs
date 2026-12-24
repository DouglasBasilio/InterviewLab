#!/usr/bin/env node
// Starts the server in generic mode on a free port with file logging off, checks a few endpoints, then stops it.
import { spawn } from 'node:child_process';
import http from 'node:http';
import net from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const port = await new Promise(resolve => { const s = net.createServer().listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => resolve(p)); }); });
const env = { ...process.env, PORT: String(port), INTERVIEWLAB_DATA_MODE: 'generic', SKIP_WARMUP: '1', LOG_FILE: '0', LOG_PERF: '0' };
const child = spawn(process.execPath, ['server/index.mjs'], { cwd: root, env, stdio: 'ignore' });
let failed = '';
try {
  const base = `http://127.0.0.1:${port}`;
  let health = null;
  for (let i = 0; i < 60 && !health; i++) {
    try { const r = await fetch(`${base}/api/health`); if (r.ok) health = await r.json(); } catch { await new Promise(r => setTimeout(r, 250)); }
  }
  if (health?.app !== 'interview-lab') throw new Error('health did not answer');
  if ((await fetch(`${base}/`)).status !== 200) throw new Error('index not served');
  const foreign = await new Promise(resolve => http.get({ host: '127.0.0.1', port, path: '/api/health', headers: { host: 'evil.example' } }, res => { res.resume(); resolve(res.statusCode); }).on('error', () => resolve(0)));
  if (foreign !== 421) throw new Error('foreign Host was not rejected');
  if ((await fetch(`${base}/profiles/x.json`)).status !== 404) throw new Error('private path not blocked');
} catch (error) { failed = error.message; }
child.kill();
if (failed) { console.error(`smoke FAILED: ${failed}`); process.exit(1); }
console.log('generic startup smoke passed');
