// Unit tests for the pure grounding/guardrail rules. No server, no model, no dataset: fictional text only.
import './support/force-generic.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { isUnclearQuestion, sensitiveFactTopic, factSupported, technologyGap, factGapAnswer, yearsSubject, UNCLEAR_REPLY } from '../server/candidate-facts.mjs';
import { classifyQuestion, retrieveContext } from '../server/context.mjs';
import { isTechnicalApproach } from '../server/technical-intent.mjs';
import { isCandidateRequest, hasCandidateEvidence } from '../server/generic-candidate.mjs';
import { unverifiedDetails, experienceGap, storyUngrounded, topicTerms } from '../server/interview.mjs';
import { unsupportedImpact, unsupportedQuantities, hasPersonalClaim } from '../shared/deepen.mjs';
import { QuestionTurnBuffer } from '../shared/turns.mjs';
import { createQuestionGate } from '../shared/question.mjs';
import { isFreshAudio } from '../shared/speech.mjs';
import { isBenefitFollowUp, isImprovementFollowUp, isContextualFollowUp, isStoryFollowUp, isCompatibleAntecedent, resolveFollowUpAntecedent, needsAntecedentClarification } from '../shared/followup.mjs';
import { questionTopic } from '../shared/clarifiers.mjs';
import { RESUME, PLAYBOOK, JOB } from './support/synthetic-profile.mjs';

test('unclear input: only hesitation sounds, articles and discourse markers', () => {
  for (const q of ['the the uh', 'um, uh', 'uh... you know', 'Um. Uh. Like, so...', 'hmm', 'I mean, uh', '...', 'ok so um']) assert.equal(isUnclearQuestion(q), true, q);
  for (const q of ['CQRS?', 'Why?', 'What is DI?', 'And you?', 'How so?', 'Salary?', 'C#?', 'um, what is CQRS']) assert.equal(isUnclearQuestion(q), false, q);
  assert.match(UNCLEAR_REPLY, /^Question unclear/);
});

test('classification: sensitive salary questions are never misclassified as "concept", and still route to candidate fact checks', () => {
  assert.equal(classifyQuestion('What are your salary expectations?'), 'general');
  assert.equal(classifyQuestion('What salary are you looking for?'), 'general');
  assert.equal(classifyQuestion('Tell me about yourself.'), 'intro');
  assert.equal(classifyQuestion('Why do you want this role?'), 'motivation');
  assert.equal(classifyQuestion('Tell me about a time you had an outage.'), 'behavioral');
  assert.equal(classifyQuestion('Do you have experience with Azure DevOps?'), 'experience');
  assert.equal(classifyQuestion('Write a function to reverse a linked list'), 'coding');
  assert.equal(isCandidateRequest({ question: 'What are your salary expectations?', mode: 'interview', history: [] }), true);
  assert.equal(isCandidateRequest({ question: 'What is dependency injection?', mode: 'interview', history: [] }), false);
  assert.equal(isCandidateRequest({ question: 'What are your salary expectations?', mode: 'meeting', history: [] }), false);
});

test('sensitive topics: candidate attributes match, technical lookalikes do not', () => {
  const yes = { compensation: ['What are your salary expectations?', 'What compensation range are you targeting?', 'How much do you expect to earn?', 'What is your hourly rate?', 'What is your desired pay?', 'Are you flexible on salary?'],
    years: ['How many years of experience do you have with C#?', 'How long have you been working with .NET?', 'How many years have you used SQL Server?'],
    credential: ['Do you have any certifications?', 'Are you AWS certified?', 'What is your degree?', 'Do you have a degree in computer science?'],
    history: ['What was your job title at Acme?', 'Where do you currently work?', 'Who is your current employer?', 'When did you join Acme?'] };
  for (const [topic, list] of Object.entries(yes)) for (const q of list) assert.equal(sensitiveFactTopic(q), topic, q);
  for (const q of ['How do you find the second highest salary in a SQL table?', 'What is rate limiting?', 'How does a degree of parallelism setting work?',
    'What is dependency injection?', 'How would you design a pay-per-use billing service?', 'Explain certificate pinning.', 'What is the time complexity of quicksort?', 'Tell me about yourself.']) {
    assert.equal(sensitiveFactTopic(q), null, q);
  }
});

