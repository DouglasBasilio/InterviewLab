// Synthetic regression tests for private / legacy-compatibility routing mode:
// verifies Defect 1 (personal prepared-answer priority on "What experience do you have with Angular?"),
// Defect 2 ("When did you join <company>?" bypassing start_date while "When can you start?" still hits it),
// Defect 3 (context-specific AI-plan mistake bypassing generic mistake_story while generic mistake stays intact),
// and explicit experience boundaries on "How familiar are you with <unsupported tech>?".
// Zero real personal data — uses a 100% fictional dataset written to a temporary directory.
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { writeSyntheticDataset } from './support/synthetic-dataset.mjs';

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'il-intent-routing-private-'));
const baseDir = writeSyntheticDataset({ legacy: true });
const raw = JSON.parse(fs.readFileSync(path.join(baseDir, 'dataset.v1.json'), 'utf8'));
fs.rmSync(baseDir, { recursive: true, force: true });

// Align synthetic dataset owner identity with the test fixture resume ('Jordan Rivera').
raw.records.CV_PROFILE.identity.name = 'Jordan Rivera';
// Inject purely synthetic PERSONAL entries & EXPERIENCE_BOUNDARIES to exercise private-mode precedence.
raw.records.PERSONAL.push(
  {
    id: 'angular_recent',
    kind: 'personal',
    q: [
      'How recent is your Angular experience?',
      'What experience do you have with Angular?',
    ],
    keys: ['angular experience', 'experience with angular', 'recent angular'],
    a: 'I currently use Angular 22 and TypeScript at Northstar Labs, and previously worked with Angular 16 at Helios Health Systems.',
  },
  {
    id: 'current_employer_start',
    kind: 'personal',
    q: [
      'Where do you currently work?',
      'When did you join Northstar Labs?',
      'When did you join your current company?',
    ],
    keys: ['where currently work', 'when join northstar', 'join current company'],
    a: 'I joined Northstar Labs in April 2026 as a Senior Full-Stack Engineer and remain actively employed there.',
  },
  {
    id: 'mistake_story',
    kind: 'personal',
    q: ['Tell me about a time you made a mistake.'],
    keys: ['made a mistake', 'mistake'],
    neg: ['ai', 'agentic', 'plan', 'implementation plan'],
    a: 'In a previous sprint I refactored a mapper helper and omitted a fallback field, causing a bug on edited records. I owned it and shipped regression tests.',
  },
  {
    id: 'ai_plan_verification_reject',
    kind: 'personal',
    q: [
      'Tell me about a time you caught a mistake in an AI-generated implementation plan.',
      'When did you reject an AI suggestion?',
    ],
    keys: ['caught mistake ai', 'mistake ai generated implementation plan', 'reject ai suggestion'],
    a: 'While validating an AI-generated implementation plan for a SQL update, I caught a mistake proposing an upsert that would have broken an update-only rule.',
  }
);
raw.records.PLAYBOOK_ANSWERS.start_date = {
  q: 'When could you start?',
  a: 'My notice period is negotiable and depends on aligning a clean transition from my current project.',
};
raw.records.EXPERIENCE_BOUNDARIES.push({
  key: 'electron',
  label: 'Electron',
  aliases: ['Electron.js'],
  status: 'no-experience',
  source: 'Synthetic candidate boundary',
  en: "I don't have hands-on production experience with Electron. My frontend work is in Angular and TypeScript.",
  pt: 'Não tenho experiência prática em produção com Electron.',
});

fs.writeFileSync(path.join(tmpDir, 'dataset.v1.json'), JSON.stringify(raw, null, 2), 'utf8');

process.env.INTERVIEWLAB_DATA_MODE = 'private';
process.env.INTERVIEWLAB_DATA_DIR = tmpDir;

const { createApp } = await import('../server/app.mjs');

const calls = [];
let server;
let baseUrl;

