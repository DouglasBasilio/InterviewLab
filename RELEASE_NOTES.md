# Release Notes — 3.7.0-rc.3 (Public Review Candidate)

This release candidate (`3.7.0-rc.3`) is prepared for local technical review and portfolio inspection. It is **not** a stable public release, carries no support commitment, and has **no adopted project license** (`package.json` remains `"private": true`; see [THIRD_PARTY.md](THIRD_PARTY.md)).

## Highlights

- **Generic local-first distribution:** Contains zero personal candidate records, optional external private dataset contract (`INTERVIEWLAB_DATA_MODE=private`), and a synthetic fixture (`fixtures/profile.synthetic.json`) for safe evaluation ([PRIVACY.md](PRIVACY.md)).
- **Local security hardening:** Loopback-only binding (`127.0.0.1`), strict `Host`/`Origin`/`Sec-Fetch-Site` checks, strict CSP without inline scripts/styles, centralized safe error responses, metadata-only redacted logging, and fingerprint-verified Windows launchers ([SECURITY.md](SECURITY.md)).
- **Deterministic grounding & CV alignment:** Evidence-based factual validation (`server/factual-validator.mjs`), strategic resume analysis and ATS-friendly PDF export (`shared/cv-analyzer.mjs`, `shared/cv-tailor.mjs`, `shared/cv-validator.mjs`, `server/cv-pdf.mjs`), and fail-closed optional cloud provider architecture (`server/llm/`).
- **Test stability hardening:** Root-scoped `res.sendFile()` for SPA entry routes under dot-prefixed parent directories, resilient Windows Chromium temporary profile cleanup (`EBUSY` handling + guaranteed HTTP server teardown), and subprocess environment isolation in security and tuning tests.
- **Reproducible local checks:** `npm run ci:local` runs syntax validation, strict workflow governance checks, synthetic Node and Chromium E2E tests, generic startup smoke, and optional Python unit tests ([docs/CI.md](docs/CI.md)).
- **Planned roadmap documentation:** Added architecture and feature specifications for the upcoming **AI Mock Interview** training module ([docs/roadmap.md](docs/roadmap.md), [docs/architecture/mock-interview.md](docs/architecture/mock-interview.md), [docs/features/ai-mock-interview.md](docs/features/ai-mock-interview.md))—documented strictly as planned work, not yet implemented.

## Known Gaps & Open Gates

- No project license adopted; third-party licensing review items remain open in [THIRD_PARTY.md](THIRD_PARTY.md).
- Permanent cloud release gates remain closed (`CLOUD_RELEASE_AUTHORIZED = false`, `SECURITY_EVIDENCE_VERIFIED = false`, `OWNER_RELEASE_AUTHORIZED = false`; see [docs/V1-RF-026-SECURITY-EVIDENCE.md](docs/V1-RF-026-SECURITY-EVIDENCE.md)).
- Offline review did not run `npm audit`, live audio/model quality benchmarks, optional `.NET` checks, or hosted Linux/CodeQL/Sonar workflows.

## Verifying a Source Archive

Before installing dependencies, verify the archive SHA-256 against `SHA256SUMS.txt` (when distributed as a release archive), extract outside existing repositories, and run:

```bash
node scripts/public-source-guard.mjs
python -I verify-source.py
```

See [docs/RELEASING.md](docs/RELEASING.md) and [docs/FIRST-PUBLICATION.md](docs/FIRST-PUBLICATION.md) for the complete verification procedure.
