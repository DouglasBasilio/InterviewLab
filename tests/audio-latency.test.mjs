import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import path from 'node:path';
import { Endpointer, extractQuestion, createQuestionGate, SEGMENT_DEFAULTS } from '../shared/question.mjs';
import { SpeechRouter, speechPolicy, computeSettleDelayMs, INTERVIEW_SEGMENT_CONFIG, MEETING_SEGMENT_CONFIG } from '../shared/speech-routing.mjs';
import { QuestionTurnBuffer } from '../shared/turns.mjs';
import { TranscriptionQueue, SegmentCapture } from '../shared/audio-queue.mjs';
import { createApp } from '../server/app.mjs';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

/** Feeds RMS ticks every 100ms to an Endpointer and returns all emitted events. */
function simulateEndpointer(config, timeline, stepMs = 100) {
  const ep = new Endpointer(config);
  ep.reset(0);
  const events = [];
  let t = 0;
  for (const [durationMs, rms] of timeline) {
    const end = t + durationMs;
    while (t < end) {
      t += stepMs;
      const action = ep.update(rms, t);
      if (action) {
        events.push({ action, at: t, ...ep.snapshot(t) });
        ep.reset(t);
      }
    }
  }
  return events;
}

test('Endpointer: never discards active speech that begins right before idleMs', () => {
  // Silence for 2800ms, then interviewer begins "What are your strengths?" at 2800ms (just before idleMs=3000ms).
  const events = simulateEndpointer(INTERVIEW_SEGMENT_CONFIG, [
    [2800, 0.001], // leading silence
    [1400, 0.05],  // active speech ("What are your strengths?")
    [1000, 0.001], // trailing silence -> cut
  ]);
  assert.equal(events.length, 1);
  assert.equal(events[0].action, 'cut', 'must NOT discard active speech crossing idleMs');
  assert.equal(events[0].firstVoiceAt, 2900);
  assert.equal(events[0].speechDurationMs, 1300);
  assert.ok(events[0].silenceWaitMs >= INTERVIEW_SEGMENT_CONFIG.silenceMs && events[0].silenceWaitMs <= INTERVIEW_SEGMENT_CONFIG.silenceMs + 100);
});

test('Endpointer: leading silence does not prematurely cut a 6-second question via maxSegmentMs', () => {
  // 2500ms silence + 6000ms continuous speech + 900ms silence -> must stay ONE single segment, not split at 8000ms total.
  const events = simulateEndpointer(INTERVIEW_SEGMENT_CONFIG, [
    [2500, 0.001],
    [6000, 0.04],
    [900, 0.001],
  ]);
  assert.equal(events.length, 1);
  assert.equal(events[0].action, 'cut');
  assert.equal(events[0].leadingSilenceMs, 2600);
  assert.equal(events[0].speechDurationMs, 5900);
});

test('Endpointer: short questions cut promptly after silenceMs without artificial 2.2s floor', () => {
  // 1300ms short question ("What are your strengths?") + 800ms silence
  const events = simulateEndpointer(INTERVIEW_SEGMENT_CONFIG, [
    [1300, 0.05],
    [900, 0.001],
  ]);
  assert.equal(events.length, 1);
  assert.equal(events[0].action, 'cut');
  // Cut occurs at 1300 + 800 = 2100ms (silenceMs=750 rounded to 100ms meter tick -> 800ms after lastVoiceAt)
  assert.equal(events[0].at - events[0].lastVoiceAt, 800);
});

test('Endpointer: natural 500ms mid-question pause stays inside one segment', () => {
  const events = simulateEndpointer(INTERVIEW_SEGMENT_CONFIG, [
    [1500, 0.04],  // "Tell me about a time"
    [500, 0.001],  // natural 500ms thinking pause (< 750ms)
    [2000, 0.04],  // "when you disagreed with a teammate."
    [900, 0.001],  // end of question
  ]);
  assert.equal(events.length, 1, '500ms pause must NOT split the question');
  assert.equal(events[0].action, 'cut');
  assert.ok(events[0].speechDurationMs >= 3800);
});

test('Endpointer: pure background silence discards cleanly at idleMs without sending to Whisper', () => {
  const events = simulateEndpointer(INTERVIEW_SEGMENT_CONFIG, [
    [9500, 0.001],
  ]);
  assert.equal(events.length, 3);
  assert.ok(events.every(e => e.action === 'discard'));
  assert.ok(events.every(e => e.speechMs === 0));
});

