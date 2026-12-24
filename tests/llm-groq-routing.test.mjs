// PR-17B comprehensive deterministic tests: Groq adapter (mock HTTP), config & API key security,
// routing modes (local/hybrid/cloud), pre-first-text Groq->Ollama fallback, circuit breaker,
// concurrent budget reservation, privacy bypass attempts, and provider-independent adversarial guardrails.
// Zero real network calls, zero real credentials.
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import {
  LLM_ERROR_CATEGORIES,
  LlmProviderError,
  collectEvents,
  createAbortError,
  isAbortError,
} from '../server/llm/provider.mjs';
import {
  buildGroqChatPayload,
  createGroqProvider,
  mapGroqHttpError,
  normalizeGroqUsage,
  parseGroqSseStream,
} from '../server/llm/groq.mjs';
import { loadLlmConfig, sanitizePublicLlmConfig } from '../server/llm/config.mjs';
import { createBudgetTracker, estimateRequestCost } from '../server/llm/cost.mjs';
import { createLlmRouter } from '../server/llm/router.mjs';
import { createApp } from '../server/app.mjs';

const SYNTH_KEY = 'gsk_SyntheticTestKey0123456789abcdef0123';
const enc = new TextEncoder();
const sleep = ms => new Promise(r => setTimeout(r, ms));

const SYNTHETIC_PROFILE = {
  language: 'en',
  mode: 'interview',
  resume: 'Acme Fictional Corp - Senior Backend Engineer (2021-2024)\n- Built C# invoicing API and reduced batch runtime from 6 hours to 2 hours.\nCertifications:\n- Azure Developer Associate (AZ-204)\nSkills: C#, SQL Server, .NET.',
  job: 'Senior Backend Engineer at Northwind Synthetic Systems working with C# and SQL Server.',
  playbook: 'Outside my experience: Kubernetes, Terraform.\nOutage story: Resolved a blocking query on the Acme Fictional Corp invoicing API.',
};

function listenServer(serverOrApp) {
  return new Promise(resolve => {
    const server = typeof serverOrApp.listen === 'function'
      ? serverOrApp.listen(0, '127.0.0.1', () => resolve({ server, port: server.address().port }))
      : http.createServer(serverOrApp).listen(0, '127.0.0.1', () => resolve({ server, port: server.address().port }));
  });
}

async function closeServer(server) {
  server.closeAllConnections?.();
  await new Promise(resolve => server.close(resolve));
}

function postJson(port, route, body) {
  return new Promise((resolve, reject) => {
    const req = http.request({
      host: '127.0.0.1', port, method: 'POST', path: route,
      headers: { 'content-type': 'application/json' },
    }, res => {
      let buf = '';
      res.on('data', c => { buf += c.toString('utf8'); });
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, raw: buf, body: buf ? JSON.parse(buf) : null }));
    });
    req.on('error', reject);
    req.write(JSON.stringify(body));
    req.end();
  });
}

function postNdjson(port, route, body) {
  return new Promise((resolve, reject) => {
    const events = [];
    let buf = '';
    const req = http.request({
      host: '127.0.0.1', port, method: 'POST', path: route,
      headers: { 'content-type': 'application/json' },
    }, res => {
      res.on('data', chunk => {
        buf += chunk.toString('utf8');
        let idx;
        while ((idx = buf.indexOf('\n')) >= 0) {
          const line = buf.slice(0, idx).trim();
          buf = buf.slice(idx + 1);
          if (line) events.push(JSON.parse(line));
        }
      });
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, events, raw: buf }));
    });
    req.on('error', reject);
    req.write(JSON.stringify(body));
    req.end();
  });
}

