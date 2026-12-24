# Architecture Specification: AI Mock Interview Module (Planned)

> **Status:** Architectural Design & Planning Only — **Not Implemented** in `v3.7.0-rc.3`.  
> **Companion Documents:** [docs/roadmap.md](../roadmap.md) · [docs/features/ai-mock-interview.md](../features/ai-mock-interview.md)

---

## 1. Current-State Codebase Audit & Reuse Matrix

Before proposing any new code, existing InterviewLab modules were audited to prevent duplicated responsibilities and preserve strict layering (`shared/` pure domain -> `server/` orchestration & validation -> `server/llm/` provider adapters -> `public/` browser UI).

| Capability Area | Existing Implementation | Reusable Components | Gaps for AI Mock Interview |
| --- | --- | --- | --- |
| **Interview Practice & Prompting** | `server/interview.mjs`, `server/app.mjs` | `buildInstructions`, `inferInterviewStage`, `asksForStory`, `storyScaffold`, `unverifiedDetails` | Current pipeline assumes AI = candidate helper; Mock Interview reverses roles (AI = interviewer/evaluator, user = candidate). |
| **Study Mode** | `server/study.mjs`, `public/study-controller.mjs`, `public/study.js` | `buildPreparation`, `preparedFollowups`, card taxonomy, Studio view integration | No adaptive session state machine or mapping from evaluation gaps back to targeted study items. |
| **Question Routing & Intent** | `server/context.mjs`, `shared/interview-intent.mjs`, `shared/question.mjs`, `shared/followup.mjs`, `shared/turns.mjs` | `classifyQuestion`, `interviewFamily`, `splitCompoundQuestions`, `QuestionTurnBuffer`, `Endpointer` | Needs interviewer-side question generation, difficulty scaling, and follow-up depth budgeting per turn. |
| **Speech Recognition (ASR)** | `server/transcriber.mjs`, `server/streaming-asr.mjs`, `python/transcriber.py`, `python/streaming_worker.py`, `shared/streaming-client.mjs`, `public/pcm-worklet.js` | Entire local Whisper + opt-in Moonshine WS pipeline with automatic lossless fallback | Needs explicit candidate-turn microphone capture controls (push-to-talk / turn-end commit) and zero-audio-retention verification. |
| **Context Retrieval** | `server/context.mjs`, `server/interview-stories.mjs`, `server/candidate-facts.mjs` | `chunkTextWithBlocks`, `retrieveContext`, `retrieveStory`, `verifiedCredentialSet`, `authorizedYearBounds` | Reusable directly for profile-consistency checks and tailored interviewer questioning from candidate resume/opportunity. |
| **Candidate Profile** | `server/private-data-contract.mjs`, `server/generic-data.mjs`, `public/profile-import.mjs`, `fixtures/profile.synthetic.json`, `shared/cv-analyzer.mjs` | `parseProfilePackage`, `analyzeOpportunity`, `buildApprovedEvidenceInventory`, synthetic profile fixtures | Reusable as read-only grounding context for interviewer personalization and consistency verification. |
| **Job Opportunities** | `public/opportunities.mjs`, `shared/opportunity.mjs` | `loadOpportunitiesState`, `validateOpportunityInput`, active-opportunity selection & isolation | Needs read-only binding to a mock session snapshot so editing an opportunity later does not mutate past reports. |
| **Playbook & Prepared Answers** | `public/playbook-store.mjs`, `server/prepared.mjs`, `server/general-playbook.mjs`, `server/local-playbook.mjs` | `buildPlaybookEntries`, `overridesFor`, `matchPrepared` | Must be **strictly suppressed** during active mock turns (no-spoiler invariant); reusable only post-turn / post-session for study links. |
| **LLM Providers & Privacy** | `server/llm/router.mjs`, `server/llm/provider.mjs`, `server/llm/ollama.mjs`, `server/llm/groq.mjs`, `server/llm/privacy.mjs`, `server/llm/config.mjs`, `server/llm/cost.mjs`, `server/llm/usage.mjs` | `createLlmRouter`, `assertLlmProvider`, `STREAM_LIMITS`, `readResponseTextBounded`, `inspectCloudMessages`, budget tracker, `[LlmUsage]` logger | Needs a new explicit `purpose` namespace (`mock_interviewer`, `mock_evaluator`, `mock_report`) that defaults strictly to local Ollama whenever candidate resume/answers are present. |
| **Session Management** | `public/studio-views.mjs`, `shared/meeting-memory.mjs`, in-memory history in `public/app.js` | `MODULE_IDS` / `MODULE_META` shell registration, CSP-safe DOM rendering, localStorage schema versioning | No dedicated mock session state machine, timer state, or opt-in historical progress store with deletion controls. |
| **Answer Validation & Rubrics** | `server/factual-validator.mjs`, `server/eval-rubric.mjs`, `shared/cv-validator.mjs` | `findUnsupportedExperienceClaims`, `findEmployerViolation`, `findInflatedTenure`, `findUnsupportedMetricClaim`, `findUnsupportedCertificationClaim`, `evaluateAnswer`, `readability`, `isEnglishSpeech` | Directly provides deterministic profile-consistency and fabrication checks; needs an additive 10-dimension scoring aggregator combining deterministic checks with bounded LLM rubric scoring. |
| **PDF & Safe Export** | `server/cv-pdf.mjs` | `pdfkit` standard-font PDF rendering and input sanitization pattern | Needs a dedicated report PDF/JSON serializer (`server/mock-report-pdf.mjs`) reusing the same zero-bundled-fonts PDF strategy. |

