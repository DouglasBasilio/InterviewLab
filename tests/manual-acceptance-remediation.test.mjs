// Dedicated manual-acceptance remediation regression suite for PR #28 (Scenarios A–F).
// Separates deterministic pipeline tests from live LLM evaluations; uses 100% synthetic data and zero external calls.
import './support/force-generic.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createApp } from '../server/app.mjs';
import { extractQuestion } from '../shared/question.mjs';
import { detectCoding } from '../shared/coding.mjs';
import { isContextualFollowUp, needsAntecedentClarification } from '../shared/followup.mjs';
import { isTechnicalApproach } from '../server/technical-intent.mjs';
import { classifyQuestion, prepareRequest } from '../server/context.mjs';
import { processConfirmationReply, workTermsReply, operationalSocialReply } from '../server/candidate-facts.mjs';
import { buildInput, asksPersonalExperience, experienceSubject, unverifiedDetails } from '../server/interview.mjs';
import { CHROME_BIN } from './helpers/chromium.mjs';
import { findEmployerViolation, isUnsafeConceptualSentence } from '../server/factual-validator.mjs';

const RESUME_SYNTH = [
  'Jordan Mercer — Senior Full-Stack .NET / Angular Engineer',
  'Northstar Billing Systems (2022 - Present): Built ASP.NET Core 8 REST APIs, Angular 18 workflows, SQL Server schemas, feature flags, and retry/redelivery configurations.',
  'Boundaries: No production experience with Kubernetes or Rust.',
].join('\n\n');

const PLAYBOOK_DISTRACTING = [
  'Handling rollouts:',
  'We use feature flags to control rollouts and have retry and redelivery configurations in place for billing integrations.',
  '',
  'Why this role:',
  'I enjoy building reliable backend APIs and modern Angular workflows.',
].join('\n');

const JOB_NOVAPAY = 'Company: NovaPay Cloud | Role: Senior Full-Stack .NET / Angular Engineer building high-throughput payment reconciliation APIs and merchant dashboards with ASP.NET Core, Angular, and SQL Server.';
const JOB_CRESTLINE = 'Company: Crestline Telemetry | Role: Staff Backend Integration Engineer building batch SFTP file ingestion and Windows Worker Services.';

function startStubServer({ match, reply = () => 'Stubbed grounded reply.' } = {}) {
  const calls = [];
  const app = createApp({
    ...(match ? { match } : {}),
    answerStream: async params => {
      calls.push(params);
      const text = reply(params);
      return (async function* () {
        const enc = new TextEncoder();
        yield enc.encode(`${JSON.stringify({ message: { content: text }, done: false })}\n`);
        yield enc.encode(`${JSON.stringify({ done: true, prompt_eval_count: 20, eval_count: 15 })}\n`);
      })();
    },
    answer: async params => {
      calls.push(params);
      return reply(params);
    },
    health: async () => ({ online: true, modelInstalled: true }),
  });
  return new Promise(resolve => {
    const server = app.listen(0, '127.0.0.1', () => {
      const port = server.address().port;
      resolve({
        port,
        calls,
        ask: async (question, overrides = {}) => {
          const before = calls.length;
          const res = await fetch(`http://127.0.0.1:${port}/api/answer-stream`, {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ question, mode: 'interview', language: 'en', ...overrides }),
          });
          const raw = await res.text();
          const events = raw.split('\n').filter(Boolean).map(l => JSON.parse(l));
          return {
            status: res.status,
            meta: events.find(e => e.meta)?.meta || null,
            done: events.find(e => e.done) || null,
            text: events.filter(e => e.text).map(e => e.text).join('').trim(),
            modelCalled: calls.length > before,
            lastCall: calls.length > before ? calls.at(-1) : null,
          };
        },
        close: () => new Promise(done => { server.closeAllConnections?.(); server.close(() => done()); }),
      });
    });
  });
}

// =========================================================================
// SCENARIO A — Follow-up context continuity across prepared & generated turns
// =========================================================================

