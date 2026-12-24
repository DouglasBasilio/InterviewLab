# V1-RF-026 — Security Evidence Gap & Compensating Controls Evaluation (PR #30)

- **Date:** 2026-12-14
- **Repository:** Private development repository (owner and repository identifier redacted)
- **Permanent Production Cloud Release Gates (ALL REMAIN `false`):**
  - `CLOUD_RELEASE_AUTHORIZED = false`
  - `SECURITY_EVIDENCE_VERIFIED = false`
  - `OWNER_RELEASE_AUTHORIZED = false`
- **Authorization Notice:** This document is a technical assessment and evidence record only. It does **not** authorize a security exception, does **not** mark skipped GitHub CodeQL or Dependency Review jobs as passed, and does **not** open any production cloud release gate.

## 1. Root Cause of the Outstanding V1-RF-026 Gap

GitHub CodeQL code scanning (`codeql.yml`) and GitHub Dependency Review (`security.yml#dependency-review`) are unavailable on private personal repositories without GitHub Team/Enterprise + GitHub Code Security entitlement (or public visibility).

Accordingly, the repository preserves explicit capability-based skips:
- `ENABLE_CODEQL = false`
- `ENABLE_DEPENDENCY_REVIEW = false`
- `PRIVATE_CODE_SECURITY_AVAILABLE = false`

**Non-negotiable governance invariant:** Skipped CodeQL and Dependency Review checks are explicitly reported as `SKIPPED` and are **never** counted as passed security evidence.

## 2. Control-by-Control Evaluation & Compensating Controls

| Control Domain | Current Active Control | Status / Coverage | Practical Compensating Tool Evaluated | Recommendation & Maintenance Trade-off |
| --- | --- | --- | --- | --- |
| **SAST** | None hosted (CodeQL `SKIPPED`) | **Gap** for automated static security analysis | **Semgrep Community Edition (OSS)** via pinned container/CLI in CI (`--config p/javascript --config p/python --config p/security-audit --error`, no cloud upload) | **Recommend for PR #31** behind `ENABLE_SEMGREP=true` with immutable SHA pin. Zero license cost on private repos, low maintenance, covers JS/Python. **Limitation:** intrafile structural matching only; does not match CodeQL interprocedural taint tracking. |
| **Dependency Changes (PR Diff & Lockfiles)** | Hosted `npm audit --omit=dev --audit-level=high` + Dependabot (`npm`, `github-actions`) + `THIRD_PARTY.md` / `third-party-inventory.json` | Production npm audited (`0` high/critical vulns verified 2026-12-14); Python `requirements*.txt` & PR-diff advisory gating partial | **Google OSV-Scanner** (`google/osv-scanner-action` pinned to 40-hex commit SHA) scanning `package-lock.json` + `python/requirements*.txt` in PR-diff mode | **Recommend for PR #31** behind `ENABLE_OSV_SCANNER=true`. Free, scans both npm and Python lockfiles against OSV.dev, blocks newly introduced CVEs in PRs. **Limitation:** does not enforce license policies (manual `THIRD_PARTY.md` review remains required). |
| **Secret Scanning** | Hosted **Trivy** (`scanners: vuln,secret,misconfig`, `exit-code: '1'`, no `continue-on-error`) + `scripts/public-source-guard.mjs` + redaction tests (`server/log.mjs`, `server/llm/usage.mjs`) | **Active & failing-gate** on workspace files and runtime logs | Existing Trivy secret scanner + `public-source-guard.mjs` (Gitleaks optional only if full Git history scanning is later desired) | **Keep existing Trivy + guard.** Adding Gitleaks is unnecessary overhead while PRs remain clean squash commits with zero committed secrets. |
| **Vulnerability Scanning (SCA & Misconfig)** | Hosted **Trivy** (`HIGH,CRITICAL`, `ignore-unfixed: true`, `exit-code: '1'`) + hosted **`npm audit --omit=dev --audit-level=high`** | **Active & failing-gate** (local `npm audit` = `0` vulnerabilities on 2026-12-14) | Existing Trivy + `npm audit`, plus OSV-Scanner above for Python lockfiles | **Keep Trivy + `npm audit`; add OSV-Scanner in PR #31** to close Python lockfile coverage. |
| **Workflow Governance** | `scripts/check-workflows.mjs --strict` + `tests/governance.test.mjs` | **Active & enforced in CI** (40-hex SHA pins, least-privilege `permissions:`, `concurrency:`, `timeout-minutes:`, `persist-credentials: false`, zero `continue-on-error: true` on security scanners, no `pull_request_target`/`workflow_run`/auto-merge/publish) | Existing strict policy checker | **Keep & extend** `check-workflows.mjs` in PR #31 if `ENABLE_SEMGREP` / `ENABLE_OSV_SCANNER` jobs are added. |
| **Source Integrity** | `SOURCE_ALLOWLIST.json` + `scripts/generate-manifest.py` + `verify-source.py --allow-git` + `scripts/public-source-guard.mjs` + isolated ZIP extract test in `ci.yml` | **Active & enforced on pristine checkout before `npm ci`** | Existing allowlist/manifest/package pipeline | **Keep as-is** (zero maintenance debt, deterministic verification). |
| **Outbound Payload Restrictions** | `server/llm/privacy.mjs` (116 audited canonical topics, server-authored prompts only, `inspectCloudMessages()`), `server/llm/config.mjs` (locked to `https://api.groq.com/openai/v1`, `redirect: 'error'`), transport-boundary sentinel tests (`tests/pr29-hybrid-intelligence.test.mjs`, `tests/pr30-live-groq-benchmark.test.mjs`) | **Active & verified** (`0` sentinel leaks across 13 private data classes; `0` unauthorized external calls) | Existing fail-closed canonical allowlist + transport-boundary tests | **Keep & preserve** fail-closed defaults. |

