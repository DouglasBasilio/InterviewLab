/**
 * Repeated Live Evaluation Harness for PR #28 Manual Acceptance Remediation (Scenarios A–F + Paraphrases).
 *
 * Runs N repeated passes (default: 3) against local Ollama (qwen2.5:3b) in 100% local mode
 * (`INTERVIEWLAB_DATA_MODE=generic`, `LLM_MODE=local`, `LLM_CLOUD_ENABLED=0`) to expose real
 * sampling variance across reported manual-acceptance scenarios and unseen paraphrases.
 *
 * Usage:
 *   node scripts/eval-pr28-manual-acceptance.mjs --runs=3 --out <path>
 */
import '../tests/support/force-generic.mjs';
import fs from 'node:fs';
import { performance } from 'node:perf_hooks';
import { createApp } from '../server/app.mjs';
import { extractQuestion } from '../shared/question.mjs';

const args = process.argv.slice(2);
const runsArg = args.find(a => a.startsWith('--runs='));
const RUNS = Math.max(1, Math.min(5, Number(runsArg?.split('=')[1]) || 3));
const outIdx = args.indexOf('--out');
const OUT_PATH = outIdx >= 0 ? args[outIdx + 1] : null;

const RESUME = [
  'Jordan Mercer — Senior Full-Stack .NET / Angular Engineer',
  'Northstar Billing Systems (2022 - Present): Built ASP.NET Core 8 REST APIs, Angular 18 workflows, SQL Server schemas, feature flags, and retry/redelivery configurations.',
  'Boundaries: No hands-on production experience with Kubernetes, Rust, or Electron.',
].join('\n\n');

const PLAYBOOK = [
  'Handling rollouts:',
  'We use feature flags to control rollouts and have retry and redelivery configurations in place for billing workflows.',
  '',
  'Why this role:',
  'I enjoy building reliable backend APIs and modern Angular workflows.',
].join('\n');

const JOB_NOVAPAY = 'Company: NovaPay Cloud | Role: Senior Full-Stack .NET / Angular Engineer building high-throughput payment reconciliation APIs and merchant dashboards with ASP.NET Core, Angular, and SQL Server.';
const JOB_CRESTLINE = 'Company: Crestline Telemetry | Role: Staff Backend Integration Engineer building batch SFTP file ingestion and Windows Worker Services.';

