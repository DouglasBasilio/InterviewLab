// Synthetic regression tests for professional experience intent routing, historical vs. prospective
// availability separation, unsupported technology boundaries, and cross-opportunity isolation (generic mode).
// All personas, companies, rates, and dates in this file are 100% fictional.
import './support/force-generic.mjs';
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { asksPersonalExperience, experienceSubject, experienceGap } from '../server/interview.mjs';
import { isTechnicalApproach } from '../server/technical-intent.mjs';
import { classifyQuestion, prepareRequest } from '../server/context.mjs';
import {
  sensitiveFactTopic,
  isHistoricalEmploymentQuestion,
  availabilityEvidence,
  explicitNegativeBoundary,
} from '../server/candidate-facts.mjs';
import { bootAnswerApp } from './support/answer-harness.mjs';

const SYNTHETIC_RESUME = [
  'Jordan Rivera — Senior Full-Stack Software Engineer (fictional candidate)',
  'Northstar Labs (04/2026 - Present): Senior Full-Stack Engineer building enterprise HR workflows with C#, .NET 10, Angular 22, TypeScript, RxJS, SQL Server, Entity Framework 6, RabbitMQ, Hangfire, and xUnit. Daily professional use of Claude Code and GitHub Copilot.',
  'Helios Health Systems (2023 - 2026): Backend and frontend engineer on .NET 8, ASP.NET Core, SQL Server, Dapper, Angular 16, Docker, and Azure DevOps. Used Cursor professionally during this engagement.',
  'Cinder Insurance Group (2021 - 2023): Maintained and modernized legacy .NET Framework 4.8 systems and SQL Server stored procedures.',
  'Personal Projects: Uses OpenAI Codex and Claude Code with repository instructions, custom skills, and human-supervised sub-agents.',
  'Boundaries: No hands-on production experience with Electron, Windows Services, WinForms, ClickOnce, AWS, or Rust. Do not claim professional production experience with Electron desktop apps.',
].join('\n\n');

const SYNTHETIC_PLAYBOOK = [
  'Professional introduction:',
  'I am Jordan, a Senior Full-Stack .NET and Angular engineer currently at Northstar Labs since April 2026 working with .NET 10, Angular 22, and SQL Server.',
  '',
  'Legacy modernization experience:',
  'I maintained and incrementally modernized legacy .NET Framework 4.8 services at Cinder Insurance Group and now work inside a mature modular monolith at Northstar Labs.',
  '',
  'AI plan verification story:',
  'When reviewing an AI-generated implementation plan for a SQL staging update, I caught a mistake where the plan proposed an upsert that would have broken an update-only business rule and written the wrong identifier type.',
  '',
  'Mistake story:',
  'In a past sprint I refactored a mapper helper and omitted one fallback field, causing a regression on edited records; I traced it to my commit and shipped a targeted fix with regression tests.',
].join('\n');

const JOB_ALPHA = [
  'Company: Vektor Cloud | Recruiter: Morgan Ellis.',
  'Role: Principal Engineer, Agentic Delivery (.NET). Remote, USD 9,500 gross/month.',
  'Requirements: C#, .NET 10, Angular, SQL Server, Azure DevOps, DDD, Claude Code, custom skills, sub-agents.',
].join('\n');

const PLAYBOOK_ALPHA = [
  SYNTHETIC_PLAYBOOK,
  '',
  'About the company:',
  'Vektor Cloud connects engineers with cloud-native delivery teams using Claude Code.',
  '',
  'Confirmed compensation:',
  'The confirmed monthly rate for Vektor Cloud is USD 9,500 gross per month, aligned with Morgan Ellis.',
  '',
  'Availability:',
  'For Vektor Cloud, my start date is negotiable after a clean transition from Northstar Labs.',
].join('\n');

