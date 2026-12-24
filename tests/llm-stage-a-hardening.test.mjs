// Stage A hardening tests: M1 (bounded cancellation/cleanup), L1 (streaming bounds, backpressure, terminal states),
// L2/L7 (strict metadata privacy & usage.jsonl env config), L3 (enforced fail-closed cloud privacy boundary),
// L4/L5 (provider-independent errors & capabilities).
import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import os from 'node:os';
import path from 'node:path';
import { mkdtempSync, readFileSync, writeFileSync, utimesSync, existsSync, rmSync } from 'node:fs';
import {
  LLM_ERROR_CATEGORIES,
  LlmProviderError,
  collectEvents,
  createAbortError,
  isAbortError,
} from '../server/llm/provider.mjs';
import { parseOllamaNdjsonStream } from '../server/llm/ollama.mjs';
import { pipeEvents, writeNdjsonWithBackpressure } from '../server/llm/transport.mjs';
import {
  buildUsageRecord,
  containsSecretLikeValue,
  createUsageLogger,
  defaultUsageLogPath,
  safeIsoTimestamp,
  safeModelId,
  serializeSafeUsageLine,
} from '../server/llm/usage.mjs';
import {
  CLOUD_CONSENT_DISCLOSURE,
  buildMinimalCloudMessages,
  evaluateCloudPolicy,
  inspectCloudMessages,
} from '../server/llm/privacy.mjs';
import { createConceptualStreamGuard } from '../server/factual-validator.mjs';
import { classify as classifyHttpError } from '../server/errors.mjs';

const sleep = ms => new Promise(r => setTimeout(r, ms));

function createMockRes({ backpressure = false } = {}) {
  const res = new EventEmitter();
  res.writes = [];
  res.destroyed = false;
  res.writableEnded = false;
  res.writableFinished = false;
  res.write = chunk => {
    res.writes.push(chunk);
    return !backpressure;
  };
  return res;
}

