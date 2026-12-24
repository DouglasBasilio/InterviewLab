# InterviewLab (v3.7.0-rc.3)

**Local-first interview preparation, deterministic factual grounding, strategic resume alignment, and optional offline speech/LLM workspace.**

> **Status & Licensing Notice:** This repository contains the public portfolio edition (`3.7.0-rc.3`) of InterviewLab. `package.json` remains `"private": true`, **no open-source license has been granted** (source code is publicly available for inspection; see [License](#license) and [THIRD_PARTY.md](THIRD_PARTY.md)), and permanent cloud inference release gates remain closed (`CLOUD_RELEASE_AUTHORIZED = false`, `SECURITY_EVIDENCE_VERIFIED = false`, `OWNER_RELEASE_AUTHORIZED = false`). See [PRIVACY.md](PRIVACY.md) and [SECURITY.md](SECURITY.md) for privacy and threat-model details.

---

## Project Overview

InterviewLab is a single-user, loopback-only Node.js and browser web application designed to support structured technical interview preparation, resume-to-role alignment, spoken practice, and engineering concept review without requiring cloud accounts or sending personal candidate data to external services.

Out of the box, InterviewLab runs in **generic mode** (`INTERVIEWLAB_DATA_MODE=generic`) and **local-only LLM mode** (`LLM_MODE=local`, `LLM_CLOUD_ENABLED=0`). It ships with zero personal candidate records and includes a purely synthetic fixture (`fixtures/profile.synthetic.json`) so reviewers can exercise the full workflow safely.

---

## Problem Statement

Preparing for senior software engineering interviews typically splits across disconnected notes, static flashcards, unverified LLM chats, and ad-hoc resume edits. Generic LLM chats introduce three recurring engineering risks:

1. **Unverified fabrication:** Models readily invent years of experience, certifications, employers, or quantified achievements that do not exist in a candidate's actual background.
2. **Privacy leakage:** Pasting resumes, compensation details, internal project descriptions, or transcripts into hosted AI tools exposes sensitive personal and confidential data.
3. **Weak operational discipline:** Real-time speech capture, multi-turn follow-up tracking, and deterministic fallback behavior are rarely engineered with bounded memory, strict CSP, or verifiable security invariants.

InterviewLab addresses these gaps with a local-first architecture where deterministic guards, evidence inventories, and fail-closed privacy boundaries sit in front of—and validate the output of—every model call.

---

## Key Features

- **Local-First Practice Workspace (`public/index.html`, `public/app.js`, `public/studio-views.mjs`):**
  - Adaptive multi-module Studio shell (`Copilot`, `Session History`, `Opportunities`, `Professional Profile`, `Playbook`, `Study Center`, `CV Generator`, and `Settings`) with Workspace/Focus layouts and four accessible themes (`Light`, `Dark`, `Dracula`, `Monokai`) validated against WCAG 2.2 AA contrast thresholds.
  - Native Document Picture-in-Picture (`public/pip.mjs`) overlay with strict CSP (`style-src 'self'`, zero inline styles) and synchronized theme/font controls.
- **Deterministic Grounding & Factual Validation (`server/factual-validator.mjs`, `server/candidate-facts.mjs`, `server/interview.mjs`):**
  - Enforces evidence-based responses from candidate-supplied resume and playbook text—job descriptions never act as proof of candidate experience.
  - Detects false premises (unverified employers, certifications, leadership scale, inflated tenure, unsupported metrics, and compensation leaks) and separates natural spoken wording from internal verification notes.
  - Supports conceptual streaming with `risk-gated-clause` validation and buffered validation for personal turns so unverified personal claims are intercepted before display.
- **Strategic Resume Analysis & Tailoring (`/cv.html`, `shared/cv-analyzer.mjs`, `shared/cv-tailor.mjs`, `shared/cv-validator.mjs`, `server/cv-pdf.mjs`):**
  - Deterministic clause-aware job analysis, requirement prioritization, six-state evidence matching (`direct`, `transferable`, `partial`, `needs_confirmation`, `conflicting`, `unsupported`), and ATS-friendly PDF generation via `pdfkit` using standard built-in PDF fonts.
  - Optional single-call local Ollama refinement (`POST /api/cv/align`, `server/cv-ai.mjs`) constrained to an evidence-ID selection schema—free-form AI prose is structurally rejected.
- **Opportunity & Playbook Management (`public/opportunities.mjs`, `public/playbook-store.mjs`):**
  - Opportunity CRUD persisted locally in browser storage with active-role isolation, manual override preservation, archive/restore lifecycle, and per-opportunity playbook overrides.
- **Optional Local Speech Recognition (`server/transcriber.mjs`, `server/streaming-asr.mjs`, `python/transcriber.py`, `python/streaming_worker.py`):**
  - Default batch local transcription via `faster-whisper` and opt-in provisional streaming captions (`STREAMING_CAPTIONS=1`) via `moonshine-voice` over a loopback WebSocket gateway (`/ws/asr`) with automatic lossless fallback to Whisper.
- **Layered LLM Provider & Privacy Architecture (`server/llm/`):**
  - Local Ollama adapter (`server/llm/ollama.mjs`) as the default provider, plus an optional Groq adapter (`server/llm/groq.mjs`) behind closed permanent production release gates, canonical topic allowlisting (`116` audited topics in `server/llm/privacy.mjs`), session budget/rate caps, and pre-visible-output `Groq -> Ollama` fallback.
- **Coding & Meeting Practice Modes (`server/coding.mjs`, `server/meeting.mjs`, `server/csharp-check.mjs`):**
  - Structured coding answer planning, code repair, optional local C# compilation sanity check, and meeting-mode clarification helpers.

---

## Architecture Overview

InterviewLab separates pure domain logic (`shared/`), HTTP/WebSocket orchestration and validation (`server/`), LLM provider adapters (`server/llm/`), browser UI controllers (`public/`), and optional local Python speech workers (`python/`).

### System Architecture

```mermaid
flowchart LR
  subgraph Browser["Browser UI (127.0.0.1, strict CSP)"]
    UI["Studio Shell & Modules<br/>(public/app.js, studio-views.mjs)"]
    CVUI["CV & Study & Playbook<br/>(cv.js, study-controller.mjs, playbook.mjs)"]
    Audio["AudioWorklet / MediaRecorder<br/>(pcm-worklet.js, streaming-client.mjs)"]
    Store["Local Browser Storage<br/>(opportunities, overrides, theme)"]
  end

  subgraph Server["Local Express + WS Server (server/index.mjs, server/app.mjs)"]
    Guard["Loopback Security Layer<br/>(Host/Origin/Fetch-Metadata, CSP)"]
    Routes["REST & NDJSON APIs<br/>(/api/answer*, /api/cv/*, /api/transcribe)"]
    Domain["Deterministic Core<br/>(context, prepared, factual-validator, cv-*)"]
    Router["LLM Router & Privacy Gate<br/>(server/llm/router.mjs, privacy.mjs, config.mjs)"]
    ASR["ASR Bridge & WS Gateway<br/>(transcriber.mjs, streaming-asr.mjs)"]
  end

  subgraph LocalServices["Optional Local Processes (Loopback Only)"]
    Ollama["Ollama HTTP API<br/>(127.0.0.1:11434)"]
    PyASR["Python ASR Workers<br/>(faster-whisper / moonshine-voice)"]
  end

  subgraph CloudGate["Optional Cloud Provider (Gated OFF by Default)"]
    Groq["Groq API<br/>(https://api.groq.com/openai/v1)"]
  end

  UI --> Guard
  CVUI --> Guard
  Audio -- "PCM WS (/ws/asr) or audio POST" --> Guard
  UI <--> Store
  Guard --> Routes
  Guard --> ASR
  Routes --> Domain
  Domain --> Router
  ASR --> PyASR
  Router -- "Default: 100% local" --> Ollama
  Router -. "Requires all release + consent + canonical gates" .-> Groq
```

### Question Routing, Privacy Boundary, and Factual Validation Flow

```mermaid
flowchart TD
  Q["Incoming Question / Final Transcript"] --> Norm["Normalize & Turn Grouping<br/>(shared/turns.mjs, shared/question.mjs)"]
  Norm --> Prep{"Prepared Bank or<br/>Deterministic Guard Hit?"}
  Prep -- "Yes (direct / gap / false premise)" --> SafeOut["Immediate Deterministic Reply<br/>(0 LLM calls)"]
  Prep -- "No" --> Ctx["Context Classification & Scoped Retrieval<br/>(server/context.mjs)"]
  Ctx --> Policy{"Cloud Authorized AND<br/>Canonical Generic Concept?"}
  Policy -- "No (default: local, personal,<br/>coding, ambiguous, or gate closed)" --> Local["Local Ollama Adapter<br/>(server/llm/ollama.mjs)"]
  Policy -- "Yes (server-authored canonical prompt only)" --> Inspect["inspectCloudMessages()<br/>(zero raw user text / zero secrets)"]
  Inspect -- "Passed" --> Cloud["Groq Adapter<br/>(locked URL, redirect: error)"]
  Inspect -- "Blocked" --> Local
  Cloud -- "Pre-visible failure & fallback=local" --> Local
  Cloud --> Val["Factual Validator<br/>(risk-gated-clause / buffered)"]
  Local --> Val
  Val --> Stream["NDJSON Stream / JSON Response<br/>(server/llm/transport.mjs)"]
```

---

## Technology Stack

- **Runtime & Backend:** Node.js `>= 22.13.0` (verified on `22.19.0`), ES Modules (`"type": "module"`), Express `5.1.0`, `ws` `8.23.0`, `multer` `2.0.2`, `dotenv` `16.6.1`.
- **Resume Parsing & PDF Generation:** `pdfjs-dist` `6.4.299` (PDF text extraction) and `pdfkit` `0.20.2` (ATS-friendly PDF generation with built-in standard PDF fonts).
- **Frontend:** Vanilla HTML/CSS/ES Modules with zero frontend build step, Web Workers (`public/cv-tailor-worker.mjs`, `public/settings-resume-worker.mjs`), AudioWorklet (`public/pcm-worklet.js`), and native Document Picture-in-Picture.
- **Optional Local Speech Recognition:** Python `3.11+` (`faster-whisper` in `python/requirements.txt`; optional `moonshine-voice` in `python/requirements-streaming.txt`).
- **Optional Local LLM:** Separately installed [Ollama](https://ollama.com/) on `http://127.0.0.1:11434` (default model `qwen2.5:3b`).
- **Testing & Governance:** Built-in `node:test`, `node:assert/strict`, Python `unittest`, custom zero-dependency CDP Chromium harness (`tests/helpers/chromium.mjs`), workflow policy checker (`scripts/check-workflows.mjs`), source allowlist/manifest verifiers (`scripts/generate-manifest.py`, `verify-source.py`), and privacy guard (`scripts/public-source-guard.mjs`).

---

## AI-Assisted Development

InterviewLab is built with an engineering workflow centered on **deterministic verification around AI-assisted changes**:

- **Design-by-Contract AI boundaries:** Whenever an LLM is invoked—for interview concept answers or optional CV summary prioritization—deterministic code defines the allowed input scope, schema contract, and output validation rules.
- **Structural elimination of hallucination classes:** High-risk claims (employers, tenure intervals, certifications, compensation, strict technology mentions) are validated in pure domain modules (`shared/cv-validator.mjs`, `server/factual-validator.mjs`, `server/eval-rubric.mjs`) rather than relying on prompt wording alone.
- **Regression-first safety net:** Every architectural decision (ADRs in `docs/adr/`), security hardening pass, and UI workflow is backed by offline deterministic unit, integration, and real-Chromium E2E tests (`585` Node tests and `26` Python tests in this candidate) using strictly synthetic fixtures.

---

## Local-First Architecture

- **Loopback-only binding:** The server listens exclusively on `127.0.0.1` and enforces strict `Host`, `Origin`, and `Sec-Fetch-Site` validation (`server/security.mjs`). It is never meant to be exposed on a LAN or behind a public reverse proxy.
- **No build step, no telemetry:** All application code runs directly from ES modules with zero analytics, tracking, or background cloud probes.
- **Offline-capable by default:** Starting in generic local mode requires no external network calls. Core deterministic workflows (CV analysis, PDF export, opportunity management, playbook editing, prepared answers, factual guards) function even when Ollama and Python speech workers are not running.

---

## Privacy and Data Isolation

- **Generic default (`INTERVIEWLAB_DATA_MODE=generic`):** Ships with empty candidate records (`server/generic-data.mjs`). Users can import `fixtures/profile.synthetic.json` through the browser to test with explicitly fictional content.
- **Optional external private dataset (`INTERVIEWLAB_DATA_MODE=private`):** Must live strictly outside this source tree at an absolute `INTERVIEWLAB_DATA_DIR` path containing a schema-validated `dataset.v1.json` (`server/private-data-contract.mjs`). Legacy pre-v1 mode is rejected in this distribution.
- **Metadata-only logging by default (`server/log.mjs`, `server/llm/usage.mjs`):** Logs record counts, timings, status codes, and error categories—never questions, transcripts, CVs, playbooks, or credentials. Paths, emails, and token-like patterns are redacted before emission.
- **Fail-closed cloud boundary (`server/llm/privacy.mjs`):** Personal data, resumes, playbooks, job descriptions, code snippets, transcripts, and ambiguous queries never leave the machine. Even if a future authorized release enables cloud routing, only server-authored canonical software engineering prompts from the audited allowlist are eligible.
- **Responsible and transparent use:** InterviewLab is built for **self-paced interview preparation, technical study, and resume alignment**. Users are solely responsible for following the rules, honor codes, and disclosure policies of any employer, interviewer, or assessment platform; automated assistance must never be used where prohibited.

See [PRIVACY.md](PRIVACY.md) for the complete data-handling and logging specification.

---

## Speech Recognition

Speech capture is optional and stays 100% local on `127.0.0.1`:

- **Default batch transcription (`faster-whisper`):** Browser captures audio and posts segments to `POST /api/transcribe`, processed by `python/transcriber.py` via `server/transcriber.mjs`.
- **Opt-in streaming provisional captions (`STREAMING_CAPTIONS=1`):** Browser streams PCM frames via AudioWorklet (`public/pcm-worklet.js`, `shared/streaming-client.mjs`) over loopback WebSocket (`/ws/asr`) to `python/streaming_worker.py` (`moonshine-voice`).
- **Automatic lossless fallback:** If the streaming worker fails to start, experiences backlog pressure, disconnects, or encounters a non-English session, the client bridges unfinalized audio seamlessly back to Whisper without duplicating finalized turns. Only finalized transcripts enter the question pipeline (`shared/turns.mjs`, `shared/question.mjs`).

---

## AI Provider Architecture

Provider orchestration lives in `server/llm/` and enforces strict separation between transport, policy, budget, and domain validation:

- **Default Local Provider (`server/llm/ollama.mjs`):** Connects to local Ollama (`127.0.0.1:11434`) with bounded non-streaming reads, NDJSON stream parsing, cooperative `AbortSignal` cancellation, and adaptive CPU thread defaults (`OLLAMA_NUM_THREAD`).
- **Optional Cloud Provider (`server/llm/groq.mjs`):** Targets exact `https://api.groq.com/openai/v1` with `redirect: 'error'` and an allowlist of production models (`openai/gpt-oss-20b` default, `openai/gpt-oss-120b` selectable).
- **Closed Permanent Release Gates (`server/llm/config.mjs`):** `CLOUD_RELEASE_AUTHORIZED`, `SECURITY_EVIDENCE_VERIFIED`, and `OWNER_RELEASE_AUTHORIZED` are all `false`. Setting `GROQ_API_KEY` alone never enables cloud inference; no environment variable can open the permanent production gate.
- **Bounded Fallback & Circuit Breaker (`server/llm/router.mjs`):** `Groq -> Ollama` fallback (`LLM_FALLBACK_POLICY=local`) is permitted **only before any guard-approved visible text is emitted**. Providers are never mixed mid-answer, and Ollama never falls back to cloud.
- **Session-Scoped Budget & Usage Controls (`server/llm/cost.mjs`, `server/llm/usage.mjs`):** Invalid session budget/request limits fail closed for both inference and health/model checks. Revoking consent or switching to `local` cooperatively cancels in-flight cloud calls and health checks.

See [docs/adr/0002-groq-provider-routing-fallback.md](docs/adr/0002-groq-provider-routing-fallback.md) and [docs/V1-RF-026-SECURITY-EVIDENCE.md](docs/V1-RF-026-SECURITY-EVIDENCE.md) for full architectural and security evidence details.

---

## Resume Analysis and Tailoring

The CV module (`/cv.html`) uses a two-layer clean architecture defined in [docs/adr/0001-strategic-cv-alignment-mvp.md](docs/adr/0001-strategic-cv-alignment-mvp.md):

1. **Deterministic Domain Core (`shared/cv-analyzer.mjs`, `shared/cv-tailor.mjs`, `shared/cv-validator.mjs`):**
   - Sanitizes untrusted job text, extracts required/preferred/general skills (including parenthesized OR clauses and negated requirements), computes non-future union-interval tenure, and classifies every requirement into six evidence states (`direct`, `transferable`, `partial`, `needs_confirmation`, `conflicting`, `unsupported`).
   - Builds an atomic, source-traced approved evidence inventory and composes tailored headlines, core skills, and 1–2 paragraph summaries without internal jargon.
   - Runs a deterministic factual/structural quality gate before PDF export (`POST /api/cv/pdf`). Missing employer qualifications are reported as non-blocking gaps rather than invented.
2. **Optional Local AI Selection (`POST /api/cv/align`, `server/cv-ai.mjs`):**
   - Requests only a structured JSON selection of approved evidence IDs and emphasis ordering from local Ollama.
   - Structurally rejects unauthorized prose keys and compares the resulting deterministic composition against the baseline via `evaluateRefinementOutcome()`, preserving the deterministic baseline if quality is equivalent or degraded.

---

## Interview Preparation

- **Opportunities (`public/opportunities.mjs`):** Save target roles with seniority, work model, language, notes, and full job descriptions; switching active opportunities keeps job context isolated without leaking into candidate evidence.
- **Playbook (`public/playbook.mjs`, `public/playbook-store.mjs`):** Browse and customize preparation entries per opportunity with unsaved-change protection, search/filtering, and restore-to-default controls.
- **Study Center (`public/study.js`, `public/study-controller.mjs`, `public/architecture-diagram.mjs`):** Structured technical review cards and source-generated architecture diagrams.
- **Prepared Answers & Follow-Up Continuity (`server/prepared.mjs`, `shared/followup.mjs`):** Instant deterministic responses for recognized preparation entries and bounded multi-turn follow-up tracking that prevents cross-opportunity contamination.

---

## Installation

### Requirements

- **Required:** Node.js `>= 22.13.0` (verified on `22.19.0`) and npm `>= 10`.
- **Optional (local LLM):** [Ollama](https://ollama.com/) listening on `127.0.0.1:11434` with a local model (e.g., `qwen2.5:3b`).
- **Optional (local speech):** Python `3.11+` in a dedicated virtual environment with `python/requirements.txt` (and `python/requirements-streaming.txt` for opt-in streaming captions).

### Install Dependencies

`.npmrc` disables lifecycle scripts, registry audits, and funding prompts by default for safer local inspection:

```bash
npm ci --ignore-scripts --no-audit --no-fund
```

If running in an offline environment with a populated local npm cache:

```bash
npm ci --offline --ignore-scripts --no-audit --no-fund
```

---

## Quick Start

Start the server in generic local-only mode with file/performance logging disabled:

### PowerShell (Windows)

```powershell
$env:INTERVIEWLAB_DATA_MODE = 'generic'
$env:LLM_MODE = 'local'
$env:LLM_CLOUD_ENABLED = '0'
$env:SKIP_WARMUP = '1'
$env:LOG_FILE = '0'
$env:LOG_PERF = '0'
npm start
```

### Bash / POSIX

```bash
INTERVIEWLAB_DATA_MODE=generic LLM_MODE=local LLM_CLOUD_ENABLED=0 SKIP_WARMUP=1 LOG_FILE=0 LOG_PERF=0 npm start
```

Then:

1. Open `http://127.0.0.1:3000` in a clean browser profile (separate from any private profile).
2. In **Settings**, import `fixtures/profile.synthetic.json` to explore the workspace with explicitly fictional candidate data.
3. On Windows, `iniciar-windows.cmd` starts and `reiniciar-windows.cmd` restarts only a server process verified by this installation's health fingerprint (`scripts/stop-server.mjs`).

---

## Configuration

Copy `.env.example` to a local `.env` (gitignored) or supply environment variables per session. Never commit `.env` files or API keys.

| Variable | Default | Purpose |
| --- | --- | --- |
| `PORT` | `3000` | Loopback HTTP/WS listening port (`127.0.0.1` only). |
| `INTERVIEWLAB_DATA_MODE` | `generic` | `generic` (empty default records) or `private` (requires external `INTERVIEWLAB_DATA_DIR`). |
| `INTERVIEWLAB_DATA_DIR` | _(unset)_ | Absolute path outside this source tree containing `dataset.v1.json` (used only in `private` mode). |
| `LLM_MODE` | `local` | `local` (default, zero external calls), `hybrid`, or `cloud`. |
| `LLM_CLOUD_ENABLED` | `0` | Server-side opt-in for optional Groq routing (permanent production release gate remains `false`). |
| `GROQ_API_KEY` | _(unset)_ | Server-side only; never exposed to browser, logs, or Git. Prefer session-scoped masked input. |
| `GROQ_MODEL` | `openai/gpt-oss-20b` | Allowlisted Groq model (`openai/gpt-oss-20b` or `openai/gpt-oss-120b`). |
| `LLM_FALLBACK_POLICY` | `local` | Pre-visible-output `Groq -> Ollama` fallback (`local` or `none`). |
| `LLM_CLOUD_SESSION_BUDGET_USD` | _(unset)_ | Optional in-memory estimated USD cap per server session (invalid values fail closed). |
| `LLM_CLOUD_SESSION_MAX_REQUESTS` | _(unset)_ | Optional in-memory request cap per server session (invalid values fail closed). |
| `OLLAMA_MODEL` | `qwen2.5:3b` | Local Ollama model for conceptual and grounded answers. |
| `OLLAMA_NUM_THREAD` | adaptive | Optional CPU thread override for Ollama decoding. |
| `SKIP_WARMUP` | `0` | Set to `1` to skip Ollama warmup at startup. |
| `STREAMING_CAPTIONS` | `0` | Set to `1` to enable optional local Moonshine streaming ASR over `/ws/asr`. |
| `LOG_FILE` / `LOG_PERF` | `1` / `1` | Set to `0` to disable file logging (`logs/interview-lab.log`) or timing lines. |
| `LLM_USAGE_LOG` | `0` | Opt-in metadata-only JSONL usage log (`usage.jsonl`; never records prompts, answers, or keys). |

See `.env.example` for full documentation of optional advanced tuning parameters.

---

## Testing

All verification runs locally against synthetic fixtures and loopback mock servers with zero external API calls.

### Source Integrity & Guard Checks (Before Installing `node_modules`)

```bash
node scripts/public-source-guard.mjs
python -I scripts/generate-manifest.py   # Windows: py -3 -I scripts/generate-manifest.py
python -I verify-source.py               # Windows: py -3 -I verify-source.py
```

### Full Local CI Pipeline

```bash
npm run ci:local
```

`scripts/ci-local.mjs` executes:

1. **Syntax check (`scripts/check-syntax.mjs`):** `node --check` across all `.mjs` and `.js` source files.
2. **Workflow governance policy (`scripts/check-workflows.mjs --strict`):** Verifies 40-hex SHA action pins, least-privilege permissions, timeouts, `persist-credentials: false`, and failing-gate security scanners.
3. **Node test suite (`node --test --test-concurrency=2 tests/*.test.mjs`):** Unit, integration, security, privacy boundary, CV alignment, ASR fallback, and real headless Chromium E2E tests (using isolated ephemeral `--user-data-dir` profiles).
4. **Generic startup smoke (`scripts/smoke-generic.mjs`):** Boots the real server in generic mode on a free loopback port, verifies `/api/health`, `/`, foreign `Host` rejection (`421`), and blocked static profile paths (`404`).
5. **Optional Python tests (`python -I -m unittest discover -s python -p "test_*.py"`):** Unit tests for `transcriber.py` and `streaming_worker.py`.

Additional targeted scripts:

- `npm run test:coverage` — Runs Node built-in V8 coverage (`coverage/lcov.info`).
- `node scripts/validate-interview-cv.mjs --synthetic` — Verifies per-question CV context slicing against a mocked provider.

See [docs/CI.md](docs/CI.md) for details on local and hosted CI parity.

---

## Security Considerations

- **Network & Browser Isolation (`server/security.mjs`):** Loopback-only binding (`127.0.0.1`), exact `Host` allowlist (`421` on mismatch to block DNS rebinding), `Origin` and `Sec-Fetch-Site` enforcement (`403`), strict JSON/multipart content-type enforcement (`415`), zero CORS headers, and strict CSP (`script-src 'self'`, `connect-src 'self'`, `frame-ancestors 'none'`, no inline scripts or styles).
- **Safe Error Contract (`server/errors.mjs`):** Centralized JSON error responses (`{ error, code[, requestId] }`) that never leak stack traces, filesystem paths, API keys, or upstream provider bodies.
- **Process Ownership Verification (`scripts/stop-server.mjs`):** Windows launcher scripts stop only a server instance that proves ownership via its installation fingerprint—never by process image name.
- **Security Evidence Status (`V1-RF-026`):** Hosted SAST (CodeQL or pinned Semgrep OSS) and PR-diff dependency scanning (Dependency Review or pinned OSV-Scanner) remain open items tracked in [docs/V1-RF-026-SECURITY-EVIDENCE.md](docs/V1-RF-026-SECURITY-EVIDENCE.md). Permanent cloud activation stays physically gated closed until verified.

See [SECURITY.md](SECURITY.md) for the complete threat model and limitations.

---

## Current Limitations

- **No adopted license yet:** `package.json` is `"private": true` and no `LICENSE` file exists; third-party licensing review items remain open in [THIRD_PARTY.md](THIRD_PARTY.md).
- **Single-user loopback design:** No multi-user authentication or session login exists; `/api/*` trusts local loopback processes on the same machine.
- **Unverified Linux CI execution:** Verification to date has been executed on Windows (Node 22); Linux CI execution remains unverified in hosted runs.
- **Optional runtime components not bundled:** Ollama models, Whisper/Moonshine weights, Python virtual environments, and .NET SDKs are installed separately and not redistributed here.
- **Heuristic boundaries:** Dataset regex checks and defense-in-depth sensitive-data detectors are not formal proofs; human review of generated CVs and spoken responses remains required.
- **Cloud production gate closed:** Live cloud inference in production remains disabled (`CLOUD_RELEASE_AUTHORIZED = false`, `SECURITY_EVIDENCE_VERIFIED = false`, `OWNER_RELEASE_AUTHORIZED = false`).

---

## Roadmap

InterviewLab is evolving from a local preparation workspace into a comprehensive **AI-assisted interview training platform**. All items below are **planned** and **not yet implemented** in this `3.7.0-rc.3` candidate:

- **AI Mock Interview (Planned — Next Major Initiative):** A structured, role-reversed simulation module where the AI acts as the interviewer and the user practices as the candidate across seven interview formats (`Recruiter Screening`, `Technical`, `Behavioral`, `System Design`, `Coding`, `Project Deep Dive`, and `Custom`), supporting English (US) and Portuguese (BR), text or voice input, configurable timing and difficulty, strict no-spoiler mode during active answers, evidence-grounded 10-dimension scoring, and exportable post-session performance reports.
  - Strategic Roadmap: [docs/roadmap.md](docs/roadmap.md)
  - Architecture Specification: [docs/architecture/mock-interview.md](docs/architecture/mock-interview.md)
  - Feature Specification & Incremental PR Plan: [docs/features/ai-mock-interview.md](docs/features/ai-mock-interview.md)
- **Security & Governance Closure (`V1-RF-026`):** Pin and verify hosted SAST (Semgrep OSS or GitHub CodeQL) and lockfile PR-diff scanning (OSV-Scanner or Dependency Review), record `npm audit`, and complete formal licensing decisions before any public release.
- **CV Alignment Increments (`ADR-0001`):** Evidence-constrained bullet refinement, customizable export filenames/DOCX support, and interactive alignment diagnostics.
- **Cross-Platform CI Verification:** Execute and verify the full CI matrix on both Windows and Linux runners.

---

## License

No open-source license has been granted for this project.
The source code is publicly available for inspection.
All rights reserved, subject to applicable third-party
licenses and GitHub's Terms of Service.

See [THIRD_PARTY.md](THIRD_PARTY.md) for the inventory of separately installed dependencies and external components.
