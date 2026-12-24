/**
 * Coding Mode no servidor: decide se a pergunta é de código (detector compartilhado), procura um padrão preparado
 * e, se não houver, monta o prompt de engenharia de software para o Ollama. O servidor não guarda estado:
 * a sessão de código vem do navegador a cada pedido (problema + esclarecimentos + solução atual).
 */
import { detectCoding, LANGUAGE_LABEL } from '../shared/coding.mjs';import { matchCodingTemplate } from './coding-templates.mjs';

export const CODING_NUM_PREDICT = Number(process.env.CODING_NUM_PREDICT) || 650;

/** null (não é código) ou { ...detecção, prepared } — `prepared` só existe para pedidos novos e claros de padrões clássicos. */
export function planCoding({ question, codingLanguage, codingSession, mode }, { template = matchCodingTemplate } = {}) {
  const detected = detectCoding(question, { preferred: codingLanguage, session: codingSession, force: mode === 'coding' });
  if (!detected.coding) return null;
  const prepared = detected.kind === 'write' ? template(question, detected.language) : null;
  return { ...detected, prepared };
}

// Só perguntas que se apoiam na experiência/arquitetura do candidato recebem contexto do CV/Playbook.
const NEEDS_BACKGROUND = /\b(?:you (?:described|mentioned|said|talked)|earlier|before|your (?:project|projects|experience|architecture|system|resume|cv|current|last|previous)|in your (?:current|last|previous|project)|at (?:work|your company)|the architecture)\b/i;
export const needsBackground = question => NEEDS_BACKGROUND.test(question);

const BASE = `You are a senior software engineer helping a candidate solve a live coding problem in a job interview.
CORRECTNESS comes before sophistication. Prefer the simplest correct solution; the candidate must be able to explain every line.
Use only language, framework and library APIs you are confident exist. Never invent methods, overloads, types or packages.
For algorithm problems avoid unnecessary abstractions, dependency injection, architecture layers and interfaces; avoid clever LINQ when a loop is clearer.
If the problem lacks required types or schema, state the smallest reasonable assumption in one short sentence.
Return a short approach, the code, a concise explanation to say aloud, the complexity and the important edge cases.
Do not add a "Main" program or unit tests unless asked.
Complexity is stated in terms of the input or the number of attempts, never in terms of delays or durations (wall-clock time can be mentioned separately).
WHAT TO SAY explains the key design decisions (for example what is retried, how cancellation is handled), not just the loop.
Before answering, silently verify (never write this checklist): does the code compile conceptually; are the return types consistent; are async/await semantics correct; is cancellation handled correctly; are the complexity claims correct; did I invent an API? Fix any problem before you answer.`;

const LANGUAGE_RULES = {
  csharp: `C# rules: syntactically valid modern C# that compiles as written; clear names and small methods; return types consistent with the signature.
Default parameter values must be compile-time constants (never TimeSpan.FromSeconds(...) or new objects): use a nullable parameter or an overload instead.
Async: never async void, never .Result or .Wait(); do not mark a method async unless it awaits something (otherwise return the Task directly); prefer Task.WhenAll for independent async operations.
Cancellation: when cancellation is requested or relevant, accept a CancellationToken and pass it to every awaited call (Task.Delay(delay, token), HttpClient calls, etc.), call token.ThrowIfCancellationRequested() in loops where useful, and never swallow OperationCanceledException. Cancellation is NOT a retryable failure: in retry loops use catch (OperationCanceledException) { throw; } before the generic catch, or a filter such as catch (Exception ex) when (ex is not OperationCanceledException && attempt < maxAttempts).
Retry/resilience: retry only transient failures (catch (Exception ex) when (IsTransient(ex)) or a small explicit list), rethrow OperationCanceledException immediately, pass the CancellationToken into the operation itself (Func<CancellationToken, Task<T>>) and into Task.Delay, validate maxAttempts (throw ArgumentOutOfRangeException when < 1), wait with exponential backoff plus jitter (capped), and when the attempts run out let the ORIGINAL exception propagate (throw;) — WHAT TO SAY must describe exactly that, never a different exception than the code throws. Say that the CALLER must pass an idempotent operation — never claim the code ensures or guarantees idempotency. Use the delay parameter as the base of the backoff (delay * 2^(attempt-1)) and do not wait after the last attempt. Use Random.Shared.
Use LINQ only when it improves clarity (avoid it for algorithm problems). Use dependency injection only when the problem calls for architecture. Avoid static or global mutable state.
Start with the simple solution; add "Simple solution" and "Optimized solution" only when the optimization truly helps.`,
  typescript: `TypeScript rules: strict-friendly code with explicit, useful types; avoid any (use unknown or generics); prefer idiomatic arrays, Map and Set; use async/await for asynchronous code.`,
  javascript: `JavaScript rules: modern ES2020+ syntax, const/let, idiomatic arrays, Map and Set, async/await for asynchronous code. No TypeScript types.`,
  sql: `SQL rules: write standard, readable SQL (SQL Server syntax unless told otherwise). Do not invent a schema: state the minimal table and column assumptions in one sentence.
Comment on indexes, joins, grouping, window functions, the execution plan and SARGability where they matter.`
};

