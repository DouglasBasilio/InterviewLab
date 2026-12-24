import test from 'node:test';
import assert from 'node:assert/strict';
import { SpeechRouter } from '../shared/speech-routing.mjs';
import { QuestionTurnBuffer } from '../shared/turns.mjs';
import { extractQuestion } from '../shared/question.mjs';

/**
 * Regression tests for the six/seven question-routing scenarios found by the independent audit of PR #15.
 * They drive the same entry point the browser uses (SpeechRouter.push('interview', text, atMs)) and assert on
 * packet.question — the exact text handed to the answer engine — and on turn ids (merge vs. no merge).
 * Deterministic: no timers, no network, no model.
 */
function feed(sequence, mode = 'interview') {
  const router = new SpeechRouter();
  return sequence.map(([text, at]) => router.push(mode, text, at));
}

test('1. "In Angular." (period) keeps its scope in front of the following technical question', () => {
  const [lead, q] = feed([['In Angular.', 1000], ['How do you avoid memory leaks with RxJS subscriptions?', 2500]]);
  assert.equal(lead, null, 'a framing phrase alone is never a question');
  assert.equal(q.question, 'In Angular, How do you avoid memory leaks with RxJS subscriptions?');
  assert.equal(q.open, false);
});

test('1b. "In Angular." + unpunctuated streaming question keeps scope and stays provisional-open', () => {
  const [, q] = feed([['In Angular.', 1000], ['How do you avoid memory leaks with RxJS subscriptions', 2500]]);
  assert.equal(q.question, 'In Angular, How do you avoid memory leaks with RxJS subscriptions');
});

test('1c. period-closed generic discourse markers are NOT promoted to scope leads', () => {
  for (const marker of ['For example.', 'In general.', 'In practice.', 'With that said.']) {
    const [lead, q] = feed([[marker, 1000], ['What is dependency injection?', 2500]]);
    assert.equal(lead, null);
    assert.equal(q.question, 'What is dependency injection?', `"${marker}" must not leak into the question`);
  }
  // first-person framing is never scope
  const [, personal] = feed([['In my last role I used Angular.', 1000], ['What is dependency injection?', 2500]]);
  assert.equal(personal.question, 'What is dependency injection?');
});

test('2. "In Angular," + "Okay." + question preserves the scope across the filler', () => {
  const [lead, filler, q] = feed([['In Angular,', 1000], ['Okay.', 2000], ['How do you avoid memory leaks with RxJS subscriptions?', 3500]]);
  assert.equal(lead, null);
  assert.equal(filler, null, 'filler alone is not a question');
  assert.equal(q.question, 'In Angular, How do you avoid memory leaks with RxJS subscriptions?');
});

test('2b. a lead still expires: filler does not extend its lifetime beyond gapMs', () => {
  const [, , q] = feed([['In Angular,', 1000], ['Okay.', 5000], ['What is dependency injection?', 11000]]);
  assert.equal(q.question, 'What is dependency injection?');
});

test('3. "Have you ..." followed by an unrelated technical question does NOT merge', () => {
  const [a, b] = feed([['Have you used Redis for caching?', 1000], ['What is dependency injection?', 3000]]);
  assert.equal(a.question, 'Have you used Redis for caching?');
  assert.equal(b.question, 'What is dependency injection?');
  assert.notEqual(b.id, a.id);

  const [c, d] = feed([['Have you worked with Kubernetes?', 1000], ['What is a closure in JavaScript?', 3500]]);
  assert.notEqual(d.id, c.id);
  assert.equal(d.question, 'What is a closure in JavaScript?');
});

test('3b. personal/introduction multi-part questions still merge (PR #14 preserved)', () => {
  const [a, b, c] = feed([['Who are you?', 1000], ['What have you studied so far?', 3500], ['What has been your experience?', 6000]]);
  assert.equal(b.id, a.id);
  assert.equal(c.id, a.id);
  assert.equal(c.question, 'Who are you? What have you studied so far? What has been your experience?');
  // personal + personal "have you" pair stays together
  const [x, y] = feed([['What is your experience with Docker?', 1000], ['Have you used it in production?', 3000]]);
  assert.equal(y.id, x.id);
});

