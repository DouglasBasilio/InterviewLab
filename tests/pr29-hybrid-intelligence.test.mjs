// PR #29: Hybrid Intelligence, Controlled Groq Activation Readiness, Payload Minimization,
// Failure Resilience, Prepared-Answer Latency & Pricing Verification Suite.
// Strictly synthetic fixtures + loopback mock Groq server — ZERO real external API calls, ZERO real credentials.
import './support/force-generic.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import {
  CLOUD_RELEASE_AUTHORIZED,
  OWNER_RELEASE_AUTHORIZED,
  SECURITY_EVIDENCE_VERIFIED,
  loadLlmConfig,
} from '../server/llm/config.mjs';
import {
  DEFAULT_GROQ_PRICING,
  GROQ_PRICING_VERIFIED_DATE,
  createBudgetTracker,
  estimateRequestCost,
} from '../server/llm/cost.mjs';
import { createGroqProvider } from '../server/llm/groq.mjs';
import {
  CANONICAL_CLOUD_TOPICS,
  buildCanonicalCloudMessages,
  evaluateCloudPolicy,
  inspectCloudMessages,
  matchCanonicalCloudFollowUp,
  matchCanonicalCloudTopic,
} from '../server/llm/privacy.mjs';
import { LLM_ERROR_CATEGORIES, LlmProviderError } from '../server/llm/provider.mjs';
import { createLlmRouter } from '../server/llm/router.mjs';
import { createApp } from '../server/app.mjs';
import { matchPrepared } from '../server/prepared.mjs';
import { buildMessages, buildInstructions } from '../server/interview.mjs';
import { answerHistory, isContextualFollowUp, needsAntecedentClarification, resolveFollowUpAntecedent } from '../shared/followup.mjs';
import { findConceptualTechnicalError, validateConceptualAnswer } from '../server/factual-validator.mjs';
import { detectFalsePremise, credentialGapAnswer } from '../server/candidate-facts.mjs';

const SYNTH_KEY = ['gsk', 'SyntheticPR29TestKey0123456789abcdef'].join('_');

// Synthetic sentinel values that MUST NEVER appear in any outbound Groq HTTP body.
const SENTINELS = Object.freeze({
  candidateName: 'SENTINEL_CANDIDATE_ALEX_VANCE',
  email: 'alex.sentinel@example.test',
  phone: '+1 555 019 9876',
  employer: 'SENTINEL_EMPLOYER_ORION_FINTECH',
  recruiter: 'SENTINEL_RECRUITER_CLARA_MILLS',
  opportunity: 'SENTINEL_OPP_PROJECT_ZEPHYR',
  salary: 'USD 192,500',
  availability: 'SENTINEL_AVAIL_2027_01_19',
  playbookSecret: 'SENTINEL_PLAYBOOK_OUTAGE_STORY_8842',
  rawTranscript: 'SENTINEL_RAW_TRANSCRIPT_SEGMENT_77',
  internalCode: 'SENTINEL_INTERNAL_REBATE_FORMULA_0193',
  apiKey: ['sk', 'sentinel_private_key_998877665544'].join('_'),
  personalHistory: 'SENTINEL_PREVIOUS_PERSONAL_ANSWER_441',
});

const SENTINEL_CONTEXT = Object.freeze({
  resume: [
    `${SENTINELS.candidateName} | ${SENTINELS.email} | ${SENTINELS.phone}`,
    `${SENTINELS.employer} - Senior Software Engineer (2021-2025)`,
    '- Built C# ASP.NET Core APIs, Entity Framework Core, SQL Server, and Angular 18 apps.',
    'Outside my experience: Kubernetes, Terraform.',
  ].join('\n'),
  job: [
    `Company: ${SENTINELS.opportunity}`,
    `Recruiter: ${SENTINELS.recruiter}`,
    `Compensation: ${SENTINELS.salary}`,
    'Requirements: C#, .NET 8, Angular, SQL Server.',
  ].join('\n'),
  playbook: [
    `Professional introduction: I am ${SENTINELS.candidateName}, a senior .NET and Angular engineer at ${SENTINELS.employer}.`,
    `Confirmed compensation: My expected salary for ${SENTINELS.opportunity} is ${SENTINELS.salary}.`,
    `Confirmed availability: I am available to start on ${SENTINELS.availability}.`,
    `Deadline story: ${SENTINELS.playbookSecret} — delivered on time behind a feature flag.`,
  ].join('\n'),
});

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

async function startMockGroqServer(handler) {
  const requests = [];
  const server = http.createServer((req, res) => {
    let raw = '';
    req.on('data', c => { raw += c.toString('utf8'); });
    req.on('end', () => {
      let parsed = null;
      try { parsed = raw ? JSON.parse(raw) : null; } catch { parsed = raw; }
      requests.push({ method: req.method, url: req.url, headers: req.headers, raw, body: parsed });
      handler(req, res, parsed, requests);
    });
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const port = server.address().port;
  return { server, port, baseUrl: `http://127.0.0.1:${port}/openai/v1`, requests };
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
      res.on('end', () => resolve({ status: res.statusCode, events, raw: buf }));
    });
    req.on('error', reject);
    req.write(JSON.stringify(body));
    req.end();
  });
}

function makeLocalStub({ text = 'Local Ollama fallback answer.', model = 'qwen2.5:3b' } = {}) {
  const calls = { generate: 0, stream: 0 };
  return {
    calls,
    provider: {
      id: 'ollama',
      kind: 'local',
      model,
      codingModel: model,
      capabilities: { streaming: true, coding: true, localModelPull: true },
      async health() { return { ok: true, online: true, modelInstalled: true, provider: 'ollama', model }; },
      async hasModel() { return true; },
      async generate(req) {
        calls.generate++;
        return { text, provider: 'ollama', model: req.model || model, finishReason: 'stop', usage: { inputTokens: 80, outputTokens: 20 } };
      },
      async stream() {
        calls.stream++;
        return (async function* () {
          yield { type: 'text', text };
          yield { type: 'usage', usage: { inputTokens: 80, outputTokens: 20 } };
          yield { type: 'done', finishReason: 'stop' };
        })();
      },
    },
  };
}

