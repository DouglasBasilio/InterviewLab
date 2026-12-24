import { candidateText, candidatePattern } from './private-data.mjs';
import { LEGACY_COMPATIBILITY, missingCandidateReply } from './private-data.mjs';
import { PERSONAL } from './private-data.mjs';
import { PLAYBOOK_ANSWERS, TUNING } from './private-data.mjs';
import { validatePattern } from './private-data-contract.mjs';
import { storyScaffold, asksPersonalExperience } from './interview.mjs';
import { isQualityEngineeringJob } from '../shared/opportunity.mjs';
import { sensitiveFactTopic } from './candidate-facts.mjs';
import { isCrossOpportunityAntecedent } from '../shared/followup.mjs';
import { interviewFamily } from '../shared/interview-intent.mjs';
import { classifyQuestion, isCareerOverview } from './context.mjs';

const answers = new Map(PERSONAL.map(entry => [entry.id, entry.a]));
// Cópias já importadas do pacote antigo podem conter estes padrões, sem edição do candidato.
const previousDefaults = {
  current_role: PLAYBOOK_ANSWERS.current_role?.a,
  why_change: PLAYBOOK_ANSWERS.why_change?.a
};
const reply = (answer, intent, extra = {}) => ({
  answer, intent, source: 'prepared', kind: 'personal', confidence: 0.98,
  latencyMs: 1, provenance: 'Banco de fatos confirmados', ...extra
});
const suggestion = (answer, intent) => reply(answer, intent, { provenance: 'Sugestão geral de preparação' });

// Aceita os dois formatos já usados nos perfis e na base geral: título + parágrafo ou título: texto.
// Respeita a ordem de prioridade de `titles` (ex.: "Confirmed compensation" vence "Expected compensation").
export function preparationSection(playbook, titles) {
  const lines = String(playbook || '').split(/\r?\n/);
  for (const title of titles) {
    const wanted = title.toLowerCase();
    for (let index = 0; index < lines.length; index++) {
      const [heading, ...inline] = lines[index].split(':');
      if (heading.trim().toLowerCase() !== wanted) continue;
      const value = inline.join(':').trim();
      if (value) return value.slice(0, 1500);
      const content = [];
      for (let next = index + 1; next < lines.length && lines[next].trim(); next++) {
        const line = lines[next].trim();
        // Um título explícito inicia outra seção, mesmo sem linha em branco.
        // Não tratar frases com pontuação nem URLs como títulos.
        if (/^[A-Z][A-Za-z -]{0,79}:\s*(?!\/\/)/.test(line)) break;
        content.push(line);
      }
      const joined = content.filter(Boolean).join(' ').slice(0, 1500);
      if (joined) return joined;
    }
  }
  return '';
}

const OPPORTUNITY_BOUND_HEADINGS = new Set([
  'confirmed compensation',
  'expected compensation',
  'confirmed compensation and schedule',
  'confirmed current compensation',
  'confirmed current salary',
  'confirmed working hours',
  'confirmed contract arrangement',
  'confirmed exclusivity',
  'confirmed work arrangement',
  'work arrangement',
  'confirmed relocation',
  'relocation',
  'contract terms',
  'confirmed availability',
  'availability',
  'start date',
  'notice period',
  'target role motivation',
  'role motivation',
  'why this role',
  'about the company',
  'company knowledge',
  'company overview',
  'company motivation',
  'why this company',
  'company and role motivation',
  'recruiter motivation',
  'questions for the interviewer',
  'questions for the recruiter or interviewer',
  'questions for interviewer',
  'recruiter questions',
  'why hire me',
  'why should we hire you',
  'role fit',
]);

const NON_TARGET_ENTITY = new Set([
  'I', 'We', 'My', 'Our', 'The', 'This', 'That', 'These', 'Those', 'It', 'As', 'Since', 'When', 'While', 'What',
  'Confirmed', 'Expected', 'Target', 'Company', 'Role', 'Previous', 'Current', 'About', 'Questions',
  'US', 'USA', 'UK', 'Brazil', 'Portugal', 'North America', 'English', 'Portuguese', 'Remote', 'LinkedIn',
  'USD', 'BRL', 'EUR', 'GBP', 'Fulltime', 'Fulltime-Contract', 'Contract', 'Stage', 'Stage 1', 'Stage 2',
  'Principal', 'Principal Engineer', 'Principal Software Engineer', 'Senior', 'Senior Software Engineer',
  'Software', 'Software Engineer', 'Engineer', 'Developer', 'DBA', 'QA', 'Product', 'HR', 'SaaS',
  'SQL', 'SQL Server', 'NoSQL', 'MongoDB', 'Redis', 'Dapper', 'Entity Framework', 'Angular', 'TypeScript',
  'GitHub', 'GitHub Copilot', 'Claude', 'Claude Code', 'AI', 'ML', 'LLM', 'LLMs', 'API', 'APIs', 'PR', 'PRs',
  'CI', 'CD', 'Azure', 'Azure DevOps', 'AWS', 'GCP', 'Docker', 'Kafka', 'RabbitMQ', 'MassTransit', 'Hangfire',
  'Playwright', 'Power BI', 'SonarQube', 'ASP', 'NET', 'Oracle', 'MySQL', 'PostgreSQL', 'DynamoDB', 'Sybase',
  'January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December',
  'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday',
]);

const ENTITY_PATTERNS = [
  /\b(?:[Tt]hrough|[Ff]or|[Aa]t|[Ww]ith|[Ff]rom|[Jj]oin(?:ing)?)[ \t]+([A-Z][A-Za-z0-9&-]+(?:[ \t]+[A-Z][A-Za-z0-9&-]+){0,2})\b/g,
  /\b([A-Z][A-Za-z0-9&-]+(?:[ \t]+[A-Z][A-Za-z0-9&-]+){0,2})[ \t]+(?:reached out|contacted|stands out|combines|teams?|connects|builds|operates|provides|develops|specializes|offers|pays|runs|delivers|supports|partners|hires|matches|aligns|fits|focuses|needs|uses|works)\b/g,
  /(?:^|\bknow[ \t]+)([A-Z][A-Za-z0-9&-]+(?:[ \t]+[A-Z][A-Za-z0-9&-]+){0,2})[ \t]+is[ \t]+(?:a|an)\b/gm,
  /\(([A-Z][A-Za-z0-9&-]+(?:[ \t]+[A-Z][A-Za-z0-9&-]+){0,2})\)/g,
];

