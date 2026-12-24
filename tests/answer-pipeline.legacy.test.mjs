// Behavioral tests for the real answer pipeline in legacy-compatible mode (synthetic, INERT `presentation` block).
// In this mode the pre-route candidate middleware is skipped, so nothing from answer-pipeline.generic.test.mjs may be assumed.
// The inert patterns never match: dataset-specific handlers are not exercised, only routing and the shared guards.
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { bootAnswerApp } from './support/answer-harness.mjs';
import { registerHardeningTests } from './support/hardening-cases.mjs';
import { PLAYBOOK, JOB } from './support/synthetic-profile.mjs';

const INVENTED = 'In similar roles the range was typically $70K to $90K. I have 8 years of C# experience.';
const UNCLEAR = 'Question unclear — please listen again.';
let app;
before(async () => { app = await bootAnswerApp({ legacy: true, reply: () => INVENTED }); });
after(async () => { await app.close(); });

const noDigits = text => assert.equal(/\d/.test(text), false, `a number leaked into: ${text}`);

test('harness boots legacy-compatible mode', () => assert.equal(app.legacyCompatible, true));

test('prepared answers stay deterministic: no model call', async () => {
  for (const q of ['What is dependency injection?', 'What are your strengths?']) {
    const r = await app.ask(q);
    assert.equal(r.source, 'prepared', q);
    assert.equal(r.modelCalled, false, q);
  }
});

test('legacy behavior preserved: supported personal questions still reach the model with candidate excerpts', async () => {
  for (const [q, field, pattern] of [['Tell me about a time you had an outage in production.', 'playbook', /nightly job/],
    ['Do you have experience with Azure DevOps?', 'resume', /Azure DevOps/]]) {
    const r = await app.ask(q);
    assert.equal(r.source, 'ai', q);
    assert.match(r.prompt[field], pattern, q);
  }
});

test('legacy behavior preserved: existing story and experience guards answer without the model', async () => {
  for (const [q, source] of [['Can you describe a production incident you dealt with and what you did?', 'needs-story'],
    ['What is your biggest achievement?', 'needs-story'], ['Do you have experience with Kubernetes?', 'needs-source']]) {
    const r = await app.ask(q);
    assert.equal(r.source, source, q);
    assert.equal(r.modelCalled, false, q);
  }
});

test('legacy presentation handlers keep priority over the generic guards (synthetic handler text, not private wording)', async () => {
  const r = await app.ask('What are your salary expectations?');
  assert.equal(r.source, 'prepared');
  assert.match(r.text, /^Synthetic text for /);
  assert.equal(r.modelCalled, false);
});

// ---------- sensitive candidate facts (shared guard now applies in legacy mode too) ----------
test('compensation without a confirmed figure gets a safe framing: no number, no range, no model', async () => {
  for (const q of ['What compensation range are you targeting?', 'How much do you expect to earn?']) {
    const r = await app.ask(q);
    assert.equal(r.source, 'needs-source', q);
    assert.equal(r.modelCalled, false, q);
    noDigits(r.text);
  }
});

test('a confirmed compensation line in the playbook lets the model answer from it', async () => {
  const r = await app.ask('What compensation range are you targeting?', { playbook: `${PLAYBOOK}\n\nCompensation: around 95,000 USD per year, negotiable.` });
  assert.equal(r.modelCalled, true);
  assert.match(r.prompt.playbook, /95,000/);
});

test('unsupported certifications, tenure, titles and technologies never reach the model', async () => {
  const bare = { resume: 'Skills: C#, SQL.', playbook: '' };
  for (const q of ['Do you have any certifications?', 'Are you AWS certified?', 'How many years of experience do you have with C#?',
    'What was your job title at Globex Imaginary Inc?', 'Tell me about a time you led a migration to microservices.']) {
    const r = await app.ask(q, bare);
    assert.equal(r.source, 'needs-source', q);
    assert.equal(r.modelCalled, false, q);
  }
});

test('the migration-to-microservices story is blocked even when an unrelated migration exists in the sources', async () => {
  const r = await app.ask('Tell me about a time you led a migration to microservices.');
  assert.equal(r.source, 'needs-source');
  assert.equal(r.modelCalled, false);
});

test('job requirements (10+ years, Kubernetes, AWS certification, pay) never establish candidate facts', async () => {
  const job = `${JOB} The salary range is $120K to $150K.`;
  for (const q of ['Do you have experience with Kubernetes?', 'Are you AWS certified?', 'How many years of experience do you have?', 'What compensation range are you targeting?']) {
    const r = await app.ask(q, { resume: '', playbook: '', job });
    assert.equal(r.source, 'needs-source', q);
    assert.equal(r.modelCalled, false, q);
    noDigits(r.text.replace(/10\+/g, ''));
  }
});

