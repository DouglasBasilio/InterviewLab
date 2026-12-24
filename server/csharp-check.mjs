/**
 * Verificações do código C# gerado pelo Coding Mode.
 *  - sanityCheckCSharp: regras rápidas (regex) que apontam problemas comuns; NÃO é um verificador perfeito.
 *  - compileCSharp: valida SÓ por compilação (dotnet build) num diretório temporário; nunca executa o código.
 * O projeto, o nuget.config e o wrapper são nossos: o modelo só fornece o texto do snippet, e nenhum pacote é baixado.
 */
import { spawn } from 'node:child_process';
import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

export const MAX_SOURCE_CHARS = 20_000;
export const EXTERNAL_MESSAGE = 'Compilation not checked — external context required';

// ---------- Sanity checks ----------

function stripCommentsAndStrings(code) {
  return code.replace(/\/\*[\s\S]*?\*\//g, ' ').replace(/\/\/[^\n]*/g, ' ').replace(/@?"(?:[^"\\\n]|\\.)*"/g, '""');
}

/** Devolve [{ id, message }]. `question` ajuda a saber se cancelamento foi pedido. */
export function sanityCheckCSharp(code, { question = '', complexity = '', explanation = '' } = {}) {
  const warnings = [];
  const add = (id, message) => warnings.push({ id, message });
  if (!code || !code.trim()) { add('no-code', 'No code was produced.'); return warnings; }
  const body = stripCommentsAndStrings(code);

  if (/\/\/\s*TODO|\bthrow new NotImplementedException\b|\/\/\s*\.\.\.|\/\*\s*\.\.\.\s*\*\//i.test(code)) add('placeholder', 'Contains a TODO/placeholder.');
  if (/\basync\s+void\b/.test(body) && !/\basync\s+void\s+\w+\s*\([^)]*(?:object|EventArgs)/.test(body)) add('async-void', 'async void (use async Task).');
  if (/\.Result\b|\.Wait\(\s*\)|\.GetAwaiter\(\)\s*\.GetResult\(\)/.test(body)) add('blocking-async', 'Blocks on a task (.Result / .Wait()); prefer await.');
  if (/\basync\b/.test(body) && !/\bawait\b/.test(body)) add('async-no-await', 'async method without any await.');
  if (/\block\s*\([^)]*\)\s*\{[^{}]*\bawait\b/.test(body)) add('await-in-lock', 'await inside a lock block does not compile.');
  if (/\block\s*\(\s*(?:this|typeof\b[^)]*)\)/.test(body)) add('lock-this', 'lock(this)/lock(typeof) exposes the lock object.');
  if (/\b(?:Task\.(?:RunAsync|WhenAllAsync)|ConcurrentList<|ConcurrentHashSet<)/.test(body)) add('invented-api', 'Uses an API that does not exist in .NET.');
  // Valor padrão de parâmetro precisa ser constante (o erro visto com TimeSpan.FromSeconds(1)).
  if (/\(\s*[^()]*?\b\w+(?:<[^>]*>)?\s+\w+\s*=\s*(?:TimeSpan\.From\w+\(|new\s+(?!CancellationToken)\w+(?:<[^>]*>)?\(|DateTime(?:Offset)?\.\w+|Guid\.NewGuid)/.test(body)) {
    add('non-constant-default', 'Default parameter value is not a compile-time constant (e.g. TimeSpan.FromSeconds); use a nullable parameter or an overload.');
  }

  // Retry: compila, mas costuma estar semanticamente fraco.
  if (/\b(?:retry|retries|attempt)/i.test(body) && /catch\s*\(\s*Exception\b[^)]*\)\s*\{/.test(body)) add('retry-catches-all', 'Retries on every Exception (including non-transient failures and cancellation); restrict to transient errors and rethrow cancellation.');
  if (/\bCancellationToken\b/.test(body) && /\bFunc<\s*Task/.test(body)) add('token-not-propagated', 'CancellationToken is not passed to the operation; use Func<CancellationToken, Task<T>> so the work itself can be cancelled.');
  if (/\b\w*[dD]elay\w*\s*\*=|\b\w*[dD]elay\w*\s*=\s*[^;]*\*\s*2/.test(body) && !/Task\.Delay\(/.test(body)) add('delay-never-awaited', 'Backoff delay is computed but Task.Delay is never awaited.');
  const isRetry = /\b(?:retry|retries|attempt)/i.test(body);
  if (isRetry && /\bTask\.Delay\(/.test(body) && !/Math\.Pow|<<|\*=\s*2\b|\*\s*2\b|[Bb]ackoff|\bRandom\b/.test(body)) add('retry-fixed-delay', 'Retry waits a fixed delay; use exponential backoff with jitter so a struggling service is not hammered.');
  if (isRetry && /\b(?:maxAttempts|maxRetries|retryCount)\b/.test(body) && !/ArgumentOutOfRangeException|ArgumentException|ThrowIfLessThan|ThrowIfNegative|ThrowIfZero/.test(body)) add('retry-no-validation', 'Retry parameters are not validated (maxAttempts < 1 silently skips the operation or throws a misleading error).');
  // Compila, mas não faz retry: todo catch relança, então uma falha transitória sai do método na primeira vez.
  const catchBlocks = [...body.matchAll(/\bcatch\b[^{;]*\{([^{}]*)\}/g)].map(m => m[1]);
  if (isRetry && catchBlocks.length && catchBlocks.every(b => /\bthrow\b|\breturn\b/.test(b))) add('retry-never-retries', 'Every catch rethrows, so a transient failure is never retried; the retry catch must wait and continue the loop.');
  if (isRetry && /\bCancellationToken\.None\b/.test(body)) add('token-none-used', 'CancellationToken.None is used inside the retry; pass the caller\'s token to the operation and to Task.Delay.');
  // Espera depois da última tentativa: sem checagem de "é a última?", o Task.Delay roda antes de desistir.
  if (isRetry && /\bTask\.Delay\(/.test(body) && !/(?<!;\s*)\battempts?\s*(?:<|==|>=|!=)\s*\w*[mM]ax|\w*[mM]ax\w*(?:\s*-\s*1)?\s*(?:>|==|<=)\s*attempts?\b|\bisLast|\blast(?:Attempt)?\b/.test(body)) add('delay-after-last-attempt', 'Waits (Task.Delay) even after the last attempt; check attempt < maxAttempts before delaying so the original exception is thrown immediately.');
  for (const m of body.matchAll(/\bTimeSpan\s+(\w*[dD]elay\w*)\b/g)) {
    if ((body.match(new RegExp(`\\b${m[1]}\\b`, 'g')) || []).length < 2) add('delay-param-unused', `Parameter '${m[1]}' is declared but never used (the backoff ignores the configured delay).`);
  }
  if (/\b(?:ensured?|guarantee[sd]?|made sure)\b[^.]*\bidempoten/i.test(explanation)) add('claims-idempotency', 'The explanation claims the code guarantees idempotency; it cannot. Say the caller must supply an idempotent operation.');
  if (/O\([^)]*\b(?:delay|timeout|duration|time)\b[^)]*\)/i.test(complexity)) add('complexity-wall-clock', 'Complexity mentions delay/time; Big-O is in attempts (n = maxAttempts), delays only affect wall-clock time.');

  const wantsCancellation = /cancel/i.test(question);
  const tokenName = /\bCancellationToken\s+(\w+)/.exec(body)?.[1];
  if (wantsCancellation && !tokenName) add('cancellation-missing', 'Cancellation was requested but no CancellationToken is used.');
  if (tokenName) {
    const uses = (body.match(new RegExp(`\\b${tokenName}\\b`, 'g')) || []).length;
    if (uses < 2) add('cancellation-unused', `CancellationToken '${tokenName}' is declared but never used.`);
    if (/\bTask\.Delay\(\s*[^(),]+(?:\([^()]*\))?\s*\)/.test(body)) add('delay-ignores-token', 'Task.Delay does not receive the CancellationToken.');
  }
  for (const m of body.matchAll(/catch\s*\(\s*([\w.]+)[^)]*\)\s*when\s*\(([^)]*)\)/g)) {
    if (/OperationCanceledException$/.test(m[1])) continue;   // `catch (OperationCanceledException) when (ct.IsCancellationRequested)` é o filtro certo
    if (/IsCancellationRequested/.test(m[2]) && !/!\s*[\w.]*IsCancellationRequested/.test(m[2])) {
      add('cancellation-inverted', 'Catch filter handles/retries only when cancellation IS requested (logic looks inverted).');
    }
  }
  for (const m of body.matchAll(/catch\s*\(\s*(?:System\.)?OperationCanceledException[^)]*\)\s*(?:when\s*\([^)]*\)\s*)?\{([^{}]*)\}/g)) {
    if (!/\bthrow\b|\breturn\b/.test(m[1])) add('cancellation-swallowed', 'OperationCanceledException is swallowed (no throw/return).');
  }
  return warnings;
}

// ---------- Compilação ----------

const EXTERNAL = /Microsoft\.AspNetCore|ControllerBase|\bIActionResult\b|\bActionResult\b|\[\s*Http(?:Get|Post|Put|Delete|Patch)\b|\[\s*ApiController|\bWebApplication\b|\bDbContext\b|\bDbSet<|EntityFrameworkCore|Microsoft\.Extensions|\bILogger\b|\bIConfiguration\b|\bIServiceCollection\b|\bIHttpClientFactory\b|Newtonsoft|\bDapper\b|\bPolly\b|Serilog|MediatR|AutoMapper|FluentValidation|System\.Reactive|\bIObservable<|\bMoq\b|\bXunit\b|\bNUnit\b|\[\s*(?:Fact|Test|TestMethod)\b/;

export const needsExternalContext = code => EXTERNAL.test(code);

const PROJECT = (tfm, outputType = 'Library') => `<Project Sdk="Microsoft.NET.Sdk">
  <PropertyGroup>
    <TargetFramework>${tfm}</TargetFramework>
    <OutputType>${outputType}</OutputType>
    <ImplicitUsings>enable</ImplicitUsings>
    <Nullable>enable</Nullable>
    <TreatWarningsAsErrors>false</TreatWarningsAsErrors>
    <EnableNETAnalyzers>false</EnableNETAnalyzers>
    <NuGetAudit>false</NuGetAudit>
  </PropertyGroup>
</Project>
`;
const NUGET_CONFIG = '<?xml version="1.0" encoding="utf-8"?>\n<configuration><packageSources><clear /></packageSources></configuration>\n';
const GLOBAL_USINGS = 'global using System.Collections.Concurrent;\nglobal using System.Text;\nglobal using System.Text.RegularExpressions;\nglobal using System.Threading.Channels;\nglobal using System.Diagnostics;\n';
const TYPE_DECL = /^\s*(?:(?:public|internal|private|protected|static|sealed|abstract|partial|readonly|unsafe|file)\s+)*(?:class|record|struct|interface|enum)\s+\w+/m;

const STATEMENT_START = /^(?:var\s|await\s|using\s+var\s|using\s*\(|foreach\s*\(|for\s*\(|while\s*\(|if\s*\(|Console\.|[A-Za-z_][\w.]*\s*=[^=>]|[A-Za-z_][\w.<>]*\([^)]*\)\s*;)/;

/** O snippet tem instruções soltas (top-level statements, como num Program.cs)? Olha só as linhas fora de chaves. */
export function hasTopLevelStatements(code) {
  let depth = 0;
  for (const line of stripCommentsAndStrings(code).split('\n')) {
    const text = line.trim();
    if (depth === 0 && text && STATEMENT_START.test(text)) return true;
    for (const ch of text) { if (ch === '{') depth++; else if (ch === '}') depth = Math.max(0, depth - 1); }
  }
  return false;
}

/** Snippet → arquivo .cs. Métodos soltos entram numa classe criada por nós; classes completas seguem como estão. */
export function wrapSnippet(code) {
  if (TYPE_DECL.test(code) || hasTopLevelStatements(code)) return code;
  const lines = code.split('\n');
  const usings = lines.filter(l => /^\s*using\s+[\w.]+\s*;\s*$/.test(l));
  const rest = lines.filter(l => !usings.includes(l));
  return `${usings.join('\n')}\npublic class Snippet\n{\n${rest.join('\n')}\n}\n`;
}

/** Roda um processo com tempo limite e, no Windows, mata a árvore inteira (MSBuild deixa processos filhos). */
export function runProcess(command, args, { cwd, timeoutMs, env = process.env } = {}) {
  return new Promise(resolve => {
    let stdout = '', stderr = '', timedOut = false, settled = false;
    const finish = result => { if (!settled) { settled = true; clearTimeout(timer); resolve({ stdout, stderr, timedOut, ...result }); } };
    let child;
    try { child = spawn(command, args, { cwd, env, windowsHide: true, shell: false }); } catch (error) { return resolve({ code: null, stdout, stderr, timedOut, error }); }
    const timer = setTimeout(() => {
      timedOut = true;
      if (process.platform === 'win32' && child.pid) spawn('taskkill', ['/PID', String(child.pid), '/T', '/F'], { windowsHide: true }).on('error', () => {});
      else child.kill('SIGKILL');
      setTimeout(() => finish({ code: null }), 500);
    }, timeoutMs);
    child.stdout.on('data', d => { stdout += d; });
    child.stderr.on('data', d => { stderr += d; });
    child.on('error', error => finish({ code: null, error }));
    child.on('close', code => finish({ code }));
  });
}

let tfmCache;
export const resetCompilerCache = () => { tfmCache = undefined; };
async function targetFramework(runner) {
  if (tfmCache) return tfmCache;
  const r = await runner('dotnet', ['--version'], { timeoutMs: 15_000 });
  if (r.error || r.code !== 0) return null;
  const major = /^(\d+)\./.exec(r.stdout.trim())?.[1];
  return (tfmCache = major ? `net${major}.0` : null);
}

let queue = Promise.resolve();   // uma compilação por vez: não disputa a CPU com Whisper/Ollama
const serialize = fn => { const run = queue.then(fn, fn); queue = run.catch(() => {}); return run; };

const parseErrors = output => {
  const seen = new Set(), errors = [];
  for (const m of output.matchAll(/error (CS\d+): (.*?)(?: \[[^\]]*\])?\s*$/gm)) {
    const key = `${m[1]}${m[2]}`;
    if (!seen.has(key)) { seen.add(key); errors.push({ code: m[1], message: m[2].trim() }); }
  }
  return errors;
};

/**
 * Compila o snippet (nunca executa). Resultado: { status: 'ok' | 'error' | 'skipped' | 'timeout', message, errors }.
 * `runner` e `timeoutMs` são injetáveis para testes.
 */
export function compileCSharp(code, { timeoutMs = 90_000, runner = runProcess, maxChars = MAX_SOURCE_CHARS } = {}) {
  if (typeof code !== 'string' || !code.trim()) return Promise.resolve({ status: 'skipped', message: 'No code to compile.', errors: [] });
  if (code.length > maxChars) return Promise.resolve({ status: 'skipped', message: 'Code too large to compile-check.', errors: [] });
  if (needsExternalContext(code)) return Promise.resolve({ status: 'skipped', message: EXTERNAL_MESSAGE, errors: [] });
  return serialize(async () => {
    const tfm = await targetFramework(runner);
    if (!tfm) return { status: 'skipped', message: '.NET SDK not available — compilation not checked.', errors: [] };
    const dir = await mkdtemp(path.join(os.tmpdir(), 'interview-lab-cs-'));
    try {
      await Promise.all([
        writeFile(path.join(dir, 'Snippet.csproj'), PROJECT(tfm, hasTopLevelStatements(code) ? 'Exe' : 'Library')),   // Exe só para compilar instruções soltas; nunca é executado
        writeFile(path.join(dir, 'nuget.config'), NUGET_CONFIG),
        writeFile(path.join(dir, 'Usings.cs'), GLOBAL_USINGS),
        writeFile(path.join(dir, 'Code.cs'), wrapSnippet(code))
      ]);
      const env = { ...process.env, DOTNET_CLI_TELEMETRY_OPTOUT: '1', DOTNET_NOLOGO: '1', DOTNET_SKIP_FIRST_TIME_EXPERIENCE: '1', MSBUILDDISABLENODEREUSE: '1' };
      const r = await runner('dotnet', ['build', 'Snippet.csproj', '-nologo', '-v:q', '-nodeReuse:false', '-p:UseSharedCompilation=false'], { cwd: dir, timeoutMs, env });
      if (r.timedOut) return { status: 'timeout', message: `Compilation check timed out after ${Math.round(timeoutMs / 1000)}s.`, errors: [] };
      if (r.error) return { status: 'skipped', message: '.NET SDK not available — compilation not checked.', errors: [] };
      if (r.code === 0) return { status: 'ok', message: 'Compiles', errors: [] };
      const errors = parseErrors(`${r.stdout}\n${r.stderr}`);
      if (errors.length && errors.every(e => e.code === 'CS0246' || e.code === 'CS0234')) {
        const names = [...new Set(errors.map(e => /'([^']+)'/.exec(e.message)?.[1]).filter(Boolean))].slice(0, 4).join(', ');
        return { status: 'skipped', message: `Compilation not fully checked — snippet assumes types it does not define (${names})`, errors };
      }
      const first = errors[0];
      return { status: 'error', message: first ? `${first.code}: ${first.message}` : 'Build failed.', errors };
    } finally {
      await rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }).catch(() => {});
    }
  });
}