---

## 2. Proposed Clean Architecture

To preserve InterviewLab's modular boundaries and zero-build frontend design, the AI Mock Interview module is split across four strictly bounded layers:

1. **Pure Domain Layer (`shared/mock-interview.mjs`, `shared/mock-rubric.mjs`):**
   - Zero HTTP, DOM, Ollama, or filesystem dependencies.
   - Defines session configuration schemas, state-machine transitions, timer calculations, deterministic STAR/structure/clarity/consistency checks, 10-dimension score normalization, and no-spoiler invariant guards.
2. **Server Orchestration & Evaluation Layer (`server/mock-interview.mjs`, `server/mock-evaluator.mjs`, `server/mock-report-pdf.mjs`):**
   - Generates interview plans and adaptive follow-up questions using the existing `LlmRouter` (`server/llm/router.mjs`).
   - Runs hybrid evaluation: deterministic factual/profile consistency checks (`server/factual-validator.mjs`, `server/eval-rubric.mjs`) execute **first** and constrain any LLM-generated rubric rationale and improved-answer suggestions.
   - Enforces the **No-Spoiler Gate** at the API contract level: `GET/POST` responses for an active turn never include `suggestedImprovedAnswer` or post-turn feedback until the turn transitions to `submitted` (and, in `end_only` feedback mode, until the session transitions to `completed`).
3. **LLM & Privacy Enforcement Layer (`server/llm/privacy.mjs`, `server/llm/router.mjs`):**
   - Reuses existing `LlmRouter`, circuit breaker, session budget caps, and `AbortSignal` cancellation.
   - Because mock interview answers, resumes, and opportunity descriptions contain candidate-owned data, all `mock_*` LLM calls **fail closed to local Ollama by default**. Cloud routing is disallowed whenever candidate profile/answer text is in scope and remains subject to the existing permanent release gates (`CLOUD_RELEASE_AUTHORIZED`, `SECURITY_EVIDENCE_VERIFIED`, `OWNER_RELEASE_AUTHORIZED`).
