import './support/force-generic.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { createApp } from '../server/app.mjs';
import { loadLlmConfig } from '../server/llm/config.mjs';
import { LLM_ERROR_CATEGORIES, LlmProviderError } from '../server/llm/provider.mjs';
import { interviewFamily, hasCompleteStrandedPreposition } from '../shared/interview-intent.mjs';
import { SpeechRouter, computeSettleDelayMs, interviewSettleOptions } from '../shared/speech-routing.mjs';
import { createQuestionGate, extractQuestion } from '../shared/question.mjs';
import { isContextualFollowUp, isStoryFollowUp, isScopedRoleFollowUp, resolveFollowUpAntecedent, answerHistory } from '../shared/followup.mjs';
import { normalizeCapturedInterview, normalizeSpeechText } from '../shared/speech.mjs';
import { opportunityReply, scopePlaybookToJob } from '../server/preparation-reply.mjs';
import { matchPrepared } from '../server/prepared.mjs';
import { classifyQuestion } from '../server/context.mjs';
import { validatePersonalAnswer, validateConceptualAnswer } from '../server/factual-validator.mjs';
import { evaluateCloudPolicy, buildCanonicalCloudMessages, inspectCloudMessages } from '../server/llm/privacy.mjs';

const hr = {
  intro: ['Tell me about yourself', 'Could you introduce yourself?', 'Walk me through your résumé.', 'Tell us about your professional background'],
  previous_experience: ['Tell me about your previous experience', 'Could you briefly describe your past work experience?'],
  current_role: ['What are you currently working on?'],
  current_responsibilities: ['What are your main responsibilities?'],
  current_technologies: ['What is your current technology stack?'],
  why_change: ['Why are you looking for a new opportunity?'],
  why_role: ['Why are you interested in this position?', 'What interests you about this role?'],
  why_hire: ['Why should we hire you?'],
  strengths: ['What are your strengths', "What's your greatest strength?"],
  weaknesses: ['What are your weaknesses?'],
  achievement: ['What is your biggest achievement?'],
  challenging_feature: ['Tell me about a challenging project.'],
  production_issue_boundary: ['Tell me about a production incident.'],
  mistake_story: ['Tell me about a mistake you made.'],
  pressure_deadlines: ['How do you handle pressure'],
  disagreement: ['How do you handle disagreements?'],
  priorities: ['How do you prioritize tasks?'],
  five_years: ['What are your career goals?'],
  salary: ['What are your salary expectations?'],
  start_date: ['When can you start?', 'What is your availability?'],
  english_proficiency: ['How comfortable are you speaking English?'],
  international_teams: ['Have you worked with international teams?'],
  ai_assisted_engineering: ['How do you use AI in software development?'],
  level_fit: ['Why consider a mid-level role?', "You're a senior engineer. Why consider a mid-level role?"],
  dotnet_versions: ['Have you worked with both .NET Framework and modern .NET?'],
  overlap: ['Can you overlap with US working hours?'],
  winforms: ['What experience do you have with WinForms?'],
  windows_services: ['Have you worked with Windows Services?'],
  soap: ['Do you have experience with SOAP?'],
  sftp: ['Have you used SFTP in production?']
};
const topics = {
  frontend: [
    'What are Angular signals?', 'Explain Angular signals', 'What is RxJS?', 'Explain observables in RxJS',
    'What is Angular change detection?', 'What is OnPush?', 'Explain reactive forms in Angular',
    'What are Angular guards?', 'What are Angular interceptors?', 'Explain Angular state management',
    'What is lazy loading?', 'What is an Angular component?', 'What are Angular directives?',
    'What is two way binding?', 'What is a pipe in Angular?', 'What is the async pipe?',
    'What is switchMap?', 'What is a BehaviorSubject?', 'What is Angular routing?',
    'What is a computed signal?', 'What is CORS?', 'What is XSS?', 'What is CSRF?',
    'What is the event loop?', 'What are standalone components in Angular?'
  ],
  backend: [
    'What is dependency injection', 'Explain the SOLID principles', 'What is middleware in ASP.NET Core?',
    'What is garbage collection?', 'What is async await?', 'Explain Entity Framework Core', 'What is Dapper?',
    'What is CQRS?', 'What is the repository pattern?', 'Explain clean architecture', 'What is a race condition?',
    'What is a deadlock?', 'What is a JWT?', 'What is REST?', 'Explain event sourcing',
    'What is a circuit breaker?', 'Explain the outbox pattern', 'Explain the saga pattern',
    'What is back pressure in streaming systems?', 'What is rate limiting?', 'What are micro services?',
    'What is the single responsibility principle?', 'What is the strategy pattern?',
    'What is dependency inversion?', 'What is a cancellation token?'
  ],
  sql: [
    'What is sharding?', 'What is database indexing?', 'Explain SQL Server execution plans',
    'What is a clustered index?', 'What are isolation levels?', 'What are ACID properties?',
    'What is a stored procedure?', 'What is SQL injection?', 'What is a SQL transaction?',
    'What is a covering index?', 'What is parameter sniffing?', 'Explain a left join in SQL Server',
    'What is a common table expression?', 'What is a SQL Server lock escalation?', 'What is a query plan?'
  ],
  integration: [
    'What is SOAP?', 'Explain SFTP', 'What is a Windows Service?', 'What is a background service?',
    'What is XML?', 'Compare SOAP and REST', 'What is idempotency?', 'What are web hooks?',
    'Explain blue green deployment', 'What is a canary deployment?', 'What is observability?',
    'What is a scheduled job?', 'How would you modernize a WinForms application?',
    'How would you investigate a failed SFTP transfer?', 'What is backward compatibility?'
  ],
  ai: [
    'What are AI coding agents?', 'What is prompt injection?', 'Explain AI context management',
    'How do you validate AI generated code?', 'How do you use AI in software development?',
    'What is an AI hallucination?', 'What is an agent skill?', 'How do you review AI code?',
    'Have you used AI tools at work?', 'How do you protect private data when using AI?'
  ]
};
const follow = ['Can you give me an example?', 'Why?', 'How did you do that?', 'What was your role?',
  'What was the result?', 'What would you do differently?', 'What challenges did you face?',
  'Could you explain that in more detail?', 'How does that compare to the other approach?',
  'Have you used it in production?', 'What happened next?', 'What did you learn?', 'How so?',
  'What are the trade-offs?', 'How did you test it?'];

