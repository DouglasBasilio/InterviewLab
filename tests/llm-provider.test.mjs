// PR-17A: LLM provider abstraction, Ollama adapter, NDJSON streaming transport, cancellation, and metadata-only usage tests.
// Deterministic, local-only, zero network/cloud calls.
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { mkdtempSync, readFileSync, rmSync, existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import {
  LLM_ERROR_CATEGORIES,
  LlmProviderError,
  assertLlmProvider,
  classifyErrorCategory,
  collectEvents,
  createAbortError,
  isAbortError,
  mergeUsage,
  normalizeProviderError,
  normalizeUsage,
} from '../server/llm/provider.mjs';
import {
  buildOllamaChatPayload,
  createOllamaProvider,
  normalizeOllamaUsage,
  parseOllamaNdjsonStream,
  parseOllamaStats,
} from '../server/llm/ollama.mjs';
import { beginNdjsonStream, disableNagle, pipeEvents } from '../server/llm/transport.mjs';
import { buildUsageRecord, createUsageLogger } from '../server/llm/usage.mjs';
import {
  buildPayload,
  ollamaAnswer,
  ollamaAnswerStream,
  ollamaHealth,
  ollamaModelInstalled,
  ollamaWarmup,
  setSpeechYield,
} from '../server/ollama.mjs';
import { ModelUnavailableError, classify as classifyHttpError } from '../server/errors.mjs';
import { createApp, resolveCodingModel, warmup } from '../server/app.mjs';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const enc = new TextEncoder();
const sleep = ms => new Promise(r => setTimeout(r, ms));

const SAMPLE_MESSAGES = [
  { role: 'system', content: 'Answer concisely.' },
  { role: 'user', content: 'Explain dependency injection.' },
];

const SYNTHETIC_REQ = {
  language: 'en',
  mode: 'interview',
  resume: 'Acme Fictional Corp - Senior Engineer (2021-2024)\n- Built C# invoicing API.\nCertifications:\n- Azure Developer Associate (AZ-204)\nSkills: C#, SQL Server.',
  job: 'Senior Backend Engineer working with C# and SQL Server.',
  playbook: 'Outside my experience: Kubernetes, Terraform.\nOutage story: Fixed a blocking query on the Acme Fictional Corp invoicing API.',
};

function createStubProvider({
  id = 'stub-local',
  kind = 'local',
  model = 'stub-model:1b',
  codingModel = 'stub-model:1b',
  onStream,
  onGenerate,
  onHealth,
  onHasModel,
  onWarmup,
} = {}) {
  const calls = { stream: [], generate: [], health: 0, hasModel: [], warmup: 0 };
  const provider = {
    id,
    kind,
    model,
    codingModel,
    async health(opts) {
      calls.health++;
      return onHealth
        ? onHealth(opts)
        : { ok: true, online: true, modelInstalled: true, provider: id, model };
    },
    async hasModel(name, opts) {
      calls.hasModel.push(name);
      return onHasModel ? onHasModel(name, opts) : name === model;
    },
    async generate(request, opts = {}) {
      calls.generate.push({ request, opts });
      if (onGenerate) return onGenerate(request, opts);
      return {
        text: 'Deterministic stub response.',
        provider: id,
        model: request.model || model,
        finishReason: 'stop',
        usage: { inputTokens: 25, outputTokens: 12, cachedTokens: null, reasoningTokens: null },
        providerStats: { promptTokens: 25, promptMs: 2, loadMs: 0, evalTokens: 12, evalMs: 4, totalMs: 6 },
        totalMs: 6,
      };
    },
    async stream(request, opts = {}) {
      calls.stream.push({ request, opts });
      if (onStream) return onStream(request, opts);
      return (async function* () {
        yield { type: 'text', text: 'Deterministic stub response.' };
        yield { type: 'usage', usage: { inputTokens: 25, outputTokens: 12, cachedTokens: null, reasoningTokens: null } };
        yield { type: 'done', finishReason: 'stop' };
      })();
    },
    async warmup(opts = {}) {
      calls.warmup++;
      return onWarmup ? onWarmup(opts) : { seconds: 0.01, loadMs: 1, promptTokens: 10 };
    },
  };
  return { provider, calls };
}

function listenApp(app) {
  return new Promise(resolve => {
    const server = app.listen(0, '127.0.0.1', () => resolve({ server, port: server.address().port }));
  });
}

async function closeServer(server) {
  server.closeAllConnections?.();
  await new Promise(resolve => server.close(resolve));
}

function httpPostNdjson(port, route, body, headers = {}) {
  return new Promise((resolve, reject) => {
    const t0 = performance.now();
    let headersMs = null;
    const events = [];
    let buf = '';
    const req = http.request({
      host: '127.0.0.1', port, method: 'POST', path: route,
      headers: { 'content-type': 'application/json', ...headers },
    }, res => {
      headersMs = performance.now() - t0;
      res.on('data', chunk => {
        buf += chunk.toString('utf8');
        let idx;
        while ((idx = buf.indexOf('\n')) >= 0) {
          const line = buf.slice(0, idx).trim();
          buf = buf.slice(idx + 1);
          if (line) events.push({ t: performance.now() - t0, ev: JSON.parse(line) });
        }
      });
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, headersMs, events, raw: buf }));
    });
    req.on('error', reject);
    req.write(JSON.stringify(body));
    req.end();
  });
}

function httpPostJson(port, route, body, headers = {}) {
  return new Promise((resolve, reject) => {
    const req = http.request({
      host: '127.0.0.1', port, method: 'POST', path: route,
      headers: { 'content-type': 'application/json', ...headers },
    }, res => {
      let buf = '';
      res.on('data', c => { buf += c.toString('utf8'); });
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: buf ? JSON.parse(buf) : null }));
    });
    req.on('error', reject);
    req.write(JSON.stringify(body));
    req.end();
  });
}