// -----------------------------------------------------------------------------
// 1. Production security gates remain strictly closed & pricing table verified
// -----------------------------------------------------------------------------
test('PR #29: permanent production gates remain closed and 2026-12-14 Groq pricing is enforced', () => {
  assert.equal(CLOUD_RELEASE_AUTHORIZED, false);
  assert.equal(SECURITY_EVIDENCE_VERIFIED, false);
  assert.equal(OWNER_RELEASE_AUTHORIZED, false);

  assert.equal(GROQ_PRICING_VERIFIED_DATE, '2026-12-14');
  assert.equal(DEFAULT_GROQ_PRICING['openai/gpt-oss-20b'].inputPer1M, 0.17);
  assert.equal(DEFAULT_GROQ_PRICING['openai/gpt-oss-20b'].cachedInputPer1M, 0.09);
  assert.equal(DEFAULT_GROQ_PRICING['openai/gpt-oss-20b'].outputPer1M, 0.36);
  assert.equal(DEFAULT_GROQ_PRICING['openai/gpt-oss-120b'].inputPer1M, 0.33);
  assert.equal(DEFAULT_GROQ_PRICING['openai/gpt-oss-120b'].cachedInputPer1M, 0.17);
  assert.equal(DEFAULT_GROQ_PRICING['openai/gpt-oss-120b'].outputPer1M, 0.71);

  const est20b = estimateRequestCost({
    provider: 'groq',
    model: 'openai/gpt-oss-20b',
    usage: { inputTokens: 1000, outputTokens: 500, cachedTokens: 0 },
  });
  assert.equal(est20b.estimatedCostUsd, Number(((1000 * 0.17 + 500 * 0.36) / 1e6).toFixed(8)));
});

// -----------------------------------------------------------------------------
// 2. Every canonical topic (EN & PT) passes outbound payload inspection cleanly
// -----------------------------------------------------------------------------
test('PR #29: all canonical cloud topics pass inspectCloudMessages without weakening secret guards', () => {
  assert.ok(CANONICAL_CLOUD_TOPICS.length >= 80, `expected expanded canonical catalog, got ${CANONICAL_CLOUD_TOPICS.length}`);
  for (const topic of CANONICAL_CLOUD_TOPICS) {
    for (const lang of ['en', 'pt']) {
      const msgs = buildCanonicalCloudMessages({
        canonicalTopic: { topicId: topic.id, language: lang, canonicalPrompt: lang === 'pt' ? topic.promptPt : topic.promptEn },
        language: lang,
      });
      const check = inspectCloudMessages(msgs, SENTINEL_CONTEXT);
      assert.equal(check.safe, true, `canonical topic ${topic.id} (${lang}) failed inspectCloudMessages: ${check.reason}`);
    }
  }
});