// -----------------------------------------------------------------------------
// M1: Adversarial cancellation & bounded resource cleanup
// -----------------------------------------------------------------------------
test('M1: pipeEvents and collectEvents terminate promptly when provider ignores AbortSignal, stalls, or hangs iterator.return()', async () => {
  const unhandled = [];
  const onUnhandled = reason => unhandled.push(reason);
  process.on('unhandledRejection', onUnhandled);
  try {
    // 1. Provider ignores AbortSignal and never resolves iterator.next(), and iterator.return() hangs forever
    const ac1 = new AbortController();
    const res1 = createMockRes();
    const hangingIterable = {
      [Symbol.asyncIterator]() {
        let count = 0;
        return {
          next() {
            count++;
            if (count === 1) return Promise.resolve({ done: false, value: { type: 'text', text: 'Part 1. ' } });
            return new Promise(() => {}); // ignores AbortSignal completely
          },
          return() {
            return new Promise(() => {}); // hangs forever on cleanup
          },
        };
      },
    };
    const t0 = performance.now();
    setTimeout(() => ac1.abort(), 25);
    await assert.rejects(
      () => pipeEvents(hangingIterable, { res: res1, signal: ac1.signal, cleanupTimeoutMs: 40, provider: 'stub-local', model: 'm1' }),
      err => isAbortError(err),
    );
    const elapsed1 = performance.now() - t0;
    assert.ok(elapsed1 < 350, `expected bounded prompt termination, took ${elapsed1.toFixed(1)}ms`);
    assert.equal(res1.writes.length, 1, 'no writes may occur after abort');

    // 2. Provider rejects late after abort and throws in iterator.return() -> zero unhandled rejections
    const ac2 = new AbortController();
    let rejectPending;
    const lateRejectIterable = {
      [Symbol.asyncIterator]() {
        return {
          next() {
            return new Promise((_, reject) => { rejectPending = reject; });
          },
          return() {
            return Promise.reject(new Error('upstream cleanup crash'));
          },
        };
      },
    };
    setTimeout(() => {
      ac2.abort();
      setTimeout(() => rejectPending?.(new Error('late provider failure after abort')), 10);
    }, 15);
    await assert.rejects(
      () => collectEvents(lateRejectIterable, { signal: ac2.signal, cleanupTimeoutMs: 40, provider: 'stub-local', model: 'm1' }),
      err => isAbortError(err),
    );
    await sleep(40);
    assert.equal(unhandled.length, 0, `unexpected unhandled rejections: ${unhandled.map(String).join(', ')}`);

    // 3. Provider never returns first event -> firstEventTimeoutMs fires cleanly
    const neverFirst = {
      [Symbol.asyncIterator]() {
        return {
          next() { return new Promise(() => {}); },
          return() { return Promise.resolve({ done: true, value: undefined }); },
        };
      },
    };
    await assert.rejects(
      () => pipeEvents(neverFirst, { res: createMockRes(), firstEventTimeoutMs: 35, totalTimeoutMs: 500, cleanupTimeoutMs: 30 }),
      err => err instanceof LlmProviderError && err.category === LLM_ERROR_CATEGORIES.TIMEOUT,
    );

    // 4. Provider stalls mid-stream -> totalTimeoutMs fires cleanly
    const stallMid = {
      [Symbol.asyncIterator]() {
        let i = 0;
        return {
          next() {
            i++;
            if (i === 1) return Promise.resolve({ done: false, value: { type: 'text', text: 'Start.' } });
            return new Promise(() => {});
          },
          return() { return Promise.resolve({ done: true, value: undefined }); },
        };
      },
    };
    await assert.rejects(
      () => pipeEvents(stallMid, { res: createMockRes(), firstEventTimeoutMs: 200, totalTimeoutMs: 50, cleanupTimeoutMs: 30 }),
      err => err instanceof LlmProviderError && err.category === LLM_ERROR_CATEGORIES.TIMEOUT,
    );

    // 5. Provider continues trying to emit after client disconnect -> zero writes after res.destroyed
    const resClosed = createMockRes();
    let stepCalls = 0;
    const noisyProvider = {
      [Symbol.asyncIterator]() {
        return {
          async next() {
            stepCalls++;
            if (stepCalls === 1) return { done: false, value: { type: 'text', text: 'First.' } };
            resClosed.destroyed = true;
            return { done: false, value: { type: 'text', text: 'Should never be written.' } };
          },
          return() { return Promise.resolve({ done: true, value: undefined }); },
        };
      },
    };
    await assert.rejects(
      () => pipeEvents(noisyProvider, { res: resClosed, provider: 'stub-local' }),
      err => isAbortError(err),
    );
    assert.equal(resClosed.writes.length, 1);
    assert.doesNotMatch(resClosed.writes.join(''), /Should never be written/);
  } finally {
    process.off('unhandledRejection', onUnhandled);
  }
});