test('supported facts still flow: tenure from resume dates and a title from the resume reach the model', async () => {
  for (const q of ['How many years of experience do you have with C#?', 'What was your job title at Acme Fictional Corp?']) {
    const r = await app.ask(q);
    assert.equal(r.modelCalled, true, q);
  }
});

test('invented pay and tenure are flagged as unverified; high-risk tenure inflation is blocked before streaming', async () => {
  const story = await app.ask('Tell me about a time you had an outage in production.');
  assert.equal(story.text, INVENTED);
  for (const flag of ['$70K', '$90K', '8 years']) assert.ok(story.unverified.includes(flag), `${flag} not flagged: ${JSON.stringify(story.unverified)}`);

  const tenure = await app.ask('How many years of experience do you have with C#?');
  assert.equal(tenure.done.guarded, true, 'inflated tenure (8 years vs 2021-2024) must be replaced before streaming');
  assert.doesNotMatch(tenure.text, /8 years|\$70K|\$90K/);
  assert.match(tenure.text, /2021.*2024.*three years/i);
  for (const flag of ['$70K', '$90K', '8 years']) assert.ok(tenure.unverified.includes(flag), `${flag} not recorded: ${JSON.stringify(tenure.unverified)}`);
});

test('technical questions that merely contain pay/degree words are not treated as personal facts', async () => {
  for (const q of ['How do you find the second highest salary in a SQL table?', 'How does a degree of parallelism setting change query plans?',
    'How would you design a cache layer for a payments API?', 'What do you think about microservices?']) {
    const r = await app.ask(q);
    assert.equal(r.source, 'ai', q);
  }
});

// ---------- unclear (filler-only) input ----------
test('filler-only transcription returns the existing unclear reply without the model, ahead of legacy routing', async () => {
  for (const q of ['the the uh', 'um, uh', 'uh... you know']) {
    const r = await app.ask(q);
    assert.equal(r.source, 'needs-context', q);
    assert.equal(r.text, UNCLEAR, q);
    assert.equal(r.modelCalled, false, q);
  }
});

test('short meaningful input and legitimate follow-ups are preserved', async () => {
  for (const q of ['CQRS?', 'Why?', 'And you?']) assert.notEqual((await app.ask(q)).meta?.intent, 'unclear', q);
  const followUp = await app.ask('Can you give an example?', { history: [{ question: 'What is CQRS?', answer: 'CQRS separates the write model from the read model.', intent: 'cqrs' }] });
  assert.notEqual(followUp.meta?.intent, 'unclear');
});

