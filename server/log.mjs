/**
 * Logs operacionais com prefixo [Tag]. Por padrão registram apenas metadados (tamanhos, tempos, contagens): nunca
 * perguntas, respostas, transcrições, CVs, playbooks, caminhos de dados privados ou segredos.
 * LOG_PERF=0 desliga tudo. LOG_FILE=0 desliga o arquivo. INTERVIEWLAB_LOG_CONTENT=1 é um opt-in local EXPLÍCITO que
 * inclui trechos de conteúdo (console e arquivo); use só para depurar e apague os logs depois.
 * INTERVIEWLAB_LOG_DIAGNOSTICS=1 inclui mensagem e stack (redigidas) dos erros.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const MAX_BYTES = Number(process.env.LOG_MAX_BYTES) || 1024 * 1024;
const KEEP = 3, MAX_AGE_MS = 14 * 24 * 3600 * 1000;
export const CONTENT_LOGGING = process.env.INTERVIEWLAB_LOG_CONTENT === '1';
export const DIAGNOSTICS = process.env.INTERVIEWLAB_LOG_DIAGNOSTICS === '1';
const dir = path.resolve(process.env.INTERVIEWLAB_LOG_DIR || path.join(root, 'logs'));
const file = process.env.NODE_TEST_CONTEXT || process.env.LOG_FILE === '0' ? null : path.join(dir, 'interview-lab.log');
let size = 0;

/** Removes absolute paths, e-mail addresses and token-like strings from any text before it is written. */
export function redactText(value) {
  return String(value ?? '')
    .replace(/[A-Za-z]:[\\/][^\s"'<>|]*/g, '<path>')
    .replace(/\\\\[^\s"']+/g, '<path>')
    .replace(/(?<=^|[\s("'=])\/(?:[\w.-]+\/)+[\w.-]*/g, '<path>')
    .replace(/[\w.+-]+@[\w-]+\.[\w.-]+/g, '<email>')
    .replace(/\b(?:gsk|sk|pk|ghp|gho|ghu|ghs|github_pat|xox[bap])[-_][A-Za-z0-9_-]{16,}/g, '<secret>')
    .replace(/\b(authorization|proxy-authorization|x-api-key|api[-_]?key|groq[-_]?api[-_]?key)(["']?\s*[:=]\s*["']?)(?:(Bearer|Basic|Token)\s+)?([A-Za-z0-9._~+/=-]{8,})/gi,
      (_, key, sep, scheme) => `${key}${sep}${scheme ? `${scheme} ` : ''}<secret>`)
    .replace(/\b(Bearer|Basic)\s+[A-Za-z0-9._~+/=-]{8,}/gi, '$1 <secret>');
}

function prune() {
  try {
    const now = Date.now();
    for (const name of fs.readdirSync(dir)) {
      if (!/^interview-lab\.log\.\d+$/.test(name)) continue;
      const full = path.join(dir, name);
      if (now - fs.statSync(full).mtimeMs > MAX_AGE_MS) fs.rmSync(full, { force: true });
    }
  } catch { /* retention is best effort */ }
}
function rotate() {
  try {
    fs.rmSync(`${file}.${KEEP}`, { force: true });
    for (let i = KEEP - 1; i >= 1; i--) if (fs.existsSync(`${file}.${i}`)) fs.renameSync(`${file}.${i}`, `${file}.${i + 1}`);
    fs.renameSync(file, `${file}.1`);
    size = 0;
  } catch { /* keep logging to the current file */ }
}
if (file) {
  try { fs.mkdirSync(dir, { recursive: true, mode: 0o700 }); size = fs.existsSync(file) ? fs.statSync(file).size : 0; prune(); }
  catch { /* sem log em arquivo */ }
}
function write(line) {
  console.log(line);
  if (!file) return;
  if (size > MAX_BYTES) rotate();
  const data = `${new Date().toISOString()} ${line}\n`;
  size += data.length;
  fs.appendFile(file, data, { mode: 0o600 }, () => {});
}

export const clip = (text, limit = 100) => (text.length > limit ? `${text.slice(0, limit)}…` : text);
export const seconds = ms => `${(ms / 1000).toFixed(2)}s`;

export function log(tag, message) {
  if (process.env.LOG_PERF === '0') return;
  write(redactText(`[${tag}] ${message}`));
}
/** Content-bearing text: only its length unless INTERVIEWLAB_LOG_CONTENT=1. */
export function logContent(tag, text, limit = 200) {
  const value = String(text ?? '');
  log(tag, CONTENT_LOGGING ? clip(value.replace(/\s+/g, ' '), limit) : `${value.length} caracteres`);
}
/** Failure log: class and code only; message and stack require INTERVIEWLAB_LOG_DIAGNOSTICS=1. */
export function logError(tag, summary, error) {
  const detail = DIAGNOSTICS
    ? ` message=${JSON.stringify(redactText(error?.message))} stack=${JSON.stringify(redactText(error?.stack).slice(0, 1500))}` : '';
  log(tag, `${summary} name=${error?.name || typeof error}${error?.code ? ` code=${error.code}` : ''}${detail}`);
}
