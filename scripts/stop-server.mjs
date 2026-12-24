#!/usr/bin/env node
// Stops (or checks) ONLY this application's server. Ownership is proven through the server's own /api/health
// fingerprint (app name, root id derived from this install directory, and PID). Nothing is stopped when the port is held
// by any other program, another copy of the app, or an older server without a fingerprint.
//   node scripts/stop-server.mjs [--port N] [--check]
// Exit codes: 0 = stopped / nothing running, 20 = (--check) this app is running, 3 = port held by something else,
//             4 = failed to stop, 2 = bad arguments.
import { spawnSync } from 'node:child_process';
import { APP_ROOT_ID } from '../server/identity.mjs';

const args = process.argv.slice(2);
const check = args.includes('--check');
const portArg = args.includes('--port') ? args[args.indexOf('--port') + 1] : process.env.PORT || '3000';
const port = Number(portArg);
if (!Number.isInteger(port) || port < 1 || port > 65535) { console.error('Porta inválida.'); process.exit(2); }

async function probe() {
  try {
    const res = await fetch(`http://127.0.0.1:${port}/api/health`, { signal: AbortSignal.timeout(4000) });
    let json = null;
    try { json = await res.json(); } catch { /* not JSON */ }
    return { listening: true, json };
  } catch (error) {
    const code = error?.cause?.code || error?.code;
    if (code === 'ECONNREFUSED') return { listening: false };
    return { listening: true, json: null }; // something answers slowly or oddly: treat as foreign
  }
}

const first = await probe();
if (!first.listening) { console.log(`Nenhum servidor na porta ${port}.`); process.exit(0); }
const ours = first.json?.app === 'interview-lab' && first.json.instance?.root === APP_ROOT_ID && Number.isInteger(first.json.instance?.pid);
if (!ours) {
  console.error(`A porta ${port} está em uso por outro programa (ou por uma cópia/versão diferente do Interview Lab). Nada foi encerrado. Feche-o manualmente ou use outra PORT.`);
  process.exit(3);
}
if (check) { console.log(`Interview Lab já está rodando na porta ${port}.`); process.exit(20); }

const pid = first.json.instance.pid;
console.log(`Encerrando o Interview Lab (PID ${pid}) na porta ${port}...`);
if (process.platform === 'win32') spawnSync('taskkill', ['/PID', String(pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true });
else { try { process.kill(pid, 'SIGTERM'); } catch { /* already gone */ } }
for (let i = 0; i < 20; i++) {
  await new Promise(r => setTimeout(r, 250));
  if (!(await probe()).listening) { console.log('Servidor encerrado.'); process.exit(0); }
}
console.error('Não foi possível confirmar o encerramento do servidor.');
process.exit(4);
