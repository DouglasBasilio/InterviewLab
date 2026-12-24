// Synthetic regression tests for real-interview rehearsal findings:
// compensation precedence & current-vs-expected isolation, playbook-first behavioral/education routing,
// cross-opportunity isolation, and same-topic conversational question grouping.
// Strictly synthetic fixtures only — zero private candidate, recruiter, or employer data.
// Server modules read dataset mode at import time, so they are imported inside `before()` after bootAnswerApp({ legacy: true }).
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { bootAnswerApp } from './support/answer-harness.mjs';
import { SpeechRouter } from '../shared/speech-routing.mjs';
import { normalizeSpeechText, normalizeContextSpeech } from '../shared/speech.mjs';
import { splitSentences, splitCompoundQuestions, extractQuestion } from '../shared/question.mjs';
import { isContextualFollowUp, isStoryFollowUp, isCompatibleAntecedent, needsAntecedentClarification, resolveFollowUpAntecedent, isCrossOpportunityAntecedent } from '../shared/followup.mjs';

let sensitiveFactTopic, isCurrentCompensationQuestion, isVacationAvailabilityQuestion;
let scopePlaybookToJob, preparationSection;
let genericCandidateReply;
let validatePersonalAnswer, validateConceptualAnswer, findUnsupportedMetricClaim, findUnsupportedMentorshipOrResponsibilityClaim, findUnsupportedOutcomeClaim, stripAssistantMetaPreamble, stripQuestionEcho;
let inferInterviewStage, buildInput, experienceGap, experienceSubject;
let classifyQuestion, retrieveContext, prepareRequest;
let isTechnicalApproach;
let matchPrepared;

const STUB_INVENTED = 'In a previous role I earned $99K and built a synthetic system.';

const OPP_A = {
  resume: 'Taylor Morgan — Senior Software Engineer (.NET, SQL Server, NoSQL)\nEducation: Associate of Science in Software Systems, Riverdale College (2020-2022; transferred from Northgate Institute 2019).',
  job: 'Company: Northstar Staffing\nRecruiter: Jordan Ellis\nClient: Undisclosed US-based company\nPosition: Software Engineer - SQL Server & NoSQL\nStage: Initial Recruiter Screening',
  playbook: [
    'Professional introduction:\nI am Taylor, a Senior Software Engineer focused on backend .NET and database systems.',
    'About the company:\nI know Northstar Staffing is a nearshore staffing and digital transformation firm connecting LATAM engineers with international clients, and the end client has not been disclosed yet.',
    'Current project:\nCurrently I work with a remote product and QA team on an enterprise HR SaaS platform using C#, .NET, Angular, TypeScript, and SQL Server.',
    'Target role motivation:\nJordan reached out about this Northstar opportunity, and the SQL Server and NoSQL scope caught my interest.',
    'Previous departure:\nMy previous engagement at Harbor Finance concluded at the end of the contract phase after delivery handoff.',
    'Reason for change:\nThings are going well on my current contract, and I am selective about strong long-term backend opportunities.',
    'Company motivation:\nSince the end client is undisclosed, I am here to learn about the product, team, and priorities.',
    'Confirmed compensation:\nMy expected rate for this role is USD 40 to 45 per hour, roughly USD 6,400 to 7,200 per month at 160 hours, and it is negotiable depending on scope.',
    'Availability:\nI am currently working on a contract, so I would need to coordinate a transition, and I am open to discussing the target start date.',
    'Strengths:\nMy main strengths are backend debugging, clear written communication, and reliable SQL Server delivery.',
    'Education choice:\nI chose Software Systems for its practical focus on software and databases, starting at Northgate Institute and finishing at Riverdale College.',
    'Why hire me:\nI bring strong backend .NET, SQL Server, and NoSQL experience with clear communication.',
    'Questions for the interviewer:\nCould you share more about the client industry, team structure, and next interview steps?',
    'Challenge story:\nOn a large scheduling table I designed idempotent SQL key-change scripts with filtered unique indexes and tests.',
    'Deadline story:\nOn a regulated submission workflow I split delivery into small tested slices and raised risks early.',
    'Initiative story:\nI built a pre-PR checklist from recurring review findings that caught an unintended refactor revert before merge.',
    'Communication story:\nI documented five database checks proving a proposed upsert would mask a cross-app bug and aligned with the lead.',
    'Conflict story:\nWhen the team chose write-model validation over my read workaround, I backed the decision and wrote the validation tests.',
    'SQL Server experience:\nSQL Server has been my primary relational database across ERP, banking at Harbor Finance, retail at Crestline Retail, and my current enterprise SaaS project, covering T-SQL, stored procedures, indexing, and query tuning without being a dedicated DBA.',
    'SQL Server and .NET query optimization experience:\nAcross my .NET and SQL Server work I focus on clean data access, filtered unique indexes, recursive CTEs, and avoiding extra round trips. When diagnosing slow queries, my general approach is to reproduce the issue, check execution plans and indexing, and validate changes with realistic data.',
    'MongoDB and Redis (NoSQL) experience:\nYes. I worked with both MongoDB and Redis at Crestline Retail in distributed .NET backend services alongside SQL Server, without claiming sole ownership of the underlying cluster infrastructure.',
    'Explicit experience boundaries:\nNo hands-on production experience with DynamoDB.'
  ].join('\n\n')
};

const OPP_B = {
  resume: OPP_A.resume,
  job: 'Client: Meridian Tech\nRecruiter: Samira Patel\nPosition: Principal Software Engineer (AI-Assisted Engineering)\nStage 1: Technical Interview',
  playbook: [
    'Professional introduction:\nI am Taylor, a Senior Software Engineer focused on backend .NET and disciplined AI-assisted workflows.',
    'About the company:\nMeridian Tech is a global digital engineering consultancy focused on enterprise modernization and AI-assisted delivery.',
    'Target role motivation:\nMeridian combines enterprise engineering with practical AI-assisted delivery.',
    'Company motivation:\nMeridian stands out for its structured AI engineering practices across enterprise clients.',
    'Confirmed compensation:\nThe confirmed rate for Meridian Tech is USD 32 per hour gross, all-inclusive.',
    'Questions for the interviewer:\nWhich AI coding guardrails and review practices does Meridian use across client teams?'
  ].join('\n\n')
};

let legacyApp;

before(async () => {
  legacyApp = await bootAnswerApp({ legacy: true, reply: () => STUB_INVENTED });
  ({ sensitiveFactTopic, isCurrentCompensationQuestion, isVacationAvailabilityQuestion } = await import('../server/candidate-facts.mjs'));
  ({ scopePlaybookToJob, preparationSection } = await import('../server/preparation-reply.mjs'));
  ({ genericCandidateReply } = await import('../server/generic-candidate.mjs'));
  ({ validatePersonalAnswer, validateConceptualAnswer, findUnsupportedMetricClaim, findUnsupportedMentorshipOrResponsibilityClaim, findUnsupportedOutcomeClaim, stripAssistantMetaPreamble, stripQuestionEcho } = await import('../server/factual-validator.mjs'));
  ({ inferInterviewStage, buildInput, experienceGap, experienceSubject } = await import('../server/interview.mjs'));
  ({ classifyQuestion, retrieveContext, prepareRequest } = await import('../server/context.mjs'));
  ({ isTechnicalApproach } = await import('../server/technical-intent.mjs'));
  ({ matchPrepared } = await import('../server/prepared.mjs'));
});

after(async () => {
  await legacyApp?.close();
});

function askGenericCandidate(question, profile) {
  const scopedPlaybook = scopePlaybookToJob(profile.playbook || '', profile.job || '', profile.resume || '');
  return genericCandidateReply({
    question,
    resume: profile.resume || '',
    job: profile.job || '',
    playbook: scopedPlaybook,
    language: 'en',
    mode: 'interview',
    history: []
  }, matchPrepared);
}

test('compensation topic detector covers natural phrasings without matching SQL/technical lookalikes', () => {
  for (const q of [
    'about the salary',
    'What is your expected rate?',
    'What are your salary expectations?',
    'What monthly compensation are you targeting?',
    'What is your hourly rate?',
    'What is your current salary?',
    'Is your rate negotiable?'
  ]) {
    assert.equal(sensitiveFactTopic(q), 'compensation', q);
  }
  assert.equal(isCurrentCompensationQuestion('What is your current salary?'), true);
  assert.equal(isCurrentCompensationQuestion('How much do you currently earn?'), true);
  assert.equal(isCurrentCompensationQuestion('What are your salary expectations?'), false);
  assert.equal(isCurrentCompensationQuestion('What is your expected rate?'), false);
  for (const tech of [
    'How do you find the second highest salary in a SQL table?',
    'What is rate limiting in an API gateway?',
    'How does a pay-per-use billing model work?'
  ]) {
    assert.equal(sensitiveFactTopic(tech), null, tech);
  }
});

test('salary precedence: active opportunity confirmed rate resolves across all expected-pay phrasings in both modes', async () => {
  const expectedPhrasings = [
    'about the salary',
    'What is your expected rate?',
    'What are your salary expectations?',
    'What monthly compensation are you targeting?',
    'What is your hourly rate?',
    'Is your rate negotiable?'
  ];
  for (const q of expectedPhrasings) {
    const a = await legacyApp.ask(q, OPP_A);
    assert.equal(a.source, 'prepared', `legacy Opp A: ${q}`);
    assert.equal(a.modelCalled, false, `legacy Opp A no LLM: ${q}`);
    assert.match(a.text, /USD 40 to 45 per hour/, `legacy Opp A rate: ${q}`);
    assert.doesNotMatch(a.text, /USD 32|BRL|150,000/i, `legacy Opp A no leak: ${q}`);

    const b = await legacyApp.ask(q, OPP_B);
    assert.equal(b.source, 'prepared', `legacy Opp B: ${q}`);
    assert.equal(b.modelCalled, false, `legacy Opp B no LLM: ${q}`);
    assert.match(b.text, /USD 32 per hour/, `legacy Opp B rate: ${q}`);
    assert.doesNotMatch(b.text, /USD 40|6,400|BRL|150,000/i, `legacy Opp B no leak: ${q}`);

    const gA = askGenericCandidate(q, OPP_A);
    assert.equal(gA.source, 'prepared', `generic Opp A: ${q}`);
    assert.match(gA.answer, /USD 40 to 45 per hour/, `generic Opp A rate: ${q}`);

    const gB = askGenericCandidate(q, OPP_B);
    assert.equal(gB.source, 'prepared', `generic Opp B: ${q}`);
    assert.match(gB.answer, /USD 32 per hour/, `generic Opp B rate: ${q}`);
  }
});