const JOB_BETA = [
  'Company: Harbor Automotive Systems | Recruiter: Casey Brooks.',
  'Role: Senior Full Stack Modernization Engineer. Advertised target start date: February 9, 2027.',
  'Requirements: C#, .NET Framework 4.8, modern .NET, SQL Server, Windows Services, WinForms, ClickOnce, SFTP.',
].join('\n');

const PLAYBOOK_BETA = [
  SYNTHETIC_PLAYBOOK,
  '',
  'About the company:',
  'Harbor Automotive Systems builds Windows-based dealer communications software.',
  '',
  'Availability:',
  'I saw the advertised target start date of February 9, 2027 for Harbor Automotive Systems, though I have not confirmed that as my personal start date yet. My notice period is negotiable.',
].join('\n');

const JOB_GAMMA = [
  'Company: Solstice Media Studio | Recruiter: Taylor Grant.',
  'Role: Mid-Level Angular & .NET Developer. Advertised range: USD 24-29/hour negotiable.',
  'Requirements: Angular, .NET, Electron, Node.js, monorepo, CI gates.',
].join('\n');

let app;
before(async () => {
  app = await bootAnswerApp({
    legacy: false,
    reply: ({ question }) => `Grounded model answer for: ${question}`,
  });
});
after(async () => { await app.close(); });

test('Defect 1: personal technology experience phrasings route as personal experience with extracted subjects', () => {
  const personalCases = [
    ['What experience do you have with Angular?', 'Angular', 'experience'],
    ['What is your experience with .NET?', '.NET', 'experience'],
    ['How much experience do you have with SQL Server?', 'SQL Server', 'experience'],
    ['Tell me about your experience with Angular.', 'Angular', 'experience'],
    ['Have you worked with Angular in production?', 'Angular', 'experience'],
    ['What hands-on experience do you have with Azure?', 'Azure', 'experience'],
    ['How have you used Claude Code?', 'Claude Code', 'experience'],
    ['Can you describe your practical experience with DDD?', 'DDD', 'experience'],
    ['Which versions of Angular have you worked with?', 'Angular', 'experience'],
    ['What is your experience maintaining legacy systems?', 'legacy systems', 'experience'],
    ['How familiar are you with Electron?', 'Electron', 'experience'],
    ['Have you ever worked with Windows Services?', 'Windows Services', 'experience'],
    ['Tell me about a project where you used C#.', 'C#', 'behavioral'],
  ];
  for (const [question, expectedSubject, expectedIntent] of personalCases) {
    assert.equal(asksPersonalExperience(question), true, `asksPersonalExperience failed: ${question}`);
    assert.equal(isTechnicalApproach(question), false, `isTechnicalApproach must be false: ${question}`);
    assert.equal(experienceSubject(question).toLowerCase(), expectedSubject.toLowerCase(), `experienceSubject mismatch: ${question}`);
    assert.equal(classifyQuestion(question), expectedIntent, `classifyQuestion mismatch: ${question}`);
  }
});

test('Defect 1: conceptual technical questions remain conceptual and are not misclassified as personal', () => {
  const conceptualCases = [
    ['What is Angular?', 'concept'],
    ['How does dependency injection work?', 'concept'],
    ['How would you optimize an Angular application?', 'concept'],
    ['What is the difference between .NET and .NET Framework?', 'concept'],
    ['What experience should a senior developer have?', 'general'],
  ];
  for (const [question, expectedIntent] of conceptualCases) {
    assert.equal(asksPersonalExperience(question), false, `asksPersonalExperience must be false: ${question}`);
    assert.equal(classifyQuestion(question), expectedIntent, `classifyQuestion mismatch: ${question}`);
  }
  assert.equal(isTechnicalApproach('How would you optimize an Angular application?'), true);
  assert.equal(isTechnicalApproach('What is the difference between .NET and .NET Framework?'), true);
});