test('fact support comes only from the supplied candidate text', () => {
  assert.equal(factSupported('compensation', 'q', RESUME + PLAYBOOK), false);
  assert.equal(factSupported('compensation', 'q', `${PLAYBOOK}\nSalary expectation: 95,000 USD, negotiable.`), true);
  assert.equal(factSupported('compensation', 'q', `${PLAYBOOK}\nI value a good salary.`), false, 'a salary word without a figure or stance is not a confirmed expectation');
  assert.equal(factSupported('years', 'q', RESUME), true, 'date ranges on the resume support tenure');
  assert.equal(factSupported('years', 'q', 'Skills: C#, SQL.'), false);
  assert.equal(factSupported('credential', 'Are you AWS certified?', RESUME), false);
  assert.equal(factSupported('credential', 'Are you AWS certified?', `${RESUME}\nAWS Certified Developer (2022)`), true);
  assert.equal(factSupported('history', 'What was your job title at Acme Fictional Corp?', RESUME, RESUME), true);
  assert.equal(factSupported('history', 'What was your job title at Globex Imaginary Inc?', RESUME, RESUME), false);
  // The vacancy text is NOT a source: passing only the job gives no support for any topic.
  for (const topic of ['compensation', 'years', 'credential']) assert.equal(factSupported(topic, 'Are you AWS certified?', ''), false, topic);
  assert.equal(/\d/.test(factGapAnswer('compensation')), false, 'the safe compensation reply states no figure');
});

test('technology gap: a named technology absent from candidate text is reported; the job text is not evidence', () => {
  assert.deepEqual(technologyGap('Tell me about a time you led a migration to microservices.', RESUME + PLAYBOOK), ['microservices']);
  assert.deepEqual(technologyGap('Do you have experience with Kubernetes?', RESUME + PLAYBOOK), ['Kubernetes']);
  assert.deepEqual(technologyGap('Do you have experience with Azure DevOps?', RESUME + PLAYBOOK), []);
  assert.deepEqual(technologyGap('Do you have experience with Kubernetes?', `${RESUME}\nKubernetes: studied, never used in production.`), ['Kubernetes'], 'study notes are not use');
  assert.equal(JOB.includes('Kubernetes'), true, 'fixture sanity: the job text does name it');
  assert.deepEqual(technologyGap('Do you have experience with Kubernetes?', `${RESUME}\n${PLAYBOOK}`), ['Kubernetes']);
});

test('unverified details: money with K/M suffix, currency and "N years" are flagged unless the sources contain them', () => {
  const answer = 'My target is $70K to $90K, around R$ 8.000 monthly, and I have 8 years of C# and 12 years of SQL.';
  const flags = unverifiedDetails(answer, RESUME, 'What are your salary expectations?');
  for (const expected of ['$70K', '$90K', '8 years']) assert.ok(flags.includes(expected), `${expected} missing from ${JSON.stringify(flags)}`);
  assert.deepEqual(unverifiedDetails('I have 8 years of C# experience.', `${RESUME}\nI have 8 years of C# experience.`, '').filter(f => /year/.test(f)), []);
  assert.equal(unverifiedDetails('I have 8 years of C# experience.', `${RESUME}\nI have 18 years of C# experience.`, '').includes('8 years'), true, '18 years must not authorize 8 years');
  assert.equal(unverifiedDetails('My target is 40K.', `${RESUME}\nMy target is 140K.`, '').includes('40K'), true, '140K must not authorize 40K');
  assert.deepEqual(unverifiedDetails('I improved latency by 12 teams.', 'x', 'q').includes('12 teams'), false);
});

test('story and experience gaps (existing guards) still behave', () => {
  assert.equal(experienceGap('Do you have experience with Kubernetes?', RESUME), 'Kubernetes');
  assert.equal(experienceGap('Do you have experience with Azure DevOps?', RESUME), null);
  assert.equal(storyUngrounded('Tell me about a time you handled a data breach.', PLAYBOOK), true);
  assert.equal(storyUngrounded('Tell me about a time you had an outage.', PLAYBOOK), false);
});

