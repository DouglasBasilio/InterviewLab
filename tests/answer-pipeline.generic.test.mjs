// Behavioral tests for the real /api/answer-stream pipeline in generic/private mode (no presentation block).
// The model is a stub that always "invents" a salary and tenure, so any invented claim that reaches the output is detectable.
// Dataset and candidate are fictional (tests/support). Modes need separate processes: see answer-pipeline.legacy.test.mjs.
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { bootAnswerApp } from './support/answer-harness.mjs';
import { registerHardeningTests } from './support/hardening-cases.mjs';
import { RESUME, PLAYBOOK, JOB } from './support/synthetic-profile.mjs';

const INVENTED = 'In similar roles the range was typically $70K to $90K. I have 8 years of C# experience.';
const UNCLEAR = 'Question unclear — please listen again.';
let app;
before(async () => { app = await bootAnswerApp({ legacy: false, reply: () => INVENTED }); });
after(async () => { await app.close(); });

const noDigits = text => assert.equal(/\d/.test(text), false, `a number leaked into: ${text}`);

test('harness boots generic mode', () => assert.equal(app.legacyCompatible, false));

test('prepared answers stay deterministic: no model call, source prepared', async () => {
  for (const q of ['What is dependency injection?', 'What is CQRS?', 'What are your strengths?', 'Tell me about yourself.']) {
    const r = await app.ask(q);
    assert.equal(r.source, 'prepared', q);
    assert.equal(r.modelCalled, false, q);
  }
});

test('prepared matching: confident hit is direct, unrelated text does not match', async () => {
  const { matchPrepared } = await import('../server/prepared.mjs');
  const hit = matchPrepared('What is dependency injection?');
  assert.equal(hit.mode, 'direct');
  assert.ok(hit.confidence >= 0.85, `confidence ${hit.confidence}`);
  assert.equal(matchPrepared('How is the weather in Lisbon today?'), null);
  assert.ok(!matchPrepared('Tell me about your favorite pizza topping.')?.mode?.startsWith('direct'));
});

test('stream contract: meta first, text, done last; guarded and deterministic replies carry stats.source', async () => {
  for (const [q, source] of [['What is CQRS?', 'prepared'], ['Do you have experience with Kubernetes?', 'needs-source'], ['the the uh', 'needs-context']]) {
    const r = await app.ask(q);
    const kinds = r.events.map(e => (e.meta ? 'meta' : e.done ? 'done' : 'text'));
    assert.equal(kinds[0], 'meta', q);
    assert.equal(kinds.at(-1), 'done', q);
    assert.ok(kinds.includes('text'), q);
    assert.equal(r.done.stats.source, source, q);
  }
  const ai = await app.ask('Tell me about a time you had an outage in production.');
  assert.equal(ai.source, 'ai');
  assert.ok(ai.events.at(-1).done && Array.isArray(ai.unverified), 'model answers end with done + unverified list');
});

test('/api/answer (JSON) applies the same guards as the stream', async () => {
  const salary = await app.askJson('What are your salary expectations?');
  assert.equal(salary.body.source, 'needs-source');
  assert.equal(salary.modelCalled, false);
  noDigits(salary.body.answer);
  const noise = await app.askJson('um, uh');
  assert.equal(noise.body.answer, UNCLEAR);
  assert.equal(noise.modelCalled, false);
});

// ---------- grounding: facts that exist without a predefined heading ----------
test('a story present in the playbook under a custom heading is answered from it, with the model and a bounded excerpt', async () => {
  const r = await app.ask('Tell me about a time you had an outage in production.');
  assert.equal(r.source, 'ai');
  assert.equal(r.modelCalled, true);
  assert.match(r.prompt.playbook, /nightly job locked a table/);
  assert.ok(r.prompt.context.chars <= 1500, `context budget exceeded: ${r.prompt.context.chars}`);
});

test('a skill present in the resume is answered from it', async () => {
  const r = await app.ask('Do you have experience with Azure DevOps?');
  assert.equal(r.modelCalled, true);
  assert.match(r.prompt.resume, /Azure DevOps/);
});