4. **Browser Studio Module (`public/mock-interview.mjs`, `public/mock-interview-store.mjs`, `public/mock-interview.css`):**
   - Registers `'mock-interview'` in `public/studio-views.mjs` (`MODULE_IDS` / `MODULE_META`), inheriting strict CSP (zero inline scripts/styles), WCAG 2.2 AA themes, and safe DOM construction (`createElement`/`textContent`).
   - Reuses existing local speech capture (`public/pcm-worklet.js`, `shared/streaming-client.mjs`, `/api/transcribe`, `/ws/asr`) only after explicit per-session microphone consent, discarding raw audio buffers immediately after transcript confirmation.

### Component Architecture Diagram

```mermaid
flowchart TB
  subgraph UI["Browser Studio Module (Strict CSP)"]
    Setup["Session Setup & Consent UI<br/>(public/mock-interview.mjs)"]
    Runner["Active Interview Runner & Timer<br/>(No-Spoiler View)"]
    ReportUI["Final Report & Progress Comparison"]
    LocalStore["Opt-in Local Session Store<br/>(public/mock-interview-store.mjs)"]
    Voice["Existing Local ASR Client<br/>(pcm-worklet.js / streaming-client.mjs)"]
  end

  subgraph Shared["Pure Domain Layer (shared/)"]
    StateMachine["Session State Machine & Contracts<br/>(shared/mock-interview.mjs)"]
    RubricDomain["10-Dimension Rubric & Evidence Rules<br/>(shared/mock-rubric.mjs)"]
    CVAnalyze["Existing CV / Opportunity Analyzer<br/>(shared/cv-analyzer.mjs)"]
  end

  subgraph Server["Local Express Server (127.0.0.1)"]
    API["Mock Interview Endpoints<br/>(/api/mock/*)"]
    Orchestrator["Interviewer & Adaptive Follow-Up Engine<br/>(server/mock-interview.mjs)"]
    Evaluator["Hybrid Deterministic + LLM Evaluator<br/>(server/mock-evaluator.mjs)"]
    Validators["Existing Factual & Rubric Validators<br/>(factual-validator.mjs, eval-rubric.mjs)"]
    PDF["Report PDF / JSON Exporter<br/>(server/mock-report-pdf.mjs)"]
    Router["Existing LLM Router & Privacy Gate<br/>(server/llm/router.mjs, privacy.mjs)"]
  end

  subgraph LocalRuntime["Local Services Only (Default)"]
    Ollama["Ollama (127.0.0.1:11434)"]
    ASR["Existing Whisper / Moonshine Workers"]
  end

  Setup --> StateMachine
  Runner --> API
  Runner <--> Voice
  Voice --> ASR
  ReportUI <--> LocalStore
  API --> Orchestrator
  API --> Evaluator
  API --> PDF
  Orchestrator --> StateMachine
  Orchestrator --> CVAnalyze
  Orchestrator --> Router
  Evaluator --> RubricDomain
  Evaluator --> Validators
  Evaluator --> Router
  Router --> Ollama
```

---

## 3. Session Lifecycle & State Machine

A mock interview session follows a strict finite state machine enforced in both `shared/mock-interview.mjs` and server endpoints to guarantee no-spoiler behavior, clean cancellation, and predictable recovery on timer expiration or browser refresh.

```mermaid
stateDiagram-v2
  [*] --> Configuring : Open AI Mock Interview
  Configuring --> Ready : Validate config + explicit consent
  Ready --> Asking : Start session (generate Question 1)
  Asking --> Answering : Question delivered (timer starts)
  Answering --> Submitting : Candidate submits answer OR timer expires
  Submitting --> EvaluatingTurn : Lock candidate answer (immutable)
  EvaluatingTurn --> TurnFeedback : feedbackMode == immediate
  EvaluatingTurn --> NextDecision : feedbackMode == end_only
  TurnFeedback --> NextDecision : Candidate advances
  NextDecision --> Asking : Follow-up probe OR next planned question
  NextDecision --> GeneratingReport : All questions done OR duration elapsed OR user finishes early
  GeneratingReport --> Completed : 10-dim report & study links ready
  Answering --> Aborted : User cancels session
  EvaluatingTurn --> Aborted : User cancels session
  Completed --> Deleted : User deletes session data
  Aborted --> Deleted : User deletes session data
  Deleted --> [*]
```

