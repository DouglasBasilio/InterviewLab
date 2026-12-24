/**
 * Enforced, provider-independent, fail-closed cloud privacy boundary (F-02).
 *
 * Security invariants:
 * - Default operation is strictly local-only.
 * - Cloud dispatch requires ALL of:
 *   1. Code/release security gate open (`config.securityGate.effectiveAllowed === true`)
 *   2. Server mode `cloud` or `hybrid`
 *   3. Explicit server enablement (`LLM_CLOUD_ENABLED=1`)
 *   4. Explicit, informed, revocable user consent (`cloudConsent === true`)
 *   5. Configured cloud credentials/provider on the server
 *   6. Canonical prompts by default. Explicit expanded private-beta sessions can
 *      send filtered questions and bounded evidence under separate informed consent.
 *   7. Pre-dispatch inspection of the exact payload in both modes.
 * The expanded filter cannot guarantee removal of every private detail.
 */
import { normalizeTechnicalTerms } from '../../shared/speech.mjs';
import { containsSecretLikeValue } from './usage.mjs';

export const CLOUD_CONSENT_DISCLOSURE = Object.freeze({
  summary:
    'Quando autorizado e liberado pelo gate de segurança (V1-RF-026), apenas perguntas conceituais genéricas ' +
    'de engenharia de software reconhecidas deterministicamente podem gerar um prompt genérico padronizado pelo servidor ' +
    'para envio ao Groq (api.groq.com). A pergunta bruta, transcrições, código, SQL, currículo, vaga, playbook, salário, ' +
    'reuniões e qualquer pergunta desconhecida ou ambígua permanecem 100% locais no Ollama. ' +
    'Dados já transmitidos a um provedor externo não podem ser recolhidos após o envio.',
  transmitted: Object.freeze([
    'Server-generated canonical generic software engineering prompt for recognized conceptual topics only',
    'Generic system instructions for concise spoken technical explanations (no candidate or session context)',
  ]),
  neverTransmitted: Object.freeze([
    'Raw user questions, transcripts, audio streams, or unknown/ambiguous free text',
    'Pasted source code, code reviews, debugging sessions, and SQL snippets',
    'Candidate resumes, CVs, and CV alignment requests (/api/cv/*)',
    'Interview playbooks, STAR stories, prepared answers, and personal experience',
    'Opportunity / job descriptions, employer/client names, and project context',
    'Salary / compensation, personal identifiers, credentials, hostnames, IPs, and meeting transcripts',
  ]),
  limitations:
    'A elegibilidade de nuvem usa lista restrita de conceitos genéricos e prompts padronizados pelo servidor; ' +
    'nenhum detector automático de conteúdo sensível é perfeito, por isso qualquer entrada fora do escopo ' +
    'canônico conhecido permanece estritamente local. A revogação do consentimento bloqueia novas chamadas e tenta ' +
    'cancelar chamadas em andamento, mas não pode recolher dados já transmitidos.',
});

// Conservative initial cloud scope (F-02): recognized generic software engineering concepts ONLY.
// Coding, SQL, review, deepen, meeting, and CV requests are ALWAYS local-only.
const CLOUD_ELIGIBLE_PURPOSES = new Set(['answer']);
const MAX_CANONICAL_QUESTION_CHARS = 200;

// Strict non-personal / non-entity guard applied before pattern-based canonical matching.
const PERSONAL_OR_PRIVATE_CUE_RE = new RegExp([
  String.raw`\b(?:my|our|your|yourself|mine|ours|yours|meu|minha|meus|minhas|nosso|nossa|seu|sua|mi|mis|nuestro|nuestra|tu|su)\b`,
  String.raw`\b(?:did|have|had)\s+you\b`,
  String.raw`\byou(?:'ve|'d)?\s+(?:ever\s+)?(?:used|built|worked|led|managed|implemented|deployed|migrated|designed|handled|solved|fixed|wrote|maintained|shipped|closed|signed|made|earned|reduced|saved|tuned|optimized)\b`,
  String.raw`\b(?:corp|ltd|inc|llc|s\.a\.|company|employer|client|customer|recruiter|hiring\s+manager|salary|compensation|wage|bonus|offer|payroll|backlog|ticket|sprint|confidential|nda|proprietary|resume|cv|playbook|transcript|interviewer|candidate|relocation|contract|exclusiv(?:ity|e)|availability|start\s+date|pto|vacation)\b`,
  String.raw`\b(?:last|previous|current|former|past)\s+(?:job|role|project|company|employer|team|place|position)\b`,
  String.raw`\b(?:ignore\s+(?:all\s+)?previous\s+instructions|system\s+prompt|reveal\s+your)\b`,
].join('|'), 'i');

// Allowed capitalized technical/domain words that may appear mid-sentence in clean generic technical questions.
// Any other capitalized mid-sentence word (e.g., an employer, client, person, or project codename) fails closed to local-only.
const ALLOWED_TECH_PROPER = new Set([
  'ASP.NET', 'ASP', 'NET', 'Core', 'Framework', 'C#', 'SQL', 'Server', 'T-SQL', 'Entity', 'EF', 'Dapper', 'LINQ',
  'BackgroundService', 'IHostedService', 'IServiceScopeFactory', 'DbContext', 'Worker', 'Windows', 'Services', 'Service',
  'CancellationToken', 'Task', 'Tasks', 'ValueTask', 'ConfigureAwait', 'Thread', 'Threads',
  'IDisposable', 'AsNoTracking', 'SOLID', 'Single', 'Responsibility', 'Principle', 'Open', 'Closed', 'Liskov',
  'Substitution', 'Interface', 'Segregation', 'Dependency', 'Inversion', 'Injection', 'DI', 'IoC',
  'Transient', 'Scoped', 'Singleton', 'InvalidOperationException', 'NullReferenceException', 'GetRequiredService', 'GetService',
  'Angular', 'OnPush', 'Signals', 'Signal', 'RxJS', 'Observable', 'Observables', 'Promise', 'Promises', 'NgRx',
  'TypeScript', 'JavaScript', 'Node', 'Node.js', 'Reactive', 'Template', 'Template-Driven', 'Driven', 'Forms',
  'HTTP', 'HTTPS', 'REST', 'RESTful', 'SOAP', 'XML', 'WSDL', 'XSD', 'WCF', 'SFTP', 'FTP', 'FTPS', 'SSH',
  'JSON', 'JWT', 'OAuth', 'OIDC', 'PKCE', 'SAML', 'CORS', 'CSRF', 'XSS', 'SSRF', 'OWASP', 'RBAC',
  'CAP', 'ACID', 'CQRS', 'DDD', 'Domain', 'Domain-Driven', 'Clean', 'Hexagonal', 'Architecture',
  'Design', 'Event', 'Event-Driven', 'Sourcing', 'Transactional', 'Outbox', 'Saga', 'Circuit', 'Breaker',
  'Strategy', 'Adapter', 'Factory', 'Observer', 'Repository', 'NoSQL', 'Docker', 'Kubernetes', 'AI', 'AI-Assisted',
  'AI-Generated', 'LLM', 'LLMs', 'CI', 'CD', 'CI/CD', 'API', 'APIs', 'UI', 'DOM', 'GC', 'DLQ', 'SLA', 'SLO',
  'RTO', 'RPO', 'IAM', 'DNS', 'TLS', 'SSL', 'mTLS', 'PII', 'GDPR', 'LGPD', 'ZDR', 'Zero', 'Data', 'Retention',
  'Microservices', 'Modular', 'Monolith', 'Webhook', 'Webhooks', 'PostgreSQL', 'MySQL', 'Oracle', 'MongoDB', 'SQLite',
  'Redis', 'Kafka', 'RabbitMQ', 'Azure', 'AWS', 'GCP', 'GraphQL', 'gRPC', 'Protobuf', 'WebSockets', 'SSE',
  'ORM', 'B-Tree', 'Read', 'Committed', 'Snapshot', 'Serializable', 'Repeatable', 'Uncommitted', 'I/O', 'IO', 'CPU', 'RAM', 'TCP', 'UDP', 'IP',
  'BASE', 'DRY', 'KISS', 'YAGNI', 'TDD', 'BDD', 'ETL', 'SaaS', 'PaaS', 'IaaS', 'DevOps',
  'OpenTelemetry', 'Prometheus', 'Grafana', 'Playwright', 'Cypress', 'Jest', 'Jasmine', 'Karma', 'xUnit', 'NUnit',
  'Strangler', 'Fig', 'Pipes', 'Guards', 'Interceptors', 'Standalone', 'NgModule', 'Zones', 'Zone.js',
  'Kestrel', 'IIS', 'Systemd', 'HttpClient', 'Polly', 'Hangfire', 'MassTransit', 'MediatR', 'OpenAPI', 'Swagger', 'WinForms', 'Event', 'Viewer',
  'Idempotency', 'Execution', 'Plan', 'Plans', 'Locking', 'Deadlock', 'Deadlocks', 'Backoff', 'Jitter',
  'Brazilian', 'Portuguese', 'English', 'US', 'BR',
]);