before(async () => {
  const app = createApp({
    answer: async params => { calls.push(params); return `Model fallback for: ${params.question}`; },
    health: async () => ({ online: true, modelInstalled: true }),
  });
  server = await new Promise(resolve => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
  baseUrl = `http://127.0.0.1:${server.address().port}`;
});

after(async () => {
  server?.closeAllConnections?.();
  if (server) await new Promise(resolve => server.close(resolve));
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

async function ask(question, extra = {}) {
  const beforeCalls = calls.length;
  const res = await fetch(`${baseUrl}/api/answer`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      question,
      resume: extra.resume || 'Jordan Rivera — Northstar Labs (04/2026 - Present): .NET 10, Angular 22, SQL Server.',
      job: extra.job || '',
      playbook: extra.playbook || '',
      language: 'en',
      mode: 'interview',
      history: [],
    }),
  });
  assert.equal(res.status, 200);
  const body = await res.json();
  return { body, modelCalled: calls.length > beforeCalls, prompt: calls.length > beforeCalls ? calls.at(-1) : null };
}

test('Private mode Defect 1: "What experience do you have with Angular?" hits personal prepared fast path (<1ms, no LLM)', async () => {
  const res = await ask('What experience do you have with Angular?');
  assert.equal(res.modelCalled, false);
  assert.equal(res.body.source, 'prepared');
  assert.equal(res.body.intent, 'angular_recent');
  assert.match(res.body.answer, /Angular 22/);
  assert.match(res.body.answer, /Angular 16/);
});

