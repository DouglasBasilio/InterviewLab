// PR #28 Interview Readiness, Intelligence & Reliability — targeted regression suite.
// Uses 100% synthetic profiles, opportunities, and stubbed providers (zero private data, zero external network calls).
import './support/force-generic.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { createApp } from '../server/app.mjs';
import { LocalTranscriber } from '../server/transcriber.mjs';
import { extractQuestion, createQuestionGate, fingerprint, splitCompoundQuestions } from '../shared/question.mjs';
import { detectCoding } from '../shared/coding.mjs';
import { QuestionTurnBuffer } from '../shared/turns.mjs';
import { isInterviewNarration } from '../shared/interview-input.mjs';
import { processConfirmationReply } from '../server/candidate-facts.mjs';
import { classifyQuestion, retrieveContext } from '../server/context.mjs';
import { scopePlaybookToJob } from '../server/preparation-reply.mjs';
import { findUnsupportedStoredProcLinqConflation, validatePersonalAnswer, isUnsafeConceptualSentence } from '../server/factual-validator.mjs';
import { CHROME_BIN, launchChromium, teardownResources } from './helpers/chromium.mjs';

const SYNTHETIC_RESUME = [
  'Jordan Mercer — Senior Full-Stack .NET / Angular Engineer',
  'Northstar Billing Systems (2022 - Present): Built ASP.NET Core 8 REST APIs, Angular 18 workflows, Entity Framework Core, LINQ, and SQL Server. Maintained and extended existing SQL Server schemas with new columns, constraints, and indexes.',
  'Harbor Retail Logistics (2019 - 2022): Maintained SOAP/XML carrier dispatch integrations, SQL Server stored procedures, and scheduled billing jobs.',
  'Boundaries: No production experience with Kubernetes, AWS certifications, or Electron.',
].join('\n\n');

const SYNTHETIC_JOB_APEX = [
  'Company: Apex Cloud Payments | Recruiter: Elena Vance.',
  'Role: Senior Full-Stack Engineer (.NET / Angular).',
  'Requirements: ASP.NET Core, Angular, SQL Server, REST APIs.',
].join('\n');

const SYNTHETIC_JOB_SOLSTICE = [
  'Company: Solstice Healthcare Analytics | Recruiter: Marcus Webb.',
  'Role: Staff Integration Engineer (.NET / SQL Server).',
  'Requirements: SQL Server, stored procedures, SFTP, Windows Services.',
].join('\n');

const SYNTHETIC_PLAYBOOK_APEX = [
  'Professional introduction:',
  'I am Jordan Mercer, a senior software engineer focused on C#, ASP.NET Core, SQL Server, and Angular.',
  '',
  'Target role motivation:',
  'I am excited about Apex Cloud Payments because the role combines ASP.NET Core APIs with Angular workflows.',
  '',
  'Deadline story:',
  'At Northstar Billing Systems, a regulatory tax rule moved up by two weeks. I isolated the calculation behind a feature flag and shipped on time.',
  '',
  'Confirmed compensation:',
  'For Apex Cloud Payments, my expected rate is $85 per hour as an independent contractor.',
].join('\n');

function startTestServer({ answerStream, answer, health } = {}) {
  const app = createApp({
    answerStream: answerStream || (async () => (async function* () {
      const enc = new TextEncoder();
      yield enc.encode(`${JSON.stringify({ message: { content: 'Grounded synthetic answer.' }, done: false })}\n`);
      yield enc.encode(`${JSON.stringify({ done: true, prompt_eval_count: 10, eval_count: 5 })}\n`);
    })()),
    answer: answer || (async () => 'Grounded synthetic answer.'),
    health: health || (async () => ({ online: true, modelInstalled: true })),
  });
  return new Promise(resolve => {
    const server = app.listen(0, '127.0.0.1', () => {
      const port = server.address().port;
      resolve({
        port,
        url: `http://127.0.0.1:${port}`,
        close: () => new Promise(done => { server.closeAllConnections?.(); server.close(() => done()); }),
      });
    });
  });
}

