# Per-Question Resume Context Validation

Local validation using a simulated provider. Each cell shows the estimated token count (`Math.ceil(chars / 4)`) and the resume sections retained in the JSON payload after filtering. `0` indicates that zero resume text was transmitted to the simulated provider.

Section labels: `profile` (professional header), `current` (current role), `matched` (retrieved relevant excerpt), `reliability` (change control and reliability), `modernization` (legacy modernization), and `boundaries` (explicit experience boundaries). Counts exclude job description, playbook, and conversation history.

Reference table generated with the default synthetic profile (`node scripts/validate-interview-cv.mjs --synthetic`):

| Question | synthetic |
| --- | --- |
| What are Angular signals? | 0 |
| What else came with Angular 16+? | 0 |
| What can you tell me about the router module? | 0 |
| What are route guards in Angular? | 0 |
| How does lazy loading work in Angular? | 0 |
| How do route guards and lazy loading differ? | 0 |
| What does async await do for I/O? | 0 |
| How do scoped and singleton lifetimes differ? | 0 |
| How do you cancel a long running task in C#? | 0 |
| What is a Windows Service? | 0 |
| How would you troubleshoot a Windows Service that will not start? | 0 |
| How would you stop a worker gracefully? | 0 |
| How do you keep a WinForms UI responsive? | 0 |
| How do you update a control from a worker thread? | 0 |
| What is ClickOnce used for? | 0 |
| How would you diagnose a slow SQL query? | 0 |
| What is a covering index? | 0 |
| How do you handle deadlocks? | 0 |
| How does SFTP differ from FTPS? | 0 |
| How do you verify an SFTP server identity? | 0 |
| What if an upload fails after sending the file? | 0 |
| What is SOAP? | 0 |
| How would you diagnose a SOAP fault? | 0 |
| What is WSDL? | 0 |
| How do you trace a production failure across layers? | 34 profile |
| How do you avoid duplicate job processing? | 0 |
| How would you handle a production outage? | 0 |
| How would you modernize a legacy .NET application? | 0 |
| How do you make a schema migration reversible? | 0 |
| How do feature flags reduce release risk? | 0 |
| Tell me about a time you prevented duplicate processing. | 34 profile |
| How would you handle a disagreement about a risky change? | 0 |
| What version of Angular are you using? | 34 profile |
| Have you used Windows Services in production? | 34 profile |
| Why are you interested in this role? | 34 profile |
| Tell me about yourself. | 28 profile |
| Me fale sobre você. | 28 profile |
| Walk me through your resume. | 28 profile |
| What are your strengths? | 34 profile |
| Quais são seus pontos fortes? | 34 profile |
| What is your current role? | 34 profile |
| Por que você quer esta vaga? | 34 profile |
| SQL Server? | 0 |

## Diagnostic Summary

- Purely conceptual questions transmit `0` resume tokens to the simulated provider.
- In structured profiles with named sections (`Current`, `Legacy modernization`, `Change control & reliability`, `Honest boundaries`), production-scenario questions select only pertinent bounded sections (`reliability`, `modernization`, `boundaries`), staying within the ~190-token cap (verified in `tests/session-evidence.test.mjs`).
- Personal introduction, current role, role-fit, and technology-version questions retrieve the active profile in both English and Portuguese while omitting job-scheduler details from generic introductions (`28` tokens for *"Tell me about yourself."* vs. `34` for *"What are your strengths?"* in the synthetic fixture).
- The first 35 questions come from `scripts/interview-quality-cases.mjs`; the final 8 verify introduction, profile grounding, and language continuity.
- To reproduce locally:
  - Reproducible synthetic profile: `node scripts/validate-interview-cv.mjs --synthetic`
  - Optional local profiles in an external private dataset: `node scripts/validate-interview-cv.mjs [prefix...]`
- The script intercepts JSON at the simulated adapter; it does not measure live Groq availability, latency, or generation quality.

## Bilingual Prepared Answers

In `TECHNICAL` and `PERSONAL` prepared banks, `a` holds the English answer and the optional `aPt` field holds the Portuguese translation. Include phrasings in both languages under `q`:

```json
{
  "id": "dependency_injection",
  "kind": "concept",
  "keys": ["dependency injection", "injeção de dependência"],
  "q": ["What is dependency injection?", "O que é injeção de dependência?"],
  "a": "Dependency injection supplies dependencies from outside a class to simplify unit testing.",
  "aPt": "A injeção de dependência fornece as dependências de fora da classe para facilitar os testes."
}
```

Entries without `aPt` are skipped by the Portuguese prepared index. Any private dataset files remain strictly outside this repository.