test('current salary stays strictly isolated from expected compensation and never leaks expected rate', async () => {
  const rA = await legacyApp.ask('What is your current salary?', OPP_A);
  assert.equal(rA.source, 'needs-source', 'legacy Opp A current salary must not expose expected rate');
  assert.equal(rA.modelCalled, false);
  assert.doesNotMatch(rA.text, /\d|USD 40|USD 32|BRL/i);

  const gA = askGenericCandidate('What is your current salary?', OPP_A);
  assert.equal(gA.source, 'needs-source', 'generic Opp A current salary must not expose expected rate');
  assert.doesNotMatch(gA.answer, /\d|USD 40|USD 32|BRL/i);

  const withCurrent = {
    ...OPP_A,
    playbook: `${OPP_A.playbook}\n\nConfirmed current salary:\nMy current base rate is confidential and confirmed only in private notes.`
  };
  const rExplicit = await legacyApp.ask('What is your current salary?', withCurrent);
  assert.equal(rExplicit.source, 'prepared', 'legacy explicit confirmed current salary');
  assert.match(rExplicit.text, /confirmed only in private notes/);

  const gExplicit = askGenericCandidate('What is your current salary?', withCurrent);
  assert.equal(gExplicit.source, 'prepared', 'generic explicit confirmed current salary');
  assert.match(gExplicit.answer, /confirmed only in private notes/);
});

test('unknown compensation without playbook confirmation never falls back to stale hardcoded figures', async () => {
  const noComp = { resume: OPP_A.resume, job: `${OPP_A.job}\nBand: $150,000 - $180,000.`, playbook: '' };
  for (const q of ['about the salary', 'What is your expected rate?', 'What monthly compensation are you targeting?', 'Is your rate negotiable?']) {
    const r = await legacyApp.ask(q, noComp);
    assert.equal(r.source, 'needs-source', `legacy unknown comp: ${q}`);
    assert.equal(r.modelCalled, false, `legacy unknown comp no LLM: ${q}`);
    assert.doesNotMatch(r.text, /\d|BRL|150,000/i, `legacy no figure leak: ${q}`);

    const g = askGenericCandidate(q, noComp);
    assert.equal(g.source, 'needs-source', `generic unknown comp: ${q}`);
    assert.doesNotMatch(g.answer, /\d|BRL|150,000/i, `generic no figure leak: ${q}`);
  }
});

test('legacy mode: behavioral, motivation, education, and recruiter questions use active playbook deterministically', async () => {
  const cases = [
    ['Why did you choose that particular major?', /Software Systems.*Riverdale College/i, 'education_choice'],
    ['Why did you choose that school?', /Northgate Institute.*Riverdale College/i, 'education_choice'],
    ['Why are you interviewing with me today?', /Jordan reached out.*Northstar/i, 'why_role'],
    ['What made you apply for this job?', /Jordan reached out.*Northstar/i, 'why_role'],
    ['Why do you want to work here?', /end client is undisclosed/i, 'why_company'],
    ['What made you apply for this job and why do you want to work here?', /end client is undisclosed|Jordan reached out/i, null],
    ['Tell me about a challenge.', /filtered unique indexes/i, 'challenging_feature'],
    ['Tell me about a project with a deadline.', /small tested slices/i, 'deadline_story'],
    ['Tell me about a time you showed initiative.', /pre-PR checklist/i, 'initiative_story'],
    ['Tell me about a time when communication helped you at work.', /five database checks/i, 'communication_story'],
    ['Tell me about a conflict at work.', /write-model validation/i, 'disagreement'],
    ['Why should we hire you?', /SQL Server, and NoSQL/i, 'why_hire'],
    ['Do you have any questions for me?', /client industry.*next interview steps/i, 'questions_for_interviewer']
  ];
  for (const [q, pattern, expectedIntent] of cases) {
    const r = await legacyApp.ask(q, OPP_A);
    assert.equal(r.source, 'prepared', q);
    assert.equal(r.modelCalled, false, `no slow LLM call for: ${q}`);
    assert.match(r.text, pattern, q);
    if (expectedIntent) assert.equal(r.meta.intent, expectedIntent, q);
  }

  // Unconfirmed development areas never fabricate weaknesses
  for (const q of ['What are your development areas?', 'What are your biggest improvement areas?']) {
    const r = await legacyApp.ask(q, OPP_A);
    assert.equal(r.source, 'needs-source', q);
    assert.equal(r.modelCalled, false, q);
  }
});

test('question grouping merges closely spaced same-topic motivation rephrasings without overgrouping distinct topics', () => {
  const router = new SpeechRouter();
  const a = router.push('interview', 'Why are you interviewing with me today?', 1000);
  const b = router.push('interview', 'What made you apply for this job and why do you want to work here?', 4500);
  assert.equal(b.id, a.id, 'same-topic motivation rephrasing within gapMs should share one turn id');
  assert.match(b.question, /Why are you interviewing with me today\?/);
  assert.match(b.question, /apply for this job/i);

  // Distinct topic immediately after must NOT be overgrouped
  const c = router.push('interview', 'What is dependency injection?', 6500);
  assert.notEqual(c.id, b.id, 'unrelated technical question must start a new turn');

  const router2 = new SpeechRouter();
  const d = router2.push('interview', 'Why are you interviewing with me today?', 1000);
  const e = router2.push('interview', 'What are your strengths?', 3500);
  assert.notEqual(e.id, d.id, 'distinct behavioral topic must not overgroup with motivation');

  // Beyond gapMs (8s), even same-topic motivation starts a new turn
  const router3 = new SpeechRouter();
  const f = router3.push('interview', 'Why are you interviewing with me today?', 1000);
  const g = router3.push('interview', 'What made you apply for this job and why do you want to work here?', 11000);
  assert.notEqual(g.id, f.id, 'same-topic question after long gap should not overgroup');
});

test('opportunity switching with previously populated playbook blocks stale salary, recruiter, company, and motivation while keeping reusable intro and stories', async () => {
  // Direction 1: switched active job to OPP_B (Meridian Tech / Samira Patel) while OPP_A's populated playbook is still present
  const switchedToBWithAPlaybook = { resume: OPP_B.resume, job: OPP_B.job, playbook: OPP_A.playbook };
  // Direction 2: switched active job to OPP_A (Northstar Staffing / Jordan Ellis) while OPP_B's populated playbook is still present
  const switchedToAWithBPlaybook = { resume: OPP_A.resume, job: OPP_A.job, playbook: OPP_B.playbook };

  for (const q of ['about the salary', 'What is your expected rate?', 'What monthly compensation are you targeting?', 'Is your rate negotiable?']) {
    const rB = await legacyApp.ask(q, switchedToBWithAPlaybook);
    assert.equal(rB.source, 'needs-source', `legacy Opp B with stale Opp A playbook: ${q}`);
    assert.equal(rB.modelCalled, false);
    assert.doesNotMatch(rB.text, /USD 40|6,400|Northstar|Jordan/i);

    const rA = await legacyApp.ask(q, switchedToAWithBPlaybook);
    assert.equal(rA.source, 'needs-source', `legacy Opp A with stale Opp B playbook: ${q}`);
    assert.equal(rA.modelCalled, false);
    assert.doesNotMatch(rA.text, /USD 32|Meridian|Samira/i);

    const gB = askGenericCandidate(q, switchedToBWithAPlaybook);
    assert.equal(gB.source, 'needs-source', `generic Opp B with stale Opp A playbook: ${q}`);
    assert.doesNotMatch(gB.answer, /USD 40|6,400|Northstar|Jordan/i);

    const gA = askGenericCandidate(q, switchedToAWithBPlaybook);
    assert.equal(gA.source, 'needs-source', `generic Opp A with stale Opp B playbook: ${q}`);
    assert.doesNotMatch(gA.answer, /USD 32|Meridian|Samira/i);
  }

  // Motivation, company, and interviewer questions must never leak stale recruiter/company names
  for (const q of ['Why are you interviewing with me today?', 'What made you apply for this job?', 'Why do you want to work here?', 'Do you have any questions for me?']) {
    const rB = await legacyApp.ask(q, switchedToBWithAPlaybook);
    assert.doesNotMatch(rB.text, /Northstar|Jordan|USD 40|6,400/i, `no Opp A motivation/company leak into Opp B: ${q}`);

    const rA = await legacyApp.ask(q, switchedToAWithBPlaybook);
    assert.doesNotMatch(rA.text, /Meridian|Samira|USD 32/i, `no Opp B motivation/company leak into Opp A: ${q}`);
  }

  // Reusable candidate introduction and behavioral stories are preserved across modes
  const gIntro = askGenericCandidate('Tell me about yourself.', switchedToBWithAPlaybook);
  assert.equal(gIntro.source, 'prepared', 'generic reusable intro preserved');
  assert.match(gIntro.answer, /Taylor.*Senior Software Engineer/i);

  const lIntro = await legacyApp.ask('Tell me about yourself.', switchedToBWithAPlaybook);
  assert.match(lIntro.prompt?.playbook || lIntro.text, /Taylor.*Senior Software Engineer/i, 'legacy reusable intro preserved');

  const challenge = await legacyApp.ask('Tell me about a challenge.', switchedToBWithAPlaybook);
  assert.equal(challenge.source, 'prepared', 'legacy reusable challenge story preserved');
  assert.match(challenge.text, /filtered unique indexes/i);

  // Stale About the company must also be stripped on opportunity switch
  const staleCompany = await legacyApp.ask('What do you know about Northstar Staffing?', switchedToBWithAPlaybook);
  assert.doesNotMatch(staleCompany.text, /Northstar|nearshore staffing/i, 'no stale About the company leak into Opp B');
  const gStaleCompany = askGenericCandidate('What do you know about Northstar Staffing?', switchedToBWithAPlaybook);
  assert.doesNotMatch(gStaleCompany?.answer || '', /Northstar|nearshore staffing/i, 'generic no stale About the company leak into Opp B');
});