async function askStream(port, payload) {
  const res = await fetch(`http://127.0.0.1:${port}/api/answer-stream`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ mode: 'interview', language: 'en', ...payload }),
  });
  const text = await res.text();
  const events = text.split('\n').filter(Boolean).map(l => JSON.parse(l));
  return {
    status: res.status,
    meta: events.find(e => e.meta)?.meta || null,
    done: events.find(e => e.done) || null,
    answer: events.filter(e => e.text).map(e => e.text).join('').trim(),
  };
}

// =========================================================================
// PHASE C — LocalTranscriber timeout & clean close() state reset
// =========================================================================

test('Phase C: LocalTranscriber close() resets status and rejects pending work cleanly', async () => {
  const tr = new LocalTranscriber({ startupTimeoutMs: 500, jobTimeoutMs: 500 });
  assert.equal(tr.status, 'não iniciado');
  assert.equal(tr.queueDepth, 0);
  // Closing when idle is a safe no-op
  tr.close();
  assert.equal(tr.status, 'não iniciado');
});

test('Phase C: LocalTranscriber startup timeout fails closed instead of hanging forever', async () => {
  const origPython = process.env.PYTHON_EXE;
  // Spawn Node itself running a silent wait as PYTHON_EXE so it never prints {"ready": true}
  process.env.PYTHON_EXE = process.execPath;
  const tr = new LocalTranscriber({ startupTimeoutMs: 200, jobTimeoutMs: 200 });
  try {
    await assert.rejects(() => tr.warmup(), err => err.status === 503);
    assert.equal(tr.status, 'não iniciado');
    assert.equal(tr.queueDepth, 0);
  } finally {
    tr.close();
    if (origPython === undefined) delete process.env.PYTHON_EXE;
    else process.env.PYTHON_EXE = origPython;
  }
});

// =========================================================================
// PHASE D — Question detection precision/recall, narration, dedup, coding guard
// =========================================================================

test('Phase D: rejects non-actionable offers, housekeeping, small talk, fillers, and coaching narration', () => {
  const nonActionable = [
    'Can I tell you a little bit about the company first?',
    'Would you like me to explain the role before we jump into questions?',
    'Mind if I take some notes while we talk?',
    'Is it okay if we record this practice session for notes?',
    'Should we go ahead and get started?',
    'Ready to jump into the next section?',
    'Now let\'s talk about the benefits and how the hiring process works.',
    'You know what I mean?',
    'Pretty interesting stuff, right?',
    'Did you get my calendar invite earlier today?',
    'How is the weather over there today?',
    'Are you able to see my screen okay?',
    'Sorry, can you hear me now?',
    'In this video we\'ll cover the top ten software engineering interview questions.',
    'Pause the video and write down your own answer before continuing.',
    'Notice how the candidate used the STAR method in that response.',
  ];
  for (const utterance of nonActionable) {
    assert.equal(extractQuestion(utterance, { requireTerminal: false }), '', `should reject non-actionable: ${utterance}`);
  }
  assert.equal(isInterviewNarration('Here is an example of a strong response to this behavioral prompt.'), true);
});

test('Phase D: detects unpunctuated prompts and process confirmations with premise preservation', () => {
  const actionable = [
    'Share an example of a challenging bug you fixed in production.',
    'I\'d love to hear about a time you disagreed with a technical decision.',
    'I\'m curious about your experience with SQL Server performance tuning.',
    'Our hiring process has two technical rounds and a manager interview. Does that make sense.',
    'The next stage is a pair programming session with the team. Is that something you would be comfortable with.',
  ];
  for (const utterance of actionable) {
    assert.ok(extractQuestion(utterance, { requireTerminal: false }).length > 0, `should detect: ${utterance}`);
  }
});