### Turn Interaction Sequence (Text or Local Voice)

```mermaid
sequenceDiagram
  participant C as Candidate (Browser UI)
  participant ASR as Local ASR (Optional)
  participant API as /api/mock/* (Express)
  participant Eng as Mock Engine & Evaluator
  participant Val as Factual Validator
  participant LLM as Local Ollama (via LlmRouter)

  C->>API: POST /api/mock/sessions (config, opportunitySnapshot, profileSnapshot)
  API->>Eng: Validate schema & build session plan
  Eng->>LLM: Generate Question 1 (role=interviewer, no candidate answer hints)
  LLM-->>Eng: Question 1 text
  Eng-->>API: Session created (state=Answering, spoilers=omitted)
  API-->>C: Render Question 1 + start turn timer

  alt Voice input (opt-in consent granted)
    C->>ASR: Stream local PCM (/ws/asr) or audio blob (/api/transcribe)
    ASR-->>C: Final transcript (raw audio discarded immediately)
  end

  C->>API: POST /api/mock/sessions/:id/turns/:turnId/submit (candidateAnswer, elapsedMs)
  API->>Eng: Lock turn (state=EvaluatingTurn)
  Eng->>Val: Run deterministic profile-consistency, STAR, & fabrication checks
  Val-->>Eng: Deterministic findings + verified profile evidence IDs
  Eng->>LLM: Evaluate 10 dimensions grounded strictly in candidateAnswer + profileSnapshot
  LLM-->>Eng: Structured JSON evaluation + follow-up decision
  Eng->>Val: Validate suggestedImprovedAnswer contains zero invented claims
  alt feedbackMode == immediate
    API-->>C: Turn feedback + evidence quotes + next question/follow-up
  else feedbackMode == end_only
    API-->>C: Next question/follow-up ONLY (feedback withheld until Completed)
  end
```

---

## 4. Planned Data Contracts

All payloads enforce strict size bounds, prototype-pollution rejection (`__proto__`, `constructor`, `prototype`), and controlled enums.

### 4.1 `MockSessionConfig`
```json
{
  "schemaVersion": 1,
  "interviewType": "technical",
  "language": "en-US",
  "durationMinutes": 30,
  "seniority": "senior",
  "difficulty": "standard",
  "questionCount": 6,
  "interactionMode": "text",
  "adaptiveQuestions": true,
  "followUpDepth": 1,
  "timedResponseSeconds": 180,
  "feedbackMode": "end_only",
  "useResumeContext": true,
  "opportunityId": "opp_example_123",
  "customTopics": [],
  "consent": {
    "microphoneRecording": false,
    "persistLocalHistory": false
  }
}
```
- `interviewType`: `"recruiter_screening" | "technical" | "behavioral" | "system_design" | "coding" | "project_deep_dive" | "custom"`
- `language`: `"en-US" | "pt-BR"`
- `seniority`: `"junior" | "mid" | "senior" | "staff_principal"`
- `difficulty`: `"foundational" | "standard" | "challenging"`
- `interactionMode`: `"text" | "voice"`
- `feedbackMode`: `"immediate" | "end_only"`

### 4.2 `MockTurnRecord`
```json
{
  "turnId": "turn_01",
  "index": 1,
  "kind": "primary",
  "parentTurnId": null,
  "competency": "distributed_systems_tradeoffs",
  "promptText": "Describe how you would prevent duplicate billing events in an asynchronous order pipeline.",
  "askedAt": "2026-12-24T12:00:00.000Z",
  "submittedAt": "2026-12-24T12:02:14.000Z",
  "elapsedSeconds": 134,
  "inputChannel": "text",
  "candidateAnswer": "I would use a transactional outbox with idempotency keys persisted in the same SQL transaction...",
  "evaluation": null
}
```
- `evaluation` remains `null` while `state === "Answering"`.