test('Scenario A: trade-off follow-ups preserve preceding prepared conceptual topic and block fabricated team choices', async () => {
  const followUpParaphrases = [
    'What trade-offs did you consider?',
    'What trade-offs are there?',
    'What challenges would you watch out for?',
    'What about the downsides of that?',
    'How does it compare to the default approach?',
  ];
  for (const q of followUpParaphrases) {
    assert.equal(isContextualFollowUp(q), true, `must recognize contextual follow-up: ${q}`);
    assert.equal(needsAntecedentClarification(q), true, `must require valid antecedent: ${q}`);
  }

  const srv = await startStubServer({
    match: q => /angular change detection/i.test(q)
      ? {
          mode: 'direct', intent: 'angular_change_detection', kind: 'concept', confidence: 0.98, latencyMs: 1.5,
          answer: 'Angular checks component bindings top-down on events; OnPush narrows checks to input reference changes, component events, async pipe, or signals.',
        }
      : null,
    reply: () => 'OnPush improves performance by limiting checks to input references, events, async pipe, or signals, at the trade-off of requiring immutable updates.',
  });
  try {
    // Turn 1: Prepared technical answer
    const t1 = await srv.ask('How does Angular change detection work?', {
      resume: RESUME_SYNTH, job: JOB_NOVAPAY, playbook: PLAYBOOK_DISTRACTING,
    });
    assert.equal(t1.meta?.source, 'prepared');
    assert.equal(t1.meta?.intent, 'angular_change_detection');
    assert.equal(t1.modelCalled, false);

    // Turn 2: Prepared -> generated follow-up preserves Angular topic with 0 distracting personal context
    const t2 = await srv.ask('What trade-offs did you consider?', {
      resume: RESUME_SYNTH, job: JOB_NOVAPAY, playbook: PLAYBOOK_DISTRACTING,
      history: [{ question: 'How does Angular change detection work?', answer: t1.text, intent: t1.meta.intent }],
    });
    assert.equal(t2.modelCalled, true);
    assert.equal(t2.meta?.intent, 'concept');
    assert.equal(t2.meta?.contextTokens, 0);
    const userPrompt = buildInput(t2.lastCall);
    assert.match(userPrompt, /How does Angular change detection work\?/i);
    assert.match(userPrompt, /OnPush/i);
    assert.doesNotMatch(userPrompt, /feature flags/i);

    // Cold-start (no preceding turn) asks for clarification instead of hallucinating
    const cold = await srv.ask('What trade-offs did you consider?', {
      resume: RESUME_SYNTH, job: JOB_NOVAPAY, playbook: PLAYBOOK_DISTRACTING, history: [],
    });
    assert.equal(cold.modelCalled, false);
    assert.equal(cold.meta?.source, 'needs-context');

    // Generated -> prepared transition: after a generated turn, a new standalone prepared question resolves deterministically
    const t3 = await srv.ask('How does Angular change detection work?', {
      resume: RESUME_SYNTH, job: JOB_NOVAPAY, playbook: PLAYBOOK_DISTRACTING,
      history: [{ question: 'How would you modernize a Windows Service?', answer: 'I would assess dependencies and migrate incrementally.', intent: 'concept' }],
    });
    assert.equal(t3.meta?.source, 'prepared');
    assert.equal(t3.modelCalled, false);
  } finally {
    await srv.close();
  }

  // Conceptual stream guard blocks fabricated past/present team decisions
  assert.equal(
    isUnsafeConceptualSentence('We ended up choosing the simpler option to ensure stability and reliability.', {
      params: { question: 'What trade-offs did you consider?', resume: RESUME_SYNTH, playbook: '' },
    }).unsafe,
    true
  );
  assert.equal(
    isUnsafeConceptualSentence('Feature flags are used to control rollouts, and we have retry and redelivery configurations in place.', {
      params: { question: 'How do you handle SFTP and SOAP integrations?', resume: '', playbook: '' },
    }).unsafe,
    true
  );
});

// =========================================================================
// SCENARIO B — SFTP / SOAP integrations & non-employer protocol guard
// =========================================================================