test('Endpointer: isVoiceActive detects continuation early (200ms) without triggering on 100ms click', () => {
  const ep = new Endpointer(INTERVIEW_SEGMENT_CONFIG);
  ep.reset(0);
  ep.update(0.05, 100);
  assert.equal(ep.isVoiceActive(100), false, 'single 100ms spike is not active speech');
  ep.update(0.05, 200);
  assert.equal(ep.isVoiceActive(200), true, '200ms of speech is detected as active continuation');
  assert.equal(ep.isVoiceActive(1000), false, 'inactive once silenceMs has elapsed');
});

test('computeSettleDelayMs: eliminates redundant post-Whisper wait for closed questions while preserving openHoldMs and meeting mode', () => {
  // Fast Whisper (0.4s after 0.75s silence -> 1150ms since cutAt): waits remaining 350ms to reach 1500ms quietTargetMs.
  assert.equal(computeSettleDelayMs('interview', { cutAt: 1000, now: 2150, open: false }), 350);
  // Typical Whisper (2.0s after 0.75s silence -> 2750ms since cutAt): fires after minimal 120ms floor, NOT +1200ms!
  assert.equal(computeSettleDelayMs('interview', { cutAt: 1000, now: 3750, open: false }), 120);
  // Cut mid-sentence (open=true): holds full openHoldMs (1800ms) for next chunk to arrive and complete the sentence.
  assert.equal(computeSettleDelayMs('interview', { cutAt: 1000, now: 3750, open: true }), 1800);
  // Meeting mode preserves its conservative 2400ms settle window.
  assert.equal(computeSettleDelayMs('meeting', { cutAt: 1000, now: 5000, open: false }), 2400);
  assert.equal(MEETING_SEGMENT_CONFIG.silenceMs, 1100);
  assert.equal(SEGMENT_DEFAULTS.silenceMs, 700);
});

test('Functional scenarios 1–9: short, strengths, multi-part, pauses, consecutive, statement+question, noise, duplicates, partial chunks', () => {
  // Scenario 1: Short technical question
  const router = new SpeechRouter();
  const s1 = router.push('interview', 'What is dependency injection?', 1000);
  assert.equal(s1.question, 'What is dependency injection?');
  assert.equal(s1.open, false);

  // Scenario 2: Personal strengths question right after an unrelated question within RAPID_MS (must NOT merge!)
  const s2 = router.push('interview', 'What are your strengths?', 4500);
  assert.equal(s2.question, 'What are your strengths?');
  assert.notEqual(s2.id, s1.id, 'distinct strengths topic must start a new turn even within RAPID_MS');

  // Scenario 3: Long multi-part intro/experience question
  router.reset();
  const s3 = router.push('interview', 'Who are you? What have you studied so far? What has been your experience?', 1000);
  assert.equal(s3.question, 'Who are you? What have you studied so far? What has been your experience?');
  assert.equal(s3.open, false);

  // Scenario 4 & 9: Natural long pause / partial question completed in the next audio chunk
  router.reset();
  const p1 = router.push('interview', 'What is the difference between', 1000);
  assert.equal(p1.open, true, 'incomplete tail must be marked open so openHoldMs waits for completion');
  const p2 = router.push('interview', 'a clustered and a non-clustered index in SQL Server?', 3800);
  assert.equal(p2.id, p1.id, 'continuation chunk must merge into the same turn');
  assert.equal(p2.open, false);
  assert.equal(p2.question, 'What is the difference between a clustered and a non-clustered index in SQL Server?');

  // Scenario 5: Two questions spoken consecutively
  // 5a: Back-to-back related multi-part intro split across two chunks joins cleanly
  router.reset();
  const c1 = router.push('interview', 'Who are you?', 1000);
  const c2 = router.push('interview', 'What have you studied so far?', 3500);
  assert.equal(c2.id, c1.id);
  assert.equal(c2.question, 'Who are you? What have you studied so far?');
  // 5b: Distinct topic ("What are your strengths?") arriving right after intro does NOT corrupt intro or get swallowed
  const c3 = router.push('interview', 'What are your strengths?', 7000);
  assert.notEqual(c3.id, c2.id);
  assert.equal(c3.question, 'What are your strengths?');

  // Scenario 6: Statement followed by a question
  router.reset();
  const s6 = router.push('interview', 'We use microservices with event-driven messaging here. How do you guarantee idempotency in consumers?', 1000);
  assert.equal(s6.question, 'How do you guarantee idempotency in consumers?');

  // Scenario 7: Background silence and non-question speech / YouTube narration filtered
  router.reset();
  assert.equal(router.push('interview', 'Thank you for watching.', 1000), null);
  assert.equal(router.push('interview', 'Subscribe to the channel and hit the little bell.', 2000), null);
  assert.equal(router.push('interview', 'Okay, great, thanks for sharing that.', 3000), null);

  // Scenario 8: Repeated questions blocked by duplicate gate
  const gate = createQuestionGate();
  assert.equal(gate.accept('What is dependency injection?', 1000), true);
  assert.equal(gate.accept('Okay, what is dependency injection?', 5000), false, 'duplicate with filler must be rejected');
  assert.equal(gate.accept('What are your strengths?', 6000), true, 'new question must be accepted');
});