test('legacy contextual follow-ups: split preamble + benefit/improvement, incompatible education history, and missing antecedent guard', async () => {
  const { QuestionTurnBuffer } = await import('../shared/turns.mjs');
  const buf = new QuestionTurnBuffer();
  assert.equal(buf.push('During your preparation for this interview, I guess you thought about what you do the best.', 1000), null);
  const packet = buf.push('How do you think our company would benefit from them?', 4500);
  const compound = await app.ask(packet.question);
  assert.equal(compound.source, 'prepared');
  assert.equal(compound.meta.intent, 'strengths');
  assert.equal(compound.modelCalled, false);
  assert.match(compound.text, /FICTIONAL: I document decisions/);

  // Valid strengths antecedent uses prepared benefit answer without calling Ollama
  const validBenefit = await app.ask('How do you think our company would benefit from them?', {
    history: [{ question: 'What are your strengths?', answer: 'FICTIONAL: I document decisions and keep changes small.', intent: 'strengths' }]
  });
  assert.equal(validBenefit.source, 'prepared');
  assert.equal(validBenefit.meta.intent, 'strengths');
  assert.equal(validBenefit.modelCalled, false);

  // Valid weaknesses antecedent resolves to weaknesses intent without calling Ollama (prepared whenConfirmed development action exists, needs-source otherwise)
  const validImprovementNoFacts = await app.ask('What have you done to improve them?', {
    history: [{ question: 'What are your weaknesses?', answer: 'FICTIONAL: I double-check edge cases.', intent: 'weaknesses' }]
  });
  assert.equal(validImprovementNoFacts.source, 'needs-source');
  assert.equal(validImprovementNoFacts.meta.intent, 'weaknesses');
  assert.equal(validImprovementNoFacts.modelCalled, false);

  const validImprovementWithFacts = await app.ask('What have you done to improve them?', {
    playbook: `${PLAYBOOK}\n\nConfirmed development action: I timebox pre-release edge-case checks with a checklist.`,
    history: [{ question: 'What are your weaknesses?', answer: 'FICTIONAL: I double-check edge cases.', intent: 'weaknesses' }]
  });
  assert.equal(validImprovementWithFacts.source, 'prepared');
  assert.equal(validImprovementWithFacts.meta.intent, 'weaknesses');
  assert.equal(validImprovementWithFacts.modelCalled, false);
  assert.match(validImprovementWithFacts.text, /timebox pre-release edge-case checks/);

  // Unrelated education antecedent must NOT associate with "them" or call Ollama
  const eduHistory = [{ question: 'What have you studied?', answer: 'Computer Science.', intent: 'education_choice' }];
  for (const q of ['How do you think our company would benefit from them?', 'What have you done to improve them?']) {
    const r = await app.ask(q, { history: eduHistory });
    assert.equal(r.source, 'needs-context', q);
    assert.equal(r.meta.intent, 'clarification', q);
    assert.equal(r.modelCalled, false, q);
  }

  // Pronoun-based follow-ups without an antecedent must request clarification rather than falling through to AI generation
  for (const q of ['Can you explain that better?', 'When would you use it?', 'What was your role in it?', 'How did you solve that?', 'Why did you choose this approach?']) {
    const r = await app.ask(q, { history: [] });
    assert.equal(r.source, 'needs-context', q);
    assert.equal(r.meta.intent, 'clarification', q);
    assert.equal(r.modelCalled, false, q);
  }

  // M-02 in legacy mode: empty-answer previous turn (from a guarded response) must never be treated as a valid answered antecedent
  for (const [q, history] of [
    ['Can you explain that better?', [{ question: 'What is CQRS?', answer: '', intent: 'cqrs' }]],
    ['When would you use it?', [{ question: 'What is CQRS?', answer: '   ', intent: 'cqrs' }]],
    ['What was your role in it?', [{ question: 'Tell me about a time you had an outage in production.', answer: '', intent: 'behavioral' }]],
    ['How do you think our company would benefit from them?', [{ question: 'What are your strengths?', answer: '', intent: 'strengths' }]],
    ['What have you done to improve them?', [{ question: 'What are your weaknesses?', answer: '', intent: 'weaknesses' }]]
  ]) {
    const r = await app.ask(q, { history });
    assert.equal(r.source, 'needs-context', `legacy empty antecedent must clarify: ${q}`);
    assert.equal(r.meta.intent, 'clarification', q);
    assert.equal(r.modelCalled, false, q);
  }

  // Valid technical and behavioral follow-up sequences continue to flow in legacy mode
  const cqrsTurn = [{ question: 'What is CQRS?', answer: 'CQRS separates reads and writes.', intent: 'cqrs' }];
  const techFollow = await app.ask('Can you explain that better?', { history: cqrsTurn });
  assert.equal(techFollow.source, 'ai');
  assert.equal(techFollow.meta.followUp, true);
  assert.equal(techFollow.prompt.previous.question, 'What is CQRS?');

  const storyTurn = [{ question: 'Tell me about a time you had an outage in production.', answer: 'A nightly job locked a table.', intent: 'behavioral' }];
  for (const q of ['What was your role in it?', 'How did you solve that?', 'Why did you choose this approach?']) {
    const r = await app.ask(q, { history: storyTurn });
    assert.equal(r.source, 'ai', q);
    assert.equal(r.meta.followUp, true, q);
    assert.match(r.prompt.playbook, /nightly job locked a table/, q);
  }

  // M-12-03 in legacy mode: follow-ups on an ungrounded personal story turn are blocked by storyUngrounded in guardOf without calling Ollama
  const ungroundedBreachTurn = [{ question: 'Tell me about a time you handled a data breach.', answer: 'We isolated the affected service.', intent: 'behavioral' }];
  for (const q of ['What was your role in it?', 'Can you explain that better?', 'When would you use it?', 'Why is that?']) {
    const r = await app.ask(q, { history: ungroundedBreachTurn });
    assert.equal(r.source, 'needs-story', `legacy ungrounded personal follow-up must return needs-story: ${q}`);
    assert.equal(r.modelCalled, false, q);
  }

  // L-12-01 & L-12-02 in legacy mode: guarded answer strings are rejected as antecedents; 3-turn technical follow-up retains Q1 topic
  const guardedHistory = [{ question: 'Do you have experience with Kubernetes?', answer: 'Confirme sua experiência com Kubernetes em Ajustes antes de gerar uma resposta pessoal. Essa informação não foi encontrada no CV/Playbook; isso não confirma falta de experiência.', intent: 'experience' }];
  const afterGuarded = await app.ask('Can you explain that better?', { history: guardedHistory });
  assert.equal(afterGuarded.source, 'needs-context');
  assert.equal(afterGuarded.modelCalled, false);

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

registerHardeningTests(() => app, { legacy: true });
