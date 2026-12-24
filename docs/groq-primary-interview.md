# Groq Primary Interview Mode (Authorized Session Reference)

This technical note documents the optional authorized Groq primary interview session flow and its safety boundaries. Permanent production cloud release gates remain closed by default (`CLOUD_RELEASE_AUTHORIZED = false`, `SECURITY_EVIDENCE_VERIFIED = false`, `OWNER_RELEASE_AUTHORIZED = false`). Local-only mode and unauthorized sessions never send questions to Groq.

When an owner uses an external Windows launcher (kept outside this repository), dedicated credentials must be protected with OS-level storage (such as Windows DPAPI) and never written into `.env` or Git. Consent can be revoked immediately in **Settings**.

## Flow and Diagnostics

1. **Audio capture & ASR:** Authorized audio capture runs locally with Moonshine streaming ASR and falls back automatically to Whisper. Tab audio capture requires explicit user sharing of tab audio. Automatic replies trigger only on finalized interviewer turns when auto-answer is enabled.
2. **Turn grouping:** `SpeechRouter` and `QuestionTurnBuffer` combine finalized segments. Incomplete fragments wait for continuation; narration, noise, duplicates, and stale audio do not trigger model calls. Silence, queue, and finalization checks prevent premature triggers, and a newer turn can cancel an in-flight turn.
3. **Prepared priority & scoping:** Direct language-matched prepared answers take top priority (zero LLM calls). For partial matches, up to `650` filtered characters of the prepared reference may be provided. Role-fit questions, longer questions (above `200` characters), and continuations follow configured routing while preserving prompt-extraction protection. Meeting, Coding, and restricted canonical modes retain their own stricter policies.
4. **Scoped context limits:** When pertinent, the server extracts bounded slices from the active profile and prior turn: up to `760` characters of resume, `800` of playbook, `350` of job description, `300` of previous question, and `380` of previous answer. Suspicious slices are omitted, and questions containing potential credentials return an explicit error. Never share secrets; automated filtering does not guarantee anonymization.
5. **Input bounds & factual validation:** The interview API accepts up to `12,000` characters (preserving start and end when exceeding `3,000`), while the UI input field is capped at `3,000`. Without supporting candidate evidence, the factual validator may replace ungrounded claims with an honest boundary or scaffold. Purely conceptual questions send `0` resume tokens.
6. **Pre-visible fallback & circuit breaker:** Before any guard-approved visible output is emitted, provider unavailability, timeouts, HTTP `5xx`, and `429` responses can fall back to local Ollama. A `429` permits at most one bounded retry (`120–350 ms` wait if time and budget permit; longer `Retry-After` skips waiting and falls back). Repeated failures or persistent `429` open the circuit breaker. Partial output is never mixed across providers, and authorization or local limit errors do not trigger fallback.
7. **Per-card diagnostics:** Each answer card reports model, provider, latency, speech-to-answer timing, separate CV and context token estimates, and fallback/guard reasons. `[LlmUsage]` logs record metadata without prompt/answer content by default.

## Environment Variables

Optional local process-scoped limits can be configured via environment variables (or left unset to rely on provider account quotas when authorized; note that `INTERVIEWLAB_UNCAPPED_PRIMARY=1` bypasses local request/cost/RPM/TPM caps while provider billing and quotas remain active):

| Variable | Primary-mode default | Purpose |
| --- | --- | --- |
| `INTERVIEWLAB_GROQ_RPM` | no local cap | Requests per rolling 60-second window |
| `INTERVIEWLAB_GROQ_TPM` | no local cap | Estimated input + output token reservation, reconciled with provider usage when available |
| `LLM_CLOUD_SESSION_MAX_REQUESTS` | no local cap | Total calls per process (including probe and retries) |
| `LLM_CLOUD_SESSION_BUDGET_USD` | no local cap | Estimated USD session budget cap |
| `GROQ_FIRST_EVENT_TIMEOUT_MS` | `1600` | Deadline for first content event after stream opens |
| `GROQ_TIMEOUT_MS` | `4500` | Total call deadline |
| `LLM_CIRCUIT_FAILURE_THRESHOLD` | `3` | Consecutive failures before opening circuit |
| `LLM_CIRCUIT_COOLDOWN_MS` | `8000` | Circuit cooldown duration (bounded by `Retry-After`) |

Local Ollama must be running with its configured model installed for fallback to operate.

## Offline Verification

Run `node --test tests/open-interview.test.mjs` to verify the in-memory server with a simulated Groq HTTP adapter, or `npm test` for the full suite. Simulated transport tests verify HTTP payloads, privacy boundaries, and SSE streaming without validating live Groq account availability, quality, or latency.

## Previous Path Audit Summary

| Stage | Conditions That Blocked or Intercepted a Call |
| --- | --- |
| Capture & ASR | Missing permission, missing tab audio, unavailable worker, empty/expired finals, or full transcription queue |
| Turn grouping | Buffer merging unrelated topics, awaiting completion, or pending speech/finalization delaying dispatch |
| Question detection | Unpunctuated utterances over 200 chars; intentional rejection of narration, incomplete fragments, and duplicates |
| UI state | Auto-answer off, non-interviewer source, session/prep switch, pending revocation, or superseding turn cancellation |
| Pre-model API | Opportunity, profile, conversation, coding, prepared direct matches, or deterministic factual guards resolving locally |
| Classification | Version-in-use questions classified as conceptual; personal, playbook, candidate-context, or buffered turns staying local |
| Policy | Closed-world canonical catalog requiring exact topic/follow-up match and canonical prompt inspection |
| Authorization | Missing key, unsupported model, mode mismatch, missing consent, invalid config, or closed release gate |
| Local limits | Rolling 60s RPM/TPM caps or session request/budget caps diverting to Ollama |
| Provider | Open circuit breaker, auth errors, malformed response, or transient failures triggering pre-visible fallback |
| Validation & UI | Post-generation factual guard substitution or client-side cancellation |

All technical replay scenarios are reconstructed from synthetic examples and general interview patterns—no original real recordings are stored or used.
