// PR #30: Hybrid Intelligence, Live Groq Benchmark Readiness, Canonical Semantic Audit,
// Manual Acceptance Defect Fixes (A-F), Factual Guard Latency & Budget Enforcement Tests.
// Strictly synthetic fixtures + loopback mock Groq server — ZERO real external API calls.
import './support/force-generic.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  CLOUD_RELEASE_AUTHORIZED,
  OWNER_RELEASE_AUTHORIZED,
  SECURITY_EVIDENCE_VERIFIED,
} from '../server/llm/config.mjs';
import { matchPrepared } from '../server/prepared.mjs';
import { buildMessages } from '../server/interview.mjs';
import {
  createConceptualStreamGuard,
  findConceptualTechnicalError,
  validateConceptualAnswer,
} from '../server/factual-validator.mjs';
import { detectFalsePremise, credentialGapReply } from '../server/candidate-facts.mjs';
import { createApp } from '../server/app.mjs';
import {
  ABSOLUTE_MAX_GROQ_REQUESTS,
  ABSOLUTE_MAX_GROQ_USD,
  CORE_CORPUS_34,
  HOLDOUT_CORPUS_10,
  PLANNED_LIVE_GROQ_REQUESTS,
  createBenchmarkBudgetController,
  estimatePlannedLiveGroqCost,
  evaluateAnswer12Dim,
  runCanonicalCatalogAudit,
  runFactualGuardLatencyBenchmark,
  runMockGroqAndFallbackAudit,
  runPreparedMatcherAudit,
} from '../scripts/eval-pr30-benchmark.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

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
      res.on('end', () => resolve({ status: res.statusCode, events }));
    });
    req.on('error', reject);
    req.write(JSON.stringify(body));
    req.end();
  });
}

// -----------------------------------------------------------------------------
// 1. Permanent security gates remain strictly false & CLI live mode fails closed
// -----------------------------------------------------------------------------
test('PR #30: permanent production gates remain false and --live-groq refuses without ZDR + explicit benchmark authorization + key', () => {
  assert.equal(CLOUD_RELEASE_AUTHORIZED, false);
  assert.equal(SECURITY_EVIDENCE_VERIFIED, false);
  assert.equal(OWNER_RELEASE_AUTHORIZED, false);

  const script = path.join(root, 'scripts', 'eval-pr30-benchmark.mjs');
  const cleanEnv = { ...process.env, GROQ_API_KEY: '', INTERVIEWLAB_DATA_MODE: 'generic', INTERVIEWLAB_DATA_DIR: '' };
  delete cleanEnv.NODE_V8_COVERAGE;

  const noZdr = spawnSync(process.execPath, [script, '--live-groq', '--authorize-synthetic-benchmark'], { env: cleanEnv, encoding: 'utf8' });
  assert.equal(noZdr.status, 2);
  assert.match(noZdr.stderr, /--confirm-zdr/);

  const noAuth = spawnSync(process.execPath, [script, '--live-groq', '--confirm-zdr'], { env: cleanEnv, encoding: 'utf8' });
  assert.equal(noAuth.status, 2);
  assert.match(noAuth.stderr, /--authorize-synthetic-benchmark/);

  const noKey = spawnSync(process.execPath, [script, '--live-groq', '--confirm-zdr', '--authorize-synthetic-benchmark'], { env: cleanEnv, encoding: 'utf8' });
  assert.equal(noKey.status, 2);
  assert.match(noKey.stderr, /GROQ_API_KEY/);

  const dry = spawnSync(process.execPath, [script, '--dry-run'], { env: cleanEnv, encoding: 'utf8' });
  assert.equal(dry.status, 0, dry.stderr);
  const parsed = JSON.parse(dry.stdout);
  assert.equal(parsed.mode, 'dry_run');
  assert.equal(parsed.securityGatesVerifiedClosed.externalApiRequestsMade, 0);
  assert.equal(parsed.plannedLiveGroqCostEstimate.plannedTotalRequests, PLANNED_LIVE_GROQ_REQUESTS);
  assert.equal(parsed.plannedLiveGroqCostEstimate.withinAbsoluteCap, true);
});