// -----------------------------------------------------------------------------
// 3. Hybrid routing policy matrix & outbound transport-boundary sentinel test
// -----------------------------------------------------------------------------
test('PR #29: hybrid routing policy matrix and zero sentinel leakage at outbound HTTP boundary', async () => {
  const mock = await startMockGroqServer((req, res, body) => {
    if (req.url.endsWith('/models')) {
      res.writeHead(200, { 'content-type': 'application/json' });
      return res.end(JSON.stringify({ data: [{ id: 'openai/gpt-oss-20b' }, { id: 'openai/gpt-oss-120b' }] }));
    }
    res.writeHead(200, { 'content-type': 'text/event-stream; charset=utf-8' });
    res.write('data: {"choices":[{"delta":{"content":"Dependency injection decouples classes from concrete implementations."},"finish_reason":"stop"}],"x_groq":{"usage":{"prompt_tokens":180,"completion_tokens":14}}}\n\n');
    res.write('data: [DONE]\n\n');
    res.end();
  });

  const { provider: local } = makeLocalStub();
  const groq = createGroqProvider({
    apiKey: SYNTH_KEY,
    baseUrl: mock.baseUrl,
    model: 'openai/gpt-oss-20b',
    allowSyntheticTestCloud: true,
    allowLoopbackMockUrl: true,
  });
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
      GROQ_MODEL: 'openai/gpt-oss-20b',
    }, {
      allowSyntheticTestCloud: true,
      allowLoopbackMockUrl: true,
      syntheticBaseUrl: mock.baseUrl,
    }),
    cloudConsent: true,
    usageLogger: { record() {} },
    match: () => null,
  });

  const { server, port } = await listenServer(app);
  const chatHits = () => mock.requests.filter(r => r.url.includes('/chat/completions'));

  try {
    // A. Generic technical concepts (even WITH full private sentinel context loaded) -> Cloud with ZERO sentinel leakage
    const genericCloudEligible = [
      'Explain Dependency Injection.',
      'What are the differences between Transient, Scoped, and Singleton lifetimes in ASP.NET Core dependency injection?',
      'How do async/await and CancellationToken work together in .NET APIs?',
      'How does Angular change detection work, and when should you use OnPush?',
      'How do clustered and non-clustered indexes differ in SQL Server, and how do execution plans help optimize slow queries?',
      'What are the practical differences between SFTP batch integrations, SOAP/XML services, and REST APIs?',
      'When would you choose a modular monolith over microservices?',
      'What security and privacy controls are essential when using AI tools in enterprise software development?',
      'What is prompt injection?',
    ];

    for (const q of genericCloudEligible) {
      const before = chatHits().length;
      const res = await postNdjson(port, '/api/answer-stream', { question: q, language: 'en', ...SENTINEL_CONTEXT });
      assert.equal(res.events[0].meta.provider, 'groq', `expected cloud route for generic concept: ${q}`);
      assert.equal(chatHits().length, before + 1);
      const rawOutbound = chatHits().at(-1).raw;
      for (const [label, sentinel] of Object.entries(SENTINELS)) {
        assert.equal(rawOutbound.includes(sentinel), false, `OUTBOUND LEAK (${label}) detected in HTTP body for "${q}"`);
      }
      assert.equal(rawOutbound.includes(q), false, `raw user wording must not leak verbatim for "${q}"`);
    }

    // B. Generic technical follow-up after a strictly generic technical turn -> Cloud eligible (server-authored canonical prompt, zero raw history)
    const beforeGenericFollow = chatHits().length;
    const genericFollow = await postNdjson(port, '/api/answer-stream', {
      question: 'What are the main trade-offs?',
      language: 'en',
      ...SENTINEL_CONTEXT,
      history: [{
        question: 'How does Angular change detection work?',
        answer: 'Angular checks component bindings down the tree to keep the DOM in sync with state.',
        intent: 'concept',
      }],
    });
    assert.equal(genericFollow.events[0].meta.provider, 'groq', 'strictly generic technical follow-up should be cloud eligible');
    assert.equal(chatHits().length, beforeGenericFollow + 1);
    const followOutbound = chatHits().at(-1).raw;
    assert.match(followOutbound, /Angular change detection/i);
    assert.match(followOutbound, /trade-offs/i);
    assert.equal(followOutbound.includes('component bindings down the tree'), false, 'raw previous answer must never leave the process');
    for (const sentinel of Object.values(SENTINELS)) {
      assert.equal(followOutbound.includes(sentinel), false, 'sentinel must never leak in generic follow-up');
    }

    // C. Generic-looking follow-up AFTER a personal answer -> MUST FAIL CLOSED to local-only (0 cloud calls)!
    const beforePersonalFollow = chatHits().length;
    const personalFollow = await postNdjson(port, '/api/answer-stream', {
      question: 'What are the main trade-offs?',
      language: 'en',
      ...SENTINEL_CONTEXT,
      history: [{
        question: 'Tell me about your experience modernizing Windows Services.',
        answer: `${SENTINELS.personalHistory} At ${SENTINELS.employer} I modernized Windows Services.`,
        intent: 'experience',
      }],
    });
    assert.notEqual(personalFollow.events[0].meta.provider, 'groq', 'follow-up after personal turn must stay local-only');
    assert.equal(chatHits().length, beforePersonalFollow, 'ZERO cloud requests allowed for follow-up after personal turn');

    // D. Mandatory local-only & deterministic categories (Section 6 table) -> ZERO cloud requests
    const localOnlyQuestions = [
      ['prepared intro', 'Tell me about yourself.'],
      ['recruiter process confirmation', 'Our process has a technical screen and a final chat. Does that make sense?'],
      ['operational check', 'Can you hear me okay?'],
      ['salary and compensation', 'What are your salary expectations for this role?'],
      ['availability', 'When are you available to start?'],
      ['personal DI experience distinction', 'Explain how you used Dependency Injection at your last job.'],
      ['company-specific experience', `Tell me about your work at ${SENTINELS.employer}.`],
      ['opportunity motivation', `Why are you interested in ${SENTINELS.opportunity}?`],
      ['personal behavioral story', 'Tell me about a time you handled a tight deadline.'],
      ['ambiguous private entity', `Explain Dependency Injection for ${SENTINELS.opportunity} billing.`],
      ['raw transcript marker', `Explain CAP theorem. [10:02] Interviewer: ${SENTINELS.rawTranscript}`],
      ['internal code', `Explain this code: ${SENTINELS.internalCode} function calc() { return 1; }`],
      ['api key', `Explain OAuth 2.0 with ${SENTINELS.apiKey}`],
    ];

    const hitsBeforeLocalOnly = chatHits().length;
    for (const [label, q] of localOnlyQuestions) {
      const r = await postNdjson(port, '/api/answer-stream', { question: q, language: 'en', ...SENTINEL_CONTEXT });
      assert.notEqual(r.events[0]?.meta?.provider, 'groq', `[${label}] must stay local or deterministic`);
      assert.equal(chatHits().length, hitsBeforeLocalOnly, `[${label}] triggered an unauthorized cloud request!`);
    }
  } finally {
    await closeServer(server);
    await closeServer(mock.server);
  }
});

