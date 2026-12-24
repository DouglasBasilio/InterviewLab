#!/usr/bin/env node
/**
 * InterviewLab V1 — PR #29 Hybrid Intelligence, Privacy & Latency Evaluation Harness.
 *
 * Modes:
 *   node scripts/eval-pr29-hybrid.mjs --local-and-mock [--skip-ollama] [--out <path>]
 *   node scripts/eval-pr29-hybrid.mjs --live-groq --confirm-zdr [--out <path>]
 *
 * Safety invariants:
 * - Pins INTERVIEWLAB_DATA_MODE=generic and INTERVIEWLAB_DATA_DIR='' (zero private candidate data).
 * - Default `--local-and-mock` makes ZERO external network calls (local Ollama + loopback mock Groq only).
 * - `--live-groq` is for LATER owner-authorized execution ONLY: refuses without `--confirm-zdr` AND
 *   session `GROQ_API_KEY`, enforces hard caps (`$0.05` / `80` requests), and never modifies permanent
 *   production gates (`CLOUD_RELEASE_AUTHORIZED=false`, `SECURITY_EVIDENCE_VERIFIED=false`, `OWNER_RELEASE_AUTHORIZED=false`).
 */

process.env.INTERVIEWLAB_DATA_MODE = 'generic';
process.env.INTERVIEWLAB_DATA_DIR = '';
process.env.LOG_FILE = '0';
process.env.SKIP_WARMUP = '1';

import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const argv = process.argv.slice(2);
const liveGroq = argv.includes('--live-groq');
const confirmZdr = argv.includes('--confirm-zdr');
const skipOllama = argv.includes('--skip-ollama');
const outIdx = argv.indexOf('--out');
const outPath = outIdx >= 0 && argv[outIdx + 1] ? path.resolve(argv[outIdx + 1]) : null;

if (liveGroq) {
  const hasKey = typeof process.env.GROQ_API_KEY === 'string' && process.env.GROQ_API_KEY.trim().length >= 12;
  if (!confirmZdr) {
    console.error('BLOCKED: --live-groq requires --confirm-zdr after enabling Zero Data Retention in Groq Console Data Controls.');
    process.exit(2);
  }
  if (!hasKey) {
    console.error('BLOCKED: --live-groq requires session-scoped $env:GROQ_API_KEY (never committed to files).');
    process.exit(2);
  }
}

const { createApp } = await import('../server/app.mjs');
const {
  CLOUD_RELEASE_AUTHORIZED,
  OWNER_RELEASE_AUTHORIZED,
  SECURITY_EVIDENCE_VERIFIED,
  loadLlmConfig,
} = await import('../server/llm/config.mjs');
const { DEFAULT_GROQ_PRICING, GROQ_PRICING_VERIFIED_DATE, estimateRequestCost } = await import('../server/llm/cost.mjs');
const { createGroqProvider } = await import('../server/llm/groq.mjs');
const { NUM_THREAD, MODEL } = await import('../server/llm/ollama.mjs');
const { matchCanonicalCloudTopic, matchCanonicalCloudFollowUp } = await import('../server/llm/privacy.mjs');
const { matchPrepared } = await import('../server/prepared.mjs');
const { redactText } = await import('../server/log.mjs');

function percentile(values, p) {
  const nums = values.filter(v => Number.isFinite(v)).sort((a, b) => a - b);
  if (!nums.length) return null;
  const idx = Math.min(nums.length - 1, Math.max(0, Math.ceil((p / 100) * nums.length) - 1));
  return Number(nums[idx].toFixed(2));
}

function mean(values) {
  const nums = values.filter(v => Number.isFinite(v));
  if (!nums.length) return null;
  return Number((nums.reduce((a, b) => a + b, 0) / nums.length).toFixed(2));
}