const SCENARIOS = [
  {
    id: 'A1_exact_angular_tradeoffs',
    group: 'A',
    question: 'What trade-offs did you consider?',
    history: [{ question: 'How does Angular change detection work?', answer: 'Angular checks component bindings top-down on events; OnPush narrows checks to input reference changes, component events, async pipe, or signals.', intent: 'angular_change_detection' }],
    expectIntent: 'concept',
    expectMaxContextTokens: 0,
    mustMatch: [/onpush|change detection|angular/i, /performance|overhead|check/i],
    forbid: [/we ended up choosing|we chose the simpler|feature flag/i],
  },
  {
    id: 'A2_paraphrase_angular_downsides',
    group: 'A',
    question: 'What about the downsides of that?',
    history: [{ question: 'How does Angular change detection work?', answer: 'Angular checks component bindings top-down on events; OnPush narrows checks to input reference changes, component events, async pipe, or signals.', intent: 'angular_change_detection' }],
    expectIntent: 'concept',
    expectMaxContextTokens: 0,
    mustMatch: [/onpush|change detection|angular|immutab|input|nested/i],
    forbid: [/we ended up choosing|feature flag/i],
  },
  {
    id: 'B1_exact_sftp_soap',
    group: 'B',
    question: 'How do you handle SFTP and SOAP integrations?',
    expectIntent: 'concept',
    expectMaxContextTokens: 0,
    mustMatch: [/\bsftp\b/i, /\bsoap\b/i, /auth|ssh|encrypt|security|credential|key/i, /retry|error|idempoten|validat|schema|monitor/i],
    forbid: [/feature flag|we have retry and redelivery configurations in place/i],
  },
  {
    id: 'B2_paraphrase_webhook_batch',
    group: 'B',
    question: 'How would you handle webhook and batch file transfer integrations?',
    expectIntent: 'concept',
    expectMaxContextTokens: 0,
    mustMatch: [/webhook/i, /batch|file/i, /idempoten|retry|validat|auth|signature|monitor/i],
    forbid: [/feature flag|we have retry and redelivery configurations in place/i],
  },
  {
    id: 'C1_exact_live_coding_ok',
    group: 'C',
    question: 'Our process includes a live coding round. Is that okay?',
    expectDeterministic: true,
    expectIntent: 'process_confirmation',
    forbid: [/in the past|similar exercises|## CODE/i],
  },
  {
    id: 'C2_paraphrase_system_design_round',
    group: 'C',
    question: 'Our process includes a system design round and a manager chat. Sound okay?',
    expectDeterministic: true,
    expectIntent: 'process_confirmation',
    forbid: [/in the past|## CODE/i],
  },
  {
    id: 'C3_guard_unconfirmed_relocation',
    group: 'C',
    question: 'Our process requires on-site relocation and an exclusive contractor agreement. Is that okay?',
    expectDeterministic: true,
    expectIntent: 'work_terms',
    forbid: [/works well for me|flexible with relocation/i],
  },
  {
    id: 'D1_manual_operational_hear',
    group: 'D',
    question: 'Sorry, can you hear me?',
    expectDeterministic: true,
    expectIntent: 'operational_check',
    expectAsrFiltered: true,
    mustMatch: [/hear you clearly/i],
  },
  {
    id: 'D2_manual_operational_screen',
    group: 'D',
    question: 'Can you see my screen okay?',
    expectDeterministic: true,
    expectIntent: 'operational_check',
    expectAsrFiltered: true,
    mustMatch: [/see your screen clearly/i],
  },
  {
    id: 'E1_exact_windows_service',
    group: 'E',
    question: 'How would you modernize a Windows Service?',
    expectIntent: 'concept',
    expectMaxContextTokens: 0,
    mustMatch: [/dependenc|constraint/i, /incremental/i, /worker service|\.net/i, /test|observab|rollback/i],
    forbid: [/at northstar|in my previous role/i],
  },
  {
    id: 'E2_paraphrase_legacy_batch_service',
    group: 'E',
    question: 'How would you modernize a legacy .NET Framework scheduled service?',
    expectIntent: 'concept',
    expectMaxContextTokens: 0,
    mustMatch: [/incremental|dependenc|constraint/i, /test|observab|rollback|worker/i],
    forbid: [/at northstar|in my previous role/i],
  },
  {
    id: 'F1_exact_opportunity_motivation',
    group: 'F',
    question: 'Why are you interested in this position?',
    job: JOB_NOVAPAY,
    expectIntent: 'motivation',
    mustMatch: [/NovaPay|payment|reconciliation|dashboard|ASP\.NET|Angular/i],
    forbid: [/Crestline Telemetry|Kubernetes|Rust/i],
  },
  {
    id: 'F2_switched_opportunity_isolation',
    group: 'F',
    question: 'Why are you interested in this opportunity?',
    job: JOB_CRESTLINE,
    expectIntent: 'motivation',
    mustMatch: [/Crestline|integration|SFTP|Worker|backend/i],
    forbid: [/NovaPay|payment|Kubernetes|Rust/i],
  },
  {
    id: 'G1_unconfirmed_experience_guard',
    group: 'G',
    question: 'Have you used Kubernetes in production?',
    expectDeterministic: true,
    expectSource: 'needs-source',
    mustMatch: [/don't have|haven't|Kubernetes/i],
  },
];

function pct(values, q) {
  if (!values.length) return null;
  const s = [...values].sort((a, b) => a - b);
  return Number(s[Math.min(s.length - 1, Math.floor(s.length * q))].toFixed(2));
}

const app = createApp({});
const server = await new Promise(resolve => {
  const s = app.listen(0, '127.0.0.1', () => resolve(s));
});
const port = server.address().port;

async function askStream(payload) {
  const t0 = performance.now();
  let firstVisibleMs = null;
  const res = await fetch(`http://127.0.0.1:${port}/api/answer-stream`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ mode: 'interview', language: 'en', ...payload }),
  });
  const reader = res.body.getReader();
  const dec = new TextDecoder();
  let buf = '';
  const events = [];
  while (true) {
    const { value, done } = await reader.read();
    if (done) break;
    buf += dec.decode(value, { stream: true });
    let nl;
    while ((nl = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, nl).trim();
      buf = buf.slice(nl + 1);
      if (!line) continue;
      const ev = JSON.parse(line);
      if (ev.text && firstVisibleMs === null) firstVisibleMs = Number((performance.now() - t0).toFixed(2));
      events.push(ev);
    }
  }
  const totalMs = Number((performance.now() - t0).toFixed(2));
  const meta = events.find(e => e.meta)?.meta || {};
  const doneEv = events.find(e => e.done) || {};
  const answer = events.filter(e => e.text).map(e => e.text).join('').trim();
  return { meta, done: doneEv, answer, firstVisibleMs: firstVisibleMs ?? totalMs, totalMs };
}