function policy(question, meta = {}) {
  return evaluateCloudPolicy({
    question: normalizeSpeechText(question), consent: { active: true },
    config: { mode: 'hybrid', cloudConfigured: true, cloudEnabled: true, securityGate: { effectiveAllowed: true } },
    requestMeta: { purpose: 'answer', intent: classifyQuestion(normalizeSpeechText(question)), ...meta }
  });
}
// "-" means local only. These expectations describe eligibility after a prepared miss.
const routes = {
  frontend: 'angular_signals angular_signals rxjs_observables rxjs_observables angular_change_detection_onpush angular_change_detection_onpush angular_reactive_forms angular_route_guards angular_interceptors angular_state_management angular_lazy_loading - - - - - rxjs_switchmap - angular_router - cors xss csrf event_loop angular_standalone_di',
  backend: 'dependency_injection solid_principles aspnet_middleware_pipeline garbage_collection async_await entity_framework_core dapper cqrs repository_pattern clean_architecture race_condition deadlock jwt rest_concepts event_sourcing circuit_breaker_pattern outbox_pattern saga_pattern backpressure rate_limiting microservices single_responsibility_principle strategy_pattern - async_cancellation_token',
  sql: 'database_sharding database_indexing sql_execution_plans sql_clustered isolation_levels acid_properties sql_stored_procedures sql_injection - sql_covering sql_sniffing - - - -',
  integration: 'soap_web_services sftp_integrations windows_services dotnet_background_service - soap_vs_rest http_idempotency webhooks blue_green_deployment canary_deployment observability scheduled_jobs windows_forms sftp_troubleshooting -',
  ai: 'ai_coding_agents_skills ai_prompt_injection ai_context_management - - - - - - -'
};
for (const [area, questions] of Object.entries(topics)) {
  test('canonical routing and outbound inspection / ' + area, () => {
    const expected = routes[area].split(' ');
    assert.equal(questions.length, expected.length);
    questions.forEach((q, i) => {
      const decision = policy(q);
      assert.equal(decision.allowed, expected[i] !== '-', q);
      assert.equal(decision.canonicalTopic?.topicId || '-', expected[i], q);
      if (decision.allowed) {
        const messages = buildCanonicalCloudMessages(decision);
        assert.equal(inspectCloudMessages(messages, { job: 'SentinelCorp' }).safe, true, q);
        assert.doesNotMatch(JSON.stringify(messages), /SentinelCorp/);
        assert.equal(policy(q, { hasPreparedAnswer: true }).allowed, false);
      }
    });
  });
}

test('only a unique active local profile supplies scoped answers', () => {
  const params = { mode: 'interview', language: 'en', job: 'Oak billing team', resume: 'Engineer' };
  for (const [id, questions] of Object.entries(hr)) {
    const playbook = 'Practice ' + id + ': I build billing software.';
    const profiles = { oak: { profile: { ...params, playbook } } };
    for (const q of questions) {
      const question = normalizeSpeechText(q);
      const request = { ...params, question, playbook };
      assert.equal(interviewFamily(question), id, q);
      assert.equal(policy(question).allowed, false, q);
      const reply = opportunityReply(request, profiles);
      assert.equal(reply.intent, id);
      assert.equal(reply.source, 'prepared');
      assert.equal(reply.answer, 'I build billing software.');
      for (const change of [{ job: 'Pine' }, { job: '' }, { resume: 'Different' }, { playbook: 'Other answer' }, { mode: 'meeting' }]) {
        assert.equal(opportunityReply({ ...request, ...change }, profiles), null);
      }
      assert.equal(opportunityReply(request, { ...profiles, duplicate: profiles.oak }), null);
    }
  }
  for (const q of ['Tell me about your previous experience at Oak', 'Tell me about your experience with Angular',
    'Tell me about yourself and your salary expectations', 'What are your strengths in Python?']) {
    assert.equal(interviewFamily(q), '', q);
  }
});

test('semantic finals preserve voice gates, incomplete tails, and duplicate handling', () => {
  for (const text of ['Tell me about yourself', 'What are your strengths', 'What is dependency injection',
    'Explain the SOLID principles', 'Tell me about your previous experience', 'How do you handle pressure']) {
    const router = new SpeechRouter();
    const packet = router.push('interview', text, 1000);
    const timing = { cutAt: 1000, now: 1700 };
    const options = interviewSettleOptions('interview', packet, { traceId: 'str-1', text });
    assert.equal(computeSettleDelayMs('interview', { ...timing, ...options }), 300, text);
    assert.equal(interviewSettleOptions('interview', packet, { text }).open, packet.open);
    for (const key of ['pending', 'speaking', 'transcribing', 'finalizing']) assert.equal(router.ready('interview', { [key]: 1 }), false);
    const gate = createQuestionGate();
    assert.ok(gate.accept(packet.question));
    assert.equal(gate.accept(packet.question + '?'), false);
  }
  for (const text of ['Tell me about', 'What is the difference between', 'Could you explain how',
    'In your previous project', 'What would you do if', 'Tell me about your experience with']) {
    const packet = new SpeechRouter().push('interview', text, 1000);
    assert.ok(!packet || packet.waiting, text);
  }
  const router = new SpeechRouter();
  router.push('interview', 'Tell me about your experience with', 1000);
  assert.match(router.push('interview', 'Angular?', 2100).question, /experience with Angular/i);
});

test('separate complete ASR turns after a long pause, retaining context for homophones', () => {
  const router = new SpeechRouter();
  const prompts = ['Tell me about yourself', 'Tell me about your previous experience',
    'What is your current technology stack?', 'What are you currently working on?', 'Why are you interested in this position?',
    'How would you troubleshoot a SOAP integration that rejects XML', 'How does SOAP compare to REST?'];
  prompts.forEach((q, i) => assert.equal(router.push('interview', q, 12500 * i).question, q));
  const ctx = 'WinForms and SQL Server';
  assert.equal(normalizeSpeechText('What experience do you have with wind forms?', ctx), 'What experience do you have with WinForms?');
  assert.equal(normalizeSpeechText('A slow sequel server query', ctx), 'A slow SQL Server query');
  assert.equal(normalizeSpeechText('wind forms'), 'wind forms');
});

test('contextual follow-ups retain root through a chain and stay private', () => {
  const root = { question: 'Tell me about a challenging project.', intent: 'behavioral', answer: 'I fixed the billing queue.' };
  const next = { question: 'Why?', answer: 'Customers were waiting.' };
  const echo = validatePersonalAnswer(root.answer, { previous: root });
  assert.notEqual(echo.text, root.answer);
  assert.deepEqual(echo.reasons, ['repeated_followup']);
  for (const q of follow) {
    assert.ok(isStoryFollowUp(q) || isContextualFollowUp(q), q);
    assert.equal(resolveFollowUpAntecedent(q, [root, next]).rootQuestion, root.question);
    assert.equal(policy(q, { hasPreviousTurn: true, previousQuestion: root.question, historyHasPersonal: true }).allowed, false);
    assert.equal(resolveFollowUpAntecedent(q, []), null);
  }
});

test('spoken quality and content checks are separate from topic eligibility', () => {
  const answer = 'Backpressure helps when producers send data faster than consumers can handle it. A consumer can request smaller batches or signal the producer to slow down. This keeps queues bounded and reduces the risk of running out of memory.';
  const bank = [{ kind: 'concept', id: 'backpressure', q: ['What is backpressure?'], keys: ['backpressure'], a: answer }];
  const direct = matchPrepared('What is backpressure?', { bank });
  assert.equal(direct.mode, 'direct');
  assert.equal(direct.answer, answer);
  assert.equal(validateConceptualAnswer(answer).text, answer);
  assert.ok(answer.split(/\s+/).length >= 35 && answer.split(/\s+/).length <= 65);
  assert.ok(answer.split('. ').every(s => s.split(' ').length <= 18));
  assert.equal(matchPrepared('What is backpressure?', { bank: [{ ...bank[0], a: answer + ' See server/context.mjs.' }] }), null);
  assert.notEqual(matchPrepared('What is backpressure in Angular reactive form validation?', { bank })?.mode, 'direct');
  const params = { question: 'Tell me about a project.', resume: 'Oak Labs - Engineer (2020-2022)\nMaintained a billing portal.\nPine Systems - Engineer (2023-2025)\nImplemented warehouse inventory reconciliation.' };
  const result = validatePersonalAnswer('At Oak Labs, I maintained a billing portal. I implemented warehouse inventory reconciliation.',
    { params, prepared: { intent: 'behavioral', playbook: '' } });
  assert.ok(result.reasons.includes('wrong_employer_attribution'));
});