test('evidence: a fact is found without a heading; job text alone is never evidence; no-subject questions need playbook material', () => {
  const base = { resume: RESUME, playbook: PLAYBOOK, job: JOB };
  assert.equal(hasCandidateEvidence({ ...base, question: 'Tell me about a time you had an outage in production.' }), true);
  assert.equal(hasCandidateEvidence({ ...base, question: 'Do you have experience with Azure DevOps?' }), true);
  assert.equal(hasCandidateEvidence({ ...base, question: 'Do you have experience with Kubernetes?' }), false);
  assert.equal(hasCandidateEvidence({ ...base, question: 'Are you AWS certified?' }), false);
  assert.equal(hasCandidateEvidence({ ...base, question: 'What are your salary expectations?' }), false);
  assert.equal(hasCandidateEvidence({ ...base, question: 'Why do you want this role?' }), false);
  assert.equal(hasCandidateEvidence({ ...base, resume: '', playbook: '', question: 'Do you have experience with Kubernetes?' }), false);
  assert.equal(hasCandidateEvidence({ ...base, playbook: `${PLAYBOOK}\n\nWhy this role: I enjoy building reliable invoicing APIs.`, question: 'Why do you want this role?' }), true);
});

test('retrieval budgets: total, per-source and relevance limits hold; a dominant vacancy chunk does not hide a relevant fact', () => {
  const filler = Array.from({ length: 60 }, (_, i) => `Project ${i}: maintained component ${i} for the billing platform and wrote release notes number ${i}.`).join('\n\n');
  const big = retrieveContext({ question: 'Tell me about a time you had an outage in production.', resume: filler, job: JOB, playbook: `${PLAYBOOK}\n\n${filler}` });
  assert.ok(big.chars <= 1500, `default budget exceeded: ${big.chars}`);
  assert.ok(big.playbook.length <= 1100 + 2 && big.resume.length <= 650 + 2, 'per-intent caps hold');
  assert.match(big.playbook, /nightly job locked a table/, 'the matching story is kept over 60 near-identical filler paragraphs');
  assert.equal(retrieveContext({ question: 'x', resume: filler, job: filler, playbook: filler }, { maxChars: 300 }).chars <= 300, true, 'custom budget is respected');
  const withJob = retrieveContext({ question: 'Why do you want this role?', resume: RESUME, job: JOB, playbook: `${PLAYBOOK}\n\nWhy this role: I enjoy building reliable invoicing APIs.` });
  assert.match(withJob.playbook, /reliable invoicing/, 'a candidate fact survives a boosted vacancy chunk');
  assert.equal(retrieveContext({ question: 'Tell me about a time you had an outage.', resume: '', job: JOB, playbook: '' }).playbook, '');
});