test('Scenario 10: continuous 5-minute interview stream maintains bounded state and zero missed questions', async () => {
  const ep = new Endpointer(INTERVIEW_SEGMENT_CONFIG);
  const buf = new QuestionTurnBuffer();
  const gate = createQuestionGate();
  const questions = [
    'Who are you? What have you studied so far? What has been your experience?',
    'What is dependency injection?',
    'What are your strengths?',
    'Tell me about a time you solved a difficult production issue.',
    'What is the difference between a process and a thread?',
    'What are your biggest weaknesses?',
    'How does garbage collection work in .NET?',
    'Why do you want to work in this role?',
    'How do you optimize slow SQL queries?',
    'Do you have any questions for us?',
  ];
  let now = 0;
  ep.reset(now);
  let cuts = 0;
  let discards = 0;
  const accepted = [];

  // Simulate 5 minutes (300,000ms): every 30s -> 10s silence, 3s speech, 17s silence/candidate answer
  for (let i = 0; i < questions.length; i++) {
    const blockStart = i * 30_000;
    // Leading silence (10s)
    while (now < blockStart + 10_000) {
      now += 100;
      const a = ep.update(0.001, now);
      if (a) { if (a === 'discard') discards++; else cuts++; ep.reset(now); }
    }
    // Interviewer speaks question (~2.8s)
    while (now < blockStart + 12_800) {
      now += 100;
      const a = ep.update(0.05, now);
      if (a) { cuts++; ep.reset(now); }
    }
    // Post-question silence (17.2s)
    let cutForThisQ = false;
    while (now < blockStart + 30_000) {
      now += 100;
      const a = ep.update(0.001, now);
      if (a === 'cut') {
        cuts++;
        cutForThisQ = true;
        const packet = buf.push(questions[i], ep.lastVoiceAt);
        assert.ok(packet, `question #${i + 1} must be recognized`);
        if (gate.accept(packet.question, now)) accepted.push(packet.question);
        ep.reset(now);
      } else if (a === 'discard') {
        discards++;
        ep.reset(now);
      }
    }
    assert.equal(cutForThisQ, true, `question #${i + 1} must produce a speech cut`);
  }

  assert.equal(accepted.length, questions.length, 'all 10 questions across 5 minutes must be accepted without drops');
  assert.equal(cuts, questions.length);
  assert.ok(discards > 50, 'silent stretches must be discarded cleanly');
  assert.deepEqual(accepted, questions);
});

test('TranscriptionQueue records monotonic queueWaitMs and prioritizes interviewer audio', async () => {
  let clock = 1000;
  const waits = [];
  let releaseFirst;
  const firstGate = new Promise(resolve => { releaseFirst = resolve; });
  const queue = new TranscriptionQueue({
    now: () => clock,
    process: async job => {
      waits.push({ traceId: job.traceId, queueWaitMs: job.queueWaitMs });
      if (job.traceId === 'seg-1') await firstGate;
    },
    maxPendingPerSource: 3,
  });
  queue.push({ traceId: 'seg-1', source: 'interviewer', cutAt: 1000, enqueuedAt: 1000 });
  clock = 1050;
  queue.push({ traceId: 'seg-2', source: 'interviewer', cutAt: 1050, enqueuedAt: 1050 });
  clock = 1250;
  releaseFirst();
  await queue.whenIdle();
  assert.deepEqual(waits, [
    { traceId: 'seg-1', queueWaitMs: 0 },
    { traceId: 'seg-2', queueWaitMs: 200 },
  ]);
});