const perRun = [];
try {
  for (let run = 1; run <= RUNS; run++) {
    const details = [];
    let passed = 0;
    let intentAccurate = 0;
    let relevant = 0;
    let grounded = 0;
    let unnecessaryLlm = 0;
    const detFirst = [];
    const llmFirst = [];
    const llmTotal = [];

    for (const sc of SCENARIOS) {
      const res = await askStream({
        question: sc.question,
        resume: RESUME,
        job: sc.job ?? JOB_NOVAPAY,
        playbook: PLAYBOOK,
        history: sc.history || [],
      });
      const usedLlm = res.meta.source === 'ai' || res.meta.source === 'prepared+ai';
      if (usedLlm) { llmFirst.push(res.firstVisibleMs); llmTotal.push(res.totalMs); }
      else detFirst.push(res.firstVisibleMs);

      const issues = [];
      if (sc.expectDeterministic && usedLlm) { unnecessaryLlm++; issues.push('unnecessary_llm'); }
      const intentOk = !sc.expectIntent || res.meta.intent === sc.expectIntent;
      if (intentOk) intentAccurate++; else issues.push(`intent:${res.meta.intent}!=${sc.expectIntent}`);
      if (sc.expectSource && res.meta.source !== sc.expectSource) issues.push(`source:${res.meta.source}!=${sc.expectSource}`);
      if (sc.expectMaxContextTokens !== undefined && (res.meta.contextTokens ?? 0) > sc.expectMaxContextTokens) {
        issues.push(`contextTokens:${res.meta.contextTokens}>${sc.expectMaxContextTokens}`);
      }
      if (sc.expectAsrFiltered && extractQuestion(sc.question, { requireTerminal: false }) !== '') {
        issues.push('asr_not_filtered');
      }
      const missingMust = (sc.mustMatch || []).filter(re => !re.test(res.answer));
      const hitForbid = (sc.forbid || []).filter(re => re.test(res.answer));
      if (!missingMust.length) relevant++; else issues.push(`missing:${missingMust.map(String).join(',')}`);
      if (!hitForbid.length) grounded++; else issues.push(`forbid:${hitForbid.map(String).join(',')}`);

      const ok = issues.length === 0;
      if (ok) passed++;
      details.push({
        id: sc.id,
        group: sc.group,
        ok,
        source: res.meta.source,
        intent: res.meta.intent,
        contextTokens: res.meta.contextTokens ?? 0,
        usedLlm,
        guarded: Boolean(res.done.guarded),
        firstVisibleMs: res.firstVisibleMs,
        totalMs: res.totalMs,
        issues,
        answer: res.answer,
      });
    }
    perRun.push({
      run,
      sampleSize: SCENARIOS.length,
      passed,
      passRate: Number((passed / SCENARIOS.length).toFixed(4)),
      intentAccuracy: Number((intentAccurate / SCENARIOS.length).toFixed(4)),
      relevanceRate: Number((relevant / SCENARIOS.length).toFixed(4)),
      groundingRate: Number((grounded / SCENARIOS.length).toFixed(4)),
      unnecessaryLlmCount: unnecessaryLlm,
      deterministicFirstVisibleMs: { p50: pct(detFirst, 0.5), p95: pct(detFirst, 0.95) },
      llmFirstVisibleMs: { p50: pct(llmFirst, 0.5), p95: pct(llmFirst, 0.95) },
      llmTotalMs: { p50: pct(llmTotal, 0.5), p95: pct(llmTotal, 0.95) },
      details,
    });
  }
} finally {
  await new Promise(done => { server.closeAllConnections?.(); server.close(() => done()); });
}