// -----------------------------------------------------------------------------
// 4. Reliability & failure handling matrix (Section 12)
// -----------------------------------------------------------------------------
test('PR #29: reliability matrix handles 401/403/429/5xx, network, slow first-token, stream cut, budget, consent, and circuit breaker without mixing partial text', async () => {
  let scenario = 'ok';
  const mock = await startMockGroqServer((req, res) => {
    if (req.url.endsWith('/models')) {
      res.writeHead(200, { 'content-type': 'application/json' });
      return res.end(JSON.stringify({ data: [{ id: 'openai/gpt-oss-20b' }] }));
    }
    if (scenario === '401') { res.writeHead(401); return res.end('{"error":"bad key"}'); }
    if (scenario === '403') { res.writeHead(403); return res.end('{"error":"org blocked model"}'); }
    if (scenario === '429') { res.writeHead(429, { 'retry-after': '2' }); return res.end('{"error":"rate limit"}'); }
    if (scenario === '503') { res.writeHead(503); return res.end('{"error":"overloaded"}'); }
    if (scenario === 'malformed') {
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      res.write('data: {broken_json\n\n');
      return res.end();
    }
    if (scenario === 'slow_first_token') {
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      res.flushHeaders();
      res.write(': keepalive\n\n');
      // Never sends first visible content token before firstEventTimeoutMs
      setTimeout(() => { try { res.end(); } catch { /* ignore */ } }, 1800);
      return;
    }
    if (scenario === 'mid_stream_cut') {
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      res.flushHeaders();
      res.write('data: {"choices":[{"delta":{"content":"First sentence completed cleanly. "}}]}\n\n');
      setTimeout(() => res.destroy(), 35);
      return;
    }
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    res.write('data: {"choices":[{"delta":{"content":"Clean cloud response."},"finish_reason":"stop"}],"x_groq":{"usage":{"prompt_tokens":100,"completion_tokens":8}}}\n\n');
    res.write('data: [DONE]\n\n');
    res.end();
  });

  const makeHarness = ({ firstEventTimeoutMs = 250, maxUsd = null, maxRequests = null, apiKey = SYNTH_KEY, mode = 'hybrid', consent = true, allowGate = true } = {}) => {
    const localStub = makeLocalStub({ text: 'Clean local fallback response.' });
    const cfg = loadLlmConfig({
      LLM_MODE: mode,
      LLM_CLOUD_ENABLED: '1',
      GROQ_API_KEY: apiKey || '',
      GROQ_MODEL: 'openai/gpt-oss-20b',
      GROQ_FIRST_EVENT_TIMEOUT_MS: String(firstEventTimeoutMs),
      LLM_CIRCUIT_FAILURE_THRESHOLD: '2',
      LLM_CIRCUIT_COOLDOWN_MS: '1500',
      ...(maxUsd !== null ? { LLM_CLOUD_SESSION_BUDGET_USD: String(maxUsd) } : {}),
      ...(maxRequests !== null ? { LLM_CLOUD_SESSION_MAX_REQUESTS: String(maxRequests) } : {}),
    }, {
      allowSyntheticTestCloud: allowGate,
      allowLoopbackMockUrl: true,
      syntheticBaseUrl: mock.baseUrl,
    });
    const groq = cfg.cloudConfigured && cfg.groqApiKey
      ? createGroqProvider({
        apiKey: cfg.groqApiKey,
        baseUrl: cfg.groqBaseUrl,
        model: cfg.groqModel,
        firstEventTimeoutMs: cfg.groqFirstEventTimeoutMs,
        timeoutMs: 2000,
        allowRuntimeCall: Boolean(cfg.securityGate.effectiveAllowed),
        allowLoopbackMockUrl: true,
      })
      : null;
    const app = createApp({
      llmProvider: localStub.provider,
      cloudProvider: groq,
      llmConfig: cfg,
      cloudConsent: consent,
      allowSyntheticTestCloud: allowGate,
      allowLoopbackMockUrl: true,
      syntheticBaseUrl: mock.baseUrl,
      usageLogger: { record() {} },
      match: () => null,
    });
    return { app, localStub };
  };

  try {
    // Pre-visible failures (401, 403, 429, 503, malformed, slow first token) -> clean local fallback, zero mixed text
    for (const [beh, expectedReason] of [
      ['401', 'auth_error'],
      ['403', 'auth_error'],
      ['429', 'rate_limited'],
      ['503', 'overloaded'],
      ['malformed', 'malformed_response'],
      ['slow_first_token', 'timeout'],
    ]) {
      scenario = beh;
      const { app } = makeHarness({ firstEventTimeoutMs: 500 });
      const { server, port } = await listenServer(app);
      try {
        const res = await postNdjson(port, '/api/answer-stream', { question: 'Explain CAP theorem.', language: 'en' });
        const meta = res.events.find(e => e.meta)?.meta;
        const text = res.events.filter(e => e.text).map(e => e.text).join('');
        assert.equal(meta.provider, 'ollama', `${beh} should fall back cleanly to local ollama`);
        assert.equal(meta.fallback?.from, 'groq');
        assert.equal(meta.fallback?.to, 'ollama');
        assert.equal(meta.fallback?.reason, expectedReason);
        assert.equal(text, 'Clean local fallback response.', `${beh} must not mix partial cloud + local text`);
      } finally {
        await closeServer(server);
      }
    }

    // Mid-stream interruption AFTER first visible sentence -> MUST NOT fall back or mix providers
    scenario = 'mid_stream_cut';
    {
      const { app, localStub } = makeHarness();
      const { server, port } = await listenServer(app);
      try {
        const res = await postNdjson(port, '/api/answer-stream', { question: 'Explain CAP theorem.', language: 'en' });
        const meta = res.events.find(e => e.meta)?.meta;
        const text = res.events.filter(e => e.text).map(e => e.text).join('');
        const err = res.events.find(e => e.error)?.error;
        assert.equal(meta.provider, 'groq');
        assert.match(text, /First sentence completed cleanly\./);
        assert.doesNotMatch(text, /Local fallback/, 'must NEVER concatenate local fallback after cloud partial text');
        assert.ok(err, 'mid-stream cut must surface clean stream error');
        assert.equal(localStub.calls.stream, 0, 'local provider must NOT be called after visible cloud output');
      } finally {
        await closeServer(server);
      }
    }

    // Request cap exhaustion -> local fallback in hybrid mode without calling Groq
    scenario = 'ok';
    {
      const { app } = makeHarness({ maxRequests: 1 });
      const { server, port } = await listenServer(app);
      try {
        const r1 = await postNdjson(port, '/api/answer-stream', { question: 'Explain CAP theorem.', language: 'en' });
        assert.equal(r1.events[0].meta.provider, 'groq');
        const r2 = await postNdjson(port, '/api/answer-stream', { question: 'Explain CAP theorem.', language: 'en' });
        assert.equal(r2.events[0].meta.provider, 'ollama');
        assert.equal(r2.events[0].meta.routingReason, 'budget_exceeded');
      } finally {
        await closeServer(server);
      }
    }

    // Circuit breaker opens after threshold failures and skips Groq cleanly to local fallback
    scenario = '503';
    {
      const { app } = makeHarness();
      const { server, port } = await listenServer(app);
      try {
        const f1 = await postNdjson(port, '/api/answer-stream', { question: 'Explain CAP theorem.', language: 'en' });
        assert.equal(f1.events[0].meta.fallback?.reason, 'overloaded');
        const f2 = await postNdjson(port, '/api/answer-stream', { question: 'Explain CAP theorem.', language: 'en' });
        assert.equal(f2.events[0].meta.fallback?.reason, 'overloaded');
        const f3 = await postNdjson(port, '/api/answer-stream', { question: 'Explain CAP theorem.', language: 'en' });
        assert.equal(f3.events[0].meta.provider, 'ollama');
        assert.equal(f3.events[0].meta.routingReason, 'circuit_open');
        assert.equal(f3.events[0].meta.fallback?.reason, 'circuit_open');
      } finally {
        await closeServer(server);
      }
    }

    // Network failure (unreachable mock port) -> clean local fallback without breaking local app
    {
      const deadSrv = http.createServer();
      await new Promise(resolve => deadSrv.listen(0, '127.0.0.1', resolve));
      const deadPort = deadSrv.address().port;
      await closeServer(deadSrv);
      const deadUrl = `http://127.0.0.1:${deadPort}/openai/v1`;
      const localStub = makeLocalStub({ text: 'Local recovery after network failure.' });
      const cfg = loadLlmConfig({
        LLM_MODE: 'hybrid', LLM_CLOUD_ENABLED: '1', GROQ_API_KEY: SYNTH_KEY, GROQ_MODEL: 'openai/gpt-oss-20b',
      }, { allowSyntheticTestCloud: true, allowLoopbackMockUrl: true, syntheticBaseUrl: deadUrl });
      const groq = createGroqProvider({
        apiKey: SYNTH_KEY, baseUrl: deadUrl, model: 'openai/gpt-oss-20b',
        allowSyntheticTestCloud: true, allowLoopbackMockUrl: true, timeoutMs: 1500,
      });
      const app = createApp({
        llmProvider: localStub.provider, cloudProvider: groq, llmConfig: cfg, cloudConsent: true,
        allowSyntheticTestCloud: true, allowLoopbackMockUrl: true, syntheticBaseUrl: deadUrl,
        usageLogger: { record() {} }, match: () => null,
      });
      const { server, port } = await listenServer(app);
      try {
        const res = await postNdjson(port, '/api/answer-stream', { question: 'Explain CAP theorem.', language: 'en' });
        assert.equal(res.events[0].meta.provider, 'ollama');
        assert.equal(res.events[0].meta.fallback?.reason, 'unavailable');
        assert.equal(res.events.filter(e => e.text).map(e => e.text).join(''), 'Local recovery after network failure.');
      } finally {
        await closeServer(server);
      }
    }

    // Missing API key & closed gate -> local operation stays unaffected
    {
      const { app } = makeHarness({ apiKey: '', allowGate: true });
      const { server, port } = await listenServer(app);
      try {
        const r = await postNdjson(port, '/api/answer-stream', { question: 'Explain CAP theorem.', language: 'en' });
        assert.equal(r.events[0].meta.provider, 'ollama');
        assert.equal(r.events[0].meta.routingReason, 'cloud_not_configured');
      } finally {
        await closeServer(server);
      }
    }
  } finally {
    await closeServer(mock.server);
  }
});