test('Scenario B: SFTP/SOAP and integration paraphrases strip unrelated candidate context and never drop protocol sentences as unverified employers', () => {
  const integrationQuestions = [
    'How do you handle SFTP and SOAP integrations?',
    'How would you handle webhook and batch file transfer integrations?',
    'How do you design reliable XML and WSDL service integrations?',
  ];
  for (const q of integrationQuestions) {
    assert.equal(isTechnicalApproach(q), true, `must classify as technical approach: ${q}`);
    assert.equal(classifyQuestion(q), 'concept');
    const prep = prepareRequest({
      question: q,
      resume: RESUME_SYNTH,
      job: JOB_NOVAPAY,
      playbook: PLAYBOOK_DISTRACTING,
    });
    assert.equal(prep.intent, 'concept');
    assert.equal(prep.context.chars, 0, `must strip distracting feature-flag context for: ${q}`);
    const prompt = buildInput({ ...prep });
    assert.match(prompt, /Address EVERY protocol or technology named/i);
  }

  // Sentence-initial protocol/tech framing ("For SFTP, I...", "For SOAP, I...") must NEVER be treated as an unverified employer
  assert.equal(
    findEmployerViolation('For SFTP, I focus on SSH key authentication, host key verification, and checksum validation.', {
      params: { question: 'How do you handle SFTP and SOAP integrations?', resume: RESUME_SYNTH, playbook: '' },
    }),
    null
  );
  assert.equal(
    findEmployerViolation('For SOAP, I validate XML schemas against the WSDL contract and enforce idempotency.', {
      params: { question: 'How do you handle SFTP and SOAP integrations?', resume: RESUME_SYNTH, playbook: '' },
    }),
    null
  );
  // Genuine fabricated employer claims must still be caught
  assert.ok(
    findEmployerViolation('I worked for Bogus Consulting Group building SOAP adapters.', {
      params: { question: 'How do you handle SFTP and SOAP integrations?', resume: RESUME_SYNTH, playbook: '' },
    })
  );
});

// =========================================================================
// SCENARIO C — Recruiter process confirmations, paraphrases & verified prefs
// =========================================================================