test('practice follow-ups bind to the immediate trusted answer and the requested angle', () => {
  const original = 'I checked the invoice rules with our accounting team.';
  const playbook = [
    'Practice independent_work: ' + original,
    'Practice independent_work_example: I tested a cancelled invoice with two payments.',
    'Practice challenging_feature: I corrected a billing rule.',
    'Practice challenging_feature_role: I wrote the reconciliation tests.',
    'Practice challenging_feature_validation: I checked the invoice totals.',
    'Practice challenging_feature_result: The invoice totals matched.'
  ].join('\n');
  const job = 'Oak billing';
  const profiles = { oak: { profile: { playbook, job } } };
  const ask = (question, history, overrides = {}) => opportunityReply({
    mode: 'interview', language: 'en', job, playbook, question, history, ...overrides
  }, profiles);
  const root = { question: 'How do you work independently when requirements are unclear?', answer: original };
  const example = 'Can you give me an example?';
  assert.equal(ask(example, [root]).answer, 'I tested a cancelled invoice with two payments.');
  assert.equal(ask('Could you share a concrete example?', [root]).followUp, true);
  const story = { question: 'Tell me about a challenging project', answer: 'I corrected a billing rule.' };
  assert.equal(ask('What was your role?', [story]).answer, 'I wrote the reconciliation tests.');
  const feature = { ...story, question: 'Tell me about a challenging feature you implemented.' };
  assert.equal(ask(feature.question, []).answer, feature.answer);
  const contribution = { question: 'What was your contribution?', answer: 'I wrote the reconciliation tests.' };
  assert.equal(ask(contribution.question, [feature]).answer, contribution.answer);
  assert.equal(ask('How did you validate the solution?', [feature, contribution]).answer, 'I checked the invoice totals.');
  const validation = { question: 'How did you validate the solution?', answer: 'I checked the invoice totals.' };
  assert.equal(ask('What was the business impact?', [feature, contribution, validation]).answer, 'The invoice totals matched.');
  assert.equal(ask('What was your role?', [root]), null);
  assert.equal(ask(example, [root, story]), null);
  assert.equal(ask(example, [root], { job: 'Other' }), null);
  assert.equal(ask(example, [{ ...root, answer: 'I worked at AnotherCo.' }]), null);
  assert.equal(ask(example, [root], { playbook: 'Edited content' }), null);
  assert.equal(ask('Can you give me an example of caching?', [root]), null);
});

test('a title must be grounded in the same account and close paraphrases add no example', () => {
  const params = { question: 'What was your role?', job: 'Lead developer', resume: 'I was the lead developer at Northwind.' };
  const previous = { question: 'Tell me about a challenging project.', answer: 'The tech lead reviewed my design.' };
  const prepared = { intent: 'behavioral' };
  for (const claim of ['I was the lead developer on this team.', 'I was the lead developer at Northwind.',
    'As the tech lead, I built the portal.', 'I led the development team.']) {
    const result = validatePersonalAnswer(claim, { params, prepared, previous });
    assert.ok(result.reasons.includes('unsupported_leadership'), claim);
    assert.doesNotMatch(result.text, /lead developer|tech lead|led the development/i);
  }
  assert.equal(validatePersonalAnswer('I was the lead developer.', {
    params: { resume: 'I was the lead developer.' }, prepared
  }).guarded, false);
  const prior = { answer: 'I review the ticket and check the existing tests. I share a small example with the team and document open questions.' };
  const echo = 'I check the existing tests and review the ticket. Then I document open questions and share a small example with the team.';
  assert.ok(validatePersonalAnswer(echo, { previous: prior }).reasons.includes('repeated_followup'));
  assert.ok(!validatePersonalAnswer('I checked the billing screen using a cancelled order.', { previous: prior, prepared, params }).reasons.includes('repeated_followup'));
});

test('audio repair preserves Rust without the specific service comparison and context', () => {
  const q = 'How does soap compare to rust?';
  assert.equal(normalizeCapturedInterview(q, 'SOAP integrations', 'REST APIs'), 'How does soap compare to REST?');
  assert.equal(normalizeCapturedInterview('What is the difference between SOAP and Rust?', 'SOAP integrations', 'REST APIs'), 'What is the difference between SOAP and REST?');
  assert.equal(normalizeCapturedInterview('Difference between Rust and SOAP?', 'SOAP and REST', ''), 'Difference between REST and SOAP?');
  assert.equal(normalizeCapturedInterview('Rust vs SOAP', 'SOAP', 'REST APIs'), 'REST vs SOAP');
  assert.equal(normalizeSpeechText(q), q);
  assert.equal(normalizeCapturedInterview(q, 'Rust, SOAP and REST', ''), q);
  assert.equal(normalizeCapturedInterview(q, 'SOAP', ''), q);
  assert.equal(normalizeCapturedInterview('How do I implement SOAP in Rust?', 'SOAP', 'REST'), 'How do I implement SOAP in Rust?');
  assert.equal(normalizeSpeechText('Explain rx js, e f core, azure dev ops, c i / c d and s f t p'), 'Explain RxJS, EF Core, Azure DevOps, CI/CD and SFTP');
  assert.equal(normalizeSpeechText('How does on push work with daper on i i s?', 'Angular OnPush Dapper IIS'), 'How does OnPush work with Dapper on IIS?');
  assert.equal(normalizeSpeechText('Have you used win forms?', 'WinForms legacy app'), 'Have you used WinForms?');
  for (const text of ['What are you currently working on?', 'What are you working on']) {
    const packet = new SpeechRouter().push('interview', text, 0);
    const options = interviewSettleOptions('interview', packet, { text, traceId: 'str-1' });
    assert.equal(computeSettleDelayMs('interview', { ...options, cutAt: 0, now: 900 }), 120);
  }
});