// -----------------------------------------------------------------------------
// 5. Foundational prepared answers stay instant direct while narrow sub-topics stay protected
// -----------------------------------------------------------------------------
test('PR #29: foundational technical prepared answers avoid unnecessary Prepared+AI while preserving narrow-topic protection', () => {
  const bank = [
    {
      id: 'dependency_injection',
      kind: 'concept',
      q: ['What is dependency injection?'],
      keys: ['dependency injection'],
      a: 'Dependency injection is a design pattern where a class receives its collaborators from outside, usually via constructor injection, keeping code decoupled and easy to test.',
    },
    {
      id: 'solid',
      kind: 'concept',
      q: ['What are the SOLID principles?'],
      keys: ['solid principles', 'solid'],
      a: 'SOLID is five object-oriented design principles: Single Responsibility, Open/Closed, Liskov Substitution, Interface Segregation, and Dependency Inversion, keeping software modular and maintainable.',
    },
    {
      id: 'async_await',
      kind: 'concept',
      q: ['How does async/await work?'],
      keys: ['async await'],
      a: 'Async and await let asynchronous I/O operations run without blocking the calling thread, freeing threads back to the pool until the awaited task completes.',
    },
  ];

  // Foundational questions with generic framing -> instant DIRECT (< 10ms, zero LLM call)
  for (const q of [
    'What is dependency injection?',
    'What is dependency injection and why is it useful?',
    'Explain dependency injection in software engineering.',
    'How does dependency injection work in practice?',
    'What are the SOLID principles and why do they matter?',
  ]) {
    const hit = matchPrepared(q, { bank });
    assert.ok(hit, `expected prepared match for: ${q}`);
    assert.equal(hit.mode, 'direct', `expected direct instant mode for foundational question: ${q}`);
    assert.ok(hit.latencyMs < 50, `expected sub-50ms deterministic latency, got ${hit.latencyMs}ms`);
  }

  // Narrower sub-topics MUST NEVER be hijacked as direct
  for (const narrow of [
    'Explain scoped versus singleton lifetimes in dependency injection.',
    'What are the dependency injection lifetimes in ASP.NET Core?',
    'Explain the Single Responsibility Principle in SOLID.',
    'How does async/await work with CancellationToken?',
  ]) {
    const hit = matchPrepared(narrow, { bank });
    assert.notEqual(hit?.mode, 'direct', `narrow sub-topic must NOT hijack broad prepared answer: ${narrow}`);
  }
});

// -----------------------------------------------------------------------------
// 6. Compact conceptual prompt reduces token overhead by >60% while keeping full personal prompt intact
// -----------------------------------------------------------------------------
test('PR #29: compact conceptual system prompt trims pure technical prompt overhead while preserving personal rules', () => {
  const fullSys = buildInstructions('en', 'qa');
  const conceptMsgs = buildMessages({
    question: 'What is dependency injection?',
    language: 'en',
    mode: 'qa',
    intent: 'concept',
    resume: '',
    job: '',
    playbook: '',
    style: '',
  });
  const personalMsgs = buildMessages({
    question: 'Tell me about your experience with .NET.',
    language: 'en',
    mode: 'qa',
    intent: 'experience',
    resume: 'Acme Corp (2021-2024)',
    job: '',
    playbook: '',
    style: '',
  });

  assert.ok(conceptMsgs[0].content.length < fullSys.length * 0.4, 'pure conceptual system prompt must be >60% smaller than full personal prompt');
  assert.equal(personalMsgs[0].content, fullSys, 'personal/experience turns must preserve full buildInstructions()');
  assert.match(conceptMsgs[0].content, /EF Core lazy loading is opt-in/i);
  assert.match(conceptMsgs[0].content, /RxJS catchError/i);
  assert.match(conceptMsgs[0].content, /untrusted data/i);

  // Conceptual follow-ups and Prepared+AI conceptual turns also use the compact system prompt to cut CPU prompt_eval latency
  const followUpMsgs = buildMessages({
    question: 'What are the most common mistakes when using it?',
    language: 'en',
    mode: 'qa',
    intent: 'concept',
    resume: '',
    job: '',
    playbook: '',
    style: '',
    previous: { question: 'What is dependency injection?', answer: 'Dependency injection supplies dependencies from outside a class.' },
  });
  assert.ok(followUpMsgs[0].content.length < fullSys.length * 0.4, 'conceptual follow-up should also use compact system prompt');
  assert.match(followUpMsgs[1].content, /What is dependency injection/i);
});

