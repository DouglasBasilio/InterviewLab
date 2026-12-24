// Independent-audit remediation tests for PR #25 (all 4 groups, generic mode + real Copilot entrypoints).
// All personas, companies, rates, and dates are 100% synthetic.
import './support/force-generic.mjs';
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { scopePlaybookToJob } from '../server/preparation-reply.mjs';
import {
  availabilityEvidence,
  stripNegativeExperienceLines,
  factSupported,
} from '../server/candidate-facts.mjs';
import { experienceGap } from '../server/interview.mjs';
import { bootAnswerApp } from './support/answer-harness.mjs';

const RESUME_SYNTHETIC = [
  'Jordan Rivera — Senior Full-Stack Software Engineer (fictional)',
  'Northstar Labs (04/2026 - Present): Senior Full-Stack Engineer building enterprise workflows with C#, .NET 10, Angular 22, SQL Server, Entity Framework 6, RabbitMQ, and xUnit.',
  'Helios Health Systems (2023 - 2026): Backend engineer on .NET 8, SQL Server, Dapper, and Angular 16.',
  'Cinder Insurance Group (2021 - 2023): Maintained legacy .NET Framework 4.8 systems and SQL Server stored procedures.',
].join('\n\n');

const JOB_A = [
  'Company: Vektor Cloud | Recruiter: Morgan Ellis.',
  'Role: Principal .NET Engineer. Remote, USD 9,500 gross/month.',
  'Stack: C#, .NET 10, Angular, SQL Server, Azure DevOps.',
].join('\n');

const JOB_B = [
  'Company: Harbor Automotive Systems | Recruiter: Casey Brooks.',
  'Role: Senior Modernization Engineer. Advertised start date: February 9, 2027 (negotiable).',
  'Stack: C#, .NET Framework 4.8, SQL Server, Windows Services, Electron, Rust.',
].join('\n');

let app;
before(async () => {
  app = await bootAnswerApp({
    legacy: false,
    reply: ({ question, resume, playbook }) => {
      const ctx = `${resume || ''}\n${playbook || ''}`;
      if (/join your current employer/i.test(question) && /04\/2026/i.test(ctx)) {
        return 'I joined Northstar Labs in April 2026.';
      }
      if (/caught a mistake in an AI-generated/i.test(question) && /upsert/i.test(ctx)) {
        return 'While reviewing an AI-generated SQL plan, I caught a mistake proposing an upsert that would have broken an update-only rule.';
      }
      if (/Electron/i.test(question) && /Electron/i.test(resume || '')) {
        return 'I built a desktop integration tool with Electron at Northstar Labs.';
      }
      return `Grounded model reply for: ${question}`;
    },
  });
});
after(async () => { await app.close(); });

// =========================================================================
// GROUP 1 — Compensation isolation across A -> B -> A and prepositions
// =========================================================================
test('Group 1: scopePlaybookToJob handles capitalized and lowercase prepositions (For/At/With/From/Through) while keeping proper-noun distinction', () => {
  const prepositions = ['For', 'for', 'At', 'at', 'With', 'with', 'From', 'from', 'Through', 'through'];
  for (const prep of prepositions) {
    const playbookA = [
      'Confirmed compensation:',
      `${prep} Vektor Cloud, the confirmed rate is USD 9,500 gross per month.`,
    ].join('\n');
    const scopedToB = scopePlaybookToJob(playbookA, JOB_B, RESUME_SYNTHETIC);
    assert.doesNotMatch(scopedToB, /9,500|Vektor Cloud/i, `prep="${prep}" leaked Vektor Cloud compensation into Job B`);

    const scopedToA = scopePlaybookToJob(playbookA, JOB_A, RESUME_SYNTHETIC);
    assert.match(scopedToA, /Vektor Cloud/i, `prep="${prep}" must preserve company for matching Job A`);
    assert.match(scopedToA, /USD 9,500 gross per month/i, `prep="${prep}" must preserve amount/currency/unit for matching Job A`);
  }

  // Lowercase words after preposition must NOT be misread as foreign proper-noun entities
  const genericPhrasePlaybook = [
    'Confirmed compensation:',
    'For this role at Vektor Cloud, the rate is USD 9,500 gross per month with full remote flexibility.',
  ].join('\n');
  const keptForA = scopePlaybookToJob(genericPhrasePlaybook, JOB_A, RESUME_SYNTHETIC);
  assert.match(keptForA, /USD 9,500 gross per month/i, 'lowercase words after prepositions must not trigger false foreign-entity stripping');
});