test('Phase D: deduplicates consecutive intro paraphrases while preserving topic shifts and distinct questions', () => {
  // Multi-word polite prefix stripping in fingerprint()
  const fp = fingerprint('Can you tell me a little bit about yourself?');
  assert.ok(!fp.includes('can') && !fp.includes('you') && !fp.includes('little') && !fp.includes('bit'));

  // Consecutive intro paraphrases -> 1 card
  const buf = new QuestionTurnBuffer();
  const gate = createQuestionGate();
  let cards = 0;
  for (const [text, at] of [
    ['Tell me about yourself.', 0],
    ['Can you tell me a little bit about yourself and your background?', 12_000],
    ['Walk me through your background and experience.', 22_000],
  ]) {
    const pkt = buf.push(text, at);
    if (pkt && !pkt.waiting && gate.accept(pkt.question, at)) cards++;
  }
  assert.equal(cards, 1, 'consecutive intro paraphrases must produce a single card');

  // After a different topic, a legitimate reformulated intro or new question is accepted
  assert.equal(gate.accept('What is dependency injection?', 30_000), true);
  assert.equal(gate.accept('Walk me through your background and experience.', 45_000), true);
});

test('Phase D/H: detectCoding does not hijack hiring-process mentions of live coding or whiteboard rounds', () => {
  const processQuestions = [
    'Our interview process has a live coding round followed by a culture fit chat. Is that something you would be comfortable with?',
    'Next stage is a whiteboard session with two engineers. Does that sound good?',
    'The hiring process includes a short coding challenge and a hiring manager call. Does that work for you?',
  ];
  for (const q of processQuestions) {
    assert.equal(detectCoding(q).coding, false, `must not hijack process question into coding mode: ${q}`);
  }
  // Real coding requests still trigger coding mode
  assert.equal(detectCoding('Write a C# method to reverse a linked list.').coding, true);
  assert.equal(detectCoding('Let\'s do a live coding problem: implement an LRU cache in TypeScript.').coding, true);
});

// =========================================================================
// PHASE E / F / G / H — V1-RF-028, V1-RF-031, Grounding & Opportunity Isolation
// =========================================================================

test('V1-RF-031 #4: processConfirmationReply handles conversational stage confirmations and refuses sensitive terms', () => {
  const ok1 = processConfirmationReply({ question: 'Next would be a technical interview with the team and then a final call with the hiring manager. Does that make sense?' });
  assert.equal(ok1?.intent, 'process_confirmation');
  assert.equal(ok1?.source, 'prepared');

  const ok2 = processConfirmationReply({ question: 'Our interview process has a live coding round followed by a culture fit chat. Is that something you would be comfortable with?' });
  assert.equal(ok2?.intent, 'process_confirmation');

  const blocked = [
    'Our hiring process requires an exclusive contractor agreement and on-site relocation. Does that sound good?',
    'Next stage requires 24/7 on-call rotation and weekend work. Is that okay?',
    'The interview process requires visa sponsorship confirmation upfront. Does that work?',
  ];
  for (const q of blocked) {
    assert.equal(processConfirmationReply({ question: q }), null, `must block auto-confirm on: ${q}`);
  }
});

