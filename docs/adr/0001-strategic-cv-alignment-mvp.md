# ADR-0001: Strategic CV Alignment MVP — Hybrid Deterministic Core with Guarded Single-Call AI Refinement

- **Status:** Proposed (PR #16 — Increment A)
- **Date:** 2026-11-27
- **Scope:** InterviewLab V1 (`shared/cv-analyzer.mjs`, `shared/cv-validator.mjs`, `shared/cv-tailor.mjs`, `server/cv-ai.mjs`, `server/app.mjs`, `server/cv-pdf.mjs`, `public/cv.js`, `public/cv.html`)

## Context

An audit of the baseline CV tailoring workflow (`shared/cv-tailor.mjs` on `main` commit `f625cf0`) revealed six concrete root causes of weak strategic alignment:

1. A narrow hardcoded keyword list (`REQUIREMENTS`, 103 entries) missed architecture, leadership, AI engineering, networking, and non-software-engineering requirements (for example, `MSSQL`, `Sybase`, `Apache`, `OOP`, `Design Patterns`, `TDD`, `Distributed Systems`, `Technical Leadership`, and `IFRS Reporting`).
2. Requirement priority (`required` vs `preferred` vs `general`) was not propagated into skill or bullet ranking, and module-level mutable state (`let tuning = {}`) leaked across invocations.
3. Static `profile.professionalSummary` bypassed `summaryFor()` (`profile.professionalSummary ?? summaryFor(...)`), causing identical headlines, summaries, and skill group orderings for the same candidate across completely different roles.
4. Repeated `canonical()` normalization inside nested loops produced ~732 ms average latency per deterministic `tailorCv()` call.
5. Evidence matching did not separate `direct`, `transferable`, `partial`, `needs_confirmation`, `conflicting`, and `unsupported` states, did not parse non-`MM/YYYY` date ranges, ignored personal projects/education/certifications, and did not reject AI-generated CVs as factual sources.
6. No deterministic factual and structural quality gate existed before PDF export.

## Problem

How should InterviewLab V1 evolve into an evidence-based strategic CV alignment capability while preserving sub-second responsiveness, zero hallucination risk by default, offline operation without Ollama, strict isolation from Interview Copilot / audio / ASR, and long-term maintainability?

## Alternatives Considered

### Alternative 1: Multi-step LLM pipeline (job analysis -> evidence matching -> drafting -> LLM judge)
- **Rejected.** Introduces multiple sequential calls against local `qwen2.5:3b` (high latency, fragile JSON reliability on a 3B model), breaks offline/generic-mode operation, cannot guarantee deterministic enforcement of high-risk facts (dates, employers, tenure, unsupported tech), and violates Lean MVP and Pragmatic Programmer principles.

### Alternative 2: Pure deterministic engine only (no optional AI refinement)
- **Partially adopted as the core.** Provides instant (< 10 ms), reproducible, hallucination-free alignment, but leaves natural-language summary polish unavailable even when local Ollama is running and requested by the user.

### Alternative 3 (Selected): Clean-Architecture Deterministic Core + Evidence-Constrained Single-Call AI Selection
- **Layer 1 (Pure Domain in `shared/`):**
  - `cv-analyzer.mjs`: untrusted-input sanitization, clause-aware arbitrary job analysis (including parenthesized OR alternatives, negated clauses in both catalog and fallback extraction, and non-SE fallback requirements), requirement prioritization, non-future union-interval tenure, multi-state evidence matching, and `buildApprovedEvidenceInventory()` producing atomic, source-traced evidence items across experiences, skills, projects, and education.
  - `cv-validator.mjs`: deterministic factual and structural quality gate (`blocking`, `warnings`, `gaps`, `suggestions`) plus non-blocking `strategicWarnings` (`evaluateStrategicQuality`) that detect internal validation jargon, headline/summary contradictions, omitted high-value verified evidence (AI, architecture, mentoring), and underdeveloped summaries without blocking truthful exports.
  - `cv-tailor.mjs`: stateless strategy planning, atomic factual headline positioning (requiring genuine multi-part evidence for composite labels; e.g., Docker alone never yields `Cloud & Platform`), Core Skills promotion of verified experience technologies (e.g., Kafka, AI tools), and `composeStrategicSummary()` generating natural recruiter-facing 1–2 paragraph summaries strictly from approved evidence inventory items with zero internal validation jargon.
  - Zero dependency on Ollama, Express, DOM, or PDFKit.
- **Layer 2 (Optional Local AI Adapter in `server/cv-ai.mjs` + `POST /api/cv/align`):**
  - **Evidence-Constrained Factual Composition Contract:** Rather than letting a 3B local LLM author unrestricted free-form prose and trying to catch paraphrases with finite regex blacklists (which is structurally incomplete against decade paraphrases, leadership escalations, commercial AI exaggerations, or swapped metric targets), the LLM is restricted to a structured JSON selection contract: `{ selectedEvidenceIds, emphasisOrder, includeEducation, includeProjects, strategicNotes }`.
  - `parseCvAlignResponse()` structurally rejects any response containing unauthorized prose keys (`professionalSummary`, `summary`, `headline`, `title`, `bullets`, `experiences`, `education`, `projects`, `skills`), unknown/cross-candidate evidence IDs, or prototype-pollution keys.
  - Factual prose is always composed deterministically from the authorized inventory subset via `composeStrategicSummary()` (honoring AI priority ordering within buckets and `emphasisOrder`), re-validated through `validateCvDraft()`, and evaluated against the deterministic baseline through a **Comparative Refinement Quality Gate** (`evaluateRefinementOutcome()` + `findRepresentedEvidence()` in `shared/cv-validator.mjs`, zero extra AI calls).
  - **Non-Destructive Acceptance Policy (Root Cause & Outcomes):** Independent acceptance testing revealed that passing a narrow AI-selected ID subset into `composeStrategicSummary()` could drop high-priority verified differentiators (reducing a ~70-word deterministic summary to ~42 words, or even 7 words on a single-ID selection) while still passing factual validity. `evaluateRefinementOutcome()` compares evidence actually represented in baseline vs proposed summary text generically across roles, profiles, and languages (without hardcoding specific candidates or tools) and classifies every proposal into five explicit outcomes:
    - `improved` (`status: 'applied'`, `usedAi: true`): preserves material factual and strategic coverage while adding relevant evidence, removing irrelevant/optional clutter, resolving warnings, or elevating high-priority emphasis in the opening paragraph.
    - `equivalent` (`status: 'fallback'`, `usedAi: false`, `fallbackReason: 'equivalent_summary'`): materially equivalent to the deterministic baseline — preserves the faster deterministic result without misrepresenting it as an improvement.
    - `degraded` (`status: 'rejected'`, `usedAi: false`, `fallbackReason: 'degraded_strategic_coverage' | 'worsened_quality_warnings'`): drops high-priority/differentiator evidence, introduces new factual/strategic warnings, or dilutes strategic relevance — rejected with deterministic baseline preserved.
    - `invalid` (`status: 'rejected'`, `usedAi: false`): violates the factual composition contract or `validateCvDraft`.
    - `unavailable` (`status: 'unavailable'`, `usedAi: false`): provider error, timeout, or unconfigured provider.
  - **Manual Edit Protection (`public/cv.js`):** Preview editing is locked during async refinement (`N04`), stale responses are discarded via `generationSeq`/`profileSeq`/`editRevision`/job checks, and existing manual edits in `.cv-summary` are never silently overwritten (including when the server evaluates an improvement against the unedited deterministic baseline).

## Rationale & Engineering Principles Applied

- **Lean Product Development (Paulo Caroli):** Delivers Increment A as a complete, testable end-to-end vertical slice improving real generated CVs immediately, while explicitly deferring DOCX/naming/versioning (Increment C), deep bullet rewriting (Increment B), and interactive report UX (Increment D) to the backlog.
- **Clean Architecture (Robert C. Martin):** Domain rules (`shared/cv-analyzer.mjs`, `shared/cv-validator.mjs`, `shared/cv-tailor.mjs`) are completely independent of Ollama, HTTP, DOM, and PDFKit. `server/cv-ai.mjs` depends inward on domain contracts (`buildApprovedEvidenceInventory`, `composeStrategicSummary`, `validateCvDraft`).
- **Clean Code (Robert C. Martin):** Eliminated global mutable `tuning` state, pre-canonicalized lookup structures, and separated analysis, evidence inventory, strategic composition, factual validation, and AI adaptation into focused cohesive modules.
- **The Pragmatic Programmer (Hunt & Thomas):** Eliminated duplicate analysis passes (DRY), kept Copilot/audio/ASR 100% orthogonal (zero changes to audio/ASR/Copilot routes), enforced Design by Contract on AI selection payloads and source provenance, and preserved reversibility (optional AI endpoint can be disabled or removed without affecting deterministic tailoring).
- **Software Engineering with AI:** High-risk factual policies (identity, employers, dates, tenure bounds, strict tech leakage, degree inflation, prompt injection, and preventing unrestricted LLM text injection) are enforced structurally in deterministic code rather than delegated to an LLM or heuristic regex blacklists alone.

## Consequences & Trade-offs

- **Positive:**
  - Structural elimination of free-form LLM hallucination in `POST /api/cv/align` (unrestricted AI prose is rejected by schema before it can enter the CV), paired with hardened manual-edit validation in `validateCvDraft` and `POST /api/cv/pdf`.
  - Fast deterministic tailoring (~22.4 ms median / ~27.5 ms P95 in 25-run single-process benchmark vs ~590 ms `main` baseline), producing recruiter-grade 2-paragraph summaries for rich profiles and concise truthful summaries for sparse profiles without internal validation jargon.
  - Clean separation between factual `blocking` errors (which prevent PDF export) and non-blocking `gaps` / `strategicWarnings`.
  - Zero changes to Copilot, audio capture, or ASR modules; offline operation without Ollama remains first-class.
- **Trade-offs / Risks:**
  - Because factual prose is composed deterministically from approved evidence items, stylistic variation is bounded by the deterministic composer templates (free-form AI copywriting is deliberately disallowed to preserve factual guarantees).
  - Local 3B models (`qwen2.5:3b`) occasionally emit slightly malformed or analogized evidence IDs (e.g., `ev_skill_ai_workflow` instead of `ev_ai_workflow`); strict rejection catches this deterministically and falls back safely to the verified deterministic summary (~50s latency on CPU-bound local 3B runs, making deterministic mode the right default).
  - Deterministic validation enforces identity, employers (including on ID-matched edits), roles, dates, bounded non-future tenure (numeric, spelled-out, and decade expressions), quantified metric-to-context binding, ownership/commercial AI escalations, education records, strict technology leakage, and prompt-injection markers. It still cannot prove arbitrary semantic nuances in manual free-form preview edits or off-record facts; human review before submission remains required.
  - Because `server/app.mjs` and `server/ollama.mjs` are shared with Copilot, regression verification of HTTP/audio/streaming paths remains mandatory whenever those files change.

## Privacy & Deferred Scope

- **Privacy:** All analysis, evidence selection, validation, and PDF rendering run locally. Private candidate data remains external to the repository; tests and documentation use 100% synthetic fixtures.
- **Deferred to Future Increments:** Deep bullet rewriting (Increment B), customizable PDF filenames / DOCX export / CV variant versioning (Increment C), and interactive alignment dashboards (Increment D).

## Reversibility

High. `POST /api/cv/align` and `#refineCvAi` are purely additive and opt-in (`useAi: true`); existing `/api/cv/profile`, `/api/cv/pdf`, `tailorCv()`, `analyzeRequirements()`, and `analyzeKeywords()` remain backward-compatible.