test('credentials: a named certification needs a credential line that names it; related evidence does not transfer', () => {
  const ok = (q, text) => factSupported('credential', q, text);
  const azure = `${RESUME}\nCertifications:\n- Azure Developer Associate (AZ-204)`;
  assert.equal(ok('Are you Azure certified?', azure), true);
  assert.equal(ok('Are you AWS certified?', azure), false, 'Azure certification does not authorize AWS');
  assert.equal(ok('Do you have any certifications?', azure), true);
  assert.equal(ok('Are you AWS certified?', `${RESUME}\nRan AWS Lambda workloads in production.`), false, 'using AWS is not being certified');
  assert.equal(ok('Do you have any certifications?', `${RESUME}\nRan AWS Lambda workloads in production.`), false);
  const degree = `${RESUME}\nEducation:\n- Bachelor of Science in Computer Science, Example University`;
  assert.equal(ok('Are you AWS certified?', degree), false, 'a degree is not a professional certification');
  assert.equal(ok('Do you have a degree in computer science?', degree), true);
  assert.equal(ok('Do you have a degree in biology?', degree), false);
  assert.equal(ok('Do you have a degree?', azure), false, 'a certification is not a degree');
  assert.equal(ok('Are you AWS certified?', `${RESUME}\nAWS Certified Developer (2022)`), true);
  assert.equal(ok('Are you AWS certified?', `${RESUME}\nCertifications: planning to take the AWS exam.`), false);
  assert.equal(ok('Do you have any certifications?', `${RESUME}\nCertifications: none`), false);
  assert.equal(ok('Are you Google Cloud certified?', `${RESUME}\nGCP Professional Cloud Developer certification`), false, 'only a listed alias counts: "GCP" is not in the question');
  assert.equal(ok('Are you GCP certified?', `${RESUME}\nGoogle Cloud Professional Developer certification`), true, 'known alias');

  // B1: section termination, negations, and conversational AWS cert questions
  const azureBeforeSkills = 'Certifications:\nAzure Developer Associate (AZ-204)\nSkills: AWS, C#';
  assert.equal(ok('Are you AWS certified?', azureBeforeSkills), false, 'Skills section must terminate Certifications section');
  assert.equal(ok('Are you Azure certified?', azureBeforeSkills), true);
  assert.equal(ok('Are you AWS certified?', 'AWS certification: not held.'), false, 'explicitly not held');
  assert.equal(ok('Are you AWS certified?', 'No AWS certification.'), false, 'explicit negation');
  assert.equal(ok('Are you AWS certified?', 'Certifications:\n- AWS Solutions Architect (expired)'), false, 'expired');
  assert.equal(ok('Are you AWS certified?', 'Certifications:\n- AWS Developer Associate (pending)'), false, 'pending');
  assert.equal(ok('Are you AWS certified?', 'Certifications:\n- AWS Developer Associate (unconfirmed)'), false, 'unconfirmed');
  const awsMulti = 'Certifications:\n- Azure Developer Associate (AZ-204)\n- AWS Certified Solutions Architect - Associate\nSkills: Rust, C#';
  assert.equal(ok('Can you tell me which AWS certifications you hold?', awsMulti), true);
  assert.equal(ok('Which AWS certifications do you hold?', awsMulti), true);
  assert.equal(sensitiveFactTopic('Which AWS certifications do you hold?'), 'credential');

  // B1 matrix: grammatical negations, contractions, expiration, and contradictory evidence
  for (const negativeText of [
    'I do not hold an AWS certification.',
    "I don't have an AWS certification.",
    'I am not AWS certified.',
    "I'm not AWS certified.",
    'I have never obtained an AWS certification.',
    "I've never earned an AWS certificate.",
    'My AWS certification has expired.',
    'Certifications:\n- Azure Developer Associate (AZ-204)\nI do not hold an AWS certification.',
    'I hold an AWS certification.\nMy AWS certification has expired.',
    'I am AWS certified.\nI do not hold an AWS certification.'
  ]) {
    assert.equal(ok('Are you AWS certified?', negativeText), false, `must reject AWS for: ${negativeText}`);
  }
  assert.equal(ok('Are you Azure certified?', 'Certifications:\n- Azure Developer Associate (AZ-204)\nI do not hold an AWS certification.'), true);
  for (const positiveText of ['I hold an AWS certification.', 'I am AWS certified.', "I'm AWS certified."]) {
    assert.equal(ok('Are you AWS certified?', positiveText), true, `must accept AWS for: ${positiveText}`);
  }
});