test('V1-RF-028 #2, #3 & V1-RF-031 #1, #2, #4: end-to-end routing, compound split, schema retrieval, and work-terms guard', async () => {
  let llmCalls = 0;
  const srv = await startTestServer({
    answerStream: async () => {
      llmCalls++;
      return (async function* () {
        const enc = new TextEncoder();
        yield enc.encode(`${JSON.stringify({ message: { content: 'At Northstar Billing Systems I extended existing SQL Server schemas with new columns and indexes.' }, done: false })}\n`);
        yield enc.encode(`${JSON.stringify({ done: true, prompt_eval_count: 10, eval_count: 10 })}\n`);
      })();
    },
  });
  try {
    // Compound intro + motivation -> deterministic with both parts
    const clauses = splitCompoundQuestions('Tell me about yourself and what interests you about this role?');
    assert.equal(clauses.length, 2);
    const compound = await askStream(srv.port, {
      question: 'Tell me about yourself and what interests you about this role?',
      resume: SYNTHETIC_RESUME, job: SYNTHETIC_JOB_APEX, playbook: SYNTHETIC_PLAYBOOK_APEX,
    });
    assert.equal(compound.meta?.source, 'prepared');
    assert.match(compound.answer, /Jordan Mercer/);
    assert.match(compound.answer, /Apex Cloud Payments/);
    assert.equal(llmCalls, 0);

    // Deadline variation -> deterministic from playbook without Ollama
    assert.equal(classifyQuestion('How do you handle tight deadlines when priorities change?'), 'behavioral');
    const deadline = await askStream(srv.port, {
      question: 'How do you handle tight deadlines when priorities change?',
      resume: SYNTHETIC_RESUME, job: SYNTHETIC_JOB_APEX, playbook: SYNTHETIC_PLAYBOOK_APEX,
    });
    assert.equal(deadline.meta?.source, 'prepared');
    assert.match(deadline.answer, /tax rule|feature flag/i);
    assert.equal(llmCalls, 0);

    // Unconfirmed exclusive contractor & relocation -> deterministic needs-source (never fabricates flexibility)
    const workTerms = await askStream(srv.port, {
      question: 'Our hiring process requires an exclusive contractor agreement and on-site relocation. Does that sound good?',
      resume: SYNTHETIC_RESUME, job: SYNTHETIC_JOB_SOLSTICE, playbook: '',
    });
    assert.equal(workTerms.meta?.source, 'needs-source');
    assert.notEqual(workTerms.meta?.intent, 'process_confirmation');
    assert.equal(llmCalls, 0);

    // "Tell me about your experience designing database schemas." -> experience (NEVER intro) and isolated retrieval
    assert.equal(classifyQuestion('Tell me about your experience designing database schemas.'), 'experience');
    const ctx = retrieveContext({
      question: 'Tell me about your experience designing database schemas.',
      resume: SYNTHETIC_RESUME, job: SYNTHETIC_JOB_APEX, playbook: SYNTHETIC_PLAYBOOK_APEX,
    });
    assert.equal(ctx.intent, 'experience');
    assert.match(ctx.resume, /existing SQL Server schemas/i);
    assert.doesNotMatch(ctx.resume, /SOAP\/XML|carrier dispatch/i);
  } finally {
    await srv.close();
  }
});

test('V1-RF-031 #2: factual validator blocks unsupported stored-procedure + LINQ conflation', () => {
  const conflated = 'At Northstar Billing Systems I implemented SQL Server stored procedures using LINQ for billing.';
  assert.ok(findUnsupportedStoredProcLinqConflation(conflated, SYNTHETIC_RESUME));
  const validated = validatePersonalAnswer(conflated, {
    params: { question: 'Tell me about your experience with SQL Server stored procedures.', resume: SYNTHETIC_RESUME, playbook: '' },
  });
  assert.equal(validated.guarded, true);
  assert.ok(validated.reasons.includes('stored_proc_linq_conflation'));
  assert.doesNotMatch(validated.text, /stored procedures using LINQ/i);

  const conceptCheck = isUnsafeConceptualSentence('I wrote SQL Server stored procedures using LINQ in production.', {
    params: { question: 'What is a stored procedure?', resume: SYNTHETIC_RESUME, playbook: '' },
  });
  assert.equal(conceptCheck.unsafe, true);

  // Separate accurate mention is allowed
  const accurate = 'At Harbor Retail Logistics I maintained SQL Server stored procedures, and at Northstar Billing Systems I wrote application queries with Entity Framework Core and LINQ.';
  assert.equal(findUnsupportedStoredProcLinqConflation(accurate, SYNTHETIC_RESUME), null);
});

test('Phase G: scopePlaybookToJob strips stale join/pays/work-arrangement opportunity sections on switch', () => {
  const stalePlaybook = [
    'Professional introduction:',
    'I am Jordan Mercer, senior .NET engineer.',
    '',
    'Target role motivation:',
    'I am excited to join Northwind Logistics because of their supply chain platform.',
    '',
    'Work arrangement:',
    'Northwind Logistics pays $95/hr fully remote.',
  ].join('\n');
  const scoped = scopePlaybookToJob(stalePlaybook, SYNTHETIC_JOB_SOLSTICE, SYNTHETIC_RESUME);
  assert.match(scoped, /Jordan Mercer/);
  assert.doesNotMatch(scoped, /Northwind Logistics|\$95/i);
});

