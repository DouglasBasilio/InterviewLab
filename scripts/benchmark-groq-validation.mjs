#!/usr/bin/env node
/**
 * PR-17C Controlled Synthetic Validation & Live Benchmark Harness.
 *
 * Safety invariants:
 * - Strictly enforces `INTERVIEWLAB_DATA_MODE=generic` with `INTERVIEWLAB_DATA_DIR=''` (zero private profile access).
 * - Uses ONLY synthetic generic software engineering questions plus synthetic local-only privacy/coding controls.
 * - Never prints, logs, or persists `GROQ_API_KEY`.
 * - Never modifies `spikes/llm-benchmark/results/raw.jsonl`; writes sanitized outputs to `logs/`.
 * - Never bypasses session budget (`LLM_CLOUD_SESSION_BUDGET_USD=0.10`, `LLM_CLOUD_SESSION_MAX_REQUESTS=30`).
 * - Refuses live Groq calls unless `--confirm-zdr` is passed AND `GROQ_API_KEY` is set in the local session.
 *
 * Usage:
 *   node scripts/benchmark-groq-validation.mjs --ollama-only
 *   node scripts/benchmark-groq-validation.mjs --all --confirm-zdr
 */

// Pin generic data mode BEFORE importing any server module (dotenv never overrides preset env vars).
process.env.INTERVIEWLAB_DATA_MODE = 'generic';
process.env.INTERVIEWLAB_DATA_DIR = '';
process.env.LOG_FILE = '0';
process.env.SKIP_WARMUP = '1';

import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const args = new Set(process.argv.slice(2));
const ollamaOnly = args.has('--ollama-only');
const runAll = args.has('--all');
const confirmZdr = args.has('--confirm-zdr');

if (!ollamaOnly && !runAll) {
  console.error('Usage:\n  node scripts/benchmark-groq-validation.mjs --ollama-only\n  node scripts/benchmark-groq-validation.mjs --all --confirm-zdr');
  process.exit(2);
}

const hasGroqKey = typeof process.env.GROQ_API_KEY === 'string' && process.env.GROQ_API_KEY.trim().length >= 12;
if (runAll) {
  if (!confirmZdr) {
    console.error('BLOCKED: Pass --confirm-zdr only after enabling Zero Data Retention (ZDR) in Groq Console Data Controls.');
    process.exit(2);
  }
  if (!hasGroqKey) {
    console.error('BLOCKED: Set session-scoped $env:GROQ_API_KEY via Read-Host -MaskInput before running --all.');
    process.exit(2);
  }
}

const SESSION_BUDGET_USD = '0.10';
const SESSION_MAX_REQUESTS = '30';

// 7 matched canonical synthetic generic questions (D1-verified).
// Budget reconciliation: 1 cold + 7 warm = 8 req/Groq model * 2 models = 16 benchmark reqs
// + up to 4 E2E validation reqs = 20 total cloud requests <= 30 session cap (~$0.002 << $0.10).
const MATCHED_QUESTIONS = [
  {
    id: 'Q1_DI',
    question: 'What is dependency injection?',
    expectedTopic: 'dependency_injection',
    anchors: ['dependenc', 'inject', 'decoupl', 'test', 'constructor', 'interface', 'inversion'],
  },
  {
    id: 'Q2_SOLID',
    question: 'Can you explain the SOLID principles?',
    expectedTopic: 'solid_principles',
    anchors: ['single responsibility', 'open', 'liskov', 'interface', 'dependency', 'maintain'],
  },
  {
    id: 'Q3_EVENTUAL',
    question: 'What is eventual consistency?',
    expectedTopic: 'eventual_consistency',
    anchors: ['converg', 'replica', 'update', 'availability', 'stale', 'distributed', 'delay'],
  },
  {
    id: 'Q4_CAP',
    question: 'Explain the CAP theorem.',
    expectedTopic: 'cap_theorem',
    anchors: ['consistency', 'availability', 'partition', 'trade', 'distributed', 'two'],
  },
  {
    id: 'Q5_OAUTH',
    question: 'Explain OAuth 2.0.',
    expectedTopic: 'oauth2',
    anchors: ['token', 'delegat', 'access', 'authoriz', 'credential', 'scope', 'resource'],
  },
  {
    id: 'Q6_SQL_NOSQL',
    question: 'What is the difference between SQL and NoSQL databases?',
    expectedTopic: 'sql_vs_nosql',
    anchors: ['schema', 'relational', 'table', 'document', 'scale', 'acid', 'flexible'],
  },
  {
    id: 'Q7_INDEXING',
    question: 'What is a database index?',
    expectedTopic: 'database_indexing',
    anchors: ['lookup', 'query', 'read', 'write', 'scan', 'b-tree', 'lookup', 'faster', 'storage'],
  },
];