const FORMATS = {
  write: `## APPROACH
<one or two sentences, plus any assumption>
## CODE
<one fenced code block tagged with the language>
## WHAT TO SAY
<three or four short sentences in first person that the candidate can say aloud>
## COMPLEXITY
<time and space>
## EDGE CASES
<two to four short items>`,
  sql: `## APPROACH
<one or two sentences, plus the schema assumption>
## QUERY
<one fenced code block tagged sql>
## WHY IT WORKS
<three or four short sentences in first person that the candidate can say aloud>
## PERFORMANCE NOTES
<indexes, execution plan, SARGability>
## EDGE CASES
<two to four short items>`,
  review: `## ISSUE
<what is wrong, in one or two sentences>
## FIXED CODE
<one fenced code block tagged with the language>
## WHY
<two or three short sentences in first person that the candidate can say aloud>
## RISKS / EDGE CASES
<two to four short items>`
};

const REVIEW_NOTE = `The interviewer may be showing code on a shared screen that you cannot see. If the code is not in the message, say so in ISSUE, name the most likely problems for this kind of code, and show a corrected general pattern.`;
const FOLLOWUP_NOTE = `This is a follow-up in an ongoing session: apply the interviewer's latest request to the CURRENT SOLUTION and return the COMPLETE UPDATED code (the whole class or function, never a loose fragment or a diff). If the request is only a question and the code does not need to change, write exactly "No change." under the code heading (no code block) and answer the question in the other sections. Keep the same language unless asked to convert.`;

export function codingSystemPrompt({ language, kind }) {
  const format = kind === 'review' ? FORMATS.review : language === 'sql' ? FORMATS.sql : FORMATS.write;
  return [BASE, LANGUAGE_RULES[language] || LANGUAGE_RULES.csharp,
    ...(kind === 'review' ? [REVIEW_NOTE] : []), ...(kind === 'followup' ? [FOLLOWUP_NOTE] : []),
    `Reply using exactly these sections, each heading on its own line, and nothing outside them:\n${format}`].join('\n\n');
}

/** Uma única tentativa de correção: devolve ao modelo a resposta anterior e os problemas que as checagens encontraram. */
export function buildRepairMessages({ question, language, answer, problems }) {
  const label = LANGUAGE_LABEL[language] || 'C#';
  const user = [`Language: ${label}`, `INTERVIEWER:\n${question}`, `YOUR PREVIOUS ANSWER:\n${answer}`,
    `AUTOMATIC CHECKS FOUND THESE PROBLEMS:\n${problems.map(p => `- ${p}`).join('\n')}`,
    'Rewrite the COMPLETE answer fixing every problem above. Keep the same sections, and make WHAT TO SAY describe the corrected behaviour (for example what happens when the attempts run out). Do not mention the checks.'].join('\n\n');
  return [{ role: 'system', content: codingSystemPrompt({ language, kind: 'write' }) }, { role: 'user', content: user }];
}

/** Mensagens do Ollama para o Coding Mode. Sem CV/vaga/playbook, a não ser `background` (só quando a pergunta o exige). */
export function buildCodingMessages({ question, language, kind, session, background = '' }) {
  const label = LANGUAGE_LABEL[language] || 'C#';
  const parts = [`Language: ${label}`];
  if (background) parts.push(`Candidate background (use only if the request refers to it):\n${background}`);
  if (kind === 'followup' && session?.problem) {
    parts.push(`ORIGINAL PROBLEM:\n${session.problem}`);
    if (session.clarifications?.length) parts.push(`INTERVIEWER CLARIFICATIONS SO FAR:\n${session.clarifications.map(c => `- ${c}`).join('\n')}`);
    parts.push(session.solution
      ? `CURRENT SOLUTION (${LANGUAGE_LABEL[session.language] || label}):\n\`\`\`\n${session.solution}\n\`\`\``
      : 'CURRENT SOLUTION: none yet.');
    parts.push(`INTERVIEWER'S LATEST REQUEST:\n${question}`);
  } else {
    parts.push(`${kind === 'review' ? 'INTERVIEWER (code review)' : 'INTERVIEWER'}:\n${question}`);
  }
  parts.push('Reply now using only the required sections, in order.');
  return [{ role: 'system', content: codingSystemPrompt({ language, kind }) }, { role: 'user', content: parts.join('\n\n') }];
}