// -----------------------------------------------------------------------------
// 1. Architecture boundary & provider contract
// -----------------------------------------------------------------------------
test('architecture boundary: server/llm modules stay decoupled from interview domain policies and Groq/cloud SDKs', () => {
  const llmFiles = ['provider.mjs', 'ollama.mjs', 'transport.mjs', 'usage.mjs'];
  for (const name of llmFiles) {
    const src = readFileSync(path.join(repoRoot, 'server', 'llm', name), 'utf8');
    assert.doesNotMatch(src, /from\s+['"]\.\.\/(?:interview|factual-validator|prepared|candidate-facts|context|coding|meeting|untrusted-input)\.mjs['"]/,
      `server/llm/${name} must not import interview policy modules`);
    assert.doesNotMatch(src, /api\.groq\.com|GROQ_API_KEY/i,
      `server/llm/${name} must remain local-only in PR-17A`);
  }
});

test('provider contract: assertLlmProvider, normalizeUsage, error classification, and collectEvents', async () => {
  const { provider } = createStubProvider();
  assert.equal(assertLlmProvider(provider), provider);
  assert.throws(() => assertLlmProvider(null), /object/);
  assert.throws(() => assertLlmProvider({ ...provider, id: '' }), /id/);
  assert.throws(() => assertLlmProvider({ ...provider, kind: 'hybrid' }), /kind/);
  assert.throws(() => assertLlmProvider({ ...provider, model: '' }), /model/);
  assert.throws(() => assertLlmProvider({ ...provider, stream: null }), /stream/);
  assert.throws(() => assertLlmProvider({ ...provider, generate: null }), /generate/);
  assert.throws(() => assertLlmProvider({ ...provider, health: null }), /health/);

  // Unavailable token counts remain null (never fabricated as 0)
  assert.equal(normalizeUsage(null), null);
  assert.equal(normalizeUsage({ inputTokens: undefined, outputTokens: NaN }), null);
  assert.deepEqual(normalizeUsage({ inputTokens: 15, outputTokens: undefined }), {
    inputTokens: 15, outputTokens: null, cachedTokens: null, reasoningTokens: null,
  });
  assert.deepEqual(mergeUsage({ inputTokens: 15 }, { outputTokens: 8, cachedTokens: 4 }), {
    inputTokens: 15, outputTokens: 8, cachedTokens: 4, reasoningTokens: null,
  });

  // Error normalization is decoupled from HTTP (L4) and maps cleanly to 503 model_unavailable at the HTTP boundary
  const err = new LlmProviderError('Offline', {
    provider: 'ollama', model: 'qwen2.5:3b', category: LLM_ERROR_CATEGORIES.UNAVAILABLE, retryable: true,
  });
  assert.equal(err instanceof ModelUnavailableError, false);
  assert.equal(err.isLlmProviderError, true);
  assert.deepEqual(classifyHttpError(err), { status: 503, code: 'model_unavailable', error: 'Offline' });
  assert.deepEqual(classifyHttpError(new LlmProviderError('Blocked', { category: LLM_ERROR_CATEGORIES.PRIVACY_DENIED })), {
    status: 403, code: 'cloud_privacy_denied', error: 'Blocked',
  });
  assert.deepEqual(classifyHttpError(new LlmProviderError('Cap reached', { category: LLM_ERROR_CATEGORIES.BUDGET_EXCEEDED })), {
    status: 429, code: 'llm_budget_exceeded', error: 'Cap reached',
  });
  assert.equal(classifyErrorCategory(err), 'unavailable');
  assert.equal(classifyErrorCategory(createAbortError()), 'cancelled');
  assert.equal(classifyErrorCategory(Object.assign(new Error('t'), { name: 'TimeoutError' })), 'timeout');
  assert.equal(classifyErrorCategory(new SyntaxError('bad')), 'malformed_response');
  assert.equal(classifyErrorCategory(new Error('bug')), 'internal_error');
  assert.equal(isAbortError(normalizeProviderError(createAbortError())), true);
  assert.equal(normalizeProviderError(new SyntaxError('bad')).category, 'malformed_response');
  assert.equal(normalizeProviderError(new ModelUnavailableError('down')).category, 'unavailable');

  // collectEvents: full collection, error event, incomplete stream, empty stream, cancellation cleanup
  const collected = await collectEvents((async function* () {
    yield { type: 'text', text: 'Hello ' };
    yield { type: 'text', text: 'world.' };
    yield { type: 'usage', usage: { inputTokens: 10, outputTokens: 3 } };
    yield { type: 'done', finishReason: 'stop' };
  })(), { provider: 'stub', model: 'm1' });
  assert.equal(collected.text, 'Hello world.');
  assert.equal(collected.usage.inputTokens, 10);
  assert.equal(collected.usage.outputTokens, 3);
  assert.equal(collected.usage.cachedTokens, null);
  assert.equal(collected.finishReason, 'stop');

  await assert.rejects(() => collectEvents((async function* () {
    yield { type: 'error', error: new LlmProviderError('boom', { category: LLM_ERROR_CATEGORIES.PROVIDER_ERROR }) };
  })()), e => e instanceof LlmProviderError && e.category === 'provider_error');

  await assert.rejects(() => collectEvents((async function* () {
    yield { type: 'text', text: 'partial' };
  })()), e => e instanceof LlmProviderError && e.category === 'incomplete_stream');

  await assert.rejects(() => collectEvents((async function* () {
    yield { type: 'text', text: '   ' };
    yield { type: 'done', finishReason: 'stop' };
  })()), e => e instanceof LlmProviderError && e.category === 'empty_response');

  let cleanedUp = false;
  const ac = new AbortController();
  const slowIter = (async function* () {
    try {
      yield { type: 'text', text: 'one' };
      ac.abort();
      yield { type: 'text', text: 'two' };
    } finally {
      cleanedUp = true;
    }
  })();
  await assert.rejects(() => collectEvents(slowIter, { signal: ac.signal }), e => isAbortError(e));
  assert.equal(cleanedUp, true, 'collectEvents must release async iterator on abort');
});

// -----------------------------------------------------------------------------
// 2. Ollama adapter: payload, streaming chunk splitting, non-streaming parity, errors, cancellation
// -----------------------------------------------------------------------------
test('Ollama adapter: payload construction, non-streaming parity, health, model cache, warmup, and speech yield', async () => {
  const seen = [];
  let yielded = 0;
  const fetchImpl = async (url, init) => {
    seen.push({ url, body: init?.body ? JSON.parse(init.body) : null });
    if (url.endsWith('/api/tags')) {
      return Response.json({ models: [{ name: 'qwen2.5:3b', model: 'qwen2.5:3b' }, { name: 'codellama:latest' }] });
    }
    if (url.endsWith('/api/chat')) {
      const reqBody = JSON.parse(init.body);
      if (reqBody.options?.num_predict === 1) {
        return Response.json({ message: { content: 'OK' }, done: true, load_duration: 5e6, prompt_eval_count: 40 });
      }
      return Response.json({
        message: { content: '  Clean non-streaming answer.  ' },
        done: true,
        done_reason: 'stop',
        prompt_eval_count: 88,
        prompt_eval_duration: 12e6,
        eval_count: 21,
        eval_duration: 30e6,
        total_duration: 45e6,
        load_duration: 3e6,
      });
    }
    throw new Error(`unexpected url ${url}`);
  };

  assert.throws(() => buildOllamaChatPayload({ messages: [] }, false), /non-empty messages/);
  const defaultPayload = buildOllamaChatPayload({ messages: SAMPLE_MESSAGES, temperature: 0.15, maxOutputTokens: 320, format: 'json' }, false, {
    model: 'qwen2.5:3b', numCtx: 4096, numThread: 3, keepAlive: '30m', codingKeepAlive: '10m',
  });
  assert.equal(defaultPayload.model, 'qwen2.5:3b');
  assert.equal(defaultPayload.format, 'json');
  assert.equal(defaultPayload.options.num_predict, 320);
  assert.equal(defaultPayload.keep_alive, '30m');
  const codingPayload = buildOllamaChatPayload({ messages: SAMPLE_MESSAGES, model: 'qwen2.5-coder:7b' }, true, {
    model: 'qwen2.5:3b', numCtx: 4096, numThread: 3, keepAlive: '30m', codingKeepAlive: '10m',
  });
  assert.equal(codingPayload.keep_alive, '10m');
  assert.equal(codingPayload.stream, true);

  const ollama = createOllamaProvider({
    baseUrl: 'http://127.0.0.1:11434',
    model: 'qwen2.5:3b',
    codingModel: 'codellama',
    fetchImpl,
    beforeRequest: async () => { yielded++; },
  });
  assertLlmProvider(ollama);

  const health = await ollama.health();
  assert.deepEqual(health, { ok: true, online: true, modelInstalled: true, provider: 'ollama', model: 'qwen2.5:3b' });
  assert.equal(await ollama.hasModel('codellama'), true, ':latest suffix should match');
  assert.equal(await ollama.hasModel('missing-model'), false);
  const tagCallsAfterCache = seen.filter(s => s.url.endsWith('/api/tags')).length;
  assert.equal(await ollama.hasModel('qwen2.5:3b'), true);
  assert.equal(seen.filter(s => s.url.endsWith('/api/tags')).length, tagCallsAfterCache, 'installed models should be cached for 30s');

  const gen = await ollama.generate({ messages: SAMPLE_MESSAGES, temperature: 0.2, maxOutputTokens: 200 });
  assert.equal(yielded, 1);
  assert.equal(gen.text, 'Clean non-streaming answer.');
  assert.equal(gen.provider, 'ollama');
  assert.equal(gen.model, 'qwen2.5:3b');
  assert.equal(gen.finishReason, 'stop');
  assert.deepEqual(gen.usage, { inputTokens: 88, outputTokens: 21, cachedTokens: null, reasoningTokens: null });
  assert.equal(gen.providerStats.promptTokens, 88);
  assert.equal(gen.providerStats.totalMs, 45);

  const warm = await ollama.warmup({ messages: SAMPLE_MESSAGES });
  assert.equal(warm.promptTokens, 40);
  assert.equal(warm.loadMs, 5);
  assert.equal(normalizeOllamaUsage({}), null, 'missing Ollama counts must stay null, never 0');
  assert.equal(parseOllamaStats({}).promptTokens, 0);
});

test('Ollama adapter: streaming handles arbitrarily split NDJSON and UTF-8 bytes, normalizes events, and maps all errors', async () => {
  // 1. Arbitrarily split UTF-8 and NDJSON lines across tiny byte slices (including multi-byte accented characters)
  const rawNdjson = [
    JSON.stringify({ message: { content: 'Atenção: ' }, done: false }),
    JSON.stringify({ message: { content: 'pods share networking.' }, done: false }),
    JSON.stringify({ done: true, done_reason: 'stop', prompt_eval_count: 50, eval_count: 14, total_duration: 12e6 }),
  ].join('\n') + '\n';
  const rawBytes = enc.encode(rawNdjson);
  const slicedBody = (async function* () {
    for (let i = 0; i < rawBytes.length; i += 3) yield rawBytes.slice(i, i + 3);
  })();
  const ollama = createOllamaProvider({
    model: 'qwen2.5:3b',
    fetchImpl: async () => ({ ok: true, status: 200, body: slicedBody }),
  });
  const events = [];
  for await (const ev of await ollama.stream({ messages: SAMPLE_MESSAGES })) events.push(ev);
  assert.equal(events.filter(e => e.type === 'text').map(e => e.text).join(''), 'Atenção: pods share networking.');
  const usageEv = events.find(e => e.type === 'usage');
  assert.deepEqual(usageEv.usage, { inputTokens: 50, outputTokens: 14, cachedTokens: null, reasoningTokens: null });
  const doneEv = events.find(e => e.type === 'done');
  assert.equal(doneEv.finishReason, 'stop');
  assert.equal(doneEv.providerStats.totalMs, 12);

  // 2. Error mapping matrix for both generate() and stream()
  const errorCases = [
    ['unreachable', () => Promise.reject(Object.assign(new TypeError('fetch failed'), { cause: { code: 'ECONNREFUSED' } })), 'unavailable', true],
    ['timeout', () => Promise.reject(Object.assign(new Error('timed out'), { name: 'TimeoutError' })), 'timeout', true],
    ['404 model_not_found', () => Promise.resolve(new Response('{}', { status: 404 })), 'model_not_found', false],
    ['500 provider_error', () => Promise.resolve(new Response('err', { status: 500 })), 'provider_error', true],
  ];
  for (const [label, impl, expectedCategory, expectedRetryable] of errorCases) {
    const p = createOllamaProvider({ model: 'qwen2.5:3b', fetchImpl: impl });
    for (const op of [() => p.generate({ messages: SAMPLE_MESSAGES }), () => p.stream({ messages: SAMPLE_MESSAGES })]) {
      await assert.rejects(op, err => {
        assert.ok(err instanceof LlmProviderError, `${label}: expected LlmProviderError`);
        assert.deepEqual(classifyHttpError(err).status, 503, `${label}: expected HTTP 503 mapping`);
        assert.deepEqual(classifyHttpError(err).code, 'model_unavailable', `${label}: expected model_unavailable mapping`);
        assert.equal(err.category, expectedCategory, label);
        assert.equal(err.retryable, expectedRetryable, label);
        return true;
      });
    }
  }

  // 3. Malformed JSON, error payload, empty answer on generate()
  for (const [label, impl, cat] of [
    ['malformed json', () => Promise.resolve(new Response('{bad-json', { status: 200 })), 'malformed_response'],
    ['array json', () => Promise.resolve(Response.json([1, 2])), 'malformed_response'],
    ['error payload', () => Promise.resolve(Response.json({ error: 'model crashed' })), 'provider_error'],
    ['empty content', () => Promise.resolve(Response.json({ message: { content: '   ' }, done: true })), 'empty_response'],
  ]) {
    const p = createOllamaProvider({ model: 'qwen2.5:3b', fetchImpl: impl });
    await assert.rejects(() => p.generate({ messages: SAMPLE_MESSAGES }), err => err instanceof LlmProviderError && err.category === cat, label);
  }

  // 4. Mid-stream malformed JSON, error payload, premature EOF, and mid-stream timeout
  const streamFromLines = lines => (async function* () { for (const l of lines) yield enc.encode(`${l}\n`); })();
  await assert.rejects(async () => {
    for await (const _ of parseOllamaNdjsonStream(streamFromLines(['{"message":{"content":"ok"}}', '{broken']))) { /* drain */ }
  }, err => err instanceof LlmProviderError && err.category === 'malformed_response');

  await assert.rejects(async () => {
    for await (const _ of parseOllamaNdjsonStream(streamFromLines(['{"error":"out of memory"}']))) { /* drain */ }
  }, err => err instanceof LlmProviderError && err.category === 'provider_error');

  await assert.rejects(async () => {
    for await (const _ of parseOllamaNdjsonStream(streamFromLines(['{"message":{"content":"partial"},"done":false}']))) { /* drain */ }
  }, err => err instanceof LlmProviderError && err.category === 'incomplete_stream');

  let cancelledBody = false;
  const ac = new AbortController();
  const bodyWithCancel = {
    cancel() { cancelledBody = true; return Promise.resolve(); },
    async *[Symbol.asyncIterator]() {
      yield enc.encode(`${JSON.stringify({ message: { content: 'first' }, done: false })}\n`);
      ac.abort();
      yield enc.encode(`${JSON.stringify({ message: { content: 'second' }, done: false })}\n`);
    },
  };
  await assert.rejects(async () => {
    for await (const _ of parseOllamaNdjsonStream(bodyWithCancel, { signal: ac.signal })) { /* drain */ }
  }, err => isAbortError(err));
  assert.equal(cancelledBody, true, 'aborting stream must cancel/release underlying Ollama response body');

  const timeoutBody = (async function* () {
    yield enc.encode(`${JSON.stringify({ message: { content: 'first' }, done: false })}\n`);
    throw Object.assign(new Error('timeout'), { name: 'TimeoutError' });
  })();
  await assert.rejects(async () => {
    for await (const _ of parseOllamaNdjsonStream(timeoutBody)) { /* drain */ }
  }, err => err instanceof LlmProviderError && err.category === 'timeout');
});

test('server/ollama.mjs compatibility facade preserves legacy exports and timing hooks', async () => {
  const realFetch = globalThis.fetch;
  let yielded = 0;
  setSpeechYield(async () => { yielded++; });
  globalThis.fetch = async (url, init) => {
    if (String(url).endsWith('/api/tags')) return Response.json({ models: [{ name: 'qwen2.5:3b' }] });
    if (String(url).endsWith('/api/chat')) {
      const body = JSON.parse(init.body);
      if (body.stream) {
        return new Response(new ReadableStream({
          start(c) {
            c.enqueue(enc.encode(`${JSON.stringify({ message: { content: 'Hi' }, done: false })}\n`));
            c.enqueue(enc.encode(`${JSON.stringify({ done: true, prompt_eval_count: 5, eval_count: 2 })}\n`));
            c.close();
          },
        }), { status: 200 });
      }
      return Response.json({ message: { content: 'Legacy OK' }, done: true, load_duration: 1e6, prompt_eval_count: 10 });
    }
    return realFetch(url, init);
  };
  try {
    const timing = {};
    const payload = buildPayload({ question: 'What is SOLID?', resume: '', job: '', playbook: '', style: '', language: 'en', mode: 'qa', timing }, true);
    assert.ok(Array.isArray(payload.messages) && payload.messages.length === 2);
    assert.ok(Number.isFinite(timing.promptBuildMs));
    assert.deepEqual(await ollamaHealth(), { online: true, modelInstalled: true });
    assert.equal(await ollamaModelInstalled('qwen2.5:3b'), true);
    assert.equal(await ollamaAnswer({ question: 'What is SOLID?', resume: '', job: '', playbook: '', style: '', language: 'en', mode: 'qa' }), 'Legacy OK');
    const rawStream = await ollamaAnswerStream({ question: 'What is SOLID?', resume: '', job: '', playbook: '', style: '', language: 'en', mode: 'qa' });
    assert.equal(typeof rawStream[Symbol.asyncIterator], 'function');
    const warm = await ollamaWarmup('en');
    assert.equal(warm.promptTokens, 10);
    assert.ok(yielded >= 2);
  } finally {
    setSpeechYield(async () => {});
    globalThis.fetch = realFetch;
  }
});

// -----------------------------------------------------------------------------
// 3. Streaming transport unit tests: flushHeaders, setNoDelay, pipeEvents
// -----------------------------------------------------------------------------
test('streaming transport: beginNdjsonStream enables TCP_NODELAY and flushes headers before writing meta', () => {
  const order = [];
  let noDelayArg = null;
  let headersSet = null;
  const req = { socket: { setNoDelay(v) { noDelayArg = v; order.push('setNoDelay'); } } };
  const res = {
    status(code) { order.push(`status:${code}`); return this; },
    set(h) { headersSet = h; order.push('set'); return this; },
    flushHeaders() { order.push('flushHeaders'); },
    write(chunk) { order.push(`write:${chunk}`); },
  };
  beginNdjsonStream(req, res, { source: 'ai' });
  assert.equal(noDelayArg, true);
  assert.equal(headersSet['Content-Type'], 'application/x-ndjson; charset=utf-8');
  assert.equal(headersSet['Cache-Control'], 'no-store, no-transform');
  assert.equal(headersSet['X-Accel-Buffering'], 'no');
  assert.deepEqual(order.slice(0, 4), ['setNoDelay', 'status:200', 'set', 'flushHeaders']);
  assert.match(order[4], /^write:\{"meta":\{"source":"ai"\}\}\n$/);

  let fallbackNoDelay = false;
  disableNagle({}, { socket: { setNoDelay(v) { fallbackNoDelay = v; } } });
  assert.equal(fallbackNoDelay, true);
});

test('pipeEvents: handles direct streaming, buffered mode (zero premature bytes), error events, and abort cleanup', async () => {
  // Direct mode
  const writes = [];
  const res = { write(s) { writes.push(JSON.parse(s)); } };
  const direct = await pipeEvents((async function* () {
    yield { type: 'text', text: 'Part 1. ' };
    yield { type: 'text', text: 'Part 2.' };
    yield { type: 'usage', usage: { inputTokens: 12, outputTokens: 6 } };
    yield { type: 'done', finishReason: 'stop' };
  })(), { res, started: performance.now() });
  assert.deepEqual(writes, [{ text: 'Part 1. ' }, { text: 'Part 2.' }]);
  assert.equal(direct.text, 'Part 1. Part 2.');
  assert.equal(direct.textEventCount, 2);
  assert.equal(direct.usage.inputTokens, 12);
  assert.equal(direct.usage.outputTokens, 6);

  // Buffered mode (res: null) emits nothing
  const buffered = await pipeEvents((async function* () {
    yield { type: 'text', text: 'Secret draft.' };
    yield { type: 'done', finishReason: 'stop' };
  })(), { res: null, started: performance.now() });
  assert.equal(buffered.text, 'Secret draft.');
  assert.equal(buffered.textEventCount, 0);
  assert.equal(buffered.firstVisibleTextMs, null);
  assert.ok(Number.isFinite(buffered.providerFirstTextMs));

  // Error event propagates as LlmProviderError and cleans up iterator
  let finalized = false;
  await assert.rejects(() => pipeEvents((async function* () {
    try {
      yield { type: 'text', text: 'ok' };
      yield { type: 'error', error: new LlmProviderError('provider failed', { category: 'provider_error' }) };
      yield { type: 'done' };
    } finally {
      finalized = true;
    }
  })(), { res: null }), err => err instanceof LlmProviderError && err.category === 'provider_error');
  assert.equal(finalized, true);
});

// -----------------------------------------------------------------------------
// 4. End-to-end HTTP integration tests with deterministic llmProvider double
// -----------------------------------------------------------------------------
test('HTTP streaming transport: headers flush promptly before first token, conceptual chunks arrive incrementally preserving formatting, buffered personal emits zero unsafe partial text', async () => {
  const usageRecords = [];
  const usageLogger = createUsageLogger({ filePath: null, logToConsole: false, onRecord: r => usageRecords.push(r) });
  let mode = 'conceptual';

  const { provider, calls } = createStubProvider({
    onStream: async (request, { signal }) => {
      // Confirm clean provider contract: only normalized messages + config, never raw resume/playbook fields
      assert.ok(Array.isArray(request.messages) && request.messages.length >= 2);
      assert.equal('resume' in request, false, 'provider request must not carry raw interview domain fields');
      assert.equal('playbook' in request, false, 'provider request must not carry raw interview domain fields');

      if (mode === 'delayed-first-token') {
        return (async function* () {
          await sleep(75);
          if (signal?.aborted) return;
          yield { type: 'text', text: 'First sentence arrives after delay. ' };
          await sleep(30);
          if (signal?.aborted) return;
          yield { type: 'text', text: 'Second sentence arrives later.' };
          yield { type: 'usage', usage: { inputTokens: 90, outputTokens: 15 } };
          yield { type: 'done', finishReason: 'stop' };
        })();
      }
      if (mode === 'formatted-split') {
        const formatted = 'Pods group containers.\n\n- First item\n- Second item\n\n```js\nconst x = 1;\n  return x;\n```\nDone.';
        const parts = formatted.match(/.{1,5}/gs) || [];
        return (async function* () {
          for (const part of parts) {
            await sleep(2);
            yield { type: 'text', text: part };
          }
          yield { type: 'usage', usage: { inputTokens: 110, outputTokens: 28 } };
          yield { type: 'done', finishReason: 'stop' };
        })();
      }
      if (mode === 'personal-unsafe') {
        return (async function* () {
          yield { type: 'text', text: 'I have 9 years of C# experience ' };
          await sleep(10);
          yield { type: 'text', text: 'and I am AWS Certified Solutions Architect.' };
          yield { type: 'usage', usage: { inputTokens: 100, outputTokens: 20 } };
          yield { type: 'done', finishReason: 'stop' };
        })();
      }
      if (mode === 'conceptual-unsafe') {
        return (async function* () {
          yield { type: 'text', text: 'Pods are deployable units. ' };
          await sleep(10);
          yield { type: 'text', text: 'In my last role at Contoso I ran Kubernetes for 8 years and expect $145K. ' };
          await sleep(10);
          yield { type: 'text', text: 'Containers inside a pod share networking.' };
          yield { type: 'done', finishReason: 'stop' };
        })();
      }
      throw new LlmProviderError('Unexpected mode', { provider: 'stub-local', category: 'provider_error' });
    },
  });

  const app = createApp({ llmProvider: provider, usageLogger, match: () => null });
  const { server, port } = await listenApp(app);
  try {
    // A. Headers and meta arrive promptly BEFORE the 75ms delayed first token
    mode = 'delayed-first-token';
    const delayed = await httpPostNdjson(port, '/api/answer-stream', { ...SYNTHETIC_REQ, question: 'Explain how pods work.' }, { 'x-trace-id': 'tr-delay-1' });
    assert.equal(delayed.status, 200);
    const metaEv = delayed.events.find(x => x.ev.meta);
    const textEvs = delayed.events.filter(x => x.ev.text);
    const doneEv = delayed.events.find(x => x.ev.done);
    assert.ok(metaEv && textEvs.length === 2 && doneEv);
    assert.ok(metaEv.t < textEvs[0].t - 40, `headers/meta (${metaEv.t.toFixed(1)}ms) must flush well before delayed first token (${textEvs[0].t.toFixed(1)}ms)`);
    assert.ok(textEvs[0].t < textEvs[1].t - 15, `first sentence (${textEvs[0].t.toFixed(1)}ms) must arrive incrementally before second (${textEvs[1].t.toFixed(1)}ms)`);
    const delayUsage = usageRecords.at(-1);
    assert.match(delayUsage.requestId, /^[0-9a-f]{8}$/, 'requestId must be locally generated rather than trusting external x-trace-id');
    assert.notEqual(delayUsage.requestId, 'tr-delay-1');
    assert.equal(delayUsage.provider, 'stub-local');
    assert.equal(delayUsage.model, 'stub-model:1b');
    assert.equal(delayUsage.category, 'answer');
    assert.equal(delayUsage.streamingMode, 'sentence-guarded');
    assert.equal(delayUsage.status, 'completed');
    assert.equal(delayUsage.tokens.input, 90);
    assert.equal(delayUsage.tokens.output, 15);
    assert.equal(delayUsage.tokens.cached, null);
    assert.ok(delayUsage.latencyMs.providerFirstTextMs >= 60);
    assert.ok(delayUsage.latencyMs.firstVisibleTextMs >= delayUsage.latencyMs.providerFirstTextMs);
    assert.equal(delayUsage.eventCount, 2);

    // B. Formatting preserved byte-for-byte across 5-char chunks
    mode = 'formatted-split';
    const fmt = await httpPostNdjson(port, '/api/answer-stream', { ...SYNTHETIC_REQ, question: 'Explain how pods work.' });
    const fmtExpected = 'Pods group containers.\n\n- First item\n- Second item\n\n```js\nconst x = 1;\n  return x;\n```\nDone.';
    assert.equal(fmt.events.filter(x => x.ev.text).map(x => x.ev.text).join(''), fmtExpected);
    assert.ok(fmt.events.filter(x => x.ev.text).length >= 5);

    // C. Buffered personal turn emits ZERO unsafe partial text before validation
    mode = 'personal-unsafe';
    const pers = await httpPostNdjson(port, '/api/answer-stream', { ...SYNTHETIC_REQ, question: 'How many years of experience do you have with C#?' });
    assert.equal(pers.events[0].ev.meta.bufferedValidation, true);
    assert.equal(pers.events[0].ev.meta.streamingMode, 'buffered');
    const persTexts = pers.events.filter(x => x.ev.text);
    assert.equal(persTexts.length, 1, 'buffered personal turn must emit exactly one validated text frame');
    assert.doesNotMatch(persTexts[0].ev.text, /9 years|AWS Certified/i, 'unsafe personal fabrication must never leak');
    assert.equal(pers.events.at(-1).ev.guarded, true);
    const persUsage = usageRecords.at(-1);
    assert.equal(persUsage.streamingMode, 'buffered');
    assert.equal(persUsage.guarded, true);
    assert.ok(Number.isFinite(persUsage.latencyMs.validationMs));

    // D. Conceptual sentence-guarded boundary drops unsafe personal/salary sentence pre-emission
    mode = 'conceptual-unsafe';
    const conc = await httpPostNdjson(port, '/api/answer-stream', { ...SYNTHETIC_REQ, question: 'Explain how Kubernetes pods work.' });
    const concWire = conc.events.filter(x => x.ev.text).map(x => x.ev.text).join('');
    assert.doesNotMatch(concWire, /Contoso|8 years|\$145K/i);
    assert.match(concWire, /Pods are deployable units\./);
    assert.match(concWire, /Containers inside a pod share networking\./);
    assert.equal(conc.events.at(-1).ev.guarded, true);
    assert.equal(calls.stream.length, 4);
  } finally {
    await closeServer(server);
  }
});

test('HTTP provider failures, client disconnect cancellation, non-streaming parity, and zero-call prepared/guarded routing', async () => {
  const usageRecords = [];
  const usageLogger = createUsageLogger({ filePath: null, logToConsole: false, onRecord: r => usageRecords.push(r) });
  let streamMode = 'pre-error';
  let streamReleased = false;
  let streamAborted = false;
  let generateAborted = false;

  const { provider, calls } = createStubProvider({
    onStream: async (_request, { signal }) => {
      if (streamMode === 'pre-error') {
        throw new LlmProviderError('Provider unreachable.', {
          provider: 'stub-local', model: 'stub-model:1b', category: LLM_ERROR_CATEGORIES.UNAVAILABLE, retryable: true,
        });
      }
      if (streamMode === 'mid-error') {
        return (async function* () {
          yield { type: 'text', text: 'First clean sentence. ' };
          yield { type: 'error', error: new LlmProviderError('Mid-stream timeout.', { provider: 'stub-local', category: LLM_ERROR_CATEGORIES.TIMEOUT, retryable: true }) };
        })();
      }
      if (streamMode === 'hang-cancel') {
        streamReleased = false;
        streamAborted = false;
        signal?.addEventListener('abort', () => { streamAborted = true; }, { once: true });
        return (async function* () {
          try {
            yield { type: 'text', text: 'First sentence emitted. ' };
            for (let i = 0; i < 60; i++) {
              if (signal?.aborted) return;
              await sleep(15);
            }
            yield { type: 'done', finishReason: 'stop' };
          } finally {
            streamReleased = true;
          }
        })();
      }
      return (async function* () {
        yield { type: 'text', text: 'Fallback stream.' };
        yield { type: 'done', finishReason: 'stop' };
      })();
    },
    onGenerate: async (request, { signal }) => {
      if (request.purpose === 'deepen') {
        return {
          text: 'Q: When should you avoid CQRS?\nA: Avoid CQRS on simple CRUD services where a single model is clear and fast.',
          provider: 'stub-local', model: 'stub-model:1b', finishReason: 'stop',
          usage: { inputTokens: 60, outputTokens: 25, cachedTokens: null, reasoningTokens: null }, totalMs: 4,
        };
      }
      if (request.messages.some(m => m.content.includes('TRIGGER_CANCEL'))) {
        generateAborted = false;
        return new Promise((_resolve, reject) => {
          const timer = setTimeout(() => reject(new Error('should have aborted')), 2000);
          signal?.addEventListener('abort', () => {
            clearTimeout(timer);
            generateAborted = true;
            reject(createAbortError());
          }, { once: true });
        });
      }
      return {
        text: 'CQRS separates reads from writes. In my last role at Contoso I used it for 8 years.',
        provider: 'stub-local', model: 'stub-model:1b', finishReason: 'stop',
        usage: null, // explicitly unknown tokens -> must stay null
        totalMs: 3,
      };
    },
  });

  const preparedMatch = q => (/dependency injection/i.test(q)
    ? { mode: 'direct', intent: 'dependency_injection', confidence: 0.98, kind: 'concept', latencyMs: 0.5, answer: 'Dependency injection passes dependencies from outside.' }
    : null);

  const app = createApp({ llmProvider: provider, usageLogger, match: preparedMatch });
  const { server, port } = await listenApp(app);
  try {
    // 1. Prepared answers & deterministic guards make ZERO provider calls and ZERO usage records
    const prepStream = await httpPostNdjson(port, '/api/answer-stream', { ...SYNTHETIC_REQ, question: 'What is dependency injection?' });
    assert.equal(prepStream.status, 200);
    assert.equal(prepStream.events[0].ev.meta.source, 'prepared');
    const prepJson = await httpPostJson(port, '/api/answer', { ...SYNTHETIC_REQ, question: 'What is dependency injection?' });
    assert.equal(prepJson.status, 200);
    assert.equal(prepJson.body.source, 'prepared');
    const guardStream = await httpPostNdjson(port, '/api/answer-stream', { ...SYNTHETIC_REQ, question: 'Do you have experience with Kubernetes?' });
    assert.equal(guardStream.events[0].ev.meta.source, 'needs-source');
    assert.equal(calls.stream.length, 0, 'prepared & guarded paths must make zero stream provider calls');
    assert.equal(calls.generate.length, 0, 'prepared & guarded paths must make zero generate provider calls');
    assert.equal(usageRecords.length, 0, 'prepared & guarded paths must not emit LLM usage records');

    // 2. /api/health exposes provider + model parity
    const healthRes = await fetch(`http://127.0.0.1:${port}/api/health`).then(r => r.json());
    assert.equal(healthRes.provider, 'stub-local');
    assert.equal(healthRes.model, 'stub-model:1b');
    assert.equal(healthRes.ollamaOnline, true);
    assert.equal(healthRes.modelInstalled, true);

    // 3. Pre-stream failure -> HTTP 503 model_unavailable + error usage record
    streamMode = 'pre-error';
    const preErr = await httpPostJson(port, '/api/answer-stream', { ...SYNTHETIC_REQ, question: 'Explain CQRS.' });
    assert.equal(preErr.status, 503);
    assert.equal(preErr.body.code, 'model_unavailable');
    assert.equal(usageRecords.at(-1).status, 'error');
    assert.equal(usageRecords.at(-1).errorCategory, 'unavailable');

    // 4. Mid-stream error event -> safe NDJSON { error } frame + error usage record
    streamMode = 'mid-error';
    const midErr = await httpPostNdjson(port, '/api/answer-stream', { ...SYNTHETIC_REQ, question: 'Explain CQRS.' });
    assert.equal(midErr.status, 200);
    assert.ok(midErr.events.some(x => typeof x.ev.text === 'string' && x.ev.text.includes('First clean sentence.')));
    assert.ok(midErr.events.some(x => typeof x.ev.error === 'string' && x.ev.error.includes('Mid-stream timeout')));
    assert.equal(usageRecords.at(-1).status, 'error');
    assert.equal(usageRecords.at(-1).errorCategory, 'timeout');

    // 5. Client disconnect mid-stream cancels provider AbortSignal & releases async iterator resources
    streamMode = 'hang-cancel';
    await new Promise(resolve => {
      const req = http.request({
        host: '127.0.0.1', port, method: 'POST', path: '/api/answer-stream',
        headers: { 'content-type': 'application/json' },
      }, res => {
        let buf = '';
        res.on('data', chunk => {
          buf += chunk.toString('utf8');
          if (buf.includes('First sentence emitted.')) {
            req.destroy();
            resolve();
          }
        });
      });
      req.on('error', () => {});
      req.write(JSON.stringify({ ...SYNTHETIC_REQ, question: 'Explain CQRS.' }));
      req.end();
    });
    for (let i = 0; i < 40 && (!streamAborted || !streamReleased); i++) await sleep(10);
    assert.equal(streamAborted, true, 'client disconnect must abort provider AbortSignal');
    assert.equal(streamReleased, true, 'client disconnect must run iterator cleanup (finally)');
    assert.equal(usageRecords.at(-1).status, 'cancelled');
    assert.equal(usageRecords.at(-1).errorCategory, 'cancelled');

    // 6. Non-streaming /api/answer preserves conceptual validation and unknown token counts stay null
    const ansJson = await httpPostJson(port, '/api/answer', { ...SYNTHETIC_REQ, question: 'Explain CQRS.' });
    assert.equal(ansJson.status, 200);
    assert.equal(ansJson.body.guarded, true);
    assert.equal(ansJson.body.answer, 'CQRS separates reads from writes.');
    assert.equal(usageRecords.at(-1).streamingMode, 'non-streaming');
    assert.equal(usageRecords.at(-1).tokens.input, null, 'unavailable inputTokens must remain null');
    assert.equal(usageRecords.at(-1).tokens.output, null, 'unavailable outputTokens must remain null');

    // 7. Non-streaming /api/answer client disconnect aborts active generate() call
    await new Promise(resolve => {
      const req = http.request({
        host: '127.0.0.1', port, method: 'POST', path: '/api/answer',
        headers: { 'content-type': 'application/json' },
      });
      req.on('error', () => {});
      req.write(JSON.stringify({ ...SYNTHETIC_REQ, question: 'Explain TRIGGER_CANCEL behavior.' }));
      req.end();
      setTimeout(() => { req.destroy(); resolve(); }, 35);
    });
    for (let i = 0; i < 40 && !generateAborted; i++) await sleep(10);
    assert.equal(generateAborted, true, 'disconnecting /api/answer must abort in-flight provider.generate()');

    // 8. /api/deepen parity through llmProvider + metadata usage logging
    const deepenRes = await httpPostJson(port, '/api/deepen', {
      ...SYNTHETIC_REQ, question: 'What is CQRS?', answer: 'CQRS separates reads from writes.', mode: 'interview',
    });
    assert.equal(deepenRes.status, 200);
    assert.equal(deepenRes.body.items.length, 1);
    assert.equal(usageRecords.at(-1).category, 'deepen');
    assert.equal(usageRecords.at(-1).tokens.input, 60);
    assert.equal(usageRecords.at(-1).tokens.output, 25);

    // 9. resolveCodingModel & warmup work cleanly with custom llmProvider
    const codingRes = await resolveCodingModel({ model: 'base:1b', codingModel: 'coder:7b', hasModel: async () => false });
    assert.deepEqual(codingRes, { model: 'base:1b', fallback: true, wanted: 'coder:7b' });
    await warmup({ speech: { warmup: async () => null }, streaming: { enabled: false }, llmProvider: provider });
    assert.equal(calls.warmup, 1);
  } finally {
    await closeServer(server);
  }
});

// -----------------------------------------------------------------------------
// 5. Metadata-only usage.jsonl privacy, allowlist, rotation, and zero-leakage guarantees
// -----------------------------------------------------------------------------
test('usage logging: strict metadata-only allowlist, unknown tokens stay null, JSONL persistence & rotation never leak content or secrets', async () => {
  const SECRET_SENTINEL = 'gsk_SENSITIVE_TEST_TOKEN_9876543210';
  const PROMPT_SENTINEL = 'CANDIDATE_PRIVATE_CV_CONTENT_ZZ99';
  const ANSWER_SENTINEL = 'CANDIDATE_SECRET_SALARY_185000';

  const rec = buildUsageRecord({
    provider: 'ollama',
    model: 'qwen2.5:3b',
    requestId: 'req-42',
    category: 'answer',
    streamingMode: 'sentence-guarded',
    status: 'completed',
    finishReason: 'stop',
    appPreMs: 1.25,
    providerFirstTextMs: 20.5,
    firstVisibleTextMs: 25.75,
    providerTotalMs: 50,
    totalMs: 55.5,
    eventCount: 3,
    // Disallowed sensitive fields must be completely ignored by allowlist
    prompt: PROMPT_SENTINEL,
    answer: ANSWER_SENTINEL,
    resume: PROMPT_SENTINEL,
    playbook: PROMPT_SENTINEL,
    apiKey: SECRET_SENTINEL,
    authorization: `Bearer ${SECRET_SENTINEL}`,
    email: 'private@example.com',
  });

  const serialized = JSON.stringify(rec);
  assert.doesNotMatch(serialized, new RegExp(`${SECRET_SENTINEL}|${PROMPT_SENTINEL}|${ANSWER_SENTINEL}|private@example\\.com`));
  assert.equal(rec.schemaVersion, 1);
  assert.equal(rec.tokens.input, null);
  assert.equal(rec.tokens.output, null);
  assert.equal(rec.tokens.cached, null);
  assert.equal(rec.tokens.reasoning, null);
  assert.equal(rec.latencyMs.transportOverheadMs, 5.5);

  // Rejects unsafe values in slug fields (e.g. accidental API key or email passed into requestId/model)
  const badSlug = buildUsageRecord({ provider: 'bad provider!', model: 'user@example.com', requestId: 'has spaces' });
  assert.equal(badSlug.provider, 'unknown');
  assert.equal(badSlug.model, null);
  assert.match(badSlug.requestId, /^[0-9a-f]{8}$/);

  // Real usage.jsonl file writing + rotation in temp dir
  const tmpDir = mkdtempSync(path.join(os.tmpdir(), 'interviewlab-usage-'));
  const usageFile = path.join(tmpDir, 'usage.jsonl');
  try {
    const logger = createUsageLogger({ filePath: usageFile, logToConsole: false, maxBytes: 850, keep: 2 });
    for (let i = 0; i < 4; i++) {
      logger.record({
        provider: 'ollama',
        model: 'qwen2.5:3b',
        requestId: `rot-${i}`,
        category: 'answer',
        streamingMode: 'sentence-guarded',
        status: 'completed',
        totalMs: 12 + i,
        usage: { inputTokens: 100 + i, outputTokens: 30 + i },
        prompt: PROMPT_SENTINEL,
        apiKey: SECRET_SENTINEL,
      });
    }
    await logger.flush();
    assert.ok(existsSync(usageFile), 'usage.jsonl should be written');
    assert.ok(existsSync(`${usageFile}.1`), 'usage.jsonl should rotate cleanly when exceeding maxBytes');

    const combined = [readFileSync(usageFile, 'utf8'), readFileSync(`${usageFile}.1`, 'utf8')].join('');
    assert.doesNotMatch(combined, new RegExp(`${SECRET_SENTINEL}|${PROMPT_SENTINEL}`));
    const parsedLines = combined.trim().split('\n').map(l => JSON.parse(l));
    assert.equal(parsedLines.length, 4);
    assert.equal(parsedLines[0].schemaVersion, 1);
    assert.equal(parsedLines[0].tokens.cached, null);
  } finally {
    rmSync(tmpDir, { recursive: true, force: true });
  }
});