test('validatePersonalAnswer blocks unsupported percentage metrics in relative, passive, and impersonal clauses', () => {
  const sources = `${OPP_A.resume}\n\n${OPP_A.playbook}`;
  const fabricatedCases = [
    'At Harbor Finance, I investigated slow SQL Server queries, which resulted in a 30% performance improvement.',
    'At Harbor Finance, optimizing the queries improved performance by 30%.',
    'There was a 30% performance improvement on financial reporting queries at Harbor Finance.',
  ];
  for (const text of fabricatedCases) {
    const res = validatePersonalAnswer(text, {
      params: { question: 'Tell me about your SQL Server experience.', resume: OPP_A.resume, playbook: OPP_A.playbook, language: 'en' },
      prepared: { intent: 'experience' }
    });
    assert.equal(res.guarded, true, `must block unsupported metric before WHAT TO SAY: "${text}"`);
    assert.equal(res.replaced, true);
    assert.doesNotMatch(res.text, /30%/, 'blocked reply must never leak fabricated 30% figure');
  }
  assert.ok(
    findUnsupportedMetricClaim('At Harbor Finance, I investigated slow SQL Server queries, which resulted in a 30% performance improvement.', sources),
    'continuation relative clause inherits personal subject even without personalAnswer flag'
  );
  // Grounded answer without invented metrics still passes
  const grounded = validatePersonalAnswer(
    'At Harbor Finance, I worked on SQL Server stored procedures and query diagnostics alongside the backend team.',
    {
      params: { question: 'Tell me about your SQL Server experience.', resume: OPP_A.resume, playbook: OPP_A.playbook, language: 'en' },
      prepared: { intent: 'experience' }
    }
  );
  assert.equal(grounded.guarded, false, `grounded SQL answer must pass (got ${JSON.stringify(grounded.reasons)})`);
});

test('playbook-backed company knowledge, current project, motivation, and topic experience resolve deterministically without LLM', async () => {
  const cases = [
    ['Tell me about your SQL Server experience.', /Harbor Finance.*Crestline Retail/i, 'experience'],
    ['Have you worked with MongoDB and Redis?', /MongoDB and Redis.*Crestline Retail/i, 'experience'],
    ['Tell me about your current project.', /enterprise HR SaaS platform.*SQL Server/i, 'current_role'],
    ['What do you know about Northstar Staffing?', /nearshore staffing.*end client has not been disclosed/i, 'about_company'],
    ['Why are you interested in this opportunity?', /Jordan reached out.*Northstar/i, 'why_role'],
  ];
  for (const [q, pattern, expectedIntent] of cases) {
    const r = await legacyApp.ask(q, OPP_A);
    assert.equal(r.source, 'prepared', `legacy deterministic: ${q}`);
    assert.equal(r.modelCalled, false, `legacy no LLM: ${q}`);
    assert.match(r.text, pattern, `legacy content: ${q}`);
    assert.equal(r.meta.intent, expectedIntent, `legacy intent: ${q}`);

    const g = askGenericCandidate(q, OPP_A);
    assert.equal(g?.source, 'prepared', `generic deterministic: ${q}`);
    assert.match(g?.answer || '', pattern, `generic content: ${q}`);
  }

  // Unconfirmed tech (DynamoDB) and mixed confirmed+unconfirmed tech must never match SQL Server experience
  const gDyn = askGenericCandidate('Have you worked with DynamoDB?', OPP_A);
  assert.equal(gDyn?.source, 'needs-source', 'unconfirmed DynamoDB hits honest boundary');
  assert.doesNotMatch(gDyn?.answer || '', /Harbor Finance|Crestline Retail/i);

  const gMixed = askGenericCandidate('Have you worked with SQL Server and DynamoDB?', OPP_A);
  assert.equal(gMixed?.source, 'needs-source', 'mixed SQL Server + DynamoDB must not falsely return SQL-only section');
});

test('splitSentences separates concatenated manual questions without breaking dotted technical identifiers', () => {
  assert.deepEqual(
    splitSentences('About the salary.What do you know about Northstar Staffing?'),
    ['About the salary.', 'What do you know about Northstar Staffing?']
  );
  assert.deepEqual(
    splitSentences('What is your rate?What do you know about Northstar Staffing?'),
    ['What is your rate?', 'What do you know about Northstar Staffing?']
  );
  assert.deepEqual(
    splitSentences('Explain System.Text.Json and DbContext.SaveChanges in ASP.NET Core 8.0.'),
    ['Explain System.Text.Json and DbContext.SaveChanges in ASP.NET Core 8.0.']
  );
});

test('compound manual input resolves both independent intents instead of silently dropping the second', async () => {
  for (const q of [
    'About the salary.What do you know about Northstar Staffing?',
    'About the salary. What do you know about Northstar Staffing?',
  ]) {
    const r = await legacyApp.ask(q, OPP_A);
    assert.equal(r.source, 'prepared', `legacy compound: ${q}`);
    assert.equal(r.modelCalled, false, `legacy compound no LLM: ${q}`);
    assert.equal(r.meta.intent, 'compound_answer', `legacy compound intent: ${q}`);
    assert.match(r.text, /USD 40 to 45 per hour/, `legacy compound includes compensation: ${q}`);
    assert.match(r.text, /nearshore staffing/i, `legacy compound includes company knowledge: ${q}`);

    const g = askGenericCandidate(q, OPP_A);
    assert.equal(g?.source, 'prepared', `generic compound: ${q}`);
    assert.equal(g?.intent, 'compound_answer', `generic compound intent: ${q}`);
    assert.match(g?.answer || '', /USD 40 to 45 per hour/, `generic compound includes compensation: ${q}`);
    assert.match(g?.answer || '', /nearshore staffing/i, `generic compound includes company knowledge: ${q}`);
  }
});

test('availability is treated as a sensitive factual topic: confirmed uses playbook, unknown never fabricates dates, and LLM date claims are blocked', async () => {
  const availQuestions = [
    'What is your availability for starting this role?',
    'How soon would you be able to join us?',
    'When could you realistically start?',
    'Do you have a notice period?',
  ];
  for (const q of availQuestions) {
    assert.equal(sensitiveFactTopic(q), 'availability', q);

    // Confirmed synthetic availability resolves deterministically
    const r = await legacyApp.ask(q, OPP_A);
    assert.equal(r.source, 'prepared', `legacy confirmed availability: ${q}`);
    assert.equal(r.modelCalled, false, `legacy no LLM: ${q}`);
    assert.match(r.text, /coordinate a transition/i, `legacy confirmed availability text: ${q}`);

    const g = askGenericCandidate(q, OPP_A);
    assert.equal(g?.source, 'prepared', `generic confirmed availability: ${q}`);
    assert.match(g?.answer || '', /coordinate a transition/i, `generic confirmed availability text: ${q}`);

    // Unknown availability with an unrelated March 2027 education date never invents a start date
    const noAvail = {
      resume: `${OPP_A.resume}\nPostgraduate study expected completion: March 2027.`,
      job: OPP_A.job,
      playbook: 'Professional introduction:\nI am Taylor, a Senior Software Engineer.'
    };
    const rUnknown = await legacyApp.ask(q, noAvail);
    assert.equal(rUnknown.source, 'needs-source', `legacy unknown availability: ${q}`);
    assert.equal(rUnknown.modelCalled, false, `legacy unknown availability no LLM: ${q}`);
    assert.doesNotMatch(rUnknown.text, /March|2027|next year|two weeks|immediately/i, `no invented date: ${q}`);

    const gUnknown = askGenericCandidate(q, noAvail);
    assert.equal(gUnknown?.source, 'needs-source', `generic unknown availability: ${q}`);
    assert.doesNotMatch(gUnknown?.answer || '', /March|2027|next year|two weeks|immediately/i, `generic no invented date: ${q}`);
  }

  // Technical "high availability" is NOT candidate availability
  assert.equal(sensitiveFactTopic('How do you design high availability in SQL Server?'), null);

  // Defense-in-depth: post-generation validator blocks fabricated availability dates even if resume mentions March 2027
  const blockedDate = validatePersonalAnswer('How does March next year work for you?', {
    params: {
      question: 'What is your availability for starting this role?',
      resume: `${OPP_A.resume}\nPostgraduate study expected completion: March 2027.`,
      playbook: '',
      language: 'en'
    },
    prepared: { intent: 'general' }
  });
  assert.equal(blockedDate.guarded, true, 'must block fabricated start date');
  assert.doesNotMatch(blockedDate.text, /March|next year/i);

  // Cross-opportunity switching strips stale Availability from OPP_A
  const switchedToBWithAPlaybook = { resume: OPP_B.resume, job: OPP_B.job, playbook: OPP_A.playbook };
  const rStale = await legacyApp.ask('What is your availability for starting this role?', switchedToBWithAPlaybook);
  assert.equal(rStale.source, 'needs-source', 'stale Opp A availability must not leak into Opp B');
  assert.doesNotMatch(rStale.text, /currently working on a contract/i);
});

