import './support/force-generic.mjs';
import { createApp } from '../server/app.mjs';
import { CHROME_BIN, launchChromium } from './helpers/chromium.mjs';
import test from 'node:test';
import { IncomingMessage, ServerResponse } from 'node:http';
import { Duplex } from 'node:stream';
import assert from 'node:assert/strict';
import { approvePrivateBeta, loadLlmConfig } from '../server/llm/config.mjs';
import { createLlmRouter } from '../server/llm/router.mjs';
import { mapGroqHttpError } from '../server/llm/groq.mjs';
import { normalizeSpeechText } from '../shared/speech.mjs';
import { computeSettleDelayMs } from '../shared/speech-routing.mjs';
import { classifyQuestion, prepareRequest } from '../server/context.mjs';
import { genericCandidateReply } from '../server/generic-candidate.mjs';
import { validatePersonalAnswer, validateConceptualAnswer, createConceptualStreamGuard } from '../server/factual-validator.mjs';
import { matchCanonicalCloudTopic, inspectCloudMessages } from '../server/llm/privacy.mjs';

const env = {
  INTERVIEWLAB_PRIVATE_BETA: 'approve-dedicated-key', INTERVIEWLAB_ZDR: 'confirmed',
  GROQ_API_KEY: 'gsk_' + 'x'.repeat(48), LLM_MODE: 'hybrid', LLM_CLOUD_ENABLED: '1',
  LLM_CLOUD_SESSION_MAX_REQUESTS: '30', LLM_CLOUD_SESSION_BUDGET_USD: '0.03',
};
function config(overrides = {}) {
  const input = { ...env, ...overrides };
  return loadLlmConfig(input, { betaApproval: approvePrivateBeta(input) });
}
const question = 'Can you explain the SOLID principles and why they matter in software design?';
const req = { question, requestMeta: { purpose: 'answer', intent: 'concept' },
  localRequest: { messages: [{ role: 'user', content: 'private-sentinel' }] } };
function setup(generate, overrides, now) {
  const mock = { health: async () => ({}), stream: async function* () {} };
  return createLlmRouter({ config: config(overrides), now,
    localProvider: { ...mock, kind: 'local', id: 'ollama', model: 'local', generate: async () => ({ text: 'local' }) },
    cloudProvider: { ...mock, kind: 'cloud', model: 'openai/gpt-oss-20b', id: 'groq', generate },
  });
}

test('private beta requires process opt-in, ZDR, hybrid, key and bounded limits', () => {
  assert.equal(loadLlmConfig(env).securityGate.effectiveAllowed, false);
  for (const invalid of [
    { INTERVIEWLAB_PRIVATE_BETA: '' }, { INTERVIEWLAB_ZDR: '' }, { GROQ_API_KEY: 'bad' },
    { LLM_MODE: 'cloud' }, { LLM_CLOUD_ENABLED: '0' }, { GROQ_MODEL: 'bad' },
    { GROQ_BASE_URL: 'https://invalid.example' }, { LLM_FALLBACK_POLICY: 'none' },
    { LLM_CLOUD_SESSION_MAX_REQUESTS: '51' }, { LLM_CLOUD_SESSION_BUDGET_USD: '' },
    { LLM_CONTROLLED_SYNTHETIC_VALIDATION: '1' },
  ]) assert.equal(config(invalid).securityGate.effectiveAllowed, false);
  const gate = config().securityGate;
  assert.equal(gate.activationScope, 'private_beta');
  for (const key of ['productionReleaseAllowed', 'verifiedSecurityEvidence', 'ownerReleaseAuthorized',
    'codeReleaseAuthorized', 'syntheticValidationSession']) assert.equal(gate[key], false);
});