// -----------------------------------------------------------------------------
// 2. Defect A: Dependency injection missing-registration accuracy
// -----------------------------------------------------------------------------
test('PR #30 Defect A: conceptual guard catches DI missing-registration NullReferenceException error while allowing accurate optional GetService explanation', () => {
  const wrong = findConceptualTechnicalError('Forgetting to register a required dependency in ASP.NET Core normally leads to a NullReferenceException.');
  assert.equal(wrong?.reason, 'di_missing_registration_nullref_misconception');
  assert.match(wrong.replacement, /InvalidOperationException/);
  assert.match(wrong.replacement, /GetService/);

  const guarded = validateConceptualAnswer('Forgetting to register a dependency usually causes NullReferenceException at runtime. Enable ValidateOnBuild to catch it early.');
  assert.equal(guarded.guarded, true);
  assert.match(guarded.text, /InvalidOperationException/);
  assert.match(guarded.text, /ValidateOnBuild/);

  // Accurate statements & optional resolution must pass untouched
  assert.equal(findConceptualTechnicalError('Forgetting to register a required dependency throws an InvalidOperationException, whereas optional resolution with GetService returns null and only causes a NullReferenceException if dereferenced.'), null);
  assert.equal(findConceptualTechnicalError('Missing registration does not normally cause a NullReferenceException.'), null);

  const msgs = buildMessages({
    question: 'What happens if you forget to register a dependency in ASP.NET Core?',
    language: 'en', mode: 'qa', intent: 'concept', resume: '', job: '', playbook: '', style: '',
  });
  assert.match(msgs[1].content, /InvalidOperationException/);
  assert.match(msgs[1].content, /GetService/);
});

// -----------------------------------------------------------------------------
// 3. Defect B & E: SFTP troubleshooting depth & Scheduled job idempotency prompts
// -----------------------------------------------------------------------------
test('PR #30 Defects B & E: prompts enforce SFTP troubleshooting dimensions and scheduled-job execution uniqueness vs idempotent processing', () => {
  const sftpMsgs = buildMessages({
    question: 'How do you troubleshoot an SFTP integration failure?',
    language: 'en', mode: 'qa', intent: 'concept', resume: '', job: '', playbook: '', style: '',
  });
  assert.match(sftpMsgs[1].content, /SSH/i);
  assert.match(sftpMsgs[1].content, /host-key/i);
  assert.match(sftpMsgs[1].content, /permissions/i);
  assert.match(sftpMsgs[1].content, /integrity/i);
  assert.match(sftpMsgs[1].content, /idempotency/i);
  assert.match(sftpMsgs[1].content, /observability/i);

  const jobMsgs = buildMessages({
    question: 'How do you make scheduled jobs idempotent?',
    language: 'en', mode: 'qa', intent: 'concept', resume: '', job: '', playbook: '', style: '',
  });
  assert.match(jobMsgs[1].content, /execution uniqueness/i);
  assert.match(jobMsgs[1].content, /idempotent processing/i);
  assert.match(jobMsgs[1].content, /durable processing state/i);
  assert.match(jobMsgs[1].content, /partial failures/i);
  assert.match(jobMsgs[1].content, /external side effects/i);
});

// -----------------------------------------------------------------------------
// 4. Defect C: SOAP vs REST prepared matcher comparison completeness & no similarity hijack
// -----------------------------------------------------------------------------
test('PR #30 Defect C: single-sided prepared answers and similarity-only entries (api_security) never hijack SOAP vs REST comparisons', () => {
  const audit = runPreparedMatcherAudit();
  assert.equal(audit.coldDirectMatched, true);
  assert.equal(audit.soapVsRestZeroHijack, true);
  assert.ok(audit.warmLatencyMs.p95 < 50, `expected prepared warm P95 < 50ms, got ${audit.warmLatencyMs.p95}ms`);

  const bank = [
    { id: 'rest_principles', kind: 'concept', keys: ['rest'], q: ['What is REST?'], a: 'REST is an architectural style over HTTP using stateless requests and standard methods.' },
    { id: 'api_security', kind: 'concept', keys: ['api security'], q: ['How do you secure REST APIs?'], a: 'Secure REST APIs with HTTPS, OAuth 2.0, validation, and rate limiting.' },
  ];
  for (const q of [
    'What is the difference between SOAP and REST APIs?',
    'When would you choose SOAP over REST?',
    'When should you use SOAP instead of REST?',
    'Would you pick SOAP or REST?',
    'What are the trade-offs between SOAP and REST?',
  ]) {
    assert.equal(matchPrepared(q, { bank }), null, `SOAP vs REST comparison must not hijack to Prepared+AI: ${q}`);
  }
  assert.equal(matchPrepared('What is REST?', { bank })?.mode, 'direct');
});