test('Group 1: real Copilot A -> B -> A switch strips stale capitalized-preposition salary and preserves matching salary', async () => {
  const playbookA = [
    'Confirmed compensation:',
    'For Vektor Cloud, the confirmed engagement rate is USD 9,500 gross per month.',
  ].join('\n');

  // Step 1: Active job A + matching playbook A -> preserves company, value, currency, and unit
  const onA1 = await app.askJson('What are your salary expectations?', {
    resume: RESUME_SYNTHETIC,
    job: JOB_A,
    playbook: playbookA,
  });
  assert.equal(onA1.status, 200);
  assert.equal(onA1.modelCalled, false);
  assert.equal(onA1.body.source, 'prepared');
  assert.match(onA1.body.answer, /Vektor Cloud/);
  assert.match(onA1.body.answer, /USD 9,500 gross per month/);

  // Step 2: Switch active job to B with stale playbook A still loaded -> must ask for confirmation, zero A leakage
  const onB = await app.askJson('What are your salary expectations?', {
    resume: RESUME_SYNTHETIC,
    job: JOB_B,
    playbook: playbookA,
  });
  assert.equal(onB.status, 200);
  assert.equal(onB.modelCalled, false);
  assert.equal(onB.body.source, 'needs-source');
  assert.doesNotMatch(onB.body.answer, /9,500|Vektor Cloud/i);
  assert.match(onB.body.answer, /scope|confirm|Nenhuma expectativa salarial/i);

  // Step 3: Switch back to A -> preserves company, value, currency, and unit again
  const onA2 = await app.askJson('What are your salary expectations?', {
    resume: RESUME_SYNTHETIC,
    job: JOB_A,
    playbook: playbookA,
  });
  assert.equal(onA2.status, 200);
  assert.equal(onA2.modelCalled, false);
  assert.equal(onA2.body.source, 'prepared');
  assert.match(onA2.body.answer, /Vektor Cloud/);
  assert.match(onA2.body.answer, /USD 9,500 gross per month/);
});

test('Group 1: unnamed compensation section is stripped when another playbook section names a foreign company, and documented when completely unanchored', async () => {
  // Case A: Unnamed compensation section alongside another section naming Company A -> stripped on Job B
  const playbookUnnamedWithCompanySibling = [
    'About the company:',
    'Vektor Cloud connects engineers with cloud delivery teams.',
    '',
    'Confirmed compensation:',
    'The confirmed monthly rate is USD 9,500 gross per month.',
  ].join('\n');
  const onB = await app.askJson('What are your salary expectations?', {
    resume: RESUME_SYNTHETIC,
    job: JOB_B,
    playbook: playbookUnnamedWithCompanySibling,
  });
  assert.equal(onB.modelCalled, false);
  assert.equal(onB.body.source, 'needs-source');
  assert.doesNotMatch(onB.body.answer, /9,500/i);

  // Case B: Playbook with ONLY an unnamed compensation line (zero company/recruiter names anywhere)
  // Stateless entity scoping has no foreign anchor to distinguish it from an explicit user note for the active job.
  const completelyUnnamedPlaybook = 'Confirmed compensation:\nUSD 9,500 gross per month.';
  const scopedUnnamed = scopePlaybookToJob(completelyUnnamedPlaybook, JOB_B, RESUME_SYNTHETIC);
  assert.match(scopedUnnamed, /USD 9,500 gross per month/, 'without any company anchor anywhere in the playbook, stateless entity scoping cannot prove it belongs to another role');
});