// -----------------------------------------------------------------------------
// L1: Bounded streaming, backpressure, memory limits, and terminal-state semantics
// -----------------------------------------------------------------------------
test('L1: parser limits, output caps, buffered personal caps, conceptual pending cap, backpressure, and terminal states', async () => {
  // 1. Oversized NDJSON line in parseOllamaNdjsonStream rejected without leaking raw payload
  const secretRawPayload = `OVERSIZED_SENTINEL_${'A'.repeat(2048)}`;
  const hugeLineBody = {
    [Symbol.asyncIterator]() {
      let sent = false;
      return {
        async next() {
          if (sent) return { done: true, value: undefined };
          sent = true;
          return { done: false, value: `${JSON.stringify({ message: { content: secretRawPayload } })}\n` };
        },
        return() { return Promise.resolve({ done: true, value: undefined }); },
      };
    },
  };
  await assert.rejects(async () => {
    for await (const _ of parseOllamaNdjsonStream(hugeLineBody, { maxLineBytes: 512, maxBufferBytes: 4096 })) {
      // consume
    }
  }, err => {
    assert.ok(err instanceof LlmProviderError);
    assert.equal(err.category, LLM_ERROR_CATEGORIES.LIMIT_EXCEEDED);
    assert.equal(err.message.includes('OVERSIZED_SENTINEL'), false, 'raw payload must never leak into error message');
    return true;
  });

  // 2. Oversized buffer without newline rejected cleanly
  const noNewlineBody = {
    async *[Symbol.asyncIterator]() {
      yield 'x'.repeat(600);
      yield 'y'.repeat(600);
    },
  };
  await assert.rejects(async () => {
    for await (const _ of parseOllamaNdjsonStream(noNewlineBody, { maxBufferBytes: 1024 })) {
      // consume
    }
  }, err => err instanceof LlmProviderError && err.category === LLM_ERROR_CATEGORIES.LIMIT_EXCEEDED);

  // 3. Adversarial large-response output cap in pipeEvents & collectEvents (memory stays bounded)
  const memBefore = process.memoryUsage().heapUsed;
  const bigStream = async function* () {
    for (let i = 0; i < 500; i++) {
      yield { type: 'text', text: 'chunk-0123456789-'.repeat(20) }; // 340 chars * 500 = 170k chars
    }
    yield { type: 'done', finishReason: 'stop' };
  };
  await assert.rejects(
    () => pipeEvents(bigStream(), { res: null, maxOutputChars: 8_000, provider: 'stub-local' }),
    err => err instanceof LlmProviderError && err.category === LLM_ERROR_CATEGORIES.LIMIT_EXCEEDED,
  );
  await assert.rejects(
    () => collectEvents(bigStream(), { maxOutputChars: 8_000, provider: 'stub-local' }),
    err => err instanceof LlmProviderError && err.category === LLM_ERROR_CATEGORIES.LIMIT_EXCEEDED,
  );
  const memDeltaMb = (process.memoryUsage().heapUsed - memBefore) / (1024 * 1024);
  assert.ok(memDeltaMb < 64, `memory growth should stay tightly bounded, observed ${memDeltaMb.toFixed(2)} MiB`);

  // 4. Event count cap
  const manyEvents = async function* () {
    for (let i = 0; i < 20; i++) yield { type: 'text', text: 'a' };
    yield { type: 'done', finishReason: 'stop' };
  };
  await assert.rejects(
    () => pipeEvents(manyEvents(), { res: createMockRes(), maxEvents: 5 }),
    err => err instanceof LlmProviderError && err.category === LLM_ERROR_CATEGORIES.LIMIT_EXCEEDED,
  );

  // 5. Conceptual guard bounds unpunctuated pending buffer while preserving Markdown/Unicode and blocking unsafe claims
  const guard = createConceptualStreamGuard({
    maxPendingChars: 120,
    params: { question: 'Explain Raft consensus.', resume: '', playbook: '' },
  });
  const unpunctuatedSafe = 'Raft elects a leader using randomized timeouts and heartbeats to replicate log entries safely across distributed nodes in a cluster with quorum votes and term numbers';
  const emittedDuringPush = guard.push(unpunctuatedSafe);
  assert.ok(emittedDuringPush.length >= 1, 'unpunctuated conceptual stream exceeding maxPendingChars must flush safely');
  const flushedSafe = guard.flush();
  assert.equal([...emittedDuringPush, ...flushedSafe.emit].join(''), unpunctuatedSafe);

  const guardUnsafe = createConceptualStreamGuard({
    maxPendingChars: 120,
    params: { question: 'Explain Kubernetes.', resume: 'Skills: C#.', playbook: '' },
  });
  const unsafeEmitted = [
    ...guardUnsafe.push('Pods schedule containers on nodes and I deployed Kubernetes clusters at FakeCorp in production with 500 nodes across regions without punctuation'),
    ...guardUnsafe.flush().emit,
  ];
  assert.doesNotMatch(unsafeEmitted.join(''), /FakeCorp|deployed Kubernetes/);

  // 6. Downstream backpressure: pauses on write()===false and resumes on drain
  const bpRes = createMockRes({ backpressure: true });
  let drained = false;
  const writePromise = writeNdjsonWithBackpressure(bpRes, { text: 'hello' }, { drainTimeoutMs: 500 });
  setTimeout(() => { drained = true; bpRes.emit('drain'); }, 20);
  await writePromise;
  assert.equal(drained, true);
  assert.equal(bpRes.writes.length, 1);

  // 7. Backpressure respects abort, disconnect, and timeout
  const bpAbort = createMockRes({ backpressure: true });
  const acBp = new AbortController();
  setTimeout(() => acBp.abort(), 15);
  await assert.rejects(
    () => writeNdjsonWithBackpressure(bpAbort, { text: 'slow' }, { signal: acBp.signal, drainTimeoutMs: 500 }),
    err => isAbortError(err),
  );

  const bpClose = createMockRes({ backpressure: true });
  setTimeout(() => bpClose.emit('close'), 15);
  await assert.rejects(
    () => writeNdjsonWithBackpressure(bpClose, { text: 'slow' }, { drainTimeoutMs: 500 }),
    err => isAbortError(err),
  );

  const bpTimeout = createMockRes({ backpressure: true });
  await assert.rejects(
    () => writeNdjsonWithBackpressure(bpTimeout, { text: 'slow' }, { drainTimeoutMs: 25 }),
    err => err instanceof LlmProviderError && err.category === LLM_ERROR_CATEGORIES.TIMEOUT,
  );

  // 8. Strict terminal-state semantics: duplicate done, text after done, invalid event, empty response, missing done
  await assert.rejects(() => pipeEvents((async function* () {
    yield { type: 'text', text: 'Ok.' };
    yield { type: 'done', finishReason: 'stop' };
    yield { type: 'done', finishReason: 'stop' };
  })(), { res: createMockRes() }), err => err instanceof LlmProviderError && err.category === LLM_ERROR_CATEGORIES.INVALID_SEQUENCE);

  await assert.rejects(() => pipeEvents((async function* () {
    yield { type: 'text', text: 'Ok.' };
    yield { type: 'done', finishReason: 'stop' };
    yield { type: 'text', text: 'Trailing.' };
  })(), { res: createMockRes() }), err => err instanceof LlmProviderError && err.category === LLM_ERROR_CATEGORIES.INVALID_SEQUENCE);

  await assert.rejects(() => pipeEvents((async function* () {
    yield { type: 'unknown_ev', text: 'bad' };
  })(), { res: createMockRes() }), err => err instanceof LlmProviderError && err.category === LLM_ERROR_CATEGORIES.MALFORMED_RESPONSE);

  await assert.rejects(() => pipeEvents((async function* () {
    yield { type: 'text', text: '   ' };
    yield { type: 'done', finishReason: 'stop' };
  })(), { res: createMockRes() }), err => err instanceof LlmProviderError && err.category === LLM_ERROR_CATEGORIES.EMPTY_RESPONSE);

  await assert.rejects(() => pipeEvents((async function* () {
    yield { type: 'text', text: 'Incomplete.' };
  })(), { res: createMockRes() }), err => err instanceof LlmProviderError && err.category === LLM_ERROR_CATEGORIES.INCOMPLETE_STREAM);
});