test('only canonical SOLID reaches mock after consent, no private payload, manual model and revoke', async () => {
  const calls = [];
  const router = setup(async r => { calls.push(r); return { text: 'mock' }; });
  assert.equal((await router.generate(req)).provider, 'ollama');
  router.updateSettings({ cloudConsent: true });
  assert.throws(() => router.updateSettings({ mode: 'cloud' }));
  for (const change of [{ question: 'What about that?' }, { question: 'Explain SOLID at Acme' },
    ...['hasPreparedAnswer', 'hasCandidateContext', 'isPersonal', 'followUpIsPersonal'].map(k =>
      ({ requestMeta: { ...req.requestMeta, [k]: true } }))]) {
    assert.equal((await router.generate({ ...req, ...change })).provider, 'ollama');
  }
  for (const model of ['openai/gpt-oss-20b', 'openai/gpt-oss-120b']) {
    if (calls.length) router.updateSettings({ cloudModel: model });
    assert.equal((await router.generate(req)).model, model);
    const { messages } = calls.at(-1);
    assert.ok(inspectCloudMessages(messages).safe);
    assert.match(messages.at(-1).content, /all five SOLID principles/);
    assert.match(messages.at(-1).content, /5 short spoken sentences/);
    assert.doesNotMatch(JSON.stringify(messages), /private-sentinel|main benefits|Can you explain/);
  }
  router.updateSettings({ cloudConsent: false });
  assert.equal((await router.generate(req)).provider, 'ollama');
  assert.equal(calls.length, 2);
  assert.ok(!JSON.stringify(router.getPublicConfig()).includes(env.GROQ_API_KEY));
});

test('429 respects 65s without waiting or retrying, session cap includes failed calls', async () => {
  let clock = 0;
  let calls = 0;
  const router = setup(async () => {
    if (++calls === 1) throw mapGroqHttpError(429, { headers: new Headers({ 'retry-after': '65' }) });
    return { text: 'mock' };
  }, { LLM_CLOUD_SESSION_MAX_REQUESTS: '2' }, () => clock);
  router.updateSettings({ cloudConsent: true });
  assert.equal((await router.generate(req)).provider, 'ollama');
  assert.equal(router.getPublicConfig().effectiveCloudActive, false);
  assert.equal(router.getPublicConfig().circuit.retryAfterMs, 65000);
  clock = 64000;
  assert.equal((await router.generate(req)).provider, 'ollama');
  assert.equal(calls, 1);
  clock = 66000;
  assert.equal((await router.generate(req)).provider, 'groq');
  assert.equal((await router.generate(req)).provider, 'ollama');
  assert.equal(calls, 2);
});

test('rolling admission falls back before exceeding RPM or estimated TPM and recovers', async () => {
  let clock = 0;
  const router = setup(async () => ({ text: 'mock' }), {}, () => clock);
  router.updateSettings({ cloudConsent: true });
  assert.equal((await router.generate(req)).provider, 'groq');
  for (let i = 0; i < 6; i++) await router.generate(req);
  assert.match(router.getPublicConfig().lastFallback, /^(rpm|tpm)_limit$/);
  assert.equal(router.getPublicConfig().effectiveCloudActive, false);
  clock += 60001;
  assert.equal((await router.generate(req)).provider, 'groq');
});

test('private beta UI: consent, canonical stream, 429 fallback and revocation', { skip: !CHROME_BIN }, async t => {
  const calls = [];
  const local = {
    id: 'ollama', kind: 'local', model: 'qwen2.5:3b',
    async health() { return { ok: true, online: true, modelInstalled: true, model: this.model }; },
    async generate() { throw new Error('Unexpected non-streaming call'); },
    async *stream() {
      yield { type: 'text', text: 'Eventual consistency allows replicas to converge over time.' };
      yield { type: 'done', finishReason: 'stop' };
    },
  };
  const cloud = {
    ...local, id: 'groq', kind: 'cloud', model: 'openai/gpt-oss-20b',
    async health() { calls.push('unexpected probe'); },
    async stream(request) {
      calls.push(request);
      throw mapGroqHttpError(429, { headers: new Headers({ 'retry-after': '65' }) });
    },
  };
  const app = createApp({ llmConfig: config(), llmProvider: local, cloudProvider: cloud,
    usageLogger: { record() {} }, match: () => null });
  const server = await new Promise(resolve => {
    const listener = app.listen(0, '127.0.0.1', () => resolve(listener));
  });
  t.after(() => { server.closeAllConnections(); server.close(); });
  const chrome = await launchChromium();
  t.after(() => chrome.close());
  await chrome.goto('http://127.0.0.1:' + server.address().port + '/');
  const summary = "document.getElementById('llmProviderSummary').textContent";
  await chrome.waitFor(summary + ".includes('Desejado: hybrid · Efetivo: local')");
  assert.equal(calls.length, 0);
  await chrome.evaluate("document.getElementById('llmCloudConsent').click()");
  await chrome.waitFor(summary + ".includes('Efetivo: hybrid (Groq openai/gpt-oss-20b')");
  await chrome.evaluate("document.getElementById('question').value = 'What is back pressure in streaming systems?'; document.getElementById('askForm').requestSubmit()");
  await chrome.waitFor(summary + ".includes('rate_limited')");
  assert.match(await chrome.evaluate(summary), /Efetivo: local/);
  assert.match(await chrome.evaluate("document.querySelector('.answer-card .answer-footer span').textContent"), /Ollama local.*fallback/);
  assert.equal(calls.length, 1);
  assert.ok(inspectCloudMessages(calls[0].messages).safe);
  assert.match(calls[0].messages[1].content, /Explain backpressure/);
  assert.ok(!(await chrome.evaluate("document.documentElement.innerHTML + JSON.stringify(localStorage) + JSON.stringify(sessionStorage)")).includes(env.GROQ_API_KEY));
  await chrome.evaluate("document.getElementById('llmCloudConsent').click()");
  await chrome.waitFor(summary + ".includes('sem consentimento')");
});