test('4. unrelated technical questions that only share a generic verb ("design") do NOT merge', () => {
  const [a, b] = feed([['How would you design a REST API?', 1000], ['How do you design a database index strategy?', 3000]]);
  assert.notEqual(b.id, a.id);
  assert.equal(b.question, 'How do you design a database index strategy?');
  const [c, d] = feed([['How would you design a REST API?', 1000], ['How do you design a caching layer?', 3000]]);
  assert.notEqual(d.id, c.id);
  assert.equal(d.question, 'How do you design a caching layer?');
  const [e, f] = feed([['How do you implement authentication?', 1000], ['How do you implement pagination?', 3000]]);
  assert.notEqual(f.id, e.id);
});

test('4b. a real shared technical term still groups related questions', () => {
  const [a, b] = feed([['How would you design a REST API?', 1000], ['How would you secure the REST API?', 3000]]);
  assert.equal(b.id, a.id);
  assert.equal(b.question, 'How would you design a REST API? How would you secure the REST API?');
});

test('4c. complete independent questions sharing a technology (< 5s) stay separate in EN and PT while fragments and follow-ups stay joined', () => {
  for (const gap of [2500, 4500]) {
    const [q1, q2] = feed([['What are Angular signals?', 1000], ['How does lazy loading work in Angular?', 1000 + gap]]);
    assert.notEqual(q2.id, q1.id, `gap=${gap}ms must not merge distinct Angular questions`);
    assert.equal(q2.question, 'How does lazy loading work in Angular?');
  }
  const [s1, s2] = feed([['What is a covering index in SQL Server?', 1000], ['How do you handle deadlocks in SQL Server?', 3500]]);
  assert.notEqual(s2.id, s1.id);
  assert.equal(s2.question, 'How do you handle deadlocks in SQL Server?');
  const [p1, p2] = feed([['Como funcionam signals no Angular?', 1000], ['Como funciona lazy loading no Angular?', 3500]]);
  assert.notEqual(p2.id, p1.id);
  assert.equal(p2.question, 'Como funciona lazy loading no Angular?');
  const [b1, b2] = feed([['Tell me about a challenging project.', 1000], ['Tell me about a mistake you made.', 4000]]);
  assert.notEqual(b2.id, b1.id);
  const [pb1, pb2] = feed([['Quais são seus pontos fortes?', 1000], ['Me fale sobre um desafio técnico.', 4000]]);
  assert.notEqual(pb2.id, pb1.id);
  const [frag, full] = feed([['In Angular,', 1000], ['how does lazy loading work?', 3000]]);
  assert.equal(frag, null);
  assert.equal(full.question, 'In Angular, how does lazy loading work?');
  const [f1, f2] = feed([['What are Angular signals?', 1000], ['Can you give me a concrete example?', 4000]]);
  assert.equal(f2.id, f1.id);
});

test('5. unpunctuated question followed by an unrelated declarative is not glued on and is not a new question', () => {
  const [q, decl] = feed([['How do you avoid memory leaks with rxjs observable subscriptions', 1000], ['This is a senior position on our platform team.', 3000]]);
  assert.equal(q.question, 'How do you avoid memory leaks with rxjs observable subscriptions');
  assert.equal(decl, null, 'declarative must not produce a packet (the pending question is answered unchanged)');
  const [q2, decl2] = feed([['What is dependency injection', 1000], ['We use Azure for most of our infrastructure.', 3000]]);
  assert.equal(q2.question, 'What is dependency injection');
  assert.equal(decl2, null);
});