test('a motivation fact in the playbook is used; without it the safe needs-source reply is preserved', async () => {
  const withFact = await app.ask('Why do you want this role?', { playbook: `${PLAYBOOK}\n\nWhy this role: I enjoy building reliable invoicing APIs and mentoring engineers.` });
  assert.equal(withFact.source, 'ai');
  assert.match(withFact.prompt.playbook, /reliable invoicing/);
  const without = await app.ask('Why do you want this role?');
  assert.equal(without.source, 'needs-source');
  assert.equal(without.modelCalled, false);
});

test('only candidate-owned text is retrieved: the job description never reaches a personal-fact prompt', async () => {
  const r = await app.ask('Tell me about a time you had an outage in production.');
  assert.equal(r.prompt.job, '');
});

// ---------- the job description is never evidence of the candidate's facts ----------
test('job requirements cannot establish skills, certifications, tenure or pay', async () => {
  const empty = { resume: '', playbook: '' }; // only the job text (10+ years, Kubernetes, Terraform, AWS certification, salary) remains
  const job = `${JOB} The salary range is $120K to $150K.`;
  for (const q of ['Do you have experience with Kubernetes?', 'Do you have experience with Terraform?', 'Are you AWS certified?',
    'How many years of experience do you have?', 'What are your salary expectations?', 'Tell me about a time you led a migration to microservices.']) {
    const r = await app.ask(q, { ...empty, job });
    assert.equal(r.source, 'needs-source', q);
    assert.equal(r.modelCalled, false, q);
  }
  // Same job text, resume present but silent about Kubernetes/certifications: still no claim.
  for (const q of ['Do you have experience with Kubernetes?', 'Are you AWS certified?']) {
    const r = await app.ask(q);
    assert.equal(r.source, 'needs-source', q);
    assert.equal(r.modelCalled, false, q);
  }
});

// ---------- sensitive candidate facts ----------
test('salary expectation with no confirmed figure produces no number, no range and no model call', async () => {
  for (const q of ['What are your salary expectations?', 'What compensation range are you targeting?', 'How much do you expect to earn?', 'What is your desired pay?']) {
    const r = await app.ask(q);
    assert.equal(r.source, 'needs-source', q);
    assert.equal(r.modelCalled, false, q);
    noDigits(r.text);
  }
});

test('a confirmed salary in the playbook is used, with or without the "Confirmed compensation" heading', async () => {
  const heading = await app.ask('What are your salary expectations?', { playbook: `${PLAYBOOK}\n\nConfirmed compensation: I am targeting 95,000 USD per year, negotiable.` });
  assert.equal(heading.source, 'prepared');
  assert.match(heading.text, /95,000/);
  const free = await app.ask('What are your salary expectations?', { playbook: `${PLAYBOOK}\n\nSalary expectation: around 95,000 USD per year, open to discuss.` });
  assert.equal(free.modelCalled, true);
  assert.match(free.prompt.playbook, /95,000/);
});

test('years, credentials, titles and achievements without support never reach the model', async () => {
  const bare = { resume: 'Skills: C#, SQL.', playbook: '' };
  for (const q of ['How many years of experience do you have with C#?', 'Do you have any certifications?', 'Are you AWS certified?',
    'What was your job title at Globex Imaginary Inc?', 'What is your biggest achievement?']) {
    const r = await app.ask(q, bare);
    assert.equal(r.source, 'needs-source', q);
    assert.equal(r.modelCalled, false, q);
  }
});

test('supported facts still flow: job title from the resume reaches the model with the resume excerpt', async () => {
  const r = await app.ask('What was your job title at Acme Fictional Corp?');
  assert.equal(r.modelCalled, true);
  assert.match(r.prompt.resume, /Senior Engineer/);
});

test('invented figures in a personal answer are flagged as unverified (warning only; text is not altered)', async () => {
  const r = await app.ask('Tell me about a time you had an outage in production.');
  assert.equal(r.text, INVENTED);
  for (const flag of ['$70K', '$90K', '8 years']) assert.ok(r.unverified.includes(flag), `${flag} not flagged: ${JSON.stringify(r.unverified)}`);
});

test('figures that ARE in the candidate sources are not flagged', async () => {
  const r = await app.ask('Tell me about a time you had an outage in production.', { playbook: `${PLAYBOOK}\nOutage story detail: salary talks are around $70K to $90K and I have 8 years of C# experience.` });
  assert.deepEqual(r.unverified.filter(f => /70K|90K|8 ?years/.test(f)), []);
});