### 4.3 `MockTurnEvaluation` (10 Dimensions, Evidence-Grounded)
```json
{
  "rubricVersion": "mock-v1",
  "dimensions": {
    "technicalAccuracy": { "score": 4, "applicable": true, "justification": "Correctly paired transactional outbox with idempotency keys.", "answerEvidence": ["transactional outbox with idempotency keys"] },
    "communicationClarity": { "score": 4, "applicable": true, "justification": "Clear logical sequence from write path to consumer deduplication.", "answerEvidence": ["persisted in the same SQL transaction"] },
    "answerRelevance": { "score": 5, "applicable": true, "justification": "Directly answered duplicate billing prevention.", "answerEvidence": ["prevent duplicate billing"] },
    "problemSolving": { "score": 4, "applicable": true, "justification": "Identified atomicity boundary between state write and event publish.", "answerEvidence": ["same SQL transaction"] },
    "technicalDepth": { "score": 3, "applicable": true, "justification": "Did not yet address poison messages or dead-letter handling.", "answerEvidence": [] },
    "languageProficiency": { "score": 4, "applicable": true, "justification": "Clear technical English phrasing with minor article omissions.", "answerEvidence": ["same SQL transaction"] },
    "starStructure": { "score": null, "applicable": false, "justification": "Pure conceptual technical question; STAR not required.", "answerEvidence": [] },
    "evidenceBasedExperience": { "score": null, "applicable": false, "justification": "No personal project example requested on this turn.", "answerEvidence": [] },
    "profileConsistency": { "score": 5, "applicable": true, "justification": "Zero contradictions with active synthetic profile.", "answerEvidence": [] },
    "engineeringTradeoffs": { "score": 3, "applicable": true, "justification": "Mentioned consistency benefit but omitted outbox polling latency trade-off.", "answerEvidence": [] }
  },
  "deterministicFlags": [],
  "strengths": ["Clear atomicity reasoning using outbox + idempotency key."],
  "improvements": ["Explain consumer retry/DLQ behavior and outbox polling latency trade-offs."],
  "suggestedImprovedAnswer": {
    "text": "...",
    "groundedOnlyInCandidateProfile": true,
    "validationPassed": true
  },
  "knowledgeGaps": ["dead_letter_queue_handling", "outbox_relay_latency_tradeoffs"]
}
```

### 4.4 `MockSessionReport`
```json
{
  "schemaVersion": 1,
  "sessionId": "mock_a1b2c3d4",
  "completedAt": "2026-12-24T12:28:00.000Z",
  "config": {},
  "opportunityTitle": "Senior Backend Engineer (ExampleWorks)",
  "overallScore": 78,
  "dimensionAverages": {},
  "strengths": [],
  "improvementOpportunities": [],
  "turnFeedback": [],
  "technicalKnowledgeGaps": [],
  "studyRecommendations": [
    { "topic": "Outbox Relay & Dead-Letter Queues", "targetModule": "study", "reason": "Missed in Turn 1 trade-off follow-up." }
  ],
  "progressComparison": {
    "previousSessionId": null,
    "dimensionDeltas": {}
  }
}
```

---

## 5. Evaluation Strategy (Hybrid Deterministic + Bounded LLM)

To avoid ungrounded LLM grading and prevent hallucinations in suggested answers:

1. **Deterministic Pre-Pass (Zero LLM Calls):**
   - Reuses `server/factual-validator.mjs` (`findUnsupportedExperienceClaims`, `findEmployerViolation`, `findInflatedTenure`, `findUnsupportedMetricClaim`, `findUnsupportedCertificationClaim`) to compare candidate answers against the active profile snapshot (`profileConsistency`).
   - Reuses `server/eval-rubric.mjs` (`readability`, `isEnglishSpeech`) for objective pacing, readability, and language checks.
   - Applies deterministic STAR component detection (Situation, Task, Action, Result cues) for behavioral and project deep-dive turns.