const EDGE_STOP = /^(?:I|We|My|Our|The|A|An|And|Or|But|To|In|On|At|For|With|From|US|UK|As|Since|When|While|Because|After|Before|Although|If|This|That|These|Those)$/i;

function cleanEntityCandidate(raw) {
  const tokens = String(raw || '').trim().replace(/[.,;:!?'"()]+$/g, '').split(/[ \t]+/);
  while (tokens.length && EDGE_STOP.test(tokens[0])) tokens.shift();
  while (tokens.length && EDGE_STOP.test(tokens.at(-1))) tokens.pop();
  const value = tokens.join(' ').trim();
  if (!value || value.length < 3 || NON_TARGET_ENTITY.has(value)) return '';
  if (tokens.every(t => NON_TARGET_ENTITY.has(t))) return '';
  return value;
}

function parsePlaybookSections(playbook) {
  const sections = [];
  let current = { heading: '', lines: [], hasBody: false };
  for (const line of String(playbook || '').split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed) {
      if (current.heading && current.hasBody) {
        sections.push(current);
        current = { heading: '', lines: [], hasBody: false };
      } else {
        current.lines.push(line);
      }
      continue;
    }
    const isHeading = /^[A-Z][A-Za-z0-9 .,&/'()-]{1,79}:\s*(?!\/\/)/.test(trimmed) && !/[.!?]\s*$/.test(trimmed.split(':')[0]);
    if (isHeading) {
      if (current.heading || current.lines.length) sections.push(current);
      const inline = trimmed.slice(trimmed.indexOf(':') + 1).trim();
      current = { heading: trimmed.split(':')[0].trim(), lines: [line], hasBody: Boolean(inline) };
    } else {
      current.lines.push(line);
      current.hasBody = true;
    }
  }
  if (current.heading || current.lines.length) sections.push(current);
  return sections;
}

export function extractSectionEntities(text) {
  const found = [];
  for (const pattern of ENTITY_PATTERNS) {
    for (const match of String(text || '').matchAll(pattern)) {
      const entity = cleanEntityCandidate(match[1]);
      if (entity) found.push(entity);
    }
  }
  return [...new Set(found)];
}

/**
 * Prevents stale opportunity-bound playbook sections (compensation, recruiter/company motivation, contract terms,
 * interviewer questions) from leaking when a previously populated playbook belongs to a different opportunity than `job`.
 * Preserves reusable candidate identity, behavioral stories, and any section explicitly matching the active `job`.
 */
export function scopePlaybookToJob(playbook, job = '', resume = '') {
  const rawPlaybook = String(playbook || '');
  const activeJob = String(job || '').trim();
  if (!rawPlaybook.trim() || !activeJob) return rawPlaybook;
  const sections = parsePlaybookSections(rawPlaybook);
  const oppSections = sections.filter(s => OPPORTUNITY_BOUND_HEADINGS.has(s.heading.toLowerCase()));
  if (!oppSections.length) return rawPlaybook;
  const jobLower = activeJob.toLowerCase();
  const knownLower = `${jobLower}\n${String(resume || '').toLowerCase()}`;

  let anyForeign = false;
  let anyActiveMatch = false;
  const sectionMeta = new Map();
  for (const s of oppSections) {
    const entities = extractSectionEntities(s.lines.join('\n'));
    const hasForeign = entities.some(e => !knownLower.includes(e.toLowerCase()));
    const matchesActiveJob = entities.some(e => jobLower.includes(e.toLowerCase()));
    if (hasForeign) anyForeign = true;
    if (matchesActiveJob && !hasForeign) anyActiveMatch = true;
    sectionMeta.set(s, { hasForeign, matchesActiveJob });
  }
  if (!anyForeign) return rawPlaybook;
  return sections
    .filter(s => {
      if (!OPPORTUNITY_BOUND_HEADINGS.has(s.heading.toLowerCase())) return true;
      const meta = sectionMeta.get(s);
      if (meta?.hasForeign) return false;
      // When mixed sections exist (active opportunity + stale section), keep only sections explicitly matching activeJob.
      return anyActiveMatch && Boolean(meta?.matchesActiveJob);
    })
    .map(s => s.lines.join('\n').trim())
    .filter(Boolean)
    .join('\n\n');
}

export function factReply(params, id, titles = []) {
  const section = preparationSection(params.playbook, titles);
  const custom = section && section !== previousDefaults[id] ? section : '';
  const text = custom || (params.allowPrivateDataset === false ? '' : answers.get(id));
  return text ? reply(text, id, custom ? { provenance: 'Playbook da preparação ativa' } : {}) : null;
}

function practiceFollowUp(question) {
  const q = question.trim().replace(/^(?:(?:and|so|okay)[ ,]+)?(?:(?:can|could|would) you )?(?:please )?/i, '')
    .replace(/(?:,? please)?[.?!]?$/i, '');
  if (/^(?:(?:give|show|tell|share|provide)(?: me| us)? )?(?:an? |one )?(?:specific |concrete |real |practical )?example(?: of (?:it|that|this))?$/i.test(q)) return 'example';
  if (/^(?:what was your (?:specific |exact )?(?:role|contribution)|what did you (?:personally )?(?:do|contribute|implement))(?: in (?:that|this)(?: project)?)?$/i.test(q)) return 'role';
  if (/^what (?:was|were) the (?:result|results|outcome|(?:business )?impact)$/i.test(q)) return 'result';
  if (/^why did you choose that approach$/i.test(q)) return 'reason';
  if (/^what challenges did you face$/i.test(q)) return 'challenge';
  if (/^how did you validate the solution$/i.test(q)) return 'validation';
  if (/^what would you do differently$/i.test(q)) return 'reflection';
  return '';
}

// Reviewed technical practice prompts. Never use a definition to assert work history.
const practiceTopics = [
  ['cte_definition', /^(?:what is|explain) (?:a )?recursive (?:cte|common table expression)(?: in sql server)?$/,
    "A recursive CTE starts with a base query and keeps joining the next level until no more rows match. For example, it can follow a manager hierarchy. I'd check for cycles and set a recursion limit."],
  ['rabbitmq_definition', /^(?:what is|explain) rabbitmq$/,
    "RabbitMQ is a message broker. A producer sends a message to an exchange, which routes it to queues. A worker acknowledges the message after processing it, so it needs to handle redelivery safely."],
  ['outbox_definition', /^(?:(?:can|could) you )?(?:explain|what is) (?:the )?outbox pattern$/,
    "The outbox pattern stores a business change and a message in the same database transaction. A worker publishes the message later. It can publish twice after a crash, so the consumer should handle duplicates."],
  ['job_delivery', /^(?:what (?:if|would you do if) (?:a |the )?job (?:fails|failed) after (?:sending|uploading) (?:a |the )?file|how would you handle (?:a |an )?(?:failed sftp transfer|sftp failure))$/,
    "I'd check the transfer logs and confirm whether the partner received or processed the file. I'd compare the file ID and checksum, then retry only if it's safe. I'd record the outcome so the next run doesn't send it twice."],
  ['assembly', /^(?:how (?:would|do) you (?:fix|troubleshoot|diagnose) (?:an? )?(?:assembly loading (?:issue|error)|assembly version conflict|missing assembly)|what (?:is a binding redirect|are binding redirects))$/,
    "For .NET Framework, I'd compare the requested assembly version with the deployed files and inspect binding logs. A binding redirect can select a compatible version. I'd test that change in a clean deployment first."],
  ['winforms_ui', /^(?:how (?:would|do) you (?:modernize a winforms (?:application|app)|keep (?:a )?winforms (?:application|app|ui) responsive)|what (?:is|are) (?:winforms|windows forms))$/,
    "WinForms is a Windows desktop UI framework. I'd keep business rules outside form events, await long I/O operations without blocking the UI, and update controls on the UI thread."],
  ['release', /^how (?:do|would) you (?:manage production changes|reduce deployment risk|ensure a safe deployment|handle (?:a )?rollback|make builds reproducible)$/,
    "I'd pin the SDK and dependencies, build on a clean agent and run automated checks. I'd promote the same artifact, verify configuration and test rollback, including compatibility with database changes."],
  ['clickonce', /^(?:what is|how does) clickonce(?: work)?$/,
    "ClickOnce deploys and updates Windows desktop applications using manifests. For a failed update, I'd check the deployment URL, manifest versions, signing certificate and client logs."],
  ['soap_failure', /^how (?:do|would) you (?:troubleshoot|debug|diagnose) (?:a )?(?:failed )?soap (?:request|integration|fault|error)$/,
    "I'd check the HTTP status and SOAP fault first. Then I'd compare the request with the WSDL, including the endpoint, action, namespaces and required XML fields. I'd use a sanitized example to reproduce the failure."],
  ['lazy_loading', /^(?:what is lazy loading(?: in angular)?|how (?:do|would) you (?:configure|implement) lazy loading in angular|and the the other thing about performance is a lazy loading\. you can configure lazy loading in your routes)$/,
    "Lazy loading defers loading route code until it is needed. In Angular I can use loadComponent for a standalone component or loadChildren for child routes."],
  ['signals', /^(?:what can you tell me about|what are|explain|how do) (?:angular )?signals(?: in angular| work)?$/,
    "In Angular, a signal holds a value and tracks where it's read. I can use a writable signal for a list of jobs and a computed signal for the number of failed jobs."],
  ['angular_changes', /^(?:what (?:what )?else came with angular,? (?:sixty )?(?:sixteen|16)(?: plus|\+)?|what(?: is| was) new in angular (?:16|17|sixteen|seventeen)(?: and (?:17|seventeen))?|which is a new feature that angular has,? but [^?]{1,120}do you remember\? sixteen,? seventeen,? more or less there)$/,
    "Angular 16 introduced signals in developer preview and added takeUntilDestroyed for cleaning up subscriptions. Angular 17 introduced built-in control flow like @if and @for, and deferred views with @defer."],
  ['router', /^(?:what can you tell me about (?:the )?router module (?:from|in) angular(?:\? what can you do there)?|(?:explain|what is|how does) (?:the )?angular router(?: work)?|what is angular routing)$/,
    "The Angular router maps URLs to components. I can lazy-load a feature with loadChildren or loadComponent and use route guards to control navigation. The API still needs to check permissions."],
  ['guards', /^(?:they are the guards|(?:what are|explain) (?:angular )?(?:route )?guards(?: in angular)?)$/,
    "In Angular, route guards control navigation. For example, canActivate can redirect someone to login, and canDeactivate can warn about unsaved changes. The server must enforce access too."],
  ['jobs', /^(?:how (?:do|would) you (?:troubleshoot|debug|investigate|handle|diagnose|retry) a (?:failed |failing |stuck )?(?:scheduled |integration |background )?job(?: that (?:failed|fails|stopped running))?|what (?:would|do) you do if a (?:scheduled |integration )?job (?:fails|failed|stops running))$/,
    "I'd check the last successful run, the schedule, and the logs for the failed run. Before retrying, I'd check whether the partner already received the file. If the status is unclear, I'd reconcile it first to avoid duplicates."],
  ['duplicates', /^(?:how (?:do|would) you (?:avoid|prevent|handle) (?:duplicate (?:jobs|files|processing|submissions)|overlapping jobs|scheduling conflicts)|what is idempotency)$/,
    "I'd use a stable business key for each operation and store its status with a unique constraint. A worker must claim it before processing. After a timeout, I'd check the partner's status before sending again."],
  ['service', /^(?:how (?:do|would) you (?:troubleshoot|debug|diagnose) a windows service(?: that (?:won't start|fails to start|keeps stopping))?|what if a windows service won't start)$/,
    "I'd check the service status, Windows Event Viewer and application logs. Then I'd verify the service account, file access, configuration and dependencies against the last working deployment."],
  ['service_definition', /^(?:what (?:is a windows service|are windows services)|explain windows services)$/,
    "A Windows Service runs in the background under a service account. Windows can start it without a user signing in. A scheduler or a queue worker is a typical example."],
  ['modernization', /^(?:how (?:do|would) you (?:approach (?:legacy )?modernization|(?:modernize|migrate) (?:a |an )?(?:legacy |existing )?(?:\.?net (?:framework )?|windows )?(?:application|app|platform|system|service)(?: without (?:a full rewrite|downtime)| to modern \.?net)?)|what is your approach to legacy modernization)$/,
    "I'd map dependencies and production risks first. I'd capture current behavior with tests, move one low-risk workflow at a time, and compare results before switching traffic. I'd keep a rollback plan for each release."],
  ['sql', /^(?:how (?:do|would) you (?:troubleshoot|tune|optimize|investigate) (?:a )?(?:slow |poorly performing )?(?:sql server |sql )?(?:query|stored procedure|performance)(?: in (?:sql server|production))?|how do you approach sql server performance tuning)$/,
    "I'd check blocking and compare the slow run with a normal one in Query Store if available. I'd inspect the execution plan, row estimates and logical reads, then test a query or index change with representative data."],
  ['transfer', /^(?:(?:what is |what's )?the difference between |compare |explain )(?:ftp,? (?:ftps,? and |and )?sftp|sftp and ftps|ftps and sftp)$/,
    "FTP by itself does not encrypt the transfer. FTPS adds TLS to FTP. SFTP is a separate protocol over SSH. I'd check the protocol and how the client verifies the server's identity."],
  ['soap_contract', /^(?:what is soap|how does soap work|what is the difference between soap and rest|compare soap and rest)$/,
    "SOAP is a messaging protocol with an XML envelope and structured faults. A WSDL often describes the contract. REST is an architectural style, often using HTTP resources and JSON."],
  ['incident', /^(?:how (?:do|would) you (?:handle|manage|respond to|prioritize) (?:a )?(?:critical |major )?production (?:incident|issue|outage)s?|what would you do if production went down)$/,
    "I'd confirm the impact, tell operations what's affected and agree on the next update. I'd check recent changes and choose the safest way to restore service. Then I'd verify recovery and add a regression test or alert."],
  ['observability', /^how (?:do|would) you (?:improve|implement) (?:logging|observability|monitoring)(?: (?:for|in) (?:a )?(?:windows service|production|background jobs))?$/,
    "I'd log the run ID, step, duration and error category without recording sensitive payloads. I'd alert on missed runs, repeated failures and queue age, and link each alert to a recovery procedure."],
  ['framework', /^(?:what is|what's|explain) the difference between \.?net framework and (?:modern )?\.?net(?: core)?$/,
    ".NET Framework is Windows-specific. Modern .NET supports multiple platforms, but WinForms still requires Windows. Before migrating, I'd check the libraries, configuration, hosting and deployment process."]
];

function technicalPractice(params) {
  const q = params.question.toLowerCase().trim().replace(/^(?:okay,? |so )+/, '').replace(/[.?!]+$/, '');
  const topic = practiceTopics.find(([, pattern]) => pattern.test(q));
  if (topic && (topic[0] !== 'signals' || /\bangular\b/i.test(params.job + ' ' + q))) {
    return reply(topic[2], topic[0], { kind: 'concept', provenance: 'Technical practice' });
  }
  const last = params.history?.at(-1);
  if (/^(?:do you remember which|did they have a name|one is related to performance and the other one is related to security)$/.test(q)) {
    const router = practiceTopics.find(([id]) => id === 'router');
    if (last && last.kind !== 'guarded' && !isCrossOpportunityAntecedent(last, params) &&
        (last.answer === router[2] || last.answer === routerHints)) {
      return reply(routerHints, 'router_hints', { kind: 'concept', provenance: 'Technical practice' });
    }
    return { source: 'needs-context', intent: 'unclear', answer: 'Could you remind me which feature you mean?', allowDeepen: false };
  }
  return null;
}

const routerHints = "Lazy loading helps with performance. Route guards control navigation, while the API enforces permissions.";

// Opt-in answers from the trusted local package only. Never treat pasted job text,
// browser overrides or a similar title as a source of candidate experience.
export function opportunityReply(params, profiles = {}) {
  if (params.mode !== 'interview' || params.language !== 'en' || !params.job?.trim()) return null;
  let intent = interviewFamily(params.question);
  const angle = intent ? '' : practiceFollowUp(params.question);
  if (!intent && !angle && !params.playbook?.includes('Practice closing:')) return null;
  const normalize = value => String(value || '').replace(/\r\n/g, '\n').trim();
  const matches = Object.values(profiles).map(item => item?.profile)
    .filter(profile => normalize(profile?.job) === normalize(params.job));
  if (matches.length !== 1) return null;
  const profile = matches[0];
  if (params.resume && normalize(params.resume) !== normalize(profile.resume)) return null;
  // Profile-specific drills require a trusted section and an exact, single subject.
  const q = params.question.trim().toLowerCase().replace(/[.?!]$/, '');
  let drill;
  if (intent === 'intro' && /\b(?:walk|talk) (?:me|us) through your (?:resume|résumé|cv|career|background)$/.test(q)) {
    drill = 'previous_experience';
  } else if (!intent && !angle) {
    const employer = /^(?:(?:can|could) you )?(?:tell (?:me|us) about your (?:work|time|experience)|what did you do|what (?:was|were) your (?:role|responsibilities)|what did you work on) (?:at|with|for) ([a-z0-9]+(?: [a-z0-9]+){0,2})$/.exec(q);
    if (employer) drill = 'employer_' + employer[1].replaceAll(' ', '_');
    if (/^(?:(?:can you )?tell me about your experience with|have you (?:used|worked with)|what is your experience with|how do you use) (?:hangfire|scheduled jobs|background (?:processing|jobs))(?: in production| in your current (?:project|role))?$/.test(q)) drill = 'background_jobs';
    if (/^(?:can you give me an example of (?:legacy )?modernization|how (?:do|did) you (?:manage|reduce) (?:release|deployment) risk in your current (?:role|project)|how do you use feature flags(?: in your current (?:role|project))?)$/.test(q)) drill = 'modernization_example';
  }
  if (drill && preparationSection(profile.playbook, ['Practice ' + drill])) intent = drill;
  if (!intent && !angle) {
    if (normalize(params.playbook) !== normalize(profile.playbook)) return null;
    return technicalPractice(params);
  }
  if (intent === 'closing' && preparationSection(profile.playbook, ['Practice closing_more'])) {
    const previous = params.history?.at(-1);
    if (previous && previous.kind !== 'guarded' && interviewFamily(previous.question) === 'closing' &&
        previous.answer === preparationSection(profile.playbook, ['Practice closing']) &&
        !isCrossOpportunityAntecedent(previous, params)) intent = 'closing_more';
  }
  if (angle) {
    // Bind to the actual preceding answer, not a client-supplied label or an older story.
    const history = params.history || [];
    let start = history.length - 1;
    while (start > 0 && practiceFollowUp(history[start].question)) start--;
    const root = start >= 0 && interviewFamily(history[start].question);
    if (!root) return null;
    for (const [index, turn] of history.slice(start).entries()) {
      if (turn.kind === 'guarded' || isCrossOpportunityAntecedent(turn, params)) return null;
      const title = 'Practice ' + root + (index ? '_' + practiceFollowUp(turn.question) : '');
      const original = preparationSection(profile.playbook, [title]);
      if (!original || normalize(turn.answer) !== original) return null;
      if (params.playbook && preparationSection(params.playbook, [title]) !== original) return null;
    }
    intent = root + '_' + angle;
  }
  const heading = 'Practice ' + intent;
  const answer = preparationSection(profile.playbook, [heading]);
  if (!answer || answer.length >= 1500 || !/[.!?]$/.test(answer)) return null;
  if (params.playbook && preparationSection(params.playbook, [heading]) !== answer) return null;
  if (angle && answer === normalize(params.history.at(-1).answer)) return null;
  return reply(answer, intent, { provenance: 'Active private profile', allowDeepen: false, followUp: Boolean(angle) });
}

// Never adapt a similar STAR story into an employment overview.
export function careerOverviewReply(params, match) {
  if (params.mode !== 'interview' || params.language !== 'en' || !isCareerOverview(params.question)) return null;
  const titles = ['Professional introduction', 'Elevator pitch', 'Career journey'];
  const intro = factReply(params, 'intro', titles);
  if (intro) return { ...intro, allowDeepen: false };
  const prepared = match?.('Tell me about yourself.');
  if (prepared?.mode === 'direct' && prepared.intent === 'intro' && prepared.answer?.trim()) {
    return { ...prepared, source: 'prepared', allowDeepen: false };
  }
  // Read one explicitly labelled summary, never append adjacent jobs or contact details.
  const summary = String(params.resume || '').match(/^(?:professional summary|career summary|summary)(?:[ \t]*:[ \t]*|[ \t]*:?[ \t]*\r?\n[ \t]*)([^\r\n]{20,600})$/im)?.[1]?.trim();
  if (summary) return reply(summary, 'intro', { provenance: 'Active resume summary', allowDeepen: false });
  return missingCandidateReply();
}

const NON_TARGET_LOWER = new Set([...NON_TARGET_ENTITY].map(item => item.toLowerCase()));
const COMPANY_KNOWLEDGE_RE = /\b(?:what do you know|what have you heard|what can you tell me|tell me what you know|how familiar are you)\s+(?:about|with)\s+([^?.!]+)/i;
const GENERIC_COMPANY_REF_RE = /^(?:our|this|the)\s+(?:company|organization|firm|agency|client|team)\b|^us\b/i;

export function matchCompanyKnowledgeSection(question, playbook, job = '') {
  const m = String(question || '').match(COMPANY_KNOWLEDGE_RE);
  if (!m) return '';
  const section = preparationSection(playbook, ['About the company', 'Company knowledge', 'Company overview']);
  if (!section) return '';
  const rawTarget = m[1].trim().replace(/[?.!,;:]+$/g, '');
  if (GENERIC_COMPANY_REF_RE.test(rawTarget)) return section;
  const target = rawTarget
    .replace(/^(?:the\s+)?/i, '')
    .replace(/\b(?:company|inc|llc|ltd|corp|corporation|group|team|role|opportunity)\b/gi, '')
    .replace(/\s+/g, ' ')
    .trim();
  if (target.length < 3) return '';
  const lower = target.toLowerCase();
  if (NON_TARGET_LOWER.has(lower)) return '';
  const escaped = lower.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const wordRe = new RegExp(`\\b${escaped}\\b`, 'i');
  const hasJob = Boolean(String(job || '').trim());
  const inJob = hasJob && wordRe.test(String(job || ''));
  const inLead = wordRe.test(section.slice(0, 120));
  if (inLead && (!hasJob || inJob || wordRe.test(section))) return section;
  if (inJob && wordRe.test(section)) return section;
  return '';
}

const EXP_STOP_WORDS = new Set([
  'tell', 'me', 'about', 'walk', 'through', 'describe', 'what', 'is', 'are', 'was', 'were',
  'do', 'did', 'have', 'has', 'had', 'you', 'your', 'any', 'some', 'much', 'good', 'strong',
  'deep', 'solid', 'real', 'actual', 'hands', 'on', 'production', 'commercial', 'professional',
  'experience', 'background', 'exposure', 'knowledge', 'skills', 'skill', 'work', 'worked',
  'working', 'use', 'used', 'using', 'with', 'in', 'of', 'for', 'to', 'and', 'or', 'the',
  'a', 'an', 'please', 'can', 'could', 'would', 'how', 'comfortable', 'familiar', 'both',
  'ever', 'currently', 'previously', 'past', 'recent', 'projects', 'project', 'roles', 'role',
  'specifically', 'especially', 'mainly', 'focusing', 'focused', 'particular', 'particularly',
  'around', 'into', 'across', 'share', 'give', 'overview', 'been',
]);
const EXP_PROMPT_RE = /\b(?:(?:tell me about|walk me through|describe|what is|share)\s+your\b.{0,55}\b(?:experience|background|work)|describe\s+your\s+experience\b|how\s+have\s+you\s+worked\s+with\b)/i;
const EXP_STORY_OR_META_RE = /\b(?:time you|example of|challenge|conflict|disagree|mistake|deadline|pressure|how many years|how long|certif|salary|compensation|rate|availability|start date|notice period)\b/i;

const EXP_SYNONYM_MAP = {
  optimizing: 'optimization',
  optimize: 'optimization',
  optimized: 'optimization',
  tuning: 'optimization',
  tune: 'optimization',
  performance: 'optimization',
  queries: 'query',
  databases: 'database',
  relational: 'sql',
  'non-relational': 'nosql',
  nonrelational: 'nosql',
};

function sectionBody(section) {
  const [first, ...rest] = section.lines;
  const inline = String(first || '').split(':').slice(1).join(':').trim();
  return [inline, ...rest.map(l => l.trim())].filter(Boolean).join(' ').trim().slice(0, 1500);
}

function subjectTokens(text) {
  const normalized = String(text || '')
    .toLowerCase()
    .replace(/\bnon[- ]relational\b/g, 'non-relational');
  const raw = [...new Set(
    (normalized.match(/[a-z0-9#+.-]+/g) || [])
      .map(t => t.replace(/^[.-]+|[.-]+$/g, ''))
      .filter(t => t.length >= 2 && !EXP_STOP_WORDS.has(t))
      .map(t => EXP_SYNONYM_MAP[t] || t)
  )];
  const filtered = raw.length > 1 ? raw.filter(t => t !== 'database') : raw;
  return [...new Set(filtered)];
}

export function matchPlaybookExperienceSection(question, playbook) {
  const text = String(question || '').trim();
  if (!text || !String(playbook || '').trim()) return '';
  if (EXP_STORY_OR_META_RE.test(text)) return '';
  if (sensitiveFactTopic(text)) return '';
  const asksExp = asksPersonalExperience(text)
    || EXP_PROMPT_RE.test(text)
    || /\b(?:how comfortable are you|are you comfortable|are you familiar)\b.{0,45}\b(?:working|work|using|with)\b/i.test(text);
  if (!asksExp) return '';
  const qTokens = subjectTokens(text);
  if (!qTokens.length) return '';
  const candidates = [];
  for (const section of parsePlaybookSections(playbook)) {
    const m = section.heading.match(/^(.+?)\s+experience$/i);
    if (!m) continue;
    const topicLabel = m[1].trim();
    if (/^(?:relevant|work|overall|general|previous|prior|career|explicit)$/i.test(topicLabel)) continue;
    const topicTokens = new Set(subjectTokens(topicLabel));
    if (!topicTokens.size) continue;
    const body = sectionBody(section);
    if (!body) continue;
    candidates.push({ topicTokens, body });
  }
  let best = null;
  for (const cand of candidates) {
    if (!qTokens.every(tok => cand.topicTokens.has(tok))) continue;
    const extra = cand.topicTokens.size - qTokens.length;
    if (!best || extra < best.extra) best = { body: cand.body, extra };
  }
  if (best) return best.body;
  // Multi-topic composition: only combine up to 2 verified sections when their union covers 100% of asked subject tokens.
  if (qTokens.length >= 2 && candidates.length >= 2) {
    const picked = [];
    const covered = new Set();
    for (let step = 0; step < 2; step++) {
      let bestGain = 0;
      let bestCand = null;
      for (const cand of candidates) {
        if (picked.includes(cand)) continue;
        const gain = qTokens.filter(t => !covered.has(t) && cand.topicTokens.has(t)).length;
        if (gain > bestGain) { bestGain = gain; bestCand = cand; }
      }
      if (!bestCand || bestGain === 0) break;
      picked.push(bestCand);
      for (const t of qTokens) if (bestCand.topicTokens.has(t)) covered.add(t);
      if (covered.size === qTokens.length) break;
    }
    if (picked.length >= 2 && covered.size === qTokens.length) {
      return picked.map(c => c.body).join('\n\n');
    }
  }
  return '';
}

export { reply as preparedFactReply };

function missingStory(params, intent, titles) {
  const answer = preparationSection(params.playbook, titles);
  return answer ? reply(answer, intent, { provenance: 'Playbook da preparação ativa' })
    : { answer: storyScaffold(), source: 'needs-story', intent };
}

/** Perguntas recorrentes de preparação, resolvidas antes da busca por similaridade. */
export function preparationReply(params, { roleMotivation }) {
  if (!LEGACY_COMPATIBILITY) return null;
  if (params.mode !== 'interview' || params.language !== 'en') return null;
  const text = params.question;

  if (/\b(?:revisit|surprised you|surprised (?:by|about))\b.*\b(?:interviews?|process)\b/i.test(text)) {
    const custom = preparationSection(params.playbook, ['Interview progress', 'Interview observations']);
    return custom ? reply(custom, 'interview_progress') : {
      answer: candidateText("preparation-reply-s1"), source: 'needs-context', intent: 'interview_progress'
    };
  }
  if (/\bhow did you get where you are now\b/i.test(text)) return factReply(params, 'career_journey', ['Career journey']);
  if (/\bexperience\b.*\bqualified for this role\b/i.test(text)) {
    return reply(isQualityEngineeringJob(params.job)
      ? candidateText("preparation-reply-s2")
      : answers.get('relevant_experience'), 'relevant_experience');
  }
  if (/\bchange jobs\b/i.test(text) && /\b(?:can you start|questions)\b/i.test(text)) return {
    answer: candidateText("preparation-reply-s3"), source: 'needs-context', intent: 'multiple_topics'
  };
  if (/\b(?:did they say|do they mention|do (?:the )?interviewers complain|do they seem happy)\b/i.test(text)) {
    const custom = preparationSection(params.playbook, ['Interview observations']);
    return custom ? reply(custom, 'interview_observations') : {
      answer: candidateText("preparation-reply-s4"), source: 'needs-source', intent: 'interview_observations'
    };
  }
  if (/\b(?:self[ -]development goal|goals and motivations|(?:your|what are your)\s+(?:career|professional|long[- ]term)\s+goals?)\b/i.test(text)) {
    return factReply(params, 'professional_development_goals', ['Career goals', 'Development goals']);
  }
  if ((/\b(?:biggest|greatest|main) strengths?\b|\byour strengths?\b/i.test(text)) && !/weakness|benefit|area.{0,20}improv|working.{0,20}improv|development area/i.test(text)) {
    return factReply(params, 'strengths', ['Strengths']);
  }
  if (/\b(?:use this|specific) strength\b.*\b(?:result|achieve)|\bhow did you use this strength\b/i.test(text)) {
    return reply(answers.get('challenging_feature'), 'challenging_feature', { storyId: 'challenging_feature' });
  }
  if (/\b(?:another weakness|another development area)\b/i.test(text)) {
    return missingStory(params, 'another_development_area', ['Another development area']);
  }
  if (/\bweakness\b.*\baffected you negatively\b/i.test(text)) {
    return reply(candidateText("preparation-reply-s5") + answers.get('weaknesses'), 'weaknesses');
  }
  if (/\bwhat do you expect from a well[ -]performing employee\b/i.test(text)) {
    return suggestion(candidateText("preparation-reply-s6"), 'employee_expectations');
  }
  if (/\bwhat are they looking for\b.*\bhow do you match\b/i.test(text)) {
    if (isQualityEngineeringJob(params.job)) return reply(candidateText("preparation-reply-s7"), 'relevant_experience');
    return { answer: candidateText("preparation-reply-s8"), source: 'needs-context', intent: 'requirements_match' };
  }
  if (/\bwho would be the right fit for the role\b/i.test(text)) {
    return isQualityEngineeringJob(params.job)
      ? suggestion(candidateText("preparation-reply-s9"), 'role_requirements')
      : { answer: 'Which role requirements would you like me to discuss?', source: 'needs-context', intent: 'role_requirements' };
  }

  // A cronologia conhecida não autoriza explicar um intervalo de outra experiência.
  if (/\b(?:gap|overlap|dates|period between)\b/i.test(text)) {
    if (candidatePattern("preparation-reply-r10").test(text) && candidatePattern("preparation-reply-r11").test(text)) {
      return factReply(params, 'dates_overlap', ['Dates overlap', 'Employment dates']);
    }
    if (/\bgap\b/i.test(text) && /\b(?:cv|resume|employment|career|between)\b/i.test(text)) {
      return { answer: 'Which roles or dates would you like me to clarify?', source: 'needs-context', intent: 'employment_dates' };
    }
  }

  if (/\bwhy\b.*\b(?:looking|searching|seeking|considering|exploring|want|open to)\b.*\b(?:another|new|different|other) (?:job|role|position|opportunit(?:y|ies))\b/i.test(text)
    || /\bwhy\b.*\bconsidering (?:a )?(?:change|move)\b/i.test(text)
    || /\bwhy\b.*\b(?:leave|leaving|move|change)\b.*\bcurrent (?:job|role|position|project|company)\b/i.test(text)) {
    return factReply(params, 'why_change', ['Reason for change', 'Why change', 'Why a new opportunity']);
  }
  if (/\bwhat\b.*\b(?:looking|searching|seeking) for\b.*\b(?:next|new) (?:job|role|opportunity)\b/i.test(text)) {
    return factReply(params, 'looking_for', ['Next opportunity', 'Looking for']);
  }

  const companyKnowledge = matchCompanyKnowledgeSection(text, params.playbook, params.job);
  if (companyKnowledge) {
    return reply(companyKnowledge, 'about_company', { provenance: 'Playbook da preparação ativa' });
  }

  const playbookExperience = matchPlaybookExperienceSection(text, params.playbook);
  if (playbookExperience) {
    return reply(playbookExperience, 'experience', { provenance: 'Playbook da preparação ativa' });
  }

  const recruiterRule = TUNING.namedRecruiter;
  const recruiterMatch = Boolean(recruiterRule) && validatePattern(recruiterRule.pattern).test(text);
  const namedRecruiter = /\bwhy\b.*\bthis recruiter\b/i.test(text) || recruiterMatch;
  const companyInterest = /\bwhy (?:our|this) company\b|\bwhy (?:do|would) you (?:want|like) to (?:work|join) (?:here|with us|for us|for .+|at .+)|\bwhat interests you.*\b(?:role|company)\b/i.test(text);
  if (namedRecruiter || companyInterest) {
    const custom = preparationSection(params.playbook, namedRecruiter
      ? [...(recruiterRule?.labels || []), 'Recruiter motivation'] : ['Company motivation', 'Why this company', 'Company and role motivation']);
    if (custom) return reply(custom, 'why_company', { provenance: 'Playbook da preparação ativa' });
    if (namedRecruiter) {
      const opportunity = params.job?.trim() ? roleMotivation(params) : answers.get('looking_for');
      return reply(candidateText("preparation-reply-s12") + opportunity + candidateText("preparation-reply-s13"), 'why_company', {
        provenance: 'Vaga ativa, fatos confirmados e papel da recrutadora',
        references: recruiterMatch ? [...(recruiterRule.references || [])] : []
      });
    }
    if (/\b(?:apply|interviewing)\b/i.test(text)) return reply(roleMotivation(params), 'why_role', { provenance: 'Vaga ativa e fatos confirmados' });
    if (!params.job?.trim()) return {
      answer: candidateText("preparation-reply-s14"),
      source: 'needs-source', intent: 'why_company'
    };
    return reply(roleMotivation(params) + candidateText("preparation-reply-s15"), 'why_company', { provenance: 'Vaga ativa e fatos confirmados' });
  }

  if (/\b(?:perception|understanding|view)\b.*\b(?:changed|change|evolved)\b.*\b(?:job|role|weeks|interviews)\b/i.test(text)) {
    const custom = preparationSection(params.playbook, ['Interview progress', 'Job perception']);
    return custom ? reply(custom, 'job_perception', { provenance: 'Playbook da preparação ativa' }) : {
      answer: candidateText("preparation-reply-s16"), source: 'needs-context', intent: 'job_perception'
    };
  }
  if (/\bwhat motivates you\b.*\b(?:project|role|job)\b/i.test(text)) return reply(roleMotivation(params), 'why_role', { provenance: 'Vaga ativa e fatos confirmados' });

  if (/\b(?:uncomfortable|difficult|awkward) conversation\b.*\b(?:manager|management|boss)\b/i.test(text)) {
    return missingStory(params, 'manager_conversation_story', ['Manager conversation story']);
  }
  if (/\b(?:most difficult|hardest|most challenging) (?:work )?environment\b/i.test(text)) {
    return missingStory(params, 'difficult_environment_story', ['Difficult environment story']);
  }
  if (/\b(?:stress|stressful|pressure|deadlines?)\b/i.test(text) && /\b(?:handle|handled|deal|dealt|situation|priorit(?:y|ies)|tight|time|example)\b/i.test(text)) {
    return factReply(params, 'deadline_story', ['Stress story', 'Deadline story']);
  }
  if (/\bmost deadline[ -]oriented (?:role|job|project)\b/i.test(text)) {
    const custom = preparationSection(params.playbook, ['Deadline story']);
    return reply(custom || candidateText("preparation-reply-s17") + answers.get('deadline_story'), 'deadline_story');
  }
  if (/\b(?:on time|deadline)\b/i.test(text) && /\b(?:perfect|quality)\b/i.test(text) && /\b(?:more important|rather|prefer|or delivering)\b/i.test(text)) {
    return suggestion(candidateText("preparation-reply-s18"), 'delivery_tradeoff');
  }
  if (/\b(?:contribute|help)\b.*\b(?:revenues?|customers?)\b/i.test(text)) {
    return suggestion(candidateText("preparation-reply-s19"), 'business_contribution');
  }
  if (/\b(?:greatest|biggest|proudest) (?:professional )?(?:achievement|accomplishment)\b/i.test(text)) {
    return missingStory(params, 'achievement_story', ['Professional achievement', 'Achievement story']);
  }
  if (/\b(?:time|example)\b.*\b(?:worked|working) (?:on|in|with) a team\b/i.test(text)) {
    const custom = preparationSection(params.playbook, ['Teamwork story']);
    return reply(custom || answers.get('challenging_feature') + candidateText("preparation-reply-s20"), 'teamwork_story', { storyId: 'challenging_feature' });
  }
  if (/\b(?:describe|tell me|give)\b.*\b(?:faced a challenge|overcame a challenge|challenge at work)\b/i.test(text)
    || /\b(?:tell me about|describe)\s+(?:a|an|one)\s+(?:(?:technical|professional|work|real|recent|big|major)\s+)?challenge\b[?.!\s]*$/i.test(text)) {
    return factReply(params, 'challenging_feature', ['Challenge story', 'Difficult situation']);
  }
  if (/\bstay motivated\b.*\b(?:repetitive|long[ -]term)\b/i.test(text)) {
    return suggestion(candidateText("preparation-reply-s21"), 'long_term_motivation');
  }

  // Semantic family fallbacks backed by classifyQuestion(): resolve unseen paraphrases of intro/background
  // and opportunity/company motivation from the active verified playbook instead of accumulating exact-match aliases.
  const semanticIntent = classifyQuestion(text);
  if (semanticIntent === 'intro' && !/\bwhat have you studied\b/i.test(text)) {
    if (/\bhow did you get (?:into|started in|where you are)\b|\bcareer (?:so far|journey|trajectory)\b/i.test(text)) {
      return factReply(params, 'career_journey', ['Career journey', 'Professional introduction', 'Elevator pitch']);
    }
    return factReply(params, 'intro', ['Professional introduction', 'Elevator pitch']);
  }
  if (semanticIntent === 'motivation'
    && !/\b(?:why should (?:we|i) hire|why hire|what (?:can|do) you (?:bring|offer)|why (?:did|have|would) (?:you|he|she|they|we) (?:choose|leave|left)|(?:leave|leaving|left|depart(?:ed|ing)?)\b.{0,40}\b(?:previous|last|former|prior|past|current)\s+(?:position|role|job|company|employer|project)|considering (?:a )?change|looking for (?:a )?new)\b/i.test(text)) {
    const companyFocused = /\b(?:this|our|the)\s+(?:company|team|organization)\b|\b(?:work|join)\s+(?:here|us|with us|for us)\b/i.test(text);
    if (companyFocused) {
      const companyCustom = preparationSection(params.playbook, ['Company motivation', 'Why this company', 'Target role motivation', 'Company and role motivation']);
      if (companyCustom) return reply(companyCustom, 'why_company', { provenance: 'Playbook da preparação ativa' });
    }
    const roleCustom = preparationSection(params.playbook, ['Target role motivation', 'Role motivation', 'Why this role', 'Company and role motivation']);
    if (roleCustom) return reply(roleCustom, 'why_role', { provenance: 'Playbook da preparação ativa' });
    // When an active opportunity job description is configured (and not the dedicated QE preset),
    // defer to the grounded motivation pipeline so the answer reflects the active opportunity instead of a generic static pitch.
    if (String(params.job || '').trim() && !isQualityEngineeringJob(params.job)) return null;
    const fallbackMotivation = roleMotivation(params);
    if (fallbackMotivation) return reply(fallbackMotivation, companyFocused ? 'why_company' : 'why_role', { provenance: 'Vaga ativa e fatos confirmados' });
  }
  return null;
}
