# InterviewLab Strategic Roadmap

> **Planning Status:** Items described in this roadmap are **planned initiatives** and are **not implemented** in the `3.7.0-rc.3` review candidate unless explicitly marked as existing foundation. Release sequencing depends on owner authorization, security evidence closure (`V1-RF-026`), and formal licensing decisions (`THIRD_PARTY.md`).

---

## 1. Strategic Direction

InterviewLab starts as a local-first, privacy-preserving engineering preparation workspace covering deterministic factual grounding, strategic CV alignment, opportunity/playbook organization, and optional offline speech/LLM tooling.

The next major evolution transforms InterviewLab into a full **AI-assisted interview training platform** centered on **AI Mock Interview**—a structured, role-reversed simulation environment where an AI interviewer questions, probes, times, and evaluates the candidate using evidence-grounded scoring without fabricating professional history or compromising local privacy.

```mermaid
flowchart LR
  P0["Current Foundation<br/>(v3.7.0-rc.3 Implemented)"] --> P1["Phase A: Governance &<br/>Release Readiness"]
  P1 --> P2["Phase B: AI Mock Interview<br/>Core Engine (PR-M1..M3)"]
  P2 --> P3["Phase C: Voice, Adaptive Probing &<br/>Grounded Evaluation (PR-M4..M6)"]
  P3 --> P4["Phase D: Reports, Progress &<br/>CV Alignment Increments (PR-M7..M8)"]
```

---

## 2. Current Foundation (Implemented in `3.7.0-rc.3`)

- Local-first Express + ES Modules web application (`127.0.0.1` loopback, strict CSP, `Host`/`Origin`/`Sec-Fetch-Site` protection).
- Deterministic factual validator (`server/factual-validator.mjs`), deterministic evaluation rubric (`server/eval-rubric.mjs`), and closed-world canonical privacy boundary (`server/llm/privacy.mjs`).
- Strategic CV analyzer, evidence inventory, deterministic tailor, quality gate, and ATS PDF generator (`shared/cv-*.mjs`, `server/cv-pdf.mjs`, `server/cv-ai.mjs`).
- Opportunities, Playbook, Study Center, and Studio adaptive shell (`public/opportunities.mjs`, `public/playbook-store.mjs`, `public/study-controller.mjs`, `public/studio-views.mjs`).
- Optional local speech recognition (`faster-whisper` batch + opt-in `moonshine-voice` streaming with lossless fallback) and local Ollama + gated Groq provider router (`server/llm/`).

---

## 3. Planned Initiatives

### Initiative 1 — Release Readiness & Governance Closure (Pre-Public Release)
- Complete formal licensing decision (adopt project license or keep private, review third-party notices in `THIRD_PARTY.md`).
- Close `V1-RF-026` compensating security controls (pinned hosted SAST such as Semgrep OSS or CodeQL, PR-diff lockfile scanning such as OSV-Scanner or Dependency Review, and recorded `npm audit`).
- Verify hosted CI matrix on both Windows and Linux runners.
- Establish vulnerability disclosure contact (`SECURITY.md`) and initial private-to-public repository governance (`docs/FIRST-PUBLICATION.md`).

### Initiative 2 — AI Mock Interview Module (Planned Flagship Training Capability)
- **Full specification:** [docs/features/ai-mock-interview.md](features/ai-mock-interview.md)
- **Architecture blueprint:** [docs/architecture/mock-interview.md](architecture/mock-interview.md)
- **Core experience:** AI acts as the interviewer; user acts as the candidate across 7 interview types (`Recruiter Screening`, `Technical Interview`, `Behavioral Interview`, `System Design`, `Coding Interview`, `Project Deep Dive`, `Custom Interview`), in English (US) or Portuguese (BR), via text or optional local voice capture.
- **Evaluation & feedback:** Evidence-grounded 10-dimension rubric, strict no-spoiler isolation while the candidate is answering, structured post-session report, profile-consistent improved answer suggestions, study recommendations, local progress tracking, and optional PDF/JSON export.
- **Delivery strategy:** 8 small, independently testable Pull Requests (`PR-M1` through `PR-M8`) reusing existing `server/llm/`, `server/factual-validator.mjs`, `server/eval-rubric.mjs`, `server/transcriber.mjs`, `server/streaming-asr.mjs`, `public/opportunities.mjs`, and `server/cv-pdf.mjs` without duplicating domain logic.

### Initiative 3 — Strategic CV Alignment Follow-On Increments (`ADR-0001`)
- **Increment B:** Evidence-constrained bullet point refinement (keeping deterministic factual gates mandatory).
- **Increment C:** Customizable export filenames, CV variant versioning, and optional DOCX export.
- **Increment D:** Interactive alignment diagnostics and gap-closure tracking integrated with Mock Interview study recommendations.

### Initiative 4 — Platform & Testing Ergonomics
- Automated Linux Chromium E2E verification in CI.
- Local-only progress insights linking Study Center cards, Playbook entries, and Mock Interview knowledge gaps.
- Optional secure OS credential storage guidance for any future authorized cloud session workflows.

---

## 4. Non-Goals and Invariants

Across all roadmap phases, InterviewLab preserves the following invariants:
1. **Local-first by default:** Core training and preparation must work locally with Ollama (or deterministic modes) and zero telemetry.
2. **No fabricated credentials or experience:** Evaluation feedback and suggested improved answers must never invent employers, years of tenure, certifications, or metrics unsupported by the candidate's profile.
3. **Training vs. live assessment boundary:** AI Mock Interview is explicitly an offline/self-paced training simulator; users remain responsible for obeying the rules of any live interview or evaluation.
4. **No silent cloud activation:** Existing code-level release gates (`CLOUD_RELEASE_AUTHORIZED`, `SECURITY_EVIDENCE_VERIFIED`, `OWNER_RELEASE_AUTHORIZED`) stay closed unless separately verified and authorized by the owner.
