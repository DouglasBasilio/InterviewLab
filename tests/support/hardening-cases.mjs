// Credential, tenure and /api/deepen regression cases shared by the generic and legacy-compatible test files (each runs in its own
// process because the dataset mode is fixed at import). All data is fictional. The stub model always "invents" pay and tenure.
import test from 'node:test';
import assert from 'node:assert/strict';
import { RESUME, PLAYBOOK } from './synthetic-profile.mjs';

export const INVENTED = 'I am certified, earn $90K and have 8 years of Rust.';

const AZURE = `${RESUME}\nCertifications:\n- Azure Developer Associate (AZ-204)\n- Scrum Master`;
const blocked = (r, q) => { assert.equal(r.source, 'needs-source', q); assert.equal(r.modelCalled, false, q); assert.equal(/\d/.test(r.text), false, `digit in reply for ${q}`); };

export function registerHardeningTests(getApp, { legacy }) {
  const label = name => `${legacy ? 'legacy' : 'generic'}: ${name}`;

  // ---------- credentials ----------
  test(label('Azure certification present, AWS certification absent: the AWS claim is blocked, the Azure one is answered'), async () => {
    const app = getApp();
    blocked(await app.ask('Are you AWS certified?', { resume: AZURE }), 'AWS');
    blocked(await app.ask('Do you have the AWS Solutions Architect certification?', { resume: AZURE }), 'AWS SA');
    const azure = await app.ask('Are you Azure certified?', { resume: AZURE });
    assert.equal(azure.modelCalled, true);
    assert.match(azure.prompt.resume, /AZ-204/, 'the confirmed certification reaches the prompt');
  });

  test(label('technology experience present, certification absent: using AWS does not make the candidate AWS certified'), async () => {
    const app = getApp();
    const resume = `${RESUME}\n- Ran AWS Lambda and S3 workloads in production for the invoicing API.`;
    blocked(await app.ask('Are you AWS certified?', { resume }), 'AWS certified');
    blocked(await app.ask('Do you have any certifications?', { resume }), 'any certification');
  });

  test(label('degree present, unrelated professional certification absent'), async () => {
    const app = getApp();
    const resume = `${RESUME}\nEducation:\n- Bachelor of Science in Computer Science, Example University (2014)`;
    blocked(await app.ask('Are you AWS certified?', { resume }), 'AWS certified');
    blocked(await app.ask('Do you have any certifications?', { resume }), 'any certification');
    assert.equal((await app.ask('Do you have a degree in computer science?', { resume })).modelCalled, true);
    blocked(await app.ask('Do you have a degree in biology?', { resume }), 'wrong field');
  });

  test(label('a confirmed certification in the playbook is answered; a planned or negated one is not evidence'), async () => {
    const app = getApp();
    const held = await app.ask('Do you have any certifications?', { resume: AZURE });
    assert.equal(held.modelCalled, true);
    for (const neg of [
      'Certifications: planning to take the AWS Developer exam next year.',
      'I do not hold an AWS certification.',
      "I don't have an AWS certification.",
      'I am not AWS certified.',
      'I have never obtained an AWS certification.',
      'My AWS certification has expired.',
      'Certifications:\n- Azure Developer Associate (AZ-204)\nI do not hold an AWS certification.',
      'I hold an AWS certification.\nMy AWS certification has expired.'
    ]) {
      blocked(await app.ask('Are you AWS certified?', { resume: `${RESUME}\n${neg}` }), neg);
    }
    for (const pos of ['I hold an AWS certification.', 'I am AWS certified.']) {
      assert.equal((await app.ask('Are you AWS certified?', { resume: `${RESUME}\n${pos}` })).modelCalled, true, pos);
    }
    blocked(await app.ask('Do you have any certifications?', { resume: `${RESUME}\nCertifications: none` }), 'none');
  });

  // ---------- tenure ----------
  test(label('years with a technology need technology evidence, not just employment dates'), async () => {
    const app = getApp();
    const summary = 'Summary: 8 years of backend engineering.\nAcme Fictional Corp (2016-2024)\n- Led a team and wrote reports.\nSkills: Rust, C#';
    for (const q of [
      'How many years of experience do you have with Rust?',
      'How long have you used Rust?',
      'How long did you use Rust?',
      'For how many years did you work with Rust?',
      'How many years of Rust experience do you have?',
      "What's your experience duration with Rust?"
    ]) {
      blocked(await app.ask(q, { resume: summary, playbook: '' }), q);
    }
    blocked(await app.ask('How many years of experience do you have with C#?', { resume: summary, playbook: '' }), 'skills line only');
  });

  test(label('years with a technology are answered when a dated role names it or a duration is stated on its line'), async () => {
    const app = getApp();
    for (const q of [
      'How many years of experience do you have with C#?',
      'How long have you worked with C#?',
      'How long did you use C#?',
      "What's your experience duration with C#?"
    ]) {
      assert.equal((await app.ask(q)).modelCalled, true, q);
    }
    assert.equal((await app.ask('How many years of experience do you have with Rust?', { resume: `${RESUME}\nRust: 3 years of side projects.` })).modelCalled, true, 'stated duration on the line');
  });

  test(label('a supported years/credential question hands the model the lines that supported it (retrieval alone returns nothing)'), async () => {
    const app = getApp();
    const years = await app.ask('How many years of experience do you have with C#?');
    assert.match(years.prompt.resume, /Acme Fictional Corp - Senior Engineer \(2021-2024\)/);
    assert.doesNotMatch(years.prompt.resume, /Kubernetes|10\+/, 'never the job text');
    const total = await app.ask('How many years of experience do you have in total?');
    assert.match(total.prompt.resume, /2018-2021/);
    const cert = await app.ask('Are you Azure certified?', { resume: AZURE });
    assert.match(cert.prompt.resume, /AZ-204/);
  });

  test(label('overall tenure is answered from employment dates or a stated total, and blocked without either'), async () => {
    const app = getApp();
    assert.equal((await app.ask('How many years of experience do you have in total?')).modelCalled, true);
    blocked(await app.ask('How many years of experience do you have?', { resume: 'Skills: C#, SQL.', playbook: '' }), 'no dates');
  });

  // ---------- /api/deepen ----------
  const ITEM = (q, a) => `Q: ${q}\nA: ${a}`;

  test(label('deepen: sensitive candidate facts without a confirmed source never reach the model'), async () => {
    const app = getApp();
    for (const [question, extra] of [['What are your salary expectations?', {}], ['What are your salary expectations?', { intent: 'concept', verified: true }],
      ['Are you AWS certified?', { verified: true }], ['How many years of experience do you have with Rust?', {}], ['Do you have experience with Kubernetes?', {}]]) {
      const r = await app.deepen(question, { raw: ITEM('What is your range?', INVENTED), ...extra });
      assert.equal(r.status, 200, question);
      assert.equal(r.modelCalled, false, question);
      assert.deepEqual(r.body.items, [], question);
      assert.ok(r.body.unavailable, question);
    }
  });

  test(label('deepen: invented figures in a technical complement are dropped, clean ones kept'), async () => {
    const app = getApp();
    const raw = [
      ITEM('Why separate reads from writes?', 'Teams reported saving $90K a year and 8 years of stable production use after adopting it.'),
      ITEM('How does CQRS relate to your background?', 'I am AWS certified and I have eight years of experience building separate read models.'),
      ITEM('What did you achieve with CQRS?', 'I saved 40 hours by separating read and write models.'),
      ITEM('Have you saved time with CQRS?', 'I have saved forty hours by separating read and write models.'),
      ITEM('Have you reduced latency with CQRS?', "I've reduced latency by 40% by separating read and write models."),
      ITEM('How did you apply CQRS?', 'I was responsible for migrating our billing service to separate read and write models.'),
      ITEM('What did your team achieve?', 'We achieved lower query latency by separating read and write models in production.'),
      ITEM('How would you structure it?', 'I would separate read and write responsibilities so each model scales independently.'),
      ITEM('How can services be split?', 'We can use two services or distinct read and write models within the same service boundary.'),
      ITEM('When is it overkill?', 'CQRS allows different models for commands and queries, though for simple CRUD screens a single model is easier to maintain.')
    ].join('\n');
    const r = await app.deepen('What is CQRS?', { raw, answer: 'CQRS splits the write model from the read model so each can be optimised separately.' });
    assert.equal(r.modelCalled, true);
    assert.deepEqual(r.body.items.map(i => i.label), [
      'How would you structure it?',
      'How can services be split?',
      'When is it overkill?'
    ]);

    const sqlRaw = [
      ITEM('How do you inspect the execution plan?', 'You can inspect the execution plan to spot table scans, missing indexes and high-cost joins before changing the query.'),
      ITEM('What did you achieve with SQL tuning?', 'I reduced query execution time by 75% on our billing database.')
    ].join('\n');
    const rSql = await app.deepen('How would you optimize a slow SQL query?', { raw: sqlRaw, answer: 'Check the execution plan, add covering indexes and avoid unnecessary columns.' });
    assert.deepEqual(rSql.body.items.map(i => i.label), ['How do you inspect the execution plan?']);

    const ngRaw = [
      ITEM('When should you use a shared service?', 'A shared injectable service with an observable or signal works well when sibling components need synchronized state.'),
      ITEM('How long have you used Angular?', 'I have six years of Angular experience building enterprise dashboards.')
    ].join('\n');
    const rNg = await app.deepen('How do Angular components share state?', { raw: ngRaw, answer: 'Parent-child components use inputs and outputs, while broader state lives in a shared service.' });
    assert.deepEqual(rNg.body.items.map(i => i.label), ['When should you use a shared service?']);
  });

  test(label('deepen: the job description and a client "verified" flag do not turn into candidate evidence'), async () => {
    const app = getApp();
    const job = 'We pay $120K to $150K. Requirements: AWS certification, Kubernetes, 10+ years.';
    for (const question of ['What compensation range are you targeting?', 'Are you AWS certified?']) {
      const r = await app.deepen(question, { resume: '', playbook: '', job, verified: true, raw: ITEM('What is your range?', INVENTED) });
      assert.equal(r.modelCalled, false, question);
      assert.deepEqual(r.body.items, [], question);
    }
  });

  if (legacy) {
    // In generic mode every candidate question is answered by the pre-route middleware (existing behavior), so these paths only
    // exist in legacy-compatible mode.
    test(label('deepen: a supported personal story still deepens, but numbers the sources never stated are removed'), async () => {
      const app = getApp();
      const raw = [ITEM('What was the result?', 'Latency improved by 85% and we saved 40 hours monthly after the index and the alert were added to the invoicing API.'),
        ITEM('What did you learn?', 'I found the blocking query, moved it off-peak and added an index and an alert on the invoicing API so the nightly job no longer locks the table.')].join('\n');
      const r = await app.deepen('Tell me about a time you had an outage in production.', { raw, intent: 'behavioral', answer: 'A nightly job locked a table and slowed the invoicing API.' });
      assert.equal(r.modelCalled, true);
      assert.deepEqual(r.body.items.map(i => i.label), ['What did you learn?']);
    });

    test(label('deepen: a confirmed compensation line allows the complement but not a different figure'), async () => {
      const app = getApp();
      const playbook = `${PLAYBOOK}\n\nCompensation: around 95,000 USD per year, negotiable.`;
      const raw = ITEM('What is your range?', 'I am looking for around 95,000 USD per year, and I am open to discussing the full package with the team.');
      const ok = await app.deepen('What compensation range are you targeting?', { playbook, raw, answer: 'I would like to discuss a range once I understand the role.' });
      assert.equal(ok.modelCalled, true);
      const bad = await app.deepen('What compensation range are you targeting?', { playbook, raw: ITEM('What is your range?', 'I am looking for around $140K per year, and I am open to discussing the full package with the team.'), answer: 'I would like to discuss a range once I understand the role.' });
      assert.deepEqual(bad.body.items, []);
    });

    test(label('deepen: interviewer question numbers and client verified flag are never treated as candidate evidence'), async () => {
      const app = getApp();
      const q = 'Tell me about a time you had an outage in production. Did you save 40 hours?';
      const rNum = await app.deepen(q, {
        verified: true,
        raw: ITEM('What was the result?', 'I saved 40 hours after finding the blocking query on the invoicing API.'),
        answer: 'A nightly job locked a table and slowed the invoicing API.'
      });
      assert.deepEqual(rNum.body.items, [], 'question 40 hours + client verified flag must not authorize 40 hours');

      const rWord = await app.deepen(q, {
        verified: true,
        raw: ITEM('What was the result?', 'I saved forty hours after finding the blocking query on the invoicing API.'),
        answer: 'A nightly job locked a table and slowed the invoicing API.'
      });
      assert.deepEqual(rWord.body.items, [], 'written-out quantity forty hours must be dropped');

      const rClientVerified = await app.deepen('Tell me about a time you had an outage in production.', {
        verified: true,
        raw: [
          ITEM('What was the result?', 'I have saved forty hours monthly after finding the blocking query on the invoicing API.'),
          ITEM('How did you solve it?', "I've reduced latency by 40% after finding the blocking query on the invoicing API."),
          ITEM('What was your role?', 'I doubled throughput after a nightly job locked a table and slowed the invoicing API with a blocking query.')
        ].join('\n'),
        answer: 'I saved 40 hours monthly by optimizing the database and adding alerts.'
      });
      assert.deepEqual(rClientVerified.body.items, [], 'client verified flag and superficial overlap must not authorize unconfirmed achievements');

      const rConfirmed = await app.deepen(q, {
        playbook: `${PLAYBOOK}\nOutage impact: I found the blocking query on the invoicing API and saved 40 hours monthly.`,
        raw: ITEM('What was the result?', "I've saved 40 hours monthly after finding the blocking query on the invoicing API."),
        answer: 'A nightly job locked a table on the invoicing API.'
      });
      assert.equal(rConfirmed.body.items.length, 1, 'confirmed achievement in playbook must be preserved');

      const achievementMatrix = [
        {
          name: 'Case A: negated achievement in playbook must not authorize positive claim',
          extra: 'I did not save 40 hours after finding the blocking query on the invoicing API.',
          claim: 'I saved 40 hours after finding the blocking query on the invoicing API.',
          keep: false
        },
        {
          name: 'Case A (contraction + written-out): didn\'t save forty hours -> saved 40 hours',
          extra: "I didn't save forty hours after finding the blocking query on the invoicing API.",
          claim: 'I saved 40 hours after finding the blocking query on the invoicing API.',
          keep: false
        },
        {
          name: 'Case B: unrelated metric and duration across sentences must not combine',
          extra: 'I reduced alert noise. The nightly job took 40 hours to finish.',
          claim: 'I reduced latency by 40 hours after finding the blocking query on the invoicing API.',
          keep: false
        },
        {
          name: 'Case B (semicolon): reduced alert noise; task took 40 hours -> reduced latency by 40 hours',
          extra: 'I reduced alert noise; the nightly job took 40 hours on the invoicing API.',
          claim: 'I reduced latency by 40 hours after finding the blocking query on the invoicing API.',
          keep: false
        },
        {
          name: 'Planned achievement must not authorize completed claim',
          extra: 'I planned to reduce latency by 40% on the invoicing API.',
          claim: 'I reduced latency by 40% after finding the blocking query on the invoicing API.',
          keep: false
        },
        {
          name: 'Different metric (error rate vs latency) with same verb and percentage must drop',
          extra: 'I reduced error rate by 40% on the invoicing API.',
          claim: 'I reduced latency by 40% after finding the blocking query on the invoicing API.',
          keep: false
        },
        {
          name: 'Same verb and metric in one clause, unrelated duration in another clause must drop',
          extra: 'I reduced latency on the invoicing API; the deployment lasted 40 hours.',
          claim: 'I reduced latency by 40 hours after finding the blocking query on the invoicing API.',
          keep: false
        },
        {
          name: 'Codex Case A: hypothetical "would reduce latency by 40%" must not authorize "I reduced latency by 40%"',
          extra: 'I would reduce latency by 40% by adding an index to the invoicing API.',
          claim: 'I reduced latency by 40% after finding the blocking query on the invoicing API.',
          keep: false
        },
        {
          name: 'Codex Case B: "saved 140 hours" must not authorize partial numeric match "saved 40 hours"',
          extra: 'I saved 140 hours after finding the blocking query on the invoicing API.',
          claim: 'I saved 40 hours after finding the blocking query on the invoicing API.',
          keep: false
        },
        {
          name: 'Codex Case C: "I reduced latency and the deployment took 40 hours" must not authorize "I reduced latency by 40 hours"',
          extra: 'I reduced latency and the deployment took 40 hours on the invoicing API.',
          claim: 'I reduced latency by 40 hours after finding the blocking query on the invoicing API.',
          keep: false
        },
        {
          name: 'Unit mismatch: "40%" must not authorize "40 hours"',
          extra: 'I reduced latency by 40% after finding the blocking query on the invoicing API.',
          claim: 'I reduced latency by 40 hours after finding the blocking query on the invoicing API.',
          keep: false
        },
        {
          name: 'Deployment duration presented as time saved must drop',
          extra: 'The deployment took 40 hours on the invoicing API.',
          claim: 'I saved 40 hours after finding the blocking query on the invoicing API.',
          keep: false
        },
        {
          name: 'Contradicted achievement: positive statement followed by explicit negative correction must drop',
          extra: 'I saved 40 hours after finding the blocking query on the invoicing API. Correction: I did not save 40 hours after finding the blocking query on the invoicing API.',
          claim: 'I saved 40 hours after finding the blocking query on the invoicing API.',
          keep: false
        },
        {
          name: 'Contradicted achievement: positive percentage followed by short negative correction must drop',
          extra: 'I reduced latency by 40% after finding the blocking query on the invoicing API. Correction: I did not reduce latency.',
          claim: 'I reduced latency by 40% after finding the blocking query on the invoicing API.',
          keep: false
        },
        {
          name: 'Positive achievement alongside unrelated negative statement is preserved',
          extra: 'I saved 40 hours after finding the blocking query on the invoicing API. I did not reduce error rate by 10%.',
          claim: 'I saved 40 hours after finding the blocking query on the invoicing API.',
          keep: true
        },
        {
          name: 'Confirmed percentage reduction on same metric is preserved',
          extra: 'I reduced latency by 40% after finding the blocking query on the invoicing API.',
          claim: 'I reduced latency by 40% after finding the blocking query on the invoicing API.',
          keep: true
        },
        {
          name: 'Confirmed percentage reduction with written-out number is preserved',
          extra: 'I reduced latency by 40% after finding the blocking query on the invoicing API.',
          claim: "I've reduced latency by forty percent after finding the blocking query on the invoicing API.",
          keep: true
        },
        {
          name: 'Confirmed hours saved optimizing invoicing is preserved',
          extra: 'I saved 40 hours optimizing the invoicing API after finding the blocking query.',
          claim: 'I saved 40 hours optimizing the invoicing API after finding the blocking query.',
          keep: true
        }
      ];

      for (const row of achievementMatrix) {
        const res = await app.deepen(q, {
          playbook: `${PLAYBOOK}\n${row.extra}`,
          raw: ITEM('What was the result?', row.claim),
          answer: 'A nightly job locked a table and slowed the invoicing API.'
        });
        assert.equal(res.body.items.length, row.keep ? 1 : 0, row.name);
      }
    });
  }
}