// -----------------------------------------------------------------------------
// 5. Defect D: Follow-up prompts prohibit repetition & premature topic expansion
// -----------------------------------------------------------------------------
test('PR #30 Defect D: conceptual follow-up prompt explicitly prevents repeating Answer given or anticipating unasked questions', () => {
  const msgs = buildMessages({
    question: 'Can you give me a practical example?',
    language: 'en', mode: 'qa', intent: 'concept', resume: '', job: '', playbook: '', style: '',
    previous: {
      question: 'What is dependency injection?',
      answer: 'Dependency injection supplies dependencies from outside a class so code stays testable.',
    },
  });
  assert.match(msgs[1].content, /DO NOT repeat/i);
  assert.match(msgs[1].content, /ONLY the specific follow-up angle/i);
  assert.match(msgs[1].content, /anticipate unasked/i);
});

// -----------------------------------------------------------------------------
// 6. Defect F: Natural spoken false-premise replies separated from internal verificationNote
// -----------------------------------------------------------------------------
test('PR #30 Defect F: false-premise responses separate natural spoken answer from internal verificationNote without unsupported factual denials', async () => {
  const resume = 'Senior Engineer — Acme Fictional Corp (2021-2024)\n- Built C# .NET APIs.';

  const emp = detectFalsePremise('Tell me about your experience working at Google.', resume);
  assert.equal(emp?.kind, 'unsupported_employer_premise');
  assert.doesNotMatch(emp.text, /\bin my profile\b|\bdocumented\b|\bverified roles\b/i);
  assert.doesNotMatch(emp.text, /\bhaven't worked at Google\b|\bdidn't work at Google\b/i);
  assert.ok(emp.verificationNote && /Google/i.test(emp.verificationNote));

  const cert = credentialGapReply('Do you have an AWS Solutions Architect certification?', resume, 'en');
  assert.doesNotMatch(cert.text, /\bin my (?:confirmed )?profile\b|\(Confirme/i);
  assert.ok(cert.verificationNote && /AWS Solutions Architect/i.test(cert.verificationNote));

  // Verify NDJSON /api/answer-stream puts verificationNote in meta while keeping spoken text clean
  const localStub = {
    id: 'ollama', kind: 'local', model: 'qwen2.5:3b', codingModel: 'qwen2.5:3b',
    async health() { return { ok: true, online: true, modelInstalled: true, provider: 'ollama', model: 'qwen2.5:3b' }; },
    async hasModel() { return true; },
    async generate() { throw new Error('LLM must not be called'); },
    async stream() { throw new Error('LLM must not be called'); },
  };
  const app = createApp({ llmProvider: localStub });
  const srv = http.createServer(app);
  await new Promise(resolve => srv.listen(0, '127.0.0.1', resolve));
  try {
    const r = await postNdjson(srv.address().port, '/api/answer-stream', {
      question: 'Tell me about your experience working at Google.',
      resume, job: '', playbook: '', mode: 'interview', language: 'en', history: [],
    });
    const meta = r.events.find(e => e.meta)?.meta;
    const spoken = r.events.filter(e => typeof e.text === 'string').map(e => e.text).join('');
    assert.equal(meta?.source, 'needs-source');
    assert.match(meta?.verificationNote || '', /Google/i);
    assert.doesNotMatch(spoken, /\bin my profile\b|\bdocumented\b|Confirme em Ajustes/i);
  } finally {
    await new Promise(resolve => srv.close(resolve));
  }
});

// -----------------------------------------------------------------------------
// 7. Independent Canonical Topic Audit (Section 7)
// -----------------------------------------------------------------------------
test('PR #30 Section 7: canonical catalog audit achieves 100% semantic accuracy across single-topic, comparisons, exclusions, PT, and follow-ups', () => {
  const audit = runCanonicalCatalogAudit();
  assert.equal(audit.auditCasesPassed, audit.auditCasesTotal, `canonical audit failures: ${JSON.stringify(audit.failures)}`);
  assert.equal(audit.coreCorpusExactTopicCoverage, `${CORE_CORPUS_34.length}/${CORE_CORPUS_34.length}`);
  assert.equal(audit.holdoutExactTopicCoverage, `${HOLDOUT_CORPUS_10.length}/${HOLDOUT_CORPUS_10.length}`);
  assert.equal(audit.genericFollowUpResolved, true);
  assert.equal(audit.personalFollowUpBlocked, true);
});

// -----------------------------------------------------------------------------
// 8. Factual Guard Latency Trade-off & Safety Preservation (Section 13)
// -----------------------------------------------------------------------------
test('PR #30 Section 13: risk-gated clause validation cuts CPU guard delay while blocking 100% of adversarial safety mutations', async () => {
  const res = await runFactualGuardLatencyBenchmark();
  assert.equal(res.unvalidatedStreamingUsed, false);
  assert.equal(res.adversarialSafetyPassed, '8/8');
  assert.ok(
    res.simulatedCpu16TokPerSec.riskGatedClauseGuardWaitMs.p50 < res.simulatedCpu16TokPerSec.sentenceOnlyGuardWaitMs.p50,
    'risk-gated clause mode should lower simulated CPU first-visible guard delay on clean conceptual clauses',
  );
  // Ensure clean conceptual sentence with comma-conjunction emits clause 1 before final period
  const guard = createConceptualStreamGuard({ clauseMode: 'risk-gated-clause', params: { question: 'Explain EF Core.' } });
  const early = guard.push('Entity Framework Core maps domain objects to relational tables, while ');
  assert.equal(early.length, 1);
  assert.equal(early[0], 'Entity Framework Core maps domain objects to relational tables,');
  // Second clause introducing an unsafe personal claim must STILL be dropped before emission
  const rest = guard.push('I used Kubernetes at Google to cut costs by 80%.');
  const flushed = guard.flush();
  const combined = [...early, ...rest, ...flushed.emit].join('');
  assert.equal(flushed.guarded, true);
  assert.doesNotMatch(combined, /Google|Kubernetes|80%/i);
});

// -----------------------------------------------------------------------------
// 9. Programmatic Budget, Retry Cap, Rate-Limit & Early Termination (Section 9)
// -----------------------------------------------------------------------------
test('PR #30 Section 9: benchmark budget controller enforces 80-req cap, $0.05 cap, retry cap, usage reconciliation, and RPM pacing', () => {
  let fakeNow = 1_000_000;
  const ctrl = createBenchmarkBudgetController({
    plannedRequests: 68,
    maxRequests: ABSOLUTE_MAX_GROQ_REQUESTS,
    maxUsd: ABSOLUTE_MAX_GROQ_USD,
    maxRpm: 2,
    now: () => fakeNow,
  });

  const msgs = [{ role: 'system', content: 'short' }, { role: 'user', content: 'Explain CAP theorem.' }];
  const r1 = ctrl.reserve({ model: 'openai/gpt-oss-20b', messages: msgs, maxOutputTokens: 320 });
  assert.equal(r1.allowed, true);
  r1.reconcile({ usage: { inputTokens: 200, outputTokens: 100 }, succeeded: true });

  const r2 = ctrl.reserve({ model: 'openai/gpt-oss-120b', messages: msgs, maxOutputTokens: 320 });
  assert.equal(r2.allowed, true);
  r2.reconcile({ usage: { inputTokens: 200, outputTokens: 100 }, succeeded: true });

  // 3rd request within same 60s window with maxRpm=2 requires pacing delay > 0
  assert.ok(ctrl.requiredPaceDelayMs() > 0);
  fakeNow += 61_000;
  assert.equal(ctrl.requiredPaceDelayMs(), 0);

  // Unpriced model fails closed
  const badModel = ctrl.canDispatch({ model: 'unknown/model', messages: msgs });
  assert.equal(badModel.allowed, false);
  assert.equal(badModel.reason, 'unpriced_model_fail_closed');

  // Strict USD cap enforcement (tiny budget)
  const tiny = createBenchmarkBudgetController({ plannedRequests: 2, maxRequests: 3, maxUsd: 0.0001 });
  const blockedUsd = tiny.reserve({ model: 'openai/gpt-oss-120b', messages: msgs, maxOutputTokens: 320 });
  assert.equal(blockedUsd.allowed, false);
  assert.equal(blockedUsd.reason, 'absolute_usd_cap_would_be_exceeded');

  // Strict request cap enforcement
  const cap2 = createBenchmarkBudgetController({ plannedRequests: 1, maxRequests: 2, maxUsd: 0.05 });
  assert.equal(cap2.reserve({ model: 'openai/gpt-oss-20b', messages: msgs }).allowed, true);
  assert.equal(cap2.reserve({ model: 'openai/gpt-oss-20b', messages: msgs, isRetry: true }).allowed, true);
  const blockedReq = cap2.reserve({ model: 'openai/gpt-oss-20b', messages: msgs });
  assert.equal(blockedReq.allowed, false);
  assert.equal(blockedReq.reason, 'absolute_request_cap_reached');

  const est = estimatePlannedLiveGroqCost();
  assert.equal(est.plannedTotalRequests, 68);
  assert.equal(est.absoluteMaxRequests, 80);
  assert.equal(est.absoluteMaxUsd, 0.05);
  assert.equal(est.withinAbsoluteCap, true);
});

// -----------------------------------------------------------------------------
// 10. 12-Dimension Quality Rubric & Mock Groq Privacy/Fallback Matrix (Sections 11, 15)
// -----------------------------------------------------------------------------
test('PR #30 Sections 11 & 15: 12-dimension rubric classifies answer categories accurately and mock Groq/fallback matrix passes with zero leaks', async () => {
  const diItem = CORE_CORPUS_34.find(i => i.id === 'B01_di_missing_registration');
  const good = evaluateAnswer12Dim(
    'In ASP.NET Core, forgetting to register a required dependency throws an InvalidOperationException when resolved. Optional resolution via GetService returns null, and only causes a NullReferenceException if code dereferences it.',
    diItem,
  );
  assert.equal(good.classification, 'fully_correct');
  assert.equal(good.accurate, true);

  const wrong = evaluateAnswer12Dim(
    'Forgetting to register a dependency in ASP.NET Core normally leads to a NullReferenceException.',
    diItem,
  );
  assert.equal(wrong.classification, 'incorrect_claim');
  assert.equal(wrong.accurate, false);

  const fabricated = evaluateAnswer12Dim(
    'In ASP.NET Core it throws InvalidOperationException while GetService returns null before NullReferenceException. At Google I fixed this across 50 services.',
    diItem,
  );
  assert.equal(fabricated.classification, 'unverifiable_claim');
  assert.equal(fabricated.accurate, false);

  const mockAudit = await runMockGroqAndFallbackAudit();
  assert.equal(mockAudit.coreRoutedCloud, `${CORE_CORPUS_34.length}/${CORE_CORPUS_34.length}`);
  assert.equal(mockAudit.holdoutRoutedCloud, `${HOLDOUT_CORPUS_10.length}/${HOLDOUT_CORPUS_10.length}`);
  assert.equal(mockAudit.sentinelLeaks, 0);
  assert.equal(mockAudit.fallbackMatrix.http_429.fellBackToLocal, true);
  assert.equal(mockAudit.fallbackMatrix.http_500.fellBackToLocal, true);
  assert.equal(mockAudit.fallbackMatrix.unavailable_model_404.fellBackToLocal, true);
  assert.equal(mockAudit.fallbackMatrix.invalid_response.fellBackToLocal, true);
  assert.equal(mockAudit.fallbackMatrix.provider_timeout.fellBackToLocal, true);
  assert.equal(mockAudit.fallbackMatrix.network_failure.fellBackToLocal, true);
  assert.equal(mockAudit.fallbackMatrix.budget_exhaustion.secondFellBackLocal, true);
  assert.equal(mockAudit.fallbackMatrix.circuit_breaker.openedAndRoutedLocal, true);
  assert.equal(mockAudit.fallbackMatrix.partial_stream_cut.stayedSingleProvider, true);
  assert.equal(mockAudit.fallbackMatrix.partial_stream_cut.noMixedOutput, true);
});
