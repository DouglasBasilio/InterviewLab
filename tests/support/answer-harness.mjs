// Boots the real Express app with a stubbed model. No Ollama, Whisper, network or private data is used.
// Server modules read their dataset at import time, so each dataset mode needs its own test file (own process).
import { rmSync } from 'node:fs';
import { writeSyntheticDataset } from './synthetic-dataset.mjs';
import { BASE } from './synthetic-profile.mjs';

const enc = new TextEncoder();
/** Mimics Ollama's NDJSON chat stream. */
function ollamaStream(text) {
  const lines = [{ message: { content: text }, done: false },
    { done: true, prompt_eval_count: 1, prompt_eval_duration: 1e6, eval_count: 1, eval_duration: 1e6, total_duration: 2e6, load_duration: 0 }];
  return (async function* () { for (const line of lines) yield enc.encode(`${JSON.stringify(line)}\n`); })();
}

/** `root` lets the guard-regression test boot a deliberately mutated COPY of server/ instead of the real one. */
export async function bootAnswerApp({ legacy = false, reply = () => 'Stub model answer.', root = new URL('../../', import.meta.url) } = {}) {
  const dir = writeSyntheticDataset({ legacy });
  process.env.INTERVIEWLAB_DATA_MODE = 'private';
  process.env.INTERVIEWLAB_DATA_DIR = dir;
  const { createApp } = await import(new URL('server/app.mjs', root));
  const { LEGACY_COMPATIBILITY } = await import(new URL('server/private-data.mjs', root));
  const calls = [];
  let oneShot = null; // raw model output for the next call only (used to script /api/deepen output)
  const record = params => { calls.push(params); const text = oneShot ?? reply(params); oneShot = null; return text; };
  const app = createApp({
    answerStream: async params => ollamaStream(record(params)),
    answer: async params => record(params),
    health: async () => ({ online: true, modelInstalled: true })
  });
  const server = await new Promise(resolve => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
  const url = `http://127.0.0.1:${server.address().port}`;
  const post = (route, body) => fetch(`${url}${route}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });

  /** POST /api/answer-stream and fold the NDJSON events. `modelCalled` is true only if this request reached the model stub. */
  async function ask(question, overrides = {}) {
    const before = calls.length;
    const response = await post('/api/answer-stream', { ...BASE, question, ...overrides });
    const raw = await response.text();
    const events = response.ok ? raw.split('\n').filter(Boolean).map(line => JSON.parse(line)) : [];
    const meta = events.find(e => e.meta)?.meta;
    return {
      status: response.status, events, meta, source: meta?.source,
      done: events.find(e => e.done), unverified: events.find(e => e.done)?.unverified,
      text: events.filter(e => e.text).map(e => e.text).join(''),
      modelCalled: calls.length > before, prompt: calls.length > before ? calls.at(-1) : null
    };
  }
  async function askJson(question, overrides = {}) {
    const before = calls.length;
    const response = await post('/api/answer', { ...BASE, question, ...overrides });
    return { status: response.status, body: await response.json(), modelCalled: calls.length > before };
  }
  /** POST /api/deepen with a scripted raw model output. Defaults mirror what the browser sends after an answer. */
  async function deepen(question, { raw = '', answer = 'A short answer already shown to the user.', ...overrides } = {}) {
    const before = calls.length;
    oneShot = raw;
    const response = await post('/api/deepen', { ...BASE, question, answer, mode: 'interview', ...overrides });
    oneShot = null;
    return { status: response.status, body: await response.json(), modelCalled: calls.length > before };
  }
  const close = () => new Promise(resolve => { server.closeAllConnections?.(); server.close(() => { rmSync(dir, { recursive: true, force: true }); resolve(); }); });
  return { ask, askJson, deepen, calls, close, legacyCompatible: LEGACY_COMPATIBILITY, url };
}