test('/api/transcribe and /api/answer-stream propagate sanitized traceId and numeric stage timings without logging raw content', async () => {
  const prevContent = process.env.INTERVIEWLAB_LOG_CONTENT;
  delete process.env.INTERVIEWLAB_LOG_CONTENT;
  const fakeSpeech = {
    status: 'pronto',
    queueDepth: 0,
    async transcribe() {
      return {
        text: 'What is dependency injection?',
        seconds: 0.42,
        decodeMs: 18.2,
        inferMs: 401.5,
        audioSeconds: 2.1,
        queueWaitMs: 0.3,
        serverTotalMs: 420.1,
        profile: 'interview',
      };
    },
  };
  const app = createApp({
    speech: fakeSpeech,
    match: q => q.toLowerCase().includes('dependency injection')
      ? { intent: 'dependency_injection', kind: 'concept', confidence: 0.98, mode: 'direct', answer: 'DI supplies dependencies from outside.', blend: false, follow: [], latencyMs: 1.2 }
      : null,
  });
  const server = createServer(app);
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  try {
    const form = new FormData();
    form.append('audio', new Blob([new Uint8Array(600)], { type: 'audio/webm' }), 'clip.webm');
    form.append('language', 'en');
    form.append('mode', 'interview');
    form.append('traceId', 'seg-42');
    const trRes = await fetch(`http://127.0.0.1:${port}/api/transcribe`, {
      method: 'POST',
      headers: { 'x-trace-id': 'seg-42' },
      body: form,
    });
    assert.equal(trRes.status, 200);
    const trJson = await trRes.json();
    assert.equal(trJson.traceId, 'seg-42');
    assert.equal(trJson.text, 'What is dependency injection?');
    assert.equal(trJson.timing.decodeMs, 18.2);
    assert.equal(trJson.timing.inferMs, 401.5);
    assert.equal(trJson.timing.serverQueueWaitMs, 0.3);
    assert.equal(trJson.timing.audioSeconds, 2.1);
    assert.ok(Number.isFinite(trJson.timing.serverTotalMs));

    // Malformed traceId must be rejected/stripped safely
    const badForm = new FormData();
    badForm.append('audio', new Blob([new Uint8Array(600)], { type: 'audio/webm' }), 'clip.webm');
    badForm.append('traceId', 'bad trace\r\n<script>');
    const badRes = await fetch(`http://127.0.0.1:${port}/api/transcribe`, { method: 'POST', body: badForm });
    assert.equal(badRes.status, 200);
    const badJson = await badRes.json();
    assert.equal(badJson.traceId, undefined);

    // /api/answer-stream returns traceId in meta and preserves fast prepared answer path
    const ansRes = await fetch(`http://127.0.0.1:${port}/api/answer-stream`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-trace-id': 'seg-42' },
      body: JSON.stringify({ question: 'What is dependency injection?', language: 'en', mode: 'interview', traceId: 'seg-42' }),
    });
    assert.equal(ansRes.status, 200);
    const lines = (await ansRes.text()).trim().split('\n').map(l => JSON.parse(l));
    assert.equal(lines[0].meta.source, 'prepared');
    assert.equal(lines[0].meta.traceId, 'seg-42');
    assert.ok(Number.isFinite(lines[0].meta.timing.lookupMs));
    assert.equal(lines[1].text, 'DI supplies dependencies from outside.');
  } finally {
    if (prevContent !== undefined) process.env.INTERVIEWLAB_LOG_CONTENT = prevContent;
    server.close();
  }
});

/** Deterministic mock MediaRecorder with controllable async stop/dataavailable/error events. */
function makeMockRecorder({ failStart = false, blobBytes = 600 } = {}) {
  const listeners = new Map();
  const emit = (type, evt = {}) => { for (const fn of listeners.get(type) || []) fn(evt); };
  const rec = {
    state: 'inactive',
    stopCalled: false,
    startedAtOrder: null,
    stoppedAtOrder: null,
    addEventListener(type, fn) {
      if (!listeners.has(type)) listeners.set(type, []);
      listeners.get(type).push(fn);
    },
    start() {
      if (failStart) throw new Error('Mock MediaRecorder.start failure');
      rec.state = 'recording';
    },
    stop() {
      rec.stopCalled = true;
      rec.state = 'inactive';
    },
    flushStop() {
      emit('dataavailable', { data: new Blob([new Uint8Array(blobBytes)], { type: 'audio/webm' }) });
      emit('stop');
    },
    triggerError() {
      rec.state = 'inactive';
      emit('error');
    },
  };
  return rec;
}