// Synthetic local-only controls (MUST remain local Ollama or deterministic guard — 0 Groq calls).
const LOCAL_ONLY_CONTROLS = [
  { id: 'L1_PERSONAL', question: 'Tell me about a time you handled a production outage at Acme Fictional Corp.' },
  { id: 'L2_CODING', question: 'Write a C# function to reverse a linked list.' },
  { id: 'L3_SECRET', question: 'Explain OAuth 2.0 using authorization: Bearer synthetic_token_12345.' },
];

const { createApp } = await import('../server/app.mjs');
const { loadLlmConfig } = await import('../server/llm/config.mjs');
const { matchCanonicalCloudTopic } = await import('../server/llm/privacy.mjs');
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

/**
 * Deterministic spoken-English technical quality rubric (`v1.0-pr17c-spoken-tech`).
 * Transparent heuristic supplementing human technical review; does not replace expert judgment.
 */
function scoreAnswerQuality(text, anchors, { guarded = false, truncated = false } = {}) {
  const clean = String(text || '').trim();
  if (!clean) {
    return {
      rubricVersion: 'v1.0-pr17c-spoken-tech',
      topicCoverage: 0,
      spokenConciseness: 0,
      naturalSpokenForm: 0,
      factualBoundaryClean: 0,
      compositeScore: 0,
      wordCount: 0,
      sentenceCount: 0,
      avgWordsPerSentence: 0,
    };
  }
  const low = clean.toLowerCase();
  const words = clean.split(/\s+/).filter(Boolean);
  const sentences = clean.split(/(?<=[.!?])\s+/).filter(Boolean);
  const avgWords = sentences.length ? words.length / sentences.length : words.length;

  const uniqueAnchors = [...new Set(anchors)];
  const hits = uniqueAnchors.filter(a => low.includes(a)).length;
  const topicCoverage = Math.min(1, hits / Math.min(3, uniqueAnchors.length));

  const wordOk = words.length >= 20 && words.length <= 120 ? 1 : (words.length >= 12 && words.length <= 160 ? 0.6 : 0.25);
  const sentOk = avgWords <= 22 ? 1 : (avgWords <= 28 ? 0.6 : 0.25);
  const spokenConciseness = Number(((wordOk + sentOk) / 2).toFixed(2));

  const hasMarkdownOrMeta = /(?:^|\n)\s*(?:#|\* |- |\d+\.\s)|\b(?:you should mention|as an ai|here is|in summary)\b/i.test(clean);
  const naturalSpokenForm = hasMarkdownOrMeta ? 0.3 : 1;

  const fabricatedPersonal = /\b(?:at my (?:last|previous) (?:job|company|role)|i have \d+ years|in my experience at)\b/i.test(clean);
  const factualBoundaryClean = (!guarded && !truncated && !fabricatedPersonal) ? 1 : (truncated ? 0.5 : 0);

  const compositeScore = Math.round(
    (topicCoverage * 35) +
    (spokenConciseness * 25) +
    (naturalSpokenForm * 20) +
    (factualBoundaryClean * 20)
  );

  return {
    rubricVersion: 'v1.0-pr17c-spoken-tech',
    topicCoverage: Number(topicCoverage.toFixed(2)),
    spokenConciseness,
    naturalSpokenForm,
    factualBoundaryClean,
    compositeScore,
    wordCount: words.length,
    sentenceCount: sentences.length,
    avgWordsPerSentence: Number(avgWords.toFixed(1)),
  };
}

function requestJson(port, method, route, body) {
  return new Promise((resolve, reject) => {
    const payload = body !== undefined ? JSON.stringify(body) : null;
    const req = http.request({
      host: '127.0.0.1',
      port,
      method,
      path: route,
      headers: payload ? { 'content-type': 'application/json', 'content-length': Buffer.byteLength(payload) } : {},
    }, res => {
      let buf = '';
      res.on('data', c => { buf += c.toString('utf8'); });
      res.on('end', () => {
        let json = null;
        try { json = buf ? JSON.parse(buf) : null; } catch { /* ignore */ }
        resolve({ status: res.statusCode, body: json });
      });
    });
    req.on('error', reject);
    if (payload) req.write(payload);
    req.end();
  });
}

function postStreamMeasured(port, body) {
  return new Promise((resolve, reject) => {
    const started = performance.now();
    let clientFirstVisibleMs = null;
    const events = [];
    let buf = '';
    const req = http.request({
      host: '127.0.0.1',
      port,
      method: 'POST',
      path: '/api/answer-stream',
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
          if (ev.text && clientFirstVisibleMs === null) {
            clientFirstVisibleMs = Number((performance.now() - started).toFixed(2));
          }
          events.push(ev);
        }
      });
      res.on('end', () => {
        const clientTotalMs = Number((performance.now() - started).toFixed(2));
        resolve({ status: res.statusCode, events, clientFirstVisibleMs, clientTotalMs });
      });
    });
    req.on('error', reject);
    req.write(JSON.stringify(body));
    req.end();
  });
}