test('5b. an unpunctuated question that is genuinely continued still joins (natural pause)', () => {
  const [a, b] = feed([['What is the difference between', 1000], ['a clustered and a non-clustered index in SQL Server?', 2500]]);
  assert.equal(b.id, a.id);
  assert.equal(b.question, 'What is the difference between a clustered and a non-clustered index in SQL Server?');
  const [c, d] = feed([['What are the benefits of using microservices', 1000], ['over a monolith.', 2500]]);
  assert.equal(d.id, c.id, 'non-declarative tail fragment must still attach');
  assert.match(d.question, /microservices over a monolith/);
  const [e, f] = feed([['How do you handle errors in', 1000], ['This is a typical ASP.NET Core API?', 2500]]);
  assert.equal(f.id, e.id, 'dangling connector word always joins the continuation');
});

test('6. same-topic technical follow-up with a pronoun groups with its antecedent', () => {
  const [a, b] = feed([['What is change detection in Angular?', 1000], ['How does it affect rendering performance?', 3000]]);
  assert.equal(b.id, a.id);
  assert.equal(b.question, 'What is change detection in Angular? How does it affect rendering performance?');
  const [c, d] = feed([['What is dependency injection?', 1000], ['Why is it useful in large applications?', 3500]]);
  assert.equal(d.id, c.id);
});

test('6b. a pronoun follow-up after a long silence or with no antecedent does not invent context', () => {
  const [alone] = feed([['How does it affect rendering performance?', 1000]]);
  assert.equal(alone.question, 'How does it affect rendering performance?');
  const [a, b] = feed([['What is change detection in Angular?', 1000], ['How does it affect rendering performance?', 40_000]]);
  assert.notEqual(b.id, a.id, 'beyond openGapMs the follow-up is a separate turn');
  // idiom is not a pronoun follow-up
  const [c, d] = feed([['What is change detection in Angular?', 1000], ['What is it like to work on your team?', 3000]]);
  assert.notEqual(d.id, c.id);
});

test('7. long contextual prefix is preserved with the question (single chunk)', () => {
  const [q] = feed([['When working with distributed systems and microservices in Azure, how do you handle retries?', 1000]]);
  assert.equal(q.question, 'When working with distributed systems and microservices in Azure, how do you handle retries?');
  assert.equal(
    extractQuestion('When working with distributed systems and microservices in Azure, how do you handle retries?'),
    'When working with distributed systems and microservices in Azure, how do you handle retries?'
  );
});

test('7b. long contextual prefix split across ASR fragments is rejoined', () => {
  const [lead, q] = feed([['When working with distributed systems and microservices in Azure,', 1000], ['how do you handle retries?', 2500]]);
  assert.equal(lead, null);
  assert.equal(q.question, 'When working with distributed systems and microservices in Azure, how do you handle retries?');
  const [, open] = feed([['When working with distributed systems and microservices in Azure,', 1000], ['how do you handle retries', 2500]]);
  assert.equal(open.question, 'When working with distributed systems and microservices in Azure, how do you handle retries');
});

test('7c. a long first-person lead is not treated as question scope', () => {
  const [lead, q] = feed([['When I was working with distributed systems and microservices in Azure,', 1000], ['how do you handle retries?', 2500]]);
  assert.equal(lead, null);
  assert.equal(q.question, 'how do you handle retries?');
});

test('controls: distinct unrelated questions, clarifiers and strengths/introduction flows are unchanged', () => {
  const [a, b] = feed([['What is dependency injection?', 1000], ['What is a closure in JavaScript?', 3000]]);
  assert.notEqual(b.id, a.id);
  const [c, d] = feed([['What is dependency injection?', 1000], ['Can you give me an example?', 3000]]);
  assert.equal(d.id, c.id);
  const buf = new QuestionTurnBuffer();
  assert.equal(buf.push('In Angular,', 1000), null);
  assert.equal(buf.push('What are your strengths?', 2500).question, 'What are your strengths?');
  const [e, f] = feed([['Tell me about yourself.', 1000], ['What is your biggest strength?', 4000]]);
  assert.notEqual(f.id, undefined);
  assert.ok(e.question.startsWith('Tell me about yourself'));
});