// -----------------------------------------------------------------------------
// L2 & L7: Strict metadata privacy & usage.jsonl environment configuration
// -----------------------------------------------------------------------------
test('L2 & L7: strict metadata allowlist rejects all synthetic secrets across console & file logs; env precedence & retention work', async () => {
  const syntheticSecrets = [
    ['gsk', 'SyntheticGroqSecretKey0123456789abcd'].join('_'),
    ['sk', 'SyntheticOpenAiSecretKey0123456789abcd'].join('-'),
    ['ghp', 'SyntheticGithubToken0123456789abcdef01'].join('_'),
    ['github_pat', 'SyntheticFineGrained0123456789'].join('_'),
    `Bearer ${'SyntheticBearerSecretToken123456789'}`,
    `Authorization: Bearer ${['gsk', 'SyntheticHeaderSecret12345678'].join('_')}`,
    'candidate.private@example.invalid',
    'Pat Synthetic Candidate Full Name',
    'Tell me about my private salary of $190,000',
    'RESUME: Senior Engineer at PrivateClient LLC',
    'JOB DESCRIPTION: Confidential trading engine',
    'PLAYBOOK: Private outage postmortem',
    'C:\\Users\\PrivateUser\\secrets\\dataset.v1.json',
  ];

  for (const secret of syntheticSecrets) {
    assert.equal(safeModelId(secret), null, `safeModelId must reject: ${secret}`);
    const rec = buildUsageRecord({
      provider: secret,
      model: secret,
      requestId: secret,
      finishReason: secret,
      errorCategory: secret,
      routingReason: secret,
      fallbackReason: secret,
      ts: `2026-11-30T12:00:00Z ${secret}`,
      status: 'error',
      prompt: secret,
      transcript: secret,
      resume: secret,
      job: secret,
      playbook: secret,
      extraProviderMeta: { secret },
    });
    const line = serializeSafeUsageLine(rec);
    assert.equal(line.includes(secret), false, `serialized usage line leaked synthetic secret: ${secret}`);
    assert.equal(rec.provider, 'unknown');
    assert.equal(rec.model, null);
    assert.equal(rec.finishReason, null);
    assert.equal(rec.errorCategory, LLM_ERROR_CATEGORIES.INTERNAL_ERROR);
    assert.match(rec.requestId, /^[0-9a-f]{8}$/);
    assert.match(rec.ts, /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/);
  }

  assert.equal(containsSecretLikeValue('openai/gpt-oss-120b'), false);
  assert.equal(containsSecretLikeValue('qwen2.5:3b'), false);
  assert.equal(safeModelId('openai/gpt-oss-120b'), 'openai/gpt-oss-120b');
  assert.equal(safeIsoTimestamp('2026-11-30T18:00:00.123Z'), '2026-11-30T18:00:00.123Z');
  assert.notEqual(safeIsoTimestamp('2026-11-30T_INJECTED_PAYLOAD'), '2026-11-30T_INJECTED_PAYLOAD');

  // L7: Configuration precedence for defaultUsageLogPath(env)
  assert.equal(defaultUsageLogPath({}), null, 'disabled by default');
  assert.equal(defaultUsageLogPath({ NODE_TEST_CONTEXT: '1', LLM_USAGE_LOG: '1', INTERVIEWLAB_USAGE_LOG_FILE: '/tmp/u.jsonl' }), null);
  assert.equal(defaultUsageLogPath({ LOG_FILE: '0', LLM_USAGE_LOG: '1', INTERVIEWLAB_USAGE_LOG_FILE: '/tmp/u.jsonl' }), null);
  assert.equal(defaultUsageLogPath({ LLM_USAGE_LOG: '0', INTERVIEWLAB_USAGE_LOG_FILE: '/tmp/u.jsonl' }), null);
  assert.equal(
    defaultUsageLogPath({ INTERVIEWLAB_USAGE_LOG_FILE: 'custom-usage.jsonl', LLM_USAGE_LOG: '1', INTERVIEWLAB_LOG_DIR: 'alt-logs' }),
    path.resolve('custom-usage.jsonl'),
    'INTERVIEWLAB_USAGE_LOG_FILE takes precedence over LLM_USAGE_LOG=1',
  );
  assert.equal(
    defaultUsageLogPath({ LLM_USAGE_LOG: '1', INTERVIEWLAB_LOG_DIR: 'alt-logs' }),
    path.join(path.resolve('alt-logs'), 'usage.jsonl'),
  );

  // Rotation, retention pruning, console/file parity, and null unknown tokens
  const tmpDir = mkdtempSync(path.join(os.tmpdir(), 'il-stage-a-usage-'));
  const usageFile = path.join(tmpDir, 'usage.jsonl');
  const staleFile = `${usageFile}.1`;
  writeFileSync(staleFile, '{"stale":true}\n', 'utf8');
  const oldTime = new Date(Date.now() - 20 * 24 * 3600 * 1000);
  utimesSync(staleFile, oldTime, oldTime);

  const capturedConsole = [];
  const origLog = console.log;
  console.log = line => capturedConsole.push(String(line));
  try {
    const logger = createUsageLogger({
      filePath: usageFile,
      logToConsole: true,
      maxBytes: 400,
      keep: 2,
      maxAgeMs: 14 * 24 * 3600 * 1000,
    });
    logger.record({
      provider: 'groq',
      model: 'openai/gpt-oss-120b',
      mode: 'hybrid',
      category: 'answer',
      streamingMode: 'sentence-guarded',
      status: 'completed',
      finishReason: 'stop',
      routingReason: 'cloud_selected',
      tokens: { input: 120, output: undefined },
      apiKey: 'gsk_SyntheticGroqSecretKey0123456789abcd',
    });
    await logger.flush();
    assert.equal(existsSync(staleFile), false, 'rotated file older than maxAgeMs must be pruned on init');

    const fileContent = readFileSync(usageFile, 'utf8');
    const parsed = JSON.parse(fileContent.trim());
    assert.equal(parsed.tokens.input, 120);
    assert.equal(parsed.tokens.output, null, 'missing output tokens must remain null');
    assert.equal(parsed.tokens.cached, null);
    assert.equal(parsed.tokens.reasoning, null);
    assert.equal(fileContent.includes('gsk_Synthetic'), false);
    assert.equal(capturedConsole.join('\n').includes('gsk_Synthetic'), false);
  } finally {
    console.log = origLog;
    rmSync(tmpDir, { recursive: true, force: true });
  }
});