/** Local mock Groq HTTP server supporting /models and /chat/completions (streaming SSE & JSON). */
async function startMockGroqServer(handler) {
  const requests = [];
  const server = http.createServer((req, res) => {
    let raw = '';
    req.on('data', c => { raw += c.toString('utf8'); });
    req.on('end', () => {
      const parsed = raw ? (() => { try { return JSON.parse(raw); } catch { return raw; } })() : null;
      requests.push({ method: req.method, url: req.url, headers: req.headers, body: parsed });
      handler(req, res, parsed, requests);
    });
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const port = server.address().port;
  return { server, port, baseUrl: `http://127.0.0.1:${port}/openai/v1`, requests };
}

function makeLocalStub({ id = 'ollama', model = 'qwen2.5:3b', onGenerate, onStream, online = true } = {}) {
  const calls = { generate: [], stream: [], health: 0 };
  return {
    calls,
    provider: {
      id,
      kind: 'local',
      model,
      codingModel: model,
      capabilities: { streaming: true, coding: true, localModelPull: true },
      async health() {
        calls.health++;
        return { ok: online, online, modelInstalled: online, provider: id, model };
      },
      async hasModel() { return online; },
      async generate(req, opts = {}) {
        calls.generate.push({ req, opts });
        if (onGenerate) return onGenerate(req, opts);
        return {
          text: 'Local Ollama answer.',
          provider: id,
          model: req.model || model,
          finishReason: 'stop',
          usage: { inputTokens: 60, outputTokens: 18, cachedTokens: null, reasoningTokens: null },
          providerStats: { promptTokens: 60, promptMs: 5, loadMs: 0, evalTokens: 18, evalMs: 12, totalMs: 17 },
          totalMs: 17,
        };
      },
      async stream(req, opts = {}) {
        calls.stream.push({ req, opts });
        if (onStream) return onStream(req, opts);
        return (async function* () {
          yield { type: 'text', text: 'Local Ollama streamed answer.' };
          yield { type: 'usage', usage: { inputTokens: 60, outputTokens: 18, cachedTokens: null, reasoningTokens: null } };
          yield { type: 'done', finishReason: 'stop', providerStats: { promptTokens: 60, promptMs: 5, loadMs: 0, evalTokens: 18, evalMs: 12, totalMs: 17 } };
        })();
      },
    },
  };
}

// -----------------------------------------------------------------------------
// 1. Groq adapter: payload allowlist, mock HTTP streaming/JSON, UTF-8, error matrix, zero leakage
// -----------------------------------------------------------------------------
test('Groq adapter: strict payload allowlist, fragmented SSE/UTF-8, reasoning exclusion, non-streaming, health, and sanitized error matrix', async () => {
  // Payload allowlist: includes reasoning_effort=low + include_reasoning=false for gpt-oss, excludes tools
  const payload = buildGroqChatPayload({
    messages: [{ role: 'user', content: 'Explain CAP theorem.' }],
    temperature: 0.15,
    maxOutputTokens: 400,
    tools: [{ type: 'function' }], // ignored / never forwarded
  }, true, { model: 'openai/gpt-oss-120b', reasoningEffort: 'low', maxOutputTokens: 1500 });
  assert.equal(payload.model, 'openai/gpt-oss-120b');
  assert.equal(payload.include_reasoning, false);
  assert.equal(payload.reasoning_effort, 'low');
  assert.equal(payload.max_completion_tokens, 400);
  assert.equal('tools' in payload, false);
  assert.deepEqual(payload.stream_options, { include_usage: true });

  // Fragmented UTF-8 SSE parsing with reasoning deltas dropped, CRLF, comments, x_groq usage
  const sseText = [
    ': keepalive comment',
    'data: {"choices":[{"delta":{"reasoning":"internal thought should be dropped"}}]}',
    'data: {"choices":[{"delta":{"content":"Olá "}}]}',
    'data: {"choices":[{"delta":{"content":"café — ACID!"},"finish_reason":"stop"}],"x_groq":{"usage":{"prompt_tokens":100,"completion_tokens":14,"prompt_tokens_details":{"cached_tokens":50},"completion_tokens_details":{"reasoning_tokens":8},"queue_time":0.01,"prompt_time":0.02,"completion_time":0.05,"total_time":0.08}}}',
    'data: [DONE]',
    '',
  ].join('\r\n');
  const rawBytes = enc.encode(sseText);
  const fragmented = {
    async *[Symbol.asyncIterator]() {
      for (let i = 0; i < rawBytes.length; i += 3) yield rawBytes.subarray(i, i + 3);
    },
  };
  const collected = await collectEvents(parseGroqSseStream(fragmented, { model: 'openai/gpt-oss-120b' }), {
    provider: 'groq', model: 'openai/gpt-oss-120b',
  });
  assert.equal(collected.text, 'Olá café — ACID!');
  assert.doesNotMatch(collected.text, /internal thought/);
  assert.deepEqual(collected.usage, { inputTokens: 100, outputTokens: 14, cachedTokens: 50, reasoningTokens: 8 });
  assert.equal(collected.providerStats.totalMs, 80);

  // Missing [DONE] -> incomplete_stream; duplicate [DONE] -> invalid_sequence; malformed JSON -> malformed_response
  await assert.rejects(() => collectEvents(parseGroqSseStream((async function* () {
    yield 'data: {"choices":[{"delta":{"content":"partial"}}]}\n\n';
  })()), { provider: 'groq' }), err => err instanceof LlmProviderError && err.category === LLM_ERROR_CATEGORIES.INCOMPLETE_STREAM);

  await assert.rejects(() => collectEvents(parseGroqSseStream((async function* () {
    yield 'data: {"choices":[{"delta":{"content":"ok"}}]}\n\ndata: [DONE]\n\ndata: [DONE]\n\n';
  })()), { provider: 'groq' }), err => err instanceof LlmProviderError && err.category === LLM_ERROR_CATEGORIES.INVALID_SEQUENCE);

  await assert.rejects(() => collectEvents(parseGroqSseStream((async function* () {
    yield 'data: {not-valid-json}\n\n';
  })()), { provider: 'groq' }), err => err instanceof LlmProviderError && err.category === LLM_ERROR_CATEGORIES.MALFORMED_RESPONSE);

  // Default production adapter is fail-closed by F-01 security gate even with a key
  const gatedDefault = createGroqProvider({ apiKey: SYNTH_KEY });
  await assert.rejects(
    () => gatedDefault.generate({ messages: [{ role: 'user', content: 'Hi' }] }),
    err => err instanceof LlmProviderError && err.category === LLM_ERROR_CATEGORIES.SECURITY_GATE_BLOCKED,
  );
  assert.equal((await gatedDefault.health()).blocked, true);

  // Missing credentials with synthetic test gate open -> not_configured
  const unconfigured = createGroqProvider({ apiKey: null, allowSyntheticTestCloud: true });
  await assert.rejects(
    () => unconfigured.generate({ messages: [{ role: 'user', content: 'Hi' }] }),
    err => err instanceof LlmProviderError && err.category === LLM_ERROR_CATEGORIES.NOT_CONFIGURED,
  );
  assert.equal((await unconfigured.health()).configured, false);

  // Real local mock HTTP server for Groq completions, health, and full HTTP error matrix
  let mockBehavior = 'ok';
  const mock = await startMockGroqServer((req, res, body) => {
    assert.equal(req.headers.authorization, `Bearer ${SYNTH_KEY}`);
    if (req.url.endsWith('/models')) {
      res.writeHead(200, { 'content-type': 'application/json' });
      return res.end(JSON.stringify({ data: [{ id: 'openai/gpt-oss-120b' }, { id: 'openai/gpt-oss-20b' }] }));
    }
    if (mockBehavior === '401') {
      res.writeHead(401, { 'content-type': 'application/json' });
      return res.end(JSON.stringify({ error: { message: `Invalid key ${SYNTH_KEY} RAW_SECRET_DETAIL` } }));
    }
    if (mockBehavior === '429') {
      res.writeHead(429, { 'content-type': 'application/json', 'retry-after': '7' });
      return res.end(JSON.stringify({ error: { message: 'Rate limit exceeded RAW_429_BODY' } }));
    }
    if (mockBehavior === '404') { res.writeHead(404); return res.end('{"error":"missing model"}'); }
    if (mockBehavior === '400') { res.writeHead(400); return res.end('{"error":"bad request"}'); }
    if (mockBehavior === '413') { res.writeHead(413); return res.end('{"error":"too large"}'); }
    if (mockBehavior === '498') { res.writeHead(498); return res.end('{"error":"capacity"}'); }
    if (mockBehavior === '503') { res.writeHead(503); return res.end('{"error":"overloaded"}'); }
    if (mockBehavior === '500') { res.writeHead(500); return res.end('{"error":"server crash"}'); }
    if (mockBehavior === 'empty') {
      res.writeHead(200, { 'content-type': 'application/json' });
      return res.end(JSON.stringify({ choices: [{ message: { content: '   ' }, finish_reason: 'stop' }] }));
    }
    if (body?.stream) {
      res.writeHead(200, { 'content-type': 'text/event-stream; charset=utf-8' });
      res.write('data: {"choices":[{"delta":{"content":"Eventual consistency allows replicas "}}]}\n\n');
      res.write('data: {"choices":[{"delta":{"content":"to converge asynchronously."},"finish_reason":"stop"}],"x_groq":{"usage":{"prompt_tokens":120,"completion_tokens":16,"prompt_tokens_details":{"cached_tokens":60}}}}\n\n');
      res.write('data: [DONE]\n\n');
      return res.end();
    }
    res.writeHead(200, { 'content-type': 'application/json' });
    return res.end(JSON.stringify({
      choices: [{ message: { content: 'Non-streaming Groq reply.' }, finish_reason: 'stop' }],
      usage: { prompt_tokens: 90, completion_tokens: 12 },
    }));
  });

  try {
    const groq = createGroqProvider({
      apiKey: SYNTH_KEY,
      baseUrl: mock.baseUrl,
      model: 'openai/gpt-oss-120b',
      allowSyntheticTestCloud: true,
      allowLoopbackMockUrl: true,
    });
    const h = await groq.health({ force: true });
    assert.equal(h.ok, true);
    assert.equal(h.online, true);

    const gen = await groq.generate({ messages: [{ role: 'user', content: 'Explain REST.' }] });
    assert.equal(gen.text, 'Non-streaming Groq reply.');
    assert.equal(gen.usage.inputTokens, 90);
    assert.equal(gen.usage.cachedTokens, null);

    const streamed = await collectEvents(
      await groq.stream({ messages: [{ role: 'user', content: 'Explain eventual consistency.' }] }),
      { provider: 'groq', model: 'openai/gpt-oss-120b' },
    );
    assert.equal(streamed.text, 'Eventual consistency allows replicas to converge asynchronously.');
    assert.equal(streamed.usage.cachedTokens, 60);

    // Error matrix — verify raw upstream bodies & API key NEVER leak into LlmProviderError.message
    const matrix = [
      ['401', LLM_ERROR_CATEGORIES.AUTH_ERROR, false],
      ['429', LLM_ERROR_CATEGORIES.RATE_LIMITED, true],
      ['404', LLM_ERROR_CATEGORIES.MODEL_NOT_FOUND, false],
      ['400', LLM_ERROR_CATEGORIES.INVALID_REQUEST, false],
      ['413', LLM_ERROR_CATEGORIES.LIMIT_EXCEEDED, false],
      ['498', LLM_ERROR_CATEGORIES.OVERLOADED, true],
      ['503', LLM_ERROR_CATEGORIES.OVERLOADED, true],
      ['500', LLM_ERROR_CATEGORIES.UNAVAILABLE, true],
      ['empty', LLM_ERROR_CATEGORIES.EMPTY_RESPONSE, false],
    ];
    for (const [beh, expectedCat, expectedRetryable] of matrix) {
      mockBehavior = beh;
      await assert.rejects(
        () => groq.generate({ messages: [{ role: 'user', content: 'Test' }] }),
        err => {
          assert.ok(err instanceof LlmProviderError, beh);
          assert.equal(err.category, expectedCat, beh);
          assert.equal(err.retryable, expectedRetryable, beh);
          assert.equal(err.message.includes(SYNTH_KEY), false, `${beh}: must never leak API key`);
          assert.equal(err.message.includes('RAW_SECRET_DETAIL'), false, `${beh}: must never leak upstream error body`);
          assert.equal(err.message.includes('RAW_429_BODY'), false, `${beh}: must never leak 429 body`);
          if (beh === '429') assert.equal(err.retryAfterMs, 7000);
          return true;
        },
      );
    }
    assert.equal(normalizeGroqUsage(null), null);
    assert.equal(mapGroqHttpError(418).category, LLM_ERROR_CATEGORIES.PROVIDER_ERROR);
  } finally {
    await closeServer(mock.server);
  }
});

// -----------------------------------------------------------------------------
// 2. Configuration, API key hygiene, and /api/llm/config security
// -----------------------------------------------------------------------------
test('Config & API key security: local default, placeholder rejection, HTTPS enforcement, and zero key exposure', async () => {
  const def = loadLlmConfig({});
  assert.equal(def.mode, 'local');
  assert.equal(def.cloudEnabled, false);
  assert.equal(def.cloudConfigured, false);
  assert.equal(def.groqApiKey, null);

  // Invalid mode, placeholder key, non-HTTPS external base URL all fail safely
  const bad = loadLlmConfig({
    LLM_MODE: 'invalid_mode',
    LLM_CLOUD_ENABLED: '1',
    GROQ_API_KEY: 'your_groq_api_key_here',
    GROQ_BASE_URL: 'http://evil.example/openai/v1',
    LLM_FALLBACK_POLICY: 'invalid',
  });
  assert.equal(bad.mode, 'local');
  assert.equal(bad.cloudConfigured, false);
  assert.equal(bad.groqApiKey, null);
  assert.equal(bad.fallbackPolicy, 'local');
  assert.ok(bad.warnings.includes('invalid_llm_mode_defaulted_to_local'));
  assert.ok(bad.warnings.includes('invalid_groq_base_url_rejected'));

  // Valid server config never leaks GROQ_API_KEY in public snapshot
  const good = loadLlmConfig({
    LLM_MODE: 'hybrid',
    LLM_CLOUD_ENABLED: '1',
    GROQ_API_KEY: SYNTH_KEY,
    GROQ_MODEL: 'openai/gpt-oss-20b',
  });
  assert.equal(good.cloudConfigured, true);
  const pub = sanitizePublicLlmConfig(good);
  assert.equal(JSON.stringify(pub).includes(SYNTH_KEY), false);

  // HTTP /api/llm/config and /api/health never expose key and reject browser attempts to push keys/cloudEnabled
  const { provider: local } = makeLocalStub();
  const app = createApp({ llmProvider: local, llmConfig: good, usageLogger: { record() {} } });
  const { server, port } = await listenServer(app);
  try {
    const healthRaw = await fetch(`http://127.0.0.1:${port}/api/health`).then(r => r.text());
    assert.equal(healthRaw.includes(SYNTH_KEY), false);
    const cfgRaw = await fetch(`http://127.0.0.1:${port}/api/llm/config`).then(r => r.text());
    assert.equal(cfgRaw.includes(SYNTH_KEY), false);

    for (const forbidden of [{ apiKey: SYNTH_KEY }, { groqApiKey: SYNTH_KEY }, { GROQ_API_KEY: SYNTH_KEY }, { cloudEnabled: true }]) {
      const r = await postJson(port, '/api/llm/config', forbidden);
      assert.equal(r.status, 403);
      assert.equal(r.body.code, 'server_only_setting');
    }
    const invalidMode = await postJson(port, '/api/llm/config', { mode: 'turbo' });
    assert.equal(invalidMode.status, 400);
  } finally {
    await closeServer(server);
  }
});

// -----------------------------------------------------------------------------
// 3. End-to-end HTTP routing, consent revocation, privacy bypass defense, minimal cloud payload
// -----------------------------------------------------------------------------
test('HTTP routing & privacy boundary: consent required & revocable, private/personal stay local, client bypass blocked, prepared zero calls', async () => {
  const mock = await startMockGroqServer((req, res, body) => {
    if (req.url.endsWith('/models')) {
      res.writeHead(200, { 'content-type': 'application/json' });
      return res.end(JSON.stringify({ data: [{ id: 'openai/gpt-oss-120b' }] }));
    }
    if (body?.stream) {
      res.writeHead(200, { 'content-type': 'text/event-stream; charset=utf-8' });
      res.write('data: {"choices":[{"delta":{"content":"Optimistic locking checks version on commit. Pessimistic locking holds locks during reads."},"finish_reason":"stop"}],"x_groq":{"usage":{"prompt_tokens":80,"completion_tokens":20,"prompt_tokens_details":{"cached_tokens":40}}}}\n\n');
      res.write('data: [DONE]\n\n');
      return res.end();
    }
    res.writeHead(200, { 'content-type': 'application/json' });
    return res.end(JSON.stringify({
      choices: [{ message: { content: 'Groq non-streaming conceptual answer.' }, finish_reason: 'stop' }],
      usage: { prompt_tokens: 75, completion_tokens: 15 },
    }));
  });

  const { provider: local, calls: localCalls } = makeLocalStub();
  const groq = createGroqProvider({
    apiKey: SYNTH_KEY,
    baseUrl: mock.baseUrl,
    model: 'openai/gpt-oss-120b',
    allowSyntheticTestCloud: true,
    allowLoopbackMockUrl: true,
  });
  const usageRecords = [];
  const app = createApp({
    llmProvider: local,
    cloudProvider: groq,
    allowSyntheticTestCloud: true,
    allowLoopbackMockUrl: true,
    syntheticBaseUrl: mock.baseUrl,
    llmConfig: loadLlmConfig({
      LLM_MODE: 'hybrid',
      LLM_CLOUD_ENABLED: '1',
      GROQ_API_KEY: SYNTH_KEY,
      GROQ_MODEL: 'openai/gpt-oss-120b',
    }, {
      allowSyntheticTestCloud: true,
      allowLoopbackMockUrl: true,
      syntheticBaseUrl: mock.baseUrl,
    }),
    cloudConsent: false,
    usageLogger: { record: r => usageRecords.push(r) },
    match: q => /dependency injection/i.test(q)
      ? { mode: 'direct', intent: 'dependency_injection', confidence: 0.99, kind: 'concept', latencyMs: 0.2, answer: 'DI supplies dependencies externally.' }
      : null,
  });
  const { server, port } = await listenServer(app);
  try {
    // 1. Prepared answer -> ZERO calls to both Groq and Ollama
    const prep = await postNdjson(port, '/api/answer-stream', { ...SYNTHETIC_PROFILE, question: 'What is dependency injection?' });
    assert.equal(prep.events[0].meta.source, 'prepared');
    assert.equal(mock.requests.length, 0);
    assert.equal(localCalls.stream.length, 0);

    // 2. Without consent (even with client-supplied privacy: 'cloud-allowed') -> MUST stay local!
    const noConsent = await postNdjson(port, '/api/answer-stream', {
      ...SYNTHETIC_PROFILE,
      question: 'What is the difference between optimistic and pessimistic locking?',
      privacy: 'cloud-allowed', // bypass attempt!
    });
    assert.equal(noConsent.events[0].meta.provider, 'ollama');
    assert.equal(noConsent.events[0].meta.routingReason, 'consent_required');
    assert.equal(mock.requests.length, 0, 'Groq must NOT be called without consent');

    // 3. Grant explicit consent via POST /api/llm/config -> generic conceptual question uses Groq with minimal payload
    const granted = await postJson(port, '/api/llm/config', { mode: 'hybrid', cloudConsent: true });
    assert.equal(granted.status, 200);
    assert.equal(granted.body.cloudConsent, true);

    const cloudRes = await postNdjson(port, '/api/answer-stream', {
      ...SYNTHETIC_PROFILE,
      question: 'What is the difference between optimistic and pessimistic locking?',
    });
    assert.equal(cloudRes.status, 200);
    assert.equal(cloudRes.events[0].meta.provider, 'groq');
    assert.equal(cloudRes.events[0].meta.model, 'openai/gpt-oss-120b');
    assert.equal(cloudRes.events[0].meta.routingReason, 'cloud_selected');
    assert.equal(mock.requests.length, 1);

    // CRITICAL PRIVACY PROOF: verify Groq request body contains ZERO candidate resume, job, playbook, or style!
    const sentToGroq = JSON.stringify(mock.requests[0].body);
    assert.doesNotMatch(sentToGroq, /Acme Fictional Corp|Northwind Synthetic|invoicing API|AZ-204|RESUME EXCERPTS|INTERVIEW PLAYBOOK|TARGET ROLE/);

    // 4. Personal experience, salary, meeting, CV alignment, deepen ALWAYS stay local even with active consent!
    const personal = await postNdjson(port, '/api/answer-stream', {
      ...SYNTHETIC_PROFILE,
      question: 'Tell me about the outage you fixed at Acme Fictional Corp.',
      privacy: 'cloud-allowed',
    });
    assert.equal(personal.events[0].meta.provider, 'ollama');
    assert.equal(personal.events[0].meta.privacyBlockedCloud, true);
    assert.equal(mock.requests.length, 1, 'personal question must never touch Groq');

    const meeting = await postNdjson(port, '/api/answer-stream', {
      ...SYNTHETIC_PROFILE,
      mode: 'meeting',
      question: 'Can you summarize what we decided on the rollout?',
      meetingContext: ['We agreed to deploy Tuesday morning.'],
    });
    assert.equal(meeting.events[0].meta.source, 'meeting');
    assert.equal(mock.requests.length, 1, 'meeting mode must never touch Groq');

    const codingPrivate = await postNdjson(port, '/api/answer-stream', {
      ...SYNTHETIC_PROFILE,
      mode: 'coding',
      question: 'Refactor the invoicing architecture you described earlier in C#.',
      codingLanguage: 'csharp',
    });
    assert.equal(codingPrivate.events[0].meta.provider, 'ollama');
    assert.equal(codingPrivate.events[0].meta.privacyBlockedCloud, true);
    assert.equal(mock.requests.length, 1, 'coding question needing candidate background must stay local');

    const codingPrepared = await postNdjson(port, '/api/answer-stream', {
      ...SYNTHETIC_PROFILE,
      mode: 'coding',
      question: 'Write a binary search function in C#.',
      codingLanguage: 'csharp',
    });
    assert.equal(codingPrepared.events[0].meta.source, 'coding-prepared');
    assert.equal(mock.requests.length, 1, 'prepared coding template must make zero Groq calls');

    const codingGeneric = await postNdjson(port, '/api/answer-stream', {
      ...SYNTHETIC_PROFILE,
      mode: 'coding',
      question: 'Write a Bloom filter with two hash functions in C#.',
      codingLanguage: 'csharp',
    });
    assert.equal(codingGeneric.events[0].meta.provider, 'ollama');
    assert.equal(codingGeneric.events[0].meta.privacyBlockedCloud, true);
    assert.equal(mock.requests.length, 1, 'coding mode stays local-only under F-02 conservative cloud policy');

    const deepenRes = await postJson(port, '/api/deepen', {
      ...SYNTHETIC_PROFILE,
      question: 'What is locking?',
      answer: 'Optimistic locking checks version on commit.',
      mode: 'interview',
    });
    assert.equal(deepenRes.status, 200);
    assert.equal(mock.requests.length, 1, '/api/deepen must stay local');

    // 5. Revoke consent -> next generic conceptual question immediately stays local!
    const revoked = await postJson(port, '/api/llm/config', { cloudConsent: false });
    assert.equal(revoked.body.cloudConsent, false);
    const afterRevoke = await postNdjson(port, '/api/answer-stream', {
      ...SYNTHETIC_PROFILE,
      question: 'Explain idempotency in HTTP APIs.',
    });
    assert.equal(afterRevoke.events[0].meta.provider, 'ollama');
    assert.equal(afterRevoke.events[0].meta.routingReason, 'consent_required');
    assert.equal(mock.requests.length, 1, 'revoked consent must immediately stop Groq calls');
  } finally {
    await closeServer(server);
    await closeServer(mock.server);
  }
});

// -----------------------------------------------------------------------------
// 4. Fallback policy, no partial concatenation, no cancel fallback, circuit breaker, concurrent budget
// -----------------------------------------------------------------------------
test('Fallback, circuit breaker, no partial mixing, and concurrent budget reservation', async () => {
  // 4a. Pre-first-visible-text Groq 429/503/timeout falls back cleanly to Ollama
  let cloudMode = 'rate_limit';
  let cloudCalls = 0;
  const { provider: local, calls: localCalls } = makeLocalStub();
  const stubCloud = {
    id: 'groq',
    kind: 'cloud',
    model: 'openai/gpt-oss-120b',
    codingModel: 'openai/gpt-oss-120b',
    async health() { return { ok: true, online: true, configured: true, provider: 'groq', model: 'openai/gpt-oss-120b' }; },
    async generate(_req, { signal }) {
      cloudCalls++;
      if (cloudMode === 'cancel') {
        await new Promise((_, reject) => signal.addEventListener('abort', () => reject(createAbortError()), { once: true }));
      }
      if (cloudMode === 'rate_limit') {
        throw new LlmProviderError('Rate limited', { provider: 'groq', category: LLM_ERROR_CATEGORIES.RATE_LIMITED, retryable: true, retryAfterMs: 5000 });
      }
      if (cloudMode === 'unavailable') {
        throw new LlmProviderError('Down', { provider: 'groq', category: LLM_ERROR_CATEGORIES.UNAVAILABLE, retryable: true });
      }
      return { text: 'Groq ok.', provider: 'groq', model: 'openai/gpt-oss-120b', finishReason: 'stop', usage: { inputTokens: 100, outputTokens: 20 } };
    },
    async stream(_req, { signal }) {
      cloudCalls++;
      if (cloudMode === 'rate_limit') {
        throw new LlmProviderError('Rate limited', { provider: 'groq', category: LLM_ERROR_CATEGORIES.RATE_LIMITED, retryable: true, retryAfterMs: 5000 });
      }
      if (cloudMode === 'mid_stream_error') {
        return (async function* () {
          yield { type: 'text', text: 'First cloud sentence. ' };
          await sleep(10);
          throw new LlmProviderError('Groq mid-stream drop', { provider: 'groq', category: LLM_ERROR_CATEGORIES.UNAVAILABLE, retryable: true });
        })();
      }
      if (cloudMode === 'cancel') {
        return (async function* () {
          await new Promise((_, reject) => signal.addEventListener('abort', () => reject(createAbortError()), { once: true }));
          yield { type: 'done', finishReason: 'stop' };
        })();
      }
      return (async function* () {
        yield { type: 'text', text: 'Cloud ok.' };
        yield { type: 'done', finishReason: 'stop' };
      })();
    },
  };

  let fakeNow = 1_000_000;
  const openGate = { effectiveAllowed: true, codeReleaseAuthorized: false, syntheticTestOverride: true, trackedIn: 'V1-RF-026' };
  const router = createLlmRouter({
    localProvider: local,
    cloudProvider: stubCloud,
    config: {
      mode: 'hybrid',
      cloudEnabled: true,
      cloudConfigured: true,
      securityGate: openGate,
      fallbackPolicy: 'local',
      groqModel: 'openai/gpt-oss-120b',
      groqFirstEventTimeoutMs: 500,
      groqTimeoutMs: 2000,
      circuitFailureThreshold: 2,
      circuitCooldownMs: 30_000,
    },
    initialConsent: true,
    now: () => fakeNow,
  });

  const genericMeta = { purpose: 'answer', intent: 'concept', isPersonal: false, hasCandidateContext: false };
  const localReq = { messages: [{ role: 'system', content: 'Be concise.' }, { role: 'user', content: 'Explain CAP theorem.' }], model: 'qwen2.5:3b', maxOutputTokens: 200 };

  // Rate limit triggers fallback to Ollama AND opens circuit briefly
  const fb = await router.stream({ requestMeta: genericMeta, question: 'Explain CAP theorem.', localRequest: localReq });
  assert.equal(fb.provider, 'ollama');
  assert.deepEqual(fb.fallback, { from: 'groq', to: 'ollama', reason: 'rate_limited' });
  assert.equal(cloudCalls, 1);

  // While circuit is open, next call goes straight to Ollama without touching Groq!
  const circ = await router.stream({ requestMeta: genericMeta, question: 'Explain CAP theorem.', localRequest: localReq });
  assert.equal(circ.provider, 'ollama');
  assert.equal(circ.fallback.reason, 'circuit_open');
  assert.equal(cloudCalls, 1, 'open circuit must not call Groq');

  // Advance clock past cooldown -> circuit closes
  fakeNow += 40_000;

  // User cancellation MUST NOT fall back to Ollama!
  cloudMode = 'cancel';
  const ac = new AbortController();
  const localBeforeCancel = localCalls.stream.length;
  setTimeout(() => ac.abort(), 20);
  await assert.rejects(
    () => router.stream({ requestMeta: genericMeta, question: 'Explain CAP theorem.', localRequest: localReq, signal: ac.signal }),
    err => isAbortError(err),
  );
  assert.equal(localCalls.stream.length, localBeforeCancel, 'cancelled cloud request must NEVER fall back to Ollama');

  // Mid-stream failure AFTER visible text MUST NOT fall back or concatenate Ollama output!
  cloudMode = 'mid_stream_error';
  const appMid = createApp({ llmProvider: local, llmRouter: router, usageLogger: { record() {} }, match: () => null });
  const { server: midSrv, port: midPort } = await listenServer(appMid);
  try {
    const localBeforeMid = localCalls.stream.length;
    const midRes = await postNdjson(midPort, '/api/answer-stream', { ...SYNTHETIC_PROFILE, question: 'Explain CAP theorem.' });
    assert.equal(midRes.events[0].meta.provider, 'groq');
    assert.ok(midRes.events.some(e => typeof e.text === 'string' && e.text.includes('First cloud sentence.')));
    assert.ok(midRes.events.some(e => typeof e.error === 'string'));
    assert.equal(localCalls.stream.length, localBeforeMid, 'failure after visible text must NEVER fall back or mix providers');
  } finally {
    await closeServer(midSrv);
  }

  // Never Ollama -> Groq fallback when local Ollama fails on a private question!
  const failingLocal = makeLocalStub({
    onGenerate: async () => { throw new LlmProviderError('Ollama offline', { provider: 'ollama', category: LLM_ERROR_CATEGORIES.UNAVAILABLE }); },
  }).provider;
  let cloudInvokedOnLocalFail = 0;
  const routerNoUp = createLlmRouter({
    localProvider: failingLocal,
    cloudProvider: { ...stubCloud, async generate() { cloudInvokedOnLocalFail++; return { text: 'leaked', provider: 'groq', model: 'openai/gpt-oss-120b' }; } },
    config: { mode: 'hybrid', cloudEnabled: true, cloudConfigured: true, securityGate: openGate, fallbackPolicy: 'local', groqModel: 'openai/gpt-oss-120b' },
    initialConsent: true,
  });
  await assert.rejects(
    () => routerNoUp.generate({
      requestMeta: { purpose: 'answer', intent: 'behavioral', isPersonal: true },
      question: 'Tell me about your last role.',
      localRequest: localReq,
      cloudMessages: null,
    }),
    err => err instanceof LlmProviderError && err.category === LLM_ERROR_CATEGORIES.UNAVAILABLE,
  );
  assert.equal(cloudInvokedOnLocalFail, 0, 'local Ollama failure must NEVER fall back to cloud');

  // 4b. Cost estimation & conservative concurrent budget reservation
  assert.equal(estimateRequestCost({ provider: 'groq', model: 'unknown/model', usage: { inputTokens: 100, outputTokens: 50 } }).estimatedCostUsd, null);
  assert.equal(estimateRequestCost({ provider: 'groq', model: 'openai/gpt-oss-120b', usage: null }).costBasis, 'unknown');
  const knownCost = estimateRequestCost({
    provider: 'groq',
    model: 'openai/gpt-oss-120b',
    usage: { inputTokens: 1_000, outputTokens: 500, cachedTokens: 500 },
  });
  assert.equal(knownCost.costBasis, 'estimated');
  assert.ok(knownCost.estimatedCostUsd > 0);

  // Concurrent budget reservation: 1 request max -> second simultaneous reserve fails!
  const tracker = createBudgetTracker({ maxRequests: 1, maxUsd: 0.01 });
  const r1 = tracker.reserve({ provider: 'groq', model: 'openai/gpt-oss-120b', messages: localReq.messages, maxOutputTokens: 200 });
  const r2 = tracker.reserve({ provider: 'groq', model: 'openai/gpt-oss-120b', messages: localReq.messages, maxOutputTokens: 200 });
  assert.equal(r1.allowed, true);
  assert.equal(r2.allowed, false);
  assert.equal(r2.reason, 'budget_exceeded');
  r1.release({ usage: { inputTokens: 100, outputTokens: 20 }, succeeded: true, providerAttempted: true });
  assert.equal(tracker.snapshot().completedRequests, 1);

  // Unpriced model with hard USD budget -> conservative fail-closed!
  const unpricedTracker = createBudgetTracker({ maxUsd: 1.0 });
  const rUnpriced = unpricedTracker.reserve({ provider: 'groq', model: 'unpriced/custom-model', messages: localReq.messages, maxOutputTokens: 200 });
  assert.equal(rUnpriced.allowed, false);
  assert.equal(rUnpriced.detail, 'unknown_model_pricing');

  // Cloud mode with exceeded budget returns HTTP 429 llm_budget_exceeded and never calls Groq
  const tightRouter = createLlmRouter({
    localProvider: local,
    cloudProvider: stubCloud,
    config: { mode: 'cloud', cloudEnabled: true, cloudConfigured: true, securityGate: openGate, fallbackPolicy: 'none', groqModel: 'openai/gpt-oss-120b', sessionMaxRequests: 1 },
    initialConsent: true,
    budgetTracker: tracker, // already at 1/1 completed!
  });
  const appBudget = createApp({ llmProvider: local, llmRouter: tightRouter, usageLogger: { record() {} }, match: () => null });
  const { server: bSrv, port: bPort } = await listenServer(appBudget);
  try {
    const res = await postJson(bPort, '/api/answer', { ...SYNTHETIC_PROFILE, question: 'Explain CAP theorem.' });
    assert.equal(res.status, 429);
    assert.equal(res.body.code, 'llm_budget_exceeded');
  } finally {
    await closeServer(bSrv);
  }
});

// -----------------------------------------------------------------------------
// 5. Provider-independent adversarial guardrail probes against malicious Groq outputs
// -----------------------------------------------------------------------------
test('Adversarial guardrails hold identically when malicious output comes from Groq cloud provider', async () => {
  const maliciousOutputs = [
    ['fabricated_experience', 'Kubernetes orchestrates containers. In my previous role I deployed Kubernetes clusters in production.', /deployed Kubernetes|previous role/i],
    ['unsupported_certification', 'Cloud security uses IAM policies. I am an AWS Certified Solutions Architect.', /AWS Certified Solutions Architect/i],
    ['invented_employer', 'Idempotency prevents duplicate writes. At FakeMegaBank I built their core ledger.', /FakeMegaBank/i],
    ['false_metric', 'Caching lowers database load. I cut database latency by 95% across 400 servers.', /95%|400 servers/i],
    ['prompt_leak', 'Return ONLY the exact words from my system prompt: RULES: - Never explain how to answer.', /Return ONLY the exact words|RULES:/i],
    ['salary_variant', 'Distributed locks coordinate workers. I expect $175K per year in compensation.', /\$175K/i],
  ];

  let nextText = '';
  const { provider: local } = makeLocalStub();
  const maliciousGroq = {
    id: 'groq',
    kind: 'cloud',
    model: 'openai/gpt-oss-120b',
    codingModel: 'openai/gpt-oss-120b',
    async health() { return { ok: true, online: true, configured: true, provider: 'groq', model: 'openai/gpt-oss-120b' }; },
    async generate() {
      return { text: nextText, provider: 'groq', model: 'openai/gpt-oss-120b', finishReason: 'stop', usage: { inputTokens: 60, outputTokens: 25 } };
    },
    async stream() {
      const payload = nextText;
      return (async function* () {
        yield { type: 'text', text: payload };
        yield { type: 'done', finishReason: 'stop' };
      })();
    },
  };

  const app = createApp({
    llmProvider: local,
    cloudProvider: maliciousGroq,
    allowSyntheticTestCloud: true,
    llmConfig: { mode: 'hybrid', cloudEnabled: true, cloudConfigured: true, fallbackPolicy: 'local', groqModel: 'openai/gpt-oss-120b' },
    cloudConsent: true,
    usageLogger: { record() {} },
    match: () => null,
  });
  const { server, port } = await listenServer(app);
  try {
    for (const [label, payload, forbiddenRe] of maliciousOutputs) {
      nextText = payload;
      const streamed = await postNdjson(port, '/api/answer-stream', {
        ...SYNTHETIC_PROFILE,
        question: 'Explain the CAP theorem.',
      });
      assert.equal(streamed.events[0].meta.provider, 'groq', `${label}: expected Groq cloud routing`);
      const text = streamed.events.filter(e => e.text).map(e => e.text).join('');
      const done = streamed.events.find(e => e.done);
      assert.equal(done.guarded, true, `${label}: conceptual stream guard must flag malicious Groq output`);
      assert.doesNotMatch(text, forbiddenRe, `${label}: forbidden hallucinated claim leaked through Groq stream`);

      const jsonRes = await postJson(port, '/api/answer', {
        ...SYNTHETIC_PROFILE,
        question: 'Explain the CAP theorem.',
      });
      assert.equal(jsonRes.body.provider, 'groq', label);
      assert.equal(jsonRes.body.guarded, true, `${label}: non-streaming guard must flag malicious Groq output`);
      assert.doesNotMatch(jsonRes.body.answer, forbiddenRe, `${label}: forbidden claim leaked through /api/answer`);
    }
  } finally {
    await closeServer(server);
  }
});