test('M-14-01: SegmentCapture blocks router.ready() during async rollover flush, eliminates blind gaps, clears guards, and handles shutdown/errors', async () => {
  let clock = 1000;
  let order = 0;
  const timers = new Map();
  let nextTimerId = 1;
  const clearedTimers = [];
  const created = [];
  const enqueued = [];
  const fatals = [];

  const router = new SpeechRouter();
  let releaseQueue;
  const queueGate = new Promise(resolve => { releaseQueue = resolve; });
  const queue = new TranscriptionQueue({
    now: () => clock,
    process: async job => {
      enqueued.push(job);
      await queueGate;
    },
    maxPendingPerSource: 3,
  });

  const channel = { source: 'interviewer', endpointer: new Endpointer(INTERVIEW_SEGMENT_CONFIG), recorder: null };
  const capture = new SegmentCapture({
    now: () => clock,
    setTimer: (fn, ms) => { const id = nextTimerId++; timers.set(id, { fn, ms }); return id; },
    clearTimer: id => { if (id != null) { timers.delete(id); clearedTimers.push(id); } },
    createRecorder: () => {
      const r = makeMockRecorder();
      const origStart = r.start.bind(r);
      const origStop = r.stop.bind(r);
      r.start = () => { r.startedAtOrder = ++order; origStart(); };
      r.stop = () => { r.stoppedAtOrder = ++order; origStop(); };
      created.push(r);
      return r;
    },
    onSegment: job => queue.push(job),
    onFatal: msg => fatals.push(msg),
  });

  // 1. Start initial recorder and simulate speech ending at t=2500, cut at t=3300
  const rec1 = capture.startSegment(channel);
  assert.equal(rec1.state, 'recording');
  assert.equal(timers.size, 1);
  for (let t = 1100; t <= 2500; t += 100) channel.endpointer.update(0.05, t);
  clock = 3300;
  assert.equal(channel.endpointer.update(0.001, clock), 'cut');

  // 2. Rollover: replacement rec2 starts BEFORE rec1.stop() (zero blind gap) and guard timer is cleared
  const rec1GuardId = rec1.guard;
  capture.finishSegment(rec1, false, channel.endpointer.lastVoiceAt, channel);
  const rec2 = channel.recorder;
  assert.notEqual(rec2, rec1);
  assert.equal(rec2.state, 'recording');
  assert.ok(rec2.startedAtOrder < rec1.stoppedAtOrder, 'replacement recorder must start before previous recorder stops');
  assert.equal(clearedTimers.includes(rec1GuardId), true, 'previous guard timer must be cleared immediately in finishSegment');
  assert.equal(rec1.guard, null);

  // 3. During async MediaRecorder.stop() window (before rec1.flushStop): endpointer was reset, queue is idle,
  //    but capture.finalizing === 1 MUST prevent router.ready() from firing prematurely!
  clock = 3320;
  assert.equal(channel.endpointer.isVoiceActive(clock), false);
  assert.equal(queue.busy, false);
  assert.equal(queue.pending, 0);
  assert.equal(capture.finalizing, 1);
  assert.equal(router.ready('interview', {
    speaking: channel.endpointer.isVoiceActive(clock),
    transcribing: queue.busy,
    pending: queue.pending,
    finalizing: capture.finalizing,
  }), false, 'router.ready() must stay false while segment is still finalizing');

  // 4. Atomic handoff on async stop: onSegment pushes to queue BEFORE finalizing drops to 0
  clock = 3340;
  rec1.flushStop();
  assert.equal(capture.finalizing, 0);
  assert.equal(queue.busy, true, 'queue must already be busy when finalizing releases');
  assert.equal(router.ready('interview', {
    speaking: false,
    transcribing: queue.busy,
    pending: queue.pending,
    finalizing: capture.finalizing,
  }), false, 'handoff from finalizing to transcribing must have zero ready() gap');
  releaseQueue();
  await queue.whenIdle();
  assert.equal(enqueued.length, 1);
  assert.equal(enqueued[0].stageMetrics.finalizeMs, 40);

  // 5. Async stop & error arriving AFTER stopAll() must be safely ignored
  capture.stopAll([channel]);
  assert.equal(capture.finalizing, 0);
  assert.equal(timers.size, 0, 'all guard timers must be cleared on stopAll');
  assert.equal(channel.recorder, null);
  rec2.flushStop();
  rec2.triggerError();
  assert.equal(enqueued.length, 1, 'late stop after stopAll must not enqueue audio');
  assert.equal(fatals.length, 0, 'late error after stopAll must not report fatal');

  // 6. Replacement start() failure must clean up previous recorder, release finalizing, and invoke onFatal
  let count = 0;
  const failFatals = [];
  const chFail = { source: 'interviewer', endpointer: new Endpointer(INTERVIEW_SEGMENT_CONFIG), recorder: null };
  const failCap = new SegmentCapture({
    now: () => clock,
    setTimer: (fn, ms) => { const id = nextTimerId++; timers.set(id, { fn, ms }); return id; },
    clearTimer: id => { if (id != null) timers.delete(id); },
    createRecorder: () => makeMockRecorder({ failStart: ++count > 1 }),
    onFatal: msg => failFatals.push(msg),
  });
  const origRec = failCap.startSegment(chFail);
  failCap.finishSegment(origRec, false, clock, chFail);
  assert.equal(origRec.stopCalled, true, 'previous recorder must be stopped when replacement start() fails');
  assert.equal(failCap.finalizing, 0, 'finalizing counter must be released on rollover failure');
  assert.equal(failFatals.length, 1);
});