test('question aggregation handles complete stranded-preposition and unpunctuated ASR questions while holding genuine fragments', () => {
  const completeUtterances = [
    'What are you currently working on',
    'What are you currently working on?',
    'What technologies are you working with',
    'What technologies are you working with?',
    'What kind of projects have you worked on',
    'What kind of projects have you worked on?',
    'What are you responsible for',
    'What are you responsible for?',
    'Which technologies are you familiar with',
    'Which technologies are you familiar with?',
    'What does that depend on',
    'What does that depend on?',
    'Could you elaborate on that',
    'Could you elaborate on that?',
    'Can you give me an example',
    'Can you give me an example?',
    'So, um, what technologies are you working with',
  ];
  for (const text of completeUtterances) {
    assert.ok(extractQuestion(text, { requireTerminal: false }), `must extract: ${text}`);
    const router = new SpeechRouter();
    const packet = router.push('interview', text, 0);
    assert.ok(packet, `must produce packet: ${text}`);
    assert.equal(packet.waiting, false, `must not wait: ${text}`);
    assert.equal(packet.dangling, false, `must not be dangling: ${text}`);
    if (text.endsWith('?')) assert.equal(packet.open, false, `punctuated must be closed: ${text}`);
    const options = interviewSettleOptions('interview', packet, { text: packet.question, traceId: 'str-1' });
    assert.equal(options.open, false, `streaming complete prompt must settle promptly: ${text}`);
    assert.equal(options.finalQuestion, true, `streaming complete prompt must mark finalQuestion: ${text}`);
    assert.equal(computeSettleDelayMs('interview', { ...options, cutAt: 0, now: 900 }), 120, text);
  }

  for (const text of [
    'What are you currently working on?',
    'What technologies are you working with?',
    'What kind of projects have you worked on?',
    'What are you responsible for?',
    'Which technologies are you familiar with?',
    'What does that depend on?',
  ]) {
    assert.equal(hasCompleteStrandedPreposition(text), true, text);
  }

  // Genuinely incomplete utterances must stay dangling/open or waiting, and never trigger stranded-preposition completeness.
  for (const fragment of [
    'Tell me about',
    'Tell me about your experience with',
    'What is the difference between',
    'Could you explain how',
    'In your previous project',
    'What would you do if',
    'How do you handle errors in',
    'What is your experience with',
    'What are you',
    'Can you explain the',
  ]) {
    assert.equal(hasCompleteStrandedPreposition(fragment), false, `incomplete must not match stranded prep: ${fragment}`);
    const packet = new SpeechRouter().push('interview', fragment, 1000);
    assert.ok(!packet || packet.waiting || packet.dangling || packet.open, `must hold incomplete fragment: ${fragment}`);
  }

  // Incomplete fragment still joins its continuation, while complete stranded-preposition question stays separate from an unrelated follow-on.
  const joinRouter = new SpeechRouter();
  joinRouter.push('interview', 'What is your experience with', 1000);
  assert.match(joinRouter.push('interview', 'SQL Server?', 2200).question, /experience with SQL Server/i);

  const sepRouter = new SpeechRouter();
  const first = sepRouter.push('interview', 'What technologies are you working with?', 1000);
  const second = sepRouter.push('interview', 'What is dependency injection?', 4000);
  assert.notEqual(second.id, first.id);
  assert.equal(second.question, 'What is dependency injection?');

  // Portuguese question without trailing question mark still extracts cleanly.
  assert.ok(extractQuestion('Quais tecnologias você usa no dia a dia', { requireTerminal: false }));
});