test('ASR boundaries preserve technical intent without disclosing profile or expanding the catalog', async () => {
  const calls = [];
  const router = setup(async request => { calls.push(request); return { text: 'mock' }; });
  router.updateSettings({ cloudConsent: true });
  const spoken = 'What is back pressure in streaming systems?';
  for (const [raw, topic] of [
    [spoken, 'backpressure'], ['What are micro services?', 'microservices'],
    ['What are web hooks?', 'webhooks'], ['What is a dead lock?', 'deadlock'],
    ['What is ASP dot net core middle ware?', 'aspnet_middleware_pipeline'],
  ]) {
    const q = normalizeSpeechText(raw);
    assert.equal(normalizeSpeechText(q), q);
    assert.equal(classifyQuestion(raw), 'concept');
    assert.equal(matchCanonicalCloudTopic(raw)?.topicId, topic);
    assert.deepEqual(matchCanonicalCloudTopic(raw), matchCanonicalCloudTopic(q));
  }
  const prepared = prepareRequest({ question: spoken, resume: 'private-sentinel', playbook: 'Pressure: private-sentinel' });
  assert.equal(prepared.context.tokens, 0);
  assert.equal((await router.generate({ ...req, question: prepared.question })).provider, 'groq');
  assert.equal(calls.length, 1);
  assert.match(calls[0].messages[1].content, /Explain backpressure/);
  assert.doesNotMatch(JSON.stringify(calls), /private-sentinel|What is back pressure/);
  for (const raw of ['How do you work under pressure?', 'What is back pressure in my project?',
    'What is back pressure in streaming systems at Northwind?', 'What are web hooks? What is sharding?']) {
    assert.equal((await router.generate({ ...req, question: normalizeSpeechText(raw) })).provider, 'ollama');
  }
  assert.equal(calls.length, 1);
  assert.equal(classifyQuestion('How do you work under pressure?'), 'behavioral');
});

test('career overview never adapts a similar story or imports job claims', () => {
  const params = { mode: 'interview', language: 'en', question: 'Tell me about your previous experience',
    job: 'Senior engineer at Northwind', resume: 'Summary: I build accounting services.\nCurrent job at OtherCo',
    playbook: 'Challenge story: I fixed an unrelated deployment.' };
  const match = () => ({ mode: 'assist', intent: 'challenge', answer: 'unrelated story' });
  assert.equal(genericCandidateReply(params, match).answer, 'I build accounting services.');
  assert.equal(genericCandidateReply({ ...params, resume: '' }, match).source, 'needs-source');
  assert.equal(genericCandidateReply({ ...params, playbook: 'Professional introduction: I build tools.' }, match).answer, 'I build tools.');
  assert.notEqual(classifyQuestion(params.question + ' with SQL Server'), 'intro');
  assert.notEqual(classifyQuestion(params.question + ' at Northwind'), 'intro');
});