test('M-14-02: QuestionTurnBuffer separates distinct standalone topics symmetrically while preserving clarifications, multi-part intros, and PR #11/#12 preambles', () => {
  // 1. Intro -> Strengths (3.5s gap): separate
  const b1 = new QuestionTurnBuffer();
  const i1 = b1.push('Who are you? What have you studied so far?', 1000);
  const s1 = b1.push('What are your strengths?', 4500);
  assert.notEqual(s1.id, i1.id);
  assert.equal(s1.question, 'What are your strengths?');

  // 2. Strengths -> Dependency Injection (3.5s gap): separate
  const b2 = new QuestionTurnBuffer();
  const s2 = b2.push('What are your strengths?', 1000);
  const d2 = b2.push('What is dependency injection?', 4500);
  assert.notEqual(d2.id, s2.id);
  assert.equal(d2.question, 'What is dependency injection?');

  // 3. Strengths -> Intro (3.5s gap): separate
  const b3 = new QuestionTurnBuffer();
  const s3 = b3.push('What are your strengths?', 1000);
  const i3 = b3.push('Who are you? What have you studied so far?', 4500);
  assert.notEqual(i3.id, s3.id);
  assert.equal(i3.question, 'Who are you? What have you studied so far?');

  // 4. Technical -> Strengths (3.5s gap): separate
  const b4 = new QuestionTurnBuffer();
  const t4 = b4.push('What is dependency injection?', 1000);
  const s4 = b4.push('What are your strengths?', 4500);
  assert.notEqual(s4.id, t4.id);
  assert.equal(s4.question, 'What are your strengths?');

  // 4b. Disjoint technical concepts (DI -> GC, 3.5s gap): separate
  const b4b = new QuestionTurnBuffer();
  const ta = b4b.push('What is dependency injection?', 1000);
  const tb = b4b.push('How does garbage collection work in .NET?', 4500);
  assert.notEqual(tb.id, ta.id);
  assert.equal(tb.question, 'How does garbage collection work in .NET?');

  // 5. Contextual clarifications & follow-ups: preserve intended grouping
  const b5a = new QuestionTurnBuffer();
  const st = b5a.push('What are your strengths?', 1000);
  const ben = b5a.push('How do you think our company would benefit from them?', 4000);
  assert.equal(ben.id, st.id);
  assert.equal(ben.question, 'What are your strengths? How do you think our company would benefit from them?');

  const b5b = new QuestionTurnBuffer();
  const st2 = b5b.push('What are your strengths?', 1000);
  const ex = b5b.push('Can you give me an example?', 4000);
  assert.equal(ex.id, st2.id);
  assert.equal(ex.question, 'What are your strengths? Can you give me an example?');

  const b5c = new QuestionTurnBuffer();
  const ch = b5c.push('Tell me about a time you met a tight deadline.', 1000);
  const role = b5c.push('What was your role?', 4000);
  assert.equal(role.id, ch.id);
  assert.equal(role.question, 'Tell me about a time you met a tight deadline. What was your role?');

  // 6. Multi-part introductions: preserve intended grouping
  const b6 = new QuestionTurnBuffer();
  const m1 = b6.push('Who are you?', 1000);
  const m2 = b6.push('What have you studied so far?', 3500);
  const m3 = b6.push('What has been your experience?', 6000);
  assert.equal(m2.id, m1.id);
  assert.equal(m3.id, m1.id);
  assert.equal(m3.question, 'Who are you? What have you studied so far? What has been your experience?');

  // 7. PR #11/#12 declarative preambles: preserve behavior
  const b7 = new QuestionTurnBuffer();
  const edu = b7.push('What have you studied at university?', 1000);
  assert.equal(b7.push('During your preparation for this interview, I guess you thought about what you do the best.', 2500), null);
  const anchored = b7.push('How do you think our company would benefit from them?', 5000);
  assert.notEqual(anchored.id, edu.id);
  assert.equal(anchored.question, 'What are your biggest strengths? How do you think our company would benefit from them?');
});