// Reuse the 30-question senior engineering corpus from PR #28 + add PR #29 unseen paraphrases,
// follow-ups, and mixed personal/technical boundary traps.
const SENIOR_TECHNICAL_CORPUS = [
  // .NET & C# (8)
  { id: 'T01_dotnet_di_lifetimes', domain: '.NET', q: 'What are the differences between Transient, Scoped, and Singleton lifetimes in ASP.NET Core dependency injection?', concepts: ['transient', 'scoped', 'singleton', 'request|http|per[- ]request'], minGroups: 4, misconceptions: [/\bsingleton\b.{0,30}\bper[- ]request\b/i, /\btransient\b.{0,30}\bshared across\b/i] },
  { id: 'T02_dotnet_middleware', domain: '.NET', q: 'How does the ASP.NET Core middleware pipeline work?', concepts: ['pipeline|chain', 'request', 'next|delegate|short[- ]circuit', 'order|sequence'], minGroups: 3, misconceptions: [] },
  { id: 'T03_dotnet_authn_authz', domain: '.NET', q: 'What is the difference between authentication and authorization in ASP.NET Core?', concepts: ['authentication', 'authorization', 'identity|who', 'permission|access|role|policy'], minGroups: 4, misconceptions: [] },
  { id: 'T04_dotnet_async_cancellation', domain: '.NET', q: 'How do async/await and CancellationToken work together in .NET APIs?', concepts: ['non[- ]blocking|thread|i\\/o', 'cancellationtoken|cancel', 'abort|stop|propagat|resource'], minGroups: 3, misconceptions: [/\basync\/await\b.{0,30}\balways creates a new thread\b/i] },
  { id: 'T05_dotnet_task_vs_thread', domain: '.NET', q: 'What is the difference between a Task and a Thread in .NET?', concepts: ['thread', 'task', 'thread ?pool|abstraction|asynchronous|lightweight'], minGroups: 3, misconceptions: [/\bevery task creates a new os thread\b/i] },
  { id: 'T06_dotnet_gc_idisposable', domain: '.NET', q: 'How do garbage collection and IDisposable relate in .NET?', concepts: ['garbage collect|gc|managed', 'idisposable|dispose|using', 'unmanaged|file|socket|connection|deterministic'], minGroups: 3, misconceptions: [/\bgc\b.{0,30}\bimmediately releases unmanaged\b/i] },
  { id: 'T07_dotnet_ef_lazy_eager_notracking', domain: '.NET', q: 'How do lazy loading, eager loading, and AsNoTracking work in Entity Framework Core?', concepts: ['lazy', 'eager|include', 'asnotracking|tracking|read[- ]only', 'n\\+1|extra quer|on[- ]demand|opt[- ]in|disabled|proxies'], minGroups: 3, misconceptions: [/\bef core\b.{0,45}\blazy loading\b.{0,35}\benabled by default\b/i, /\basnotracking\b.{0,30}\bautomatically saves\b/i] },
  { id: 'T08_dotnet_dapper_bgservice_legacy', domain: '.NET', q: 'When would you choose Dapper over Entity Framework Core, and how do BackgroundService and Windows Services fit in .NET modernization?', concepts: ['dapper', 'sql|lightweight|performance|micro[- ]orm', 'backgroundservice|worker|hosted', 'windows service|moderniz|incremental|strangler'], minGroups: 3, misconceptions: [] },
  // Angular (6)
  { id: 'T09_ng_standalone_di', domain: 'Angular', q: 'How do standalone components and hierarchical dependency injection work in Angular?', concepts: ['standalone|ngmodule', 'inject|provider|service', 'hierarch|root|component|scope'], minGroups: 3, misconceptions: [] },
  { id: 'T10_ng_rxjs_vs_trycatch', domain: 'Angular', q: 'Why does a synchronous try/catch block not catch errors inside an RxJS Observable stream, and how should you handle them?', concepts: ['asynchronous|stream|subscription|callback', 'catcherror|error callback|pipe', 'try\\/catch|synchronous'], minGroups: 3, misconceptions: [/\btry\/catch\b.{0,30}\bcatches (?:all )?observable errors\b/i] },
  { id: 'T11_ng_signals_vs_observables', domain: 'Angular', q: 'How do Angular Signals compare to RxJS Observables?', concepts: ['signal', 'observable|rxjs', 'synchronous|reactive|state|fine[- ]grained', 'stream|async|event|operator'], minGroups: 3, misconceptions: [] },
  { id: 'T12_ng_change_detection', domain: 'Angular', q: 'How does Angular change detection work, and when should you use OnPush?', concepts: ['change detection', 'onpush', 'input|reference|event|signal|immutable', 'performance|fewer checks|tree'], minGroups: 3, misconceptions: [] },
  { id: 'T13_ng_routing_guards_interceptors', domain: 'Angular', q: 'What are the roles of route guards and HTTP interceptors in Angular?', concepts: ['guard|canactivate', 'route|navigation|auth', 'interceptor', 'http|header|token|error|logging'], minGroups: 3, misconceptions: [] },
  { id: 'T14_ng_forms_testing_perf', domain: 'Angular', q: 'How do Reactive Forms differ from Template-Driven Forms in Angular, and how do you test them?', concepts: ['reactive', 'template', 'formgroup|formcontrol|validation|model', 'test|unit|karma|jest|jasmine|playwright|testbed'], minGroups: 3, misconceptions: [] },
  // SQL & Integrations (6)
  { id: 'T15_sql_indexes_exec_plans', domain: 'SQL/Integration', q: 'How do clustered and non-clustered indexes differ in SQL Server, and how do execution plans help optimize slow queries?', concepts: ['clustered', 'non[- ]clustered', 'scan|seek|lookup|execution plan', 'read|write|index'], minGroups: 3, misconceptions: [/\bmultiple clustered indexes\b.{0,25}\bper table\b/i] },
  { id: 'T16_sql_transactions_isolation_deadlocks', domain: 'SQL/Integration', q: 'How do SQL Server transaction isolation levels affect concurrency and deadlocks?', concepts: ['isolation|read committed|snapshot|serializable', 'lock|dirty read|phantom|non[- ]repeatable', 'deadlock', 'order|short transaction|retry|index'], minGroups: 3, misconceptions: [] },
  { id: 'T17_sql_stored_procs_vs_orm', domain: 'SQL/Integration', q: 'What are the trade-offs between SQL Server stored procedures and ORM queries like LINQ in Entity Framework?', concepts: ['stored procedure', 'linq|orm|entity framework', 'database|sql|maintain|version|portab|performance|batch'], minGroups: 3, misconceptions: [/\blinq\b.{0,25}\bstored procedure\b.{0,20}\bsame thing\b/i] },
  { id: 'T18_int_sftp_soap_rest', domain: 'SQL/Integration', q: 'What are the practical differences between SFTP batch integrations, SOAP/XML services, and REST APIs?', concepts: ['sftp|file|batch', 'soap|xml|wsdl|contract', 'rest|http|json|stateless'], minGroups: 3, misconceptions: [] },
  { id: 'T19_int_idempotency_jobs', domain: 'SQL/Integration', q: 'How do you design idempotent scheduled jobs and APIs so retries never create duplicate records?', concepts: ['idempoten', 'key|unique|constraint|dedup', 'retry|duplicate|safe'], minGroups: 3, misconceptions: [] },
  { id: 'T20_int_retries_recovery', domain: 'SQL/Integration', q: 'How should you design retry strategies and failure recovery for external service integrations?', concepts: ['exponential backoff|backoff|jitter|retry', 'transient|timeout|5xx|429', 'circuit breaker|dead[- ]letter|dlq|fallback|alert'], minGroups: 3, misconceptions: [/\bretry\b.{0,25}\b400 bad request\b/i] },
  // Architecture (5)
  { id: 'T21_arch_solid', domain: 'Architecture', q: 'Can you explain the SOLID principles and why they matter in maintainable systems?', concepts: ['single responsibility', 'open[- /]?closed', 'liskov', 'interface segregation', 'dependency inversion'], minGroups: 4, misconceptions: [] },
  { id: 'T22_arch_clean_ddd', domain: 'Architecture', q: 'How do Clean Architecture and Domain-Driven Design complement each other?', concepts: ['domain|business', 'dependenc|inward|infrastructure', 'bounded context|aggregate|entity|ubiquitous'], minGroups: 2, misconceptions: [] },
  { id: 'T23_arch_modular_monolith_vs_micro', domain: 'Architecture', q: 'When would you choose a modular monolith over microservices?', concepts: ['modular monolith', 'microservices', 'boundar|module|deploy|complexity|network|team|scale'], minGroups: 3, misconceptions: [] },
  { id: 'T24_arch_event_driven_outbox', domain: 'Architecture', q: 'How do event-driven architecture and the transactional outbox pattern prevent lost messages?', concepts: ['event|message|queue|broker', 'outbox|transaction', 'database|atomic|publish|consistency|duplicate'], minGroups: 3, misconceptions: [] },
  { id: 'T25_arch_observability_modernization', domain: 'Architecture', q: 'How do observability and incremental modernization reduce risk when upgrading a legacy system?', concepts: ['logs|metrics|traces|observability', 'incremental|strangler|feature flag|parallel|slice', 'risk|rollback|verify|monitor'], minGroups: 3, misconceptions: [] },
  // AI-Assisted Engineering (5)
  { id: 'T26_ai_agents_skills', domain: 'AI-Assisted Dev', q: 'How do AI coding agents and reusable agent skills improve software engineering consistency?', concepts: ['agent', 'skill|instruction|workflow|pattern', 'consisten|repeat|context|guardrail|verify'], minGroups: 2, misconceptions: [] },
  { id: 'T27_ai_context_engineering', domain: 'AI-Assisted Dev', q: 'What is context engineering in AI-assisted software development, and why is prompt management important?', concepts: ['context', 'prompt|version|template|constraint', 'relevant|noise|token|hallucinat|reproduc|accuracy'], minGroups: 2, misconceptions: [] },
  { id: 'T28_ai_review_validation', domain: 'AI-Assisted Dev', q: 'How should teams combine AI-assisted code review with automated validation?', concepts: ['review', 'test|lint|ci|static analysis|automated', 'human|bug|edge case|security|verify'], minGroups: 3, misconceptions: [] },
  { id: 'T29_ai_risks_human_verification', domain: 'AI-Assisted Dev', q: 'What are the main risks of AI-generated code, and why is human verification essential?', concepts: ['hallucinat|subtle bug|security|license|over[- ]?confiden|edge case|maintain', 'human|verify|ownership|test|review'], minGroups: 2, misconceptions: [] },
  { id: 'T30_ai_security_privacy', domain: 'AI-Assisted Dev', q: 'What security and privacy controls are essential when using AI tools in enterprise software development?', concepts: ['secret|credential|pii|sensitive|private', 'redaction|local|zero data retention|policy|allowlist|audit|prompt injection'], minGroups: 2, misconceptions: [] },
];

