# Feature Specification: AI Mock Interview (Planned)

> **Status:** Functional & Technical Specification Only — **Not Implemented** in `v3.7.0-rc.3`.  
> **Companion Documents:** [docs/roadmap.md](../roadmap.md) · [docs/architecture/mock-interview.md](../architecture/mock-interview.md)

---

## 1. Purpose & Positioning

**AI Mock Interview** is a planned training module that reverses InterviewLab's interactive flow: **the AI conducts the interview and the user answers as the candidate**. Its goal is deliberate, realistic practice with evidence-based coaching—helping engineers sharpen technical precision, STAR storytelling, trade-off articulation, and spoken fluency in English (US) or Portuguese (BR) while preserving InterviewLab's local-first privacy guarantees.

**Clear Usage Boundary:** AI Mock Interview is a **self-paced rehearsal simulator**. It is intentionally separated from live interviews and assessments, enforces a no-spoiler mode while answering, and expects users to respect the rules and integrity policies of every employer and assessment platform.

---

## 2. Functional Requirements

### FR-01 — Supported Interview Types (7 Modes)
The user must be able to configure and start a mock session in any of the following seven modes:
1. **Recruiter Screening:** Background overview, role motivation, communication clarity, logistics/expectations alignment (grounded in user-supplied profile only).
2. **Technical Interview:** Core language, runtime, database, testing, and debugging concepts matched to seniority and target stack.
3. **Behavioral Interview:** Past engineering situations evaluated for STAR structure, ownership, collaboration, and conflict resolution.
4. **System Design:** Requirements clarification, architecture decomposition, scalability, reliability, data modeling, and explicit engineering trade-offs.
5. **Coding Interview:** Problem decomposition, algorithmic complexity, edge cases, code structure, and optional local sanity check integration (`server/csharp-check.mjs` / `shared/coding.mjs`).
6. **Project Deep Dive:** Deep technical questioning anchored specifically on projects listed in the user's supplied resume/profile.
7. **Custom Interview:** User-defined topic list, competency focus, or pasted job description for targeted rehearsal.

### FR-02 — Session Configuration Controls
Before starting a session, the user can configure:
- **Language:** English (`en-US`) or Portuguese (`pt-BR`), applied consistently to interviewer prompts, follow-ups, and report output.
- **Duration:** Configurable session length (e.g., `15`, `30`, `45`, or `60` minutes).
- **Seniority:** `Junior`, `Mid-Level`, `Senior`, or `Staff / Principal`.
- **Difficulty:** `Foundational`, `Standard`, or `Challenging`.
- **Question Count:** Explicit target number of primary questions (bounded, e.g., `3–12`).
- **Opportunity Selection:** Optional binding to an existing opportunity saved in `public/opportunities.mjs` (snapshotted at session start).
- **Resume-Based Personalization:** Toggle to ground questions and consistency checks in the active candidate profile/resume (works cleanly with `fixtures/profile.synthetic.json`).
- **Interaction Mode:** `Text` (default) or `Voice` (opt-in local microphone transcription reusing existing local Whisper/Moonshine ASR).
- **Adaptive Questioning:** Toggle allowing the interviewer to adjust subsequent question depth/focus based on earlier candidate responses.
- **Follow-Up Probing:** Configurable follow-up depth (`0`, `1`, or `2` probing follow-ups per primary question when an answer is shallow, ambiguous, or skips trade-offs).
- **Timed Response Simulation:** Optional per-question countdown timer (e.g., `60–300 s`, or untimed) with gentle visual cues and clean auto-lock/prompt on expiry.
- **Feedback Timing:** `Immediate` (per-turn feedback shown strictly *after* submitting that turn) or `End of Session Only` (default, mimicking a real interview without interrupting flow).

### FR-03 — Active Interview Execution & No-Spoiler Invariant
- Displays one active question (or follow-up) at a time with progress indicator (question `N / M`), remaining session/turn timer, and clear submit/skip/end-early controls.
- **No-Spoiler Rule:** While a turn is open (`Answering`), suggested answers, Playbook entries, and evaluation scores must NOT be displayed or returned in API payloads.
- In `Voice` mode, users see their live/final local transcript and may confirm or edit minor ASR typos before submitting the turn.