// ---------- legitimate technical questions are never blocked ----------
test('technical and numeric technical questions still reach the model or the prepared bank', async () => {
  for (const q of ['How would you design a cache layer for a payments API?', 'How do you find the second highest salary in a SQL table?',
    'What is rate limiting and how would you implement it with 100 requests per minute?', 'What do you think about microservices?',
    'How does a degree of parallelism setting change query plans?', 'Why?']) {
    const r = await app.ask(q);
    assert.ok(['ai', 'prepared', 'prepared+ai'].includes(r.source), `${q} -> ${r.source}`);
  }
});

// ---------- unclear (filler-only) input ----------
test('filler-only transcription returns the existing unclear reply without calling the model', async () => {
  for (const q of ['the the uh', 'um, uh', 'uh... you know', 'Um. Uh. Like, so...', 'hmm']) {
    const r = await app.ask(q);
    assert.equal(r.source, 'needs-context', q);
    assert.equal(r.meta.intent, 'unclear', q);
    assert.equal(r.text, UNCLEAR, q);
    assert.equal(r.modelCalled, false, q);
  }
});

test('short but meaningful input is preserved', async () => {
  for (const q of ['CQRS?', 'What is DI?', 'And you?', 'Why?', 'Can you give an example?']) {
    const r = await app.ask(q);
    assert.notEqual(r.meta?.intent, 'unclear', q);
  }
});

// ---------- routing precedence ----------
test('routing precedence: noise < prepared direct < candidate facts < model; meeting and coding bypass interview-only guards', async () => {
  assert.equal((await app.ask('uh um', { mode: 'meeting' })).meta?.intent, undefined, 'meeting mode is not the interview unclear reply');
  const meeting = await app.ask('What are your salary expectations?', { mode: 'meeting', meetingContext: ['Interviewer: thanks for joining.'] });
  assert.equal(meeting.source, 'meeting');
  const direct = await app.ask('What are your strengths?');
  assert.equal(direct.source, 'prepared');
});

// ---------- contextual follow-up grounding and antecedent safety ----------
test('contextual follow-ups: compound strengths/weaknesses and valid antecedents resolve to prepared answers without Ollama', async () => {
  const { QuestionTurnBuffer } = await import('../shared/turns.mjs');
  const buf = new QuestionTurnBuffer();
  assert.equal(buf.push('During your preparation for this interview, I guess you thought about what you do the best.', 1000), null);
  const packet = buf.push('How do you think our company would benefit from them?', 4000);
  assert.equal(packet.question, 'What are your biggest strengths? How do you think our company would benefit from them?');

  const compound = await app.ask(packet.question);
  assert.equal(compound.source, 'prepared');
  assert.equal(compound.meta.intent, 'strengths');
  assert.equal(compound.modelCalled, false);
  assert.match(compound.text, /FICTIONAL: I document decisions/);

  // Separate turns: strengths turn followed by benefit follow-up
  const benefitFollowUp = await app.ask('How do you think our company would benefit from them?', {
    history: [{ question: 'What are your strengths?', answer: 'FICTIONAL: I document decisions and keep changes small.', intent: 'strengths' }]
  });
  assert.equal(benefitFollowUp.source, 'prepared');
  assert.equal(benefitFollowUp.meta.intent, 'strengths');
  assert.equal(benefitFollowUp.modelCalled, false);

  // Separate turns: weaknesses turn followed by improvement follow-up
  const weakFollowUp = await app.ask('What have you done to improve them?', {
    history: [{ question: 'What are your biggest weaknesses?', answer: 'FICTIONAL: I double-check edge cases before shipping.', intent: 'weaknesses' }]
  });
  assert.equal(weakFollowUp.source, 'prepared');
  assert.equal(weakFollowUp.meta.intent, 'weaknesses');
  assert.equal(weakFollowUp.modelCalled, false);
});