test('Defect 1: prepareRequest sends candidate context for personal technology questions and strips it for hypothetical technical approaches', () => {
  const personal = prepareRequest({
    question: 'What experience do you have with Angular?',
    resume: SYNTHETIC_RESUME,
    job: JOB_ALPHA,
    playbook: SYNTHETIC_PLAYBOOK,
  });
  assert.equal(personal.intent, 'experience');
  assert.ok(personal.context.chars > 0, 'expected non-zero candidate context');
  assert.match(`${personal.resume}\n${personal.playbook}`, /Angular 22/);
  assert.equal(personal.job, '', 'vacancy text must not be injected as personal experience');

  const conceptual = prepareRequest({
    question: 'How would you optimize an Angular application?',
    resume: SYNTHETIC_RESUME,
    job: JOB_ALPHA,
    playbook: SYNTHETIC_PLAYBOOK,
  });
  assert.equal(conceptual.intent, 'concept');
  assert.equal(conceptual.context.chars, 0);
});

test('Defect 1: generic-mode /api/answer-stream grounds confirmed tech in candidate context and blocks unsupported job technologies', async () => {
  const angular = await app.ask('What experience do you have with Angular?', {
    resume: SYNTHETIC_RESUME,
    job: JOB_GAMMA,
    playbook: SYNTHETIC_PLAYBOOK,
  });
  assert.equal(angular.status, 200);
  assert.equal(angular.modelCalled, true);
  assert.match(angular.prompt.resume, /Angular 22/);
  assert.equal(angular.prompt.job, '', 'job description must not act as candidate experience');

  // Electron is listed in JOB_GAMMA and in Questions for the interviewer, but explicitly negated in SYNTHETIC_RESUME -> must fail closed as honest boundary
  const electron = await app.askJson('How familiar are you with Electron?', {
    resume: SYNTHETIC_RESUME,
    job: JOB_GAMMA,
    playbook: `${SYNTHETIC_PLAYBOOK}\n\nQuestions for the interviewer:\n1) How is work split between Angular web views and Electron desktop pieces?`,
  });
  assert.equal(electron.status, 200);
  assert.equal(electron.modelCalled, false);
  assert.equal(electron.body.source, 'needs-source');
  assert.match(electron.body.answer, /don't have hands-on production experience with Electron/i);

  // Windows Services is listed in JOB_BETA, negated in SYNTHETIC_RESUME -> honest boundary
  const winSvc = await app.askJson('Have you ever worked with Windows Services?', {
    resume: SYNTHETIC_RESUME,
    job: JOB_BETA,
    playbook: PLAYBOOK_BETA,
  });
  assert.equal(winSvc.status, 200);
  assert.equal(winSvc.modelCalled, false);
  assert.equal(winSvc.body.source, 'needs-source');
  assert.match(winSvc.body.answer, /don't have hands-on production experience/i);

  // Unmentioned tech (Elixir) present ONLY in job text -> experienceGap blocks before model call
  assert.equal(experienceGap('What experience do you have with Elixir?', SYNTHETIC_RESUME), 'Elixir');
  const elixir = await app.askJson('What experience do you have with Elixir?', {
    resume: SYNTHETIC_RESUME,
    job: 'Requirements: Elixir, Phoenix, PostgreSQL.',
    playbook: SYNTHETIC_PLAYBOOK,
  });
  assert.equal(elixir.modelCalled, false);
  assert.equal(elixir.body.source, 'needs-source');
});

test('Defect 2: historical employment questions are separated from prospective availability questions', () => {
  const historical = [
    'When did you join Northstar Labs?',
    'When did you join your current company?',
    'When did you start at your current employer?',
    'How long have you worked there?',
    'When did you start working with Angular?',
    'When did you begin your career?',
    'When did you leave your previous company?',
  ];
  for (const q of historical) {
    assert.equal(isHistoricalEmploymentQuestion(q), true, `Expected historical: ${q}`);
    assert.notEqual(sensitiveFactTopic(q), 'availability', `Must not be availability: ${q}`);
  }

  const prospective = [
    'When can you start?',
    'How soon could you join us?',
    'What is your notice period?',
    'Are you available to start next month?',
  ];
  for (const q of prospective) {
    assert.equal(isHistoricalEmploymentQuestion(q), false, `Expected prospective availability: ${q}`);
    assert.equal(sensitiveFactTopic(q), 'availability', `Expected availability topic: ${q}`);
  }
});

test('Defect 2: advertised job start date, vacation return date, and historical employment date never become confirmed availability', () => {
  const nonAvailabilitySources = [
    'Northstar Labs (04/2026 - Present): Actively employed since April 2026.',
    'Currently on planned vacation; returning to work on December 21, 2026.',
    'Advertised start date: February 9, 2027 (not yet confirmed).',
  ].join('\n');

  assert.deepEqual(
    availabilityEvidence(nonAvailabilitySources, 'When can you start?'),
    [],
    'vacation return, advertised start date, and employment start must not satisfy start-date availability'
  );
  assert.deepEqual(
    availabilityEvidence(nonAvailabilitySources, 'Are you available to start next month?'),
    [],
    'must stay empty for prospective start-date question'
  );
  // Genuine vacation question still finds the vacation line
  assert.ok(
    availabilityEvidence(nonAvailabilitySources, 'Do you have any planned vacation?').length > 0
  );
});

test('Defect 2: generic mode does not route historical join questions to Availability section', async () => {
  const hist = await app.ask('When did you join Northstar Labs?', {
    resume: SYNTHETIC_RESUME,
    job: JOB_ALPHA,
    playbook: PLAYBOOK_ALPHA,
  });
  assert.equal(hist.status, 200);
  assert.equal(hist.modelCalled, true, 'should proceed with verified resume/playbook history rather than returning Availability');
  assert.doesNotMatch(hist.text, /start date is negotiable/i);
  assert.match(hist.prompt.resume, /Northstar Labs \(04\/2026 - Present\)/);

  const avail = await app.askJson('When can you start?', {
    resume: SYNTHETIC_RESUME,
    job: JOB_ALPHA,
    playbook: PLAYBOOK_ALPHA,
  });
  assert.equal(avail.status, 200);
  assert.equal(avail.modelCalled, false);
  assert.equal(avail.body.source, 'prepared');
  assert.match(avail.body.answer, /start date is negotiable/i);
});

test('Cross-opportunity isolation: switching active jobs strips foreign compensation and availability', async () => {
  // Alpha playbook still loaded while active job switched to Beta -> Alpha $9,500 must be stripped
  const compLeak = await app.askJson('What are your salary expectations?', {
    resume: SYNTHETIC_RESUME,
    job: JOB_BETA,
    playbook: PLAYBOOK_ALPHA,
  });
  assert.equal(compLeak.status, 200);
  assert.equal(compLeak.modelCalled, false);
  assert.doesNotMatch(compLeak.body.answer, /9,500|Vektor Cloud|Morgan Ellis/i);

  // Beta playbook still loaded while active job switched to Alpha -> Beta Feb 9 must be stripped
  const availLeak = await app.askJson('When can you start?', {
    resume: SYNTHETIC_RESUME,
    job: JOB_ALPHA,
    playbook: PLAYBOOK_BETA,
  });
  assert.equal(availLeak.status, 200);
  assert.equal(availLeak.modelCalled, false);
  assert.doesNotMatch(availLeak.body.answer, /February 9|Harbor Automotive/i);

  // Ambiguous / mixed technical-personal question preserves verified candidate context
  const mixed = await app.ask('How have you used Claude Code with .NET and SQL Server?', {
    resume: SYNTHETIC_RESUME,
    job: JOB_ALPHA,
    playbook: PLAYBOOK_ALPHA,
  });
  assert.equal(mixed.status, 200);
  assert.equal(mixed.modelCalled, true);
  assert.match(`${mixed.prompt.resume}\n${mixed.prompt.playbook}`, /Claude Code/);
});