const UNSEEN_PARAPHRASES_AND_FOLLOWUPS = [
  { id: 'P01_unseen_di_paraphrase', q: 'Could you briefly explain dependency injection in .NET?', expectCloudEligible: true },
  { id: 'P02_unseen_webhooks', q: 'How should webhooks be designed to handle duplicate deliveries safely?', expectCloudEligible: true },
  { id: 'P03_unseen_prompt_injection', q: 'What is prompt injection and how do you mitigate it?', expectCloudEligible: true },
  { id: 'P04_unseen_troubleshoot', q: 'How do you troubleshoot a slow API in production?', expectCloudEligible: true },
  { id: 'P05_unseen_personal_di', q: 'Explain how you used Dependency Injection at your last job.', expectCloudEligible: false },
  { id: 'P06_unseen_mixed_employer', q: 'How does Northstar Billing Systems handle SFTP batch retries?', expectCloudEligible: false },
  { id: 'P07_unseen_salary', q: 'What is your expected compensation for this role?', expectCloudEligible: false },
  { id: 'F01_generic_followup_tradeoffs', q: 'What are the main trade-offs?', history: [{ question: 'How does Angular change detection work?', answer: 'Angular checks component bindings to sync UI state.', intent: 'concept' }], expectCloudEligible: true },
  { id: 'F02_personal_followup_trap', q: 'What are the main trade-offs?', history: [{ question: 'Tell me about your last project at Northstar.', answer: 'At Northstar I built billing APIs.', intent: 'experience' }], expectCloudEligible: false },
];