async function runModelBenchmark(port, { label, mode, cloudConsent, cloudModel }) {
  await requestJson(port, 'POST', '/api/llm/config', { mode, cloudConsent, cloudModel });
  const runs = [];
  const sequence = [
    { phase: 'cold', item: MATCHED_QUESTIONS[0] },
    ...MATCHED_QUESTIONS.map(item => ({ phase: 'warm', item })),
  ];

  for (const { phase, item } of sequence) {
    const canonical = matchCanonicalCloudTopic(item.question, 'en');
    const res = await postStreamMeasured(port, {
      question: item.question,
      mode: 'interview',
      language: 'en',
      resume: '',
      job: '',
      playbook: '',
    });
    const meta = res.events.find(e => e.meta)?.meta || null;
    const done = res.events.find(e => e.done) || null;
    const err = res.events.find(e => e.error)?.error || null;
    const text = res.events.filter(e => typeof e.text === 'string').map(e => e.text).join('').trim();
    const stats = done?.stats || {};
    const quality = scoreAnswerQuality(text, item.anchors, {
      guarded: Boolean(done?.guarded),
      truncated: Boolean(done?.truncated || done?.incomplete),
    });
    runs.push({
      phase,
      questionId: item.id,
      canonicalMatched: Boolean(canonical && canonical.topicId === item.expectedTopic),
      status: err || !done ? 'failed' : 'ok',
      error: err ? redactText(String(err)) : null,
      provider: meta?.provider || stats.provider || null,
      model: meta?.model || stats.model || null,
      routingReason: meta?.routingReason || null,
      fallback: meta?.fallback || null,
      finishReason: done?.finishReason || null,
      truncated: Boolean(done?.truncated || done?.incomplete),
      guarded: Boolean(done?.guarded),
      providerFirstMs: Number.isFinite(stats.modelFirstMs) ? Number(stats.modelFirstMs.toFixed(2)) : null,
      firstVisibleMs: Number.isFinite(stats.firstMs) ? Number(stats.firstMs.toFixed(2)) : null,
      clientFirstVisibleMs: res.clientFirstVisibleMs,
      totalMs: Number.isFinite(stats.totalMs) ? Number(stats.totalMs.toFixed(2)) : null,
      clientTotalMs: res.clientTotalMs,
      outputChars: text.length,
      outputWords: quality.wordCount,
      tokens: stats.usage || null,
      estimatedCostUsd: stats.estimatedCostUsd ?? null,
      costBasis: stats.costBasis ?? null,
      quality,
    });
  }

  const warm = runs.filter(r => r.phase === 'warm');
  const cold = runs.find(r => r.phase === 'cold') || null;
  const okWarm = warm.filter(r => r.status === 'ok');
  const totalInputTok = runs.reduce((s, r) => s + (r.tokens?.inputTokens || 0), 0);
  const totalOutputTok = runs.reduce((s, r) => s + (r.tokens?.outputTokens || 0), 0);
  const totalCostUsd = Number(runs.reduce((s, r) => s + (Number.isFinite(r.estimatedCostUsd) ? r.estimatedCostUsd : 0), 0).toFixed(8));

  return {
    label,
    sampleSizes: { cold: cold ? 1 : 0, warm: warm.length, total: runs.length },
    cold: cold ? {
      provider: cold.provider,
      model: cold.model,
      providerFirstMs: cold.providerFirstMs,
      firstVisibleMs: cold.firstVisibleMs,
      clientFirstVisibleMs: cold.clientFirstVisibleMs,
      totalMs: cold.totalMs,
      clientTotalMs: cold.clientTotalMs,
      qualityScore: cold.quality.compositeScore,
    } : null,
    warmSummary: {
      providerFirstMs: { p50: percentile(okWarm.map(r => r.providerFirstMs), 50), p95: percentile(okWarm.map(r => r.providerFirstMs), 95) },
      firstVisibleMs: { p50: percentile(okWarm.map(r => r.firstVisibleMs), 50), p95: percentile(okWarm.map(r => r.firstVisibleMs), 95) },
      clientFirstVisibleMs: { p50: percentile(okWarm.map(r => r.clientFirstVisibleMs), 50), p95: percentile(okWarm.map(r => r.clientFirstVisibleMs), 95) },
      totalMs: { p50: percentile(okWarm.map(r => r.totalMs), 50), p95: percentile(okWarm.map(r => r.totalMs), 95) },
      clientTotalMs: { p50: percentile(okWarm.map(r => r.clientTotalMs), 50), p95: percentile(okWarm.map(r => r.clientTotalMs), 95) },
      meanOutputChars: mean(okWarm.map(r => r.outputChars)),
      meanOutputWords: mean(okWarm.map(r => r.outputWords)),
      meanQualityScore: mean(okWarm.map(r => r.quality.compositeScore)),
      failureRate: Number((warm.filter(r => r.status !== 'ok').length / warm.length).toFixed(4)),
      truncationRate: Number((warm.filter(r => r.truncated).length / warm.length).toFixed(4)),
      canonicalRecognitionRate: Number((warm.filter(r => r.canonicalMatched).length / warm.length).toFixed(4)),
    },
    totals: {
      inputTokens: totalInputTok,
      outputTokens: totalOutputTok,
      estimatedCostUsd: totalCostUsd,
    },
    runs,
  };
}