### FR-04 — Evidence-Based 10-Dimension Evaluation
After each submitted answer (or during report synthesis), the evaluator scores applicable dimensions on a transparent `1–5` scale (marking non-applicable dimensions `N/A` rather than penalizing unfairly):
1. **Technical Accuracy** — Correctness of concepts, mechanisms, and terminology.
2. **Communication Clarity** — Structure, conciseness, logical flow, and signal-to-noise ratio.
3. **Answer Relevance** — Directness in addressing the actual question asked.
4. **Problem-Solving** — Decomposition, edge-case awareness, root-cause thinking, and verification strategy.
5. **Technical Depth** — Appropriate depth for the selected seniority and difficulty level.
6. **English Grammar & Vocabulary** — Evaluated on `en-US` sessions for natural technical phrasing, grammar, and clarity (on `pt-BR` sessions, evaluates clear professional Portuguese register and technical vocabulary).
7. **STAR Structure** — Presence and balance of Situation, Task, Action, and Result (applicable on behavioral and project deep-dive turns).
8. **Evidence-Based Professional Experience** — Specificity of concrete actions and outcomes stated by the candidate without vagueness.
9. **Consistency with Candidate Profile** — Deterministic verification against the active resume/profile (`server/factual-validator.mjs`), flagging contradictions or unsupported claims.
10. **Engineering Trade-Offs** — Ability to articulate alternatives, constraints, failure modes, and why one design was chosen over another.

**Anti-Fabrication Rule:** Every score justification must cite concrete phrases or explicit omissions from the candidate's actual answer. Neither feedback nor suggested improved answers may invent employers, years of experience, certifications, or business metrics absent from the candidate's profile.

### FR-05 — Final Performance Report & Export
Upon session completion (or early finish with at least one answered turn), generate a structured report containing:
1. **Overall Performance:** Composite score (`0–100`), session metadata, and per-dimension averages.
2. **Strengths:** Top concrete strengths backed by turn references.
3. **Improvement Opportunities:** Prioritized actionable areas for the next rehearsal.
4. **Question-by-Question Feedback:** Original question, candidate answer, per-dimension ratings, and evidence-backed justifications.
5. **Suggested Improved Answers:** Profile-grounded stronger phrasings validated through `server/factual-validator.mjs` (or structural coaching outlines when profile evidence is missing).
6. **Technical Knowledge Gaps:** Concise list of missed concepts or weak trade-off areas.
7. **Personalized Study Recommendations:** Direct suggestions mapped to Study Center topics or Playbook entries.
8. **Historical Progress Comparison:** Optional comparison against prior locally saved sessions (dimension deltas over time) when local persistence is enabled.
9. **Optional Export:** Export the completed report as sanitized **JSON** or ATS/readable **PDF** (generated locally via `pdfkit` using built-in standard PDF fonts).

### FR-06 — Privacy & Session Lifecycle Controls
- Explicit opt-in consent before enabling microphone capture or persisting session history in browser storage.
- One-click deletion of individual mock sessions and "Delete all mock interview history" control.
- Zero raw audio persistence by default.

---

## 3. Non-Functional Requirements

| ID | Category | Requirement |
| --- | --- | --- |
| **NFR-01** | **Local-First & Offline** | Full workflow runs on `127.0.0.1` using local Ollama (`qwen2.5:3b` or configured local model) and optional local Whisper/Moonshine ASR with zero external network calls. |
| **NFR-02** | **Security & CSP** | Complies strictly with existing `server/security.mjs` (`Host`/`Origin`/`Sec-Fetch-Site`, `Cache-Control: no-store`, strict CSP with zero inline scripts/styles, safe DOM construction without `innerHTML`). |
| **NFR-03** | **Privacy & Logging** | Zero candidate answers, resumes, or transcripts written to default logs (`server/log.mjs`, `server/llm/usage.mjs`); existing cloud release gates remain closed and untouched. |
| **NFR-04** | **Deterministic Safety** | Profile-consistency checks and anti-fabrication guards run deterministically in Node (`shared/` + `server/factual-validator.mjs`) independent of LLM compliance. |
| **NFR-05** | **Bounded Latency & Cancellation** | Every LLM request supports `AbortSignal` cancellation, bounded timeouts, and graceful degradation to deterministic scoring if the local model times out or outputs invalid JSON. |
| **NFR-06** | **Accessibility & Responsiveness** | Keyboard-operable controls, WCAG 2.2 AA contrast across all 4 themes (`Light`, `Dark`, `Dracula`, `Monokai`), zero horizontal overflow from `320 px` to `1920 px`. |
| **NFR-07** | **Zero New Production Dependencies** | Built strictly on existing runtime dependencies (`express`, `ws`, `pdfkit`) and native Node 22 / browser APIs. |

---

## 4. Acceptance Criteria (Module Release Bar)

1. All 7 interview types execute end-to-end with `fixtures/profile.synthetic.json` in `INTERVIEWLAB_DATA_MODE=generic` and `LLM_MODE=local`.
2. Both `en-US` and `pt-BR` sessions generate prompts, follow-ups, evaluations, and reports in the selected language.
3. No-spoiler invariant holds at both API and DOM levels: zero suggested answers or rubric feedback appear before turn submission (and before session completion in `end_only` mode).
4. Profile-consistency validator catches at least: unsupported employer claim, unsupported certification, inflated tenure, and fabricated metric inside both candidate answers and model-proposed improved answers.
5. Voice mode requires explicit consent, reuses local ASR, and writes `0` audio files to disk.
6. Deleting a session or clearing history removes all persisted mock data from memory and browser storage.
7. PDF and JSON report exports validate cleanly, contain zero stack traces or paths, and require zero external fonts or services.
8. All existing `585` Node tests and `26` Python tests continue passing with zero regressions.