test('multi-intent single-sentence questions and semantic paraphrases compose verified answers without dropping the second intent', async () => {
  assert.deepEqual(
    splitCompoundQuestions('What is your rate, and what is your availability for starting this role?'),
    ['What is your rate?', 'what is your availability for starting this role?']
  );
  assert.deepEqual(
    splitCompoundQuestions("What's your rate and when can you start?"),
    ["What's your rate?", 'when can you start?']
  );

  // Compensation + availability (both confirmed)
  for (const q of [
    'What is your rate, and what is your availability for starting this role?',
    "What's your rate and when can you start?",
  ]) {
    const r = await legacyApp.ask(q, OPP_A);
    assert.equal(r.source, 'prepared', `legacy rate+availability: ${q}`);
    assert.equal(r.modelCalled, false);
    assert.equal(r.meta.intent, 'compound_answer');
    assert.match(r.text, /USD 40 to 45 per hour/, `includes rate: ${q}`);
    assert.match(r.text, /coordinate a transition/i, `includes availability: ${q}`);

    const g = askGenericCandidate(q, OPP_A);
    assert.equal(g?.intent, 'compound_answer', `generic rate+availability: ${q}`);
    assert.match(g?.answer || '', /USD 40 to 45 per hour/);
    assert.match(g?.answer || '', /coordinate a transition/i);
  }

  // Compensation confirmed + availability unknown still answers BOTH without dropping availability
  const compOnlyOpp = {
    resume: OPP_A.resume,
    job: OPP_A.job,
    playbook: 'Confirmed compensation:\nMy expected rate is USD 40 to 45 per hour.'
  };
  const rMixed = await legacyApp.ask('What is your rate, and what is your availability for starting this role?', compOnlyOpp);
  assert.equal(rMixed.modelCalled, false);
  assert.equal(rMixed.meta.intent, 'compound_answer');
  assert.match(rMixed.text, /USD 40 to 45 per hour/);
  assert.match(rMixed.text, /transition timeline/i);

  // Semantic paraphrases for SQL background, query optimization, relational + non-relational, and improvement areas
  const withDevArea = {
    ...OPP_A,
    playbook: `${OPP_A.playbook}\n\nConfirmed development area:\nImproving spoken fluency when explaining complex architecture.\n\nConfirmed development impact:\nI communicate daily in English but want even sharper clarity.\n\nConfirmed development action:\nI practice regularly in lessons and daily team discussions.`
  };
  const semanticCases = [
    ['Could you walk me through your SQL background?', /Harbor Finance.*Crestline Retail/i],
    ['Tell me about your experience with .NET and SQL Server, specifically with query optimization and performance tuning.', /filtered unique indexes.*general approach/i],
    ['Can you describe your experience optimizing database queries?', /filtered unique indexes.*general approach/i],
    ['How have you worked with relational and non-relational databases?', /Harbor Finance[\s\S]*MongoDB and Redis at Crestline Retail/i],
    ['Where do you see room for improvement?', /Improving spoken fluency/i],
    ['What aspects of your English are you improving?', /Improving spoken fluency/i],
    ['What are your strengths and improvement areas?', /backend debugging[\s\S]*Improving spoken fluency/i],
  ];
  for (const [q, pattern] of semanticCases) {
    const r = await legacyApp.ask(q, withDevArea);
    assert.equal(r.source, 'prepared', `semantic paraphrase prepared: ${q}`);
    assert.equal(r.modelCalled, false, `semantic paraphrase no LLM: ${q}`);
    assert.match(r.text, pattern, `semantic paraphrase match: ${q}`);
  }
});