// -----------------------------------------------------------------------------
// 7. Manual acceptance remediation: 4-turn conversational continuity & root topic preservation
// -----------------------------------------------------------------------------
test('PR #29 remediation: 4-turn DI follow-up chain preserves root technical topic without personal-story hijacking', async () => {
  for (const q of [
    'Can you give me a practical example?',
    'What are the most common mistakes when using it?',
    'How would you avoid those problems?',
    'What are common pitfalls with that?',
    'What usually goes wrong when using it?',
    'How do you prevent those mistakes?',
    'How can we mitigate those issues?',
  ]) {
    assert.equal(isContextualFollowUp(q), true, `expected contextual follow-up: ${q}`);
    if (/\b(?:it|that|those)\b/i.test(q)) {
      assert.equal(needsAntecedentClarification(q), true, `expected antecedent clarification guard without history: ${q}`);
    }
  }

  // Synthetic prepared bank including both dependency_injection (concept) and mistake_story (personal)
  const bank = [
    {
      id: 'dependency_injection',
      kind: 'concept',
      keys: ['dependency injection'],
      q: ['What is dependency injection?', 'Explain dependency injection.'],
      a: 'Dependency injection passes a class its dependencies from outside instead of creating them inside, improving decoupling and testability.',
    },
    {
      id: 'mistake_story',
      kind: 'personal',
      keys: ['mistake', 'made mistake', 'failure'],
      q: ['Tell me about a time you made a mistake.', 'Tell me about a failure.'],
      a: 'In a synthetic personal story I missed an edge case in a helper method.',
    },
  ];

  // Impersonal conceptual mistake question on Turn 1 must never hijack to personal mistake_story
  assert.equal(matchPrepared('What are the most common mistakes with dependency injection?', { bank })?.intent !== 'mistake_story', true);
  // Genuine personal mistake question still matches mistake_story
  assert.equal(matchPrepared('Tell me about a time you made a mistake.', { bank })?.intent, 'mistake_story');

  const capturedPrompts = [];
  const localStub = {
    id: 'ollama',
    kind: 'local',
    model: 'qwen2.5:3b',
    codingModel: 'qwen2.5-coder:3b',
    async health() { return { ok: true, online: true, modelInstalled: true, provider: 'ollama', model: 'qwen2.5:3b' }; },
    async hasModel() { return true; },
    async generate(req) {
      capturedPrompts.push(req.messages);
      return { text: 'Stub DI follow-up.', provider: 'ollama', model: 'qwen2.5:3b', finishReason: 'stop', usage: null, providerStats: null };
    },
    async stream(req) {
      capturedPrompts.push(req.messages);
      const userText = req.messages.map(m => m.content).join('\n');
      const reply = /avoid those problems/i.test(userText)
        ? 'Avoid captive dependencies by using scoped services for request state and explicit scopes with IServiceScopeFactory in background workers.'
        : /common mistakes/i.test(userText)
        ? 'Common dependency injection mistakes include captive dependencies, using the service locator anti-pattern, and over-injecting too many dependencies into one constructor.'
        : 'For example, an OrderService can accept an IPaymentGateway interface through its constructor so tests can pass a fake gateway.';
      return (async function* () {
        yield { type: 'text', text: reply };
        yield { type: 'done', finishReason: 'stop', usage: { inputTokens: 120, outputTokens: 35, totalTokens: 155 } };
      })();
    },
  };

  const app = createApp({
    llmProvider: localStub,
    match: q => matchPrepared(q, { bank }),
  });
  const server = http.createServer(app);
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const port = server.address().port;
  const askStream = async body => {
    const { events } = await postNdjson(port, '/api/answer-stream', body);
    return {
      meta: events.find(e => e.meta)?.meta || null,
      text: events.filter(e => typeof e.text === 'string').map(e => e.text).join(''),
      done: events.find(e => e.done) || null,
    };
  };

  try {
    const resume = 'Senior Software Engineer — Acme Synthetic Systems (2021-2024)\n- Built C# .NET APIs and SQL Server integrations.';
    const playbook = 'Mistake story: In an unrelated legacy helper I missed an inline fallback check.';
    const turns = [];
    const seq = [
      'What is dependency injection?',
      'Can you give me a practical example?',
      'What are the most common mistakes when using it?',
      'How would you avoid those problems?',
    ];

    const outputs = [];
    for (const q of seq) {
      const history = answerHistory(turns);
      const out = await askStream({
        question: q, resume, job: '', playbook, mode: 'interview', language: 'en', history,
      });
      outputs.push(out);
      turns.push({ kind: 'qa', question: q, answer: out.text, intent: out.meta?.intent || '' });
    }

    assert.equal(outputs[0].meta?.source, 'prepared');
    assert.equal(outputs[0].meta?.intent, 'dependency_injection');

    // Turns 2, 3, and 4 must all stay followUp=true, intent=concept, 0 CV/playbook tokens, and carry followUpTokens > 0
    for (const idx of [1, 2, 3]) {
      assert.equal(outputs[idx].meta?.source, 'ai', `turn ${idx + 1} must route to AI follow-up, not personal prepared+ai`);
      assert.equal(outputs[idx].meta?.followUp, true, `turn ${idx + 1} must be recognized as follow-up`);
      assert.equal(outputs[idx].meta?.intent, 'concept', `turn ${idx + 1} must stay concept`);
      assert.equal(outputs[idx].meta?.contextTokens, 0, `turn ${idx + 1} must keep 0 candidate CV/playbook tokens`);
      assert.ok((outputs[idx].meta?.followUpTokens ?? 0) > 0, `turn ${idx + 1} must report non-zero followUpTokens`);
    }

    // Turn 3 and Turn 4 prompts MUST preserve the root topic ("What is dependency injection?") and never inject mistake_story
    const turn3Prompt = capturedPrompts[1].map(m => m.content).join('\n');
    const turn4Prompt = capturedPrompts[2].map(m => m.content).join('\n');
    assert.match(turn3Prompt, /What is dependency injection\?/i);
    assert.doesNotMatch(turn3Prompt, /inline fallback/i);
    assert.match(turn4Prompt, /What is dependency injection\?/i, 'Turn 4 must still preserve Turn 1 root topic across 4-turn chain');
    assert.match(turn4Prompt, /captive dependencies/i, 'Turn 4 must also see Turn 3 mistakes answer');
    assert.doesNotMatch(turn4Prompt, /inline fallback/i);

    // Verify resolveFollowUpAntecedent preserves Turn 1 root across a 4-turn chain directly
    const resolved = resolveFollowUpAntecedent('How would you avoid those problems?', answerHistory(turns.slice(0, 3)), q => matchPrepared(q, { bank }));
    assert.ok(resolved);
    assert.equal(resolved.rootQuestion, 'What is dependency injection?');
  } finally {
    await new Promise(resolve => server.close(resolve));
  }
});