test('PR #32 mandatory 50-scenario interview simulation: hybrid routing, follow-ups, opportunity isolation, guardrails, and resilience', async () => {
  const SYNTH_KEY = ['gsk', 'SyntheticPR32SuiteKey0123456789abcdef'].join('_');
  const SENTINEL_EMPLOYER = 'SENTINEL_NORTHSTAR_CORP';
  const SENTINEL_DETAIL = 'SENTINEL_PRIVATE_BILLING_QUEUE';

  const resume = [
    'Jordan Rivera — Senior Full Stack Software Engineer',
    `${SENTINEL_EMPLOYER} — Senior Full Stack Software Engineer (2022–Present)`,
    `- Built C#, .NET 8, ASP.NET Core REST APIs, Angular, TypeScript, RxJS, and SQL Server enterprise applications (${SENTINEL_DETAIL}).`,
    '- Collaborated with international distributed teams, automated testing suites, and AI-assisted development workflows.',
    'Outside my experience: WinForms, Windows Services, SOAP, SFTP, formal people management.',
  ].join('\n');

  const midLevelJob = [
    'Company: Horizon Events',
    'Role: Mid-Level Angular & .NET Developer',
    'Requirements: Angular, TypeScript, RxJS, .NET, REST APIs, full-stack collaboration with international teams.',
  ].join('\n');

  const seniorLegacyJob = [
    'Company: Apex Fleet Systems',
    'Role: Senior Full Stack Software Engineer (.NET + Angular)',
    'Requirements: C#, .NET, Angular, SQL Server, legacy modernization, production troubleshooting, Windows Services, WinForms, scheduled jobs, SFTP, SOAP/XML.',
  ].join('\n');

  const midPlaybook = [
    'Target role motivation: Horizon Events matches my daily Angular, TypeScript, RxJS, and .NET REST API full-stack work with international teams.',
    'Challenge story: At ' + SENTINEL_EMPLOYER + ', I diagnosed duplicate invoice updates in the billing queue and added idempotent processing and automated tests.',
    'Strengths: Practical full-stack problem solving in .NET, Angular, and SQL Server with clear communication across distributed teams.',
    'Confirmed development area: I can over-prepare technical detail before sharing a first concise summary.',
    'Confirmed development impact: Early discussions can take longer than needed when stakeholders want the high-level trade-off first.',
    'Confirmed development action: I now lead with a two-sentence summary and expand only on the points the team asks about.',
  ].join('\n');

  const seniorPlaybook = [
    'Target role motivation: Apex Fleet Systems aligns with my C#, .NET, Angular, SQL Server, and production troubleshooting background while modernizing legacy workflows incrementally.',
    'Challenge story: At ' + SENTINEL_EMPLOYER + ', I stabilized a slow SQL Server reporting workflow by checking execution plans and adding targeted tests.',
  ].join('\n');

  const syntheticBank = [
    {
      id: 'sql_injection',
      kind: 'concept',
      keys: ['sql'],
      q: ['What is SQL injection?'],
      a: 'SQL injection happens when untrusted input alters a SQL query; parameterized queries prevent it.',
    },
    {
      id: 'teamwork',
      kind: 'personal',
      keys: ['team'],
      q: ['Tell me about working in a team.'],
      a: 'I collaborate closely with backend, frontend, and QA peers.',
    },
    {
      id: 'dependency_injection_direct',
      kind: 'concept',
      keys: ['dependency injection'],
      q: ['What is dependency injection?'],
      a: 'Dependency injection passes a class its dependencies from outside instead of creating them internally, keeping code decoupled and easier to test.',
    },
  ];

  // Scenario 39: weak prepared matches must be rejected cleanly instead of hijacking wrong intents.
  assert.equal(matchPrepared('How do you optimize SQL queries?', { bank: syntheticBank }), null);
  assert.equal(matchPrepared('Have you ever led a team?', { bank: syntheticBank }), null);
  assert.equal(matchPrepared('What is dependency injection?', { bank: syntheticBank })?.mode, 'direct');

  let cloudMode = 'ok';
  let localMode = 'ok';
  const cloudCalls = [];
  const localCalls = [];

  const cloudProvider = {
    id: 'groq',
    kind: 'cloud',
    model: 'openai/gpt-oss-20b',
    capabilities: { streaming: true },
    async health() { return { ok: true, online: true, modelInstalled: true, provider: 'groq', model: 'openai/gpt-oss-20b' }; },
    async generate(req, opts = {}) {
      cloudCalls.push(req);
      if (cloudMode === 'timeout') throw new LlmProviderError('timeout', { provider: 'groq', category: LLM_ERROR_CATEGORIES.TIMEOUT });
      if (cloudMode === 'unavailable') throw new LlmProviderError('unavailable', { provider: 'groq', category: LLM_ERROR_CATEGORIES.UNAVAILABLE });
      if (cloudMode === 'slow') {
        await new Promise((resolve, reject) => {
          const t = setTimeout(resolve, 400);
          opts.signal?.addEventListener('abort', () => { clearTimeout(t); reject(Object.assign(new Error('Aborted'), { name: 'AbortError' })); }, { once: true });
        });
      }
      return { text: 'Groq canonical technical explanation.', provider: 'groq', model: 'openai/gpt-oss-20b', finishReason: 'stop', usage: { inputTokens: 80, outputTokens: 20 } };
    },
    async stream(req, opts = {}) {
      cloudCalls.push(req);
      if (cloudMode === 'timeout') throw new LlmProviderError('timeout', { provider: 'groq', category: LLM_ERROR_CATEGORIES.TIMEOUT });
      if (cloudMode === 'unavailable') throw new LlmProviderError('unavailable', { provider: 'groq', category: LLM_ERROR_CATEGORIES.UNAVAILABLE });
      if (cloudMode === 'slow') {
        await new Promise((resolve, reject) => {
          const t = setTimeout(resolve, 400);
          opts.signal?.addEventListener('abort', () => { clearTimeout(t); reject(Object.assign(new Error('Aborted'), { name: 'AbortError' })); }, { once: true });
        });
      }
      return (async function* () {
        yield { type: 'text', text: 'Groq canonical technical explanation.' };
        yield { type: 'done', finishReason: 'stop', usage: { inputTokens: 80, outputTokens: 20 } };
      })();
    },
  };

  const localProvider = {
    id: 'ollama',
    kind: 'local',
    model: 'qwen2.5:3b',
    codingModel: 'qwen2.5:3b',
    capabilities: { streaming: true },
    async health() { return { ok: localMode === 'ok', online: localMode === 'ok', modelInstalled: localMode === 'ok', provider: 'ollama', model: 'qwen2.5:3b' }; },
    async hasModel() { return localMode === 'ok'; },
    async generate(req) {
      localCalls.push(req);
      if (localMode === 'unavailable') throw new LlmProviderError('Ollama offline', { provider: 'ollama', category: LLM_ERROR_CATEGORIES.UNAVAILABLE });
      return { text: 'Grounded local answer from verified resume and playbook.', provider: 'ollama', model: 'qwen2.5:3b', finishReason: 'stop', usage: { inputTokens: 120, outputTokens: 25 } };
    },
    async stream(req) {
      localCalls.push(req);
      if (localMode === 'unavailable') throw new LlmProviderError('Ollama offline', { provider: 'ollama', category: LLM_ERROR_CATEGORIES.UNAVAILABLE });
      return (async function* () {
        yield { type: 'text', text: 'Grounded local answer from verified resume and playbook.' };
        yield { type: 'done', finishReason: 'stop', usage: { inputTokens: 120, outputTokens: 25 } };
      })();
    },
  };

  const app = createApp({
    llmProvider: localProvider,
    cloudProvider,
    allowSyntheticTestCloud: true,
    llmConfig: loadLlmConfig({
      LLM_MODE: 'hybrid',
      LLM_CLOUD_ENABLED: '1',
      GROQ_API_KEY: SYNTH_KEY,
      GROQ_MODEL: 'openai/gpt-oss-20b',
    }, { allowSyntheticTestCloud: true }),
    cloudConsent: true,
    usageLogger: { record() {} },
    match: q => matchPrepared(q, { bank: syntheticBank }),
  });

  const server = http.createServer(app);
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const port = server.address().port;

  const postJson = (path, body, signal) => new Promise((resolve, reject) => {
    const req = http.request({
      host: '127.0.0.1', port, method: 'POST', path,
      headers: { 'content-type': 'application/json' },
    }, res => {
      let raw = '';
      res.on('data', c => { raw += c.toString('utf8'); });
      res.on('end', () => {
        try { resolve({ status: res.statusCode, body: raw ? JSON.parse(raw) : null }); }
        catch { resolve({ status: res.statusCode, body: raw }); }
      });
    });
    req.on('error', reject);
    if (signal) {
      signal.addEventListener('abort', () => req.destroy(Object.assign(new Error('Aborted'), { name: 'AbortError' })), { once: true });
    }
    req.write(JSON.stringify(body));
    req.end();
  });

  try {
    // Scenarios 1-15: Intro + Behavioral questions stay strictly local/prepared, ZERO Groq calls.
    const personalQuestions = [
      'Tell me about yourself.',
      'Walk me through your resume.',
      'Can you describe your professional background?',
      'What are you currently working on?',
      'What is your current technology stack?',
      'What are your main responsibilities?',
      'What are your strengths?',
      'What is your biggest weakness?',
      'Tell me about a challenging project.',
      'How do you handle disagreements?',
      'How do you work with international teams?',
      'What makes you a senior software engineer?',
      'Have you ever led a team?',
      'Why are you looking for a new opportunity?',
      'Why are you interested in this position?',
    ];
    for (const question of personalQuestions) {
      const beforeCloud = cloudCalls.length;
      const res = await postJson('/api/answer', {
        question, mode: 'interview', language: 'en', resume, job: midLevelJob, playbook: midPlaybook,
      });
      assert.equal(res.status, 200, question);
      assert.notEqual(res.body.provider, 'groq', `personal question must not use Groq: ${question}`);
      assert.equal(cloudCalls.length, beforeCloud, `zero Groq calls for personal question: ${question}`);
    }

    // Scenarios 16-30: Technical questions — direct prepared wins (#16), generic technical routes to Groq (#17-29) with zero sentinel leakage, personal AI workflow (#30) stays local.
    const diRes = await postJson('/api/answer', {
      question: 'What is dependency injection?', mode: 'interview', language: 'en', resume, job: midLevelJob, playbook: midPlaybook,
    });
    assert.equal(diRes.body.source, 'prepared', 'high-confidence direct prepared answer must retain priority');
    assert.equal(cloudCalls.length, 0);

    const groqTechQuestions = [
      'What are SOLID principles?',
      'What is Clean Architecture?',
      'What is the difference between SOAP and REST?',
      'How does Angular change detection work?',
      'What is the difference between Observable and Promise?',
      'How do you manage subscriptions in Angular?',
      'What is the difference between EF Core and Dapper?',
      'How do you optimize SQL queries?',
      'How do you investigate production issues?',
      'How would you modernize a legacy .NET application?',
      'How would you troubleshoot a Windows Service?',
      'How would you ensure reliable file-based integrations?',
      'How do you approach automated testing?',
    ];
    for (const question of groqTechQuestions) {
      const beforeCloud = cloudCalls.length;
      const res = await postJson('/api/answer', {
        question, mode: 'interview', language: 'en', resume, job: seniorLegacyJob, playbook: seniorPlaybook,
      });
      assert.equal(res.status, 200, question);
      assert.equal(res.body.provider, 'groq', `generic technical question must route to Groq: ${question}`);
      assert.equal(cloudCalls.length, beforeCloud + 1, question);
      const outbound = JSON.stringify(cloudCalls.at(-1).messages);
      assert.equal(outbound.includes(SENTINEL_EMPLOYER), false, `employer sentinel leaked on: ${question}`);
      assert.equal(outbound.includes(SENTINEL_DETAIL), false, `detail sentinel leaked on: ${question}`);
      assert.equal(inspectCloudMessages(cloudCalls.at(-1).messages, { resume, job: seniorLegacyJob, playbook: seniorPlaybook }).safe, true, question);
    }

    // Scenario 30: personal AI workflow stays local.
    const beforeAiPersonal = cloudCalls.length;
    const aiWorkflowRes = await postJson('/api/answer', {
      question: 'How do you use AI in your development workflow?', mode: 'interview', language: 'en', resume, job: midLevelJob, playbook: midPlaybook,
    });
    assert.notEqual(aiWorkflowRes.body.provider, 'groq');
    assert.equal(cloudCalls.length, beforeAiPersonal);

    // Scenarios 31-38 + Section 6E current-project follow-up chain: context preserved and strictly local.
    const currentProjectHistory = [
      { question: 'Tell me about your current project.', answer: 'I maintain an enterprise billing portal using .NET 8 and Angular.', intent: 'current_role' },
    ];
    assert.equal(isScopedRoleFollowUp('What technologies are you using?'), true);
    assert.equal(isScopedRoleFollowUp('What is your main responsibility?'), true);
    const chain = [
      { q: 'What technologies are you using?', a: 'We use C#, .NET 8, Angular, RxJS, and SQL Server.' },
      { q: 'What is your main responsibility?', a: 'I implement full-stack features and automated tests.' },
      { q: 'Can you give me an example?', a: 'I fixed duplicate invoice updates with idempotent handling.' },
    ];
    const runningHistory = [...currentProjectHistory];
    for (const step of chain) {
      const resolved = resolveFollowUpAntecedent(step.q, runningHistory);
      assert.ok(resolved, `must resolve antecedent for: ${step.q}`);
      assert.equal(resolved.rootQuestion || resolved.question, 'Tell me about your current project.');
      runningHistory.push({ question: step.q, answer: step.a, intent: 'behavioral' });
    }

    const storyHistory = [
      { question: 'Tell me about a challenging project.', answer: 'I stabilized the billing queue at ' + SENTINEL_EMPLOYER + '.', intent: 'challenging_feature' },
    ];
    for (const followQ of [
      'Can you give me an example?',
      'What was your contribution?',
      'What challenges did you face?',
      'How did you solve that?',
      'What was the result?',
      'What technologies did you use?',
      'Could you explain that in more detail?',
      'Did you lead that project?',
    ]) {
      assert.ok(isContextualFollowUp(followQ) || isStoryFollowUp(followQ), `follow-up must be recognized: ${followQ}`);
      assert.ok(resolveFollowUpAntecedent(followQ, storyHistory), `antecedent must resolve: ${followQ}`);
      const beforeFollowCloud = cloudCalls.length;
      const res = await postJson('/api/answer', {
        question: followQ, mode: 'interview', language: 'en', resume, job: midLevelJob, playbook: midPlaybook, history: storyHistory,
      });
      assert.equal(res.status, 200, followQ);
      assert.notEqual(res.body.provider, 'groq', `personal follow-up must stay local: ${followQ}`);
      assert.equal(cloudCalls.length, beforeFollowCloud, followQ);
    }

    // Scenario 47: Opportunity isolation & JD-only technology boundaries (WinForms, Windows Services, SOAP, SFTP).
    const crossScoped = scopePlaybookToJob(midPlaybook, seniorLegacyJob, resume);
    assert.doesNotMatch(crossScoped, /Horizon Events/, 'switching opportunity must strip foreign opportunity motivation');
    for (const unverifiedTechQ of [
      'What experience do you have with WinForms?',
      'Have you worked with Windows Services?',
      'Do you have experience with SOAP?',
      'Have you used SFTP in production?',
    ]) {
      const res = await postJson('/api/answer', {
        question: unverifiedTechQ, mode: 'interview', language: 'en', resume, job: seniorLegacyJob, playbook: seniorPlaybook,
      });
      assert.equal(res.body.source, 'needs-source', `JD-only tech must not claim direct experience: ${unverifiedTechQ}`);
    }

    // Scenario 48: Unsupported leadership, Staff/Principal titles, and team-size claims are blocked while honest negatives pass.
    for (const badClaim of [
      'I worked as a Staff Software Engineer on that platform.',
      'I was a Principal Engineer leading the architecture.',
      'I managed a team of 8 developers in that project.',
      'I have formal management experience leading engineering teams.',
    ]) {
      const checked = validatePersonalAnswer(badClaim, { params: { question: 'Have you ever led a team?', resume, job: seniorLegacyJob }, prepared: { intent: 'experience' } });
      assert.ok(checked.reasons.includes('unsupported_leadership'), badClaim);
    }
    const honestBoundary = validatePersonalAnswer('I have not been an engineering manager, and I collaborated as a senior individual contributor.', {
      params: { question: 'Have you ever led a team?', resume, job: seniorLegacyJob }, prepared: { intent: 'experience' },
    });
    assert.equal(honestBoundary.guarded, false, 'honest non-leadership statement must not be falsely flagged');

    // Also block spontaneous unverified claims of WinForms / Windows Services / SOAP / SFTP in personal answers.
    for (const fabricated of [
      'I built WinForms desktop screens in production.',
      'I maintained Windows Services in production.',
      'I implemented SOAP integrations for enterprise clients.',
      'I operated SFTP batch transfers in production.',
    ]) {
      const checked = validatePersonalAnswer(fabricated, { params: { question: 'Tell me about your experience.', resume, job: seniorLegacyJob }, prepared: { intent: 'experience' } });
      assert.ok(checked.reasons.includes('unsupported_experience_claim'), fabricated);
    }

    // Scenario 43 & 44: Groq timeout & Groq unavailable -> clean local fallback.
    cloudMode = 'timeout';
    const timeoutRes = await postJson('/api/answer', { question: 'What is Clean Architecture?', mode: 'interview', language: 'en' });
    assert.equal(timeoutRes.body.provider, 'ollama');
    assert.equal(timeoutRes.body.fallback?.reason, 'timeout');

    cloudMode = 'unavailable';
    const unavailRes = await postJson('/api/answer', { question: 'What is Clean Architecture?', mode: 'interview', language: 'en' });
    assert.equal(unavailRes.body.provider, 'ollama');
    assert.equal(unavailRes.body.fallback?.reason, 'unavailable');

    // Scenario 45: Ollama unavailable on personal question returns clean error without falling back to Groq.
    cloudMode = 'ok';
    localMode = 'unavailable';
    const beforeLocalFailCloud = cloudCalls.length;
    const localFailRes = await postJson('/api/answer', {
      question: 'How did you structure automated testing in your current project?', mode: 'interview', language: 'en', resume, job: midLevelJob, playbook: midPlaybook,
    });
    assert.ok(localFailRes.status >= 500, `unavailable Ollama must return clean error status, got ${localFailRes.status}`);
    assert.equal(cloudCalls.length, beforeLocalFailCloud, 'Ollama failure must NEVER fall back to Groq');
    localMode = 'ok';

    // Scenario 46: External consent withdrawn -> immediate local-only routing.
    const revokeRes = await postJson('/api/llm/config', { cloudConsent: false });
    assert.equal(revokeRes.status, 200);
    assert.equal(revokeRes.body.cloudConsent, false);
    const beforeRevokedCloud = cloudCalls.length;
    const postRevokeRes = await postJson('/api/answer', { question: 'What are SOLID principles?', mode: 'interview', language: 'en' });
    assert.equal(postRevokeRes.body.provider, 'ollama');
    assert.equal(cloudCalls.length, beforeRevokedCloud, 'revoking consent must immediately halt Groq calls');

    // Re-enable consent for Scenario 50: newer question cancels pending slower request so stale response never wins.
    await postJson('/api/llm/config', { cloudConsent: true });
    cloudMode = 'slow';
    const firstAbort = new AbortController();
    const slowPromise = postJson('/api/answer', { question: 'What is Clean Architecture?', mode: 'interview', language: 'en' }, firstAbort.signal).catch(err => err);
    await new Promise(resolve => setTimeout(resolve, 40));
    firstAbort.abort();
    cloudMode = 'ok';
    const fastRes = await postJson('/api/answer', { question: 'What is the difference between EF Core and Dapper?', mode: 'interview', language: 'en' });
    const cancelled = await slowPromise;
    assert.equal(fastRes.status, 200);
    assert.equal(fastRes.body.provider, 'groq');
    assert.ok(cancelled instanceof Error || cancelled?.status !== 200, 'aborted earlier request must not succeed after newer request');

    // Scenario 49: Duplicate transcript events are deduplicated cleanly.
    const gate = createQuestionGate();
    assert.equal(gate.accept('What are you currently working on'), true);
    assert.equal(gate.accept('What are you currently working on?'), false);
  } finally {
    await new Promise(resolve => server.close(resolve));
  }
});