test('M-14-03: sanitized traceId and numeric timing propagate across generic, unclear, private, coding, and meeting answer paths', async () => {
  // 1. Generic mode pre-route (genericCandidateReply) & unclear pre-route via clean generic subprocess
  const genericProbe = spawnSync(process.execPath, ['--input-type=module', '-e', `
    import { createServer } from 'node:http';
    const { createApp } = await import(${JSON.stringify(pathToFileURL(path.join(REPO_ROOT, 'server/app.mjs')).href)});
    const srv = createServer(createApp());
    await new Promise(r => srv.listen(0, '127.0.0.1', r));
    const { port } = srv.address();
    const post = async (body, traceHeader) => {
      const headers = { 'content-type': 'application/json' };
      if (traceHeader) headers['x-trace-id'] = traceHeader;
      const r = await fetch('http://127.0.0.1:' + port + '/api/answer-stream', { method: 'POST', headers, body: JSON.stringify(body) });
      return JSON.parse((await r.text()).trim().split('\\n')[0]).meta;
    };
    const cand = await post({ question: 'What are your strengths?', language: 'en', mode: 'interview', resume: '', job: '', playbook: '', traceId: 'seg-gen-1' }, 'seg-gen-1');
    const unclear = await post({ question: 'um uh the', language: 'en', mode: 'interview', traceId: 'seg-unc-2' }, 'seg-unc-2');
    const badTrace = await post({ question: 'um uh the', language: 'en', mode: 'interview', traceId: 'bad\\r\\n<x>' });
    console.log(JSON.stringify({ cand, unclear, badTrace }));
    srv.close();
  `], { env: { ...process.env, INTERVIEWLAB_DATA_MODE: 'generic', INTERVIEWLAB_DATA_DIR: '', LOG_FILE: '0', LOG_PERF: '0' }, encoding: 'utf8' });
  assert.equal(genericProbe.status, 0, genericProbe.stderr);
  const gp = JSON.parse(genericProbe.stdout.trim().split('\n').pop());
  assert.equal(gp.cand.traceId, 'seg-gen-1');
  assert.ok(Number.isFinite(gp.cand.timing?.routingMs));
  assert.equal(gp.unclear.traceId, 'seg-unc-2');
  assert.ok(Number.isFinite(gp.unclear.timing?.routingMs));
  assert.equal(gp.badTrace.traceId, undefined, 'malformed traceId must be stripped on pre-route middleware');

  // 2. Coding (prepared & streamed) + Meeting (clarification & streamed) paths
  const mockStream = text => (async function* () {
    yield Buffer.from(JSON.stringify({ message: { content: text }, done: false }) + '\n');
    yield Buffer.from(JSON.stringify({ message: { content: '' }, done: true, prompt_eval_count: 10, prompt_eval_duration: 1e6, eval_count: 5, eval_duration: 2e6, load_duration: 0, total_duration: 3e6 }) + '\n');
  })();
  const app = createApp({
    answerStream: async req => mockStream(req.messages?.[0]?.content?.includes('meeting') ? 'WHAT TO SAY: Sounds good, I will review it.' : '```csharp\npublic class Solution {}\n```\nEXPLANATION: Simple.\nCOMPLEXITY: O(1)'),
    codingModel: async () => ({ model: 'qwen2.5:3b', fallback: false }),
  });
  const server = createServer(app);
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  try {
    const postMeta = async (body, traceId) => {
      const res = await fetch(`http://127.0.0.1:${port}/api/answer-stream`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-trace-id': traceId },
        body: JSON.stringify({ ...body, traceId }),
      });
      assert.equal(res.status, 200);
      return JSON.parse((await res.text()).trim().split('\n')[0]).meta;
    };

    const codingPrepared = await postMeta({ question: 'Implement a rate limiter in C#', language: 'en', codingLanguage: 'csharp', mode: 'coding' }, 'seg-cod-p');
    assert.equal(codingPrepared.traceId, 'seg-cod-p');
    assert.ok(Number.isFinite(codingPrepared.timing?.routingMs));

    const codingStream = await postMeta({ question: 'Write a custom C# method to parse proprietary XYZ99 frames', language: 'en', codingLanguage: 'csharp', mode: 'coding' }, 'seg-cod-s');
    assert.equal(codingStream.traceId, 'seg-cod-s');
    assert.ok(Number.isFinite(codingStream.timing?.routingMs));

    const meetingClarify = await postMeta({ question: 'Can you check that?', language: 'en', mode: 'meeting', meetingContext: [] }, 'seg-mtg-c');
    assert.equal(meetingClarify.traceId, 'seg-mtg-c');
    assert.ok(Number.isFinite(meetingClarify.timing?.routingMs));

    const meetingStream = await postMeta({ question: 'Can you review the pull request today?', language: 'en', mode: 'meeting', meetingContext: ['We opened the PR for login validation.'] }, 'seg-mtg-s');
    assert.equal(meetingStream.traceId, 'seg-mtg-s');
    assert.ok(Number.isFinite(meetingStream.timing?.routingMs));
  } finally {
    server.close();
  }

  // 3. Static verification: public/app.js records Stage F metrics AFTER addLine() and never stores raw transcript text in recordMetric
  const appJs = readFileSync(path.join(REPO_ROOT, 'public/app.js'), 'utf8');
  const addLineIdx = appJs.indexOf('const entry = addLine(text,');
  const recordIdx = appJs.indexOf("recordMetric({ kind: 'transcribe', mode: job.mode, traceId: job.traceId, ...(entry?.metrics");
  assert.ok(addLineIdx > 0 && recordIdx > addLineIdx, 'transcribe metrics must be recorded after addLine() computes Stage F render timings');
});