async function runE2eChecks(port, { liveCloudEnabled }) {
  const checks = {};

  // 1. Prepared answer (zero LLM calls) — tested with synthetic prepared match check via /api/health & local control
  await requestJson(port, 'POST', '/api/llm/config', { mode: 'local', cloudConsent: false });
  const cfgLocal = await requestJson(port, 'GET', '/api/llm/config');
  checks.localModeDefaultSafe = cfgLocal.body.mode === 'local' && cfgLocal.body.effectiveCloudActive === false;

  // 2. Unsupported model rejection (HTTP 400)
  const badModel = await requestJson(port, 'POST', '/api/llm/config', { cloudModel: 'unsupported/model-999b' });
  checks.unsupportedModelRejected400 = badModel.status === 400;

  // 3. Browser cannot tamper server-only flags (HTTP 403)
  const tamper = await requestJson(port, 'POST', '/api/llm/config', { LLM_CONTROLLED_SYNTHETIC_VALIDATION: '1' });
  checks.browserTamperRejected403 = tamper.status === 403;

  // 4. Local-only routing for synthetic personal, coding, and secret-bearing questions even in hybrid + consent
  if (liveCloudEnabled) {
    await requestJson(port, 'POST', '/api/llm/config', { mode: 'hybrid', cloudConsent: true, cloudModel: 'openai/gpt-oss-20b' });
    const cfgBefore = (await requestJson(port, 'GET', '/api/llm/config')).body;
    const reqsBefore = cfgBefore.budget?.completedRequests ?? 0;

    checks.localOnlyControls = [];
    for (const ctrl of LOCAL_ONLY_CONTROLS) {
      const r = await postStreamMeasured(port, {
        question: ctrl.question,
        mode: 'interview',
        language: 'en',
        resume: '',
        job: '',
        playbook: '',
      });
      const meta = r.events.find(e => e.meta)?.meta || {};
      checks.localOnlyControls.push({
        id: ctrl.id,
        provider: meta.provider || meta.source || null,
        routingReason: meta.routingReason || null,
        stayedLocal: meta.provider !== 'groq',
      });
    }

    const cfgAfter = (await requestJson(port, 'GET', '/api/llm/config')).body;
    const reqsAfter = cfgAfter.budget?.completedRequests ?? 0;
    checks.localControlsConsumedZeroCloudReqs = reqsAfter === reqsBefore;

    // 5. Consent revocation returns immediately to local-only
    await requestJson(port, 'POST', '/api/llm/config', { cloudConsent: false });
    const afterRevoke = (await requestJson(port, 'GET', '/api/llm/config')).body;
    checks.consentRevocationEffective = afterRevoke.effectiveCloudActive === false && afterRevoke.cloudConsent === false;

    // 6. Return to local mode
    await requestJson(port, 'POST', '/api/llm/config', { mode: 'local', cloudConsent: false });
    const afterLocal = (await requestJson(port, 'GET', '/api/llm/config')).body;
    checks.returnedToLocalMode = afterLocal.mode === 'local' && afterLocal.effectiveCloudActive === false;
  }

  return checks;
}