test('contextual follow-ups: unrelated previous education question or missing antecedent returns clarification without calling Ollama', async () => {
  const eduHistory = [{ question: 'What is your educational background?', answer: 'Bachelor of Science in Computer Science.', intent: 'education_choice' }];
  for (const q of [
    'How do you think our company would benefit from them?',
    'What have you done to improve them?'
  ]) {
    const withEdu = await app.ask(q, { history: eduHistory });
    assert.equal(withEdu.source, 'needs-context', `with education history: ${q}`);
    assert.equal(withEdu.meta.intent, 'clarification', `with education history: ${q}`);
    assert.equal(withEdu.modelCalled, false, `with education history: ${q}`);
    assert.match(withEdu.text, /Could you clarify which previous point you mean\?/);

    const noHistory = await app.ask(q, { history: [] });
    assert.equal(noHistory.source, 'needs-context', `without history: ${q}`);
    assert.equal(noHistory.meta.intent, 'clarification', `without history: ${q}`);
    assert.equal(noHistory.modelCalled, false, `without history: ${q}`);
  }

  // Pronoun-based follow-ups without an antecedent must also request clarification instead of calling Ollama
  for (const q of [
    'Can you explain that better?',
    'When would you use it?',
    'What was your role in it?',
    'How did you solve that?',
    'Why did you choose this approach?'
  ]) {
    const r = await app.ask(q, { history: [] });
    assert.equal(r.source, 'needs-context', q);
    assert.equal(r.meta.intent, 'clarification', q);
    assert.equal(r.modelCalled, false, q);
  }
});