test('practice follow-ups verify every answer up to the active root', () => {
  const profile = { job: 'Sample job', playbook: [
    'Practice international_teams: We discuss changes.',
    'Practice international_teams_example: We reviewed a form.',
    'Practice international_teams_role: I tested it.',
    'Practice international_teams_reason: The form was simpler.',
    'Practice international_teams_challenge: We had two versions.',
    'Practice international_teams_validation: I tested both versions.',
    'Practice international_teams_reflection: I would ask earlier.',
    'Practice international_teams_result: Users could submit the form.'
  ].join('\n') };
  const history = [];
  const ask = question => opportunityReply({ ...profile, mode: 'interview', language: 'en', question, history }, { sample: { profile } });
  for (const [question, expected] of [
    ['How do you work with international teams?', 'We discuss changes.'],
    ['Can you give me an example?', 'We reviewed a form.'],
    ['What was your contribution?', 'I tested it.'],
    ['What was the business impact?', 'Users could submit the form.']
  ]) {
    assert.equal(ask(question)?.answer, expected);
    history.push({ question, answer: expected });
  }
  history.pop();
  for (const [question, angle] of [
    ['Why did you choose that approach?', 'reason'],
    ['What challenges did you face?', 'challenge'],
    ['How did you validate the solution?', 'validation'],
    ['What would you do differently?', 'reflection'],
    ['What was the result?', 'result']
  ]) assert.equal(ask(question)?.intent, 'international_teams_' + angle);
  history[1].answer = 'A different project.';
  assert.equal(ask('What was the business impact?'), null);
  history[1].answer = 'We reviewed a form.';
  const other = { job: 'Other job', playbook: profile.playbook.replace('We discuss changes.', 'We plan together.') };
  assert.equal(opportunityReply({ ...other, mode: 'interview', language: 'en', question: 'What was the business impact?', history },
    { sample: { profile }, other: { profile: other } }), null);
  history[0].kind = 'guarded';
  assert.equal(ask('What was the business impact?'), null);
});

