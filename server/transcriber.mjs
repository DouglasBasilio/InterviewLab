import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { TUNING } from './private-data.mjs';
import { HttpError } from './errors.mjs';
import { log } from './log.mjs';
const unavailable = message => new HttpError(503, 'speech_unavailable', message);

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const venv = process.platform === 'win32' ? path.join(root, '.venv', 'Scripts', 'python.exe')
  : path.join(root, '.venv', 'bin', 'python');

export class LocalTranscriber {
  #child = null;
  #ready = null;
  #pending = new Map();
  #id = 0;
  #buffer = '';
  #startupResolve;
  #startupReject;
  #startupTimer = null;
  #starting = null;
  #loadSeconds = null;
  #tuning = null;
  #activeId = null;
  #startupTimeoutMs;
  #jobTimeoutMs;

  constructor({ startupTimeoutMs, jobTimeoutMs } = {}) {
    this.#startupTimeoutMs = Number(startupTimeoutMs ?? process.env.WHISPER_STARTUP_TIMEOUT_MS) || 60_000;
    this.#jobTimeoutMs = Number(jobTimeoutMs ?? process.env.WHISPER_JOB_TIMEOUT_MS) || 45_000;
  }

  get status() { return this.#child ? (this.#ready === true ? 'pronto' : 'carregando modelo') : 'não iniciado'; }
  get loadSeconds() { return this.#loadSeconds; }
  get workerTuning() { return this.#tuning; }
  /** Trechos enviados ao Python que ainda não voltaram (o processo transcreve um por vez). */
  get queueDepth() { return this.#pending.size; }

  #killChild(child) {
    if (!child) return;
    try {
      if (process.platform === 'win32' && child.pid) {
        spawnSync('taskkill.exe', ['/PID', String(child.pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore', timeout: 5000 });
      } else {
        child.kill();
      }
    } catch { /* ignore */ }
  }

  #failCurrent(child, error, { kill = false } = {}) {
    if (this.#child !== child) return;
    if (this.#startupTimer) { clearTimeout(this.#startupTimer); this.#startupTimer = null; }
    this.#child = null;
    this.#ready = null;
    this.#activeId = null;
    this.#starting = null;
    const rejectStartup = this.#startupReject;
    this.#startupResolve = null;
    this.#startupReject = null;
    rejectStartup?.(error);
    const pendingEntries = [...this.#pending.values()];
    this.#pending.clear();
    for (const pending of pendingEntries) {
      if (pending.timer) clearTimeout(pending.timer);
      pending.reject(error);
    }
    if (kill) this.#killChild(child);
  }

  async #start() {
    if (this.#starting) return this.#starting;
    const binary = process.env.PYTHON_EXE || (fs.existsSync(venv) ? venv : 'python');
    const script = path.join(root, 'python', 'transcriber.py');
    const child = spawn(binary, ['-u', script], {
      env: { ...process.env, PYTHONUNBUFFERED: '1', PYTHONIOENCODING: 'utf-8', OMP_WAIT_POLICY: process.env.OMP_WAIT_POLICY || 'PASSIVE' }, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true
    });
    this.#child = child; this.#ready = false; this.#buffer = ''; this.#activeId = null;
    // Evita que o Windows trate o Whisper como tarefa de fundo (núcleos eficientes / modo de eficiência).
    try { if (child.pid) os.setPriority(child.pid, os.constants.priority.PRIORITY_ABOVE_NORMAL); } catch { /* sem permissão: segue na prioridade padrão */ }
    this.#starting = new Promise((resolve, reject) => { this.#startupResolve = resolve; this.#startupReject = reject; });
    this.#startupTimer = setTimeout(() => {
      log('Whisper', `timeout ao iniciar (${this.#startupTimeoutMs}ms)`);
      this.#failCurrent(child, unavailable('O transcritor local demorou demais para iniciar e foi reiniciado.'), { kill: true });
    }, this.#startupTimeoutMs);
    this.#startupTimer.unref?.();
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', chunk => {
      this.#buffer += chunk;
      let end;
      while ((end = this.#buffer.indexOf('\n')) >= 0) {
        const line = this.#buffer.slice(0, end).trim();
        this.#buffer = this.#buffer.slice(end + 1);
        if (!line) continue;
        try { this.#handle(JSON.parse(line)); } catch { log('Whisper', 'resposta inválida do transcritor'); }
      }
    });
    child.stderr.setEncoding('utf8');
    child.stderr.on('data', chunk => log('Whisper', `stderr: ${chunk.trim().slice(0, 300)}`));
    child.on('error', () => this.#failCurrent(child, unavailable('Não foi possível iniciar o Python. Configure .venv e instale python/requirements.txt (veja README).')));
    child.on('exit', code => this.#failCurrent(child, unavailable(`O transcritor local encerrou (código ${code}). Confira Python e faster-whisper.`)));
    return this.#starting;
  }

  #handle(payload) {
    if (typeof payload.ready === 'boolean') {
      if (this.#startupTimer) { clearTimeout(this.#startupTimer); this.#startupTimer = null; }
      if (payload.ready) {
        this.#ready = true;
        this.#loadSeconds = payload.loadSeconds ?? null;
        this.#tuning = payload.tuning ?? null;
        if (this.#tuning?.applied) {
          log('Whisper', `worker tuning priority=${this.#tuning.priority} highQos=${this.#tuning.highQos} pcores=${this.#tuning.pcoreCount} affinity=${this.#tuning.affinityApplied}`);
        }
        this.#startupResolve?.();
      }
      else this.#startupReject?.(unavailable('O Whisper falhou ao iniciar. Confira Python e faster-whisper.'));
      this.#startupResolve = null; this.#startupReject = null; return;
    }
    const pending = this.#pending.get(payload.id);
    if (!pending) return;
    if (pending.timer) clearTimeout(pending.timer);
    this.#pending.delete(payload.id);
    const finishedAt = performance.now();
    // Advance active marker to the next queued job (Python reads stdin strictly FIFO).
    if (this.#activeId === payload.id) {
      const nextEntry = this.#pending.entries().next();
      if (!nextEntry.done) {
        this.#activeId = nextEntry.value[0];
        nextEntry.value[1].startedAt = finishedAt;
      } else {
        this.#activeId = null;
      }
    }
    if (payload.error) pending.reject(unavailable('O Whisper não conseguiu transcrever este trecho.'));
    else {
      const queueWaitMs = Number((pending.startedAt - pending.enqueuedAt).toFixed(1));
      const serverTotalMs = Number((finishedAt - pending.enqueuedAt).toFixed(1));
      pending.resolve({
        text: (payload.text || '').trim(),
        seconds: payload.seconds ?? null,
        decodeMs: payload.decodeMs ?? null,
        inferMs: payload.inferMs ?? null,
        audioSeconds: payload.audioSeconds ?? null,
        queueWaitMs,
        serverTotalMs,
        profile: payload.profile
      });
    }
  }

  async warmup() {
    await this.#start();
    return { status: this.status, loadSeconds: this.#loadSeconds };
  }

  async transcribe(audio, language, hints = '', { mode = 'interview' } = {}) {
    await this.#start();
    const child = this.#child;
    if (!child || !child.stdin?.writable) {
      throw unavailable('O transcritor local não está disponível no momento.');
    }
    const id = ++this.#id;
    const enqueuedAt = performance.now();
    const isIdle = this.#activeId === null;
    if (isIdle) this.#activeId = id;
    let entry;
    const result = new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        if (!this.#pending.has(id)) return;
        log('Whisper', `timeout na transcrição id=${id} (${this.#jobTimeoutMs}ms)`);
        this.#failCurrent(child, unavailable('O transcritor local excedeu o tempo limite e foi reiniciado.'), { kill: true });
      }, this.#jobTimeoutMs);
      timer.unref?.();
      entry = { resolve, reject, enqueuedAt, startedAt: enqueuedAt, timer };
      this.#pending.set(id, entry);
    });
    const payload = JSON.stringify({ id, audio: audio.toString('base64'), language, hints, extra_hotwords: TUNING.hotwords || '', mode: ['meeting', 'coding'].includes(mode) ? mode : 'interview' });
    child.stdin.write(`${payload}\n`, error => {
      if (error) {
        const pending = this.#pending.get(id);
        if (pending?.timer) clearTimeout(pending.timer);
        this.#pending.delete(id);
        if (this.#activeId === id) {
          const nextEntry = this.#pending.entries().next();
          if (!nextEntry.done) {
            this.#activeId = nextEntry.value[0];
            nextEntry.value[1].startedAt = performance.now();
          } else {
            this.#activeId = null;
          }
        }
        pending?.reject(error);
      }
    });
    return result;
  }

  /** Espera o Whisper esvaziar, no máximo `maxMs`. Usado para o Ollama não disputar CPU com a transcrição. */
  async whenIdle(maxMs = 1500) {
    const deadline = Date.now() + maxMs;
    while (this.#pending.size && Date.now() < deadline) await new Promise(resolve => setTimeout(resolve, 50));
  }

  close() {
    const child = this.#child;
    if (!child) return;
    this.#failCurrent(child, unavailable('O transcritor local foi encerrado.'), { kill: true });
  }
}