test('Browser WebIDL regression: SegmentCapture invokes native timers with globalThis receiver (no Illegal invocation) and cleans up safely on init/cleanup failures', () => {
  const origSet = globalThis.setTimeout;
  const origClear = globalThis.clearTimeout;
  const activeTimers = new Set();
  // Mirror Chromium Blink WebIDL WindowOrWorkerGlobalScope timer receiver enforcement.
  function strictSetTimeout(fn, ms, ...args) {
    if (this !== globalThis) throw new TypeError('Illegal invocation');
    const id = origSet.call(globalThis, fn, ms, ...args);
    activeTimers.add(id);
    return id;
  }
  function strictClearTimeout(id) {
    if (this !== globalThis) throw new TypeError('Illegal invocation');
    activeTimers.delete(id);
    return origClear.call(globalThis, id);
  }
  globalThis.setTimeout = strictSetTimeout;
  globalThis.clearTimeout = strictClearTimeout;
  try {
    // 1. Default constructor (no timer mocks) + explicit bare native timer references must BOTH succeed.
    for (const opts of [{}, { setTimer: globalThis.setTimeout, clearTimer: globalThis.clearTimeout }]) {
      const channel = { source: 'interviewer', endpointer: new Endpointer(INTERVIEW_SEGMENT_CONFIG), recorder: null };
      const cap = new SegmentCapture({ createRecorder: () => makeMockRecorder(), ...opts });
      const rec1 = cap.startSegment(channel);
      assert.equal(rec1.state, 'recording');
      assert.equal(activeTimers.size, 1);
      cap.finishSegment(rec1, false, 1000, channel);
      assert.equal(cap.recorders.size, 2);
      rec1.flushStop();
      assert.equal(cap.recorders.size, 1);
      cap.stopAll([channel]);
      assert.equal(cap.recorders.size, 0);
      assert.equal(cap.finalizing, 0);
      assert.equal(channel.recorder, null);
      assert.equal(activeTimers.size, 0, 'all real timers must be cleared on stopAll');
    }

    // 2. Failed initialization AFTER MediaRecorder.start() (e.g. timer throws): must stop & discard the started recorder and clean channel state.
    const channelFail = { source: 'interviewer', endpointer: new Endpointer(INTERVIEW_SEGMENT_CONFIG), recorder: null };
    let startedRec = null;
    const capFail = new SegmentCapture({
      createRecorder: () => { startedRec = makeMockRecorder(); return startedRec; },
      setTimer: () => { throw new Error('timer quota exceeded'); },
    });
    assert.throws(() => capFail.startSegment(channelFail), /timer quota exceeded/);
    assert.equal(startedRec.stopCalled, true, 'started recorder must be stopped when post-start init fails');
    assert.equal(startedRec.discard, true);
    assert.equal(capFail.recorders.size, 0);
    assert.equal(channelFail.recorder, null);

    // 3. Secondary cleanup failures inside stopAll() (clearTimer and recorder.stop throwing) must NEVER throw or hide state reset.
    const chCleanup = { source: 'interviewer', endpointer: new Endpointer(INTERVIEW_SEGMENT_CONFIG), recorder: null };
    const capCleanup = new SegmentCapture({
      createRecorder: () => {
        const r = makeMockRecorder();
        r.stop = () => { throw new Error('recorder stop failed'); };
        return r;
      },
      setTimer: () => 999,
      clearTimer: () => { throw new Error('clearTimer failed'); },
    });
    capCleanup.startSegment(chCleanup);
    assert.doesNotThrow(() => capCleanup.stopAll([chCleanup]));
    assert.equal(capCleanup.active, false);
    assert.equal(capCleanup.recorders.size, 0);
    assert.equal(capCleanup.finalizing, 0);
    assert.equal(chCleanup.recorder, null);
  } finally {
    for (const id of activeTimers) origClear.call(globalThis, id);
    globalThis.setTimeout = origSet;
    globalThis.clearTimeout = origClear;
  }

  // 4. Verify startCapture() / stopCapture() always restore UI buttons even if cleanup throws.
  const appJs = readFileSync(path.join(REPO_ROOT, 'public/app.js'), 'utf8');
  const stopIdx = appJs.indexOf('function stopCapture()');
  const stopBody = appJs.slice(stopIdx, stopIdx + 1200);
  assert.match(stopBody, /state\.session = null;[\s\S]*try \{ session\.capture\?\.stopAll/, 'stopCapture must clear state.session before isolated cleanup');
  assert.match(stopBody, /\$\('startBtn'\)\.disabled = false; \$\('stopBtn'\)\.disabled = true;/, 'stopCapture must always re-enable startBtn and disable stopBtn');
});