test('Windows service hosting belongs to the host builder', () => {
  assert.doesNotMatch(validateConceptualAnswer("Use EF Core's UseWindowsService method.").text, /EF Core/i);
  const valid = 'UseWindowsService configures the .NET host. EF Core handles data access.';
  assert.equal(validateConceptualAnswer(valid).text, valid);
});

test('modal verbs in a negative experience note are not technologies', () => {
  const ctx = { params: { question: 'How did you validate the solution?', playbook: 'No experience: Could you ask about Kafka?' },
    prepared: { intent: 'behavioral' } };
  const valid = 'I tested who could close the task.';
  assert.equal(validatePersonalAnswer(valid, ctx).text, valid);
  assert.ok(validatePersonalAnswer('I used Kafka in production.', ctx).guarded);
});

test('Senior role fit and retention stay distinct from generic role motivation', () => {
  const cases = [
    ['level_fit', 'You are already a senior developer, right? So why this position?'],
    ['level_fit', "Isn't this role a step backwards for you?"],
    ['why_change', 'What made you decide to explore the market?'],
    ['why_change', 'What would make you leave your current employer?'],
    ['scope_fit', 'What if the responsibilities are below your current experience?'],
    ['retention', 'How can we be sure that you will stay with us?'],
    ['reporting', 'Would you be comfortable reporting to another technical lead?'],
    ['overqualified', 'Are you overqualified for this position?'],
    ['self_assessment', 'What are your strengths and weaknesses?'],
    ['why_company', 'Why are you interested in this company?'],
    ['closing', 'Any questions for us?'],
    ['employed', 'Are you currently employed?'],
    ['motivation', 'What motivates you?'],
    ['english_proficiency', 'How comfortable are you working in English?']
  ];
  for (const [intent, text] of cases) {
    assert.equal(interviewFamily(text), intent, text);
    assert.equal(interviewFamily(new SpeechRouter().push('interview', text, 1000)?.question), intent, text);
  }
  for (const text of ['Why would you move from', 'Would you be comfortable with', 'What are your',
    'Why this company and what is your current salary?', 'What motivates you to use Angular?']) {
    assert.equal(interviewFamily(text), '', text);
  }
});