## 3. Remaining Risks (Why `SECURITY_EVIDENCE_VERIFIED` Stays `false`)

1. **No hosted SAST execution yet:** CodeQL remains `SKIPPED` on this private repository, and Semgrep OSS has not yet been pinned, enabled (`ENABLE_SEMGREP`), or verified green in hosted GitHub Actions.
2. **No automated Python dependency diff gating yet:** `npm audit` covers Node.js production dependencies (`0` vulnerabilities), and Trivy covers filesystem SCA, but PR-diff dependency scanning across both `package-lock.json` and `python/requirements*.txt` (OSV-Scanner) is not yet enabled in hosted CI.
3. **No automated license-change gate:** GitHub Dependency Review license gating remains `SKIPPED`; license compliance relies on manual maintenance of `THIRD_PARTY.md` and `third-party-inventory.json`.
4. **No live account-level Groq ZDR verification yet:** General Groq documentation confirms self-serve ZDR availability in Groq Console Data Controls, but account-level ZDR enablement evidence for the owner's organization has not yet been recorded.

## 4. Required Evidence Before PR #31 Can Request Cloud Gate Sign-Off

Before proposing any change to `CLOUD_RELEASE_AUTHORIZED`, `SECURITY_EVIDENCE_VERIFIED`, or `OWNER_RELEASE_AUTHORIZED` in a future PR #31:

1. **Owner-approved SAST & Dependency Diff CI jobs** (Semgrep OSS + OSV-Scanner pinned by verified 40-hex commit SHAs in `docs/ACTION-PINS.md`, or verified GitHub Code Security entitlement) passing in hosted GitHub Actions with `exit-code: 1` and zero `continue-on-error: true`.
2. **Hosted `Security` workflow green runs** on the PR #31 head commit (Trivy, `npm audit`, and selected compensating scanners) plus hosted Windows & Linux `CI` green runs.
3. **Owner-recorded account-level Groq ZDR verification** (confirming ZDR enabled in Groq Console → Data Controls for the active organization and approved local secret storage of `GROQ_API_KEY`).
4. **Completed live synthetic Groq benchmark** (`scripts/eval-pr30-benchmark.mjs --live-groq --confirm-zdr --authorize-synthetic-benchmark`) meeting accuracy, latency, safety, and budget acceptance criteria.
5. **Explicit written owner sign-off** accepting any documented residual risks (such as Semgrep OSS intrafile scope vs CodeQL interprocedural analysis) and authorizing production cloud release separately from PR #30 integration.