test('assistant meta-language preambles are stripped from spoken answers while natural openings pass untouched', () => {
  const preambled = stripAssistantMetaPreamble('Sure, here\'s how you could answer:\n"I worked with SQL Server at Harbor Finance."');
  assert.equal(preambled.stripped, true);
  assert.equal(preambled.text, 'I worked with SQL Server at Harbor Finance.');

  const personalRes = validatePersonalAnswer("Sure, here's how you could answer:\nI worked with SQL Server at Harbor Finance.", {
    params: { question: 'Tell me about SQL Server.', resume: OPP_A.resume, playbook: OPP_A.playbook, language: 'en' },
    prepared: { intent: 'experience' }
  });
  assert.equal(personalRes.guarded, true);
  assert.equal(personalRes.text, 'I worked with SQL Server at Harbor Finance.');
  assert.doesNotMatch(personalRes.text, /here's how you could answer/i);

  const thirdPerson = validatePersonalAnswer('Based on your resume, the candidate has experience with SQL Server.', {
    params: { question: 'Tell me about SQL Server.', resume: OPP_A.resume, playbook: OPP_A.playbook, language: 'en' },
    prepared: { intent: 'experience' }
  });
  assert.equal(thirdPerson.guarded, true);
  assert.doesNotMatch(thirdPerson.text, /based on your resume|the candidate has/i);

  const conceptualRes = validateConceptualAnswer("Sure, here's how you could answer:\nAn index speeds up reads by avoiding full table scans.", {
    params: { question: 'What is a database index?', resume: '', playbook: '', language: 'en' },
    prepared: { intent: 'concept' }
  });
  assert.equal(conceptualRes.text, 'An index speeds up reads by avoiding full table scans.');

  const natural = stripAssistantMetaPreamble("Sure! I've been working in software engineering for over 10 years.");
  assert.equal(natural.stripped, false);
});

test('interview stage awareness infers recruiter, technical, and principal depth from existing opportunity context', () => {
  assert.equal(inferInterviewStage({ job: OPP_A.job }), 'recruiter');
  assert.equal(inferInterviewStage({ job: OPP_B.job }), 'principal');
  assert.equal(inferInterviewStage({ job: 'Stage 1: Technical Interview for Senior .NET Engineer' }), 'technical');
  assert.equal(inferInterviewStage({ job: '' }), null);

  const recruiterPrompt = buildInput({ question: 'Tell me about your work.', job: OPP_A.job, intent: 'experience' });
  assert.match(recruiterPrompt, /recruiter screening.*40 to 80 words/i);

  const principalPrompt = buildInput({ question: 'Tell me about your work.', job: OPP_B.job, intent: 'experience' });
  assert.match(principalPrompt, /trade-offs, risks, and technical leadership/i);
});

test('semantic intro family resolves background, resume, career, and unseen paraphrases deterministically without false negative boundaries', async () => {
  const introParaphrases = [
    'Tell me about your previous experience',
    'Could you describe your prior work experience?',
    'Tell me about yourself.',
    'Could you walk me through your professional background?',
    'Could you introduce yourself?',
    'Tell me a little about yourself.',
    'Tell me about your career so far.',
    'Give me an overview of your experience.',
    'Walk me through your resume.',
    'How did you get into software development?',
    // Unseen paraphrases not copied from prepared dataset
    'Could you share a brief summary of your work history?',
    'Talk me through your career path.',
    'Give me a quick overview of your background.',
  ];
  for (const q of introParaphrases) {
    assert.equal(classifyQuestion(q), 'intro', `classifyQuestion intro: ${q}`);

    const rA = await legacyApp.ask(q, OPP_A);
    assert.equal(rA.source, 'prepared', `legacy Opp A intro: ${q}`);
    assert.equal(rA.modelCalled, false, `legacy Opp A no LLM: ${q}`);
    assert.match(rA.text, /Taylor.*Senior Software Engineer/i, `legacy Opp A intro text: ${q}`);
    assert.doesNotMatch(rA.text, /don't have hands-on production experience/i, `no fabricated negative boundary: ${q}`);

    const gA = askGenericCandidate(q, OPP_A);
    assert.equal(gA?.source, 'prepared', `generic Opp A intro: ${q}`);
    assert.match(gA?.answer || '', /Taylor.*Senior Software Engineer/i, `generic Opp A intro text: ${q}`);

    const rB = await legacyApp.ask(q, OPP_B);
    assert.equal(rB.source, 'prepared', `legacy Opp B intro: ${q}`);
    assert.equal(rB.modelCalled, false);
    assert.match(rB.text, /Taylor.*Senior Software Engineer/i);
  }

  // Technology-qualified background ("your SQL background") must stay on SQL Server experience, NOT intro
  assert.notEqual(classifyQuestion('Could you walk me through your SQL background?'), 'intro');
  const sqlBg = await legacyApp.ask('Could you walk me through your SQL background?', OPP_A);
  assert.equal(sqlBg.source, 'prepared');
  assert.match(sqlBg.text, /Harbor Finance.*Crestline Retail/i);
});

test('semantic motivation family resolves opportunity/team paraphrases and unseen variations per active opportunity without cross-leakage', async () => {
  const motivationParaphrases = [
    'What attracted you to this opportunity?',
    'What caught your attention about this role?',
    'What made you interested in speaking with us?',
    'Why are you considering this position?',
    'Why would you like to join our team?',
    'What interests you about this opportunity?',
    // Unseen paraphrases
    'What appealed to you about this opening?',
    'What sparked your interest in talking with us?',
    'Why are you exploring this role?',
  ];
  for (const q of motivationParaphrases) {
    assert.equal(classifyQuestion(q), 'motivation', `classifyQuestion motivation: ${q}`);

    const rA = await legacyApp.ask(q, OPP_A);
    assert.equal(rA.source, 'prepared', `legacy Opp A motivation: ${q}`);
    assert.equal(rA.modelCalled, false, `legacy Opp A no LLM: ${q}`);
    assert.match(rA.text, /Northstar|end client is undisclosed/i, `Opp A motivation: ${q}`);
    assert.doesNotMatch(rA.text, /Meridian|Samira|healthcare|patient privacy/i, `no cross-leak or invented industry: ${q}`);

    const rB = await legacyApp.ask(q, OPP_B);
    assert.equal(rB.source, 'prepared', `legacy Opp B motivation: ${q}`);
    assert.equal(rB.modelCalled, false, `legacy Opp B no LLM: ${q}`);
    assert.match(rB.text, /Meridian/i, `Opp B motivation: ${q}`);
    assert.doesNotMatch(rB.text, /Northstar|Jordan|undisclosed/i, `no Opp A leak into Opp B: ${q}`);

    const gA = askGenericCandidate(q, OPP_A);
    assert.equal(gA?.source, 'prepared', `generic Opp A motivation: ${q}`);
    assert.match(gA?.answer || '', /Northstar|end client is undisclosed/i);

    const gB = askGenericCandidate(q, OPP_B);
    assert.equal(gB?.source, 'prepared', `generic Opp B motivation: ${q}`);
    assert.match(gB?.answer || '', /Meridian/i);
  }

  // Switching to OPP_B with stale OPP_A playbook never leaks OPP_A motivation
  const switchedToB = { resume: OPP_B.resume, job: OPP_B.job, playbook: OPP_A.playbook };
  const rStale = await legacyApp.ask('What attracted you to this opportunity?', switchedToB);
  assert.doesNotMatch(rStale.text, /Northstar|Jordan/i);
});

test('validator preserves confirmed client/product names from preparedAnswer, never fabricates negative client boundaries, and strips interviewer question echo', () => {
  // 1. Confirmed client/product in preparedAnswer handed to LLM must NOT trigger a fake "no experience" boundary
  const withPreparedClient = validatePersonalAnswer(
    'Currently I work through Horizon Staffing on the CloudSuite platform using C# and SQL Server.',
    {
      params: { question: 'Could you walk me through your professional background?', resume: OPP_A.resume, playbook: OPP_A.playbook, language: 'en' },
      prepared: { intent: 'intro', preparedAnswer: 'Currently I work through Horizon Staffing on the CloudSuite HR platform using C# and SQL Server.' }
    }
  );
  assert.equal(withPreparedClient.guarded, false, `confirmed prepared client must pass (got ${JSON.stringify(withPreparedClient.reasons)})`);

  // 2. Even an unlisted non-tech proper noun on a broad background question must NEVER produce "I don't have hands-on production experience with X yet."
  const unknownClientOnIntro = validatePersonalAnswer(
    'Currently I work on the UnlistedBrand platform using C# and SQL Server.',
    {
      params: { question: 'Could you walk me through your professional background?', resume: OPP_A.resume, playbook: OPP_A.playbook, language: 'en' },
      prepared: { intent: 'intro' }
    }
  );
  assert.doesNotMatch(unknownClientOnIntro.text, /don't have hands-on production experience with UnlistedBrand/i);

  // 3. Leading interviewer-question echo is stripped cleanly
  const echo = stripQuestionEcho(
    'Jordan, what attracted you to this opportunity? The backend SQL Server and NoSQL scope caught my interest.',
    'What attracted you to this opportunity?'
  );
  assert.equal(echo.stripped, true);
  assert.equal(echo.text, 'The backend SQL Server and NoSQL scope caught my interest.');

  const personalEcho = validatePersonalAnswer(
    'Jordan, what attracted you to this opportunity? The SQL Server and NoSQL scope caught my interest.',
    {
      params: { question: 'What attracted you to this opportunity?', resume: OPP_A.resume, playbook: OPP_A.playbook, language: 'en' },
      prepared: { intent: 'motivation' }
    }
  );
  assert.equal(personalEcho.text, 'The SQL Server and NoSQL scope caught my interest.');

  const conceptualEcho = validateConceptualAnswer(
    'What is dependency injection? Dependency injection passes dependencies into a class rather than creating them inside.',
    { params: { question: 'What is dependency injection?', resume: '', playbook: '', language: 'en' }, prepared: { intent: 'concept' } }
  );
  assert.equal(conceptualEcho.text, 'Dependency injection passes dependencies into a class rather than creating them inside.');
});

test('intent precedence keeps previous_departure (including ASR pronoun slips) and why_change separate from why_role', async () => {
  const departureQuestions = [
    'Why did you leave your previous position?',
    'Why did he leave your previous position?',
    'Why did she leave your last job?',
    'Why did they leave your former role?',
    "Why'd you leave your last company?",
    'What made you leave your previous role?',
    'What was your reason for leaving your previous position?',
  ];
  for (const q of departureQuestions) {
    const r = await legacyApp.ask(q, OPP_A);
    assert.equal(r.source, 'prepared', `legacy previous_departure: ${q}`);
    assert.equal(r.modelCalled, false, `legacy no LLM: ${q}`);
    assert.equal(r.meta.intent, 'previous_departure', `must resolve to previous_departure, not why_role: ${q}`);
    assert.match(r.text, /Harbor Finance concluded/i, `previous_departure text: ${q}`);
    assert.doesNotMatch(r.text, /Northstar|Jordan reached out/i, `must not return why_role: ${q}`);

    const g = askGenericCandidate(q, OPP_A);
    assert.equal(g?.source, 'prepared', `generic previous_departure: ${q}`);
    assert.match(g?.answer || '', /Harbor Finance concluded/i, `generic previous_departure text: ${q}`);
    assert.doesNotMatch(g?.answer || '', /Northstar|Jordan reached out/i, `generic must not return why_role: ${q}`);
  }

  // why_change takes precedence over why_role for leaving current position / seeking a new position
  for (const q of [
    'Why are you looking to leave your current position?',
    'Why are you looking for a new position?',
    'Why are you considering a change?',
  ]) {
    const r = await legacyApp.ask(q, OPP_A);
    assert.equal(r.source, 'prepared', `legacy why_change: ${q}`);
    assert.equal(r.modelCalled, false);
    assert.equal(r.meta.intent, 'why_change', `must resolve to why_change: ${q}`);
    assert.match(r.text, /going well on my current contract/i);
    assert.doesNotMatch(r.text, /Harbor Finance concluded|Northstar/i);
  }

  // True opportunity motivation still resolves to why_role
  for (const q of [
    'Why are you interested in this position?',
    'What attracted you to this opportunity?',
  ]) {
    const r = await legacyApp.ask(q, OPP_A);
    assert.equal(r.source, 'prepared');
    assert.equal(r.meta.intent, 'why_role');
    assert.match(r.text, /Northstar/i);
  }
});

test('post-merge consolidation: blocks unsupported Azure Machine Learning and Dialogflow claims even when Azure and Learning appear separately', async () => {
  const resumeWithAzureAndLearning = `${OPP_A.resume}\nContinuous Learning: Studying software engineering.\nHarbor Finance (2022-2025)\n- Built .NET APIs deployed with Azure DevOps.`;

  // Pre-LLM gap checks catch multi-word Azure Machine Learning and Dialogflow
  assert.match(String(experienceGap('Do you have experience with Azure Machine Learning?', resumeWithAzureAndLearning) || ''), /azure machine learning/i);
  assert.match(String(experienceGap('Have you worked with Dialogflow?', resumeWithAzureAndLearning) || ''), /dialogflow/i);

  for (const q of [
    'Do you have hands-on experience with Azure Machine Learning?',
    'Have you used Dialogflow in production?'
  ]) {
    const r = await legacyApp.ask(q, { resume: resumeWithAzureAndLearning, job: OPP_B.job, playbook: '' });
    assert.equal(r.source, 'needs-source', q);
    assert.equal(r.modelCalled, false, q);
  }

  // Post-generation personal & conceptual validators block fabricated Azure ML and Dialogflow claims
  const badAzureMl = validatePersonalAnswer(
    'I have used Azure Machine Learning to train predictive models and integrated Dialogflow for conversational bots.',
    {
      params: { question: 'Tell me about your AI experience.', resume: resumeWithAzureAndLearning, playbook: '', language: 'en' },
      prepared: { intent: 'experience' }
    }
  );
  assert.equal(badAzureMl.guarded, true);
  assert.ok(badAzureMl.reasons.includes('unsupported_experience_claim'));
  assert.doesNotMatch(badAzureMl.text, /trained predictive models|conversational bots/i);

  const badDialogflow = validatePersonalAnswer(
    'My experience includes Dialogflow for customer support automation.',
    {
      params: { question: 'What AI tools have you used?', resume: resumeWithAzureAndLearning, playbook: '', language: 'en' },
      prepared: { intent: 'experience' }
    }
  );
  assert.equal(badDialogflow.guarded, true);
  assert.ok(badDialogflow.reasons.includes('unsupported_experience_claim'));

  const badConceptClaim = validateConceptualAnswer(
    'Machine learning pipelines automate model training. I trained models in Azure Machine Learning and integrated Dialogflow in my last project.',
    {
      params: { question: 'How do ML pipelines work?', resume: resumeWithAzureAndLearning, playbook: '', language: 'en' },
      prepared: { intent: 'concept' }
    }
  );
  assert.equal(badConceptClaim.guarded, true);
  assert.doesNotMatch(badConceptClaim.text, /Azure Machine Learning|Dialogflow/i);
});

test('post-merge consolidation: guards vacation/PTO/time-off questions and blocks invented vacation dates', async () => {
  const vacationQuestions = [
    'Do you have any planned vacations coming up?',
    'Are you planning any time off or PTO soon?',
    'Any upcoming holidays or travel plans we should know about?',
    'When do you return to work?'
  ];
  for (const q of vacationQuestions) {
    assert.equal(sensitiveFactTopic(q), 'availability', `availability topic: ${q}`);
    assert.equal(isVacationAvailabilityQuestion(q), true, `vacation detector: ${q}`);
    // Generic transition-timeline availability must NOT authorize vacation answers
    const r = await legacyApp.ask(q, OPP_A);
    assert.equal(r.source, 'needs-source', `legacy vacation guard: ${q}`);
    assert.equal(r.modelCalled, false, `no LLM on unconfirmed vacation: ${q}`);
    assert.doesNotMatch(r.text, /\b(?:January|February|March|April|May|June|July|August|September|October|November|December)\b/i);

    const g = askGenericCandidate(q, OPP_A);
    assert.equal(g?.source, 'needs-source', `generic vacation guard: ${q}`);
  }

  // Confirmed vacation note in active playbook resolves deterministically (synthetic dates only)
  const withConfirmedVacation = {
    ...OPP_A,
    playbook: `${OPP_A.playbook}\n\nPlanned vacation:\nI have a planned vacation from May 10 to May 17, 2028, and I return to work on May 18, 2028.`
  };
  const confirmed = await legacyApp.ask('Do you have any planned vacations coming up?', withConfirmedVacation);
  assert.equal(confirmed.source, 'prepared');
  assert.equal(confirmed.modelCalled, false);
  assert.match(confirmed.text, /May 10 to May 17, 2028/);

  // Spontaneous LLM vacation fabrication on a general/availability turn is blocked
  const fabricated = validatePersonalAnswer(
    'I have a planned vacation next month and will be back on June 5, 2028.',
    {
      params: { question: 'Is there anything else we should know about your schedule?', resume: OPP_A.resume, playbook: OPP_A.playbook, language: 'en' },
      prepared: { intent: 'general' }
    }
  );
  assert.equal(fabricated.guarded, true);
  assert.ok(fabricated.reasons.includes('unsupported_availability_claim'));
  assert.doesNotMatch(fabricated.text, /June 5, 2028/i);
});

test('post-merge consolidation: blocks unsupported relational-and-document database synchronization claims', async () => {
  const separateDbResume = [
    'Taylor Morgan — Senior Software Engineer',
    'Harbor Finance (2022-2025)',
    '- Maintained SQL Server schemas, stored procedures, and query optimization for banking workflows.',
    'Crestline Retail (2020-2022)',
    '- Built distributed .NET services storing product catalogs in MongoDB and caching sessions in Redis.'
  ].join('\n');

  assert.equal(
    experienceGap('Have you synchronized relational and document databases?', separateDbResume),
    'synchronizing relational and document databases'
  );
  assert.equal(
    experienceGap('Do you have experience syncing SQL Server and MongoDB?', separateDbResume),
    'synchronizing relational and document databases'
  );

  const guarded = await legacyApp.ask('Have you ever synchronized relational and document databases?', {
    resume: separateDbResume,
    job: OPP_A.job,
    playbook: ''
  });
  assert.equal(guarded.source, 'needs-source');
  assert.equal(guarded.modelCalled, false);

  const badClaim = validatePersonalAnswer(
    'At Crestline Retail I synchronized SQL Server and MongoDB in production to keep relational and document databases in sync.',
    {
      params: { question: 'How have you worked with SQL and NoSQL?', resume: separateDbResume, playbook: '', language: 'en' },
      prepared: { intent: 'experience' }
    }
  );
  assert.equal(badClaim.guarded, true);
  assert.ok(badClaim.reasons.includes('unsupported_cross_db_sync_claim'));

  // When a single affirmative paragraph genuinely documents syncing them, it is allowed
  const verifiedSyncResume = `${separateDbResume}\n\nData Sync Project (2024-2025)\n- Synchronized SQL Server relational tables with MongoDB document projections via an outbox worker.`;
  assert.equal(experienceGap('Have you synchronized relational and document databases?', verifiedSyncResume), null);
  const allowed = validatePersonalAnswer(
    'I synchronized SQL Server relational tables with MongoDB document projections using an outbox worker.',
    {
      params: { question: 'Have you synchronized relational and document databases?', resume: verifiedSyncResume, playbook: '', language: 'en' },
      prepared: { intent: 'experience' }
    }
  );
  assert.equal(allowed.guarded, false);
});

test('post-merge consolidation: preserves context across stored procedure follow-ups and requires antecedent when unanchored', async () => {
  const followUps = [
    'When would you avoid them?',
    'When should we avoid using them?',
    'How do you debug them?',
    'How would you test them in production?',
    'How do you version them?',
    'What about versioning them?',
    'What if they cause locking?'
  ];
  const spHistory = [{
    question: 'How do you optimize slow stored procedures in SQL Server?',
    answer: 'I check the execution plan, inspect parameter sniffing and missing indexes, and avoid unnecessary scans.',
    intent: 'stored_procedures'
  }];

  for (const q of followUps) {
    assert.equal(isContextualFollowUp(q), true, `follow-up recognized: ${q}`);
    assert.equal(needsAntecedentClarification(q), true, `needs antecedent when alone: ${q}`);
    const resolved = resolveFollowUpAntecedent(q, spHistory, matchPrepared);
    assert.ok(resolved, `resolved antecedent for: ${q}`);
    assert.match(resolved.question, /stored procedures/i, `kept stored procedures topic: ${q}`);

    // Without antecedent, fails closed to clarification
    const unanchored = await legacyApp.ask(q, { ...OPP_A, history: [] });
    assert.equal(unanchored.source, 'needs-context', `unanchored clarification: ${q}`);
    assert.equal(unanchored.meta.intent, 'clarification', `unanchored intent: ${q}`);
    assert.equal(unanchored.modelCalled, false);
  }

  // With stored procedure history, follow-up carries previous turn into the prompt
  const anchored = await legacyApp.ask('When would you avoid them?', { ...OPP_A, history: spHistory });
  assert.equal(anchored.modelCalled, true);
  assert.equal(anchored.prompt.previous?.question, spHistory[0].question);
});

test('post-merge consolidation: isolates slow production API troubleshooting from unrelated candidate/job context', () => {
  const troubleshootingPrompts = [
    'How would you investigate a slow production API?',
    'If a production API becomes slow, how would you investigate it?',
    'Suppose an API in production is suddenly slow — how do you diagnose it?',
    'Imagine a slow production API, what would you check first?',
    'A production API starts timing out. Walk me through how you would troubleshoot it.'
  ];
  for (const q of troubleshootingPrompts) {
    assert.equal(isTechnicalApproach(q), true, `isTechnicalApproach: ${q}`);
    assert.equal(classifyQuestion(q), 'concept', `classifyQuestion concept: ${q}`);
    const req = prepareRequest({ question: q, resume: OPP_A.resume, job: OPP_A.job, playbook: OPP_A.playbook });
    assert.equal(req.intent, 'concept', `prepareRequest intent: ${q}`);
    assert.equal(req.resume, '', `no unrelated resume leaked: ${q}`);
    assert.equal(req.job, '', `no unrelated job leaked: ${q}`);
    assert.equal(req.playbook, '', `no unrelated playbook leaked: ${q}`);
  }
});

test('post-merge consolidation: experience retrieval includes dated project bullets alongside Skills and allows richer playbook examples', () => {
  const resumeWithSkillsAndProjects = [
    'Skills: C#, .NET, SQL Server, Dapper, Entity Framework, Angular, TypeScript',
    'Harbor Finance — Senior Software Engineer (2022-2025)\n- Built settlement APIs in C# and .NET using Dapper and SQL Server stored procedures, eliminating lock contention on daily reconciliation jobs.\n- Tuned execution plans and filtered indexes for reporting queries.',
    'Crestline Retail — Software Engineer (2019-2022)\n- Maintained distributed order-processing services in .NET and MongoDB.'
  ].join('\n\n');

  const ctx = retrieveContext({
    question: 'Tell me about your experience with SQL Server and .NET.',
    resume: resumeWithSkillsAndProjects,
    job: OPP_A.job,
    playbook: OPP_A.playbook
  });
  assert.equal(ctx.intent, 'experience');
  assert.match(ctx.resume, /Harbor Finance/, 'dated project role must be retrieved, not hidden by short Skills chunk');
  assert.ok(ctx.playbook.length > 0, 'relevant playbook experience section should be retrieved');

  const input = buildInput({
    question: 'Tell me about your experience with SQL Server and .NET.',
    resume: ctx.resume,
    job: '',
    playbook: ctx.playbook,
    intent: 'experience',
    style: 'clear'
  });
  assert.match(input, /concrete verified (?:project )?example/i);
});

test('post-merge consolidation: salary questions classify out of concept and route natural spoken phrasings deterministically', async () => {
  const salaryPrompts = [
    'What are your salary expectations?',
    'What salary are you looking for?',
    'What are you looking for in terms of salary?',
    'What kind of compensation are you targeting?',
    'Do you have a salary in mind?',
    'Can you share your salary expectations?',
    "What's a comfortable salary for you?",
    'How much are you looking for in this role?'
  ];
  for (const q of salaryPrompts) {
    assert.equal(sensitiveFactTopic(q), 'compensation', `compensation topic: ${q}`);
    assert.notEqual(classifyQuestion(q), 'concept', `never misclassified as concept: ${q}`);

    // With confirmed compensation in active playbook -> deterministic prepared reply
    const withComp = await legacyApp.ask(q, OPP_A);
    assert.equal(withComp.source, 'prepared', `confirmed compensation prepared: ${q}`);
    assert.equal(withComp.modelCalled, false, `no LLM with confirmed comp: ${q}`);
    assert.match(withComp.text, /40 to 45/);

    // Without confirmed compensation -> fail-closed without calling LLM or citing salary numbers
    const withoutComp = await legacyApp.ask(q, { resume: OPP_A.resume, job: OPP_A.job, playbook: '' });
    assert.equal(withoutComp.modelCalled, false, `no LLM without confirmed comp: ${q}`);
    assert.equal(/\$\s*\d|\b\d{2,}\b/.test(withoutComp.text), false, `no invented salary figure without confirmed comp: ${q}`);
  }

  // Technical lookalikes still classify as concept, not compensation
  for (const tech of [
    'How do you find the second highest salary in a SQL table?',
    'What is rate limiting?'
  ]) {
    assert.equal(sensitiveFactTopic(tech), null, tech);
    assert.equal(classifyQuestion(tech), 'concept', tech);
  }
});

test('final closure: context-supported ASR normalization fixes clawcode, sword procedure, and hourly write-in cleanly', async () => {
  assert.equal(normalizeSpeechText('How do you use clawcode in your workflow?'), 'How do you use Claude Code in your workflow?');
  assert.equal(normalizeSpeechText('How do you optimize a slow sword procedure?'), 'How do you optimize a slow stored procedure?');
  assert.equal(normalizeSpeechText('When would you avoid sword procedures?'), 'When would you avoid stored procedures?');
  assert.equal(normalizeSpeechText('What is your expected hourly write-in?'), 'What is your expected hourly rate?');

  // Ambiguous homophones only normalize when active context supports them
  assert.equal(normalizeContextSpeech('Do you use cloud code for refactoring?', ''), 'Do you use cloud code for refactoring?');
  assert.equal(
    normalizeContextSpeech('Do you use cloud code for refactoring?', 'Tools: Claude Code and GitHub Copilot'),
    'Do you use Claude Code for refactoring?'
  );

  // End-to-end server route normalizes "hourly write-in" and resolves confirmed opportunity compensation deterministically
  const rateReply = await legacyApp.ask('What is your expected hourly write-in?', OPP_A);
  assert.equal(rateReply.source, 'prepared');
  assert.equal(rateReply.modelCalled, false);
  assert.match(rateReply.text, /40 to 45/);
});

test('final closure: preserves complete meaning of unified compound questions without splitting anaphoric clauses', async () => {
  const unified = 'Which AI coding tools do you use and how do you use them?';
  assert.deepEqual(splitCompoundQuestions(unified), [unified]);
  assert.equal(experienceSubject(unified), '');
  assert.equal(experienceGap(unified, OPP_A.resume), null);

  // Independent multi-intent compound prompts still split cleanly
  assert.equal(splitCompoundQuestions("What is your expected rate and when can you start?").length, 2);

  // End-to-end: unified AI coding tools question preserves both halves in the prompt (not split or hijacked into needs-source)
  const profileWithAiTools = {
    resume: `${OPP_A.resume}\nAI-Assisted Development: Claude Code, GitHub Copilot.`,
    job: OPP_B.job,
    playbook: `${OPP_B.playbook}\n\nAI coding workflow:\nI use Claude Code and GitHub Copilot for codebase navigation, refactoring, and drafting tests, and I validate all output with unit tests and review.`
  };
  const r = await legacyApp.ask(unified, profileWithAiTools);
  assert.equal(r.source, 'ai');
  assert.equal(r.modelCalled, true);
  assert.equal(r.prompt.question, unified);
});

test('final closure: preserves actual antecedent for follow-ups on professional examples, contributions, and validation', async () => {
  const aiTurn = {
    question: 'Which AI coding tools do you use and how do you use them?',
    answer: 'I use Claude Code and GitHub Copilot to navigate codebases, draft tests, and support refactoring, always reviewing output.',
    intent: 'ai_assisted_engineering',
    kind: 'personal'
  };
  const ackTurn = { question: 'Got it.', answer: 'Acknowledgment received.', intent: 'acknowledgment', kind: 'guarded' };

  const followUps = [
    'Can you give me a concrete example from your experience?',
    'What was your specific contribution?',
    'What did you personally contribute?',
    'How did you validate the output?',
    'How did you test and validate that?'
  ];

  const groundedProfile = {
    resume: `${OPP_A.resume}\nHarbor Finance (2022-2025)\n- Used Claude Code and GitHub Copilot to draft unit tests and validate output before code review.`,
    job: OPP_B.job,
    playbook: `${OPP_B.playbook}\n\nAI coding workflow:\nI use Claude Code to draft tests and navigate legacy modules, and I validate generated output by running tests and reviewing diffs line by line.`
  };

  for (const q of followUps) {
    assert.equal(isContextualFollowUp(q) || isStoryFollowUp(q), true, `recognized follow-up: ${q}`);
    const resolved = resolveFollowUpAntecedent(q, [aiTurn, ackTurn], matchPrepared);
    assert.ok(resolved, `resolved past acknowledgment for: ${q}`);
    assert.equal(resolved.question, aiTurn.question, `kept actual antecedent: ${q}`);

    // Anchored follow-up passes the actual prior turn into the model prompt (not hijacked by canned stories)
    const anchored = await legacyApp.ask(q, { ...groundedProfile, history: [aiTurn, ackTurn] });
    assert.equal(anchored.modelCalled, true, `should reach model with grounded antecedent: ${q}`);
    assert.equal(anchored.prompt.previous?.question, aiTurn.question, `prompt preserved antecedent: ${q}`);
  }

  // Unanchored contribution/validation follow-ups fail closed to clarification
  for (const q of ['What was your specific contribution?', 'How did you validate the output?']) {
    const unanchored = await legacyApp.ask(q, { ...groundedProfile, history: [] });
    assert.equal(unanchored.source, 'needs-context', `unanchored clarification: ${q}`);
    assert.equal(unanchored.meta.intent, 'clarification');
    assert.equal(unanchored.modelCalled, false);
  }
});

test('final closure: blocks unsupported mentorship, technology, responsibility, and project outcome claims', () => {
  const icResume = [
    'Taylor Morgan — Senior Software Engineer',
    'Harbor Finance (2022-2025)',
    '- Built and maintained .NET backend APIs and SQL Server stored procedures.',
    '- Worked inside an existing modular monolith architecture (did not design or define the overall architecture; worked without being a dedicated DBA).'
  ].join('\n');

  // 1. Fabricated mentorship (unquantified)
  const badMentorship = validatePersonalAnswer(
    'At Harbor Finance I mentored junior engineers and coached backend developers on SQL Server.',
    { params: { question: 'Tell me about your leadership experience.', resume: icResume, playbook: '', language: 'en' }, prepared: { intent: 'behavioral' } }
  );
  assert.equal(badMentorship.guarded, true);
  assert.ok(badMentorship.reasons.includes('unsupported_mentorship_claim'));

  // 2. Fabricated people management / responsibility contradicting source boundary
  const badMgmt = validatePersonalAnswer(
    'I managed a team of backend engineers and hired developers at Harbor Finance.',
    { params: { question: 'Tell me about your role.', resume: icResume, playbook: '', language: 'en' }, prepared: { intent: 'experience' } }
  );
  assert.equal(badMgmt.guarded, true);
  assert.ok(badMgmt.reasons.includes('unsupported_responsibility_claim'));

  const badBoundaryResp = validatePersonalAnswer(
    'At Harbor Finance I designed the entire architecture and worked as the dedicated DBA.',
    { params: { question: 'What was your responsibility?', resume: icResume, playbook: '', language: 'en' }, prepared: { intent: 'experience' } }
  );
  assert.equal(badBoundaryResp.guarded, true);
  assert.ok(badBoundaryResp.reasons.includes('unsupported_responsibility_claim'));

  // 3. Fabricated technology with ownership/monitoring verb
  const badTech = validatePersonalAnswer(
    'I oversaw Datadog dashboards and owned Jenkins pipelines for releases.',
    { params: { question: 'Tell me about your tooling.', resume: icResume, playbook: '', language: 'en' }, prepared: { intent: 'experience' } }
  );
  assert.equal(badTech.guarded, true);
  assert.ok(badTech.reasons.includes('unsupported_experience_claim'));

  // 4. Fabricated unquantified project outcome
  const badOutcome = validatePersonalAnswer(
    'I refactored the SQL Server stored procedures, which eliminated all production downtime and boosted company revenue.',
    { params: { question: 'What was the impact of your work?', resume: icResume, playbook: '', language: 'en' }, prepared: { intent: 'behavioral' } }
  );
  assert.equal(badOutcome.guarded, true);
  assert.ok(badOutcome.reasons.includes('unsupported_outcome_claim'));

  // 5. Verified mentorship & verified outcomes pass cleanly
  const verifiedLeadSources = `${icResume}\n- Mentored junior engineers during code reviews.\n- Achieved zero downtime during the billing table migration.`;
  assert.equal(findUnsupportedMentorshipOrResponsibilityClaim('I mentored junior engineers during code reviews.', verifiedLeadSources), null);
  assert.equal(findUnsupportedOutcomeClaim('We achieved zero downtime during the billing table migration.', verifiedLeadSources), null);
});

test('final closure: salary questions use active opportunity confirmed compensation with zero cross-opportunity contamination', async () => {
  // 1. Heading priority: Confirmed compensation always beats Expected compensation regardless of document order
  const priorityPlaybook = [
    'Expected compensation:\nUSD 99 per hour fallback.',
    'Confirmed compensation:\nThe confirmed rate for Meridian Tech is USD 32 per hour gross.'
  ].join('\n\n');
  assert.match(
    preparationSection(priorityPlaybook, ['Confirmed compensation', 'Expected compensation']),
    /USD 32 per hour/
  );

  // 2. Mixed playbook containing stale foreign-opportunity compensation (including parenthetical form) + active opportunity compensation
  const mixedPlaybook = [
    'Confirmed compensation:\nMy rate is USD 45 per hour (Northstar Staffing).',
    'Confirmed compensation:\nThe confirmed rate for Meridian Tech is USD 32 per hour gross, all-inclusive.'
  ].join('\n\n');
  const scoped = scopePlaybookToJob(mixedPlaybook, OPP_B.job, OPP_B.resume);
  assert.match(scoped, /USD 32 per hour/);
  assert.doesNotMatch(scoped, /Northstar|USD 45/);

  const meridianReply = await legacyApp.ask('What is your expected hourly rate?', {
    resume: OPP_B.resume,
    job: OPP_B.job,
    playbook: mixedPlaybook
  });
  assert.equal(meridianReply.source, 'prepared');
  assert.equal(meridianReply.modelCalled, false);
  assert.match(meridianReply.text, /USD 32 per hour/);
  assert.doesNotMatch(meridianReply.text, /USD 45|Northstar/);

  // 3. Cross-opportunity compensation history turn is isolated when switching opportunities
  const staleSalaryTurn = {
    question: 'What is your expected rate for Northstar Staffing?',
    answer: 'My expected rate for Northstar Staffing is USD 45 per hour.',
    intent: 'hourly_rate'
  };
  assert.equal(isCrossOpportunityAntecedent(staleSalaryTurn, { job: OPP_B.job, resume: OPP_B.resume, playbook: OPP_B.playbook }), true);
});

test('acceptance finding 1: experiential stored-procedure challenge is behavioral with context, never concept with 0 tokens', async () => {
  const q = 'What is the most challenging thing you have done with a stored procedure?';
  assert.equal(isTechnicalApproach(q), false);
  assert.equal(classifyQuestion(q), 'behavioral');
  const req = prepareRequest({ question: q, resume: OPP_A.resume, job: OPP_A.job, playbook: OPP_A.playbook });
  assert.equal(req.intent, 'behavioral');
  assert.ok(req.context.tokens > 0, 'experiential stored-procedure question must retrieve verified context');
  assert.match(`${req.resume}\n${req.playbook}`, /stored procedure|SQL Server/i);

  // Without any documented stored-procedure experience, the guard prevents calling the model to invent achievements.
  const bare = await legacyApp.ask(q, { resume: 'Skills: Angular, TypeScript, CSS.', job: '', playbook: '' });
  assert.equal(bare.modelCalled, false);
  assert.equal(bare.source, 'needs-story');
});

test('acceptance finding 2: documented experience prompt avoids hypothetical offers and strips trailing hypothetical meta-offers', () => {
  const q = 'Could you describe your experience with SQL Server and stored procedures?';
  const prompt = buildInput({
    question: q,
    resume: OPP_A.resume,
    job: '',
    playbook: 'SQL Server experience:\nI worked extensively with SQL Server, T-SQL, and stored procedures across enterprise backend services.',
    style: 'concise',
    intent: 'experience'
  });
  assert.doesNotMatch(prompt, /or describe your approach hypothetically/i);
  assert.match(prompt, /do not offer a hypothetical scenario|without offering a hypothetical scenario/i);

  const cleaned = validatePersonalAnswer(
    'I have worked extensively with SQL Server, T-SQL, and stored procedures across enterprise backend services. If you would like, I can also walk through a hypothetical scenario.',
    {
      params: { question: q, resume: OPP_A.resume, playbook: OPP_A.playbook, language: 'en' },
      prepared: { intent: 'experience' }
    }
  );
  assert.equal(cleaned.guarded, true);
  assert.match(cleaned.text, /worked extensively with SQL Server/i);
  assert.doesNotMatch(cleaned.text, /hypothetical scenario/i);
});

test('acceptance finding 2b: database schema question normalizes ASR slip, prevents cross-case contamination, and blocks unverified chronology or from-scratch claims', () => {
  const noisy = 'Have you ever designed a database, schgraph from scratch or have you mainly worked with existing databases?';
  const normalized = normalizeSpeechText(noisy);
  assert.match(normalized, /database schema from scratch/i);
  assert.equal(extractQuestion(noisy), 'Have you ever designed a database schema from scratch or have you mainly worked with existing databases?');

  const multiCaseResume = [
    'Harbor Finance — Senior Software Engineer (2022-2025)',
    '- Maintained and extended existing SQL Server database schemas, tables, and stored procedures for enterprise reporting.',
    '',
    'Crestline Retail — Software Engineer (2020-2022)',
    '- Built a source-of-truth database sync for profile recalculation, delta processing, and feature flags rollout.'
  ].join('\n');
  const multiCasePlaybook = [
    'Database schema experience:\nI have mainly worked with existing enterprise SQL Server schemas, extending tables, indexes, and stored procedures safely.',
    '',
    'Profile recalculation story:\nWe used a source-of-truth database with delta processing and feature flags to roll out profile recalculation gradually.'
  ].join('\n\n');

  const ctx = retrieveContext({ question: normalized, resume: multiCaseResume, job: '', playbook: multiCasePlaybook });
  assert.equal(ctx.intent, 'experience');
  assert.match(`${ctx.resume}\n${ctx.playbook}`, /existing.*schema/i);
  assert.doesNotMatch(ctx.playbook, /profile recalculation|delta processing|feature flags/i);

  const badChronoAndScratch = validatePersonalAnswer(
    'I have mainly worked with existing enterprise SQL Server schemas, extending tables and indexes safely. In my first project I rebuilt multiple database schemas from scratch.',
    {
      params: { question: normalized, resume: multiCaseResume, playbook: multiCasePlaybook, language: 'en' },
      prepared: { intent: 'experience' }
    }
  );
  assert.equal(badChronoAndScratch.guarded, true);
  assert.match(badChronoAndScratch.text, /existing enterprise SQL Server schemas/i);
  assert.doesNotMatch(badChronoAndScratch.text, /first project|from scratch/i);

  const onlyScratch = validatePersonalAnswer(
    'I designed multiple database schemas from scratch across my past roles.',
    {
      params: { question: normalized, resume: multiCaseResume, playbook: multiCasePlaybook, language: 'en' },
      prepared: { intent: 'experience' }
    }
  );
  assert.equal(onlyScratch.guarded, true);
  assert.ok(onlyScratch.reasons.includes('unsupported_from_scratch_claim'));
  assert.doesNotMatch(onlyScratch.text, /designed multiple database schemas from scratch/i);
});

test('acceptance finding 3: multi-sentence follow-up continuity resolves antecedent without reinforcing guarded turns', async () => {
  const followUp = 'Could you tell me a bit more about that? What exactly did you do there?';
  assert.equal(isContextualFollowUp(followUp), true);
  assert.equal(isStoryFollowUp(followUp), true);
  assert.equal(needsAntecedentClarification(followUp), true);

  const verifiedTurn = {
    question: 'Have you ever designed a database schema from scratch or have you mainly worked with existing databases?',
    answer: 'I have mainly worked with existing enterprise SQL Server schemas, extending tables, indexes, and stored procedures.',
    intent: 'experience'
  };
  const resolved = resolveFollowUpAntecedent(followUp, [verifiedTurn], matchPrepared);
  assert.ok(resolved);
  assert.match(resolved.question, /database schema/i);

  // Follow-up over a verified turn passes the actual previous turn to the model with scoped context.
  const followed = await legacyApp.ask(followUp, { ...OPP_A, history: [verifiedTurn] });
  assert.equal(followed.modelCalled, true);
  assert.equal(followed.prompt.previous?.question, verifiedTurn.question);
  assert.match(`${followed.prompt.resume}\n${followed.prompt.playbook}`, /SQL Server|stored procedures/i);

  // A guarded refusal turn must never be recycled as a valid follow-up antecedent.
  const guardedTurn = {
    question: 'Tell me about a database optimization.',
    answer: 'I can only share verified outcomes from my documented work rather than unconfirmed figures.',
    intent: 'behavioral'
  };
  assert.equal(isCompatibleAntecedent(followUp, guardedTurn, matchPrepared), false);
});

test('acceptance finding 4: backend performance contribution classifies as behavioral and preserves verified qualitative work when stripping an unverified metric sentence', () => {
  const q = 'Tell me about a backend feature where you improved data retrieval or database performance. What was your contribution?';
  assert.equal(isTechnicalApproach(q), false);
  assert.equal(classifyQuestion(q), 'behavioral');
  const req = prepareRequest({ question: q, resume: OPP_A.resume, job: OPP_A.job, playbook: OPP_A.playbook });
  assert.equal(req.intent, 'behavioral');
  assert.ok(req.context.tokens > 0);

  const mixedAnswer = 'On a large scheduling table I designed idempotent SQL key-change scripts with filtered unique indexes and automated tests. My contribution was authoring the scripts and validating the query plans. That reduced query latency by 45% across all endpoints.';
  const validated = validatePersonalAnswer(mixedAnswer, {
    params: { question: q, resume: OPP_A.resume, playbook: OPP_A.playbook, language: 'en' },
    prepared: { intent: 'behavioral' }
  });
  assert.equal(validated.guarded, true);
  assert.ok(validated.reasons.includes('unsupported_quantity'));
  assert.match(validated.text, /filtered unique indexes/i);
  assert.doesNotMatch(validated.text, /45%/);

  // Single-sentence pure unverified metric still refuses completely.
  const pureBad = validatePersonalAnswer('I cut database query latency by 45% in production.', {
    params: { question: q, resume: OPP_A.resume, playbook: OPP_A.playbook, language: 'en' },
    prepared: { intent: 'behavioral' }
  });
  assert.equal(pureBad.guarded, true);
  assert.match(pureBad.text, /only share verified outcomes/i);
});

test('acceptance finding 5: question extraction preserves hypothetical troubleshooting premises across comma and period boundaries', () => {
  assert.equal(
    extractQuestion("Let's say an API is slow in production, how would you investigate the root cause?"),
    "Let's say an API is slow in production, how would you investigate the root cause?"
  );
  assert.equal(
    extractQuestion('Suppose an endpoint starts timing out under load. How would you diagnose it?'),
    'Suppose an endpoint starts timing out under load. How would you diagnose it?'
  );
  assert.equal(
    extractQuestion('If a SQL query suddenly slows down after a deployment, what would you check first?'),
    'If a SQL query suddenly slows down after a deployment, what would you check first?'
  );
});

test('acceptance finding 6: currency-based compensation expectations resolve active opportunity rate and clarify ambiguous billing units', async () => {
  const q = 'What are your expectations in US dollars?';
  assert.equal(sensitiveFactTopic(q), 'compensation');
  assert.equal(classifyQuestion(q), 'general');

  // OPP_B states an hourly-only rate -> preserves confirmed rate AND clarifies hourly/monthly/annual unit.
  const bLegacy = await legacyApp.ask(q, OPP_B);
  assert.equal(bLegacy.source, 'prepared');
  assert.equal(bLegacy.modelCalled, false);
  assert.match(bLegacy.text, /USD 32 per hour/);
  assert.match(bLegacy.text, /hourly, monthly, or annual/i);

  const bGeneric = askGenericCandidate(q, OPP_B);
  assert.equal(bGeneric.source, 'prepared');
  assert.match(bGeneric.answer, /USD 32 per hour/);
  assert.match(bGeneric.answer, /hourly, monthly, or annual/i);

  // OPP_A already states both hourly and monthly equivalents -> returns confirmed rate without redundant prompt.
  const aLegacy = await legacyApp.ask(q, OPP_A);
  assert.equal(aLegacy.source, 'prepared');
  assert.equal(aLegacy.modelCalled, false);
  assert.match(aLegacy.text, /USD 40 to 45 per hour/);
  assert.doesNotMatch(aLegacy.text, /USD 32/);
});

test('acceptance findings 7 & 8: technical comparisons stay concise/scoped and interview-process confirmations resolve deterministically without LLM', async () => {
  for (const techQ of [
    'When would you choose SQL over NoSQL?',
    'How do you handle errors in RxJS Observables versus JavaScript try/catch?'
  ]) {
    assert.equal(classifyQuestion(techQ), 'concept');
    assert.equal(isTechnicalApproach(techQ), true);
    const req = prepareRequest({ question: techQ, resume: OPP_A.resume, job: OPP_A.job, playbook: OPP_A.playbook });
    assert.equal(req.context.tokens, 0);
    const prompt = buildInput(req);
    assert.match(prompt, /senior-level technical comparison/i);
    assert.match(prompt, /without oversimplifying or mentioning unrelated technologies/i);
  }

  const processQ = 'Our interview process has four stages. Does that work for you?';
  assert.equal(extractQuestion(processQ), processQ);

  const legacyProc = await legacyApp.ask(processQ, OPP_A);
  assert.equal(legacyProc.source, 'prepared');
  assert.equal(legacyProc.meta?.intent, 'process_confirmation');
  assert.equal(legacyProc.modelCalled, false);
  assert.match(legacyProc.text, /works well for me/i);

  const genericProc = askGenericCandidate(processQ, OPP_A);
  assert.equal(genericProc.source, 'prepared');
  assert.equal(genericProc.intent, 'process_confirmation');

  // Must not hijack substantive contract/exclusivity/salary questions mentioning "process" or "stages".
  const compTrap = await legacyApp.ask('Our interview process includes an exclusive contractor arrangement. Does that work for you?', OPP_A);
  assert.notEqual(compTrap.meta?.intent, 'process_confirmation');
});