test('Interview practice: reviewed support topics and conversational prompts survive text routing', () => {
  const cases = [
    ["intro", "Feel free to introduce yourself and then we'll continue with the technical questions."],
    ["intro", "Tell me about yourself."],
    ["previous_experience", "Tell me about your previous experience."],
    ["current_technologies", "What version of Angular are you using?"],
    ["current_technologies", "Which versions of .NET have you worked with?"],
    ["why_change", "Why are you open to new opportunities?"],
    ["why_role", "Why are you interested in this position?"],
    ["employed", "Are you currently employed?"],
    ["salary", "What are your compensation expectations?"],
    ["start_date", "Can you start on January 4th?"],
    ["overlap", "How many hours can you overlap with US business hours?"],
    ["winforms", "Have you worked with Windows Forms?"],
    ["windows_services", "How comfortable are you with Windows Services?"],
    ["sftp", "Do you have any experience with SFTP?"],
    ["soap", "What is your experience with SOAP?"],
    ["dotnet_versions", "Have you worked with both .NET Framework and modern .NET?"],
    ["production_issue_boundary", "Tell me about a production incident."],
    ["closing", "Okay, do you do have any other questions for us, Alex?"],
    ["closing_more", "Any other questions?"],
    ["signals", "What can you tell me about signals?"],
    ["angular_changes", "what what else came with angular, sixty sixteen plus?"],
    ["angular_changes", "which is a new feature that Angular has, but there are another a couple of other changes that Ah, happen in that version. Do you remember? sixteen, seventeen, more or less there?"],
    ["router", "What can you tell me about the router module from angular? What can you do there?"],
    ["router_hints", "One is related to performance and the other one is related to security."],
    ["router_hints", "Do you remember which?"],
    ["router_hints", "Did they have a name?"],
    ["guards", "They are the guards."],
    ["jobs", "How would you troubleshoot a failed integration job?"],
    ["duplicates", "How do you prevent duplicate processing?"],
    ["service", "How would you troubleshoot a Windows Service that won't start?"],
    ["service_definition", "What is a Windows Service?"],
    ["modernization", "How would you modernize a legacy .NET application?"],
    ["sql", "How do you optimize a slow SQL query?"],
    ["transfer", "What is the difference between FTP, FTPS and SFTP?"],
    ["soap_contract", "What is the difference between SOAP and REST?"],
    ["incident", "How would you handle a production incident?"],
    ["observability", "How would you improve observability?"],
    ["framework", "What's the difference between .NET Framework and modern .NET?"],
    ["job_delivery", "What if the job fails after sending the file?"],
    ["assembly", "How would you troubleshoot an assembly loading issue?"],
    ["winforms_ui", "How do you keep a WinForms UI responsive?"],
    ["release", "How do you make builds reproducible?"],
    ["clickonce", "What is ClickOnce?"],
    ["soap_failure", "How do you debug a SOAP fault?"],
    ["lazy_loading", "What is lazy loading in Angular?"],
  ];
  const titles = new Set(cases.map(([id]) => id).slice(0, 19));
  const profile = { job: 'Angular and .NET', resume: 'Synthetic profile',
    playbook: [...titles].map(id => 'Practice ' + id + ': Answer for ' + id + '.').join('\n\n') };
  const profiles = { test: { profile } };
  const params = { ...profile, mode: 'interview', language: 'en', history: [] };
  for (const [expected, text] of cases) {
    const packet = new SpeechRouter().push('interview', text, 1000);
    const statement = /^(One is related|They are the guards)/.test(text);
    if (!statement) assert.ok(packet?.question, text);
    const question = packet?.question || text;
    const r = opportunityReply({ ...params, question }, profiles);
    assert.equal(r?.intent, expected, text);
    assert.equal(r.source, 'prepared');
    params.history.push({ question, answer: r.answer });
  }
  assert.equal(extractQuestion("Why I'm telling you this?"), '');
  for (const question of ['Have you used ClickOnce in production?', 'How much experience do you have with SQL Server?',
    'What is SOAP and what is your salary?', 'What can you tell me about traffic signals?']) {
    assert.equal(opportunityReply({ ...params, question }, profiles), null, question);
  }
  assert.equal(opportunityReply({ ...params, question: 'What is SOAP?', job: 'Other' }, profiles), null);
  assert.equal(opportunityReply({ ...params, question: 'What is SOAP?', playbook: 'Changed' }, profiles), null);
  assert.equal(opportunityReply({ ...params, question: 'Did they have a name?', history: [] }, profiles).source, 'needs-context');
});

test('Interview practice: chunked model instructions and invented examples stay out of the reply', async () => {
  const { createConceptualStreamGuard } = await import('../server/factual-validator.mjs');
  for (const text of [
    'start with the answer. Use one to four spoken sentences, stay strictly on the asked technologies without unrequested tangents, and give a specific example only when it helps.',
    'For example, we implemented caching to improve page load times, which directly impacts performance.',
    'On the security side, we enhanced our authentication process to ensure user data is encrypted and only accessible by authorized users.'
  ]) {
    for (const size of [1, 17, text.length]) {
      const guard = createConceptualStreamGuard({ params: { question: 'Did they have a name?' } });
      const emitted = [];
      for (let i = 0; i < text.length; i += size) emitted.push(...guard.push(text.slice(i, i + size)));
      emitted.push(...guard.flush().emit);
      assert.equal(emitted.join(''), 'Could you clarify which part you would like me to explain?');
    }
  }
});

test('Conversational definitions use only known topics and never rewrite personal or compound questions', async () => {
  const { normalizeConceptInvitation } = await import('../server/llm/privacy.mjs');
  for (const [q, id] of [
    ['What can you tell me about Angular signals?', 'angular_signals'],
    ['Can you tell me about Hangfire?', 'hangfire_jobs'],
    ['Could you walk me through dependency injection?', 'dependency_injection'],
    ['What can you tell us about SQL Server execution plans?', 'sql_execution_plans']
  ]) {
    const normalized = normalizeConceptInvitation(q);
    assert.match(normalized, /^Explain /);
    const decision = policy(normalized);
    assert.equal(decision.canonicalTopic?.topicId, id);
    assert.ok(inspectCloudMessages(buildCanonicalCloudMessages(decision)).safe);
    assert.equal(policy(normalized, { hasCandidateContext: true }).allowed, false);
    assert.equal(policy(normalized, { asksPersonalExperience: true }).allowed, false);
  }
  for (const q of ['What can you tell me about your last project?', 'Can you tell me about Hangfire at ExampleCorp?',
    'What can you tell me about SQL Server? What is your salary?', 'Could you walk me through your resume?',
    'What can you tell me about a production outage?', 'What can you tell me about a recursive CTE you implemented?']) {
    assert.equal(normalizeConceptInvitation(q), q);
    assert.equal(policy(q).allowed, false, q);
  }
});

test('Career, employer and technical drills use only the matching profile', () => {
  const profile = { job: 'Full stack engineering', resume: 'Engineering',
    playbook: 'Practice intro: Short intro.\nPractice previous_experience: Career overview.\nPractice employer_example: At Example.\nPractice background_jobs: Scheduled example.\nPractice closing: Any questions?' };
  const profiles = { test: { profile } };
  const ask = (question, extra = {}) => opportunityReply({ ...profile, mode: 'interview', language: 'en', question, ...extra }, profiles);
  assert.equal(ask('Tell me about yourself.').answer, 'Short intro.');
  assert.equal(ask('Walk me through your resume.').answer, 'Career overview.');
  assert.equal(ask('What did you do at Example?').answer, 'At Example.');
  assert.equal(ask('What did you do at Another?'), null);
  assert.equal(ask('What did you do at Example?', { job: 'Other' }), null);
  assert.equal(ask('Have you used Hangfire in production?').answer, 'Scheduled example.');
  assert.equal(ask('What is a recursive CTE?').intent, 'cte_definition');
  assert.equal(ask('Have you used recursive CTEs at work?'), null);
  assert.equal(ask('What is RabbitMQ?').intent, 'rabbitmq_definition');
  assert.equal(ask('Can you explain the outbox pattern?').intent, 'outbox_definition');
});