test('Private mode Defect 1: "How familiar are you with Electron?" triggers honest EXPERIENCE_BOUNDARIES', async () => {
  const res = await ask('How familiar are you with Electron?');
  assert.equal(res.modelCalled, false);
  assert.equal(res.body.source, 'no-experience');
  assert.match(res.body.answer, /don't have hands-on production experience with Electron/i);
});

test('Private mode Defect 2: "When did you join Northstar Labs?" returns employment history instead of start_date availability', async () => {
  const join = await ask('When did you join Northstar Labs?');
  assert.equal(join.modelCalled, false);
  assert.equal(join.body.source, 'prepared');
  assert.equal(join.body.intent, 'current_employer_start');
  assert.match(join.body.answer, /April 2026/);
  assert.doesNotMatch(join.body.answer, /notice period/i);

  const joinCurrent = await ask('When did you join your current company?');
  assert.equal(joinCurrent.modelCalled, false);
  assert.equal(joinCurrent.body.intent, 'current_employer_start');
  assert.match(joinCurrent.body.answer, /April 2026/);

  const start = await ask('When can you start?', {
    playbook: 'Confirmed availability:\nI can coordinate a two-week notice period once an offer is finalized.',
  });
  assert.equal(start.modelCalled, false);
  assert.equal(start.body.intent, 'start_date');
  assert.match(start.body.answer, /two-week notice period/i);

  const soon = await ask('How soon could you join us?', {
    playbook: 'Confirmed availability:\nI can coordinate a two-week notice period once an offer is finalized.',
  });
  assert.equal(soon.modelCalled, false);
  assert.equal(soon.body.intent, 'start_date');
  assert.match(soon.body.answer, /two-week notice period/i);
});

test('Private mode Defect 3: context-specific AI-plan mistake bypasses generic mistake_story while generic mistake stays intact', async () => {
  const aiMistake = await ask('Tell me about a time you caught a mistake in an AI-generated implementation plan.');
  assert.equal(aiMistake.modelCalled, false);
  assert.equal(aiMistake.body.source, 'prepared');
  assert.equal(aiMistake.body.intent, 'ai_plan_verification_reject');
  assert.match(aiMistake.body.answer, /upsert/i);
  assert.doesNotMatch(aiMistake.body.answer, /mapper helper/i);

  // Even without a prepared match for a code-review mistake, it must not hijack to unrelated mistake_story
  const reviewMistake = await ask('Tell me about a time you caught a mistake in a SQL migration pull request.', {
    playbook: 'Migration review story:\nDuring a SQL migration pull request review I caught a missing idempotency guard before merge.',
  });
  assert.equal(reviewMistake.modelCalled, true, 'should retrieve contextual playbook evidence rather than returning generic mistake_story');
  assert.match(reviewMistake.prompt.playbook, /idempotency guard/i);

  // Genuine generic personal mistake still routes deterministically to mistake_story
  const genericMistake = await ask('Tell me about a time you made a mistake.');
  assert.equal(genericMistake.modelCalled, false);
  assert.equal(genericMistake.body.source, 'prepared');
  assert.equal(genericMistake.body.intent, 'mistake_story');
  assert.match(genericMistake.body.answer, /mapper helper/i);
});

test('Private mode Audit Groups 1 & 2: A -> B -> A capitalized-preposition salary isolation and recruiter-questions non-evidence', async () => {
  const jobA = 'Company: Vektor Cloud | Recruiter: Morgan Ellis. Remote .NET role.';
  const jobB = 'Company: Harbor Automotive Systems | Recruiter: Casey Brooks. Remote modernization role requiring Rust and Electron.';
  const playbookA = 'Confirmed compensation:\nFor Vektor Cloud, the confirmed rate is USD 9,500 gross per month.';

  const onA1 = await ask('What are your salary expectations?', { job: jobA, playbook: playbookA });
  assert.equal(onA1.modelCalled, false);
  assert.equal(onA1.body.source, 'prepared');
  assert.match(onA1.body.answer, /Vektor Cloud/);
  assert.match(onA1.body.answer, /USD 9,500 gross per month/);

  const onB = await ask('What are your salary expectations?', { job: jobB, playbook: playbookA });
  assert.equal(onB.modelCalled, false);
  assert.doesNotMatch(onB.body.answer, /9,500|Vektor Cloud/i);

  const onA2 = await ask('What are your salary expectations?', { job: jobA, playbook: playbookA });
  assert.equal(onA2.modelCalled, false);
  assert.match(onA2.body.answer, /Vektor Cloud/);
  assert.match(onA2.body.answer, /USD 9,500 gross per month/);

  // Group 2: multi-line Questions for the recruiter mentioning Rust must not establish Rust experience
  const recruiterQs = [
    'Questions for the recruiter: 1) Does the role require Rust in production?',
    '2) How many services use Rust?',
  ].join('\n');
  const rustMissing = await ask('What experience do you have with Rust?', { job: jobB, playbook: recruiterQs });
  assert.equal(rustMissing.modelCalled, false);
  assert.equal(rustMissing.body.source, 'needs-source');

  // Positive control: Rust confirmed in resume passes and reaches the model with verified resume context
  const rustConfirmed = await ask('What experience do you have with Rust?', {
    resume: [
      'Jordan Rivera — Senior Full-Stack Engineer',
      'Northstar Labs (04/2026 - Present): Built CLI diagnostics tooling in Rust alongside .NET 10 services.',
      'Helios Health Systems (2023 - 2026): Maintained ASP.NET Core and SQL Server healthcare APIs.',
      'Cinder Insurance Group (2021 - 2023): Modernized .NET Framework 4.8 services and SQL stored procedures.',
    ].join('\n\n'),
    job: jobB,
    playbook: recruiterQs,
  });
  assert.equal(rustConfirmed.modelCalled, true);
  assert.match(rustConfirmed.prompt.resume, /Rust/);
});

test('Private mode Audit Group 3: advertised negotiable date never becomes confirmed availability, while explicit candidate date and historical join date work', async () => {
  const advertisedOnly = 'Availability:\nAdvertised start date: February 9, 2027 (negotiable).';
  const alone = await ask('When can you join us?', { playbook: advertisedOnly });
  assert.equal(alone.modelCalled, false);
  assert.equal(alone.body.source, 'needs-source');
  assert.doesNotMatch(alone.body.answer, /February 9, 2027/i);

  const advertisedPlusCandidate = [
    'Availability:',
    'Advertised start date: February 9, 2027 (negotiable).',
    'I can join on March 15, 2027 after completing my 30-day notice period.',
  ].join('\n');
  const withCandidate = await ask('When can you join us?', { playbook: advertisedPlusCandidate });
  assert.equal(withCandidate.modelCalled, false);
  assert.equal(withCandidate.body.source, 'prepared');
  assert.match(withCandidate.body.answer, /March 15, 2027/);
  assert.doesNotMatch(withCandidate.body.answer, /February 9, 2027/);

  const joinEmployer = await ask('When did you join your current employer?', { playbook: advertisedPlusCandidate });
  assert.doesNotMatch(joinEmployer.body.answer, /March 15, 2027|February 9, 2027/i);
  assert.ok(joinEmployer.modelCalled || /April 2026/i.test(joinEmployer.body.answer));
});