test('Scenario C: recruiter process confirmations across paraphrases resolve deterministically without Coding Mode or LLM', async () => {
  const paraphrases = [
    'Our process includes a live coding round. Is that okay?',
    'Our process includes a live-coding round. Is that okay?',
    'Our process includes a system design round. Is that okay?',
    'Our process has three rounds. Is that fine?',
    'The next step is a take-home assignment and manager chat. Sound okay?',
    'We have a technical assessment followed by a team call. Works for you?',
  ];
  for (const q of paraphrases) {
    assert.equal(detectCoding(q).coding, false, `must not hijack into Coding Mode: ${q}`);
    const reply = processConfirmationReply({ question: q });
    assert.equal(reply?.intent, 'process_confirmation', `must resolve deterministically: ${q}`);
    assert.equal(reply?.source, 'prepared');
  }

  // Uses verified candidate preferences from active playbook when provided
  const prefReply = processConfirmationReply({
    question: 'Our process includes a live coding round. Is that okay?',
    playbook: 'Process preferences:\nYes, a live coding round works well for me, preferably in C# or TypeScript.',
  });
  assert.match(prefReply?.answer || '', /preferably in C# or TypeScript/i);

  // Never auto-confirms unconfirmed contract/relocation/exclusivity terms
  assert.equal(processConfirmationReply({ question: 'Our process requires an exclusive contractor agreement. Is that okay?' }), null);
  assert.equal(processConfirmationReply({ question: 'Our process requires on-site relocation. Is that okay?' }), null);

  const srv = await startStubServer();
  try {
    for (const q of paraphrases) {
      const r = await srv.ask(q, { resume: RESUME_SYNTH, job: JOB_NOVAPAY, playbook: PLAYBOOK_DISTRACTING });
      assert.equal(r.modelCalled, false, `must not invoke Ollama for: ${q}`);
      assert.equal(r.meta?.intent, 'process_confirmation');
    }
  } finally {
    await srv.close();
  }
});

// =========================================================================
// SCENARIO D — Operational conversation: ASR filter vs explicit manual fast-path
// =========================================================================

test('Scenario D: automatic ASR filters operational checks while explicit manual input gets a fast zero-LLM reply', async () => {
  const operationalChecks = [
    ['Sorry, can you hear me?', /hear you clearly/i, 'operational_check'],
    ['Can you see my screen okay?', /see your screen clearly/i, 'operational_check'],
    ['Hi, how are you doing today?', /doing well/i, 'greeting'],
  ];
  const srv = await startStubServer();
  try {
    for (const [q, expectedRe, expectedIntent] of operationalChecks) {
      // Automatic ASR path filters non-actionable operational chatter
      assert.equal(extractQuestion(q, { requireTerminal: false }), '', `ASR must filter: ${q}`);
      // Manual path returns an instant deterministic short response without invoking Ollama
      assert.equal(operationalSocialReply({ question: q })?.intent, expectedIntent);
      const r = await srv.ask(q, { resume: RESUME_SYNTH, job: JOB_NOVAPAY, playbook: '' });
      assert.equal(r.modelCalled, false, `manual operational check must not invoke Ollama: ${q}`);
      assert.equal(r.meta?.source, 'prepared');
      assert.equal(r.meta?.intent, expectedIntent);
      assert.match(r.text, expectedRe);
    }

    // Legitimate manual question starting with "Sorry," is NOT suppressed or hijacked
    const legit = await srv.ask('Sorry, can you explain idempotency keys in webhook handlers?', { resume: RESUME_SYNTH, job: JOB_NOVAPAY, playbook: '' });
    assert.notEqual(legit.meta?.intent, 'operational_check');
    assert.equal(legit.modelCalled, true);
  } finally {
    await srv.close();
  }
});

// =========================================================================
// SCENARIO E — Senior-level legacy modernization routing & prompt guidance
// =========================================================================

test('Scenario E: Windows Service and legacy modernization questions route as clean concepts with senior modernization guidance', () => {
  const modernizationQuestions = [
    'How would you modernize a Windows Service?',
    'How would you migrate a legacy .NET Framework monolith safely?',
    'How would you modernize a legacy scheduled batch service?',
  ];
  for (const q of modernizationQuestions) {
    assert.equal(isTechnicalApproach(q), true, `must classify as technical approach: ${q}`);
    const prep = prepareRequest({
      question: q,
      resume: RESUME_SYNTH,
      job: JOB_CRESTLINE,
      playbook: PLAYBOOK_DISTRACTING,
    });
    assert.equal(prep.intent, 'concept');
    assert.equal(prep.context.chars, 0);
    const prompt = buildInput({ ...prep });
    assert.match(prompt, /incremental modernization/i);
    assert.match(prompt, /Worker Services/i);
    assert.match(prompt, /rollback/i);
    assert.match(prompt, /containers only when justified/i);
  }
});

// =========================================================================
// SCENARIO F — Opportunity-specific motivation & opportunity isolation
// =========================================================================

test('Scenario F: opportunity-specific motivation grounds in active job description across generic & legacy modes and isolates switches', async () => {
  // 1. Generic mode with active job + general Why this role note
  const srv = await startStubServer({
    reply: prepared => {
      const user = buildInput(prepared);
      if (/NovaPay Cloud/i.test(user)) return 'My ASP.NET Core and Angular background aligns with NovaPay Cloud payment reconciliation APIs.';
      if (/Crestline Telemetry/i.test(user)) return 'My ASP.NET Core and SQL Server background aligns with Crestline Telemetry backend reliability goals.';
      return 'Generic motivation.';
    },
  });
  try {
    for (const q of ['Why are you interested in this position?', 'Why are you interested in this opportunity?']) {
      const rA = await srv.ask(q, { resume: RESUME_SYNTH, job: JOB_NOVAPAY, playbook: PLAYBOOK_DISTRACTING });
      assert.equal(rA.modelCalled, true, `must use active job context for: ${q}`);
      assert.equal(rA.meta?.intent, 'motivation');
      const promptA = buildInput(rA.lastCall);
      assert.match(promptA, /NovaPay Cloud/);
      assert.match(rA.text, /NovaPay Cloud/);
    }

    // Switch to Opportunity B -> zero leakage from NovaPay Cloud
    const rB = await srv.ask('Why are you interested in this position?', {
      resume: RESUME_SYNTH, job: JOB_CRESTLINE, playbook: PLAYBOOK_DISTRACTING,
    });
    assert.equal(rB.modelCalled, true);
    const promptB = buildInput(rB.lastCall);
    assert.match(promptB, /Crestline Telemetry/);
    assert.doesNotMatch(promptB, /NovaPay Cloud/);
    assert.match(rB.text, /Crestline Telemetry/);

    // Unconfirmed candidate technology still fails closed
    const unconfirmed = await srv.ask('Have you deployed Kubernetes in production?', {
      resume: RESUME_SYNTH, job: JOB_NOVAPAY, playbook: PLAYBOOK_DISTRACTING,
    });
    assert.equal(unconfirmed.modelCalled, false);
    assert.equal(unconfirmed.meta?.source, 'needs-source');
  } finally {
    await srv.close();
  }

  // 2. When a static generic why_role prepared answer exists AND an active non-QE job description is present,
  // findPrepared defers to the opportunity-grounded motivation pipeline instead of returning a generic pitch.
  const srvPreparedWhyRole = await startStubServer({
    match: q => /why are you interested/i.test(q)
      ? { mode: 'direct', intent: 'why_role', kind: 'personal', confidence: 0.96, latencyMs: 1, answer: 'Generic static prepared why_role pitch.' }
      : null,
    reply: prepared => /NovaPay Cloud/i.test(buildInput(prepared))
      ? 'My ASP.NET Core and Angular background aligns with NovaPay Cloud payment reconciliation APIs.'
      : 'Fallback reply.',
  });
  try {
    const rWithJob = await srvPreparedWhyRole.ask('Why are you interested in this position?', {
      resume: RESUME_SYNTH, job: JOB_NOVAPAY, playbook: PLAYBOOK_DISTRACTING,
    });
    assert.equal(rWithJob.modelCalled, true, 'must skip generic static why_role prepared match when active job is present');
    assert.equal(rWithJob.meta?.intent, 'motivation');
    assert.match(buildInput(rWithJob.lastCall), /NovaPay Cloud/);
    assert.match(rWithJob.text, /NovaPay Cloud/);

    // Without an active job description, the static prepared why_role match is preserved at ~1ms
    const rNoJob = await srvPreparedWhyRole.ask('Why are you interested in this position?', {
      resume: RESUME_SYNTH, job: '', playbook: PLAYBOOK_DISTRACTING,
    });
    assert.equal(rNoJob.modelCalled, false);
    assert.equal(rNoJob.meta?.source, 'prepared');
    assert.equal(rNoJob.meta?.intent, 'why_role');
  } finally {
    await srvPreparedWhyRole.close();
  }

  // 3. Isolated legacy-mode process: preparationReply defers to active job motivation when no custom Target role motivation is set
  const legacyCheck = execFileSync(process.execPath, [
    '-e',
    `import('./tests/support/answer-harness.mjs').then(async ({ bootAnswerApp }) => {
      const app = await bootAnswerApp({
        legacy: true,
        reply: ({ job }) => /NovaPay Cloud/i.test(job || '')
          ? 'My ASP.NET Core and Angular background aligns with NovaPay Cloud payment APIs.'
          : 'Generic fallback.',
      });
      try {
        const r = await app.ask('Why are you interested in this position?', {
          resume: 'Jordan Mercer — ASP.NET Core, Angular, SQL Server',
          job: 'Company: NovaPay Cloud | Role: Senior Full-Stack .NET / Angular Engineer',
          playbook: '',
        });
        console.log(JSON.stringify({ modelCalled: r.modelCalled, intent: r.meta?.intent, hasJob: /NovaPay Cloud/.test(r.prompt?.job || ''), text: r.text }));
      } finally { await app.close(); }
    });`,
  ], { cwd: process.cwd(), encoding: 'utf8', env: { ...process.env, INTERVIEWLAB_DATA_MODE: 'private' } });
  const legacyResult = JSON.parse(legacyCheck.trim().split('\n').at(-1));
  assert.equal(legacyResult.modelCalled, true);
  assert.equal(legacyResult.intent, 'motivation');
  assert.equal(legacyResult.hasJob, true);
  assert.match(legacyResult.text, /NovaPay Cloud/);
});

// =========================================================================
// RUNTIME PARITY & HISTORICAL EMPLOYER GROUNDING (Generic + Private-Compatible + UI)
// =========================================================================

test('Runtime parity: deterministic handlers and SOLID last-job grounding hold in generic mode across interview & coding modes', async () => {
  const RESUME_MULTI_EMPLOYER = [
    'Jordan Mercer — Senior Full-Stack .NET / Angular Engineer',
    'Northstar Billing Systems (2022 - Present): Built ASP.NET Core 8 microservices with MassTransit and Angular 18 workflows.',
    'Harborview Logistics (2019 - 2022): Maintained ASP.NET Core monolith APIs, SQL Server stored procedures, and applied SOLID principles with interface-based dependency inversion.',
  ].join('\n\n');
  const RESUME_PREV_NO_SOLID = [
    'Jordan Mercer — Senior Full-Stack .NET / Angular Engineer',
    'Northstar Billing Systems (2022 - Present): Built ASP.NET Core 8 microservices with MassTransit.',
    'Harborview Logistics (2019 - 2022): Maintained ASP.NET Core monolith APIs and SQL Server stored procedures.',
  ].join('\n\n');

  // Classification, subject extraction, and non-misleading unverifiedDetails on "at your last job"
  const qSolid = 'Can you explain how you used SOLID at your last job?';
  assert.equal(asksPersonalExperience(qSolid), true);
  assert.equal(classifyQuestion(qSolid), 'experience');
  assert.equal(experienceSubject(qSolid), 'SOLID');
  assert.deepEqual(
    unverifiedDetails('At my last job, I applied SOLID principles using interfaces.', RESUME_MULTI_EMPLOYER, qSolid),
    [],
    'echoing "At my last job" from the question itself must not raise a false unverified warning'
  );
  // Unprompted "in a previous role" when the question did NOT ask about a previous role is still flagged
  assert.ok(
    unverifiedDetails('In a previous role, I tuned SQL queries.', RESUME_MULTI_EMPLOYER, 'How do you tune SQL queries?').length > 0
  );

  // Period-split operational check ("Sorry. Can you hear me?") also resolves deterministically
  assert.equal(operationalSocialReply({ question: 'Sorry. Can you hear me?', mode: 'interview' })?.intent, 'operational_check');
  assert.equal(operationalSocialReply({ question: 'Sorry, can you hear me?', mode: 'coding' })?.intent, 'operational_check');
  assert.equal(processConfirmationReply({ question: 'Our process includes a live coding round. Is that okay?', mode: 'coding' })?.intent, 'process_confirmation');
  assert.equal(workTermsReply({ question: 'Our process requires on-site relocation. Is that okay?', mode: 'coding' })?.intent, 'work_terms');
  assert.match(
    workTermsReply({
      question: 'Our process requires on-site relocation. Is that okay?',
      playbook: 'Work arrangement: Remote only; I am not open to on-site relocation.',
      mode: 'interview',
    })?.answer || '',
    /Remote only/i
  );

  const srv = await startStubServer({
    reply: () => 'At my last job, I helped implement a microservices architecture where repositories, services, and message publishers were often injected through interfaces.',
  });
  try {
    for (const mode of ['interview', 'coding']) {
      const rProc = await srv.ask('Our process includes a live coding round. Is that okay?', { mode, resume: RESUME_MULTI_EMPLOYER, job: JOB_NOVAPAY, playbook: '' });
      assert.equal(rProc.modelCalled, false, `live coding process confirmation must not call LLM in mode=${mode}`);
      assert.equal(rProc.meta?.intent, 'process_confirmation');

      const rTerms = await srv.ask('Our process requires on-site relocation. Is that okay?', { mode, resume: RESUME_MULTI_EMPLOYER, job: JOB_NOVAPAY, playbook: '' });
      assert.equal(rTerms.modelCalled, false, `on-site relocation must not call LLM in mode=${mode}`);
      assert.equal(rTerms.meta?.intent, 'work_terms');
      assert.equal(rTerms.meta?.source, 'needs-source');

      const rOp = await srv.ask('Sorry, can you hear me?', { mode, resume: RESUME_MULTI_EMPLOYER, job: JOB_NOVAPAY, playbook: '' });
      assert.equal(rOp.modelCalled, false, `operational check must not call LLM in mode=${mode}`);
      assert.equal(rOp.meta?.intent, 'operational_check');

      // SOLID documented at Harborview Logistics (monolith), microservices ONLY at Northstar (current job):
      // scopeParams strips Northstar, buffered validation catches fabricated microservices without falsely denying SOLID!
      const rSolidGuarded = await srv.ask(qSolid, { mode, resume: RESUME_MULTI_EMPLOYER, job: JOB_NOVAPAY, playbook: '' });
      assert.equal(rSolidGuarded.meta?.intent, 'experience');
      assert.equal(rSolidGuarded.meta?.bufferedValidation, true, `must buffer-validate personal SOLID answer in mode=${mode}`);
      assert.equal(rSolidGuarded.done?.guarded, true);
      assert.doesNotMatch(rSolidGuarded.text, /microservices/i);
      assert.doesNotMatch(rSolidGuarded.text, /don't have hands-on.*SOLID/i);
      assert.doesNotMatch(buildInput(rSolidGuarded.lastCall), /Northstar Billing Systems/i);
      assert.match(buildInput(rSolidGuarded.lastCall), /Harborview Logistics/i);

      // SOLID NOT documented at previous employer -> deterministic needs-source with 0 LLM calls
      const rSolidMissing = await srv.ask(qSolid, { mode, resume: RESUME_PREV_NO_SOLID, job: JOB_NOVAPAY, playbook: '' });
      assert.equal(rSolidMissing.modelCalled, false, `unverified SOLID at last job must fail closed in mode=${mode}`);
      assert.equal(rSolidMissing.meta?.source, 'needs-source');
    }

    // Genuine coding prompt in coding mode STILL enters Coding Mode cleanly
    const rCoding = await srv.ask('Implement a rate limiter in C#', { mode: 'coding', codingLanguage: 'csharp', resume: RESUME_MULTI_EMPLOYER });
    assert.equal(rCoding.meta?.coding, true);
    assert.equal(rCoding.meta?.source, 'coding-prepared');
  } finally {
    await srv.close();
  }
});

test('Runtime parity: synthetic private-compatible mode (LEGACY_COMPATIBILITY=true) + real Chromium UI match generic routing', () => {
  const useChrome = Boolean(CHROME_BIN);
  const output = execFileSync(process.execPath, [
    '-e',
    `import { bootAnswerApp } from './tests/support/answer-harness.mjs';
     import { launchChromium } from './tests/helpers/chromium.mjs';
     const RESUME = [
       'Jordan Mercer — Senior Full-Stack .NET / Angular Engineer',
       'Northstar Billing Systems (2022 - Present): Built ASP.NET Core 8 microservices with MassTransit.',
       'Harborview Logistics (2019 - 2022): Maintained ASP.NET Core monolith APIs, SQL Server stored procedures, and SOLID interface-based services.'
     ].join('\\n\\n');
     const app = await bootAnswerApp({
       legacy: true,
       reply: ({ question }) => /SOLID/i.test(question)
         ? 'At my last job, I helped implement a microservices architecture where repositories, services, and message publishers were often injected through interfaces.'
         : 'Unexpected fallback.'
     });
     try {
       const apiResults = [];
       for (const mode of ['interview', 'coding']) {
         for (const q of [
           'Our process includes a live coding round. Is that okay?',
           'Our process requires on-site relocation. Is that okay?',
           'Sorry, can you hear me?',
           'Can you explain how you used SOLID at your last job?'
         ]) {
           const r = await app.ask(q, { mode, language: 'en', resume: RESUME, playbook: '' });
           apiResults.push({ mode, q, modelCalled: r.modelCalled, source: r.source, intent: r.meta?.intent, buffered: Boolean(r.meta?.bufferedValidation), guarded: Boolean(r.done?.guarded), text: r.text, hasNorthstarInPrompt: /Northstar Billing Systems/i.test(r.prompt?.resume || '') });
         }
       }
       let uiResults = null;
       if (${JSON.stringify(useChrome)}) {
         const chrome = await launchChromium();
         try {
           await chrome.goto(app.url);
           await chrome.waitFor("document.getElementById('apiStatus').textContent.includes('IA local')");
           await chrome.evaluate(\`(async () => {
             document.getElementById('resume').value = \${JSON.stringify(RESUME)};
             document.getElementById('playbook').value = '';
             document.getElementById('language').value = 'en';
           })()\`);
           uiResults = [];
           for (const [mode, q] of [
             ['interview', 'Our process requires on-site relocation. Is that okay?'],
             ['coding', 'Our process includes a live coding round. Is that okay?'],
             ['coding', 'Sorry, can you hear me?'],
             ['coding', 'Can you explain how you used SOLID at your last job?']
           ]) {
             const before = app.calls.length;
             await chrome.evaluate(\`(async () => {
               document.querySelector('#modeBar button[data-mode="' + \${JSON.stringify(mode)} + '"]')?.click();
               document.getElementById('question').value = \${JSON.stringify(q)};
               document.getElementById('askForm').requestSubmit();
             })()\`);
             const card = await chrome.evaluate(\`(async () => {
               const start = Date.now();
               while (Date.now() - start < 8000) {
                 const btn = document.getElementById('askBtn');
                 const c = document.querySelector('#answers .answer-card');
                 const txt = c?.querySelector('.answer-text')?.textContent?.trim() || '';
                 if (btn && !btn.disabled && c && txt && txt !== 'Pensando...') {
                   return { answer: txt, footer: c.querySelector('.answer-footer span')?.textContent?.trim() || '', warning: c.querySelector('.unverified')?.textContent?.trim() || null };
                 }
                 await new Promise(r => setTimeout(r, 30));
               }
               return { timeout: true };
             })()\`);
             uiResults.push({ mode, q, llmCalls: app.calls.length - before, ...card });
           }
         } finally { await chrome.close(); }
       }
       console.log(JSON.stringify({ legacyCompatible: app.legacyCompatible, apiResults, uiResults }));
     } finally { await app.close(); }`,
  ], { cwd: process.cwd(), encoding: 'utf8', env: { ...process.env, INTERVIEWLAB_DATA_MODE: 'private' } });
  const parsed = JSON.parse(output.trim().split('\n').at(-1));
  assert.equal(parsed.legacyCompatible, true);
  for (const r of parsed.apiResults) {
    if (/live coding/i.test(r.q)) {
      assert.equal(r.modelCalled, false, `private mode must not call LLM for process confirm (${r.mode})`);
      assert.equal(r.intent, 'process_confirmation');
    } else if (/relocation/i.test(r.q)) {
      assert.equal(r.modelCalled, false, `private mode must not call LLM for work_terms (${r.mode})`);
      assert.equal(r.intent, 'work_terms');
      assert.equal(r.source, 'needs-source');
    } else if (/hear me/i.test(r.q)) {
      assert.equal(r.modelCalled, false, `private mode must not call LLM for operational_check (${r.mode})`);
      assert.equal(r.intent, 'operational_check');
    } else if (/SOLID/i.test(r.q)) {
      assert.equal(r.intent, 'experience');
      assert.equal(r.buffered, true);
      assert.equal(r.guarded, true);
      assert.equal(r.hasNorthstarInPrompt, false);
      assert.doesNotMatch(r.text, /microservices/i);
    }
  }
  if (parsed.uiResults) {
    for (const u of parsed.uiResults) {
      if (/live coding|relocation|hear me/i.test(u.q)) {
        assert.equal(u.llmCalls, 0, `browser UI must invoke 0 LLM calls for ${u.q} (${u.mode})`);
      } else {
        assert.equal(u.warning, null, 'must not show misleading At my last job warning');
        assert.doesNotMatch(u.answer, /microservices/i);
      }
    }
  }
});