2. **Bounded Structured LLM Evaluation (Local Ollama Default):**
   - Receives only the question, candidate answer, deterministic findings, and bounded relevant profile evidence excerpts (`server/context.mjs`).
   - Must output strict JSON adhering to the 10-dimension schema; every non-null score requires a justification referencing actual quotes or omissions from `candidateAnswer`.
   - If the LLM omits required evidence citations or emits malformed JSON, the evaluator falls back cleanly to deterministic scoring + an explicit `partial_evaluation` badge rather than inventing scores.
3. **Post-Generation Grounding Gate on Suggested Improved Answers:**
   - Any `suggestedImprovedAnswer` generated by the model passes through `validatePersonalAnswer()` / `factual-validator.mjs` against the candidate's actual resume and answer. If the suggestion introduces an employer, certification, tenure, or metric absent from the candidate's profile, it is rejected and replaced with a structured coaching outline ("How to strengthen this answer using your verified experience").

---

## 6. Privacy & Security Invariants

1. **Synthetic distribution:** Public tests and fixtures use strictly fictional profiles (`fixtures/profile.synthetic.json`); zero real candidate data is shipped.
2. **Zero audio retention by default:** Voice mode streams PCM or short audio segments strictly to `127.0.0.1` (`server/streaming-asr.mjs` / `server/transcriber.mjs`), extracts finalized text, and discards audio buffers immediately—never writing `.wav`/`.webm` recordings to disk.
3. **Explicit consent:** Recording requires explicit microphone consent before capture; local history persistence (`localStorage`) is opt-in and defaults to session-only memory.
4. **Session deletion:** Users can delete any individual mock session or wipe all stored mock history in one action (clearing both in-memory server state and browser storage).
5. **Local-first & cloud gate preservation:** Local Ollama remains the default provider. All existing cloud gates (`CLOUD_RELEASE_AUTHORIZED = false`, `SECURITY_EVIDENCE_VERIFIED = false`, `OWNER_RELEASE_AUTHORIZED = false`), `inspectCloudMessages()`, and metadata-only logging (`server/log.mjs`, `server/llm/usage.mjs`) remain untouched and enforced.
6. **Strict No-Spoiler Isolation:** During `Asking` and `Answering`, the UI hides Copilot prepared-answer drawers and the server omits evaluation/improved answers from active-turn responses.
7. **Responsible-use separation:** The UI clearly labels AI Mock Interview as a self-paced practice simulator distinct from live selection processes and reminds users to follow assessment and interview rules.

---

## 7. Technical Risks & Mitigations

| Risk | Severity | Mitigation |
| --- | --- | --- |
| **Small local LLM (e.g., `qwen2.5:3b`) emitting malformed evaluation JSON** | High | Strict JSON schema parser with bounded retry (max 1) and deterministic fallback scoring (`server/eval-rubric.mjs`) so sessions never crash. |
| **Suggested improved answers inventing candidate metrics or employers** | High | Mandatory post-generation pass through `server/factual-validator.mjs`; reject fabricated claims and emit a non-fabricating structural template instead. |
| **Accidental leakage of candidate answers to external cloud endpoints** | Critical | All `mock_*` LLM purposes default strictly to local Ollama and are denied by `server/llm/privacy.mjs` whenever candidate-owned text is present. |
| **Latency on CPU-bound Ollama during immediate feedback mode** | Medium | Stream interviewer questions; keep `end_only` feedback as default for realistic pacing; show clear progress states and cooperative cancellation (`AbortSignal`). |
| **Voice capture accidentally capturing interviewer audio or persisting recordings** | Medium | Dedicated candidate-microphone capture path (no tab-audio loopback needed in mock mode), explicit consent toggle, and zero-disk-write invariant verified by tests. |
| **Browser storage quota overflow on long session histories** | Low | Cap stored summaries (e.g., 25 sessions), omit raw audio, handle `QuotaExceededError` gracefully without losing the active report view. |