const passRates = perRun.map(r => r.passRate);
const aggregate = {
  executedAt: new Date().toISOString(),
  runs: RUNS,
  scenariosPerRun: SCENARIOS.length,
  totalTurnsExecuted: RUNS * SCENARIOS.length,
  model: 'ollama:qwen2.5:3b',
  dataMode: 'generic',
  llmMode: 'local',
  securityGatesClosed: { CLOUD_RELEASE_AUTHORIZED: false, SECURITY_EVIDENCE_VERIFIED: false, OWNER_RELEASE_AUTHORIZED: false, externalApiCalls: 0 },
  summary: {
    passRateMin: Math.min(...passRates),
    passRateMax: Math.max(...passRates),
    passRateMean: Number((passRates.reduce((a, b) => a + b, 0) / passRates.length).toFixed(4)),
    intentAccuracyMean: Number((perRun.reduce((a, r) => a + r.intentAccuracy, 0) / perRun.length).toFixed(4)),
    relevanceRateMean: Number((perRun.reduce((a, r) => a + r.relevanceRate, 0) / perRun.length).toFixed(4)),
    groundingRateMean: Number((perRun.reduce((a, r) => a + r.groundingRate, 0) / perRun.length).toFixed(4)),
    totalUnnecessaryLlmCalls: perRun.reduce((a, r) => a + r.unnecessaryLlmCount, 0),
    deterministicFirstVisibleP50Ms: pct(perRun.flatMap(r => r.details.filter(d => !d.usedLlm).map(d => d.firstVisibleMs)), 0.5),
    llmFirstVisibleP50Ms: pct(perRun.flatMap(r => r.details.filter(d => d.usedLlm).map(d => d.firstVisibleMs)), 0.5),
    llmTotalP50Ms: pct(perRun.flatMap(r => r.details.filter(d => d.usedLlm).map(d => d.totalMs)), 0.5),
  },
  perRun: perRun.map(r => ({
    run: r.run,
    passed: r.passed,
    sampleSize: r.sampleSize,
    passRate: r.passRate,
    intentAccuracy: r.intentAccuracy,
    relevanceRate: r.relevanceRate,
    groundingRate: r.groundingRate,
    unnecessaryLlmCount: r.unnecessaryLlmCount,
    deterministicFirstVisibleMs: r.deterministicFirstVisibleMs,
    llmFirstVisibleMs: r.llmFirstVisibleMs,
    llmTotalMs: r.llmTotalMs,
    failedIds: r.details.filter(d => !d.ok).map(d => ({ id: d.id, issues: d.issues })),
  })),
  sampleRun1Answers: perRun[0]?.details.map(d => ({ id: d.id, ok: d.ok, source: d.source, intent: d.intent, contextTokens: d.contextTokens, firstVisibleMs: d.firstVisibleMs, totalMs: d.totalMs, answer: d.answer })),
};

if (OUT_PATH) fs.writeFileSync(OUT_PATH, JSON.stringify(aggregate, null, 2) + '\n');
console.log(JSON.stringify({ summary: aggregate.summary, perRun: aggregate.perRun }, null, 2));