test('tenure: employment dates support overall years, never years with a specific technology', () => {
  const years = (q, text) => factSupported('years', q, text);
  assert.deepEqual(yearsSubject('How many years of experience do you have with C#?'), ['c#']);
  assert.deepEqual(yearsSubject('How long have you been working with .NET?'), ['net']);
  assert.deepEqual(yearsSubject('How many years of experience do you have in software development?'), []);
  assert.deepEqual(yearsSubject('How many years of experience do you have?'), []);
  assert.equal(years('How many years of experience do you have?', RESUME), true, 'employment ranges support overall tenure');
  assert.equal(years('How many years of experience do you have?', 'Skills: C#.'), false);
  assert.equal(years('How many years of experience do you have with C#?', RESUME), true, 'a dated role that names C#');
  assert.equal(years('How many years of experience do you have with Angular?', RESUME), true);
  assert.equal(years('How long have you been working with .NET?', RESUME), false, '.NET only appears in the skills list');
  const summary = 'Summary: 8 years of backend engineering.\nAcme (2016-2024)\n- Led a team.\nSkills: Rust';
  assert.equal(years('How many years of experience do you have with Rust?', summary), false, 'general tenure is not Rust tenure');
  assert.equal(years('How many years of experience do you have with Rust?', `${summary}\nRust: 3 years of side projects.`), true, 'a duration stated on the technology line');
  assert.equal(years('How many years of experience do you have with Rust?', 'Acme (2020-2022)\nWorked on Rust services.\nBeta (2022-2024)\nManaged people.'), true);
  assert.equal(years('How many years of experience do you have with C#?', 'Acme (2020-2022)\nManaged people.\nBeta (2022-2024)\nWrote C# daily.'), true);
  assert.equal(years('How many years of experience do you have with Go?', 'Acme (2020-2022)\nManaged people.\nBeta (2022-2024)\nWrote C# daily.'), false);

  // B2: equivalent technology-specific tenure formulations
  const acmeCSharp = 'Acme Fictional Corp (2018-2024)\nBuilt C# APIs.\nSkills: Rust, Azure, Kubernetes';
  for (const q of [
    'How many years of experience do you have with Rust?',
    'How long have you used Rust?',
    'How long did you use Rust?',
    'For how many years did you work with Rust?',
    'How many years of Rust experience do you have?',
    "What's your experience duration with Rust?"
  ]) {
    assert.equal(sensitiveFactTopic(q), 'years', `topic for: ${q}`);
    assert.deepEqual(yearsSubject(q), ['rust'], `subject for: ${q}`);
    assert.equal(years(q, acmeCSharp), false, `support for: ${q}`);
  }
  for (const q of [
    'How many years of C# experience do you have?',
    'How many years of experience with C# do you have?',
    'How long have you worked with C#?',
    'How long did you use C#?',
    "What's your experience duration with C#?"
  ]) {
    assert.equal(sensitiveFactTopic(q), 'years', `topic for: ${q}`);
    assert.deepEqual(yearsSubject(q), ['c#'], `subject for: ${q}`);
    assert.equal(years(q, acmeCSharp), true, `support for: ${q}`);
  }
  for (const q of [
    'How many years of experience do you have?',
    'For how many years have you worked in software development?',
    "What's your total experience duration?"
  ]) {
    assert.equal(sensitiveFactTopic(q), 'years', `topic for: ${q}`);
    assert.deepEqual(yearsSubject(q), [], `overall subject for: ${q}`);
    assert.equal(years(q, acmeCSharp), true, `overall support for: ${q}`);
  }
  assert.equal(years('How many years of Azure experience do you have?', acmeCSharp), false);
  assert.equal(years('How long have you used Azure?', acmeCSharp), false);
  assert.equal(years('How many years of Kubernetes experience do you have?', acmeCSharp), false);
  assert.equal(years('How many years of Kubernetes experience do you have?', 'Beta Corp (2020-2024)\nOperated k8s clusters.'), true);
});

test('B3 achievement grounding matrix: polarity, metric binding, and clause-level evidence', () => {
  const validPersonalClaim = (claim, evidence) => !unsupportedQuantities(claim, evidence).length && !unsupportedImpact(claim, evidence);
  const rows = [
    ['I did not save 40 hours', 'I saved 40 hours', false],
    ['I reduced alert noise; task took 40 hours', 'I reduced latency by 40 hours', false],
    ['I reduced latency by 40%', 'I reduced latency by 40%', true],
    ['I saved 40 hours optimizing invoicing', 'I saved 40 hours optimizing invoicing', true],
    ['I planned to reduce latency by 40%', 'I reduced latency by 40%', false],
    ['I reduced error rate by 40%', 'I reduced latency by 40%', false],
    ['I reduced latency; deployment lasted 40 hours', 'I reduced latency by 40 hours', false],
    ['I would reduce latency by 40% by adding an index to the invoicing API.', 'I reduced latency by 40% after finding the blocking query on the invoicing API.', false],
    ['I saved 140 hours after finding the blocking query on the invoicing API.', 'I saved 40 hours after finding the blocking query on the invoicing API.', false],
    ['I reduced latency and the deployment took 40 hours on the invoicing API.', 'I reduced latency by 40 hours after finding the blocking query on the invoicing API.', false],
    ['I reduced latency by 40% on the invoicing API.', 'I reduced latency by 40 hours on the invoicing API.', false],
    ['The deployment took 40 hours on the invoicing API.', 'I saved 40 hours on the invoicing API.', false],
    ['I saved 40 hours after finding the blocking query on the invoicing API. Correction: I did not save 40 hours after finding the blocking query on the invoicing API.', 'I saved 40 hours after finding the blocking query on the invoicing API.', false],
    ['I reduced latency by 40% on the invoicing API. Correction: I did not reduce latency.', 'I reduced latency by 40% after finding the blocking query on the invoicing API.', false],
    ['I saved 40 hours after finding the blocking query on the invoicing API. I did not reduce error rate by 10%.', 'I saved 40 hours after finding the blocking query on the invoicing API.', true],
    ['A nightly job locked a table and slowed the invoicing API.', 'I doubled throughput', false],
    ['I found the blocking query, moved it off-peak and added an index.', 'I found the blocking query and added an index.', true]
  ];
  for (const [evidence, claim, expected] of rows) {
    assert.equal(validPersonalClaim(claim, evidence), expected, `${evidence} => ${claim}`);
  }
  assert.equal(hasPersonalClaim('CQRS allows different models for commands and queries.'), false);
  assert.equal(hasPersonalClaim('I would separate read and write responsibilities.'), false);
  assert.equal(hasPersonalClaim('We can use two services.'), false);
});