---

## 5. Testing Strategy

- **Pure Domain Unit Tests (`tests/mock-interview-domain.test.mjs`):** State machine transitions, config validation, timer boundary math, no-spoiler payload redaction, prototype-pollution rejection, and 10-dimension score aggregation.
- **Deterministic Evaluation & Anti-Fabrication Tests (`tests/mock-evaluator.test.mjs`):** STAR detection, profile-consistency contradiction cases, malformed LLM JSON fallback, and rejection of fabricated claims in suggested improved answers.
- **HTTP API & Privacy Boundary Tests (`tests/mock-interview-api.test.mjs`):** Full lifecycle over loopback Express with stubbed Ollama provider, confirming `Cache-Control: no-store`, `0` external cloud calls, `0` content leakage in logs, and clean cancellation on abort.
- **Report Export Tests (`tests/mock-report-export.test.mjs`):** JSON schema stability, `pdfkit` PDF generation validity, and progress-delta calculations across multiple synthetic sessions.
- **Real Headless Chromium E2E Tests (`tests/mock-interview-browser.test.mjs`):** Setup -> active timed question (verifying no spoilers) -> submit -> report -> session deletion across dark/light themes and mobile/desktop viewports (`320 px`–`1366 px`), using `teardownResources()` for resilient cleanup.

---

## 6. Incremental Implementation Plan (Small, Independent PRs)

Each PR delivers a vertical, independently verifiable slice without touching permanent cloud gates or breaking existing features.

| PR | Scope & Deliverables | Key Acceptance Criteria | Dedicated Tests |
| --- | --- | --- | --- |
| **PR-M1** | **Domain Contracts & State Machine** (`shared/mock-interview.mjs`, `shared/mock-rubric.mjs`) | Validated `MockSessionConfig` (7 types, 2 languages, all 12 controls), deterministic state transitions, no-spoiler sanitizer, 10-dimension aggregator. | `tests/mock-interview-domain.test.mjs` |
| **PR-M2** | **Interviewer Engine & Loopback API** (`server/mock-interview.mjs`, `/api/mock/sessions*` in `server/app.mjs`) | Start/submit/finish/delete session endpoints via `LlmRouter` (local-only default), adaptive follow-up generation, opportunity & synthetic profile snapshots, zero spoilers on open turns. | `tests/mock-interview-api.test.mjs` |
| **PR-M3** | **Studio UI — Text Mock Runner** (`public/mock-interview.mjs`, `public/mock-interview.css`, `public/studio-views.mjs`) | Setup form, active question runner, countdown timer, immediate vs. end-only feedback toggle, strict CSP, 4 themes, responsive `320 px`–`1920 px`. | `tests/mock-interview-browser.test.mjs` (core text journey) |
| **PR-M4** | **Hybrid 10-Dimension Evaluator & Anti-Fabrication Gate** (`server/mock-evaluator.mjs`) | Deterministic pre-pass (`factual-validator.mjs` + `eval-rubric.mjs`) + bounded JSON LLM scoring + post-generation validation of suggested improved answers + graceful deterministic fallback. | `tests/mock-evaluator.test.mjs` |
| **PR-M5** | **Final Performance Report & Study Recommendations** (`public/mock-interview.mjs`, integration with `Study Center` & `Playbook`) | Complete 9-section report UI (overall score, strengths, improvements, Q-by-Q feedback, grounded suggestions, gaps, study links). | `tests/mock-interview-browser.test.mjs` (report assertions) |
| **PR-M6** | **Local Voice Input Integration** (`public/mock-interview.mjs` reusing `pcm-worklet.js`, `streaming-client.mjs`, `/api/transcribe`, `/ws/asr`) | Opt-in microphone consent, transcript review before turn submit, automatic Whisper fallback, zero audio files written to disk. | `tests/mock-interview-voice.test.mjs` (synthetic PCM + stub worker) |
| **PR-M7** | **Opt-In Local History, Progress Comparison & Deletion** (`public/mock-interview-store.mjs`) | Opt-in local persistence (bounded capacity), dimension-by-dimension progress deltas across sessions, single-session and wipe-all deletion, `QuotaExceededError` resilience. | `tests/mock-interview-store.test.mjs` |
| **PR-M8** | **Optional PDF & JSON Report Export** (`server/mock-report-pdf.mjs`, `POST /api/mock/report/pdf`) | Sanitized JSON download and standard-font `pdfkit` PDF report export matching `server/cv-pdf.mjs` security headers and size bounds. | `tests/mock-report-export.test.mjs` |