test('employer mismatch across sentences cannot transplant an unrelated story', () => {
  const params = { question: 'Tell me about a project.', resume:
    'Oak Labs - Engineer (2020-2022)\nMaintained a billing portal.\nPine Systems - Engineer (2023-2025)\nImplemented warehouse inventory reconciliation.' };
  const ctx = { params, prepared: { intent: 'behavioral', playbook: 'Challenge: unrelated project facts.' } };
  const result = validatePersonalAnswer('At Oak Labs, I maintained a billing portal. I implemented warehouse inventory reconciliation.', ctx);
  assert.ok(result.reasons.includes('wrong_employer_attribution'), JSON.stringify(result));
  assert.doesNotMatch(result.text, /unrelated|warehouse|Oak Labs/);
  assert.equal(validatePersonalAnswer('At Oak Labs, I maintained a billing portal. At Pine Systems, I implemented warehouse inventory reconciliation.', ctx).guarded, false);
});

test('backpressure inversion and invented project are blocked before streaming', () => {
  const raw = 'Back pressure in streaming systems helps manage downstream processing capacity when upstream data sources are slower than downstream consumers. In one of my projects, we used a message queue.';
  const guard = createConceptualStreamGuard();
  const output = [...raw].flatMap(char => guard.push(char)).concat(guard.flush().emit).join('');
  assert.equal(output, validateConceptualAnswer(raw).text);
  assert.match(output, /consumers cannot keep up/);
  assert.doesNotMatch(output, /slower than|my projects/);
  const good = 'Backpressure helps when producers are faster than consumers.';
  assert.equal(validateConceptualAnswer(good).text, good);
});

test('only closed, punctuated interview finals use the shorter silence target', () => {
  const options = { cutAt: 1000, now: 1700, finalQuestion: true };
  assert.equal(computeSettleDelayMs('interview', options), 300);
  assert.equal(computeSettleDelayMs('interview', { ...options, open: true }), 1800);
  assert.equal(computeSettleDelayMs('interview', { ...options, finalQuestion: false }), 800);
  assert.equal(computeSettleDelayMs('meeting', options), 2400);
  assert.equal(computeSettleDelayMs('coding', options), 800);
});

test('hybrid uses a canonical prompt after a weak concept match, preserving direct and private routing', async () => {
  const calls = [];
  const cloud = { id: 'groq', kind: 'cloud', model: 'openai/gpt-oss-20b',
    async generate(request) { calls.push(request); return { text: 'Execution plans describe how a query is processed.' }; },
    async *stream() {}, async health() {} };
  const local = { ...cloud, kind: 'local', id: 'ollama', model: 'local', async generate() { return { text: 'Local response.' }; } };
  let mode = 'assist';
  const app = createApp({ llmConfig: config(), llmProvider: local, cloudProvider: cloud, cloudConsent: true,
    usageLogger: { record() {} }, match: () => ({ mode, kind: 'concept', intent: 'execution_plans',
      answer: 'private-sentinel', confidence: 0.75, latencyMs: 1 }) });
  const ask = question => new Promise((resolve, reject) => {
    const socket = new Duplex({ read() {}, write(_data, _encoding, done) { done(); } });
    Object.assign(socket, { localPort: 3000, remoteAddress: '127.0.0.1' });
    const req = new IncomingMessage(socket);
    const res = new ServerResponse(req);
    const data = Buffer.from(JSON.stringify({ question, mode: 'interview', language: 'en', resume: 'private-sentinel' }));
    req.method = 'POST';
    req.url = '/api/answer';
    req.headers = { host: '127.0.0.1:3000', 'content-type': 'application/json', 'content-length': String(data.length) };
    res.assignSocket(socket);
    res.end = body => { socket.destroy(); try { resolve(JSON.parse(body)); } catch (error) { reject(error); } };
    app(req, res);
    req.push(data);
    req.push(null);
  });
  const q = 'Explain SQL Server execution plans';
  assert.equal((await ask(q)).provider, 'groq');
  assert.equal(calls.length, 1);
  assert.ok(inspectCloudMessages(calls[0].messages).safe);
  assert.doesNotMatch(JSON.stringify(calls), /private-sentinel/);
  mode = 'direct';
  assert.equal((await ask(q)).source, 'prepared');
  mode = 'assist';
  assert.notEqual((await ask('Have you used SQL Server execution plans in your current project?')).provider, 'groq');
  assert.equal(calls.length, 1);
});