// =========================================================================
// GROUP 2 — Recruiter / interviewer questions must never count as experience
// =========================================================================
test('Group 2: Questions for the recruiter/interviewer (including multi-line and inline-start) never sustain experience, while confirmed resume tech passes', async () => {
  const playbookWithQuestions = [
    'Questions for the recruiter: 1) Does this role require hands-on Electron desktop work?',
    '2) Is Rust used in any production services?',
    '',
    'Questions for the interviewer:',
    '1) How is work split between Angular and Electron?',
    '2) Do you deploy Rust microservices?',
  ].join('\n');

  const stripped = stripNegativeExperienceLines(`${RESUME_SYNTHETIC}\n\n${playbookWithQuestions}`);
  assert.doesNotMatch(stripped, /\bElectron\b/i, 'Electron from recruiter/interviewer questions must be stripped');
  assert.doesNotMatch(stripped, /\bRust\b/i, 'Rust from multi-line recruiter/interviewer questions must be stripped');
  assert.equal(experienceGap('What experience do you have with Electron?', `${RESUME_SYNTHETIC}\n\n${playbookWithQuestions}`), 'Electron');

  // Real Copilot check: Electron mentioned ONLY in recruiter questions + JOB_B -> blocked as needs-source
  const electronMissing = await app.askJson('What experience do you have with Electron?', {
    resume: RESUME_SYNTHETIC,
    job: JOB_B,
    playbook: playbookWithQuestions,
  });
  assert.equal(electronMissing.status, 200);
  assert.equal(electronMissing.modelCalled, false);
  assert.equal(electronMissing.body.source, 'needs-source');

  const rustMissing = await app.askJson('How familiar are you with Rust?', {
    resume: RESUME_SYNTHETIC,
    job: JOB_B,
    playbook: playbookWithQuestions,
  });
  assert.equal(rustMissing.status, 200);
  assert.equal(rustMissing.modelCalled, false);
  assert.equal(rustMissing.body.source, 'needs-source');

  // Positive control: SAME technology (Electron) explicitly confirmed in resume -> allowed with resume context
  const resumeWithElectron = `${RESUME_SYNTHETIC}\n\nNorthstar Labs Electron Tooling: Built a cross-platform Electron desktop diagnostics app.`;
  const electronConfirmed = await app.ask('What experience do you have with Electron?', {
    resume: resumeWithElectron,
    job: JOB_B,
    playbook: playbookWithQuestions,
  });
  assert.equal(electronConfirmed.status, 200);
  assert.equal(electronConfirmed.modelCalled, true);
  assert.match(electronConfirmed.prompt.resume, /Electron/);
  assert.match(electronConfirmed.text, /Electron/);
});

// =========================================================================
// GROUP 3 — Employment history vs. availability & advertised negotiable dates
// =========================================================================
test('Group 3: advertised start date labeled negotiable is never confirmed availability alone, and coexists cleanly with an explicit candidate date', async () => {
  const advertisedNegotiableOnly = 'Availability:\nAdvertised start date: February 9, 2027 (negotiable).';
  assert.deepEqual(
    availabilityEvidence(advertisedNegotiableOnly, 'When can you start?'),
    [],
    'advertised start date labeled negotiable must NOT count as candidate availability'
  );

  // Real Copilot check: advertised negotiable date alone -> must NOT return February 9, 2027 as confirmed availability
  const alone = await app.askJson('When can you start?', {
    resume: RESUME_SYNTHETIC,
    job: JOB_B,
    playbook: advertisedNegotiableOnly,
  });
  assert.equal(alone.status, 200);
  assert.equal(alone.modelCalled, false);
  assert.equal(alone.body.source, 'needs-source');
  assert.doesNotMatch(alone.body.answer, /February 9, 2027/i);

  // Alongside explicit candidate declaration with another date -> keeps ONLY candidate's date, never February 9
  const advertisedPlusCandidate = [
    'Availability:',
    'Advertised start date: February 9, 2027 (negotiable).',
    'I can start on March 15, 2027 after completing my 30-day notice period.',
  ].join('\n');
  const ev = availabilityEvidence(advertisedPlusCandidate, 'When can you start?');
  assert.equal(ev.length, 1);
  assert.match(ev[0], /March 15, 2027/);
  assert.doesNotMatch(ev[0], /February 9, 2027/);

  const withCandidateDate = await app.askJson('When can you join us?', {
    resume: RESUME_SYNTHETIC,
    job: JOB_B,
    playbook: advertisedPlusCandidate,
  });
  assert.equal(withCandidateDate.status, 200);
  assert.equal(withCandidateDate.modelCalled, false);
  assert.equal(withCandidateDate.body.source, 'prepared');
  assert.match(withCandidateDate.body.answer, /March 15, 2027/);
  assert.doesNotMatch(withCandidateDate.body.answer, /February 9, 2027/);
});