// -----------------------------------------------------------------------------
// L3: Enforced fail-closed cloud privacy boundary
// -----------------------------------------------------------------------------
test('L3: cloud privacy policy fails closed by default, requires explicit enablement + consent, and isolates candidate data', () => {
  assert.ok(CLOUD_CONSENT_DISCLOSURE.summary.includes('Groq'));
  assert.ok(CLOUD_CONSENT_DISCLOSURE.neverTransmitted.length >= 6);

  const genericMeta = {
    purpose: 'answer',
    intent: 'concept',
    isPersonal: false,
    isSensitiveFact: false,
    asksPersonalExperience: false,
    asksForStory: false,
    requiresBufferedValidation: false,
    hasCandidateContext: false,
    hasPreparedAnswer: false,
    followUpIsPersonal: false,
    clientClaimedPrivacy: 'cloud-allowed', // must be ignored!
  };

  // Default local-only: denied even with consent, open gate, and configured key
  assert.deepEqual(
    evaluateCloudPolicy({
      config: { mode: 'local', cloudEnabled: true, cloudConfigured: true, securityGate: { effectiveAllowed: true } },
      consent: { active: true },
      requestMeta: genericMeta,
      question: 'What is eventual consistency?',
    }),
    { allowed: false, reason: 'local_mode', classification: 'local-only', canonicalTopic: null },
  );

  // Security gate closed (F-01): denied even with hybrid mode, cloudEnabled, key, and consent
  assert.equal(
    evaluateCloudPolicy({
      config: { mode: 'hybrid', cloudEnabled: true, cloudConfigured: true, securityGate: { effectiveAllowed: false } },
      consent: { active: true },
      requestMeta: genericMeta,
      question: 'What is eventual consistency?',
    }).reason,
    'security_gate_blocked',
  );

  // API key alone cannot enable cloud
  assert.equal(
    evaluateCloudPolicy({
      config: { mode: 'hybrid', cloudEnabled: false, cloudConfigured: true, securityGate: { effectiveAllowed: true } },
      consent: { active: true },
      requestMeta: genericMeta,
      question: 'What is eventual consistency?',
    }).reason,
    'cloud_disabled',
  );

  // Consent required and revocable
  assert.equal(
    evaluateCloudPolicy({
      config: { mode: 'hybrid', cloudEnabled: true, cloudConfigured: true, securityGate: { effectiveAllowed: true } },
      consent: { active: false },
      requestMeta: genericMeta,
      question: 'What is eventual consistency?',
    }).reason,
    'consent_required',
  );

  // Authorized canonical generic conceptual question allowed
  const okConfig = { mode: 'hybrid', cloudEnabled: true, cloudConfigured: true, securityGate: { effectiveAllowed: true } };
  const okConsent = { active: true };
  const allowedDecision = evaluateCloudPolicy({ config: okConfig, consent: okConsent, requestMeta: genericMeta, question: 'What is eventual consistency?' });
  assert.equal(allowedDecision.allowed, true);
  assert.equal(allowedDecision.canonicalTopic.topicId, 'eventual_consistency');

  // Private / uncertain / non-canonical / personal / coding / sensitive classifications ALWAYS denied
  const deniedCases = [
    ['cv purpose', { ...genericMeta, purpose: 'cv' }, 'Align CV'],
    ['meeting purpose', { ...genericMeta, purpose: 'meeting' }, 'What do you think?'],
    ['deepen purpose', { ...genericMeta, purpose: 'deepen' }, 'Explain CQRS.'],
    ['unknown non-canonical question', { ...genericMeta, intent: 'general' }, 'Tell me how our custom billing service works.'],
    ['missing intent', { ...genericMeta, intent: undefined }, 'Explain CQRS.'],
    ['personal intent', { ...genericMeta, intent: 'behavioral', isPersonal: true }, 'Tell me about a time...'],
    ['sensitive fact', { ...genericMeta, isSensitiveFact: true }, 'What is your salary expectation?'],
    ['has candidate context', { ...genericMeta, hasCandidateContext: true }, 'What is CQRS?'],
    ['coding with background', { purpose: 'coding', codingNeedsBackground: true }, 'Refactor the architecture you described'],
    ['coding generic is local-only under F-02', { purpose: 'coding', codingNeedsBackground: false }, 'Write a binary search in C#'],
    ['salary in question', genericMeta, 'Can you discuss my salary of $150k?'],
    ['NDA in question', genericMeta, 'How should we design our confidential NDA client portal?'],
    ['secret in question', genericMeta, 'Why does gsk_SyntheticKey1234567890123456 fail auth?'],
    ['email in question', genericMeta, 'Should pat@company.example be notified on failover?'],
    ['personal experience phrasing', genericMeta, 'Have you worked with Kubernetes in production?'],
    ['private code cue', { purpose: 'coding', codingNeedsBackground: false }, 'Refactor this internal API from my job in C#'],
  ];
  for (const [label, meta, question] of deniedCases) {
    const decision = evaluateCloudPolicy({ config: okConfig, consent: okConsent, requestMeta: meta, question });
    assert.equal(decision.allowed, false, `${label}: must fail closed to local-only`);
    assert.equal(decision.classification, 'local-only', label);
  }

  // Dedicated minimal cloud builder never embeds candidate data
  const cloudMsgs = buildMinimalCloudMessages({
    purpose: 'answer',
    question: 'What is the difference between optimistic and pessimistic locking?',
    language: 'en',
  });
  const candidateContext = {
    resume: 'Acme Fictional Corp - Senior Backend Engineer (2021-2024)\nBuilt high-throughput invoicing pipelines in C# and SQL Server.',
    job: 'Staff Platform Engineer for Northwind Synthetic Bank payment settlement engine.',
    playbook: 'Outage story: Resolved a severe lock contention issue on the Acme Fictional Corp invoicing API.',
  };
  assert.deepEqual(inspectCloudMessages(cloudMsgs, candidateContext), { safe: true, reason: null });

  // Pre-dispatch inspection blocks accidental candidate leakage, local prompt headers, secrets, emails, paths
  assert.equal(
    inspectCloudMessages([{ role: 'user', content: 'RESUME EXCERPTS:\nAcme Fictional Corp' }], candidateContext).safe,
    false,
  );
  assert.equal(
    inspectCloudMessages([{ role: 'user', content: 'Explain locking using Built high-throughput invoicing pipelines in C# and SQL Server.' }], candidateContext).safe,
    false,
  );
  assert.equal(
    inspectCloudMessages([{ role: 'user', content: 'Use key gsk_SyntheticLeak0123456789abcdef' }], {}).safe,
    false,
  );
  assert.equal(
    inspectCloudMessages([{ role: 'user', content: 'Contact candidate@example.invalid about C:\\Users\\Pat\\resume.pdf' }], {}).safe,
    false,
  );

  // L4: HTTP boundary mapping for privacy_denied and budget_exceeded
  const privErr = new LlmProviderError('Cloud denied.', { category: LLM_ERROR_CATEGORIES.PRIVACY_DENIED });
  assert.deepEqual(classifyHttpError(privErr), { status: 403, code: 'cloud_privacy_denied', error: 'Cloud denied.' });
  const budgetErr = new LlmProviderError('Budget cap.', { category: LLM_ERROR_CATEGORIES.BUDGET_EXCEEDED });
  assert.deepEqual(classifyHttpError(budgetErr), { status: 429, code: 'llm_budget_exceeded', error: 'Budget cap.' });
});