test('QuestionTurnBuffer: declarative strengths/weaknesses preamble preserved across segments and pauses without joining unrelated questions', () => {
  // 1. Strengths preamble + benefit question in one segment
  const single = new QuestionTurnBuffer();
  const oneSeg = single.push('During your preparation for this interview, I guess you thought about what you do the best. How do you think our company would benefit from them?', 1000);
  assert.equal(oneSeg.question, 'What are your biggest strengths? How do you think our company would benefit from them?');
  assert.equal(oneSeg.waiting, false);

  // 2. Same conversation split across two segments with a pause
  const split = new QuestionTurnBuffer();
  assert.equal(split.push('During your preparation for this interview, I guess you thought about what you do the best.', 1000), null);
  const twoSeg = split.push('How do you think our company would benefit from them?', 5500);
  assert.equal(twoSeg.question, 'What are your biggest strengths? How do you think our company would benefit from them?');

  // 3. Unrelated previous education question before the strengths preamble must NOT be joined
  const afterEdu = new QuestionTurnBuffer();
  const edu = afterEdu.push('What have you studied at university?', 1000);
  assert.equal(edu.question, 'What have you studied at university?');
  assert.equal(afterEdu.push('During your preparation for this interview, I guess you thought about what you do the best.', 2500), null);
  const benefitAfterEdu = afterEdu.push('How do you think our company would benefit from them?', 5000);
  assert.equal(benefitAfterEdu.question, 'What are your biggest strengths? How do you think our company would benefit from them?');
  assert.notEqual(benefitAfterEdu.id, edu.id, 'must start a new turn rather than appending to the education question');

  // 4. Weaknesses preamble followed by improvement question across two segments
  const weakSplit = new QuestionTurnBuffer();
  assert.equal(weakSplit.push('Now let us talk about your development areas and biggest weaknesses.', 1000), null);
  const imp = weakSplit.push('What have you done to improve them?', 6000);
  assert.equal(imp.question, 'What are your biggest weaknesses? What have you done to improve them?');

  // 5. Expired preamble (> openGapMs pause) does not leak into a later follow-up
  const expired = new QuestionTurnBuffer();
  assert.equal(expired.push('During your preparation for this interview, I guess you thought about what you do the best.', 1000), null);
  const late = expired.push('How do you think our company would benefit from them?', 20000);
  assert.equal(late.question, 'How do you think our company would benefit from them?');

  // 6. Explicit new questions or technical questions after a preamble remain independent
  const explicit = new QuestionTurnBuffer();
  assert.equal(explicit.push('During your preparation for this interview, I guess you thought about what you do the best.', 1000), null);
  const tech = explicit.push('What is dependency injection in C#?', 3500);
  assert.equal(tech.question, 'What is dependency injection in C#?');
  const nextBenefit = explicit.push('How do you think our company would benefit from them?', 15000);
  assert.equal(nextBenefit.question, 'How do you think our company would benefit from them?');

  // 7. Two distinct technical questions separated by normal gap are not joined
  const techBuf = new QuestionTurnBuffer();
  const t1 = techBuf.push('What is dependency injection?', 1000);
  const t2 = techBuf.push('How does garbage collection work in .NET?', 9500);
  assert.equal(t2.question, 'How does garbage collection work in .NET?');
  assert.notEqual(t2.id, t1.id);
});