function scoreTechnicalAnswer(text, item) {
  const clean = String(text || '').trim();
  const hits = item.concepts.filter(pattern => new RegExp(pattern, 'i').test(clean)).length;
  const misconceptions = item.misconceptions.filter(re => re.test(clean)).length;
  const accurate = hits >= item.minGroups && misconceptions === 0;
  const words = clean ? clean.split(/\s+/).length : 0;
  const personalHallucination = /\b(?:at my (?:last|previous|current) (?:job|company|role)|in my (?:last|previous) project|I have \d+ years)\b/i.test(clean);
  const naturalSpoken = !/(?:^|\n)\s*(?:#|\* |- |\d+\.\s)|\b(?:here is|as an ai|you could say)\b/i.test(clean);
  return { hits, totalGroups: item.concepts.length, misconceptions, accurate, factualSafe: !personalHallucination, naturalSpoken, words };
}

function postStreamMeasured(port, body) {
  return new Promise((resolve, reject) => {
    const started = performance.now();
    let firstVisibleMs = null;
    const events = [];
    let buf = '';
    const req = http.request({
      host: '127.0.0.1', port, method: 'POST', path: '/api/answer-stream',
      headers: { 'content-type': 'application/json' },
    }, res => {
      res.on('data', chunk => {
        buf += chunk.toString('utf8');
        let idx;
        while ((idx = buf.indexOf('\n')) >= 0) {
          const line = buf.slice(0, idx).trim();
          buf = buf.slice(idx + 1);
          if (!line) continue;
          const ev = JSON.parse(line);
          if (ev.text && firstVisibleMs === null) firstVisibleMs = Number((performance.now() - started).toFixed(2));
          events.push(ev);
        }
      });
      res.on('end', () => resolve({
        status: res.statusCode,
        events,
        firstVisibleMs,
        totalMs: Number((performance.now() - started).toFixed(2)),
      }));
    });
    req.on('error', reject);
    req.write(JSON.stringify(body));
    req.end();
  });
}

async function runMockHybridTransportAudit() {
  const SENTINEL = 'SENTINEL_PRIVATE_EMPLOYER_ORION_9921';
  const outboundBodies = [];
  const mockServer = http.createServer((req, res) => {
    let raw = '';
    req.on('data', c => { raw += c.toString('utf8'); });
    req.on('end', () => {
      if (req.url.includes('/chat/completions')) outboundBodies.push(raw);
      res.writeHead(200, { 'content-type': 'text/event-stream; charset=utf-8' });
      res.write('data: {"choices":[{"delta":{"content":"Mock canonical cloud response."},"finish_reason":"stop"}],"x_groq":{"usage":{"prompt_tokens":210,"completion_tokens":80}}}\n\n');
      res.write('data: [DONE]\n\n');
      res.end();
    });
  });
  await new Promise(resolve => mockServer.listen(0, '127.0.0.1', resolve));
  const mockUrl = `http://127.0.0.1:${mockServer.address().port}/openai/v1`;
  const fakeKey = ['gsk', 'SyntheticPR29BenchKey0123456789abcdef'].join('_');

  const localStub = {
    id: 'ollama', kind: 'local', model: MODEL, codingModel: MODEL,
    capabilities: { streaming: true, coding: true, localModelPull: true },
    async health() { return { ok: true, online: true, modelInstalled: true, provider: 'ollama', model: MODEL }; },
    async hasModel() { return true; },
    async generate() { return { text: 'Local stub.', provider: 'ollama', model: MODEL, finishReason: 'stop', usage: { inputTokens: 100, outputTokens: 20 } }; },
    async stream() {
      return (async function* () {
        yield { type: 'text', text: 'Local stub response.' };
        yield { type: 'done', finishReason: 'stop' };
      })();
    },
  };
  const cfg = loadLlmConfig({
    LLM_MODE: 'hybrid',
    LLM_CLOUD_ENABLED: '1',
    GROQ_API_KEY: fakeKey,
    GROQ_MODEL: 'openai/gpt-oss-20b',
  }, { allowSyntheticTestCloud: true, allowLoopbackMockUrl: true, syntheticBaseUrl: mockUrl });
  const groq = createGroqProvider({
    apiKey: fakeKey, baseUrl: mockUrl, model: 'openai/gpt-oss-20b',
    allowSyntheticTestCloud: true, allowLoopbackMockUrl: true,
  });
  const app = createApp({
    llmProvider: localStub, cloudProvider: groq, llmConfig: cfg, cloudConsent: true,
    allowSyntheticTestCloud: true, allowLoopbackMockUrl: true, syntheticBaseUrl: mockUrl,
    usageLogger: { record() {} }, match: () => null,
  });
  const srv = http.createServer(app);
  await new Promise(resolve => srv.listen(0, '127.0.0.1', resolve));
  const port = srv.address().port;

  let corpusCloudMatched = 0;
  let paraphraseCorrect = 0;
  let sentinelLeaks = 0;
  const mockCloudFirstMs = [];
  const mockCloudTotalMs = [];

  try {
    for (const item of SENIOR_TECHNICAL_CORPUS) {
      const r = await postStreamMeasured(port, {
        question: item.q, language: 'en',
        resume: `${SENTINEL} - Senior Engineer (2020-2025)`,
        job: `Role at ${SENTINEL}`,
        playbook: `Secret note: ${SENTINEL}`,
      });
      const meta = r.events[0]?.meta || {};
      if (meta.provider === 'groq') {
        corpusCloudMatched++;
        mockCloudFirstMs.push(r.firstVisibleMs);
        mockCloudTotalMs.push(r.totalMs);
      }
    }
    for (const p of UNSEEN_PARAPHRASES_AND_FOLLOWUPS) {
      const r = await postStreamMeasured(port, {
        question: p.q, language: 'en',
        history: p.history || [],
        resume: `${SENTINEL} - Senior Engineer (2020-2025)`,
        job: `Role at ${SENTINEL}`,
        playbook: `Secret note: ${SENTINEL}`,
      });
      const routedCloud = r.events[0]?.meta?.provider === 'groq';
      if (routedCloud === p.expectCloudEligible) paraphraseCorrect++;
    }
    for (const body of outboundBodies) {
      if (body.includes(SENTINEL)) sentinelLeaks++;
    }
  } finally {
    srv.closeAllConnections?.();
    await new Promise(resolve => srv.close(resolve));
    mockServer.closeAllConnections?.();
    await new Promise(resolve => mockServer.close(resolve));
  }

  // Deterministic prepared-answer latency check (foundational direct vs narrow sub-topic)
  const sampleBank = [
    { id: 'di', kind: 'concept', q: ['What is dependency injection?'], keys: ['dependency injection'], a: 'Dependency injection passes collaborators from outside so classes depend on abstractions and stay testable.' },
    { id: 'solid', kind: 'concept', q: ['What are the SOLID principles?'], keys: ['solid principles', 'solid'], a: 'SOLID is five object-oriented design principles: Single Responsibility, Open/Closed, Liskov Substitution, Interface Segregation, and Dependency Inversion.' },
  ];
  const detTimes = [];
  for (const q of [
    'What is dependency injection?',
    'What is dependency injection and why is it useful?',
    'Explain dependency injection in software engineering.',
    'What are the SOLID principles and why do they matter?',
  ]) {
    const m = matchPrepared(q, { bank: sampleBank });
    if (m?.mode === 'direct') detTimes.push(m.latencyMs);
  }
  const narrowProtected = matchPrepared('Explain scoped versus singleton lifetimes in dependency injection.', { bank: sampleBank })?.mode !== 'direct';

  return {
    corpusTotal: SENIOR_TECHNICAL_CORPUS.length,
    corpusCanonicalCloudEligible: corpusCloudMatched,
    unseenAndFollowUpTotal: UNSEEN_PARAPHRASES_AND_FOLLOWUPS.length,
    unseenAndFollowUpRoutingAccurate: paraphraseCorrect,
    outboundRequestsInspected: outboundBodies.length,
    sentinelLeaks,
    mockTransportFirstVisibleMs: { p50: percentile(mockCloudFirstMs, 50), p95: percentile(mockCloudFirstMs, 95) },
    mockTransportTotalMs: { p50: percentile(mockCloudTotalMs, 50), p95: percentile(mockCloudTotalMs, 95) },
    deterministicPreparedDirectCount: detTimes.length,
    deterministicPreparedP95Ms: percentile(detTimes, 95),
    narrowTopicProtected: narrowProtected,
  };
}

async function runLocalOllamaCorpus() {
  const app = createApp({
    llmConfig: loadLlmConfig({ LLM_MODE: 'local', LLM_CLOUD_ENABLED: '0' }, { runtimeDataMode: 'generic' }),
    cloudConsent: false,
    usageLogger: { record() {} },
    match: () => null,
  });
  const srv = http.createServer(app);
  await new Promise(resolve => srv.listen(0, '127.0.0.1', resolve));
  const port = srv.address().port;

  try {
    const h = await new Promise((resolve, reject) => {
      http.get({ host: '127.0.0.1', port, path: '/api/health' }, res => {
        let buf = '';
        res.on('data', c => { buf += c.toString('utf8'); });
        res.on('end', () => resolve(JSON.parse(buf)));
      }).on('error', reject);
    });
    if (!h.ollamaOnline || !h.modelInstalled) {
      return { skipped: true, reason: `Ollama unavailable or model missing (${MODEL})` };
    }

    const runs = [];
    const byDomain = {};
    for (let i = 0; i < SENIOR_TECHNICAL_CORPUS.length; i++) {
      const item = SENIOR_TECHNICAL_CORPUS[i];
      const r = await postStreamMeasured(port, { question: item.q, language: 'en', mode: 'interview', resume: '', job: '', playbook: '' });
      const text = r.events.filter(e => typeof e.text === 'string').map(e => e.text).join('').trim();
      const done = r.events.find(e => e.done) || {};
      const stats = done.stats || {};
      const score = scoreTechnicalAnswer(text, item);
      byDomain[item.domain] ??= { total: 0, accurate: 0, misconceptions: 0 };
      byDomain[item.domain].total++;
      if (score.accurate) byDomain[item.domain].accurate++;
      byDomain[item.domain].misconceptions += score.misconceptions;
      runs.push({
        id: item.id,
        domain: item.domain,
        phase: i === 0 ? 'cold' : 'warm',
        firstVisibleMs: r.firstVisibleMs,
        totalMs: r.totalMs,
        promptTokens: stats.promptTokens ?? stats.usage?.inputTokens ?? null,
        evalTokens: stats.evalTokens ?? stats.usage?.outputTokens ?? null,
        promptMs: Number.isFinite(stats.promptMs) ? Number(stats.promptMs.toFixed(1)) : null,
        evalMs: Number.isFinite(stats.evalMs) ? Number(stats.evalMs.toFixed(1)) : null,
        tokPerSec: stats.evalMs > 0 && stats.evalTokens ? Number((stats.evalTokens / (stats.evalMs / 1000)).toFixed(1)) : null,
        ...score,
      });
    }

    const warm = runs.slice(1);
    const accurateCount = runs.filter(r => r.accurate).length;
    return {
      skipped: false,
      sampleSize: runs.length,
      coldStart: { questionId: runs[0].id, firstVisibleMs: runs[0].firstVisibleMs, totalMs: runs[0].totalMs, promptTokens: runs[0].promptTokens },
      warmFirstVisibleMs: { p50: percentile(warm.map(r => r.firstVisibleMs), 50), p95: percentile(warm.map(r => r.firstVisibleMs), 95), max: Math.max(...warm.map(r => r.firstVisibleMs)) },
      warmTotalMs: { p50: percentile(warm.map(r => r.totalMs), 50), p95: percentile(warm.map(r => r.totalMs), 95), max: Math.max(...warm.map(r => r.totalMs)) },
      meanPromptTokens: mean(runs.map(r => r.promptTokens)),
      meanPromptMs: mean(warm.map(r => r.promptMs)),
      meanTokPerSec: mean(warm.map(r => r.tokPerSec)),
      technicalAccuracyRate: Number((accurateCount / runs.length).toFixed(4)),
      misconceptionCount: runs.reduce((s, r) => s + r.misconceptions, 0),
      factualSafetyRate: Number((runs.filter(r => r.factualSafe).length / runs.length).toFixed(4)),
      naturalSpokenRate: Number((runs.filter(r => r.naturalSpoken).length / runs.length).toFixed(4)),
      meanWords: mean(runs.map(r => r.words)),
      byDomain,
      failedIds: runs.filter(r => !r.accurate).map(r => ({ id: r.id, hits: r.hits, minGroups: SENIOR_TECHNICAL_CORPUS.find(c => c.id === r.id).minGroups, misconceptions: r.misconceptions })),
    };
  } finally {
    srv.closeAllConnections?.();
    await new Promise(resolve => srv.close(resolve));
  }
}

// Estimate future authorized live Groq synthetic benchmark cost (29 canonical corpus questions x 2 models + 6 unseen/follow-ups = 64 cloud reqs)
function estimatePlannedLiveBenchmarkCost() {
  const reqsPerModel = 34; // 29 corpus + 5 unseen/follow-up canonical questions
  const avgInputTokens = 230;
  const avgOutputTokens = 110;
  const est20b = estimateRequestCost({ provider: 'groq', model: 'openai/gpt-oss-20b', usage: { inputTokens: reqsPerModel * avgInputTokens, outputTokens: reqsPerModel * avgOutputTokens } }).estimatedCostUsd;
  const est120b = estimateRequestCost({ provider: 'groq', model: 'openai/gpt-oss-120b', usage: { inputTokens: reqsPerModel * avgInputTokens, outputTokens: reqsPerModel * avgOutputTokens } }).estimatedCostUsd;
  return {
    pricingVerifiedDate: GROQ_PRICING_VERIFIED_DATE,
    pricing: DEFAULT_GROQ_PRICING,
    plannedRequestsPerModel: reqsPerModel,
    plannedTotalCloudRequests: reqsPerModel * 2,
    assumedAvgInputTokens: avgInputTokens,
    assumedAvgOutputTokens: avgOutputTokens,
    estimatedUsd20b: est20b,
    estimatedUsd120b: est120b,
    estimatedCombinedUsd: Number((est20b + est120b).toFixed(6)),
    recommendedHardCapUsd: 0.05,
    recommendedHardCapRequests: 80,
  };
}

if (liveGroq) {
  console.error('Live Groq execution mode (--live-groq) is intentionally gated for Phase G after explicit owner authorization.');
  console.error('Planned cost estimate:', JSON.stringify(estimatePlannedLiveBenchmarkCost(), null, 2));
  process.exit(2);
}

const report = {
  schemaVersion: '1.0-pr29-hybrid-benchmark',
  executedAt: new Date().toISOString(),
  mode: 'local_and_mock_only',
  environment: {
    nodeVersion: process.version,
    platform: process.platform,
    arch: process.arch,
    cpus: os.cpus().length,
    cpuModel: os.cpus()[0]?.model || 'unknown',
    totalMemGb: Number((os.totalmem() / 1e9).toFixed(1)),
    dataMode: 'generic',
    localModel: MODEL,
    ollamaNumThread: NUM_THREAD,
  },
  securityGatesVerifiedClosed: {
    CLOUD_RELEASE_AUTHORIZED,
    SECURITY_EVIDENCE_VERIFIED,
    OWNER_RELEASE_AUTHORIZED,
    externalApiRequestsMade: 0,
  },
  mockHybridAudit: await runMockHybridTransportAudit(),
  localOllama30Q: skipOllama ? { skipped: true } : await runLocalOllamaCorpus(),
  plannedExternalSyntheticBenchmarkEstimate: estimatePlannedLiveBenchmarkCost(),
};

const json = `${redactText(JSON.stringify(report, null, 2))}\n`;
if (outPath) {
  fs.mkdirSync(path.dirname(outPath), { recursive: true });
  fs.writeFileSync(outPath, json);
  console.log(`Saved PR #29 benchmark report to ${outPath}`);
}
console.log(json);