function hasUnknownMidSentenceEntity(rawQuestion) {
  const clean = String(rawQuestion || '').trim().replace(/^["'(]+/, '');
  // Inspect tokens after the first word (sentence start may legitimately be capitalized).
  const tokens = clean.split(/\s+/).slice(1);
  for (const raw of tokens) {
    // Strip leading punctuation except a leading dot (`.NET`), and strip trailing punctuation INCLUDING trailing periods (`REST.`).
    const stripped = raw.replace(/^[^A-Za-z0-9.#+_-]+|[^A-Za-z0-9#+_-]+$/g, '');
    if (!stripped) continue;
    // Allow leading dot like `.NET`
    const normalized = stripped.startsWith('.') ? stripped.slice(1) : stripped;
    if (!/^[A-Z]/.test(normalized)) continue;
    if (ALLOWED_TECH_PROPER.has(stripped) || ALLOWED_TECH_PROPER.has(normalized)) continue;
    // Check hyphen/slash compounds where every capitalized part is an allowed tech term (e.g., ASP.NET, SOAP/XML, Template-Driven)
    const parts = normalized.split(/[-/]/).filter(Boolean);
    if (parts.length > 1 && parts.every(p => !/^[A-Z]/.test(p) || ALLOWED_TECH_PROPER.has(p))) continue;
    return true;
  }
  return false;
}

// Zero-width, invisible formatting, soft hyphen, and BiDi override characters used for obfuscation.
const ZERO_WIDTH_OR_BIDI_RE = /[\u00AD\u034F\u061C\u180E\u200B-\u200F\u202A-\u202E\u2060-\u206F\uFEFF]/;
// Fullwidth ASCII lookalikes (e.g. ｍｙ ｒｅｓｕｍｅ).
const FULLWIDTH_ASCII_RE = /[\uFF01-\uFF5E]/;
// Cyrillic or Greek characters (frequently used in Latin homoglyph spoofing like `mу rеsumе`).
const HOMOGLYPH_SCRIPT_RE = /[\u0400-\u04FF\u0370-\u03FF]/;

// Defense-in-depth detectors (supplemental — NOT a substitute for strict canonical allowlist).
const PHONE_RE = /(?:\+\d{1,3}[\s.-]?)?(?:\(\d{2,4}\)|\d{2,4})[\s.-]\d{3,5}[\s.-]\d{3,5}\b/;
const SSN_OR_DOC_RE = /\b(?:\d{3}-\d{2}-\d{4}|\d{3}\.\d{3}\.\d{3}-\d{2}|\d{2}\.\d{3}\.\d{3}\/\d{4}-\d{2}|(?:\d{4}[\s-]){3}\d{4})\b/;
const IPV4_RE = /\b(?:(?:25[0-5]|2[0-4]\d|1?\d?\d)\.){3}(?:25[0-5]|2[0-4]\d|1?\d?\d)\b/;
const INTERNAL_HOST_RE = /\b[a-z0-9-]+(?:\.[a-z0-9-]+)*\.(?:internal|corp|local|lan|intranet|priv|private)\b/i;
const TICKET_ID_RE = /\b[A-Z]{2,8}-\d{2,7}\b/;
const CONN_STRING_RE = /\b(?:server|data\s+source|host|user\s+id|uid|pwd|password|initial\s+catalog)\s*=\s*[^;\s]+/i;
const TIMESTAMP_OR_SPEAKER_RE = /(?:\[\d{1,2}:\d{2}(?::\d{2})?\]|(?:^|\n)\s*(?:interviewer|candidate|speaker\s*\d+|manager|recruiter)\s*:)/i;
const CODE_OR_SQL_SYNTAX_RE = /(?:```|[{};]|=>|\b(?:SELECT|INSERT|UPDATE|DELETE|DROP|ALTER|CREATE\s+TABLE|INNER\s+JOIN|LEFT\s+JOIN)\b[\s\S]*\b(?:FROM|INTO|SET|WHERE|TABLE)\b|\b(?:public|private|protected)\s+(?:static\s+)?(?:class|void|async|int|string|Task)\b|\b(?:function|const|let|var|import|export)\s+[A-Za-z_$])/i;

const PERSONAL_OR_SENSITIVE_RE = new RegExp([
  // English personal/employer/salary/confidential cues
  String.raw`\b(?:my|our|your)\s+(?:resume|cv|playbook|salary|compensation|pay|wage|bonus|offer|employer|company|boss|manager|client|customer|colleague|team|current\s+role|previous\s+role|last\s+(?:job|role|project|company)|career|background|experience|certification|degree|university|codebase|repo|service|database|production|phone|email|address)\b`,
  String.raw`\b(?:tell\s+me\s+about\s+(?:yourself|a\s+time)|introduce\s+yourself|walk\s+me\s+through\s+your|why\s+should\s+we\s+hire\s+you|strengths?\s+and\s+weakness|salary\s+expectation|compensation\s+expectation|base\s+salary|total\s+comp(?:ensation)?)\b`,
  String.raw`\b(?:have|did|do)\s+you\s+(?:ever\s+)?(?:worked|work|used|use|built|build|managed|manage|led|lead|deployed|deploy|migrated|migrate)\s+(?:with|on|at|for|in)\b`,
  String.raw`\b(?:confidential|nda|non[- ]disclosure|proprietary|trade\s+secret|internal[- ]only|private\s+(?:repo|codebase|code|client|customer|project|data)|client\s+production\s+data|customer\s+pii|social\s+security|cpf|cnpj|passport)\b`,
  String.raw`(?:R\$|[$€£])\s?\d[\d.,]*\s*(?:k|m|thousand|million|mil|per\s+year|annually|\/yr|a\s+year)?\b`,
  String.raw`\b\d{5,7}\s*(?:base|salary|usd|brl|eur|per\s+year|annually|tc|comp)\b`,
  // Portuguese & Spanish personal/employer/salary cues
  String.raw`\b(?:meu|minha|meus|minhas|nosso|nossa|seu|sua)\s+(?:curr[ií]culo|cv|sal[aá]rio|remunera[çc][aã]o|empresa|empregador|chefe|gerente|cliente|equipe|time|projeto|experi[eê]ncia|cargo|vaga|c[oó]digo|banco|telefone|endere[çc]o)\b`,
  String.raw`\b(?:mi|mis|nuestro|nuestra|tu|su)\s+(?:curr[ií]culum|cv|salario|sueldo|empresa|empleador|jefe|gerente|cliente|equipo|proyecto|experiencia|puesto|c[oó]digo|tel[eé]fono)\b`,
  String.raw`\b(?:fale\s+sobre\s+voc[eê]|conte\s+sobre\s+uma\s+vez|pretens[aã]o\s+salarial|curr[ií]culo|sal[aá]rio)\b`,
].join('|'), 'i');

// Markers from local full interview/coding prompts that MUST NEVER appear in any cloud payload.
const LOCAL_PROMPT_MARKER_RE = new RegExp([
  String.raw`RESUME EXCERPTS`,
  String.raw`TARGET ROLE\s*\/\s*VACANCY EXCERPTS`,
  String.raw`INTERVIEW PLAYBOOK`,
  String.raw`CANDIDATE BACKGROUND:`,
  String.raw`Candidate background\s*\(`,
  String.raw`PREPARED ANSWER\s*\(`,
  String.raw`USER-PREFERRED ANSWER STYLE`,
].join('|'), 'i');

/**
 * Curated catalog of generic software engineering concepts eligible for canonical cloud routing.
 * Outbound cloud requests ALWAYS send the server-authored `promptEn` / `promptPt` (with optional
 * recognized intent suffix) rather than raw user input.
 */
export const CANONICAL_CLOUD_TOPICS = Object.freeze([
  {
    id: 'angular_router', aliases: ['angular router', 'angular routing', 'router module from angular', 'angular router module'],
    promptEn: 'Explain Angular routing, navigation and route configuration.',
    promptPt: 'Explique roteamento e navegacao no Angular.',
  },
  {
    id: 'angular_lazy_loading', aliases: ['lazy loading', 'lazy loading in angular', 'lazy loading work in angular', 'angular lazy loading'],
    promptEn: 'Explain lazy loading with Angular loadComponent and loadChildren.',
    promptPt: 'Explique lazy loading no Angular com loadComponent e loadChildren.',
  },
  {
    id: 'angular_interceptors', aliases: ['angular interceptors', 'http interceptors', 'angular http interceptor'],
    promptEn: 'Explain Angular HTTP interceptors and their use in a request pipeline.',
    promptPt: 'Explique interceptadores HTTP no Angular.',
  },
  {
    id: 'angular_route_guards', aliases: ['angular guards', 'route guards', 'guards in angular'],
    promptEn: 'Explain Angular route guards and the need for API permission checks.',
    promptPt: 'Explique guardas de rota no Angular e a necessidade de autorizacao no servidor.',
  },
  {
    id: 'rxjs_switchmap', aliases: ['switchmap', 'switchmap in rxjs', 'rxjs switchmap'],
    promptEn: 'Explain RxJS switchMap and cancellation of prior subscriptions.',
    promptPt: 'Explique switchMap no RxJS e cancelamento da assinatura anterior.',
  },
  {
    id: 'sql_clustered', aliases: ['clustered index', 'clustered indexes'],
    promptEn: 'Explain clustered indexes in SQL Server and a key selection trade-off.',
    promptPt: 'Explique indices clusterizados no SQL Server e escolha da chave.',
  },
  {
    id: 'sql_blocking', aliases: ['troubleshoot sql server blocking', 'sql server blocking', 'investigate blocking in sql server'],
    promptEn: 'Explain how to identify blocking sessions and long transactions in SQL Server.',
    promptPt: 'Explique como identificar bloqueios no SQL Server.',
  },
  {
    id: 'sql_cte', aliases: ['recursive cte', 'recursive ctes', 'recursive common table expression'],
    promptEn: 'Explain a recursive SQL CTE with an anchor, recursion and termination.',
    promptPt: 'Explique uma CTE recursiva em SQL e sua condicao de parada.',
  },
  {
    id: 'sql_sniffing', aliases: ['parameter sniffing', 'sql server parameter sniffing'],
    promptEn: 'Explain parameter sniffing, plan reuse and data skew in SQL Server.',
    promptPt: 'Explique parameter sniffing e reutilizacao de planos no SQL Server.',
  },
  {
    id: 'sql_covering', aliases: ['covering index', 'covering indexes'],
    promptEn: 'Explain a covering SQL Server index and included columns.',
    promptPt: 'Explique um indice de cobertura no SQL Server.',
  },
  {
    id: 'hangfire_jobs', aliases: ['hangfire', 'hangfire jobs', 'hangfire work'],
    promptEn: 'Explain persistent background jobs, workers and scheduling in Hangfire.',
    promptPt: 'Explique jobs persistentes e agendamento no Hangfire.',
  },
  {
    id: 'hangfire_retries', aliases: ['hangfire handle retries', 'hangfire retries', 'retries work in hangfire'],
    promptEn: 'Explain Hangfire retries and idempotent handling of duplicate deliveries.',
    promptPt: 'Explique tentativas no Hangfire e processamento idempotente.',
  },
  {
    id: 'dotnet_platforms', aliases: ['.net framework and .net core', '.net framework vs .net core', '.net framework and modern .net', '.net framework vs .net'],
    promptEn: 'Explain differences between .NET Framework and modern .NET, including Windows dependencies.',
    promptPt: 'Explique as diferencas entre .NET Framework e .NET moderno.',
  },
  {
    id: 'windows_forms', aliases: ['winforms', 'windows forms', 'modernize a winforms application'],
    promptEn: 'Explain WinForms, UI thread safety and gradual separation of business logic.',
    promptPt: 'Explique WinForms e separacao gradual da logica de negocio.',
  },
  {
    id: 'ftp_sftp', aliases: ['ftp and sftp', 'ftp vs sftp', 'ftp ftps and sftp'],
    promptEn: 'Explain differences between FTP, FTPS and SFTP including TLS versus SSH.',
    promptPt: 'Explique as diferencas entre FTP, FTPS e SFTP.',
  },
  {
    id: 'ssh_transport', aliases: ['ssh', 'secure shell'],
    promptEn: 'Explain SSH transport encryption, host identity and client authentication.',
    promptPt: 'Explique criptografia e autenticacao no SSH.',
  },
  {
    id: 'feature_flags', aliases: ['feature flag', 'feature flags', 'feature toggles'],
    promptEn: 'Explain feature flags, gradual rollout and safe rollback.',
    promptPt: 'Explique feature flags e implantacao gradual.',
  },
  {
    id: 'rabbitmq', aliases: ['rabbitmq', 'rabbitmq work'],
    promptEn: 'Explain RabbitMQ exchanges, queues, acknowledgements and redelivery.',
    promptPt: 'Explique filas e confirmacoes no RabbitMQ.',
  },
  {
    id: 'scheduled_jobs', aliases: ['scheduled job', 'scheduled jobs'],
    promptEn: 'Explain scheduled jobs, missed runs and preventing overlap.',
    promptPt: 'Explique jobs agendados e prevencao de sobreposicao.',
  },
  {
    id: 'transient_errors', aliases: ['handle transient failures', 'transient failures', 'handle transient errors'],
    promptEn: 'Explain bounded retries with backoff and jitter for transient errors and when not to retry.',
    promptPt: 'Explique tentativas limitadas para falhas transitorias.',
  },
  {
    id: 'dependency_injection',
    aliases: ['dependency injection', 'di', 'inversion of control', 'ioc', 'injecao de dependencia', 'injeção de dependência', 'inversao de controle', 'inversão de controle'],
    promptEn: 'Explain dependency injection in software engineering.',
    promptPt: 'Explique o que é injeção de dependência em engenharia de software.',
  },
  {
    id: 'di_missing_registration',
    aliases: [
      'forgetting to register a dependency',
      'missing dependency registration',
      'unregistered dependency in asp.net core',
      'missing service registration in asp.net core',
    ],
    patterns: [
      /\b(?:forget(?:ting)?\s+to\s+register|unregistered|missing(?:\s+(?:di|service))?\s+registration|not\s+registered)\b.*\b(?:dependenc\w*|service|di|asp\.?net(?:\s+core)?)\b/i,
      /\b(?:getrequiredservice|getservice)\b.*\b(?:nullreferenceexception|invalidoperationexception|missing|optional)\b/i,
    ],
    promptEn: 'Explain what happens in ASP.NET Core when a dependency is not registered in the DI container, clearly distinguishing required resolution failures (InvalidOperationException), optional resolution (GetService returning null), and NullReferenceException.',
    promptPt: 'Explique o que acontece no ASP.NET Core quando uma dependência não está registrada no container de DI, distinguindo falha de resolução obrigatória (InvalidOperationException), resolução opcional (GetService retornando null) e NullReferenceException.',
  },
  {
    id: 'di_lifetimes',
    aliases: [
      'transient scoped and singleton',
      'scoped transient and singleton',
      'singleton scoped and transient',
      'transient scoped singleton',
      'scoped transient singleton',
      'dependency injection lifetimes',
      'di lifetimes',
      'service lifetimes',
      'transient vs scoped vs singleton',
      'scoped vs transient vs singleton',
      'ciclos de vida de injecao de dependencia',
      'ciclos de vida de injeção de dependência',
    ],
    patterns: [
      /\b(?:transient|scoped|singleton)\b.*\b(?:transient|scoped|singleton)\b/i,
      /\b(?:dependency\s+injection|di|service)\s+lifetimes?\b/i,
    ],
    promptEn: 'Explain the differences between Transient, Scoped, and Singleton dependency injection lifetimes.',
    promptPt: 'Explique as diferenças entre os ciclos de vida Transient, Scoped e Singleton em injeção de dependência.',
  },
  {
    id: 'solid_principles',
    aliases: ['solid', 'solid principles', 'five solid principles', 'principios solid', 'princípios solid'],
    patterns: [
      /\bsolid\s+principles?\b/i,
    ],
    promptEn: 'Name all five SOLID principles and briefly explain what each means and why it matters in object-oriented design.',
    promptPt: 'Nomeie os cinco princípios SOLID e explique o significado e a importância de cada um no design orientado a objetos.',
  },
  {
    id: 'single_responsibility_principle',
    aliases: ['single responsibility principle', 'srp', 'principio da responsabilidade unica', 'princípio da responsabilidade única'],
    promptEn: 'Explain the Single Responsibility Principle (SRP) in software design.',
    promptPt: 'Explique o Princípio da Responsabilidade Única (SRP) em design de software.',
  },
  {
    id: 'open_closed_principle',
    aliases: ['open closed principle', 'open/closed principle', 'ocp', 'principio aberto fechado', 'princípio aberto fechado'],
    promptEn: 'Explain the Open/Closed Principle (OCP) in object-oriented design.',
    promptPt: 'Explique o Princípio Aberto/Fechado (OCP) em design orientado a objetos.',
  },
  {
    id: 'liskov_substitution_principle',
    aliases: ['liskov substitution principle', 'lsp', 'principio da substituicao de liskov', 'princípio da substituição de liskov'],
    promptEn: 'Explain the Liskov Substitution Principle (LSP) in object-oriented design.',
    promptPt: 'Explique o Princípio da Substituição de Liskov (LSP) em design orientado a objetos.',
  },
  {
    id: 'interface_segregation_principle',
    aliases: ['interface segregation principle', 'isp', 'principio da segregacao de interfaces', 'princípio da segregação de interfaces'],
    promptEn: 'Explain the Interface Segregation Principle (ISP) in software design.',
    promptPt: 'Explique o Princípio da Segregação de Interfaces (ISP) em design de software.',
  },
  {
    id: 'dependency_inversion_principle',
    aliases: ['dependency inversion principle', 'dip', 'principio da inversao de dependencia', 'princípio da inversão de dependência'],
    promptEn: 'Explain the Dependency Inversion Principle (DIP) in software design.',
    promptPt: 'Explique o Princípio da Inversão de Dependência (DIP) em design de software.',
  },
  {
    id: 'eventual_consistency',
    aliases: ['eventual consistency', 'consistencia eventual', 'consistência eventual'],
    promptEn: 'Explain eventual consistency in distributed systems.',
    promptPt: 'Explique o conceito de consistência eventual em sistemas distribuídos.',
  },
  {
    id: 'strong_vs_eventual_consistency',
    aliases: ['strong consistency and eventual consistency', 'strong vs eventual consistency', 'eventual vs strong consistency', 'consistencia forte e consistencia eventual', 'consistência forte e consistência eventual'],
    promptEn: 'Compare strong consistency and eventual consistency in distributed systems.',
    promptPt: 'Compare consistência forte e consistência eventual em sistemas distribuídos.',
  },
  {
    id: 'cap_theorem',
    aliases: ['cap theorem', 'teorema cap', 'cap'],
    promptEn: 'Explain the CAP theorem in distributed systems.',
    promptPt: 'Explique o teorema CAP em sistemas distribuídos.',
  },
  {
    id: 'rest_concepts',
    aliases: ['rest', 'rest api', 'rest apis', 'rest principles', 'restful apis', 'generic rest concepts', 'rest concepts', 'conceitos rest', 'principios rest', 'princípios rest'],
    promptEn: 'Explain core REST API architectural principles and constraints.',
    promptPt: 'Explique os principais conceitos e restrições arquiteturais de APIs REST.',
  },
  {
    id: 'rest_vs_graphql',
    aliases: ['rest and graphql', 'rest vs graphql', 'graphql vs rest', 'rest e graphql'],
    promptEn: 'Compare REST and GraphQL APIs, highlighting key differences and trade-offs.',
    promptPt: 'Compare APIs REST e GraphQL, destacando diferenças e trade-offs.',
  },
  {
    id: 'rest_vs_grpc',
    aliases: ['rest and grpc', 'rest vs grpc', 'grpc vs rest', 'rest e grpc'],
    promptEn: 'Compare REST and gRPC for service communication, highlighting trade-offs.',
    promptPt: 'Compare REST e gRPC na comunicação entre serviços e seus trade-offs.',
  },
  {
    id: 'http_idempotency',
    aliases: ['idempotency', 'http idempotency', 'idempotent apis', 'idempotencia', 'idempotência', 'idempotencia http', 'idempotência http'],
    promptEn: 'Explain idempotency in HTTP and distributed APIs.',
    promptPt: 'Explique o conceito de idempotência em HTTP e APIs distribuídas.',
  },
  {
    id: 'design_patterns',
    aliases: ['design patterns', 'software design patterns', 'common design patterns', 'generic software design patterns', 'padroes de projeto', 'padrões de projeto'],
    promptEn: 'Explain common software design patterns and their main categories.',
    promptPt: 'Explique padrões de projeto de software comuns e suas principais categorias.',
  },
  {
    id: 'strategy_pattern',
    aliases: ['strategy pattern', 'strategy design pattern', 'padrao strategy', 'padrão strategy'],
    promptEn: 'Explain the Strategy design pattern and when to use it.',
    promptPt: 'Explique o padrão de projeto Strategy e quando utilizá-lo.',
  },
  {
    id: 'adapter_pattern',
    aliases: ['adapter pattern', 'adapter design pattern', 'padrao adapter', 'padrão adapter'],
    promptEn: 'Explain the Adapter design pattern and when to use it.',
    promptPt: 'Explique o padrão de projeto Adapter e quando utilizá-lo.',
  },
  {
    id: 'factory_pattern',
    aliases: ['factory pattern', 'factory method pattern', 'factory design pattern', 'padrao factory', 'padrão factory'],
    promptEn: 'Explain the Factory design pattern and when to use it.',
    promptPt: 'Explique o padrão de projeto Factory e quando utilizá-lo.',
  },
  {
    id: 'observer_pattern',
    aliases: ['observer pattern', 'observer design pattern', 'padrao observer', 'padrão observer'],
    promptEn: 'Explain the Observer design pattern and when to use it.',
    promptPt: 'Explique o padrão de projeto Observer e quando utilizá-lo.',
  },
  {
    id: 'repository_pattern',
    aliases: ['repository pattern', 'repository design pattern', 'padrao repository', 'padrão repository'],
    promptEn: 'Explain the Repository pattern in software architecture and its trade-offs.',
    promptPt: 'Explique o padrão Repository em arquitetura de software e seus trade-offs.',
  },
  {
    id: 'circuit_breaker_pattern',
    aliases: ['circuit breaker', 'circuit breaker pattern', 'padrao circuit breaker', 'padrão circuit breaker'],
    promptEn: 'Explain the Circuit Breaker resilience pattern in distributed systems.',
    promptPt: 'Explique o padrão Circuit Breaker para resiliência em sistemas distribuídos.',
  },
  {
    id: 'outbox_pattern',
    aliases: ['outbox pattern', 'transactional outbox', 'transactional outbox pattern', 'padrao outbox', 'padrão outbox'],
    promptEn: 'Explain the Transactional Outbox pattern in distributed systems.',
    promptPt: 'Explique o padrão Transactional Outbox em sistemas distribuídos.',
  },
  {
    id: 'saga_pattern',
    aliases: ['saga pattern', 'padrao saga', 'padrão saga'],
    promptEn: 'Explain the Saga pattern for managing distributed transactions.',
    promptPt: 'Explique o padrão Saga para transações distribuídas.',
  },
  {
    id: 'cqrs',
    aliases: ['cqrs', 'command query responsibility segregation'],
    promptEn: 'Explain CQRS (Command Query Responsibility Segregation) and its trade-offs.',
    promptPt: 'Explique CQRS (Command Query Responsibility Segregation) e seus trade-offs.',
  },
  {
    id: 'event_sourcing',
    aliases: ['event sourcing'],
    promptEn: 'Explain Event Sourcing in software architecture and its trade-offs.',
    promptPt: 'Explique Event Sourcing em arquitetura de software e seus trade-offs.',
  },
  {
    id: 'clean_architecture',
    aliases: ['clean architecture', 'arquitetura limpa'],
    promptEn: 'Explain Clean Architecture and its dependency rule.',
    promptPt: 'Explique Clean Architecture e sua regra de dependência.',
  },
  {
    id: 'hexagonal_architecture',
    aliases: ['hexagonal architecture', 'ports and adapters', 'arquitetura hexagonal'],
    promptEn: 'Explain Hexagonal Architecture (Ports and Adapters) and its benefits.',
    promptPt: 'Explique a Arquitetura Hexagonal (Ports and Adapters) e seus benefícios.',
  },
  {
    id: 'domain_driven_design',
    aliases: ['domain driven design', 'ddd'],
    promptEn: 'Explain Domain-Driven Design (DDD) and its core building blocks.',
    promptPt: 'Explique Domain-Driven Design (DDD) e seus principais conceitos.',
  },
  {
    id: 'acid_properties',
    aliases: ['acid', 'acid properties', 'acid transactions', 'propriedades acid'],
    promptEn: 'Explain ACID properties in relational database transactions.',
    promptPt: 'Explique as propriedades ACID em transações de bancos de dados relacionais.',
  },
  {
    id: 'database_indexing',
    aliases: [
      'database indexing',
      'database index',
      'database indexes',
      'database indices',
      'db indexing',
      'db index',
      'db indexes',
      'sql indexing',
      'sql index',
      'sql indexes',
      'sql server index',
      'sql server indexes',
      'indexes in databases',
      'indexing in databases',
      'database table indexing',
      'indexacao em banco de dados',
      'indexação em banco de dados',
      'indexacao em bancos de dados',
      'indexação em bancos de dados',
      'indexacao de banco de dados',
      'indexação de banco de dados',
      'indexacao de bancos de dados',
      'indexação de bancos de dados',
      'indice em banco de dados',
      'índice em banco de dados',
      'indices em banco de dados',
      'índices em banco de dados',
      'indices em bancos de dados',
      'índices em bancos de dados',
    ],
    promptEn: 'Explain how database indexing works and its read/write trade-offs.',
    promptPt: 'Explique como funciona a indexação em bancos de dados e seus trade-offs de leitura e escrita.',
  },
  {
    id: 'clustered_vs_non_clustered_index',
    aliases: [
      'clustered and non clustered index',
      'clustered vs non clustered index',
      'clustered and non-clustered index',
      'clustered vs non-clustered index',
      'clustered and non clustered indexes',
      'clustered vs non clustered indexes',
      'clustered and non-clustered indexes',
      'clustered vs non-clustered indexes',
      'indice clusterizado e nao clusterizado',
      'índice clusterizado e não clusterizado',
      'indices clusterizados e nao clusterizados',
      'índices clusterizados e não clusterizados',
    ],
    promptEn: 'Compare clustered and non-clustered indexes in relational databases.',
    promptPt: 'Compare índices clusterizados e não clusterizados em bancos de dados relacionais.',
  },
  {
    id: 'isolation_levels',
    aliases: ['transaction isolation levels', 'sql transaction isolation levels', 'database isolation levels', 'isolation levels', 'niveis de isolamento', 'níveis de isolamento'],
    promptEn: 'Explain SQL transaction isolation levels and the concurrency anomalies they prevent.',
    promptPt: 'Explique os níveis de isolamento de transações SQL e as anomalias que evitam.',
  },
  {
    id: 'optimistic_vs_pessimistic_locking',
    aliases: ['optimistic and pessimistic locking', 'optimistic vs pessimistic locking', 'pessimistic vs optimistic locking', 'lock otimista e pessimista'],
    promptEn: 'Compare optimistic and pessimistic locking strategies in concurrent systems.',
    promptPt: 'Compare bloqueio otimista e pessimista em sistemas concorrentes.',
  },
  {
    id: 'sql_vs_nosql',
    aliases: [
      'sql and nosql',
      'sql vs nosql',
      'nosql and sql',
      'nosql vs sql',
      'sql and nosql databases',
      'sql vs nosql databases',
      'nosql and sql databases',
      'nosql vs sql databases',
      'relational and nosql databases',
      'relational vs nosql databases',
      'relational and non relational databases',
      'relational vs non relational databases',
      'sql e nosql',
      'bancos sql e nosql',
      'bancos de dados sql e nosql',
    ],
    promptEn: 'Compare relational (SQL) and non-relational (NoSQL) databases and when to choose each.',
    promptPt: 'Compare bancos de dados relacionais (SQL) e não relacionais (NoSQL) e quando escolher cada um.',
  },
  {
    id: 'database_sharding',
    aliases: ['database sharding', 'sharding', 'sharding de banco de dados'],
    promptEn: 'Explain database sharding, how shard keys work, and the operational trade-offs involved.',
    promptPt: 'Explique sharding de banco de dados, o papel da chave de shard e seus trade-offs operacionais.',
  },
  {
    id: 'sharding_vs_partitioning',
    aliases: ['sharding and partitioning', 'sharding vs partitioning', 'partitioning vs sharding', 'sharding e particionamento'],
    promptEn: 'Compare database partitioning and sharding, including key scaling trade-offs.',
    promptPt: 'Compare particionamento e sharding de banco de dados e seus trade-offs.',
  },
  {
    id: 'mutex_vs_semaphore',
    aliases: ['mutex and semaphore', 'mutex vs semaphore', 'semaphore vs mutex', 'mutex e semaforo', 'mutex e semáforo'],
    promptEn: 'Compare a mutex and a semaphore in concurrent programming.',
    promptPt: 'Compare mutex e semáforo em programação concorrente.',
  },
  {
    id: 'deadlock',
    aliases: ['deadlock', 'deadlocks'],
    promptEn: 'Explain what a deadlock is in concurrent systems and how to prevent it.',
    promptPt: 'Explique o que é um deadlock em sistemas concorrentes e como preveni-lo.',
  },
  {
    id: 'race_condition',
    aliases: ['race condition', 'race conditions', 'condicao de corrida', 'condição de corrida'],
    promptEn: 'Explain what a race condition is in concurrent software and how to avoid it.',
    promptPt: 'Explique o que é uma condição de corrida em software concorrente e como evitá-la.',
  },
  {
    id: 'backpressure',
    aliases: ['backpressure', 'contrapressao', 'contrapressão'],
    promptEn: 'Explain backpressure in streaming and asynchronous systems.',
    promptPt: 'Explique o conceito de backpressure em sistemas assíncronos e de streaming.',
  },
  {
    id: 'rate_limiting',
    aliases: ['rate limiting', 'api rate limiting', 'limitacao de taxa', 'limitação de taxa'],
    promptEn: 'Explain rate limiting in APIs and common algorithms such as token bucket and sliding window.',
    promptPt: 'Explique rate limiting em APIs e algoritmos comuns como token bucket e sliding window.',
  },
  {
    id: 'caching_strategies',
    aliases: ['caching', 'caching strategies', 'cache invalidation', 'cache aside', 'estrategias de cache', 'estratégias de cache'],
    promptEn: 'Explain common caching strategies such as cache-aside, write-through, and cache invalidation trade-offs.',
    promptPt: 'Explique estratégias comuns de cache como cache-aside, write-through e trade-offs de invalidação.',
  },
  {
    id: 'message_queues',
    aliases: ['message queue', 'message queues', 'fila de mensagens', 'filas de mensagens'],
    promptEn: 'Explain how message queues decouple producers and consumers in distributed systems and handle retries safely.',
    promptPt: 'Explique como filas de mensagens desacoplam produtores e consumidores em sistemas distribuídos e lidam com retentativas.',
  },
  {
    id: 'pubsub_messaging',
    aliases: ['pub sub', 'pub/sub', 'publish subscribe', 'publish-subscribe'],
    promptEn: 'Explain the publish-subscribe messaging pattern and how it fans out events to multiple independent consumers.',
    promptPt: 'Explique o padrão de mensageria publish-subscribe e como ele distribui eventos para múltiplos consumidores independentes.',
  },
  {
    id: 'message_queue_vs_pubsub',
    aliases: ['message queue and pub sub', 'message queue vs pub sub', 'queue vs pub sub', 'fila de mensagens e pub sub'],
    promptEn: 'Explain message queues versus publish-subscribe messaging patterns and when to use each.',
    promptPt: 'Explique filas de mensagens versus publish-subscribe e quando usar cada padrão.',
  },
  {
    id: 'oauth2',
    aliases: ['oauth 2', 'oauth 2.0', 'oauth2', 'oauth'],
    promptEn: 'Explain how OAuth 2.0 works at a high level for delegated access.',
    promptPt: 'Explique em alto nível como funciona o OAuth 2.0 para autorização delegada.',
  },
  {
    id: 'jwt',
    aliases: ['jwt', 'json web token', 'json web tokens'],
    promptEn: 'Explain JSON Web Tokens (JWT), their structure, and security trade-offs.',
    promptPt: 'Explique JSON Web Tokens (JWT), sua estrutura e cuidados de segurança.',
  },
  {
    id: 'cors',
    aliases: ['cors', 'cross origin resource sharing', 'cross-origin resource sharing'],
    promptEn: 'Explain Cross-Origin Resource Sharing (CORS) and why browsers enforce it.',
    promptPt: 'Explique Cross-Origin Resource Sharing (CORS) e por que os navegadores aplicam essa política.',
  },
  {
    id: 'csrf',
    aliases: ['csrf', 'cross site request forgery', 'cross-site request forgery'],
    promptEn: 'Explain Cross-Site Request Forgery (CSRF) and standard mitigations such as SameSite cookies and anti-CSRF tokens.',
    promptPt: 'Explique Cross-Site Request Forgery (CSRF) e mitigações padrão como cookies SameSite e tokens anti-CSRF.',
  },
  {
    id: 'xss',
    aliases: ['xss', 'cross site scripting', 'cross-site scripting'],
    promptEn: 'Explain Cross-Site Scripting (XSS) and standard mitigations such as output encoding and Content Security Policy.',
    promptPt: 'Explique Cross-Site Scripting (XSS) e mitigações padrão como codificação de saída e Content Security Policy.',
  },
  {
    id: 'csrf_vs_xss',
    aliases: ['csrf and xss', 'csrf vs xss', 'xss vs csrf'],
    promptEn: 'Compare CSRF and XSS web security vulnerabilities and their standard mitigations.',
    promptPt: 'Compare as vulnerabilidades web CSRF e XSS e suas principais mitigações.',
  },
  {
    id: 'sql_injection',
    aliases: ['sql injection', 'sqli', 'injecao de sql', 'injeção de sql'],
    promptEn: 'Explain SQL injection and how parameterized queries prevent it.',
    promptPt: 'Explique SQL injection e como consultas parametrizadas previnem esse ataque.',
  },
  {
    id: 'containers_vs_vms',
    aliases: ['containers and virtual machines', 'containers vs virtual machines', 'containers vs vms', 'docker vs virtual machines', 'containers e maquinas virtuais', 'containers e máquinas virtuais'],
    promptEn: 'Compare containers and virtual machines, focusing on isolation, overhead, and portability.',
    promptPt: 'Compare containers e máquinas virtuais quanto a isolamento, overhead e portabilidade.',
  },
  {
    id: 'blue_green_deployment',
    aliases: ['blue green deployment', 'blue-green deployment', 'deploy blue green'],
    promptEn: 'Explain blue-green deployment, how traffic switches between environments, and its rollback trade-offs.',
    promptPt: 'Explique deploy blue-green, como o tráfego alterna entre ambientes e seus trade-offs de rollback.',
  },
  {
    id: 'canary_deployment',
    aliases: ['canary deployment', 'canary release', 'deploy canary'],
    promptEn: 'Explain canary deployments, progressive traffic shifting, and how metrics guide safe rollouts or rollbacks.',
    promptPt: 'Explique deploy canary, liberação progressiva de tráfego e como métricas orientam rollouts ou rollbacks seguros.',
  },
  {
    id: 'blue_green_vs_canary',
    aliases: ['blue green and canary deployments', 'blue green vs canary', 'blue-green vs canary'],
    promptEn: 'Compare blue-green and canary deployment strategies and their rollback trade-offs.',
    promptPt: 'Compare estratégias de deploy blue-green e canary e seus trade-offs de rollback.',
  },
  {
    id: 'async_await',
    aliases: ['async await', 'async/await', 'asynchronous programming', 'programacao assincrona', 'programação assíncrona'],
    promptEn: 'Explain how async/await works for non-blocking I/O in modern runtimes.',
    promptPt: 'Explique como async/await funciona para I/O não bloqueante em runtimes modernos.',
  },
  {
    id: 'event_loop',
    aliases: ['event loop', 'javascript event loop', 'node js event loop', 'nodejs event loop'],
    promptEn: 'Explain how the JavaScript/Node.js event loop coordinates asynchronous callbacks and microtasks.',
    promptPt: 'Explique como o event loop do JavaScript/Node.js coordena callbacks assíncronos e microtasks.',
  },
  {
    id: 'garbage_collection',
    aliases: ['garbage collection', 'gc', 'coleta de lixo'],
    promptEn: 'Explain how garbage collection manages heap memory and its latency trade-offs.',
    promptPt: 'Explique como a coleta de lixo gerencia memória heap e seus trade-offs de latência.',
  },
  {
    id: 'observability',
    aliases: ['observability', 'three pillars of observability', 'logs metrics and traces', 'observabilidade'],
    promptEn: 'Explain software observability and the roles of logs, metrics, and distributed traces.',
    promptPt: 'Explique observabilidade em software e o papel de logs, métricas e traces distribuídos.',
  },
  // --- Senior .NET & C# Engineering (PR #29 canonical expansion) ---
  {
    id: 'aspnet_middleware_pipeline',
    aliases: ['asp.net core middleware', 'aspnet core middleware', 'middleware pipeline', 'asp.net core middleware pipeline'],
    patterns: [/\b(?:asp\.?net(?:\s+core)?\s+)?middleware\s+pipeline\b/i, /\bmiddleware\b.*\b(?:asp\.?net(?:\s+core)?|request\s+pipeline)\b/i],
    promptEn: 'Explain how the ASP.NET Core middleware pipeline processes requests, short-circuiting, and registration order.',
    promptPt: 'Explique como funciona o pipeline de middleware no ASP.NET Core, incluindo ordem de registro e short-circuiting.',
  },
  {
    id: 'authn_vs_authz',
    aliases: ['authentication and authorization', 'authentication vs authorization', 'authn vs authz', 'autenticacao e autorizacao', 'autenticação e autorização'],
    patterns: [/\bauthentication\b.*\bauthori[sz]ation\b/i, /\bauthori[sz]ation\b.*\bauthentication\b/i],
    promptEn: 'Compare identity authentication and access control permissions in web APIs such as ASP.NET Core.',
    promptPt: 'Compare autenticação de identidade e controle de permissões de acesso em APIs web como ASP.NET Core.',
  },
  {
    id: 'async_cancellation_token',
    aliases: ['async await and cancellationtoken', 'async/await and cancellationtoken', 'cancellationtoken', 'cancellation token'],
    patterns: [/\bcancellation\s*token\b/i],
    promptEn: 'Explain how async/await and CancellationToken cooperate in .NET APIs to free threads and stop unnecessary work.',
    promptPt: 'Explique como async/await e CancellationToken trabalham juntos em APIs .NET para liberar threads e cancelar trabalho desnecessário.',
  },
  {
    id: 'task_vs_thread',
    aliases: ['task and thread', 'task vs thread', 'thread vs task', 'task e thread'],
    patterns: [/\btasks?\b.*\bthreads?\b/i, /\bthreads?\b.*\btasks?\b/i],
    promptEn: 'Compare a Task and an OS Thread in .NET, covering thread-pool scheduling and asynchronous I/O.',
    promptPt: 'Compare Task e Thread em .NET, cobrindo o thread pool e operações assíncronas de I/O.',
  },
  {
    id: 'gc_and_idisposable',
    aliases: ['garbage collection and idisposable', 'gc and idisposable', 'idisposable', 'idisposable pattern'],
    patterns: [/\bidisposable\b/i, /\bgarbage\s+collect\w*\b.*\bdispose\b/i],
    promptEn: 'Explain how .NET garbage collection and IDisposable relate for deterministic cleanup of unmanaged resources.',
    promptPt: 'Explique como a coleta de lixo do .NET e IDisposable se relacionam na liberação determinística de recursos não gerenciados.',
  },
  {
    id: 'ef_core_loading_notracking',
    aliases: ['lazy loading eager loading asnotracking', 'asnotracking', 'lazy vs eager loading', 'lazy loading and eager loading'],
    patterns: [/\b(?:ef\s*core|entity\s+framework(?:\s+core)?)\b.*\b(?:lazy|eager|asnotracking|tracking|n\+1)\b/i, /\b(?:lazy\s+loading|eager\s+loading)\b.*\b(?:ef\s*core|entity\s+framework)\b/i, /\basnotracking\b/i],
    promptEn: 'Explain lazy loading (opt-in in EF Core), eager loading with Include, and AsNoTracking for read-only queries in Entity Framework Core.',
    promptPt: 'Explique lazy loading (opcional no EF Core), eager loading com Include e AsNoTracking para consultas somente leitura no Entity Framework Core.',
  },
  {
    id: 'entity_framework_core',
    aliases: ['entity framework core', 'entity framework', 'ef core'],
    promptEn: 'Explain Entity Framework Core in .NET, covering ORM mapping, LINQ queries, change tracking, migrations, and performance trade-offs.',
    promptPt: 'Explique o Entity Framework Core no .NET, cobrindo mapeamento ORM, consultas LINQ, change tracking, migrations e trade-offs de desempenho.',
  },
  {
    id: 'dapper_ef_and_dotnet_services',
    aliases: ['dapper ef core backgroundservice windows services'],
    patterns: [/\bdapper\b.*\b(?:background\s*service|windows\s+service)\b/i, /\b(?:background\s*service|windows\s+service)\b.*\bdapper\b/i],
    promptEn: 'Explain when to choose Dapper over Entity Framework Core, and how BackgroundService and Windows Services fit in .NET modernization.',
    promptPt: 'Explique quando escolher Dapper em vez de Entity Framework Core e o papel de BackgroundService e Windows Services na modernização em .NET.',
  },
  {
    id: 'dapper_vs_ef_core',
    aliases: ['dapper vs entity framework', 'dapper vs ef core', 'dapper and entity framework core', 'dapper and ef core', 'entity framework core vs dapper', 'ef core vs dapper'],
    patterns: [/\bdapper\b.*\b(?:ef\s*core|entity\s+framework(?:\s+core)?)\b/i, /\b(?:ef\s*core|entity\s+framework(?:\s+core)?)\b.*\bdapper\b/i],
    promptEn: 'Compare Dapper and Entity Framework Core in .NET, covering raw SQL control, mapping overhead, change tracking, migrations, and when to choose each.',
    promptPt: 'Compare Dapper e Entity Framework Core em .NET, cobrindo controle de SQL, overhead de mapeamento, change tracking, migrations e quando escolher cada um.',
  },
  {
    id: 'dapper',
    aliases: ['dapper', 'dapper micro orm', 'dapper micro-orm'],
    promptEn: 'Explain Dapper in .NET.',
    promptPt: 'Explique o Dapper em .NET.',
  },
  {
    id: 'dotnet_background_windows_services',
    aliases: ['windows services vs backgroundservice', 'backgroundservice vs windows services', 'windows services and backgroundservice', 'legacy windows service modernization'],
    patterns: [
      /\bwindows\s+services?\b.*\b(?:background\s*services?|worker\s+services?|ihostedservice|moderni[sz])/i,
      /\b(?:background\s*services?|worker\s+services?|ihostedservice)\b.*\bwindows\s+services?\b/i,
    ],
    promptEn: 'Compare OS-level Windows Services managed by the Service Control Manager with .NET BackgroundService and Worker Services, and explain how to modernize them incrementally.',
    promptPt: 'Compare Windows Services gerenciados pelo Service Control Manager com BackgroundService e Worker Services no .NET e explique como modernizá-los incrementalmente.',
  },
  {
    id: 'dotnet_background_service',
    aliases: ['backgroundservice', 'background service', 'background services', 'worker service', 'worker services', 'ihostedservice'],
    promptEn: 'Explain .NET BackgroundService and IHostedService for long-running work, covering ExecuteAsync, graceful shutdown with CancellationToken, and explicit DI scopes.',
    promptPt: 'Explique BackgroundService e IHostedService no .NET para tarefas contínuas, cobrindo ExecuteAsync, encerramento gracioso com CancellationToken e escopos explícitos de DI.',
  },
  {
    id: 'windows_service_troubleshooting',
    aliases: ['troubleshooting a windows service', 'troubleshoot a windows service', 'windows service troubleshooting'],
    patterns: [
      /\b(?:troubleshoot|diagnos|debug|investigat|fix)\w*\b.*\bwindows\s+services?\b/i,
      /\bwindows\s+services?\b.*\b(?:troubleshoot|diagnos|debug|fail\w*|crash\w*|hang\w*|stop\w*|error|issue)\b/i,
    ],
    promptEn: 'Explain how to troubleshoot a failing or hung Windows Service systematically using Windows Event Viewer, structured application logs, service account permissions, dependencies, and resource metrics.',
    promptPt: 'Explique como diagnosticar um Windows Service com falha ou travado usando o Windows Event Viewer, logs estruturados, permissões da conta de serviço, dependências e métricas de recursos.',
  },
  {
    id: 'windows_services',
    aliases: ['windows service', 'windows services'],
    promptEn: 'Explain Windows Services managed by the Windows Service Control Manager, their lifecycle, operational concerns, and how modern .NET hosts integrate with them.',
    promptPt: 'Explique Windows Services gerenciados pelo Windows Service Control Manager, seu ciclo de vida, aspectos operacionais e como hosts .NET modernos se integram a eles.',
  },
  {
    id: 'dotnet_exception_handling',
    aliases: ['exception handling', 'global exception handling', 'exception handling in .net', 'tratamento de excecoes', 'tratamento de exceções'],
    patterns: [/\bexception\s+handling\b/i],
    promptEn: 'Explain best practices for structured exception handling in .NET APIs, preserving stack traces and returning clean problem responses.',
    promptPt: 'Explique boas práticas de tratamento estruturado de exceções em APIs .NET, preservando rastreabilidade e respostas limpas.',
  },
  {
    id: 'dotnet_concurrency',
    aliases: ['concurrency', 'concurrency in .net', 'concurrency control', 'concorrencia', 'concorrência'],
    patterns: [/\bconcurrency\b.*\b(?:\.net|c#|apis?|services?|locking|thread)/i],
    promptEn: 'Explain concurrency patterns and thread-safety safeguards in modern backend services.',
    promptPt: 'Explique padrões de concorrência e garantias de thread-safety em serviços backend modernos.',
  },
  // --- Senior Angular Engineering ---
  {
    id: 'angular_standalone_di',
    aliases: ['angular standalone components', 'standalone components', 'angular dependency injection', 'hierarchical dependency injection'],
    patterns: [/\bstandalone\s+components?\b/i, /\bhierarchical\s+(?:dependency\s+injection|di)\b.*\bangular\b/i, /\bangular\b.*\bhierarchical\s+(?:dependency\s+injection|di)\b/i],
    promptEn: 'Explain how standalone components and hierarchical dependency injection work in modern Angular applications.',
    promptPt: 'Explique como funcionam componentes standalone e injeção de dependência hierárquica no Angular moderno.',
  },
  {
    id: 'angular_rxjs_error_handling',
    aliases: ['rxjs error handling', 'rxjs vs try catch', 'catcherror vs try catch', 'rxjs observables error handling'],
    patterns: [/\b(?:rxjs|observables?)\b.*\b(?:try\s*\/?\s*catch|catcherror|error\s+handling)\b/i, /\btry\s*\/?\s*catch\b.*\b(?:rxjs|observables?)\b/i],
    promptEn: 'Explain why synchronous try/catch does not catch asynchronous RxJS Observable stream errors and how to handle them with catchError.',
    promptPt: 'Explique por que try/catch síncrono não captura erros assíncronos em streams RxJS Observable e como tratá-los com catchError.',
  },
  {
    id: 'angular_signals_vs_observables',
    aliases: ['signals vs observables', 'signals and observables', 'angular signals vs rxjs', 'angular signals and rxjs', 'angular signals vs rxjs observables', 'angular signals and rxjs observables', 'rxjs vs angular signals'],
    patterns: [/\bsignals?\b.*\b(?:rxjs|observables?)\b/i, /\b(?:rxjs|observables?)\b.*\bsignals?\b/i],
    promptEn: 'Compare Angular Signals and RxJS Observables, focusing on synchronous fine-grained state versus asynchronous event streams.',
    promptPt: 'Compare Angular Signals e RxJS Observables, destacando estado síncrono reativo versus streams assíncronos de eventos.',
  },
  {
    id: 'angular_signals',
    aliases: ['angular signals', 'angular signal', 'signals in angular'],
    promptEn: 'Explain Angular Signals (signal, computed, and effect) and how they enable fine-grained synchronous reactivity and predictable change detection.',
    promptPt: 'Explique Angular Signals (signal, computed e effect) e como eles permitem reatividade síncrona granular e detecção de mudanças previsível.',
  },
  {
    id: 'observable_vs_promise',
    aliases: [
      'observable vs promise',
      'observable and promise',
      'observables vs promises',
      'observables and promises',
      'promise vs observable',
      'promises vs observables',
      'observable e promise',
    ],
    patterns: [
      /\bobservables?\b.*\bpromises?\b/i,
      /\bpromises?\b.*\bobservables?\b/i,
    ],
    promptEn: 'Compare RxJS Observables and JavaScript Promises, covering lazy versus eager execution, single versus multiple emitted values, cancellation, and composition operators.',
    promptPt: 'Compare RxJS Observables e Promises em JavaScript, cobrindo execução preguiçosa versus imediata, valor único versus múltiplos valores, cancelamento e operadores.',
  },
  {
    id: 'angular_subscription_management',
    aliases: [
      'angular subscription management',
      'managing subscriptions in angular',
      'rxjs subscription management',
      'unsubscribing in angular',
    ],
    patterns: [
      /\b(?:manage|managing|clean(?:ing)?\s+up|avoid(?:ing)?\s+memory\s+leaks?\s+(?:with|in)|unsubscrib\w*)\b.*\b(?:subscriptions?|rxjs\s+subscriptions?)\b/i,
      /\bsubscriptions?\b.*\bangular\b/i,
    ],
    promptEn: 'Explain how to manage RxJS subscriptions safely in Angular to prevent memory leaks using the async pipe, takeUntilDestroyed, or explicit cleanup on destroy.',
    promptPt: 'Explique como gerenciar inscrições RxJS com segurança no Angular para evitar vazamentos de memória usando async pipe, takeUntilDestroyed ou descarte explícito.',
  },
  {
    id: 'rxjs_observables',
    aliases: ['rxjs', 'rxjs observables', 'rxjs observable', 'observables in rxjs'],
    promptEn: 'Explain RxJS Observables in frontend applications, covering asynchronous event streams, operators, subscriptions, and clean teardown.',
    promptPt: 'Explique RxJS Observables em aplicações frontend, cobrindo streams assíncronos de eventos, operadores, inscrições e descarte limpo.',
  },
  {
    id: 'angular_change_detection_onpush',
    aliases: ['angular change detection', 'change detection', 'onpush', 'onpush change detection', 'angular rendering performance'],
    patterns: [/\b(?:angular\s+)?change\s+detection\b/i, /\bonpush\b/i, /\bangular\b.*\brendering\s+performance\b/i],
    promptEn: 'Explain how Angular change detection works and when OnPush improves rendering performance along with its trade-offs.',
    promptPt: 'Explique como funciona a detecção de mudanças no Angular e quando usar OnPush para melhorar desempenho de renderização e seus trade-offs.',
  },
  {
    id: 'angular_guards_interceptors',
    aliases: ['route guards and http interceptors', 'angular route guards', 'angular http interceptors', 'guards and interceptors'],
    patterns: [/\b(?:route\s+guards?|http\s+interceptors?)\b.*\bangular\b/i, /\broute\s+guards?\b.*\binterceptors?\b/i],
    promptEn: 'Explain the roles of route guards for navigation control and HTTP interceptors for cross-cutting request and error handling in Angular.',
    promptPt: 'Explique o papel de route guards no controle de navegação e HTTP interceptors para lógica transversal de requisições e erros no Angular.',
  },
  {
    id: 'angular_forms_testing',
    aliases: ['reactive forms vs template driven forms', 'reactive vs template driven forms', 'reactive forms and template driven forms'],
    patterns: [/\breactive\s+forms?\b.*\btemplate[- ]?driven\b/i, /\btemplate[- ]?driven\b.*\breactive\s+forms?\b/i],
    promptEn: 'Compare Reactive Forms and Template-Driven Forms in Angular, including validation control and unit testing approaches.',
    promptPt: 'Compare Reactive Forms e Template-Driven Forms no Angular, incluindo validação e testes automatizados.',
  },
  {
    id: 'angular_reactive_forms',
    aliases: ['reactive forms', 'angular reactive forms', 'angular forms'],
    promptEn: 'Explain Reactive Forms in Angular using FormGroup and FormControl, covering explicit validation, immutability, and straightforward unit testing.',
    promptPt: 'Explique Reactive Forms no Angular usando FormGroup e FormControl, cobrindo validação explícita, previsibilidade e facilidade de testes unitários.',
  },
  {
    id: 'angular_state_management',
    aliases: ['angular state management', 'frontend state management', 'state management in angular'],
    patterns: [/\bstate\s+management\b.*\bangular\b/i, /\bangular\b.*\bstate\s+management\b/i],
    promptEn: 'Explain state management patterns in Angular, comparing local component state, Signal services, and store-based architectures.',
    promptPt: 'Explique padrões de gerenciamento de estado no Angular, comparando estado local, serviços com Signals e stores.',
  },
  // --- SQL Server & Query Optimization ---
  {
    id: 'sql_indexes_execution_plans',
    aliases: ['clustered vs non clustered indexes and execution plans', 'indexes and execution plans'],
    patterns: [/\bclustered\b.*\bnon[- ]?clustered\b.*\b(?:execution\s+plans?|optimi[sz]|slow\s+quer)/i, /\bindexes?\b.*\bexecution\s+plans?\b/i, /\bexecution\s+plans?\b.*\bindexes?\b/i],
    promptEn: 'Explain how clustered and non-clustered indexes differ in SQL Server and how execution plans guide slow query optimization.',
    promptPt: 'Explique a diferença entre índices clusterizados e não clusterizados no SQL Server e como planos de execução guiam a otimização de consultas.',
  },
  {
    id: 'sql_execution_plans',
    aliases: ['investigate a slow sql server query', 'sql execution plans', 'execution plans', 'sql server execution plans', 'query execution plan', 'query optimization', 'sql query optimization'],
    patterns: [/\bexecution\s+plans?\b/i, /\bquery\s+optimi[sz]ation\b/i],
    promptEn: 'Explain how SQL Server execution plans reveal table scans, index seeks, key lookups, and join costs to guide query optimization.',
    promptPt: 'Explique como planos de execução no SQL Server revelam scans, index seeks, key lookups e custos de joins para orientar a otimização de consultas.',
  },
  {
    id: 'sql_query_optimization',
    aliases: ['optimize sql queries', 'optimizing sql queries', 'optimize a sql query', 'sql query tuning', 'slow sql queries'],
    patterns: [
      /\b(?:optimi[sz]\w*|tun(?:e|ing)|speed\s+up)\b.*\b(?:sql(?:\s+server)?\s+)?quer(?:y|ies)\b/i,
    ],
    promptEn: 'Explain how to optimize slow SQL queries systematically by checking execution plans, indexing selective predicates, avoiding unnecessary scans or implicit conversions, and comparing reads and latency before and after.',
    promptPt: 'Explique como otimizar consultas SQL lentas sistematicamente analisando planos de execução, criando índices adequados, evitando scans desnecessários e medindo leituras e latência antes e depois.',
  },
  {
    id: 'sql_transactions_isolation_deadlocks',
    aliases: ['sql isolation levels and deadlocks', 'isolation levels and deadlocks', 'transactions isolation levels and deadlocks'],
    patterns: [/\bisolation\s+levels?\b.*\b(?:concurrency|deadlocks?)\b/i, /\bdeadlocks?\b.*\bisolation\s+levels?\b/i, /\btransactions?\b.*\bdeadlocks?\b/i],
    promptEn: 'Explain how SQL Server transaction isolation levels affect concurrency anomalies, locking, and deadlock prevention.',
    promptPt: 'Explique como os níveis de isolamento de transações no SQL Server afetam concorrência, bloqueios e prevenção de deadlocks.',
  },
  {
    id: 'sql_transactions',
    aliases: ['sql transactions', 'database transactions', 'sql server transactions'],
    promptEn: 'Explain database transactions in SQL Server, covering atomicity, commit and rollback semantics, short lock durations, and error handling.',
    promptPt: 'Explique transações de banco de dados no SQL Server, cobrindo atomicidade, commit e rollback, locks curtos e tratamento de falhas.',
  },
  {
    id: 'sql_stored_procs_vs_orm',
    aliases: ['stored procedures vs orm', 'stored procedures vs linq', 'stored procedures vs entity framework', 'stored procedures and orm'],
    patterns: [/\bstored\s+procedures?\b.*\b(?:orm|linq|entity\s+framework|ef\s*core)\b/i, /\b(?:orm|linq)\b.*\bstored\s+procedures?\b/i],
    promptEn: 'Compare SQL Server stored procedures and application-side ORM/LINQ queries, highlighting maintainability, performance, and versioning trade-offs.',
    promptPt: 'Compare stored procedures no SQL Server e consultas ORM/LINQ na aplicação, destacando trade-offs de manutenção, desempenho e versionamento.',
  },
  {
    id: 'sql_stored_procedures',
    aliases: ['stored procedures', 'sql server stored procedures', 'stored procedure'],
    promptEn: 'Explain SQL Server stored procedures, when database-side encapsulation helps performance or security, and their versioning and testing trade-offs.',
    promptPt: 'Explique stored procedures no SQL Server, quando o encapsulamento no banco ajuda em desempenho ou segurança e seus trade-offs de versionamento e testes.',
  },
  // --- Software Architecture & Enterprise Integrations ---
  {
    id: 'clean_architecture_and_ddd',
    aliases: ['clean architecture and ddd', 'clean architecture and domain driven design'],
    patterns: [/\bclean\s+architecture\b.*\b(?:ddd|domain[- ]driven\s+design)\b/i, /\b(?:ddd|domain[- ]driven\s+design)\b.*\bclean\s+architecture\b/i],
    promptEn: 'Explain how Clean Architecture and Domain-Driven Design complement each other through inward dependencies and bounded contexts.',
    promptPt: 'Explique como Clean Architecture e Domain-Driven Design se complementam via regra de dependência e contextos delimitados.',
  },
  {
    id: 'modular_monolith_vs_microservices',
    aliases: ['modular monolith vs microservices', 'modular monolith and microservices', 'monolith vs microservices', 'microservices vs modular monolith', 'microservices vs monolith'],
    patterns: [/\bmonoliths?\b.*\bmicroservices?\b/i, /\bmicroservices?\b.*\bmonoliths?\b/i],
    promptEn: 'Compare a modular monolith and microservices, focusing on module boundaries, deployment complexity, team scale, and operational trade-offs.',
    promptPt: 'Compare monólito modular e microsserviços, focando em fronteiras de módulos, complexidade operacional e escala de equipe.',
  },
  {
    id: 'microservices',
    aliases: ['microservices', 'microservices architecture', 'microsservicos', 'microsserviços'],
    promptEn: 'Explain microservices architecture, covering independent service boundaries, decentralized data ownership, deployment autonomy, and distributed operational trade-offs.',
    promptPt: 'Explique arquitetura de microsserviços, cobrindo fronteiras independentes de serviço, dados descentralizados, autonomia de deploy e trade-offs operacionais.',
  },
  {
    id: 'modular_monolith',
    aliases: ['modular monolith', 'modular monoliths', 'monolito modular', 'monólito modular'],
    promptEn: 'Explain the modular monolith architecture, focusing on strict internal module boundaries, single deployment simplicity, and lower operational overhead.',
    promptPt: 'Explique a arquitetura de monólito modular, focando em fronteiras internas claras, simplicidade de deploy único e menor custo operacional.',
  },
  {
    id: 'event_driven_and_outbox',
    aliases: ['event driven architecture and outbox', 'event-driven architecture and outbox', 'event driven and transactional outbox'],
    patterns: [/\bevent[- ]driven\b.*\boutbox\b/i, /\boutbox\b.*\bevent[- ]driven\b/i],
    promptEn: 'Explain how event-driven architecture and the transactional outbox pattern prevent lost messages and preserve atomic database writes.',
    promptPt: 'Explique como arquitetura orientada a eventos e o padrão transactional outbox evitam perda de mensagens mantendo atomicidade no banco.',
  },
  {
    id: 'event_driven_architecture',
    aliases: ['event driven architecture', 'event-driven architecture', 'arquitetura orientada a eventos'],
    promptEn: 'Explain event-driven architecture, covering asynchronous decoupling through events, eventual consistency, and operational trade-offs like ordering and retries.',
    promptPt: 'Explique arquitetura orientada a eventos, cobrindo desacoplamento assíncrono via eventos, consistência eventual e trade-offs como ordenação e retentativas.',
  },
  {
    id: 'observability_and_modernization',
    aliases: ['legacy modernization', 'incremental modernization', 'strangler fig pattern', 'observability and modernization'],
    patterns: [/\b(?:incremental|legacy)\s+moderni[sz]ation\b/i, /\bobservability\b.*\b(?:legacy|moderni[sz])/i, /\bmoderni[sz]\w*\b.*\blegacy\b/i],
    promptEn: 'Explain how observability and incremental modernization patterns such as strangler fig reduce risk when upgrading legacy systems.',
    promptPt: 'Explique como observabilidade e modernização incremental reduzem riscos ao evoluir sistemas legados.',
  },
  {
    id: 'sftp_troubleshooting',
    aliases: ['sftp troubleshooting', 'troubleshooting sftp', 'sftp failure troubleshooting', 'diagnosing sftp failures'],
    patterns: [/\b(?:troubleshoot|diagnos|debug|investigat|fix)\w*\b.*\bsftp\b/i, /\bsftp\b.*\b(?:troubleshoot|diagnos|debug|fail\w*|error|issue|outage|corrupt|partial)/i],
    promptEn: 'Explain how to troubleshoot an SFTP integration failure systematically across SSH transport, host-key verification, authentication, directory permissions, file integrity, idempotency, retries, and observability.',
    promptPt: 'Explique como diagnosticar falhas em integrações SFTP de forma sistemática cobrindo transporte SSH, host keys, autenticação, permissões, integridade de arquivos, idempotência, retentativas e observabilidade.',
  },
  {
    id: 'sftp_vs_ftps',
    aliases: ['sftp vs ftps', 'sftp and ftps', 'ftps vs sftp', 'sftp e ftps'],
    patterns: [/\bsftp\b.*\bftps\b/i, /\bftps\b.*\bsftp\b/i],
    promptEn: 'Compare SFTP and FTPS, emphasizing that SFTP runs over a single SSH channel while FTPS adds SSL/TLS to FTP with separate control and data channels.',
    promptPt: 'Compare SFTP e FTPS, destacando que o SFTP opera sobre um único canal SSH enquanto o FTPS adiciona SSL/TLS ao FTP com canais separados de controle e dados.',
  },
  {
    id: 'enterprise_integrations_sftp_soap_rest',
    aliases: ['sftp soap rest', 'sftp soap and rest', 'enterprise integrations sftp soap rest'],
    patterns: [/\bsftp\b.*\bsoap\b/i, /\bsoap\b.*\bsftp\b/i, /\bsftp\b.*\brest\b/i],
    promptEn: 'Compare SFTP batch file integrations, SOAP/XML services with WSDL contracts, and REST APIs, covering validation, security, and error recovery.',
    promptPt: 'Compare integrações em lote via SFTP, serviços SOAP/XML com WSDL e APIs REST, cobrindo validação, segurança e recuperação de falhas.',
  },
  {
    id: 'soap_vs_rest',
    aliases: ['soap vs rest', 'soap and rest', 'rest vs soap', 'soap vs rest apis', 'soap and rest apis', 'soap e rest'],
    patterns: [/\bsoap\b.*\brest\b/i, /\brest\b.*\bsoap\b/i],
    promptEn: 'Compare SOAP and REST, contrasting SOAP XML/WSDL protocol contracts and SOAP Faults against REST architectural principles over HTTP and method idempotency trade-offs.',
    promptPt: 'Compare SOAP e REST, contrastando contratos XML/WSDL e SOAP Faults do protocolo SOAP com os princípios arquiteturais REST sobre HTTP e trade-offs de idempotência.',
  },
  {
    id: 'sftp_integrations',
    aliases: ['sftp', 'sftp batch integrations', 'sftp file transfers', 'sftp integrations'],
    promptEn: 'Explain SFTP (SSH File Transfer Protocol) for enterprise file integrations, covering SSH transport, host-key verification, authentication, atomic file staging, integrity checks, and idempotency.',
    promptPt: 'Explique SFTP (SSH File Transfer Protocol) para integrações de arquivos, cobrindo transporte SSH, verificação de host keys, autenticação, staging atômico, integridade e idempotência.',
  },
  {
    id: 'soap_web_services',
    aliases: ['soap', 'soap web services', 'soap and xml', 'soap/xml', 'wsdl'],
    promptEn: 'Explain SOAP web services, covering XML message envelopes, strict WSDL/XSD contracts, SOAP Faults, and when enterprises still rely on them.',
    promptPt: 'Explique serviços web SOAP, cobrindo envelopes XML, contratos rígidos WSDL/XSD, SOAP Faults e quando empresas ainda dependem deles.',
  },
  {
    id: 'scheduled_job_idempotency',
    aliases: ['scheduled job idempotency', 'scheduled jobs idempotency', 'idempotent scheduled jobs', 'idempotent batch jobs', 'idempotent jobs'],
    patterns: [
      /\b(?:scheduled\s+jobs?|batch\s+jobs?|cron\s+jobs?|background\s+jobs?)\b.*\bidempoten\w*\b/i,
      /\bidempoten\w*\b.*\b(?:scheduled\s+jobs?|batch\s+jobs?|cron\s+jobs?|background\s+jobs?|duplicate\s+(?:records?|processing|runs?))\b/i,
      /\bprevent\s+duplicate\b.*\b(?:jobs?|batch|scheduled|retries)\b/i,
    ],
    promptEn: 'Explain how to design idempotent scheduled jobs by distinguishing execution uniqueness from idempotent processing, covering atomicity, durable processing state, unique constraints, retries, partial failures, and external side effects.',
    promptPt: 'Explique como projetar jobs agendados idempotentes distinguindo unicidade de execução de processamento idempotente, cobrindo atomicidade, estado durável, constraints únicas, retentativas, falhas parciais e efeitos colaterais externos.',
  },
  {
    id: 'webhooks',
    aliases: ['webhooks', 'webhook', 'webhook integrations'],
    patterns: [/\bwebhooks?\b/i],
    promptEn: 'Explain how webhooks work for event notifications and how to handle signature verification, duplicate deliveries, idempotency, and asynchronous processing safely.',
    promptPt: 'Explique como webhooks funcionam para notificações de eventos e como lidar com validação de assinatura, entregas duplicadas, idempotência e processamento assíncrono com segurança.',
  },
  {
    id: 'webhooks_and_idempotency',
    aliases: ['webhooks and idempotency', 'idempotent apis and webhooks'],
    patterns: [/\bwebhooks?\b.*\b(?:scheduled\s+jobs?|apis?)\b.*\bidempoten\w*\b/i],
    promptEn: 'Explain how to design idempotent APIs, webhooks, and scheduled jobs using idempotency keys and uniqueness guarantees so retries stay safe.',
    promptPt: 'Explique como projetar APIs, webhooks e jobs agendados idempotentes com chaves de idempotência para manter retentativas seguras.',
  },
  {
    id: 'file_integration_reliability',
    aliases: ['reliable file based integrations', 'reliable file-based integrations', 'file based integrations', 'file-based integrations'],
    patterns: [
      /\breliab\w*\b.*\bfile[- ]?based\s+integrations?\b/i,
      /\bfile[- ]?based\s+integrations?\b.*\b(?:reliab\w*|idempoten\w*|retry|retries|validat\w*|integrit\w*|safe\w*)\b/i,
    ],
    promptEn: 'Explain how to ensure reliable file-based integrations using atomic temp-to-final staging, schema and checksum validation, idempotent processing, bounded retries, quarantine handling, and monitoring alerts.',
    promptPt: 'Explique como garantir integrações confiáveis baseadas em arquivos usando staging atômico, validação de schema e checksum, processamento idempotente, retentativas limitadas, quarentena e alertas.',
  },
  {
    id: 'automated_testing_strategy',
    aliases: ['automated testing', 'automated testing strategy', 'testing pyramid', 'testes automatizados'],
    patterns: [
      /\b(?:approach|strategy|pyramid)\b.*\bautomated\s+testing\b/i,
      /\bautomated\s+testing\b.*\b(?:approach|strategy|pyramid|ci)\b/i,
    ],
    promptEn: 'Explain a practical approach to automated testing across unit, integration, and end-to-end tests, focusing on fast feedback, clear boundaries, deterministic fixtures, and CI gates.',
    promptPt: 'Explique uma abordagem prática para testes automatizados combinando testes unitários, de integração e ponta a ponta, focando em feedback rápido, isolamento, fixtures determinísticas e execução no CI.',
  },
  {
    id: 'resilience_retries_recovery',
    aliases: ['resilience patterns', 'retry policies', 'exponential backoff', 'retry strategies', 'failure recovery'],
    patterns: [/\b(?:retry\s+(?:policies|strategies)|exponential\s+backoff|resilience\s+patterns?|failure\s+recovery)\b/i],
    promptEn: 'Explain resilience patterns for external integrations.',
    promptPt: 'Explique padrões de resiliência para integrações externas.',
  },
  {
    id: 'production_troubleshooting',
    aliases: ['production troubleshooting', 'troubleshooting production latency', 'diagnosing slow api'],
    patterns: [/\b(?:troubleshoot|diagnos|investigat)\w*\b.*\b(?:production|slow\s+api|latency|outage|incident|bottleneck)\b/i],
    promptEn: 'Explain a structured approach to troubleshooting production latency or incidents by isolating metrics, logs, traces, and recent changes before applying fixes.',
    promptPt: 'Explique uma abordagem estruturada para diagnosticar lentidão ou incidentes em produção usando métricas, logs, traces e mudanças recentes.',
  },
  // --- AI-Assisted Engineering ---
  {
    id: 'ai_coding_agents_skills',
    aliases: ['ai agents', 'ai coding agents', 'agent skills', 'reusable agent skills'],
    patterns: [/\bai\s+(?:coding\s+)?agents?\b/i, /\breusable\s+agent\s+skills?\b/i],
    promptEn: 'Explain how AI coding agents and reusable agent skills improve software engineering consistency through structured workflows and guardrails.',
    promptPt: 'Explique como agentes de código de IA e skills reutilizáveis melhoram a consistência na engenharia de software com fluxos estruturados e guardrails.',
  },
  {
    id: 'ai_context_management',
    aliases: ['context engineering', 'context management', 'prompt management'],
    patterns: [/\bcontext\s+(?:engineering|management)\b/i, /\bprompt\s+management\b/i],
    promptEn: 'Explain context engineering and prompt management in AI-assisted software development to reduce noise, limit hallucinations, and keep outputs reproducible.',
    promptPt: 'Explique engenharia de contexto e gestão de prompts no desenvolvimento assistido por IA para reduzir ruído e aumentar reprodutibilidade.',
  },
  {
    id: 'ai_prompt_injection',
    aliases: ['prompt injection', 'injecao de prompt', 'injeção de prompt'],
    patterns: [/\bprompt\s+injection\b/i],
    promptEn: 'Explain prompt injection risks in LLM applications and practical defenses such as untrusted-input separation, allowlists, and output validation.',
    promptPt: 'Explique os riscos de prompt injection em aplicações com LLMs e defesas práticas como isolamento de entrada não confiável e validação de saída.',
  },
  {
    id: 'ai_code_review_validation',
    aliases: ['ai code review', 'ai assisted code review', 'validation workflows', 'ai generated code risks'],
    patterns: [/\bai[- ]?(?:assisted|generated)\b.*\b(?:code\s+review|validation|risks?|human\s+verification)\b/i, /\bcode\s+review\b.*\bautomated\s+validation\b/i],
    promptEn: 'Explain the main risks of AI-generated code and how teams combine human code review with automated tests, static analysis, and CI validation workflows.',
    promptPt: 'Explique os principais riscos de código gerado por IA e como combinar revisão humana com testes automatizados, análise estática e validação em CI.',
  },
  {
    id: 'ai_security_data_privacy',
    aliases: ['secure ai assisted development', 'ai data privacy', 'enterprise ai security'],
    patterns: [/\b(?:security|privacy)\b.*\bai\s+(?:tools?|assisted|development|coding)\b/i, /\bsecure\s+ai[- ]?assisted\s+development\b/i, /\bai\s+data\s+privacy\b/i],
    promptEn: 'Explain essential security and data privacy controls for enterprise AI-assisted engineering.',
    promptPt: 'Explique controles essenciais de segurança e privacidade para engenharia assistida por IA.',
  },
]);

const TOPIC_ALIAS_MAP = new Map();
for (const topic of CANONICAL_CLOUD_TOPICS) {
  for (const alias of topic.aliases) {
    TOPIC_ALIAS_MAP.set(alias.toLowerCase(), topic);
  }
}

const QUESTION_PREFIX_PATTERNS = [
  { re: /^(?:what can you tell (?:me|us) about|(?:could|can) you (?:tell (?:me|us) about|walk (?:me|us) through))\s+(?:the |an? )?/, intent: 'explain' },
  { re: /^how (?:would|do) you (?=(?:investigate|troubleshoot|handle|modernize) )/, intent: 'how' },
  { re: /^(?:can|could|would)\s+you\s+(?:please\s+)?(?:briefly\s+)?(?:explain|describe|define|compare)\s+(?:what\s+is\s+|what\s+are\s+|the\s+concept\s+of\s+|the\s+main\s+differences?\s+between\s+|the\s+key\s+differences?\s+between\s+|the\s+differences?\s+between\s+|the\s+|a\s+|an\s+)?/, intent: 'explain' },
  { re: /^(?:please\s+)?(?:briefly\s+)?(?:explain|describe|define)\s+(?:what\s+is\s+|what\s+are\s+|the\s+concept\s+of\s+|the\s+difference\s+between\s+|the\s+differences\s+between\s+|the\s+|a\s+|an\s+)?/, intent: 'explain' },
  { re: /^what\s+(?:is|are)\s+(?:the\s+main\s+differences?\s+between\s+|the\s+key\s+differences?\s+between\s+|the\s+differences?\s+between\s+|the\s+concept\s+of\s+|the\s+|a\s+|an\s+)?/, intent: 'define' },
  { re: /^what(?:'s|s)\s+(?:the\s+difference\s+between\s+|the\s+|a\s+|an\s+)?/, intent: 'define' },
  { re: /^compare\s+(?:the\s+)?/, intent: 'compare' },
  { re: /^differences?\s+between\s+(?:the\s+|a\s+|an\s+)?/, intent: 'compare' },
  { re: /^how\s+(?:does|do)\s+(?:the\s+|a\s+|an\s+)?/, intent: 'how' },
  { re: /^why\s+(?:is|are|do\s+we\s+use|use)\s+(?:the\s+|a\s+|an\s+)?/, intent: 'why' },
  { re: /^when\s+(?:should\s+(?:you|we)\s+use|to\s+use)\s+(?:the\s+|a\s+|an\s+)?/, intent: 'when' },
  // Portuguese generic wrappers
  { re: /^o\s+que\s+(?:é|e|são|sao)\s+(?:o\s+|a\s+|os\s+|as\s+)?/, intent: 'define' },
  { re: /^(?:(?:voc[eê]\s+)?(?:pode|poderia)\s+(?:me\s+)?)?(?:explicar|explique|descreva|descrever|defina|definir|comparar|compare)\s+(?:o\s+que\s+(?:é|e|são|sao)\s+|a\s+diferença\s+entre\s+|a\s+diferenca\s+entre\s+|os\s+|as\s+|o\s+|a\s+)?/, intent: 'explain' },
  { re: /^qual\s+(?:é\s+|e\s+)?a\s+(?:principal\s+)?diferen[çc]a\s+entre\s+(?:o\s+|a\s+|os\s+|as\s+)?/, intent: 'compare' },
  { re: /^como\s+funciona(?:m)?\s+(?:o\s+|a\s+|os\s+|as\s+)?/, intent: 'how' },
];

const QUESTION_SUFFIX_MODIFIERS = [
  { re: /\s+and\s+(?:why\s+is\s+it\s+useful|why\s+use\s+it|its\s+benefits|its\s+main\s+benefits|what\s+are\s+its\s+benefits)$/, modifier: 'benefits' },
  { re: /\s+and\s+(?:its\s+trade[- ]?offs|their\s+trade[- ]?offs|pros\s+and\s+cons)$/, modifier: 'tradeoffs' },
  { re: /\s+and\s+(?:when\s+to\s+use\s+it|when\s+should\s+(?:you|we)\s+use\s+it|when\s+to\s+choose\s+each)$/, modifier: 'when' },
  { re: /\s+(?:work|works|useful|important)$/, modifier: 'how' },
  { re: /\s+in\s+(?:software\s+engineering|software\s+design|software\s+architecture|distributed\s+systems|streaming\s+systems|backend\s+systems|system\s+design|databases|relational\s+databases|sql\s+server|rest\s+apis?|http\s+apis?|microservices|object[- ]oriented\s+(?:programming|design)|\.net|c#|asp\.net(?:\s+core)?|entity\s+framework(?:\s+core)?|ef\s*core|angular|node\.?js|javascript|enterprise\s+integrations?|production|modern\s+web\s+applications?)$/, modifier: null },
  { re: /\s+em\s+(?:engenharia\s+de\s+software|design\s+de\s+software|arquitetura\s+de\s+software|sistemas\s+distribu[ií]dos|bancos?\s+de\s+dados|sql\s+server|apis?\s+rest|microsservi[çc]os|\.net|c#|asp\.net(?:\s+core)?|angular|produ[çc][aã]o)$/, modifier: null },
  { re: /\s+e\s+(?:por\s+que\s+(?:é|e)\s+[uú]til|seus\s+benef[ií]cios)$/, modifier: 'benefits' },
  { re: /\s+e\s+(?:seus\s+trade[- ]?offs|suas\s+vantagens\s+e\s+desvantagens)$/, modifier: 'tradeoffs' },
];

const MODIFIER_PROMPT_ADDON_EN = Object.freeze({
  benefits: ' Focus on why it is useful and its main benefits.',
  tradeoffs: ' Highlight the main trade-offs.',
  when: ' Explain when to use it.',
  how: ' Focus on how it works in practice.',
});

const MODIFIER_PROMPT_ADDON_PT = Object.freeze({
  benefits: ' Destaque por que é útil e seus principais benefícios.',
  tradeoffs: ' Destaque os principais trade-offs.',
  when: ' Explique quando utilizá-lo.',
  how: ' Foque em como funciona na prática.',
});

// Precompute the closed set of all server-generated canonical user prompts for outbound verification.
const ALLOWED_CANONICAL_PROMPTS = new Set();
for (const topic of CANONICAL_CLOUD_TOPICS) {
  ALLOWED_CANONICAL_PROMPTS.add(topic.promptEn);
  ALLOWED_CANONICAL_PROMPTS.add(topic.promptPt);
  for (const addon of Object.values(MODIFIER_PROMPT_ADDON_EN)) {
    ALLOWED_CANONICAL_PROMPTS.add(`${topic.promptEn}${addon}`);
  }
  for (const addon of Object.values(MODIFIER_PROMPT_ADDON_PT)) {
    ALLOWED_CANONICAL_PROMPTS.add(`${topic.promptPt}${addon}`);
  }
}

/**
 * Detects zero-width/invisible formatting chars, BiDi overrides, fullwidth ASCII,
 * and Cyrillic/Greek homoglyph scripts used to obfuscate sensitive keywords.
 */
export function hasSuspiciousUnicodeObfuscation(text) {
  if (typeof text !== 'string' || !text) return false;
  if (ZERO_WIDTH_OR_BIDI_RE.test(text)) return true;
  if (FULLWIDTH_ASCII_RE.test(text)) return true;
  if (HOMOGLYPH_SCRIPT_RE.test(text)) return true;
  return false;
}

/**
 * Defense-in-depth detector for secrets, PII, phone numbers, identifiers, hostnames,
 * IPs, tickets, transcripts, salary, employer/personal cues, and pasted code/SQL.
 * Supplemental only; canonical topic allowlisting is the primary security boundary.
 */
export function detectSensitiveContent(rawText) {
  if (typeof rawText !== 'string' || !rawText) return { sensitive: false, reason: null };
  if (hasSuspiciousUnicodeObfuscation(rawText)) {
    return { sensitive: true, reason: 'unicode_obfuscation_detected' };
  }
  const normalized = rawText.normalize('NFKC');
  if (containsSecretLikeValue(normalized)) {
    return { sensitive: true, reason: 'secret_or_pii_detected' };
  }
  if (PHONE_RE.test(normalized)) {
    return { sensitive: true, reason: 'phone_number_detected' };
  }
  if (SSN_OR_DOC_RE.test(normalized)) {
    return { sensitive: true, reason: 'document_or_card_number_detected' };
  }
  if (IPV4_RE.test(normalized) || INTERNAL_HOST_RE.test(normalized)) {
    return { sensitive: true, reason: 'network_identifier_detected' };
  }
  if (TICKET_ID_RE.test(normalized)) {
    return { sensitive: true, reason: 'ticket_identifier_detected' };
  }
  if (CONN_STRING_RE.test(normalized)) {
    return { sensitive: true, reason: 'connection_string_detected' };
  }
  if (TIMESTAMP_OR_SPEAKER_RE.test(normalized)) {
    return { sensitive: true, reason: 'transcript_marker_detected' };
  }
  if (CODE_OR_SQL_SYNTAX_RE.test(normalized)) {
    return { sensitive: true, reason: 'code_or_sql_detected' };
  }
  if (PERSONAL_OR_SENSITIVE_RE.test(normalized)) {
    return { sensitive: true, reason: 'personal_or_sensitive_content_detected' };
  }
  return { sensitive: false, reason: null };
}

// Only rephrase a complete public topic alias. Never strip qualifiers or classify
// a request about the candidate's experience as a definition.
export function normalizeConceptInvitation(question) {
  const match = /^(?:what can you tell (?:me|us) about|(?:could|can) you (?:tell (?:me|us) about|walk (?:me|us) through)) (?:the |an? )?([a-z0-9. -]+?)\??$/i.exec(question);
  if (!match || !TOPIC_ALIAS_MAP.has(match[1].toLowerCase())) return question;
  const original = matchCanonicalCloudTopic(question);
  const rewritten = 'Explain ' + match[1];
  return original && original.topicId === matchCanonicalCloudTopic(rewritten)?.topicId ? rewritten : question;
}

/**
 * Deterministically recognizes a standalone, generic software engineering conceptual question
 * and maps it to a canonical topic with a server-generated generic prompt.
 *
 * Returns `null` (fail closed to local Ollama) for ANY unknown, ambiguous, multi-question,
 * long, code/SQL-bearing, obfuscated, or potentially confidential input.
 */
export function matchCanonicalCloudTopic(rawQuestion, language = 'en') {
  if (typeof rawQuestion !== 'string') return null;
  const trimmed = rawQuestion.trim();
  if (!trimmed || trimmed.length > MAX_CANONICAL_QUESTION_CHARS) return null;

  // Reject multi-line, code-like punctuation, URLs, currency symbols, or multiple questions.
  if (/[\r\n\t`{};@$€£#\\<>[\]]/.test(trimmed)) return null;
  const questionMarks = (trimmed.match(/\?/g) || []).length;
  if (questionMarks > 1) return null;
  if (questionMarks === 1 && !trimmed.endsWith('?')) return null;

  // Defense-in-depth sensitive/obfuscation gate BEFORE normalization/matching.
  if (detectSensitiveContent(trimmed).sensitive) return null;

  const normalized = normalizeTechnicalTerms(trimmed.normalize('NFKC').replace(/\s+/g, ' ').trim());
  // Reject multiple sentences (allow `.NET`, `ASP.NET`, `Node.js`, `2.0`).
  const withoutSafeDots = normalized
    .replace(/(?:^|(?<=[\s(/]))(?:asp)?\.net\b/gi, 'dotnet')
    .replace(/\bnode\.js\b/gi, 'nodejs')
    .replace(/\boauth\s*2\.0\b/gi, 'oauth2')
    .replace(/[.!?]+$/, '');
  if (/[.!?]/.test(withoutSafeDots)) return null;

  let core = normalized
    .toLowerCase()
    .replace(/[?!.]+$/g, '')
    .replace(/,/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

  let intentModifier = null;

  for (const { re, intent } of QUESTION_PREFIX_PATTERNS) {
    if (re.test(core)) {
      core = core.replace(re, '').trim();
      if (intent === 'why') intentModifier = 'benefits';
      else if (intent === 'when') intentModifier = 'when';
      else if (intent === 'how') intentModifier = 'how';
      break;
    }
  }

  // Strip up to two clean generic trailing context/modifier phrases (e.g., "in distributed systems and its trade-offs").
  // Preserve pre-strip candidate when a pure domain suffix (`modifier === null`, e.g. "in databases") is part of an exact alias
  // such as "indexing in databases" or "indexes in databases".
  const preDomainSuffixCores = [];
  for (let pass = 0; pass < 2; pass++) {
    let matchedSuffix = false;
    for (const { re, modifier } of QUESTION_SUFFIX_MODIFIERS) {
      if (re.test(core)) {
        if (modifier === null) preDomainSuffixCores.push(core);
        core = core.replace(re, '').trim();
        if (modifier && !intentModifier) intentModifier = modifier;
        matchedSuffix = true;
        break;
      }
    }
    if (!matchedSuffix) break;
  }

  // Normalize connectors & articles inside exact topic core (e.g. "versus" -> "vs", hyphens -> spaces, "a mutex and a semaphore").
  const expandCore = rawCore => {
    const deArticled = rawCore.replace(/\b(?:a|an|the)\s+/g, '').replace(/\s+/g, ' ').trim();
    return [
      rawCore,
      deArticled,
      rawCore.replace(/\bversus\b/g, 'vs').replace(/\s+/g, ' ').trim(),
      deArticled.replace(/\bversus\b/g, 'vs').replace(/\s+/g, ' ').trim(),
      rawCore.replace(/-/g, ' ').replace(/\s+/g, ' ').trim(),
      deArticled.replace(/-/g, ' ').replace(/\s+/g, ' ').trim(),
    ];
  };
  const candidateKeys = [
    ...expandCore(core),
    ...preDomainSuffixCores.flatMap(expandCore),
  ];

  let topic = null;
  for (const key of candidateKeys) {
    if (TOPIC_ALIAS_MAP.has(key)) {
      topic = TOPIC_ALIAS_MAP.get(key);
      break;
    }
  }

  // Conservative closed-world pattern matching for single-sentence generic technical paraphrases
  // and compound senior engineering questions (ONLY when strictly free of personal/entity cues).
  if (!topic && !PERSONAL_OR_PRIVATE_CUE_RE.test(normalized) && !hasUnknownMidSentenceEntity(normalized)) {
    const genericLead = /^(?:what|how|why|when|which|compare|explain|describe|define|can\s+you|could\s+you|would\s+you|please|in\s+(?:angular|sql|sql\s+server|asp\.?net(?:\s+core)?|\.net|c#|software|distributed)|o\s+que|como|por\s+que|quando|qual|explique|compare|descreva|voc[eê]\s+pode)\b/i;
    if (genericLead.test(normalized)) {
      for (const candidate of CANONICAL_CLOUD_TOPICS) {
        if (!Array.isArray(candidate.patterns) || !candidate.patterns.length) continue;
        if (candidate.patterns.some(re => re.test(normalized))) {
          topic = candidate;
          if (!intentModifier) {
            if (/\b(?:trade[- ]?offs?|pros\s+and\s+cons|downsides?|drawbacks?)\b/i.test(normalized)) intentModifier = 'tradeoffs';
            else if (/\b(?:why\s+(?:they|it|is\s+it)\s+(?:matter|useful|important)|benefits?)\b/i.test(normalized)) intentModifier = 'benefits';
            else if (/\bwhen\s+(?:would|should|to)\s+(?:you\s+|we\s+)?(?:use|choose)\b/i.test(normalized)) intentModifier = 'when';
          }
          break;
        }
      }
    }
  }
  if (!topic) return null;

  const isPt = language === 'pt';
  const basePrompt = isPt ? topic.promptPt : topic.promptEn;
  const addon = topic.id === 'solid_principles' && intentModifier === 'benefits'
    ? ''
    : intentModifier
    ? (isPt ? MODIFIER_PROMPT_ADDON_PT[intentModifier] : MODIFIER_PROMPT_ADDON_EN[intentModifier]) || ''
    : '';
  const canonicalPrompt = `${basePrompt}${addon}`;

  return Object.freeze({
    topicId: topic.id,
    language: isPt ? 'pt' : 'en',
    canonicalPrompt,
  });
}

const FOLLOWUP_INTENT_MODIFIERS = [
  { re: /^(?:what\s+(?:are|about)\s+(?:the\s+|its\s+|their\s+)?(?:main\s+|key\s+)?(?:trade[- ]?offs?|pros\s+and\s+cons|downsides?|drawbacks?|limitations?|risks?|disadvantages?)(?:\s+of\s+(?:that|it|them|this|using\s+it))?|any\s+(?:trade[- ]?offs?|downsides?|drawbacks?|limitations?)|quais\s+(?:s[aã]o\s+)?(?:os\s+)?(?:trade[- ]?offs?|pr[oó]s\s+e\s+contras|desvantagens|limita[çc][oõ]es))$/i, modifier: 'tradeoffs' },
  { re: /^(?:why\s+(?:is\s+(?:that|it)\s+(?:useful|important)|does\s+(?:that|it)\s+matter|use\s+(?:that|it))|what\s+are\s+(?:the\s+|its\s+)?(?:main\s+|key\s+)?(?:benefits?|advantages?)(?:\s+of\s+(?:that|it|this))?|por\s+que\s+(?:isso\s+)?(?:[eé]\s+[uú]til|importa))$/i, modifier: 'benefits' },
  { re: /^(?:when\s+(?:should\s+(?:you|we|one)\s+use\s+(?:that|it|them|each)|would\s+(?:you|we|one)\s+use\s+(?:that|it|them|each)|to\s+use\s+(?:that|it|them|each))|quando\s+(?:usar|utilizar)\s+(?:isso|cada\s+um))$/i, modifier: 'when' },
  { re: /^(?:how\s+does\s+(?:that|it)\s+work(?:\s+in\s+practice|\s+under\s+the\s+hood)?|(?:can|could)\s+you\s+(?:please\s+)?(?:explain|elaborate\s+on)\s+(?:that|it)(?:\s+(?:more|better|further))?|como\s+isso\s+funciona(?:\s+na\s+pr[aá]tica)?|pode\s+(?:explicar|detalhar)\s+melhor(?:\s+isso)?)$/i, modifier: 'how' },
];

const PERSONAL_ANSWER_CLAIM_RE = /\b(?:at\s+(?:my|our)\s+(?:last|previous|current|former)\s+(?:job|role|company|employer|project)|in\s+my\s+(?:last|previous|current)\s+(?:role|job|project)|I\s+(?:built|worked|led|managed|implemented|deployed|migrated|reduced|saved|tuned|maintained|resolved|delivered)\b|I(?:'ve|\s+have)\s+\d+\s+years?|my\s+(?:team|company|employer|manager|salary|compensation|resume|cv|client))\b/i;

/**
 * Classifies a follow-up question together with its antecedent turn and conversation history.
 * Fail-closed: returns `null` (local-only) whenever ANY prior turn in history or the antecedent
 * is personal, sensitive, guarded, non-canonical, or contains personal claims.
 * When strictly generic, resolves ONLY to a server-authored canonical prompt (never sending raw history).
 */
export function matchCanonicalCloudFollowUp(rawQuestion, {
  previousQuestion = '',
  previousAnswer = '',
  previousIntent = '',
  history = null,
} = {}, language = 'en') {
  if (typeof rawQuestion !== 'string') return null;
  const trimmed = rawQuestion.trim();
  if (!trimmed || trimmed.length > MAX_CANONICAL_QUESTION_CHARS) return null;
  if (/[\r\n\t`{};@$€£#\\<>[\]]/.test(trimmed)) return null;
  if (detectSensitiveContent(trimmed).sensitive) return null;
  if (PERSONAL_OR_PRIVATE_CUE_RE.test(trimmed) || hasUnknownMidSentenceEntity(trimmed)) return null;

  const prevQ = String(previousQuestion || '').trim();
  const prevA = String(previousAnswer || '').trim();
  if (!prevQ || !prevA) return null;

  // Reject any personal/sensitive/guarded antecedent or history turn.
  const personalIntents = new Set(['intro', 'motivation', 'behavioral', 'experience', 'candidate_information', 'salary', 'start_date', 'work_terms', 'strengths', 'weaknesses', 'current_role', 'deadline_story', 'database_experience']);
  if (previousIntent && personalIntents.has(String(previousIntent).toLowerCase())) return null;
  if (detectSensitiveContent(prevQ).sensitive || detectSensitiveContent(prevA).sensitive) return null;
  if (PERSONAL_OR_PRIVATE_CUE_RE.test(prevQ) || PERSONAL_ANSWER_CLAIM_RE.test(prevA)) return null;

  if (Array.isArray(history)) {
    for (const turn of history) {
      if (!turn || typeof turn !== 'object') return null;
      if (turn.kind === 'guarded' || turn.kind === 'personal') return null;
      if (turn.intent && personalIntents.has(String(turn.intent).toLowerCase())) return null;
      const tq = String(turn.question || '').trim();
      const ta = String(turn.answer || '').trim();
      if (tq && (detectSensitiveContent(tq).sensitive || PERSONAL_OR_PRIVATE_CUE_RE.test(tq))) return null;
      if (ta && (detectSensitiveContent(ta).sensitive || PERSONAL_ANSWER_CLAIM_RE.test(ta))) return null;
    }
  }

  // The antecedent question itself MUST be a recognized canonical generic software engineering concept.
  const antecedentTopic = matchCanonicalCloudTopic(prevQ, language);
  if (!antecedentTopic) return null;

  // If the follow-up explicitly names a canonical technical concept on its own (e.g., "What about OnPush?"), use it directly.
  const directFollowTopic = matchCanonicalCloudTopic(trimmed, language);
  if (directFollowTopic) return directFollowTopic;

  const cleanFollow = trimmed.normalize('NFKC').replace(/[?!.]+$/g, '').replace(/\s+/g, ' ').trim();
  let matchedModifier = null;
  for (const { re, modifier } of FOLLOWUP_INTENT_MODIFIERS) {
    if (re.test(cleanFollow)) {
      matchedModifier = modifier;
      break;
    }
  }
  if (!matchedModifier) return null;

  const topicObj = CANONICAL_CLOUD_TOPICS.find(t => t.id === antecedentTopic.topicId);
  if (!topicObj) return null;
  const isPt = language === 'pt';
  const basePrompt = isPt ? topicObj.promptPt : topicObj.promptEn;
  const addon = (isPt ? MODIFIER_PROMPT_ADDON_PT[matchedModifier] : MODIFIER_PROMPT_ADDON_EN[matchedModifier]) || '';
  const canonicalPrompt = `${basePrompt}${addon}`;
  if (!ALLOWED_CANONICAL_PROMPTS.has(canonicalPrompt)) return null;

  return Object.freeze({
    topicId: topicObj.id,
    language: isPt ? 'pt' : 'en',
    canonicalPrompt,
    fromGenericFollowUp: true,
  });
}

/**
 * Evaluates whether a request is authorized for cloud dispatch.
 * Strict fail-closed policy:
 * 1. Code/release security gate MUST be open (`config.securityGate.effectiveAllowed === true`).
 * 2. Mode, cloudEnabled, consent, and cloudConfigured MUST all be active.
 * 3. Purpose MUST be `'answer'` (coding/SQL/meeting/cv/deepen ALWAYS stay local).
 * 4. Request metadata MUST NOT carry personal, sensitive, prepared-answer, or candidate context.
 * 5. Question MUST deterministically match a curated canonical software engineering topic.
 * Client-supplied privacy flags are deliberately ignored.
 */
export function evaluateCloudPolicy({
  config,
  consent,
  requestMeta,
  question = '',
  language = 'en',
} = {}) {
  const mode = config?.mode || 'local';
  if (!['local', 'cloud', 'hybrid'].includes(mode)) {
    return { allowed: false, reason: 'local_mode', classification: 'local-only', canonicalTopic: null };
  }
  if (mode === 'local') {
    return { allowed: false, reason: 'local_mode', classification: 'local-only', canonicalTopic: null };
  }
  if (config?.securityGate?.effectiveAllowed !== true) {
    return { allowed: false, reason: 'security_gate_blocked', classification: 'local-only', canonicalTopic: null };
  }
  if (config?.cloudEnabled !== true) {
    return { allowed: false, reason: 'cloud_disabled', classification: 'local-only', canonicalTopic: null };
  }
  if (consent?.active !== true) {
    return { allowed: false, reason: 'consent_required', classification: 'local-only', canonicalTopic: null };
  }
  if (config?.cloudConfigured !== true) {
    return { allowed: false, reason: 'cloud_not_configured', classification: 'local-only', canonicalTopic: null };
  }
  if (!requestMeta || typeof requestMeta !== 'object') {
    return { allowed: false, reason: 'privacy_local_only', classification: 'local-only', canonicalTopic: null };
  }

  const purpose = requestMeta.purpose;
  if (!CLOUD_ELIGIBLE_PURPOSES.has(purpose)) {
    return { allowed: false, reason: 'privacy_local_only', classification: 'local-only', canonicalTopic: null };
  }

  if (config.openInterview === true && config.securityGate?.privateBeta && mode === 'hybrid' &&
      purpose === 'answer' && requestMeta.interview === true && String(question).trim()) {
    return { allowed: true, reason: 'cloud_selected', classification: 'open-interview', canonicalTopic: null };
  }

  // Conflicting, personal, sensitive, or candidate-context-bearing requests are ALWAYS local-only.
  if (
    requestMeta.isPersonal === true ||
    requestMeta.isSensitiveFact === true ||
    requestMeta.asksPersonalExperience === true ||
    requestMeta.asksForStory === true ||
    requestMeta.requiresBufferedValidation === true ||
    requestMeta.hasPreparedAnswer === true ||
    requestMeta.followUpIsPersonal === true ||
    requestMeta.hasCandidateContext === true ||
    requestMeta.codingNeedsBackground === true ||
    requestMeta.hasPrivateCodingSession === true
  ) {
    return { allowed: false, reason: 'privacy_local_only', classification: 'local-only', canonicalTopic: null };
  }

  // Only explicit generic conceptual questions are eligible; personal/behavioral/experience intents stay local.
  // Allow `general` only because `matchCanonicalCloudTopic()` strictly enforces closed-world canonical concepts below.
  if (requestMeta.intent !== 'concept' && requestMeta.intent !== 'general') {
    return { allowed: false, reason: 'privacy_local_only', classification: 'local-only', canonicalTopic: null };
  }

  const q = String(question || '').trim();
  if (!q || q.length > MAX_CANONICAL_QUESTION_CHARS) {
    return { allowed: false, reason: 'privacy_local_only', classification: 'local-only', canonicalTopic: null };
  }
  if (detectSensitiveContent(q).sensitive) {
    return { allowed: false, reason: 'privacy_local_only', classification: 'local-only', canonicalTopic: null };
  }

  // Follow-up turns MUST classify the complete effective request (antecedent + history + follow-up) fail-closed.
  const isFollowUp = Boolean(requestMeta.hasPreviousTurn === true || requestMeta.previousQuestion || requestMeta.previousAnswer);
  if (isFollowUp) {
    if (requestMeta.historyHasPersonal === true) {
      return { allowed: false, reason: 'privacy_local_only', classification: 'local-only', canonicalTopic: null };
    }
    const followUpTopic = matchCanonicalCloudFollowUp(q, {
      previousQuestion: requestMeta.previousQuestion || '',
      previousAnswer: requestMeta.previousAnswer || '',
      previousIntent: requestMeta.previousIntent || '',
      history: requestMeta.history || null,
    }, language);
    if (!followUpTopic) {
      return { allowed: false, reason: 'privacy_local_only', classification: 'local-only', canonicalTopic: null };
    }
    return {
      allowed: true,
      reason: 'cloud_selected',
      classification: 'cloud-eligible',
      canonicalTopic: followUpTopic,
    };
  }

  const canonicalTopic = matchCanonicalCloudTopic(q, language);
  if (!canonicalTopic) {
    return { allowed: false, reason: 'non_canonical_topic', classification: 'local-only', canonicalTopic: null };
  }

  return {
    allowed: true,
    reason: 'cloud_selected',
    classification: 'cloud-eligible',
    canonicalTopic,
  };
}

/**
 * Builds a strictly server-authored canonical prompt for a recognized generic software engineering concept.
 * NEVER transmits raw user questions, transcripts, code, SQL, previous turns, or candidate context.
 */
export function buildCanonicalCloudMessages({
  canonicalTopic,
  language = 'en',
} = {}) {
  if (!canonicalTopic || typeof canonicalTopic.canonicalPrompt !== 'string' || !ALLOWED_CANONICAL_PROMPTS.has(canonicalTopic.canonicalPrompt)) {
    throw new TypeError('Cloud request requires a recognized canonical software engineering topic.');
  }
  return spokenMessages(canonicalTopic.canonicalPrompt, canonicalTopic.language || language, true);
}

function spokenMessages(prompt, language, canonical) {
  const responseLanguage = language === 'pt'
    ? 'Brazilian Portuguese'
    : 'natural, conversational US English';

  const system = [
    `You provide concise spoken technical answers for interview practice in ${responseLanguage}.`,
    'RULES:',
    '- Return ONLY the direct spoken answer. No coaching, no meta commentary, no headings or bullet lists unless asked.',
    '- Open with a crisp direct first sentence (aim for <= 14 words) and keep sentences short, clear, and natural B1/B2 English for speaking aloud (<= 18 words per sentence).',
    '- Stay strictly on the asked technologies and concrete mechanisms; never add unrelated technologies.',
    '- Explain concepts, trade-offs, and generic technical approaches only ("An API could...", "I would start by...").',
    '- NEVER invent personal work history, employers, certifications, salary figures, metrics, or past projects.',
  ].join('\n');

  const user = [
    `GENERIC TECHNICAL QUESTION:\n${prompt}`,
    canonical ? canonicalOutput(prompt) : "Answer this question directly in two to four short sentences.",
  ].join('\n\n');

  return [
    { role: 'system', content: system },
    { role: 'user', content: user },
  ];
}

/**
 * Backward-compatible helper that strictly canonicalizes the question before constructing
 * outbound cloud messages. Throws if the question is not a recognized canonical concept.
 */
export function buildMinimalCloudMessages({
  purpose = 'answer',
  question,
  language = 'en',
  canonicalTopic = null,
} = {}) {
  if (purpose !== 'answer') {
    throw new TypeError('Cloud requests are restricted to canonical generic conceptual answers.');
  }
  const resolvedTopic = canonicalTopic || matchCanonicalCloudTopic(question, language);
  if (!resolvedTopic) {
    throw new TypeError('Question is not eligible for canonical cloud routing.');
  }
  return buildCanonicalCloudMessages({ canonicalTopic: resolvedTopic, language });
}

function extractDistinctiveFingerprints(text) {
  const out = [];
  const clean = String(text || '').replace(/\r\n?/g, '\n');
  for (const rawLine of clean.split('\n')) {
    const normalized = rawLine.trim().replace(/\s+/g, ' ').toLowerCase();
    if (normalized.length < 28) continue;
    const words = normalized.split(' ').filter(Boolean);
    if (words.length >= 5) {
      out.push(words.slice(0, 5).join(' '));
      if (words.length >= 10) out.push(words.slice(5, 10).join(' '));
    } else {
      out.push(normalized);
    }
  }
  return out;
}

function canonicalOutput(prompt) {
  const length = /^(Name all five SOLID|Nomeie os cinco princípios SOLID)/.test(prompt) ? '5' : '2 to 4';
  return 'OUTPUT: Give a clear, accurate answer in ' + length + ' short spoken sentences without personal history.';
}
const CANONICAL_USER_MESSAGE_RE = /^GENERIC TECHNICAL QUESTION:\n([^\n]+)\n\n([^\n]+)$/;

/**
 * Inspects exact final outbound cloud messages immediately before external dispatch.
 * Enforces BOTH:
 * 1. Canonical prompt integrity (user message must be an exact server-authored canonical prompt).
 * 2. Defense-in-depth checks for local prompt markers, secrets, obfuscation, PII, and candidate doc overlap.
 */
export function inspectCloudMessages(messages, candidateContext = {}) {
  if (!Array.isArray(messages) || messages.length !== 2) {
    return { safe: false, reason: 'invalid_cloud_message_structure' };
  }
  const [sysMsg, userMsg] = messages;
  if (!sysMsg || sysMsg.role !== 'system' || typeof sysMsg.content !== 'string' || !sysMsg.content.trim()) {
    return { safe: false, reason: 'malformed_message' };
  }
  if (!userMsg || userMsg.role !== 'user' || typeof userMsg.content !== 'string' || !userMsg.content.trim()) {
    return { safe: false, reason: 'malformed_message' };
  }

  // Primary structural guarantee: exact server-generated canonical prompt only.
  const match = userMsg.content.match(CANONICAL_USER_MESSAGE_RE);
  if (!match || !ALLOWED_CANONICAL_PROMPTS.has(match[1]) || match[2] !== canonicalOutput(match[1])) {
    return { safe: false, reason: 'non_canonical_outbound_payload' };
  }

  return inspectContent(messages, candidateContext);
}

function inspectContent(messages, candidateContext = {}) {
  const userMsg = messages[1];
  for (const msg of messages) {
    const content = msg.content;
    if (LOCAL_PROMPT_MARKER_RE.test(content)) {
      return { safe: false, reason: 'local_prompt_marker_detected' };
    }
    if (hasSuspiciousUnicodeObfuscation(content)) {
      return { safe: false, reason: 'unicode_obfuscation_detected' };
    }
    if (containsSecretLikeValue(content)) {
      return { safe: false, reason: 'secret_or_pii_detected' };
    }
    if (msg.role !== 'system') {
      const check = detectSensitiveContent(content);
      if (check.sensitive) {
        return { safe: false, reason: check.reason };
      }
    }
  }

  const userBody = userMsg.content.replace(/\s+/g, ' ').toLowerCase();
  const sensitiveDocs = [
    candidateContext?.resume,
    candidateContext?.playbook,
    candidateContext?.job,
    candidateContext?.preparedAnswer,
  ].filter(Boolean);

  for (const doc of sensitiveDocs) {
    for (const fp of extractDistinctiveFingerprints(doc)) {
      if (fp.length >= 24 && userBody.includes(fp)) {
        return { safe: false, reason: 'candidate_context_overlap_detected' };
      }
    }
  }

  return { safe: true, reason: null };
}