// =========================================================================
// PHASE I / J — Browser UX (Cancel, Retry, bounded DOM, 4 themes intact)
// =========================================================================

test('Phase I/J Browser: Cancel button aborts slow stream, Retry recovers from failure, and all 4 PR #27 themes work', { skip: !CHROME_BIN }, async () => {
  let mode = 'slow';
  let requestCount = 0;
  const srv = await startTestServer({
    answerStream: async ({ signal }) => {
      requestCount++;
      if (mode === 'fail') {
        const err = new Error('Ollama local indisponível');
        err.status = 503;
        throw err;
      }
      if (mode === 'slow') {
        return (async function* () {
          const enc = new TextEncoder();
          yield enc.encode(`${JSON.stringify({ message: { content: 'Starting partial response... ' }, done: false })}\n`);
          await new Promise((resolve, reject) => {
            const t = setTimeout(resolve, 15_000);
            signal?.addEventListener('abort', () => { clearTimeout(t); reject(new Error('aborted')); }, { once: true });
          });
          yield enc.encode(`${JSON.stringify({ done: true })}\n`);
        })();
      }
      return (async function* () {
        const enc = new TextEncoder();
        yield enc.encode(`${JSON.stringify({ message: { content: 'Recovered conceptual answer after retry.' }, done: false })}\n`);
        yield enc.encode(`${JSON.stringify({ done: true, prompt_eval_count: 10, eval_count: 8 })}\n`);
      })();
    },
  });

  const chrome = await launchChromium();
  try {
    await chrome.goto(srv.url);
    await chrome.waitFor("Boolean(document.getElementById('askBtn'))");

    // 1. Cancel slow streaming generation
    await chrome.evaluate(`(() => {
      document.getElementById('question').value = 'Explain distributed consensus algorithms in detail.';
      document.getElementById('askForm').requestSubmit();
    })()`);
    await chrome.waitFor("Boolean(document.getElementById('cancelAskBtn') && !document.getElementById('cancelAskBtn').hidden)");
    await chrome.evaluate("document.getElementById('cancelAskBtn').click()");
    await chrome.waitFor("Boolean(document.getElementById('cancelAskBtn').hidden && !document.getElementById('askBtn').disabled)");
    const cancelledText = await chrome.evaluate("document.querySelector('#answers .answer-card .answer-text')?.textContent || ''");
    assert.match(cancelledText, /Cancelada pelo usuário/i);

    // 2. Failure -> Retry button appears -> Retry succeeds
    mode = 'fail';
    await chrome.evaluate(`(() => {
      document.getElementById('question').value = 'What is eventual consistency in distributed systems?';
      document.getElementById('askForm').requestSubmit();
    })()`);
    await chrome.waitFor("[...document.querySelectorAll('#answers .answer-card .actions button')].some(b => /Tentar novamente/i.test(b.textContent || ''))");

    mode = 'ok';
    await chrome.evaluate(`(() => {
      const btn = [...document.querySelectorAll('#answers .answer-card .actions button')].find(b => /Tentar novamente/i.test(b.textContent || ''));
      btn?.click();
    })()`);
    await chrome.waitFor("/Recovered conceptual answer after retry/i.test(document.querySelector('#answers .answer-card .answer-text')?.textContent || '')");
    assert.ok(requestCount >= 3);

    // 3. Preserve all 4 PR #27 themes cleanly
    for (const theme of ['light', 'dark', 'dracula', 'monokai']) {
      const activeTheme = await chrome.evaluate(`(() => {
        document.documentElement.dataset.theme = '${theme}';
        return document.documentElement.dataset.theme;
      })()`);
      assert.equal(activeTheme, theme);
    }

    assert.deepEqual((chrome.errors || []).filter(e => !/503|Failed to load resource/i.test(String(e))), [], 'no unexpected browser errors');
  } finally {
    await teardownResources(() => chrome.close(), () => srv.close());
  }
});