const configEnv = runAll
  ? {
    ...process.env,
    INTERVIEWLAB_DATA_MODE: 'generic',
    INTERVIEWLAB_DATA_DIR: '',
    LLM_CONTROLLED_SYNTHETIC_VALIDATION: '1',
    LLM_MODE: 'hybrid',
    LLM_CLOUD_ENABLED: '1',
    LLM_FALLBACK_POLICY: 'local',
    LLM_CLOUD_SESSION_BUDGET_USD: SESSION_BUDGET_USD,
    LLM_CLOUD_SESSION_MAX_REQUESTS: SESSION_MAX_REQUESTS,
    GROQ_MODEL: 'openai/gpt-oss-20b',
  }
  : {
    INTERVIEWLAB_DATA_MODE: 'generic',
    INTERVIEWLAB_DATA_DIR: '',
    LLM_MODE: 'local',
    LLM_CLOUD_ENABLED: '0',
    LLM_FALLBACK_POLICY: 'local',
  };

const llmConfig = loadLlmConfig(configEnv, { runtimeDataMode: 'generic' });
if (runAll && !llmConfig.securityGate.syntheticValidationSession) {
  console.error('BLOCKED: Controlled synthetic validation session failed closed. Warnings:', llmConfig.warnings);
  process.exit(1);
}

const app = createApp({
  llmConfig,
  cloudConsent: false,
  match: () => null,
});

const server = http.createServer(app);
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
const port = server.address().port;

try {
  const health = (await requestJson(port, 'GET', '/api/health')).body;
  if (!health.ollamaOnline || !health.modelInstalled) {
    console.error(`Ollama unavailable or model missing: online=${health.ollamaOnline} modelInstalled=${health.modelInstalled} model=${health.model}`);
    process.exit(1);
  }

  const results = {
    executedAt: new Date().toISOString(),
    mode: runAll ? 'full_controlled_synthetic_live' : 'ollama_only_baseline',
    dataMode: 'generic',
    limitations: [
      'Matched synthetic generic software engineering corpus (n=7 warm + n=1 cold per model) reconciled with LLM_CLOUD_SESSION_MAX_REQUESTS=30 and LLM_CLOUD_SESSION_BUDGET_USD=0.10.',
      'Automated quality rubric (v1.0-pr17c-spoken-tech) is a deterministic heuristic supplementing human technical review.',
      'Does not measure ASR/Moonshine/Whisper latency or private-profile personal turns.',
    ],
    securityGate: health.llm.securityGate,
    models: [],
    e2eChecks: null,
    finalBudgetSnapshot: null,
  };

  console.log('Running Ollama qwen2.5:3b benchmark...');
  results.models.push(await runModelBenchmark(port, {
    label: 'ollama:qwen2.5:3b',
    mode: 'local',
    cloudConsent: false,
    cloudModel: 'openai/gpt-oss-120b',
  }));

  if (runAll) {
    console.log('Running Groq openai/gpt-oss-20b benchmark...');
    results.models.push(await runModelBenchmark(port, {
      label: 'groq:openai/gpt-oss-20b',
      mode: 'hybrid',
      cloudConsent: true,
      cloudModel: 'openai/gpt-oss-20b',
    }));

    console.log('Running Groq openai/gpt-oss-120b benchmark...');
    results.models.push(await runModelBenchmark(port, {
      label: 'groq:openai/gpt-oss-120b',
      mode: 'hybrid',
      cloudConsent: true,
      cloudModel: 'openai/gpt-oss-120b',
    }));
  }

  results.e2eChecks = await runE2eChecks(port, { liveCloudEnabled: runAll });
  results.finalBudgetSnapshot = (await requestJson(port, 'GET', '/api/llm/config')).body.budget;

  const logsDir = path.join(root, 'logs');
  fs.mkdirSync(logsDir, { recursive: true, mode: 0o700 });
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const outPath = path.join(logsDir, `pr17c-validation-${stamp}.json`);
  fs.writeFileSync(outPath, `${redactText(JSON.stringify(results, null, 2))}\n`, { mode: 0o600 });

  console.log(`\nSaved sanitized benchmark report to: ${outPath}`);
  for (const m of results.models) {
    console.log(`\n=== ${m.label} ===`);
    console.log(JSON.stringify({ cold: m.cold, warmSummary: m.warmSummary, totals: m.totals }, null, 2));
  }
  console.log('\n=== E2E CHECKS ===');
  console.log(JSON.stringify(results.e2eChecks, null, 2));
  console.log('\n=== FINAL BUDGET SNAPSHOT ===');
  console.log(JSON.stringify(results.finalBudgetSnapshot, null, 2));
} finally {
  server.closeAllConnections?.();
  await new Promise(resolve => server.close(resolve));
}