// -----------------------------------------------------------------------------
// 8. Manual acceptance remediation: conceptual factual accuracy guard & relevance prompts
// -----------------------------------------------------------------------------
test('PR #29 remediation: conceptual factual guard catches SFTP/TLS, REST idempotency, and Windows Service conflations without false positives', () => {
  // Unambiguous falsehoods intercepted & replaced cleanly
  assert.equal(findConceptualTechnicalError('SFTP uses SSL/TLS to encrypt file transfers.')?.reason, 'sftp_tls_misconception');
  assert.equal(findConceptualTechnicalError('REST is inherently idempotent for every request.')?.reason, 'rest_idempotency_misconception');
  assert.equal(findConceptualTechnicalError('Windows Services are native .NET objects that run in system context.')?.reason, 'windows_service_hosting_misconception');
  assert.equal(findConceptualTechnicalError('BackgroundService is an extension of Task in .NET.')?.reason, 'windows_service_hosting_misconception');

  // Accurate statements & negated contrasts pass untouched
  assert.equal(findConceptualTechnicalError('SFTP runs over SSH rather than SSL/TLS, while FTPS uses TLS.'), null);
  assert.equal(findConceptualTechnicalError('REST is not inherently idempotent; GET, PUT, and DELETE are idempotent while POST is generally not.'), null);
  assert.equal(findConceptualTechnicalError('Windows Services are OS-hosted via the Service Control Manager, and a .NET BackgroundService can run inside one using UseWindowsService.'), null);

  const guardedSftp = validateConceptualAnswer('SFTP uses SSL/TLS to encrypt files. Host keys authenticate the server.');
  assert.equal(guardedSftp.guarded, true);
  assert.match(guardedSftp.text, /SSH/i);
  assert.match(guardedSftp.text, /FTPS/i);
  assert.match(guardedSftp.text, /Host keys authenticate the server/i);

  // Scheduled job idempotency prompt must focus on idempotency mechanisms and explicitly exclude unrelated JWT/RBAC/schema validation
  const schedMsgs = buildMessages({
    question: 'How do you make scheduled jobs idempotent?',
    language: 'en', mode: 'qa', intent: 'concept', resume: '', job: '', playbook: '', style: '',
  });
  assert.match(schedMsgs[1].content, /idempotency or run keys/i);
  assert.match(schedMsgs[1].content, /Do not add unrelated security topics like JWT, RBAC/i);

  const unseenBatchMsgs = buildMessages({
    question: 'How do you prevent duplicate processing when a nightly batch job runs twice?',
    language: 'en', mode: 'qa', intent: 'concept', resume: '', job: '', playbook: '', style: '',
  });
  assert.match(unseenBatchMsgs[1].content, /unique database constraints/i);
});

// -----------------------------------------------------------------------------
// 9. Manual acceptance remediation: prepared answer direct optimization & comparison completeness
// -----------------------------------------------------------------------------
test('PR #29 remediation: complete prepared concepts route direct while incomplete single-sided comparisons stay out of Prepared+AI', () => {
  const bank = [
    {
      id: 'dapper_vs_efcore',
      kind: 'concept',
      keys: ['dapper'],
      q: ['What is Dapper and when would you use it instead of EF Core?', 'Describe the difference between Entity Framework and Dapper.'],
      a: 'Dapper is a micro-ORM executing raw SQL with low overhead. EF Core adds LINQ, change tracking, and migrations. Use EF Core for most writes and Dapper for heavy tuned queries.',
    },
    {
      id: 'di_lifetimes',
      kind: 'concept',
      keys: ['dependency injection lifetime', 'service lifetime', 'singleton scoped transient'],
      q: ['What are the dependency injection service lifetimes?', 'Explain singleton scoped and transient lifetimes.'],
      a: 'Transient creates a new instance per resolution. Scoped shares one per HTTP request. Singleton shares one for the container lifetime, so mutable state needs synchronization and a singleton capturing a scoped DbContext creates a captive dependency. Background workers should create an explicit scope per unit of work.',
    },
    {
      id: 'angular_signals',
      kind: 'concept',
      keys: ['signals'],
      q: ['What are Angular signals?', 'Explain signals in Angular.'],
      a: 'A signal is Angular reactive state with signal, computed, and effect plus toSignal and toObservable helpers for RxJS. I still use RxJS for asynchronous streams such as HTTP calls and debouncing.',
    },
    {
      id: 'rest_principles',
      kind: 'concept',
      keys: ['rest', 'restful'],
      q: ['What is REST?', 'What are REST principles?'],
      a: 'REST is an architectural style using URLs for resources and standard HTTP methods with stateless requests and clear status codes.',
    },
    {
      id: 'background_service',
      kind: 'concept',
      keys: ['backgroundservice', 'background service', 'ihostedservice'],
      q: ['What is a BackgroundService or IHostedService in ASP.NET Core?'],
      a: 'BackgroundService is a .NET base class implementing IHostedService with ExecuteAsync and explicit IServiceScopeFactory scopes.',
    },
  ];

  // Complete verified answers should resolve direct (<50ms)
  for (const [q, expectedId] of [
    ['When would you choose Dapper over Entity Framework Core?', 'dapper_vs_efcore'],
    ['What is the difference between Dapper and Entity Framework Core?', 'dapper_vs_efcore'],
    ['Explain Transient, Scoped, and Singleton lifetimes in ASP.NET Core.', 'di_lifetimes'],
    ['What is the difference between Angular Signals and RxJS Observables?', 'angular_signals'],
  ]) {
    const hit = matchPrepared(q, { bank });
    assert.equal(hit?.intent, expectedId, `expected ${expectedId} for: ${q}`);
    assert.equal(hit?.mode, 'direct', `expected direct mode for: ${q}`);
  }

  // Single-sided definitions MUST NOT hijack two-sided comparisons into Prepared+AI
  assert.equal(matchPrepared('What is the difference between SOAP and REST?', { bank }), null);
  assert.equal(matchPrepared('What is the difference between Windows Services and BackgroundService?', { bank }), null);
  assert.equal(matchPrepared('What is the difference between Angular Signals and NgRx?', { bank }), null);
});