test('Group 3: "When did you join your current employer?" uses verified resume date, and "When can you join us?" handles confirmed vs. unconfirmed availability', async () => {
  // "When did you join your current employer?" with dated current role in resume (without literal word "employer")
  const joinEmployer = await app.ask('When did you join your current employer?', {
    resume: RESUME_SYNTHETIC,
    job: JOB_A,
    playbook: 'Availability:\nI can start on March 15, 2027 after a 30-day notice period.',
  });
  assert.equal(joinEmployer.status, 200);
  assert.equal(joinEmployer.modelCalled, true, 'must reach grounded history answer instead of blocking or returning future availability');
  assert.match(joinEmployer.prompt.resume, /04\/2026/);
  assert.match(joinEmployer.text, /April 2026/);
  assert.doesNotMatch(joinEmployer.text, /March 15, 2027/);

  // "When can you join us?" WITHOUT confirmed availability -> safe needs-source
  const joinUsNoAvail = await app.askJson('When can you join us?', {
    resume: RESUME_SYNTHETIC,
    job: JOB_A,
    playbook: '',
  });
  assert.equal(joinUsNoAvail.status, 200);
  assert.equal(joinUsNoAvail.modelCalled, false);
  assert.equal(joinUsNoAvail.body.source, 'needs-source');

  // "When can you join us?" WITH confirmed availability -> returns confirmed availability
  const joinUsWithAvail = await app.askJson('When can you join us?', {
    resume: RESUME_SYNTHETIC,
    job: JOB_A,
    playbook: 'Confirmed availability:\nI can join on March 15, 2027 after a 30-day transition.',
  });
  assert.equal(joinUsWithAvail.status, 200);
  assert.equal(joinUsWithAvail.modelCalled, false);
  assert.equal(joinUsWithAvail.body.source, 'prepared');
  assert.match(joinUsWithAvail.body.answer, /March 15, 2027/);
});

// =========================================================================
// GROUP 4 — Mistake stories in generic mode + counterfactual "would have" preservation
// =========================================================================
test('Group 4: generic mode differentiates own mistake, AI-plan mistake (with counterfactual "would have"), and generic challenge while rejecting purely hypothetical lines', async () => {
  const playbookStories = [
    'Challenge story:',
    'I redesigned a high-volume reporting workflow across SQL Server and RabbitMQ so nightly batch processing finished reliably inside the maintenance window.',
    '',
    'Mistake story:',
    'In a past sprint I refactored a mapper helper and accidentally omitted a fallback branch, causing a regression on edited records. I traced it to my commit and shipped per-type regression tests.',
    '',
    'AI plan verification story:',
    'While reviewing an AI-generated implementation plan for a SQL staging update, I caught a mistake where the plan proposed an upsert that would have broken an update-only rule and written the wrong ID type.',
  ].join('\n');

  // Counterfactual "would have" inside a real past-action story MUST survive stripNegativeExperienceLines
  const positive = stripNegativeExperienceLines(playbookStories);
  assert.match(positive, /caught a mistake.*would have broken/i, 'factual past-action story explaining avoided consequence via "would have" must be preserved');

  // Purely hypothetical statement MUST still be stripped and have zero experience evidence value
  const purelyHypothetical = 'In a future project I would design a distributed cache with Redis and could build a Kafka consumer.';
  assert.equal(stripNegativeExperienceLines(purelyHypothetical).trim(), '', 'purely hypothetical statement must carry zero experience evidence');
  assert.equal(factSupported('history', 'When did you use Redis?', purelyHypothetical, ''), false);

  // 1) Generic challenge -> returns Challenge story
  const challenge = await app.askJson('Tell me about a challenging situation at work.', {
    resume: RESUME_SYNTHETIC,
    job: JOB_A,
    playbook: playbookStories,
  });
  assert.equal(challenge.status, 200);
  assert.equal(challenge.modelCalled, false);
  assert.equal(challenge.body.source, 'prepared');
  assert.match(challenge.body.answer, /reporting workflow/);
  assert.doesNotMatch(challenge.body.answer, /mapper helper|upsert/i);

  // 2) Candidate's own mistake -> returns Mistake story (NOT Challenge story!)
  const ownMistake = await app.askJson('Tell me about a time you made a mistake.', {
    resume: RESUME_SYNTHETIC,
    job: JOB_A,
    playbook: playbookStories,
  });
  assert.equal(ownMistake.status, 200);
  assert.equal(ownMistake.modelCalled, false);
  assert.equal(ownMistake.body.source, 'prepared');
  assert.match(ownMistake.body.answer, /mapper helper/);
  assert.doesNotMatch(ownMistake.body.answer, /reporting workflow|upsert/i);

  // 3) Mistake caught in an AI-generated implementation plan -> does NOT return Challenge story or own Mistake story; retrieves AI plan story with "would have" intact!
  const aiPlanMistake = await app.ask('Tell me about a time you caught a mistake in an AI-generated implementation plan.', {
    resume: RESUME_SYNTHETIC,
    job: JOB_A,
    playbook: playbookStories,
  });
  assert.equal(aiPlanMistake.status, 200);
  assert.equal(aiPlanMistake.modelCalled, true, 'must retrieve contextual AI-plan story instead of returning Challenge story or generic Mistake story');
  assert.match(aiPlanMistake.prompt.playbook, /upsert/i);
  assert.match(aiPlanMistake.text, /upsert/i);
  assert.doesNotMatch(aiPlanMistake.text, /reporting workflow|mapper helper/i);
});