test('Antecedent compatibility, duplicate question gate, and stale audio guard', () => {
  assert.equal(questionTopic('During your preparation for this interview, I guess you thought about what you do the best.'), 'strengths');
  assert.equal(questionTopic('I guess you thought about your development areas.'), 'weaknesses');
  assert.equal(isBenefitFollowUp('How do you think our company would benefit from them?'), true);
  assert.equal(isImprovementFollowUp('What have you done to improve them?'), true);

  // Semantic compatibility checks
  const eduTurn = { question: 'What is your educational background?', answer: 'Computer Science degree.', intent: 'education_choice' };
  const strengthTurn = { question: 'What are your strengths?', answer: 'I keep changes small.', intent: 'strengths' };
  const weakTurn = { question: 'What are your weaknesses?', answer: 'I double-check edge cases.', intent: 'weaknesses' };
  const techTurn = { question: 'What is CQRS?', answer: 'CQRS separates reads and writes.', intent: 'cqrs' };
  assert.equal(isCompatibleAntecedent('How do you think our company would benefit from them?', eduTurn), false);
  assert.equal(isCompatibleAntecedent('How do you think our company would benefit from them?', strengthTurn), true);
  assert.equal(isCompatibleAntecedent('What have you done to improve them?', eduTurn), false);
  assert.equal(isCompatibleAntecedent('What have you done to improve them?', strengthTurn), false);
  assert.equal(isCompatibleAntecedent('What have you done to improve them?', weakTurn), true);
  assert.equal(isCompatibleAntecedent('Can you explain that better?', techTurn), true);

  // M-02 & L-12-01 regression: empty-answer, guarded, clarification, unclear, or STAR-scaffold turns must never be treated as valid answered antecedents
  for (const invalidTurn of [
    null,
    undefined,
    { question: '', answer: 'Some answer', intent: 'cqrs' },
    { question: 'What is CQRS?', answer: '', intent: 'cqrs' },
    { question: 'What is CQRS?', answer: '   ', intent: 'cqrs' },
    { question: 'What are your strengths?', answer: '', intent: 'strengths' },
    { question: 'What are your weaknesses?', answer: '   ', intent: 'weaknesses' },
    { question: 'What is CQRS?', answer: 'Answered', intent: 'cqrs', kind: 'guarded' },
    { question: 'Tell me about a challenge.', answer: 'One example I can share is [your real example].', intent: 'behavioral' },
    { question: 'Can you explain that better?', answer: 'Could you clarify which previous point you mean?', intent: 'clarification' },
    { question: 'Poderia explicar melhor?', answer: 'Poderia esclarecer a qual ponto anterior você se refere?', intent: 'clarification' },
    { question: 'the the uh', answer: 'Question unclear — please listen again.', intent: 'unclear' },
    { question: 'Tell me about a data breach.', answer: 'Candidate facts have not been confirmed for this question. Add a verified profile or playbook before answering.', intent: 'candidate_information' },
    { question: 'Do you have experience with Kubernetes?', answer: 'Confirme sua experiência com Kubernetes em Ajustes antes de gerar uma resposta pessoal. Essa informação não foi encontrada no CV/Playbook; isso não confirma falta de experiência.', intent: 'experience' },
    { question: 'What are your salary expectations?', answer: 'I would like to understand the full scope of the role first.\n(Nenhuma expectativa salarial confirmada no CV/Playbook.)', intent: 'concept' }
  ]) {
    assert.equal(isCompatibleAntecedent('Can you explain that better?', invalidTurn), false, `must reject invalid turn for general follow-up: ${JSON.stringify(invalidTurn)}`);
    assert.equal(isCompatibleAntecedent('When would you use it?', invalidTurn), false);
    assert.equal(isCompatibleAntecedent('Can you give me an example?', invalidTurn), false);
    assert.equal(isCompatibleAntecedent('How do you think our company would benefit from them?', invalidTurn), false);
    assert.equal(isCompatibleAntecedent('What have you done to improve them?', invalidTurn), false);
  }

  // M-12-01: Personal vs conceptual architecture classification
  assert.equal(isTechnicalApproach('Explain Clean Architecture.'), true);
  assert.equal(classifyQuestion('Explain Clean Architecture.'), 'concept');
  assert.equal(isCandidateRequest({ question: 'Explain Clean Architecture.', mode: 'interview', history: [] }), false);
  assert.equal(isTechnicalApproach('Explain your architecture.'), false);
  assert.equal(classifyQuestion('Explain your architecture.'), 'experience');
  assert.equal(isCandidateRequest({ question: 'Explain your architecture.', mode: 'interview', history: [] }), true);
  assert.equal(isTechnicalApproach('Describe the architecture of your current project.'), false);
  assert.equal(isCandidateRequest({ question: 'Describe the architecture of your current project.', mode: 'interview', history: [] }), true);

  // M-12-02: Technical acronyms preserved in topicTerms & generic-subject personal questions require direct evidence
  for (const [q, expected] of [
    ['What is CQRS? Can you give me an example from your current project?', ['cqrs']],
    ['Tell me about a time you used REST and gRPC.', ['rest', 'grpc']],
    ['Describe how you applied SOLID, LINQ and ACID.', ['solid', 'linq', 'acid']]
  ]) {
    assert.deepEqual(topicTerms(q), expected, q);
  }
  assert.equal(hasCandidateEvidence({ question: 'Describe your project.', resume: RESUME, job: JOB, playbook: PLAYBOOK }), false, 'Outage story must not satisfy Describe your project');
  assert.equal(hasCandidateEvidence({ question: 'Describe your project.', resume: RESUME, job: JOB, playbook: `${PLAYBOOK}\n\nCurrent project: Built the invoicing API in C# and SQL Server.` }), true);
  assert.equal(hasCandidateEvidence({ question: 'What is CQRS? Can you give me an example from your current project?', resume: RESUME, job: JOB, playbook: PLAYBOOK }), false, 'Outage story without CQRS must not satisfy CQRS project example');
  assert.equal(hasCandidateEvidence({ question: 'What is CQRS? Can you give me an example from your current project?', resume: RESUME, job: JOB, playbook: `${PLAYBOOK}\n\nCurrent project: Applied CQRS to separate invoice writes from reporting queries.` }), true);

  // M-12-03: Concept-classified follow-ups inherit personal request check when following a personal turn
  const personalHistory = [{ question: 'Tell me about a time you handled a data breach.', answer: 'We isolated the service.', intent: 'behavioral' }];
  for (const q of ['When would you use it?', 'Why is that?', 'What are the pros and cons of it?']) {
    assert.equal(isCandidateRequest({ question: q, mode: 'interview', history: personalHistory }), true, `personal antecedent must route ${q} through candidate check`);
    assert.equal(isCandidateRequest({ question: q, mode: 'interview', history: [techTurn] }), false, `technical antecedent must keep ${q} on conceptual path`);
  }

  // L-12-02: Multi-turn topic retention across consecutive pronoun follow-ups
  const chained = resolveFollowUpAntecedent('When would you use it?', [
    techTurn,
    { question: 'Can you explain that better?', answer: 'Commands mutate state while queries read projections.', intent: 'concept' }
  ]);
  assert.equal(chained.question, 'What is CQRS? Can you explain that better?');

  // Contextual and story follow-up classification
  assert.equal(isContextualFollowUp('Can you explain that better?'), true);
  assert.equal(isContextualFollowUp('When would you use it?'), true);
  assert.equal(isContextualFollowUp('Can you give me an example?'), true);
  assert.equal(isStoryFollowUp('What was your role in it?'), true);
  assert.equal(isStoryFollowUp('How did you solve that?'), true);
  assert.equal(isStoryFollowUp('Why did you choose this approach?'), true);

  // Contextual guard classification: pronoun follow-ups require antecedent, open-ended "Why?" / "Can you give an example?" stay allowed
  assert.equal(needsAntecedentClarification('How do you think our company would benefit from them?'), true);
  assert.equal(needsAntecedentClarification('What have you done to improve them?'), true);
  assert.equal(needsAntecedentClarification('Can you explain that better?'), true);
  assert.equal(needsAntecedentClarification('When would you use it?'), true);
  assert.equal(needsAntecedentClarification('What was your role in it?'), true);
  assert.equal(needsAntecedentClarification('How did you solve that?'), true);
  assert.equal(needsAntecedentClarification('Why did you choose this approach?'), true);
  assert.equal(needsAntecedentClarification('Why?'), false);
  assert.equal(needsAntecedentClarification('Can you give an example?'), false);

  // Duplicate question gate and stale audio
  const gate = createQuestionGate({ ttlMs: 120_000, threshold: 0.75 });
  assert.equal(gate.accept('What are your biggest strengths? How do you think our company would benefit from them?', 1000), true);
  assert.equal(gate.accept('What are your biggest strengths? How do you think our company would benefit from them?', 5000), false, 'duplicate compound question rejected');
  assert.equal(gate.accept('What is dependency injection?', 6000), true);
  assert.equal(isFreshAudio(1000, 10000, 15000), true);
  assert.equal(isFreshAudio(1000, 20000, 15000), false, 'stale audio rejected');
});