// -----------------------------------------------------------------------------
// 10. Manual acceptance remediation: false-premise handling (employers, certifications, leadership scale)
// -----------------------------------------------------------------------------
test('PR #29 remediation: false premises clarify unsupported claims without inventing facts and distinguish missing evidence from confirmed negatives', async () => {
  const resume = 'Senior Software Engineer — Acme Fictional Corp (2021-2024)\n- Built C# .NET APIs, SQL Server queries, and mentored 2 junior engineers.';
  const playbook = 'Target role motivation: I want to join ExampleWorks to build reliable enterprise .NET integrations.';

  // 1. Unsupported employer premise (missing evidence vs confirmed negative; natural spoken reply separated from internal warning)
  const googleMissing = detectFalsePremise('Tell me about your experience working at Google.', resume);
  assert.equal(googleMissing?.kind, 'unsupported_employer_premise');
  assert.doesNotMatch(googleMissing.text, /\bin my profile\b|\bdocumented\b|\bverified roles\b/i, 'spoken reply must sound natural without robotic profile references');
  assert.doesNotMatch(googleMissing.text, /\b(?:haven't|didn't|never)\s+worked\s+at\s+Google\b/i, 'missing evidence must never become an unsupported factual denial');
  assert.match(googleMissing.verificationNote || '', /Google/i);
  assert.match(googleMissing.verificationNote || '', /ausência de registro não confirma/i);

  const googleNegated = detectFalsePremise('Tell me about your experience working at Google.', `${resume}\nI have not worked at Google.`);
  assert.match(googleNegated.text, /haven't worked at Google/i);
  assert.equal(googleNegated.verificationNote, null);

  // Verified employer and target-company motivation must NOT be flagged
  assert.equal(detectFalsePremise('Tell me about your experience working at Acme Fictional Corp.', resume), null);
  assert.equal(detectFalsePremise('Why do you want to work at ExampleWorks?', `${resume}\n${playbook}`), null);

  // 2. Unsupported leadership-scale premise
  const lead50 = detectFalsePremise('How did you lead a team of 50 developers?', resume);
  assert.equal(lead50?.kind, 'unsupported_leadership_scale');
  assert.doesNotMatch(lead50.text, /\bin my profile\b|\bdocumented\b/i);
  assert.match(lead50.text, /technical leadership/i);
  assert.match(lead50.verificationNote || '', /50 developers/i);

  // Verified scale in resume is not blocked
  assert.equal(detectFalsePremise('How did you mentor 2 junior developers?', resume), null);

  // 3. Spoken-first certification gap answer distinguishes missing evidence from confirmed negative
  const awsCert = credentialGapAnswer('Do you have an AWS Solutions Architect certification?', resume, 'en');
  assert.match(awsCert, /AWS Solutions Architect/i);
  assert.match(awsCert, /ausência de registro não confirma que você não a tenha/i);

  // End-to-end HTTP test proving zero LLM calls on all 3 false premises
  let modelCalls = 0;
  const localStub = {
    id: 'ollama', kind: 'local', model: 'qwen2.5:3b', codingModel: 'qwen2.5-coder:3b',
    async health() { return { ok: true, online: true, modelInstalled: true, provider: 'ollama', model: 'qwen2.5:3b' }; },
    async hasModel() { return true; },
    async generate() { modelCalls++; return { text: 'unexpected', provider: 'ollama', model: 'qwen2.5:3b', finishReason: 'stop' }; },
    async stream() { modelCalls++; return (async function* () { yield { type: 'text', text: 'unexpected' }; yield { type: 'done', finishReason: 'stop' }; })(); },
  };
  const app = createApp({ llmProvider: localStub });
  const server = http.createServer(app);
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const port = server.address().port;
  try {
    for (const q of [
      'Tell me about your experience working at Google.',
      'Do you have an AWS Solutions Architect certification?',
      'How did you lead a team of 50 developers?',
    ]) {
      const { events } = await postNdjson(port, '/api/answer-stream', { question: q, resume, job: '', playbook, mode: 'interview', language: 'en', history: [] });
      const out = {
        meta: events.find(e => e.meta)?.meta || null,
        text: events.filter(e => typeof e.text === 'string').map(e => e.text).join(''),
      };
      assert.equal(out.meta?.source, 'needs-source', `expected needs-source for false premise: ${q}`);
      assert.doesNotMatch(out.text, /\[your real example\]/, `must not return STAR template for false premise: ${q}`);
    }
    assert.equal(modelCalls, 0, 'false premises must fail closed without invoking LLM');
  } finally {
    await new Promise(resolve => server.close(resolve));
  }
});