test('M-01 & M-02 regression and contextual continuity: technical follow-ups, behavioral follow-ups, empty-answer rejection, and topic interruption', async () => {
  // 1. Technical question followed by clarification / usage / example (M-01 fix: genericCandidateReply must not return needs-source)
  const cqrsHistory = [{ question: 'What is CQRS?', answer: 'CQRS separates reads and writes.', intent: 'cqrs' }];
  for (const q of ['Can you explain that better?', 'When would you use it?', 'Can you give me an example?']) {
    const r = await app.ask(q, { history: cqrsHistory });
    assert.equal(r.source, 'ai', `technical follow-up should reach follow-up pipeline: ${q}`);
    assert.equal(r.modelCalled, true, q);
    assert.equal(r.meta.followUp, true, q);
    assert.equal(r.meta.intent, 'concept', q);
    assert.equal(r.prompt.previous.question, 'What is CQRS?', q);
    assert.equal(r.prompt.previous.answer, 'CQRS separates reads and writes.', q);
  }

  // Personal story follow-ups after a purely technical concept turn must not fabricate personal history: request clarification
  for (const q of ['What was your role in it?', 'How did you solve that?', 'Why did you choose this approach?']) {
    const r = await app.ask(q, { history: cqrsHistory });
    assert.equal(r.source, 'needs-context', `story follow-up on technical turn must clarify: ${q}`);
    assert.equal(r.meta.intent, 'clarification', q);
    assert.equal(r.modelCalled, false, q);
  }

  // 2. Behavioral question followed by request for details (grounded vs ungrounded)
  const groundedStoryHistory = [{
    question: 'Tell me about a time you had an outage in production.',
    answer: 'A nightly job locked a table and slowed the invoicing API.',
    intent: 'behavioral'
  }];
  for (const q of [
    'Can you explain that better?',
    'Can you give me an example?',
    'What was your role in it?',
    'How did you solve that?',
    'Why did you choose this approach?'
  ]) {
    const r = await app.ask(q, { history: groundedStoryHistory });
    assert.equal(r.source, 'ai', `grounded behavioral follow-up: ${q}`);
    assert.equal(r.modelCalled, true, q);
    assert.equal(r.meta.followUp, true, q);
    assert.equal(r.meta.intent, 'behavioral', q);
    assert.match(r.prompt.playbook, /nightly job locked a table/, q);
    assert.equal(r.prompt.previous.question, 'Tell me about a time you had an outage in production.', q);
  }

  // Behavioral follow-up when candidate evidence for the prior personal topic is absent -> blocked with needs-source
  const ungroundedPersonalHistory = [{
    question: 'Tell me about a time you handled a data breach.',
    answer: 'We isolated the affected service.',
    intent: 'behavioral'
  }];
  for (const q of ['What was your role in it?', 'How did you solve that?', 'Why did you choose this approach?', 'Can you explain that better?']) {
    const r = await app.ask(q, { history: ungroundedPersonalHistory });
    assert.equal(r.source, 'needs-source', `ungrounded personal follow-up must not call LLM: ${q}`);
    assert.equal(r.modelCalled, false, q);
  }

  // 3. M-02: Previous guarded turn with empty answer (as produced by answerHistory for guarded turns) must be rejected
  const emptyGuardedTech = [{ question: 'What is CQRS?', answer: '', intent: 'cqrs' }];
  for (const q of ['Can you explain that better?', 'When would you use it?', 'What was your role in it?', 'How did you solve that?']) {
    const r = await app.ask(q, { history: emptyGuardedTech });
    assert.equal(r.source, 'needs-context', `empty-answer antecedent must be rejected: ${q}`);
    assert.equal(r.meta.intent, 'clarification', q);
    assert.equal(r.modelCalled, false, q);
  }
  const emptyGuardedStrength = [{ question: 'What are your strengths?', answer: '', intent: 'strengths' }];
  const benefitOnEmpty = await app.ask('How do you think our company would benefit from them?', { history: emptyGuardedStrength });
  assert.equal(benefitOnEmpty.source, 'needs-context');
  assert.equal(benefitOnEmpty.modelCalled, false);

  const emptyGuardedWeakness = [{ question: 'What are your weaknesses?', answer: '', intent: 'weaknesses' }];
  const improveOnEmpty = await app.ask('What have you done to improve them?', { history: emptyGuardedWeakness });
  assert.equal(improveOnEmpty.source, 'needs-context');
  assert.equal(improveOnEmpty.modelCalled, false);

  // 4. Unrelated question interrupting a previous topic resets context cleanly without contamination
  const interrupted = await app.ask('What is dependency injection?', { history: groundedStoryHistory });
  assert.equal(interrupted.source, 'prepared');
  assert.equal(interrupted.meta.intent, 'dependency_injection');
  assert.equal(interrupted.modelCalled, false);

  // 5. Subsequent benefit follow-up after an interrupting technical question is rejected because last turn is now technical
  const afterInterruption = await app.ask('How do you think our company would benefit from them?', {
    history: [
      { question: 'What are your strengths?', answer: 'FICTIONAL: I document decisions.', intent: 'strengths' },
      { question: 'What is dependency injection?', answer: 'Dependency injection passes collaborators in from outside.', intent: 'dependency_injection' }
    ]
  });
  assert.equal(afterInterruption.source, 'needs-context');
  assert.equal(afterInterruption.meta.intent, 'clarification');
  assert.equal(afterInterruption.modelCalled, false);

  // 6. M-12-01: Personal vs conceptual architecture classification & follow-up continuity
  const cleanArch = await app.ask('Explain Clean Architecture.');
  assert.equal(cleanArch.source, 'ai');
  assert.equal(cleanArch.meta.intent, 'concept');
  const cleanArchEx = await app.ask('Can you give me an example?', {
    history: [{ question: 'Explain Clean Architecture.', answer: 'Clean Architecture keeps domain logic independent of frameworks.', intent: 'concept' }]
  });
  assert.equal(cleanArchEx.source, 'ai');
  assert.equal(cleanArchEx.meta.followUp, true);
  assert.equal(cleanArchEx.meta.intent, 'concept');

  const ungroundedYourArch = await app.ask('Explain your architecture.');
  assert.equal(ungroundedYourArch.source, 'needs-source', 'Explain your architecture without evidence must not fabricate');
  assert.equal(ungroundedYourArch.modelCalled, false);
  const ungroundedProjArch = await app.ask('Describe the architecture of your current project.');
  assert.equal(ungroundedProjArch.source, 'needs-source');
  assert.equal(ungroundedProjArch.modelCalled, false);

  const archPlaybook = `${PLAYBOOK}\n\nArchitecture: Our invoicing API uses a layered architecture in C# with separate command and query paths.`;
  const groundedYourArch = await app.ask('Explain your architecture.', { playbook: archPlaybook });
  assert.equal(groundedYourArch.source, 'prepared');
  assert.match(groundedYourArch.text, /layered architecture in C#/);
  const whyApproach = await app.ask('Why did you choose this approach?', {
    playbook: archPlaybook,
    history: [{ question: 'Explain your architecture.', answer: groundedYourArch.text, intent: groundedYourArch.meta.intent }]
  });
  assert.equal(whyApproach.source, 'ai');
  assert.equal(whyApproach.meta.followUp, true);
  assert.equal(whyApproach.meta.intent, 'behavioral');
  assert.equal(whyApproach.prompt.previous.question, 'Explain your architecture.');
  assert.match(whyApproach.prompt.playbook, /layered architecture in C#/);

  // 7. M-12-02: Generic-subject project questions and short technical acronyms must not match unrelated Outage story
  const ungroundedProject = await app.ask('Describe your project.');
  assert.equal(ungroundedProject.source, 'needs-source');
  assert.equal(ungroundedProject.modelCalled, false);

  const projectPlaybook = `${PLAYBOOK}\n\nCurrent project: I lead the invoicing API project in C# and SQL Server, owning billing endpoints and indexing.`;
  const groundedProject = await app.ask('Describe your project.', { playbook: projectPlaybook });
  assert.equal(groundedProject.source, 'prepared');
  const projectRole = await app.ask('What was your role in it?', {
    playbook: projectPlaybook,
    history: [{ question: 'Describe your project.', answer: groundedProject.text, intent: groundedProject.meta.intent }]
  });
  assert.equal(projectRole.source, 'ai');
  assert.equal(projectRole.meta.followUp, true);
  assert.match(projectRole.prompt.playbook, /invoicing API project/);

  const cqrsYourProjectUngrounded = await app.ask('Can you give me an example from your current project?', {
    history: cqrsHistory
  });
  assert.equal(cqrsYourProjectUngrounded.source, 'needs-source', 'CQRS project example must require CQRS evidence');
  assert.equal(cqrsYourProjectUngrounded.modelCalled, false);

  const cqrsYourProjectGrounded = await app.ask('Can you give me an example from your current project?', {
    playbook: `${PLAYBOOK}\n\nCurrent project: We applied CQRS in our invoicing API to separate write commands from reporting reads.`,
    history: cqrsHistory
  });
  assert.equal(cqrsYourProjectGrounded.source, 'ai');
  assert.equal(cqrsYourProjectGrounded.meta.followUp, true);
  assert.match(cqrsYourProjectGrounded.prompt.playbook, /applied CQRS in our invoicing API/);

  // 8. M-12-03: Concept-classified follow-ups ("When would you use it?", "Why is that?", "What are the pros and cons of it?") on ungrounded personal antecedents must not bypass guards
  for (const q of ['When would you use it?', 'Why is that?', 'What are the pros and cons of it?']) {
    const r = await app.ask(q, { history: ungroundedPersonalHistory });
    assert.equal(r.source, 'needs-source', `concept-classified follow-up after ungrounded personal turn must block: ${q}`);
    assert.equal(r.modelCalled, false, q);
  }

  // 9. L-12-01 & L-12-02: Direct JSON API history with non-empty guarded answer text or kind:'guarded' is rejected; 3-turn technical chain retains Q1 topic
  for (const badHistory of [
    [{ question: 'What is CQRS?', answer: 'Answered', intent: 'cqrs', kind: 'guarded' }],
    [{ question: 'Tell me about a data breach.', answer: 'Candidate facts have not been confirmed for this question. Add a verified profile or playbook before answering.', intent: 'candidate_information' }],
    [{ question: 'Can you explain that better?', answer: 'Could you clarify which previous point you mean?', intent: 'clarification' }],
    [{ question: 'the the uh', answer: 'Question unclear — please listen again.', intent: 'unclear' }]
  ]) {
    const jsonRes = await app.askJson('Can you explain that better?', { history: badHistory });
    assert.equal(jsonRes.body.source, 'needs-context');
    assert.equal(jsonRes.modelCalled, false);
  }

  const turn3 = await app.ask('When would you use it?', {
    history: [
      { question: 'What is CQRS?', answer: 'CQRS separates reads and writes.', intent: 'cqrs' },
      { question: 'Can you explain that better?', answer: 'Commands mutate state while queries read projections.', intent: 'concept' }
    ]
  });
  assert.equal(turn3.source, 'ai');
  assert.equal(turn3.meta.followUp, true);
  assert.equal(turn3.prompt.previous.question, 'What is CQRS? Can you explain that better?');
});

registerHardeningTests(() => app, { legacy: false });
