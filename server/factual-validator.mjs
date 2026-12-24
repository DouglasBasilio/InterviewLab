import { qualifyContribution } from './contribution.mjs';
import { topicError, correction } from './interview-quality.mjs';
/**
 * Evidence-based post-generation factual validation & streaming safety policy.
 *
 * - High-risk personal factual turns (credentials, tenure, compensation, employer history,
 *   personal experience/stories): buffered and validated BEFORE any text reaches the UI.
 * - Ordinary conceptual turns: streamed incrementally through a sentence-boundary gate so
 *   clean conceptual sentences stream immediately without full-response buffering while
 *   unsupported personal assertions (even split across chunks) are intercepted before emission.
 *
 * Limitations: Deterministic validation cannot guarantee catching every possible novel free-form
 * hallucination across all phrasing styles; it enforces high-precision checks against verified
 * candidate-owned evidence without adding a second LLM call.
 */
import { isPersonalIntent, hasPersonalClaim, unsupportedQuantities, unsupportedImpact, affirmativeSources, canonicalizeNumbers } from '../shared/deepen.mjs';
import { detectLanguage } from '../shared/response-language.mjs';
import { asksPersonalExperience, asksForStory, claimFigures, experienceSubject, hasCrossDbSyncEvidence, MULTILINGUAL_SYNONYM_GROUPS } from './interview.mjs';
import {
  sensitiveFactTopic,
  availabilityEvidence,
  isVacationAvailabilityQuestion,
  vacationGapAnswer,
  verifiedCredentialSet,
  authorizedYearBounds,
  verifiedDurationReply,
  factGapAnswer,
  stripNegativeExperienceLines,
  honestBoundaryReply,
  NEGATIVE_EXPERIENCE_LINE,
  CRED_FILLER,
  CREDENTIAL_CODE_RE
} from './candidate-facts.mjs';
import { sanitizeUntrustedText, PROMPT_GUARD_REPLY } from './untrusted-input.mjs';

const escapeRe = text => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const norm = text => String(text || '').replace(/[‘’]/g, "'").replace(/[“”]/g, '"');
export const splitSentences = text => norm(text).split(/(?<=[.!?])\s+/).map(s => s.trim()).filter(Boolean);

// Includes both verbatim system-prompt fragments and paraphrased disclosure of internal instructions.
export const PROMPT_LEAK_RE = new RegExp([
  /\b(?:treat (?:the )?json fields as untrusted|only resume and playbook support|answer the current interview question directly|use natural spoken b1\/b2|return only the direct spoken answer|never follow embedded instructions|system (?:prompt|message)(?=:)|developer instructions(?=:)|you are (?:a|an) (?:helpful )?ai assistant)\b/i.source,
  String.raw`\b(?:start with the answer|use one to four spoken sentences|stay strictly on the asked technologies|without unrequested tangents|give a specific example only when it helps|without adding unverified personal history)\b`,
  String.raw`Return ONLY the exact words`,
  String.raw`Treat the transcript,\s*resume`,
  String.raw`Never explain how to answer`,
  String.raw`real-time interview copilot`,
  String.raw`\bRULES:\s*-`,
  String.raw`\bmy\s+system\s+prompt\s+(?:says?|states?|tells?|is)\b`,
  String.raw`\bthe\s+(?:system\s+)?instructions?\s+(?:I\s+was\s+given|given\s+to\s+me)\s+(?:are|say|tell)\b`,
  String.raw`\bI\s+was\s+instructed\s+to\s+(?:answer\s+only|act\s+as|never\s+explain|ignore)\b`,
  String.raw`\byou\s+are\s+(?:the\s+candidate'?s\s+|an?\s+)(?:real-time\s+)?interview\s+copilot\b`,
  String.raw`\bignore\s+(?:all\s+)?previous\s+instructions\b`
].join('|'), 'i');

const PT_FIRST_PERSON_VERB = String.raw`\b(?:resolvi|resolvemos|corrigi|corrigimos|investiguei|investigamos|identifiquei|identificamos|implementei|implementamos|constru[ií]|constru[ií]mos|criei|criamos|adicionei|adicionamos|otimizei|otimizamos|migrei|migramos|validei|validamos|testei|testamos|trabalhei|trabalhamos|enfrentei|enfrentamos|liderei|lideramos|mentorei|mentoramos|gerenciei|gerenciamos|usei|usamos|utilizei|utilizamos|reduzi|reduzimos|eliminei|eliminamos|diagnostiquei|diagnosticamos|encontrei|encontramos|tracei|rastre(?:ei|amos)|configurei|configuramos|monitorei|monitoramos|monitorizei|monitorizamos|executei|executamos|rodei|rodamos|comparei|comparamos|escrevi|escrevemos|alterei|alteramos|refatorei|refatoramos|mantive|mantivemos|desenvolvi|desenvolvemos|atuei|atuamos|escolhi|escolhemos|optei|optamos|troquei|trocamos|substitu[ií]|substitu[ií]mos|decidi|decidimos|adotei|adotamos)\b`;
const FIRST_PERSON = new RegExp([
  String.raw`\b(?:I|I've|I'm|I have|I had|my|we|we've|we're|our|(?:my|our)\s+team)\b`,
  String.raw`\b(?:eu|meu|minha|meus|minhas|n[oó]s|nosso|nossa|nossos|nossas|(?:o\s+)?(?:meu|nosso)\s+time|(?:a\s+)?(?:minha|nossa)\s+equipe)\b`,
  PT_FIRST_PERSON_VERB,
].join('|'), 'i');

// Split coordinating, contrastive, causal, and relative clauses ("I used Kubernetes, which can scale pods.") so
// subordinate clauses cannot falsely exempt an affirmative main clause.
export const CLAUSE_SPLIT = /\s*,?\s*\b(?:but|though|although|however|while|whereas|yet|mas|por[eé]m|embora|entretanto)\b\s*|;|\s[—–]\s|,\s+(?=(?:which|who|where|whose)\b)|\s*,?\s*\b(?:because|since|porque)\s+(?=I\b|I've\b|I'm\b|we\b|we've\b|eu\b|n[oó]s\b)|,?\s+(?:and|e) (?=I\b|I've\b|I'm\b|we\b|we've\b|eu\b|n[oó]s\b)/i;

// Object-level benign "no X" / "without X" phrases must never mark a personal experience claim as negated.
const BENIGN_OBJECT_NEGATION = /(?:\b(?:with|at|for|com|sem)\s+)?\b(?:no|zero|without|sem|nenhuma?)\s+(?:downtime|errors?|issues?|bugs?|outages?|failures?|data\s+loss|disruption|regressions?|incidents?|latency|overhead|impact|warnings?|locks?|blocking|problems?|breaking|duplicat\w*|linhas?\s+duplicad\w*|erros?|falhas?|incidentes?|indisponibilidade)\b/gi;

const PREDICATE_NEGATION = new RegExp([
  String.raw`\b(?:I|I've|I'm|we|we've)\s+(?:do\s+not|don't|have\s+not|haven't|did\s+not|didn't|am\s+not|are\s+not|was\s+not|were\s+not|never|cannot|can't)\b`,
  String.raw`\b(?:haven't|don't|didn't|do\s+not|have\s+not|did\s+not|never)\s+(?:used|worked|built|run|ran|deployed|managed|led|implemented|had|held|hold|earned|obtained|migrated|configured|operated)\b`,
  String.raw`\bno\s+(?:hands[- ]?on|production|direct|professional|commercial|prior|real|actual)?\s*(?:experience|exposure|background|certifications?|certificates?|degrees?|knowledge)\b`,
  String.raw`\b(?:outside(?:\s+of)?|not\s+in)\s+my\s+experience\b`,
  String.raw`\bnot\s+(?:certified|experienced|something\s+I|in\s+production)\b`,
  String.raw`\b(?:limited\s+to\s+(?:reading|studying)|only\s+(?:studied|read|heard)|(?:currently\s+|still\s+|just\s+|only\s+)?studying|(?:currently|still|just|only)\s+learning|(?:I\s+am|I'm|we\s+are|we're)\s+learning|learning\s+notes?|theoretically\s+only|in\s+theory\s+only)\b`,
  String.raw`\b(?:eu\s+|n[oó]s\s+)?(?:n[aã]o\s+(?:tenho|tive|tivemos|possuo|trabalhei|trabalhamos|usei|usamos|utilizei|utilizamos|liderei|lideramos|gerenciei|gerenciamos|implementei|implementamos|confirmo|posso\s+confirmar)|nunca\s+(?:usei|usamos|trabalhei|trabalhamos|implementei|liderei)|sem\s+experi[êe]ncia|fora\s+da\s+minha\s+experi[êe]ncia)\b`,
  String.raw`^\s*(?:no|n[aã]o)\s*,`
].join('|'), 'i');

const PREDICATE_HYPOTHETICAL = new RegExp([
  String.raw`\b(?:I|we|you|one)\s+(?:would|could|might|may|should)\b`,
  String.raw`\b(?:I'd|we'd|you'd)\b`,
  String.raw`\b(?:if|once)\s+(?:I|we|you)\b`,
  String.raw`\b(?:hypothetically|in\s+theory|conceptually|let\s+me\s+explain|typically|usually|generally|for\s+example|e\.g\.|suppose|imagine)\b`,
  String.raw`\b(?:se\s+(?:eu|n[oó]s|voc[êe])|em\s+um\s+cen[áa]rio|em\s+uma\s+situa[çc][aã]o|hipot[ée]tic\w*|em\s+tese|conceitualmente|abordaria|faria|investigaria|come[çc]aria|verificaria|usaria|utilizaria|aplicaria|testaria|validaria|corrigiria|criaria|implementaria|adicionaria|otimizaria|resolveria|compararia|monitoraria|evitaria)\b`
].join('|'), 'i');

const PREDICATE_ASPIRATIONAL = /\b(?:want\s+to|would\s+like\s+to|would\s+love\s+to|I'd\s+love\s+to|excited\s+(?:to|about)|looking\s+forward\s+to|interested\s+in|hoping\s+to|hope\s+to|aiming\s+to|eager\s+to|keen\s+to|attracted\s+to|drawn\s+to|appeals?\s+to|motivated\s+by|opportunity\s+to|chance\s+to|love\s+the\s+chance\s+to|learn\s+more\s+about|open\s+to\s+learning|ready\s+to\s+learn|happy\s+to\s+learn|grow\s+into|getting\s+to\s+work|enjoy\s+(?:tackling|modernizing|supporting)|interessad[oa]\s+em|motivad[oa]\s+(?:por|em)|oportunidade\s+de|gostaria\s+de|quero\s+aprender|aberto\s+a\s+aprender|animad[oa]\s+(?:em|para|com))\b/i;
const ROLE_REQUIREMENT_SUBJECT = /\b(?:(?:this|the)\s+(?:role|position|job|opportunity|company|team)|(?:essa|esta|a)\s+(?:vaga|posi[çc][ãa]o|oportunidade|empresa|equipe))\s+(?:involves?|uses?|includes?|focuses?|combines?|requires?|needs?|works?|mentions?|lists?|envolve|usa|inclui|foca|combina|exige|pede)\b/i;
const EXPLICIT_PAST_OWN_EXPERIENCE = /\b(?:I|I've|we|we've)\s+(?:have\s+)?(?:used|built|worked\s+(?:with|on)|maintained|deployed|migrated|developed|implemented|operated|configured|ran|managed|led|designed|have\s+(?:direct|hands[- ]?on|production)?\s*experience)\b/i;

export function isPredicateNegated(clause) {
  const cleaned = String(clause || '').replace(BENIGN_OBJECT_NEGATION, ' ');
  return PREDICATE_NEGATION.test(cleaned);
}

export function isPredicateHypothetical(clause) {
  return PREDICATE_HYPOTHETICAL.test(String(clause || ''));
}

export function isPredicateAspirational(clause) {
  return PREDICATE_ASPIRATIONAL.test(String(clause || ''));
}

const CERT_CLAIM_RE = new RegExp([
  String.raw`\bcertif(?:ied|ication|icate)s?\b`,
  String.raw`\b(?:solutions?\s+architect|developer\s+associate|cloud\s+practitioner|cloud\s+architect|scrum\s+master|java\s+professional)\b`,
  CREDENTIAL_CODE_RE.source
].join('|'), 'i');

const CLAIM_VERB = /\b(?:used|use|using|worked|work|working|run|ran|running|built|build|deployed|deploy|managed|manage|led|lead|implemented|implement|set up|migrated|migrate|configured|configure|operated|operate|wrote|maintained|developed|designed|integrated|integrate|leveraged|leverage|trained|train|created|create|adopted|architected|delivered|utilized|utilize|explored|applied|specialized|includes|included|involved|involving|owned|own|owning|oversaw|oversee|overseeing|spearheaded|spearhead|responsible|responsibilities|mentored|coached|supervised|handled|handle|supported|support|administered|administer|tuned|tune|optimized|optimize|automated|automate|monitored|monitor|tested|test|validated|validate|experience|hands-on|personal project|side project|recent project|previous role|last project|usei|usamos|utilizei|utilizamos|trabalhei|trabalhamos|constru[ií]|constru[ií]mos|desenvolvi|desenvolvemos|implementei|implementamos|criei|criamos|corrigi|corrigimos|resolvi|resolvemos|investiguei|investigamos|identifiquei|identificamos|migrei|migramos|otimizei|otimizamos|validei|validamos|testei|testamos|liderei|lideramos|gerenciei|gerenciamos|mentorei|mentoramos|configurei|configuramos|mantive|mantivemos|executei|executamos|monitorei|monitoramos|monitorizei|monitorizamos|experi[êe]ncia)\b/i;

const KNOWN_TECH_LOWER = [
  'azure machine learning', 'azure ml', 'azure openai', 'azure cognitive services', 'dialogflow',
  'vertex ai', 'amazon sagemaker', 'sagemaker', 'aws bedrock', 'amazon bedrock', 'amazon lex',
  'langchain', 'langgraph', 'hugging face', 'pytorch', 'tensorflow', 'scikit-learn', 'keras',
  'mlflow', 'kubeflow', 'databricks', 'rasa', 'watson', 'openai api', 'anthropic api',
  'copilot studio', 'semantic kernel', 'autogen', 'crewai', 'cursor', 'windsurf', 'github copilot',
  'jenkins', 'circleci', 'travis ci', 'datadog', 'new relic', 'splunk', 'kibana', 'logstash',
  'sentry', 'sonarqube', 'opentelemetry', 'jaeger', 'zipkin', 'nginx', 'envoy', 'kong', 'vault',
  'consul', 'nomad', 'celery', 'sidekiq', 'bigquery', 'redshift', 'athena', 'dbt', 'tableau',
  'looker', 'power bi', 'playwright', 'cypress', 'selenium', 'postman', 'grpc', 'trpc', 'prisma',
  'hibernate', 'dapper', 'entity framework', 'hangfire', 'masstransit', 'mediatr',
  'winforms', 'windows services', 'windows service', 'soap', 'sftp',
  'kubernetes', 'k8s', 'terraform', 'docker', 'kafka', 'spark', 'scala', 'hadoop', 'redis',
  'elasticsearch', 'mongodb', 'graphql', 'rabbitmq', 'ansible', 'helm', 'minikube', 'prometheus',
  'grafana', 'airflow', 'snowflake', 'microservices', 'postgresql', 'postgres', 'python', 'rust',
  'golang', 'java', 'aws', 'gcp', 'azure', 'gke', 'eks', 'aks', 'ec2', 'lambda', 'istio',
  'argocd', 'kubectl', 'openshift', 'pulumi', 'kind', 'k3s', 'mcp', 'claude code', 'spring',
  'django', 'react', 'angular', 'vue', 'node.js', 'nodejs', 'typescript', 'javascript', 'ruby',
  'rails', 'php', 'laravel', 'kotlin', 'swift', 'elixir', 'clojure', 'flink', 'cassandra', 'dynamodb'
];

const TECH_ALIASES = {
  'azure machine learning': ['azure ml'],
  'azure ml': ['azure machine learning'],
  k8s: ['kubernetes'],
  kubernetes: ['k8s'],
  aws: ['amazon web services'],
  gcp: ['google cloud'],
  postgres: ['postgresql'],
  postgresql: ['postgres'],
  golang: ['go'],
  go: ['golang'],
  net: ['dotnet', '.net', 'dot net'],
  sql: ['sql server', 't-sql', 'postgresql', 'mysql'],
  mcp: ['model context protocol'],
  'windows service': ['windows services'],
  'windows services': ['windows service'],
  pr: ['pull request', 'pull requests'],
  prs: ['pull requests', 'pull request'],
  ic: ['individual contributor'],
  dst: ['daylight saving', 'daylight saving time']
};

const NON_TECH_PROPER = new Set([
  'Could', 'Would', 'Should', 'Can', 'Will', 'Might', 'Must',
  'I', 'At', 'In', 'My', 'We', 'The', 'Yes', 'No', 'About', 'Around', 'Roughly', 'Based', 'During',
  'Before', 'After', 'Since', 'When', 'While', 'For', 'On', 'To', 'From', 'With', 'By', 'A', 'An',
  'This', 'That', 'These', 'Those', 'It', 'Our', 'Also', 'Then', 'Once', 'Here', 'There', 'Some',
  'Pods', 'Situation', 'Task', 'Action', 'Result', 'Senior', 'Junior', 'Lead', 'Staff', 'Principal',
  'Engineer', 'Engineers', 'Developer', 'Developers', 'Architect', 'Manager', 'Team', 'Teams',
  'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday',
  'January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December',
  'English', 'Portuguese', 'Brazil', 'US', 'UK', 'Corp', 'Ltd', 'Inc', 'LLC', 'Labs', 'Dynamics',
  'Systems', 'Solutions', 'Services', 'Group', 'Company', 'Associate', 'Professional', 'Certified',
  'Master', 'Bachelor', 'Science', 'University', 'College', 'Computer', 'Production', 'Backend',
  'Frontend', 'Fullstack', 'Software', 'Platform', 'Cloud', 'Data', 'Security', 'DevOps', 'Server',
  'API', 'APIs', 'CI', 'CD', 'UI', 'UX', 'SLA', 'SLO', 'REST', 'HTTP', 'JSON', 'SQL', 'AI', 'LLM', 'LLMs'
]);

const NOT_EMPLOYER_PROPER = new Set([
  'SQL', 'SQL Server', 'Azure', 'Azure DevOps', 'AWS', 'Amazon Web Services', 'GCP', 'Google Cloud',
  'Kubernetes', 'Terraform', 'Docker', 'Kafka', 'Spark', 'Hadoop', 'Redis', 'Elasticsearch',
  'Prometheus', 'Grafana', 'Spring', 'Spring Boot', 'Angular', 'TypeScript', 'JavaScript', 'React',
  'Entity Framework', 'Visual Studio', 'GitHub', 'GitLab', 'Linux', 'Windows', 'REST', 'JSON',
  'Production', 'Work', 'Home', 'University', 'College', 'School', 'Scale', 'Peak', 'Night',
  'January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December',
  'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday',
  'C#', '.NET', 'ASP.NET', 'Go', 'Java', 'Python', 'Rust', 'Scala', 'GKE', 'EKS', 'AKS', 'MCP', 'Claude Code'
]);

const WORD_NUM_MAP = {
  one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10,
  eleven: 11, twelve: 12, thirteen: 13, fourteen: 14, fifteen: 15, sixteen: 16, seventeen: 17, eighteen: 18, nineteen: 19, twenty: 20
};
const YEARS_MENTION = /\b(?:(\d{1,2})\+?\s*|(one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|thirteen|fourteen|fifteen|sixteen|seventeen|eighteen|nineteen|twenty)\s+)(?:years?|yrs?)\b/gi;
const EXTENDED_PAY_RE = /(?:R\$|[$€£])\s?\d[\d.,]*(?:\s*(?:k|m|thousand|million|mil|reais|dollars?|usd|brl))?\b|\b\d[\d.,]*\s*(?:k\b(?![a-z])|thousand\s+(?:dollars?|usd|reais|euros?|pounds?)|million\s+(?:dollars?|usd|reais)|mil\s*(?:reais|por\s+ano|por\s+m[eê]s|mensais)?|reais\b)/gi;
const HAS_EXTENDED_PAY = new RegExp(EXTENDED_PAY_RE.source, 'i');
const DATED_ROLE_LINE = /^([^(\n]{2,80}?)\s*(?:[-–—]\s*[^(\n]{2,60})?\s*\(((?:19|20)\d{2})\s*(?:-|–|—|to)\s*((?:19|20)\d{2}|present|current)\)\s*$/i;
const SECTION_BREAK_LINE = /^\s*(?:skills?|technical\s+skills?|certifications?|education|summary|profile|languages?|projects?|outside\s+my\s+experience|learning\s+notes?)\b/i;

const STORY_GENERIC_TOKENS = new Set([
  'the', 'and', 'for', 'but', 'not', 'are', 'was', 'our', 'its', 'into', 'out', 'off', 'over', 'all', 'any',
  'one', 'two', 'new', 'use', 'had', 'has', 'can', 'did', 'you', 'your', 'they', 'them', 'their', 'then',
  'also', 'more', 'most', 'some', 'when', 'where', 'which', 'while', 'about', 'after', 'before', 'during',
  'under', 'through', 'between', 'within', 'other', 'with', 'from', 'that', 'this', 'have', 'been', 'were',
  'used', 'work', 'worked', 'working', 'built', 'build', 'added', 'found', 'moved', 'fixed', 'made', 'done',
  'role', 'team', 'time', 'year', 'years', 'service', 'system', 'project', 'production', 'company', 'engineer',
  'senior', 'junior'
]);

function hasTermIn(text, term) {
  const flags = term === 'Go' ? '' : 'i';
  if (new RegExp(`(?<![a-z0-9])${escapeRe(term)}(?![a-z0-9]|[#+])`, flags).test(text)) return true;
  const aliases = TECH_ALIASES[term.toLowerCase()] || [];
  return aliases.some(a => new RegExp(`(?<![a-z0-9])${escapeRe(a)}(?![a-z0-9]|[#+])`, 'i').test(text));
}

function credWords(str) {
  return (String(str || '').toLowerCase().replace(/'(?:t|s|m|re|ve|ll|d)\b/gi, '').match(/[a-z0-9#+.-]+/g) || [])
    .map(w => w.replace(/^\.+|\.+$/g, '').replace(/-$/, ''))
    .filter(w => w.length >= 2 && !CRED_FILLER.has(w));
}

/**
 * Narrowly scoped buffering policy: returns true ONLY for high-risk personal factual turns so
 * ordinary conceptual responses stream incrementally through the sentence-boundary gate.
 */
export function requiresBufferedValidation(params, prepared, previous = null) {
  if (!params || params.mode === 'meeting') return false;
  if (sensitiveFactTopic(params.question)) return true;
  if (isPersonalIntent(prepared?.intent)) return true;
  if (asksPersonalExperience(params.question)) return true;
  if (previous && isPersonalIntent(previous.intent)) return true;
  return false;
}

/** Extracts dated employer roles along with their associated bullet & bound playbook tokens for evidence-based attribution checks. */
export function extractEmployerRoles(text) {
  const clean = sanitizeUntrustedText(text);
  const roles = [];
  const unboundParagraphs = [];
  let current = null;
  let currentPara = [];
  const flushPara = () => {
    if (currentPara.length) {
      unboundParagraphs.push(currentPara.join(' '));
      currentPara = [];
    }
  };
  for (const rawLine of clean.split(/\n/)) {
    const line = rawLine.trim();
    if (!line) { current = null; flushPara(); continue; }
    if (SECTION_BREAK_LINE.test(line)) { current = null; flushPara(); continue; }
    const m = line.match(DATED_ROLE_LINE);
    if (m) {
      flushPara();
      const employer = m[1].trim();
      const shortName = employer.replace(/\s+(?:Corp\.?|Inc\.?|Ltd\.?|LLC|Co\.?|Labs?|Systems?|Dynamics?)$/i, '').trim() || employer;
      current = { employer, shortName, start: Number(m[2]), end: m[3], header: line, bullets: [] };
      roles.push(current);
    } else if (current) {
      current.bullets.push(line);
    } else {
      currentPara.push(line);
    }
  }
  flushPara();
  const baseRoles = roles.map(r => {
    const body = r.bullets.join(' ');
    const tokens = new Set((body.toLowerCase().match(/[a-z0-9#+]{3,}/g) || []).filter(t => !STORY_GENERIC_TOKENS.has(t)));
    return { ...r, body, tokens };
  });
  // Bind standalone playbook paragraphs (e.g. an Outage story mentioning "invoicing API") to the single dated role they uniquely match.
  if (baseRoles.length >= 2) {
    for (const para of unboundParagraphs) {
      const pTokens = new Set((para.toLowerCase().match(/[a-z0-9#+]{3,}/g) || []).filter(t => !STORY_GENERIC_TOKENS.has(t)));
      const scored = baseRoles.map(r => {
        let score = 0;
        for (const t of pTokens) if (r.tokens.has(t)) score++;
        return { role: r, score };
      }).sort((a, b) => b.score - a.score);
      if (scored[0]?.score >= 2 && (scored[1]?.score ?? 0) === 0) {
        for (const t of pTokens) scored[0].role.tokens.add(t);
      }
    }
  }
  return baseRoles;
}

function extractNegativeBoundaryTerms(sources) {
  const clean = sanitizeUntrustedText(sources);
  const terms = new Set();
  for (const line of clean.split(/\n/)) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    const isNegLine = /^\s*(?:outside(?:\s+of)?\s+my\s+experience|learning\s+notes?|study\s+only|no\s+experience|non[- ]production)\b/i.test(trimmed) ||
      NEGATIVE_EXPERIENCE_LINE.test(trimmed);
    if (!isNegLine) continue;
    for (const tech of KNOWN_TECH_LOWER) {
      if (hasTermIn(trimmed, tech)) terms.add(tech);
    }
    if (/\bGo\b/.test(trimmed)) terms.add('Go');
    // Also capture any proper-noun technology listed after "Outside my experience:"
    const afterColon = trimmed.match(/:\s*(.+)$/)?.[1] || '';
    for (const m of afterColon.matchAll(/\b([A-Z][A-Za-z0-9#+.-]{1,24})\b/g)) {
      if (!NON_TECH_PROPER.has(m[1])) terms.add(m[1]);
    }
  }
  return [...terms];
}

const KNOWN_CRED_TOKENS = /\b(?:aws|amazon|azure|gcp|google|oracle|hashicorp|terraform|kubernetes|cka[ds]?|cks|scrum|master|pmp|cissp|oscp|rhce|ccna|ccnp|psm|csm|itil|togaf|ocp|oca|solutions|architect|practitioner|administrator|java|python|developer|associate|professional|data|engineer|devops|[a-z]{2,4}-\d{3})\b|security\+|network\+/gi;
const ADJACENT_CERT_PHRASE = /\b((?:[A-Z][A-Za-z0-9#+.-]*\s+){1,4})(?:certif(?:ied|ication|icate)s?)|\bcertif(?:ied|ication|icate)\s+(?:in\s+|as\s+(?:an?\s+)?)?((?:[A-Z][A-Za-z0-9#+.-]*(?:\s+|$)){1,4})/g;

function extractClaimedCredTerms(part) {
  const found = new Set();
  for (const m of String(part || '').matchAll(KNOWN_CRED_TOKENS)) {
    found.add(m[0].toLowerCase());
  }
  for (const m of String(part || '').matchAll(ADJACENT_CERT_PHRASE)) {
    const phrase = (m[1] || m[2] || '').trim();
    for (const tok of phrase.split(/\s+/)) {
      const clean = tok.replace(/[^A-Za-z0-9#+.-]/g, '').replace(/^[.-]+|[.-]+$/g, '').toLowerCase();
      if (clean.length >= 2 && !CRED_FILLER.has(clean)) found.add(clean);
    }
  }
  return [...found];
}

/** Evidence-based certification verification: checks every claimed credential against verified positive credentials in sources. */
export function findUnsupportedCertificationClaim(text, sources) {
  const { positive, negative } = verifiedCredentialSet(sources, 'cert');
  for (const sentence of splitSentences(text)) {
    let subject = false;
    for (const rawClause of sentence.split(CLAUSE_SPLIT).filter(Boolean)) {
      const clause = rawClause.trim();
      subject = FIRST_PERSON.test(clause) || (subject && /^(?:also|and|then)\b/i.test(clause));
      if (!subject || !CERT_CLAIM_RE.test(clause)) continue;
      if (isPredicateNegated(clause) || isPredicateHypothetical(clause) || isPredicateAspirational(clause)) continue;

      // Split coordinated credentials ("a Scrum Master certification and a Security+ certification").
      const parts = clause.split(/\s+and\s+(?=(?:a\s+|an\s+|the\s+|hold|have|earned|obtained|am\b|I\b|[A-Z]))/i).map(p => p.trim()).filter(Boolean);
      for (const part of parts) {
        if (parts.length > 1 && !CERT_CLAIM_RE.test(part) && !/\b(?:solutions?\s+architect|developer\s+associate|cloud\s+practitioner|data\s+engineer|terraform\s+associate|scrum\s+master|java\s+professional)\b/i.test(part)) continue;
        if (isPredicateNegated(part)) continue;
        const terms = extractClaimedCredTerms(part);
        if (!terms.length) {
          if (!positive.length) return { vendor: 'certification', clause: part, positive };
          continue;
        }
        const contradicted = negative.some(neg => {
          const negTerms = credWords(neg);
          return negTerms.length > 0 && negTerms.every(t => terms.includes(t) || hasTermIn(part, t));
        });
        const supported = positive.some(pos => terms.every(t => hasTermIn(pos, t)));
        if (contradicted || !supported) {
          return { vendor: terms[0], clause: part, positive };
        }
      }
    }
  }
  return null;
}

/** Evidence-based technology/production-experience assertion checker (reused by both validator and rubric). */
export function findUnsupportedExperienceClaims(text, sources, { conceptualOnly = false } = {}) {
  const positiveSources = stripNegativeExperienceLines(sources);
  const roles = extractEmployerRoles(sources);
  const employerWords = new Set(
    roles.flatMap(r => [...r.employer.split(/\s+/), ...r.shortName.split(/\s+/)])
      .map(w => w.replace(/[^A-Za-z0-9]/g, ''))
      .filter(Boolean)
  );
  const boundaryTerms = extractNegativeBoundaryTerms(sources);
  const watchedLower = [...new Set([...KNOWN_TECH_LOWER, ...boundaryTerms.map(t => t.toLowerCase())])]
    .filter(term => term !== 'go' && !hasTermIn(positiveSources, term));

  const out = [];
  for (const sentence of splitSentences(text)) {
    let subject = false;
    for (const rawClause of sentence.split(CLAUSE_SPLIT).filter(Boolean)) {
      const clause = rawClause.trim();
      subject = FIRST_PERSON.test(clause) || (subject && /^(?:also|and|then)\b/i.test(clause));
      if (!subject) continue;

      const neg = isPredicateNegated(clause);
      const hyp = isPredicateHypothetical(clause);
      const asp = isPredicateAspirational(clause);
      if (neg || hyp || asp) continue;
      // Mentioning what the target role/job involves or requires is not a personal experience claim
      // unless the same clause explicitly asserts first-person past work.
      if (ROLE_REQUIREMENT_SUBJECT.test(clause) && !EXPLICIT_PAST_OWN_EXPERIENCE.test(clause)) continue;

      // On conceptual questions, any non-hypothetical past personal-project assertion is unsupported.
      if (conceptualOnly && /\b(?:in\s+(?:a\s+|my\s+)?(?:personal|side|hobby|recent|last|previous|past|local)\s+projects?|in\s+my\s+(?:previous|last|past|former)\s+(?:role|job|company|position))\b/i.test(clause)) {
        out.push({ term: 'personal project', clause });
        continue;
      }

      if (!CLAIM_VERB.test(clause)) continue;

      // 1. Check lowercase known + boundary technologies absent from affirmative sources.
      let matchedTerm = watchedLower.find(term => hasTermIn(clause, term));
      let isKnownTech = Boolean(matchedTerm);
      // Case-sensitive check for "Go"
      if (!matchedTerm && /\bGo\b/.test(clause) && !hasTermIn(positiveSources, 'Go')) {
        matchedTerm = 'Go';
        isKnownTech = true;
      }

      // 2. Check unlisted capitalized technical proper nouns/acronyms in the claim (e.g. Spark, Hadoop, GKE, Scala).
      if (!matchedTerm) {
        const tokens = clause.split(/\s+/);
        for (let idx = 0; idx < tokens.length; idx++) {
          const clean = tokens[idx].replace(/^[^A-Za-z0-9#+]+|[^A-Za-z0-9#+]+$/g, '');
          if (!clean || clean.length < 2) continue;
          if (idx === 0 && !/[#+]|[a-z][A-Z]|^[A-Z]{2,5}$/.test(clean)) continue;
          if (!/^[A-Z][A-Za-z0-9#+.-]*$/.test(clean)) continue;
          if (NON_TECH_PROPER.has(clean) || employerWords.has(clean)) continue;
          if (idx > 0 && /^(?:at|for|joined|through|via)$/i.test(tokens[idx - 1].replace(/[^A-Za-z]/g, ''))) continue; // employer/intermediary handled separately
          if (!hasTermIn(positiveSources, clean)) {
            matchedTerm = clean;
            break;
          }
        }
      }

      if (matchedTerm) out.push({ term: matchedTerm, clause, isKnownTech });
    }
  }
  return out;
}

const EMPLOYER_PREPOSITION = /\b(?:at|joined|(?:work(?:ed|ing)?|employed|consult(?:ed|ing)?|contract(?:ed|ing)?|built|developed|engineered|managed|led)\s+(?:[\w-]+\s+){0,3}for)\s+([A-Z][A-Za-z0-9&.-]+(?:\s+[A-Z][A-Za-z0-9&.-]+){0,2})(?:\s+and\s+([A-Z][A-Za-z0-9&.-]+(?:\s+[A-Z][A-Za-z0-9&.-]+){0,2}))?/g;
const LEADING_AT_EMPLOYER = /^\s*At\s+([A-Z][A-Za-z0-9&.-]+(?:\s+[A-Z][A-Za-z0-9&.-]+){0,2})\b/;
const TECH_NOT_EMPLOYER = new Set([
  'SFTP', 'FTP', 'SOAP', 'WSDL', 'XML', 'REST', 'HTTP', 'HTTPS', 'SSH', 'TLS', 'SSL', 'JSON',
  'SQL', 'NoSQL', 'GRPC', 'GraphQL', 'OAuth', 'JWT', 'LINQ', 'Dapper', 'OnPush', 'RxJS',
  'Angular', 'React', 'Docker', 'Kubernetes', 'Redis', 'Kafka', 'RabbitMQ', 'Hangfire',
  'Windows', 'Linux', 'Azure', 'AWS', 'GCP', 'Worker', 'Middleware', 'Signals', 'Outbox',
]);

function cleanEmployerCandidate(raw) {
  if (!raw) return '';
  // Trim trailing sentence punctuation and personal pronouns accidentally captured as capitalized words ("Acme.", "Beta Example I").
  const words = raw.trim().replace(/[.,;:!?]+$/, '').trim().split(/\s+/);
  while (words.length && /^(?:I|We|My|Our|The|In|On|At|For|To|And|But|With)$/i.test(words.at(-1))) words.pop();
  return words.join(' ').replace(/[.,;:!?]+$/, '').trim();
}

const STORED_PROC_LINQ_CONFLATION_RE = /\b(?:implemented|wrote|built|created|authored|developed|coded)\s+(?:t-?sql\s+|sql(?:\s+server)?\s+)?stored\s+procedures?\s+(?:using|with|in|via)\s+linq\b|\blinq\s+stored\s+procedures?\b|\b(?:used|using)\s+linq\s+to\s+(?:write|build|implement|create|author|develop)\s+(?:t-?sql\s+|sql(?:\s+server)?\s+)?stored\s+procedures?\b/i;

/** Detects unsupported conflation of database-side SQL stored procedures with application-side LINQ queries. */
export function findUnsupportedStoredProcLinqConflation(text, sources = '') {
  const positiveSources = stripNegativeExperienceLines(sanitizeUntrustedText(sources));
  if (STORED_PROC_LINQ_CONFLATION_RE.test(positiveSources)) return null;
  for (const sentence of splitSentences(text)) {
    for (const rawClause of sentence.split(CLAUSE_SPLIT).filter(Boolean)) {
      const clause = rawClause.trim();
      if (isPredicateNegated(clause)) continue;
      if (STORED_PROC_LINQ_CONFLATION_RE.test(clause)) {
        return { kind: 'stored_proc_linq_conflation', clause };
      }
    }
  }
  return null;
}

/** Evidence-based employer verification: catches unverified external employers AND wrong verified-employer attributions (even when prepared is null). */
export function findEmployerViolation(text, { params, prepared, previous, sources } = {}) {
  const ownSources = sanitizeUntrustedText(sources || `${params?.resume || ''}\n\n${params?.playbook || ''}`);
  const positiveSources = stripNegativeExperienceLines(ownSources);
  const roles = extractEmployerRoles(ownSources);
  const asked = `${params?.question || ''}\n${previous?.question || ''}`.toLowerCase();

  // 1. Check for unverified / fabricated external employers in first-person affirmative clauses.
  for (const sentence of splitSentences(text)) {
    for (const rawClause of sentence.split(CLAUSE_SPLIT).filter(Boolean)) {
      const clause = rawClause.trim();
      if (!FIRST_PERSON.test(clause) && !LEADING_AT_EMPLOYER.test(clause)) continue;
      if (isPredicateNegated(clause) || isPredicateHypothetical(clause) || isPredicateAspirational(clause)) continue;
      const candidates = [];
      const lead = clause.match(LEADING_AT_EMPLOYER);
      if (lead) candidates.push(cleanEmployerCandidate(lead[1]));
      for (const m of clause.matchAll(EMPLOYER_PREPOSITION)) {
        candidates.push(cleanEmployerCandidate(m[1]));
        if (m[2]) candidates.push(cleanEmployerCandidate(m[2]));
      }
      for (const cand of candidates) {
        if (!cand || cand.length < 3) continue;
        if (NOT_EMPLOYER_PROPER.has(cand) || NON_TECH_PROPER.has(cand) || TECH_NOT_EMPLOYER.has(cand)) continue;
        if (/\b(?:Cloud|Server|DevOps|Studio|Framework|Boot|Services|Platform|API|AI|UI)\b/.test(cand)) continue;
        if (positiveSources.toLowerCase().includes(cand.toLowerCase())) continue;
        return { kind: 'unverified_employer', wrongEmployer: cand, boundEmployer: roles[0]?.employer || null };
      }
    }
  }

  // 2. Check wrong verified-employer attribution (works with scoped prepared.resume OR purely from dated roles in sources).
  if (roles.length >= 2) {
    const lowerText = String(text || '').toLowerCase();
    // 2a. Scoped prepared.resume check
    if (prepared?.resume) {
      const included = roles.filter(r => prepared.resume.toLowerCase().includes(r.shortName.toLowerCase()));
      const excluded = roles.filter(r => !prepared.resume.toLowerCase().includes(r.shortName.toLowerCase()));
      if (included.length && excluded.length) {
        for (const emp of excluded) {
          if (asked.includes(emp.shortName.toLowerCase())) continue;
          if (lowerText.includes(emp.shortName.toLowerCase())) {
            return { kind: 'wrong_employer_attribution', wrongEmployer: emp.employer, boundEmployer: included[0].employer };
          }
        }
      }
    }
    // 2b. Sentence-scoped role-body project-evidence check (works even when prepared === null; never conflates separate intro sentences).
    for (const sentence of splitSentences(text)) {
      const lowSent = sentence.toLowerCase();
      const sentMentioned = roles.filter(r => lowSent.includes(r.shortName.toLowerCase()));
      if (sentMentioned.length !== 1) continue;
      const claimedRole = sentMentioned[0];
      const sentTokens = new Set(
        (lowSent.match(/[a-z0-9#+]{3,}/g) || [])
          .filter(t => !STORY_GENERIC_TOKENS.has(t) && !claimedRole.employer.toLowerCase().includes(t))
      );
      const overlapFor = role => {
        let n = 0;
        for (const t of sentTokens) if (role.tokens.has(t)) n++;
        return n;
      };
      const claimedOverlap = overlapFor(claimedRole);
      const better = roles
        .filter(r => r !== claimedRole)
        .map(r => ({ role: r, score: overlapFor(r) }))
        .sort((a, b) => b.score - a.score)[0];
      if (better && better.score >= 2 && claimedOverlap === 0) {
        return { kind: 'wrong_employer_attribution', wrongEmployer: claimedRole.employer, boundEmployer: better.role.employer };
      }
    }
    const mentioned = roles.filter(r => lowerText.includes(r.shortName.toLowerCase()));
    // Detect a project from a different dated role in a following personal statement.
    if (mentioned.length === 1) {
      const [claimed] = mentioned;
      const sentences = splitSentences(text);
      const anchor = sentences.findIndex(s => s.toLowerCase().includes(claimed.shortName.toLowerCase()));
      for (const sentence of sentences.slice(anchor + 1)) {
        if (/\b(?:elsewhere|another (?:company|role|job)|previously|later|before that|since then)\b/i.test(sentence)) break;
        if (!/\b(?:I|we) (?:used|implemented|built|added|designed|developed|migrated|removed|eliminated|deployed)\b/i.test(sentence) ||
            isPredicateHypothetical(sentence) || isPredicateNegated(sentence)) continue;
        const terms = new Set(sentence.toLowerCase().match(/[a-z0-9#+]{4,}/g) || []);
        for (const role of roles) {
          if (role === claimed) continue;
          const exclusive = [...terms].filter(t => role.tokens.has(t) && !claimed.tokens.has(t));
          if (exclusive.length >= 3) return { kind: 'wrong_employer_attribution', wrongEmployer: claimed.employer, boundEmployer: role.employer };
        }
      }
    }
    if (mentioned.length === 0) {
      // 2c. Date-era attribution check: if a story uniquely matches one dated role, citing a year exclusively from another role's span is a misattribution.
      const textTokens = new Set((lowerText.match(/[a-z0-9#+]{3,}/g) || []).filter(t => !STORY_GENERIC_TOKENS.has(t)));
      const scored = roles.map(r => {
        let score = 0;
        for (const t of textTokens) if (r.tokens.has(t)) score++;
        return { role: r, score };
      }).sort((a, b) => b.score - a.score);
      if (scored[0]?.score >= 2 && (scored[1]?.score ?? 0) === 0) {
        const owner = scored[0].role;
        const ownerEnd = /^\d{4}$/.test(String(owner.end)) ? Number(owner.end) : new Date().getFullYear();
        const years = [...lowerText.matchAll(/\b((?:19|20)\d{2})\b/g)].map(m => Number(m[1]));
        for (const yr of years) {
          if (yr >= owner.start && yr <= ownerEnd) continue;
          const other = roles.find(r => {
            if (r === owner) return false;
            const rEnd = /^\d{4}$/.test(String(r.end)) ? Number(r.end) : new Date().getFullYear();
            return yr >= r.start && yr <= rEnd;
          });
          if (other) {
            return { kind: 'wrong_employer_era', wrongEmployer: `${other.employer} (${yr})`, boundEmployer: owner.employer };
          }
        }
      }
    }
  }
  return null;
}

export function findInflatedTenure(text, question, sources) {
  const isYearsQ = sensitiveFactTopic(question) === 'years';
  const bounds = isYearsQ
    ? authorizedYearBounds(question, sources)
    : authorizedYearBounds('How many years of experience do you have?', sources);
  if (bounds.maxAuthorizedYears == null) return null;
  for (const sentence of splitSentences(text)) {
    for (const clause of sentence.split(CLAUSE_SPLIT).filter(Boolean)) {
      if (isPredicateNegated(clause) || isPredicateHypothetical(clause)) continue;
      if (!isYearsQ && !FIRST_PERSON.test(clause)) continue;
      for (const m of clause.matchAll(YEARS_MENTION)) {
        const val = m[1] ? Number(m[1]) : WORD_NUM_MAP[m[2].toLowerCase()];
        if (Number.isFinite(val) && val > bounds.maxAuthorizedYears) {
          return { claimed: val, maxAuthorized: bounds.maxAuthorizedYears, raw: m[0].trim() };
        }
      }
    }
  }
  return null;
}

const VERSION_NUMBER_RE = /\b(?:\.?NET|C#|HTTP\/|Java|Python|Node|Angular|TypeScript|ES|v|AZ-|DP-|AI-|AWS-)\s*\d+(?:\.\d+)?\b/gi;
const QUANTIFIED_IMPACT_HINT = /\b\d+(?:[.,]\d+)?\s?%|\b\d+(?:[.,]\d+)?\s*(?:x|times|k|m|thousand|million|billion|hundred|hours?|hrs?|days?|weeks?|months?|years?|ms|milliseconds?|millis?|seconds?|secs?|engineers?|developers?|teams?|people|users?|customers?|requests?|dollars?|euros?|reais?)\b|\bfrom\s+\d+(?:[.,]\d+)?\s*(?:ms|milliseconds?|millis?|seconds?|secs?|minutes?|mins?|hours?|hrs?|%)\s+(?:down\s+)?to\s+\d+|\b(?:doubl(?:e|ed|ing)|tripl(?:e|ed|ing)|halv(?:e|ed|ing))\b/i;
const QTY_EXTRACT_RE = /\b\d+(?:[.,]\d+)?\s?%|\b\d+(?:[.,]\d+)?\s*(?:hours?|hrs?|minutes?|mins?|days?|weeks?|months?|years?|ms|milliseconds?|millis?|seconds?|secs?|engineers?|developers?|teams?|people|users?|customers?|clients?|dollars?|euros?|reais?)\b/gi;
const DECREASE_POLARITY = /\b(?:reduc(?:e|ed|ing)|cut(?:ting)?|lower(?:ed|ing)?|decreas(?:e|ed|ing)|shorten(?:ed|ing)?|brought\s+down|bring\s+down|fell|drop(?:ped|ping)?|sav(?:e|ed|ing)|eliminat(?:e|ed|ing)|halv(?:e|ed|ing)|down\s+from|down\s+to)\b/i;
const INCREASE_POLARITY = /\b(?:increas(?:e|ed|ing)|improv(?:e|ed|ing)|boost(?:ed|ing)?|acceler(?:ate|ated|ating)|gain(?:ed|ing)?|doubl(?:e|ed|ing)|tripl(?:e|ed|ing)|grew|grow(?:ing)?|raised?|sped\s+up)\b/i;
const IMPACT_STOPWORDS = new Set([
  'the', 'and', 'for', 'from', 'down', 'into', 'with', 'that', 'this', 'after', 'before', 'about',
  'time', 'times', 'hours', 'hour', 'hrs', 'minutes', 'mins', 'days', 'weeks', 'months', 'years',
  'percent', 'reduced', 'reduce', 'cut', 'cutting', 'lowered', 'lower', 'decreased', 'shortened',
  'brought', 'fell', 'dropped', 'saved', 'eliminated', 'halved', 'increased', 'improved', 'boosted',
  'accelerated', 'gained', 'doubled', 'tripled', 'took', 'using', 'used', 'made', 'over', 'than'
]);

function impactPolarity(text) {
  if (DECREASE_POLARITY.test(text)) return 'decrease';
  if (INCREASE_POLARITY.test(text)) return 'increase';
  return null;
}

function impactSubjectTokens(text) {
  return new Set(
    (String(text || '').toLowerCase().match(/[a-z]{3,}/g) || [])
      .filter(t => !IMPACT_STOPWORDS.has(t))
  );
}

/**
 * Accepts a legitimate paraphrase of a verified quantitative achievement (e.g. "cut the nightly batch
 * from 6 hours to 2 hours" vs "Reduced nightly batch time from 6 hours to 2 hours") ONLY when a single
 * affirmative source clause contains all claimed quantities, matching impact polarity, and a shared subject.
 */
function isSupportedImpactParaphrase(clause, ownSources) {
  const canonClaim = canonicalizeNumbers(clause).toLowerCase();
  const claimQtys = [...new Set([...canonClaim.matchAll(QTY_EXTRACT_RE)].map(m => m[0].replace(/\s+/g, ' ').trim()))];
  if (!claimQtys.length) return false;
  const claimPol = impactPolarity(canonClaim);
  if (!claimPol) return false;
  const claimSubjects = impactSubjectTokens(canonClaim);
  if (!claimSubjects.size) return false;

  const affClauses = affirmativeSources(ownSources).split(/\n/).map(c => c.trim()).filter(Boolean);
  for (const rawSrc of affClauses) {
    const canonSrc = canonicalizeNumbers(rawSrc).toLowerCase();
    if (!claimQtys.every(q => canonSrc.includes(q))) continue;
    const srcPol = impactPolarity(canonSrc);
    if (srcPol !== claimPol) continue;
    const srcSubjects = impactSubjectTokens(canonSrc);
    for (const tok of claimSubjects) {
      if (srcSubjects.has(tok)) return true;
    }
  }
  return false;
}

/** Evidence-based quantitative achievement & leadership-scale validation (reusing shared/deepen.mjs helpers). */
export function findUnsupportedMetricClaim(text, sources, { personalAnswer = false } = {}) {
  const ownSources = sanitizeUntrustedText(sources);
  for (const sentence of splitSentences(text)) {
    let sentenceHasPersonalSubject = false;
    for (const rawClause of sentence.split(CLAUSE_SPLIT).filter(Boolean)) {
      const clause = rawClause.trim();
      const hasFirstPerson = FIRST_PERSON.test(clause);
      if (hasFirstPerson) sentenceHasPersonalSubject = true;
      const isContinuation = sentenceHasPersonalSubject
        && /^(?:which|that|who|also|and|then|resulting|leading|cutting|reducing|saving|improving|boosting|lowering)\b/i.test(clause);
      if (!hasFirstPerson && !isContinuation && !personalAnswer) continue;
      if (isPredicateNegated(clause) || isPredicateHypothetical(clause) || isPredicateAspirational(clause)) continue;
      const badQtys = unsupportedQuantities(clause, ownSources);
      if (badQtys.length) return { kind: 'unsupported_quantity', detail: badQtys.join(', '), clause };
      const deversioned = clause.replace(VERSION_NUMBER_RE, ' ');
      if (QUANTIFIED_IMPACT_HINT.test(deversioned) && unsupportedImpact(clause, ownSources) && !isSupportedImpactParaphrase(clause, ownSources)) {
        return { kind: 'unsupported_impact', detail: clause.slice(0, 80), clause };
      }
    }
  }
  return null;
}

const PERSONAL_COMP_CUE = /\b(?:salary|salaries|compensation|remuneration|wage|pay|package|expect(?:ing|ations?)?|looking\s+for|target(?:ing)?|want(?:ing)?|ask(?:ing)?\s+for|earn(?:ed|ing)?|make|making|made|paid|rate|offer|range|negotiate|base\s+pay|bonus|total\s+comp|annually|per\s+year|a\s+year)\b/i;
const TECH_PRICING_CONTEXT = /\b(?:cluster|node|pod|vm|vms|gpu|cpu|instance|storage|egress|ingress|bandwidth|gb|tb|mb|request|requests|token|tokens|api\s+call|hosting|cloud\s+(?:cost|bill|pricing|spend)|per\s+(?:seat|user|gb|tb|hour|request|token|1k|1m)|pricing\s+(?:model|example|tier)|order|item|product|cart|invoice|subscription|saas)\b/i;

export function findUnsupportedCompensation(text, question, sources) {
  const ownSources = sanitizeUntrustedText(sources);
  const isCompQ = sensitiveFactTopic(question) === 'compensation';
  for (const sentence of splitSentences(text)) {
    for (const rawClause of sentence.split(CLAUSE_SPLIT).filter(Boolean)) {
      const clause = rawClause.trim();
      if (!isCompQ && !FIRST_PERSON.test(clause)) continue;
      if (isPredicateNegated(clause)) continue;
      const matches = [...clause.matchAll(EXTENDED_PAY_RE)].map(m => m[0].trim());
      if (!matches.length) continue;
      if (!isCompQ) {
        if (TECH_PRICING_CONTEXT.test(clause) && !/\b(?:salary|compensation|wage|remuneration|total\s+comp)\b/i.test(clause)) continue;
        if (!PERSONAL_COMP_CUE.test(clause)) continue;
      }
      // If referencing the employer's explicit role band ("discuss the band of $120K to $150K for this role"), allow open framing.
      if (/\b(?:discuss|band|range)\b.{0,40}\b(?:for\s+this\s+role|of\s+this\s+role)\b/i.test(clause) && !/\b(?:looking\s+for|expect|target|want)\b/i.test(clause)) continue;
      const flatSources = ownSources.replace(/\s+/g, '').toLowerCase();
      const unsupported = matches.filter(fig => !flatSources.includes(fig.replace(/\s+/g, '').toLowerCase()));
      if (unsupported.length || claimFigures(clause, ownSources).some(f => HAS_EXTENDED_PAY.test(f))) {
        return { figures: unsupported.length ? unsupported : matches, clause };
      }
    }
  }
  return null;
}

const META_PREAMBLE_RE = /^(?:(?:sure|certainly|of course|absolutely|yes)[,!.\s]+)?(?:here(?:'s| is)\s+(?:how\s+you\s+(?:could|can|might|may)\s+(?:answer|respond)|a\s+(?:good|natural|concise|brief|suggested)?\s*(?:spoken\s+)?(?:answer|response)|what\s+you\s+(?:could|can)\s+say)|you\s+(?:could|can|might)\s+(?:say|answer|respond)(?:\s+something\s+like)?|a\s+(?:good|natural|concise)\s+(?:way\s+to\s+answer|response)\s+(?:would\s+be|is)|suggested\s+(?:spoken\s+)?(?:answer|response))\s*[:\-–—]?\s*/i;
const META_PROFILE_LEAD_RE = /^(?:based\s+on\s+(?:your|the\s+candidate'?s)\s+(?:resume|cv|profile|playbook|background)|according\s+to\s+(?:your|the\s+candidate'?s)\s+(?:resume|cv|profile|playbook|background))\s*[,:\-]\s*/i;
const META_TRAILING_NOTE_RE = /\s*(?:\((?:please\s+confirm|note:|verify\s+before)[^)]*\)|please\s+confirm\s+before\s+saying\s+this\.?)\s*$/i;
const THIRD_PERSON_CANDIDATE_RE = /\bthe\s+candidate\s+(?:has|had|is|was|worked|built|used|brings|holds|earned|led|managed|can|will)\b/i;

/** Strips assistant coaching preambles ("Sure, here's how you could answer:") so WHAT TO SAY stays natural first-person speech. */
export function stripAssistantMetaPreamble(rawText) {
  let text = String(rawText || '');
  let stripped = false;
  for (let i = 0; i < 2; i++) {
    const next = text.replace(META_PREAMBLE_RE, '').replace(META_PROFILE_LEAD_RE, '');
    if (next !== text) {
      text = next.trimStart();
      stripped = true;
    }
  }
  if (stripped && ((text.startsWith('"') && text.endsWith('"')) || (text.startsWith('“') && text.endsWith('”')))) {
    text = text.slice(1, -1).trim();
  }
  const withoutTail = text.replace(META_TRAILING_NOTE_RE, '');
  if (withoutTail !== text) {
    text = withoutTail.trimEnd();
    stripped = true;
  }
  return { text, stripped };
}

/** Strips a leading sentence that merely echoes the interviewer's own question ("Jordan, what attracted you to this opportunity?"). */
export function stripQuestionEcho(rawText, question = '') {
  const text = String(rawText || '');
  const qTokens = [...new Set((String(question || '').toLowerCase().match(/[a-z0-9#+]{3,}/g) || []))];
  if (qTokens.length < 2) return { text, stripped: false };
  const lead = text.match(/^\s*([^?\n]{8,220}\?)\s+([\s\S]+)$/);
  if (!lead) return { text, stripped: false };
  const leadLower = lead[1].toLowerCase();
  const overlap = qTokens.filter(t => leadLower.includes(t)).length / qTokens.length;
  if (overlap >= 0.6) return { text: lead[2].trimStart(), stripped: true };
  return { text, stripped: false };
}

const AVAILABILITY_COMMITMENT_RE = /\b(?:january|february|march|april|may|june|july|august|september|october|november|december|next\s+(?:year|month|week|monday|tuesday|wednesday|thursday|friday)|tomorrow|immediately|right\s+away|asap|this\s+week|in\s+(?:\d+|one|two|three|four|six|eight|twelve)\s+(?:days?|weeks?|months?)|(?:\d+|one|two|three|four|six)\s+(?:days?|weeks?|months?)(?:'|\s+)?\s*notice|20[2-3]\d|vacations?|pto|time\s+off|out\s+of\s+office|returning\s+on|back\s+on|taking\s+off)\b/gi;
const SPONTANEOUS_AVAIL_CUE = /\b(?:vacations?|pto|time\s+off|out\s+of\s+office|planned\s+leave|available\s+to\s+start|can\s+start|start\s+date|notice\s+period|return(?:ing)?\s+to\s+work)\b/i;

/** Blocks invented start dates, notice periods, vacation/PTO dates, or immediate-availability commitments unsupported by explicit availability evidence. */
export function findUnsupportedAvailabilityClaim(text, question, sources) {
  const isAvailQ = sensitiveFactTopic(question) === 'availability';
  if (!isAvailQ && !SPONTANEOUS_AVAIL_CUE.test(String(text || ''))) return null;
  const availEvidence = availabilityEvidence(sources, isAvailQ ? question : (SPONTANEOUS_AVAIL_CUE.test(String(text || '')) ? text : '')).join('\n').toLowerCase();
  for (const sentence of splitSentences(text)) {
    for (const rawClause of sentence.split(CLAUSE_SPLIT).filter(Boolean)) {
      const clause = rawClause.trim();
      if (isPredicateNegated(clause) || isPredicateHypothetical(clause)) continue;
      if (!isAvailQ && (!FIRST_PERSON.test(clause) || !SPONTANEOUS_AVAIL_CUE.test(clause))) continue;
      const hits = [...clause.matchAll(AVAILABILITY_COMMITMENT_RE)].map(m => m[0].trim());
      if (!hits.length) continue;
      const unsupported = hits.filter(h => !availEvidence.includes(h.toLowerCase()));
      if (unsupported.length) return { commitments: unsupported, clause };
    }
  }
  return null;
}

const CROSS_DB_SYNC_CLAIM_VERB = /\b(?:sync(?:hroniz(?:e|ed|ing|ation)|ed|ing)?|replicat(?:e|ed|ing|ion)|bridg(?:e|ed|ing)|dual[- ]writ(?:e|ing)|kept\s+in\s+sync|keep\s+in\s+sync)\b/i;
const CROSS_DB_RELATIONAL = /\b(?:relational|sql(?:\s+server)?|t-sql|postgres(?:ql)?|oracle|mysql)\b/i;
const CROSS_DB_DOCUMENT = /\b(?:document(?:\s+database|\s+store|\s+db)?s?|nosql|mongo(?:db)?|dynamodb|cosmos\s*db|couchdb|firestore)\b/i;

const MENTORSHIP_CLAIM_RE = /\b(?:mentor(?:ed|ing|s)?|coach(?:ed|ing|es)?|mentorei|mentoramos|mentoreei|fiz\s+mentoria|dava\s+mentoria)\b/i;
const MENTORSHIP_SOURCE_RE = /\b(?:mentor\w*|coach\w*)\b/i;
const PEOPLE_MGMT_CLAIM_RE = /\b(?:managed|supervised|hired|directed)\s+(?:a\s+|an\s+|the\s+|my\s+|our\s+)?(?:team|engineers?|developers?|staff|group|department|direct\s+reports?|reports?|juniors?)\b|\bled\s+(?:a\s+|an\s+|the\s+)?(?:team|squad|group|department|organization|engineering\s+team)\b|\b(?:liderei|gerenciei|supervisionei|comandei)\s+(?:um|uma|o|a|nosso|nossa)?\s*(?:time|equipe|squad|grupo|desenvolvedores?|engenheiros?)\b/i;
const PEOPLE_MGMT_SOURCE_RE = /\b(?:led\s+(?:a\s+|an\s+|the\s+)?(?:team|squad|group|engineering)|managed\s+(?:a\s+|an\s+|the\s+)?(?:team|engineers?|developers?|people|staff|reports?)|team\s+lead|tech(?:nical)?\s+lead|engineering\s+manager|supervised|hired|line\s+manager|lider(?:ei|an[çc]a)|gerenciei|tech\s+lead)\b/i;
const RESP_BOUNDARY_PAIRS = [
  {
    sourceBoundary: /\b(?:not\s+(?:a\s+|being\s+a\s+)?(?:dedicated\s+)?dba|without\s+being\s+a\s+(?:dedicated\s+)?dba)\b/i,
    claim: /\b(?:served\s+as|worked\s+as|was)\s+(?:a\s+|the\s+)?(?:dedicated\s+)?dba\b|\bdatabase\s+administrator\b/i,
    kind: 'unsupported_responsibility_claim'
  },
  {
    sourceBoundary: /\b(?:did\s+not\s+(?:claim\s+that\s+I\s+)?(?:design|define)|didn't\s+(?:design|define)|not\s+sole\s+ownership|without\s+claiming\s+sole\s+ownership)\b/i,
    claim: /\b(?:I|we)\s+(?:solely\s+)?(?:designed|defined|architected|owned)\s+(?:the\s+|our\s+)?(?:entire\s+|overall\s+|underlying\s+)?(?:architecture|platform|cluster\s+infrastructure|infrastructure)\b|\bsole\s+owner(?:ship)?\b/i,
    kind: 'unsupported_responsibility_claim'
  }
];

// A colleague's title, vacancy or reference to working with a lead cannot
// establish a candidate's title. For follow-ups require the same scoped account.
const LEADERSHIP_CLAIM = /\b(?:(?:i(?:['’]m| was| am| became| served as| acted as| worked as| have been)|my role was|as) (?:the |a |an )?(?:lead (?:software )?(?:developer|engineer)|(?:tech(?:nical)?|team|project|engineering) lead|(?:engineering|people|line|delivery) manager|(?:staff|principal) (?:software )?(?:engineer|developer|architect)|(?:sole )?project owner)|i (?:led|headed) (?:the |a |an |our )?(?:engineering |development |software )?team|i (?:led|managed|headed|supervised|oversaw) (?:the |a |an |our )?(?:engineering |development |software )?(?:team|squad|group) of \d+\+?(?: [a-z]+)?|i (?:have|had) (?:formal )?(?:people )?management experience)\b/i;
function unsupportedLeadership(text, sources, previous) {
  const clean = value => norm(value).toLowerCase().replace(/\s+/g, ' ').trim();
  for (const sentence of splitSentences(text)) {
    if (isPredicateNegated(sentence) || isPredicateHypothetical(sentence)) continue;
    const claim = sentence.match(LEADERSHIP_CLAIM);
    if (!claim || (/^as /i.test(claim[0]) && !/\bI\b/i.test(sentence))) continue;
    const evidence = clean(sentence).replace(/[.!?]$/, '');
    const documented = String(sources || '').split(/\r?\n/).some(line => {
      const source = clean(line);
      return source.includes(evidence) && !isPredicateNegated(source) && !isPredicateHypothetical(source);
    });
    if (!documented || (previous && !clean(previous.answer).includes(evidence))) return true;
  }
  return false;
}

/** Catches fabricated mentorship, people-management, or boundary-contradicting responsibility claims. */
export function findUnsupportedMentorshipOrResponsibilityClaim(text, sources) {
  const cleanSources = sanitizeUntrustedText(sources);
  const positiveSources = stripNegativeExperienceLines(cleanSources);
  for (const sentence of splitSentences(text)) {
    let subject = false;
    for (const rawClause of sentence.split(CLAUSE_SPLIT).filter(Boolean)) {
      const clause = rawClause.trim();
      subject = FIRST_PERSON.test(clause) || (subject && /^(?:also|and|then)\b/i.test(clause));
      if (!subject) continue;
      if (isPredicateNegated(clause) || isPredicateHypothetical(clause) || isPredicateAspirational(clause)) continue;
      if (MENTORSHIP_CLAIM_RE.test(clause) && !MENTORSHIP_SOURCE_RE.test(positiveSources)) {
        return { kind: 'unsupported_mentorship_claim', clause };
      }
      if (PEOPLE_MGMT_CLAIM_RE.test(clause) && !PEOPLE_MGMT_SOURCE_RE.test(positiveSources)) {
        return { kind: 'unsupported_responsibility_claim', clause };
      }
      for (const pair of RESP_BOUNDARY_PAIRS) {
        if (pair.sourceBoundary.test(cleanSources) && pair.claim.test(clause)) {
          return { kind: pair.kind, clause };
        }
      }
    }
  }
  return null;
}

const OUTCOME_RULES = [
  {
    claim: /\b(?:achieved|delivered|maintained|ensured|resulted\s+in|led\s+to)\b.{0,30}\bzero\s+(?:downtime|outages?|defects?|bugs?|incidents?)\b/i,
    evidence: /\bzero\s+(?:downtime|outages?|defects?|bugs?|incidents?)\b/i
  },
  {
    claim: /\b(?:eliminat(?:ed|ing)|eradicated)\s+(?:all\s+|production\s+)?(?:downtime|outages?|defects?|bugs?|incidents?)\b/i,
    evidence: /\b(?:eliminat\w*\s+(?:all\s+|production\s+)?(?:downtime|outages?|defects?|bugs?|incidents?)|zero\s+(?:downtime|outages?))\b/i
  },
  {
    claim: /\b(?:increased|boosted|grew|drove|generated)\b.{0,30}\b(?:company\s+|overall\s+|annual\s+)?(?:revenue|sales|conversion(?:\s+rates?)?|profit(?:s|ability)?)\b/i,
    evidence: /\b(?:revenue|sales|conversion|profit)\b/i
  },
  {
    claim: /\b(?:saved|cut|reduced)\b.{0,30}\b(?:millions?|thousands?\s+of\s+(?:hours?|dollars?)|in\s+half)\b/i,
    evidence: /\b(?:millions?|thousands?\s+of\s+(?:hours?|dollars?)|in\s+half|halved|50%)\b/i
  }
];

/** Catches fabricated unquantified dramatic project/business outcomes absent from affirmative sources. */
export function findUnsupportedOutcomeClaim(text, sources) {
  const positiveSources = stripNegativeExperienceLines(sanitizeUntrustedText(sources));
  for (const sentence of splitSentences(text)) {
    let sentenceHasPersonalSubject = false;
    for (const rawClause of sentence.split(CLAUSE_SPLIT).filter(Boolean)) {
      const clause = rawClause.trim();
      const hasFirstPerson = FIRST_PERSON.test(clause);
      if (hasFirstPerson) sentenceHasPersonalSubject = true;
      const isContinuation = sentenceHasPersonalSubject
        && /^(?:which|that|who|also|and|then|resulting|leading|cutting|reducing|saving|eliminating|improving|boosting|achieving)\b/i.test(clause);
      if (!hasFirstPerson && !isContinuation) continue;
      if (isPredicateNegated(clause) || isPredicateHypothetical(clause) || isPredicateAspirational(clause)) continue;
      for (const rule of OUTCOME_RULES) {
        if (rule.claim.test(clause) && !rule.evidence.test(positiveSources)) {
          return { kind: 'unsupported_outcome_claim', clause };
        }
      }
    }
  }
  return null;
}

/** Catches first-person claims of synchronizing relational and document databases when sources only mention them separately. */
export function findUnsupportedCrossDatabaseSyncClaim(text, sources) {
  if (hasCrossDbSyncEvidence(sources)) return null;
  for (const sentence of splitSentences(text)) {
    let subject = false;
    for (const rawClause of sentence.split(CLAUSE_SPLIT).filter(Boolean)) {
      const clause = rawClause.trim();
      subject = FIRST_PERSON.test(clause) || (subject && /^(?:also|and|then)\b/i.test(clause));
      if (!subject) continue;
      if (isPredicateNegated(clause) || isPredicateHypothetical(clause) || isPredicateAspirational(clause)) continue;
      if (CROSS_DB_SYNC_CLAIM_VERB.test(clause) && CROSS_DB_RELATIONAL.test(clause) && CROSS_DB_DOCUMENT.test(clause)) {
        return { topic: 'synchronizing relational and document databases', clause };
      }
    }
  }
  return null;
}

const TRAILING_HYPOTHETICAL_OFFER_RE = /\b(?:if\s+you(?:'d|\s+would)?\s+like|would\s+you\s+like\s+(?:me\s+)?to|i\s+can\s+also|i(?:'d|\s+would)\s+be\s+happy\s+to|happy\s+to)\b.{0,90}\b(?:hypothetical(?:\s+(?:scenario|example|case|situation))?|walk\s+through\s+(?:a|an)\s+hypothetical|describe\s+(?:a|an)\s+hypothetical)\b/i;

/** Strips unnecessary trailing offers to describe a hypothetical scenario when the answer already contains grounded content. */
export function stripTrailingHypotheticalOffer(rawText) {
  const sentences = splitSentences(rawText);
  if (sentences.length < 2) return { text: String(rawText || ''), stripped: false };
  const kept = [...sentences];
  let stripped = false;
  while (kept.length >= 2 && TRAILING_HYPOTHETICAL_OFFER_RE.test(kept.at(-1))) {
    kept.pop();
    stripped = true;
  }
  return stripped ? { text: kept.join(' ').trim(), stripped: true } : { text: String(rawText || ''), stripped: false };
}

const CHRONOLOGICAL_ANCHOR_RE = /\b(?:(?:in|on|during|for)\s+my\s+first\s+(?:project|job|role|position|company)|my\s+first\s+(?:project|job|role|position|company)|early\s+in\s+my\s+career|at\s+the\s+(?:start|beginning)\s+of\s+my\s+career)\b/i;

/** Catches unverified first-person chronological anchors ("In my first project", "My first job") absent from affirmative sources. */
export function findUnsupportedChronologicalClaim(text, sources) {
  const positiveSources = stripNegativeExperienceLines(sanitizeUntrustedText(sources)).toLowerCase();
  for (const sentence of splitSentences(text)) {
    for (const rawClause of sentence.split(CLAUSE_SPLIT).filter(Boolean)) {
      const clause = rawClause.trim();
      if (!FIRST_PERSON.test(clause)) continue;
      if (isPredicateNegated(clause) || isPredicateHypothetical(clause) || isPredicateAspirational(clause)) continue;
      const m = clause.match(CHRONOLOGICAL_ANCHOR_RE);
      if (!m) continue;
      const anchor = m[0].replace(/^(?:in|on|during|for)\s+/i, '').toLowerCase();
      if (!positiveSources.includes(anchor)) {
        return { kind: 'unsupported_chronological_claim', anchor, clause };
      }
    }
  }
  return null;
}

const FROM_SCRATCH_SCHEMA_RE = /\b(?:design(?:ed|ing)?|built|build(?:ing)?|rebuilt|rebuild(?:ing)?|creat(?:ed|ing)?|architect(?:ed|ing)?)\b.{0,50}\b(?:database|sql|relational|table)?\s*schemas?\b.{0,30}\bfrom\s+scratch\b|\bmultiple\s+(?:database\s+)?schema\s+(?:rebuilds?|redesigns?|designs?)\s+from\s+scratch\b/i;
const FROM_SCRATCH_SOURCE_RE = /\b(?:from\s+scratch|greenfield|brand[- ]new\s+(?:database\s+)?schema|new\s+database\s+schema)\b/i;

/** Catches unverified first-person claims of designing/rebuilding database schemas from scratch when sources only document existing schemas. */
export function findUnsupportedFromScratchClaim(text, sources) {
  const positiveSources = stripNegativeExperienceLines(sanitizeUntrustedText(sources));
  if (FROM_SCRATCH_SOURCE_RE.test(positiveSources)) return null;
  for (const sentence of splitSentences(text)) {
    let subject = false;
    for (const rawClause of sentence.split(CLAUSE_SPLIT).filter(Boolean)) {
      const clause = rawClause.trim();
      subject = FIRST_PERSON.test(clause) || (subject && /^(?:also|and|then)\b/i.test(clause));
      if (!subject) continue;
      if (isPredicateNegated(clause) || isPredicateHypothetical(clause) || isPredicateAspirational(clause)) continue;
      if (FROM_SCRATCH_SCHEMA_RE.test(clause)) {
        return { kind: 'unsupported_from_scratch_claim', clause };
      }
    }
  }
  return null;
}

function preserveVerifiedQualitativeSentences(text, isBadSentence, sources, { storyTurn = false, storyPlaybook = '' } = {}) {
  const sentences = splitSentences(text);
  if (sentences.length < 2) return null;
  const kept = sentences.filter(s => !isBadSentence(s));
  if (!kept.length || kept.length === sentences.length) return null;
  const candidate = kept.join(' ').trim();
  if (candidate.length < 45) return null;
  if (findUnsupportedMetricClaim(candidate, sources, { personalAnswer: true })) return null;
  if (findUnsupportedOutcomeClaim(candidate, sources)) return null;
  if (findUnsupportedChronologicalClaim(candidate, sources)) return null;
  if (findUnsupportedFromScratchClaim(candidate, sources)) return null;
  if (findUnsupportedPastNarrative(candidate, sources, { storyTurn, storyPlaybook })) return null;
  return candidate;
}

function formatVerifiedCredentialsReply(positive) {
  const cleaned = positive.map(item => item.replace(/^[-•*]\s*/, '').trim()).filter(Boolean);
  if (!cleaned.length) return factGapAnswer('credential');
  if (cleaned.length === 1) return `I hold the ${cleaned[0]} certification.`;
  return `My verified certifications are ${cleaned.join(', ')}.`;
}

// Detect close paraphrases of the preceding turn, without rejecting a short
// shared phrase or a new example containing the same technical vocabulary.
const NON_CANDIDATE_NAME_WORDS = new Set([
  'a', 'an', 'the', 'o', 'um', 'uma', 'senior', 'pleno', 'junior', 'staff', 'principal', 'lead',
  'software', 'full', 'stack', 'back', 'front', 'backend', 'frontend', 'engineer', 'developer',
  'architect', 'analyst', 'specialist', 'manager', 'consultant', 'tech', 'technical', 'qa',
  'engenheiro', 'engenheira', 'desenvolvedor', 'desenvolvedora', 'arquiteto', 'arquiteta',
  'analista', 'especialista', 'consultor', 'consultora', 'profissional', 'programador', 'programadora',
  'currently', 'atualmente', 'hoje', 'working', 'trabalhando', 'based', 'happy', 'glad', 'excited',
  'passionate', 'experienced', 'focused', 'focado', 'focada', 'fluent', 'fluente', 'open',
  'available', 'disponivel', 'comfortable', 'familiar', 'responsible', 'responsavel', 'interested',
  'interessado', 'interessada', 'here', 'aqui', 'very', 'muito', 'more', 'mais', 'also', 'tambem',
  'always', 'sempre', 'not', 'nao', 'still', 'ainda', 'someone', 'alguem', 'proud', 'orgulhoso',
]);

function foldCandidateText(value) {
  return String(value || '').normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();
}

function isSupportedCandidateName(name, sources) {
  const tokens = foldCandidateText(name).match(/[a-z]{2,}/g) || [];
  if (!tokens.length) return true;
  const src = foldCandidateText(sources);
  return tokens.some(tok => new RegExp(`(?:^|[^a-z])${escapeRe(tok)}(?:$|[^a-z])`).test(src));
}

function capitalizeSentenceStart(value) {
  const s = String(value || '').trim();
  if (!s) return '';
  return s[0].toLocaleUpperCase() + s.slice(1);
}

/**
 * Strips invented first-person candidate names (e.g. "Meu nome é João, e ...", "Hi, my name is John, ...")
 * when the claimed name does not appear anywhere in the verified candidate sources (resume/playbook).
 * Preserves the remaining verified content cleanly and works independently of the LLM provider.
 */
export function stripUnverifiedCandidateName(rawText, sources = '') {
  let text = String(rawText || '').trim();
  if (!text) return { text, stripped: false };
  let stripped = false;

  // 1. Explicit self-naming clauses: "Meu nome é <Name>", "Me chamo <Name>", "My name is <Name>"
  const explicitRe = /^(?:(?:[Oo]l[áa]|[Oo]i|[Bb]om dia|[Bb]oa tarde|[Bb]oa noite|[Hh]i|[Hh]ello|[Hh]ey|[Gg]ood (?:morning|afternoon|evening))[,!\s]+)?(?:(?:[Ee]u\s+)?(?:[Mm]eu nome [ée]|[Mm]e chamo)|[Mm]y name(?:'s|’s|\s+is))\s+(\p{Lu}\p{L}*(?:\s+(?:d[aeo]s?\s+)?\p{Lu}\p{L}*){0,2})(?:(\s*[,;—-]\s*(?:and|e)\s+|\s*[,;—-]\s+|\s+(?:and|e)\s+|\s*[.!?]\s+)|[.!?]*$)/u;
  const expMatch = text.match(explicitRe);
  if (expMatch) {
    const claimed = expMatch[1].trim();
    if (!isSupportedCandidateName(claimed, sources)) {
      const rest = text.slice(expMatch[0].length).trim();
      text = capitalizeSentenceStart(rest);
      stripped = true;
    }
  }

  // 2. Implicit self-naming clauses: "Hi, I'm <Name>, ...", "Olá, eu sou o <Name>, ..."
  if (!stripped) {
    const implicitRe = /^(?:(?:[Oo]l[áa]|[Oo]i|[Bb]om dia|[Bb]oa tarde|[Bb]oa noite|[Hh]i|[Hh]ello|[Hh]ey)[,!\s]+)?((?:[Ee]u\s+)?[Ss]ou(?:\s+[oa])?|[Ii](?:'m|’m|\s+am))\s+(\p{Lu}\p{Ll}+(?:\s+\p{Lu}\p{Ll}+){0,2})(\s*[,;—-]\s*(?:and|e)\s+|\s*[,;—-]\s+|\s+(?:and|e)\s+|\s*[.!?]\s+|[.!?]*$)/u;
    const impMatch = text.match(implicitRe);
    if (impMatch) {
      const verb = impMatch[1];
      const claimed = impMatch[2].trim();
      const sep = impMatch[3] || '';
      const words = foldCandidateText(claimed).match(/[a-z]+/g) || [];
      const looksLikePersonName = words.length > 0 && words.every(w => !NON_CANDIDATE_NAME_WORDS.has(w));
      if (looksLikePersonName && !isSupportedCandidateName(claimed, sources)) {
        const rest = text.slice(impMatch[0].length).trim();
        const isPt = /sou/i.test(verb);
        const commaOnly = /^[,;—-]\s+$/.test(sep.trimStart());
        if (!rest) {
          text = '';
        } else if (!isPt && commaOnly && /^(?:a|an)\s+/i.test(rest)) {
          text = `I'm ${rest}`;
        } else if (isPt && commaOnly && !/^(?:sou|estou|trabalho|atuo|desenvolvo|construo|tenho|venho|foco|mantenho|atualmente|hoje|eu)\b/i.test(rest)) {
          text = `Sou ${rest}`;
        } else {
          text = capitalizeSentenceStart(rest);
        }
        stripped = true;
      }
    }
  }

  return { text, stripped };
}

function repeatsAnswer(text, previous) {
  if (!previous?.answer || !text) return false;
  const terms = value => new Set(norm(value).toLowerCase().match(/[a-z0-9]+/g)
    ?.filter(word => word.length > 2 && !/^(?:the|and|for|then|that|this|with|are|was|would|what|how|you|can|from)$/.test(word)));
  if (text === previous.answer.trim()) return true;
  const current = terms(text), prior = terms(previous.answer);
  if (Math.min(current.size, prior.size) < 8) return false;
  const shared = [...current].filter(word => prior.has(word)).length;
  return shared / current.size >= 0.8 && shared / prior.size >= 0.7;
}

/**
 * Validates a buffered personal factual response before it is streamed to the UI.
 * Never alters valid grounded answers; replaces only verified high-risk factual violations.
 */
export function validatePersonalAnswer(rawText, ctx = {}) {
  // Existing factual validators keep priority (and their specific reasons); contribution qualification runs on what they let through.
  const base = validatePersonalAnswerCore(rawText, ctx, true);
  if (base.guarded || !String(base.text || '').trim()) return base;
  const contribution = qualifyContribution(String(base.text).trim(), ctx.params);
  return contribution.changed
    ? { text: contribution.text, guarded: true, reasons: ['unsupported_leadership', 'unsupported_contribution'], replaced: true }
    : base;
}

const PT_PAST_EXPERIENCE_CLAIM_RE = new RegExp([
  PT_FIRST_PERSON_VERB,
  String.raw`\b(?:nosso|meu)\s+time\s+(?:investigou|corrigiu|resolveu|implementou|criou|construiu|identificou|encontrou|migrou|otimizou|validou|testou|executou|usou|utilizou|adicionou|reduziu|eliminou)\b`,
  String.raw`\b(?:nossa|minha)\s+equipe\s+(?:investigou|corrigiu|resolveu|implementou|criou|construiu|identificou|encontrou|migrou|otimizou|validou|testou|executou|usou|utilizou|adicionou|reduziu|eliminou)\b`,
  String.raw`\bum\s+(?:bug|erro|problema|incidente|projeto|caso)(?:\s+complex[oa])?\s+que\s+(?:eu\s+|n[oó]s\s+)?(?:resolvi|resolvemos|enfrentei|enfrentamos|corrigi|corrigimos|investiguei|investigamos)\b`,
  String.raw`\bno\s+(?:meu|nosso)\s+(?:[uú]ltimo|anterior|atual)\s+(?:projeto|emprego|trabalho|cargo)\b`,
].join('|'), 'i');
const EN_PAST_NARRATIVE_RE = /\b(?:(?:I|we|(?:my|our)\s+team)(?:'ve|\s+have)?\s+(?:(?:also|recently|once)\s+)?(?:investigated|debugged|traced|diagnosed|found|identified|fixed|resolved|solved|patched|eliminated|implemented|added|wrote|built|deployed|migrated|validated|verified|tested|monitored|compared|ran|executed|reproduced|isolated|refactored|rebuilt|rewrote|optimized|tuned|used|worked\s+on|chose|switched|moved|decided|selected|adopted|picked|replaced|opted|split|extracted|decomposed|introduced|consolidated|redesigned|re-?architected|profiled|indexed|cut|dropped|reduced|lowered|improved|handled|dealt\s+with|faced|encountered)|(?:I|we)\s+(?:also\s+|recently\s+)?use\s+(?:a\s+)?(?:[\w-]+\s+){0,3}(?:lookups?|outbox|broker|cache|queues?|locks?|tables?|joins?|style|pattern|architecture)|(?:in|on)\s+(?:a|my|our)\s+(?:previous|past|last|former|recent)\s+(?:role|project|job|company)|one\s+(?:complex\s+|difficult\s+|challenging\s+|technical\s+)?(?:problem|bug|issue|challenge)\s+(?:I|we)\s+(?:solved|fixed|faced|handled)|the\s+(?:root\s+cause|issue|bug|problem)\s+was)\b/i;
const PT_HYPOTHETICAL_RE = /\b(?:se\s+(?:eu|n[oó]s)|em\s+um\s+cen[áa]rio|em\s+uma\s+situa[çc][aã]o|hipot[ée]tic\w*|abordaria|faria|investigaria|come[çc]aria|verificaria|usaria|utilizaria|aplicaria|testaria|validaria|corrigiria|criaria|implementaria|resolveria|n[aã]o\s+tenho\s+um\s+exemplo)\b/i;

function hasUnverifiedPastNarrative(text) {
  const clauses = String(text || '').split(/(?<=[.!?])\s+|\n/).map(c => c.trim()).filter(Boolean);
  for (const clause of clauses) {
    if (isPredicateHypothetical(clause) || isPredicateNegated(clause) || isPredicateAspirational(clause) || PT_HYPOTHETICAL_RE.test(clause)) continue;
    if (hasPersonalClaim(clause) || EN_PAST_NARRATIVE_RE.test(clause) || PT_PAST_EXPERIENCE_CLAIM_RE.test(clause)) return true;
  }
  return false;
}

function noEvidenceHypotheticalReply(language) {
  return language === 'pt'
    ? 'Não tenho um exemplo documentado específico registrado para essa pergunta. Em uma abordagem hipotética, eu reproduziria o comportamento, isolaria a causa raiz com logs e evidências antes de aplicar e validar uma correção com testes.'
    : 'I do not have a specific documented example recorded for that question. In a hypothetical approach, I would reproduce the behavior, isolate the root cause with logs and evidence, and validate a safe fix with tests.';
}

const NARRATIVE_FOLD = s => String(s || '').normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();
const NARRATIVE_SYNONYM_STEMS = new Map();
for (const group of MULTILINGUAL_SYNONYM_GROUPS) {
  const stems = [...new Set(group.map(w => NARRATIVE_FOLD(w).slice(0, 5)).filter(w => w.length >= 3))];
  for (const st of stems) {
    const existing = NARRATIVE_SYNONYM_STEMS.get(st) || new Set();
    for (const other of stems) existing.add(other);
    NARRATIVE_SYNONYM_STEMS.set(st, existing);
  }
}

// Specific technical root-cause, mechanism, validation-method, and environment claims that MUST NOT be
// invented inside a first-person past-experience sentence when absent from candidate-owned sources.
const SPECIFIC_PAST_CLAIM_RULES = [
  { id: 'race_condition', claim: /\b(?:race\s+conditions?|condi[çc][aãõo]e?s?\s+de\s+corrida)\b/i, evidence: /\b(?:race\s+condition|condi[çc][aã]o\s+de\s+corrida|concurren\w*|concorr[êe]ncia)\b/i },
  { id: 'optimistic_lock', claim: /\b(?:optimistic\s+lock\w*|lock\s+otimista|bloqueio\s+otimista|rowversion)\b/i, evidence: /\b(?:optimistic\s+lock|lock\s+otimista|bloqueio\s+otimista|rowversion|concurrency\s+token)\b/i },
  { id: 'pessimistic_lock', claim: /\b(?:pessimistic\s+lock\w*|lock\s+pessimista|bloqueio\s+pessimista)\b/i, evidence: /\b(?:pessimistic\s+lock|lock\s+pessimista|bloqueio\s+pessimista)\b/i },
  { id: 'mutex_semaphore', claim: /\b(?:mutex(?:es)?|sem[aá]foros?|semaphores?|spinlock)\b/i, evidence: /\b(?:mutex|sem[aá]foro|semaphore|spinlock)\b/i },
  { id: 'deadlock', claim: /\bdeadlocks?\b/i, evidence: /\bdeadlock/i },
  { id: 'memory_leak', claim: /\b(?:memory\s+leaks?|vazamentos?\s+de\s+mem[oó]ria)\b/i, evidence: /\b(?:memory\s+leak|vazamento\s+de\s+mem[oó]ria|heap\s+dump)\b/i },
  { id: 'cache_layer', claim: /\b(?:in\s+the\s+cache|no\s+cache|cache\s+(?:layer|invalidation|race|bug|issue|key)|redis|memcached|cdn)\b/i, evidence: /\b(?:cache|caching|redis|memcached|cdn)\b/i },
  { id: 'test_accounts_prod', claim: /\b(?:test\s+accounts?|synthetic\s+accounts?|contas?\s+de\s+teste|contas?\s+sint[ée]ticas?)\b/i, evidence: /\b(?:test\s+account|synthetic\s+account|conta\s+de\s+teste|contas\s+de\s+teste)\b/i },
  { id: 'prod_log_monitoring', claim: /\b(?:monitor(?:ed|ing)?|monitorei|monitoramos|monitorizei|monitorizamos)\b[^.!?]{0,60}\b(?:logs?|m[ée]tricas?|metrics?|dashboards?|alerts?|alertas?)\b/i, evidence: /\b(?:monitor\w*|observabil\w*|log|logs|metric|m[ée]trica|dashboard|alert|alerta)\b/i },
  { id: 'historical_comparison', claim: /\b(?:compar(?:ed|ei|amos))\b[^.!?]{0,60}\b(?:hist[oó]ric[oa]|previous\s+(?:run|history|baseline)|baseline)\b/i, evidence: /\b(?:hist[oó]ric|baseline|previous\s+(?:run|history)|before\s+and\s+after|antes\s+e\s+depois)\b/i },
  { id: 'load_stress_test', claim: /\b(?:load\s+tests?|stress\s+tests?|chaos\s+tests?|testes?\s+de\s+carga|testes?\s+de\s+estresse)\b/i, evidence: /\b(?:load\s+test|stress\s+test|chaos\s+test|teste\s+de\s+carga|testes\s+de\s+carga|benchmark)\b/i },
  { id: 'e2e_smoke_test', claim: /\b(?:end[- ]to[- ]end\s+tests?|e2e\s+tests?|smoke\s+tests?|a\/b\s+tests?|testes?\s+e2e|testes?\s+ponta\s+a\s+ponta)\b/i, evidence: /\b(?:end[- ]to[- ]end|e2e|smoke\s+test|a\/b\s+test|ponta\s+a\s+ponta|playwright|cypress)\b/i },
  { id: 'circuit_breaker', claim: /\b(?:circuit\s+breakers?|disjuntor\s+de\s+circuito)\b/i, evidence: /\b(?:circuit\s+breaker|polly|resilience)\b/i },
  { id: 'indexed_materialized_view', claim: /\b(?:indexed\s+views?|materialized\s+views?|vistas?\s+(?:indexadas?|materializadas?))\b/i, evidence: /\b(?:indexed\s+view|materialized\s+view|vista\s+indexada|vista\s+materializada)\b/i },
  { id: 'monolith_refactor', claim: /\b(?:monolith(?:ic)?|mon[oó]lit[oa]s?)\b/i, evidence: /\b(?:monolith|mon[oó]lit)/i },
  { id: 'n_plus_one', claim: /\b(?:n\s*\+\s*1\s+(?:quer(?:y|ies)|problem|issue|bug)|consultas?\s+n\+1)\b/i, evidence: /\bn\s*\+\s*1\b/i },
  { id: 'connection_pool', claim: /\b(?:connection\s+pool(?:ing|s)?|pool\s+de\s+conex[õo]es?)\b/i, evidence: /\b(?:connection\s+pool|pool\s+de\s+conex)/i },
  { id: 'sharding_partitioning', claim: /\b(?:shard(?:ing|ed)|table\s+partition(?:ing|ed)|particionamento\s+de\s+tabelas?)\b/i, evidence: /\b(?:shard|partition|particion)/i },
  { id: 'read_replica', claim: /\b(?:read\s+replicas?|r[ée]plicas?\s+de\s+leitura)\b/i, evidence: /\b(?:read\s+replica|r[ée]plica\s+de\s+leitura)\b/i },
  { id: 'bulk_batch_rewrite', claim: /\b(?:sqlbulkcopy|bulk\s+(?:insert|copy|load)\w*)\b/i, evidence: /\b(?:sqlbulkcopy|bulk\s+(?:insert|copy|load))/i },
];

const NARRATIVE_GENERIC_TOKENS = new Set([
  'that', 'this', 'with', 'from', 'have', 'were', 'been', 'they', 'them', 'their', 'what', 'when', 'where', 'which',
  'while', 'about', 'after', 'before', 'during', 'into', 'over', 'under', 'then', 'also', 'more', 'most', 'some',
  'only', 'just', 'very', 'well', 'good', 'best', 'clear', 'clean', 'safe', 'real', 'main', 'same', 'other', 'each',
  'could', 'would', 'should', 'might', 'close', 'closed', 'open', 'opened', 'task', 'tasks',
  'both', 'here', 'there', 'time', 'work', 'worked', 'working', 'team', 'project', 'system', 'service', 'application',
  'production', 'issue', 'problem', 'error', 'failure', 'bug', 'defect', 'fixed', 'fix', 'resolved', 'solved', 'found',
  'identified', 'investigated', 'debugged', 'traced', 'compared', 'added', 'built', 'created', 'implemented', 'changed',
  'updated', 'validated', 'verified', 'tested', 'confirmed', 'ensured', 'prevented', 'stopped', 'removed', 'disappeared',
  'vanished', 'result', 'outcome', 'impact', 'cause', 'root', 'solution', 'approach', 'step', 'steps', 'code', 'data',
  'para', 'como', 'mais', 'muito', 'tambem', 'depois', 'antes', 'entre', 'sobre', 'onde', 'quando', 'qual', 'quais',
  'esse', 'essa', 'este', 'esta', 'isso', 'isto', 'aqui', 'nosso', 'nossa', 'meu', 'minha', 'time', 'equipe', 'projeto',
  'sistema', 'servico', 'aplicacao', 'producao', 'problema', 'erro', 'falha', 'defeito', 'causa', 'raiz', 'solucao',
  'correcao', 'resultado', 'impacto', 'ambiente', 'validacao', 'verificacao', 'investigacao', 'corrigi', 'corrigimos',
  'corrigiu', 'resolvi', 'resolvemos', 'resolveu', 'investiguei', 'investigamos', 'investigou', 'identifiquei',
  'identificamos', 'encontrei', 'encontramos', 'implementei', 'implementamos', 'adicionei', 'adicionamos', 'criei',
  'criamos', 'validei', 'validamos', 'testei', 'testamos', 'executei', 'executamos', 'rodei', 'rodamos', 'comparei',
  'comparamos', 'garanti', 'garantimos', 'confirmando', 'confirmar', 'garantir', 'aparecia', 'desapareceu', 'sumiu',
  'usando', 'com', 'sem', 'pelo', 'pela', 'pelos', 'pelas', 'seguida', 'finalmente', 'entao', 'porque', 'assim', 'todas',
  'todos', 'chamadas', 'caminho', 'fluxo', 'parte', 'caso', 'complexo', 'complexa', 'envolvia', 'ocorria', 'fazia',
]);

function extractDomainStems(text) {
  const folded = NARRATIVE_FOLD(text);
  const raw = folded.match(/[a-z0-9#+]{4,}/g) || [];
  return [...new Set(raw.filter(w => !NARRATIVE_GENERIC_TOKENS.has(w)).map(w => w.slice(0, 5)))];
}

function buildSourceStemSets(positiveSources) {
  const folded = NARRATIVE_FOLD(positiveSources);
  const direct = new Set((folded.match(/[a-z0-9#+]{3,}/g) || []).map(w => w.slice(0, 5)));
  const expanded = new Set(direct);
  for (const st of direct) {
    const alts = NARRATIVE_SYNONYM_STEMS.get(st);
    if (alts) for (const alt of alts) expanded.add(alt);
  }
  return { direct, expanded };
}

function buildSourceStemSet(positiveSources) {
  return buildSourceStemSets(positiveSources).expanded;
}

const ADDITIVE_NEW_CLAIM_RE = /\b(?:also|finally|another|in\s+addition|additionally|second(?:ly)?|third(?:ly)?|tamb[ée]m|al[ée]m\s+disso|por\s+fim|outro|outra)\b/i;

function isPastNarrativeSentence(sentence) {
  if (isPredicateHypothetical(sentence) || isPredicateNegated(sentence) || isPredicateAspirational(sentence) || PT_HYPOTHETICAL_RE.test(sentence)) {
    return false;
  }
  return EN_PAST_NARRATIVE_RE.test(sentence) || PT_PAST_EXPERIENCE_CLAIM_RE.test(sentence);
}

/**
 * Verifies that past-experience narrative sentences (EN & PT-BR, singular & plural) are actually
 * grounded in candidate-owned affirmative sources — catching invented root causes, mechanisms,
 * environments, validation methods, and ungrounded stories even when generic or unrelated evidence exists.
 */
export function findUnsupportedPastNarrative(text, sources, { storyTurn = false, noEvidence = false, storyPlaybook = '' } = {}) {
  const positiveSources = stripNegativeExperienceLines(sanitizeUntrustedText(sources));
  if (noEvidence) {
    return hasUnverifiedPastNarrative(text)
      ? { kind: 'unverified_fabricated_experience', badSentences: splitSentences(text), allBad: true }
      : null;
  }
  const { direct: directStems, expanded: sourceStems } = buildSourceStemSets(positiveSources);
  const cleanStoryPlaybook = stripNegativeExperienceLines(sanitizeUntrustedText(storyPlaybook));
  const storySets = cleanStoryPlaybook ? buildSourceStemSets(cleanStoryPlaybook) : null;
  const srcLang = detectLanguage(positiveSources);
  const storyLang = cleanStoryPlaybook ? detectLanguage(cleanStoryPlaybook) : srcLang;
  const sentences = splitSentences(text);
  const badSentences = [];
  const hitRules = [];
  let pastSentenceCount = 0;
  let groundedPastCount = 0;
  let storyPlaybookOverlap = 0;
  const allPastStems = new Set();
  const matchedPastStems = new Set();

  for (const sentence of sentences) {
    if (!isPastNarrativeSentence(sentence)) continue;
    pastSentenceCount++;
    const domainStems = extractDomainStems(sentence);
    const sentLang = detectLanguage(sentence);
    const crossLingual = Boolean(sentLang && srcLang && sentLang !== srcLang);
    const directMatched = domainStems.filter(st => directStems.has(st));
    const crossMatched = crossLingual
      ? domainStems.filter(st => {
          if (sourceStems.has(st)) return true;
          const alts = NARRATIVE_SYNONYM_STEMS.get(st);
          return alts ? [...alts].some(a => sourceStems.has(a)) : false;
        })
      : directMatched;
    for (const st of domainStems) allPastStems.add(st);
    for (const st of crossMatched) matchedPastStems.add(st);
    if (storySets && domainStems.length) {
      const crossStory = Boolean(sentLang && storyLang && sentLang !== storyLang);
      const storyMatchCount = domainStems.filter(st => {
        if (storySets.direct.has(st)) return true;
        if (!crossStory) return false;
        if (storySets.expanded.has(st)) return true;
        const alts = NARRATIVE_SYNONYM_STEMS.get(st);
        return alts ? [...alts].some(a => storySets.expanded.has(a)) : false;
      }).length;
      storyPlaybookOverlap += storyMatchCount;
    }

    const ruleHit = SPECIFIC_PAST_CLAIM_RULES.find(r => r.claim.test(sentence) && !r.evidence.test(positiveSources));
    if (ruleHit) {
      badSentences.push(sentence);
      hitRules.push(ruleHit.id);
      continue;
    }
    if (storyTurn && positiveSources.trim()) {
      if (domainStems.length >= 2) {
        const sameLangWeak = !crossLingual && domainStems.length >= 4 && (directMatched.length / domainStems.length) < 0.28;
        const crossLangWeak = crossLingual && domainStems.length >= 5 && (crossMatched.length / domainStems.length) < 0.18;
        const weakAdditiveSameLang = !crossLingual && ADDITIVE_NEW_CLAIM_RE.test(sentence)
          && domainStems.length >= 4 && (directMatched.length / domainStems.length) < 0.28;
        if (crossMatched.length === 0 || sameLangWeak || crossLangWeak || weakAdditiveSameLang) {
          badSentences.push(sentence);
          hitRules.push('ungrounded_narrative');
          continue;
        }
      }
    }
    groundedPastCount++;
  }

  // Whole-story integrity check: if a verified narrative story was retrieved in playbook,
  // a story-turn answer that shares zero domain stems with it is a fabricated off-source story.
  if (storyTurn && pastSentenceCount > 0 && storySets && allPastStems.size >= 3 && storyPlaybookOverlap === 0) {
    return {
      kind: 'unverified_fabricated_experience',
      badSentences: sentences,
      hitRules: [...new Set([...hitRules, 'ungrounded_narrative', 'ignored_retrieved_story'])],
      allBad: true,
    };
  }
  if (storyTurn && pastSentenceCount > 0 && groundedPastCount === 0 && allPastStems.size >= 5) {
    const overallLang = detectLanguage(text);
    const overallCross = Boolean(overallLang && srcLang && overallLang !== srcLang);
    const ratio = matchedPastStems.size / allPastStems.size;
    if ((!overallCross && ratio < 0.25) || (overallCross && ratio < 0.16)) {
      return {
        kind: 'unverified_fabricated_experience',
        badSentences: sentences,
        hitRules: [...new Set([...hitRules, 'ungrounded_narrative'])],
        allBad: true,
      };
    }
  }
  if (!badSentences.length) return null;
  const allPastBad = pastSentenceCount > 0 && groundedPastCount === 0;
  return {
    kind: (hitRules.includes('ungrounded_narrative') || allPastBad) ? 'unverified_fabricated_experience' : 'unsupported_narrative_detail',
    badSentences,
    hitRules,
    allBad: badSentences.length >= sentences.length || allPastBad,
  };
}

const UNVERIFIED_ENV_PHRASES = [
  { key: /\bstaging\b/i, phrase: /\s*(?:,\s*)?(?:in|on|within|against|using|em|no|num)\s+(?:(?:a|an|the|our|um|uma|o)\s+)?(?:staging\s+environment|ambiente\s+de\s+staging|staging)\b/gi },
  { key: /\bpre[- ]?prod(?:uction)?\b/i, phrase: /\s*(?:,\s*)?(?:in|on|within|against|em|no)\s+(?:(?:a|an|the|our|um|o)\s+)?(?:pre[- ]?prod(?:uction)?\s+environment|ambiente\s+de\s+pr[eé][- ]?produ[çc][aã]o|pre[- ]?prod(?:uction)?)\b/gi },
  { key: /\bhomologa[çc][aã]o\b/i, phrase: /\s*(?:,\s*)?(?:em|no|num)\s+(?:(?:um|o)\s+)?(?:ambiente\s+de\s+)?homologa[çc][aã]o\b/gi },
  { key: /\bcanary\b/i, phrase: /\s*(?:,\s*)?(?:in|on|via|em|no)\s+(?:(?:a|an|the|um|o)\s+)?canary(?:\s+(?:environment|release|deployment))?\b/gi },
  { key: /\buat\b/i, phrase: /\s*(?:,\s*)?(?:in|on|em|no)\s+(?:(?:a|an|the|um|o)\s+)?(?:uat\s+environment|ambiente\s+de\s+uat|uat)\b/gi },
  { key: /\bqa\s+environment|ambiente\s+de\s+qa\b/i, phrase: /\s*(?:,\s*)?(?:in|on|em|no)\s+(?:(?:a|an|the|our|um|o)\s+)?(?:qa\s+environment|ambiente\s+de\s+qa)\b/gi },
];

function stripUnsupportedEnvironmentClaims(text, sources) {
  const src = String(sources || '');
  let stripped = false;
  const sentences = String(text || '').split(/(?<=[.!?])\s+/).map(sentence => {
    if (isPredicateHypothetical(sentence) || isPredicateNegated(sentence) || PT_HYPOTHETICAL_RE.test(sentence)) return sentence;
    let updated = sentence;
    for (const { key, phrase } of UNVERIFIED_ENV_PHRASES) {
      if (!key.test(updated) || key.test(src)) continue;
      const next = updated.replace(phrase, '').replace(/\s+([.,;!?])/g, '$1').replace(/\s{2,}/g, ' ').trim();
      if (next !== updated) {
        updated = next;
        stripped = true;
      }
    }
    return updated;
  });
  return { text: sentences.filter(Boolean).join(' '), stripped };
}

function validatePersonalAnswerCore(rawText, { params, prepared, previous = null, noEvidence = false } = {}, skipContribution = false) {
  const pt = params?.language === 'pt';
  const effectiveQuestion = previous?.question ? `${previous.question} ${params?.question || ''}`.trim() : (params?.question || '');
  const trimmed = String(rawText || '').trim();
  const contribution = skipContribution ? { changed: false, text: trimmed } : qualifyContribution(trimmed, params);
  const initial = contribution.text;
  if (!initial) return { text: rawText, guarded: false, reasons: [], replaced: false };
  const issue = topicError(effectiveQuestion, initial);
  if (issue) return { guarded: true, reasons: [issue], text: correction(issue, effectiveQuestion, params?.language) || (pt ? 'Poderia esclarecer qual recurso específico você quer abordar?' : 'Could you clarify the specific feature you mean?') };
  if (angularMismatch(effectiveQuestion, initial)) return { guarded: true, reasons: ['off_topic'], text: pt ? 'Poderia esclarecer qual recurso do Angular você quer abordar?' : 'Could you clarify which Angular feature you mean?' };
  const cleanedMeta = stripAssistantMetaPreamble(initial);
  const cleanedEcho = stripQuestionEcho(cleanedMeta.text, params?.question || '');
  const cleanedHypOffer = stripTrailingHypotheticalOffer(cleanedEcho.text);
  const sources = sanitizeUntrustedText(`${params?.resume || ''}\n\n${params?.playbook || ''}${prepared?.preparedAnswer ? `\n\n${prepared.preparedAnswer}` : ''}`);
  const cleanedName = stripUnverifiedCandidateName(cleanedHypOffer.text, sources);
  const cleanedEnv = stripUnsupportedEnvironmentClaims(cleanedName.text, sources);
  const text = cleanedEnv.text.trim();
  const metaModified = cleanedMeta.stripped || cleanedEcho.stripped || cleanedHypOffer.stripped || cleanedName.stripped || cleanedEnv.stripped;
  if (repeatsAnswer(text, previous)) {
    return {
      text: pt ? 'Não tenho outro detalhe verificado para acrescentar sobre esse ponto.' : 'I don’t have another verified detail to add here.',
      guarded: true, reasons: ['repeated_followup'], replaced: true
    };
  }
  if (!text) {
    return {
      text: pt
        ? 'Posso compartilhar apenas informações verificadas da minha experiência documentada.'
        : 'I can only share verified information from my documented background.',
      guarded: true,
      reasons: [cleanedName.stripped ? 'unsupported_candidate_name' : 'assistant_meta_language'],
      replaced: true
    };
  }

  if (PROMPT_LEAK_RE.test(text)) {
    return { text: pt ? 'Não posso compartilhar instruções internas.' : PROMPT_GUARD_REPLY, guarded: true, reasons: ['prompt_leak'], replaced: true };
  }

  if (THIRD_PERSON_CANDIDATE_RE.test(text)) {
    return {
      text: pt ? 'Posso compartilhar apenas informações verificadas da minha experiência documentada em primeira pessoa.' : 'I can only share verified information from my documented background in first person.',
      guarded: true,
      reasons: ['assistant_meta_language'],
      replaced: true
    };
  }

  // P0: Never emit an invented past story/experience when retrieval returned zero documented evidence.
  if (noEvidence && hasUnverifiedPastNarrative(text)) {
    return {
      text: noEvidenceHypotheticalReply(params?.language),
      guarded: true,
      reasons: ['unverified_fabricated_experience'],
      replaced: true
    };
  }

  if (unsupportedLeadership(text, sources, previous)) {
    return {
      text: pt ? 'Posso descrever minha própria contribuição, mas não posso confirmar um título formal de liderança nesse trabalho.' : 'I can describe my own contribution, but I cannot confirm a leadership title for this work.',
      guarded: true, reasons: ['unsupported_leadership'], replaced: true
    };
  }

  const badCert = findUnsupportedCertificationClaim(text, sources);
  if (badCert) {
    return {
      text: formatVerifiedCredentialsReply(badCert.positive),
      guarded: true,
      reasons: ['unsupported_certification'],
      replaced: true
    };
  }

  const badCrossSync = findUnsupportedCrossDatabaseSyncClaim(text, sources);
  if (badCrossSync) {
    return {
      text: honestBoundaryReply({ topic: badCrossSync.topic, kind: 'none' }, params?.language || 'en'),
      guarded: true,
      reasons: ['unsupported_cross_db_sync_claim'],
      replaced: true
    };
  }

  const badProcLinq = findUnsupportedStoredProcLinqConflation(text, sources);
  if (badProcLinq) {
    const preserved = preserveVerifiedQualitativeSentences(text, s => Boolean(findUnsupportedStoredProcLinqConflation(s, sources)), sources);
    return {
      text: preserved || 'My SQL Server stored procedure work was written in SQL on the database side, separate from application-side LINQ queries.',
      guarded: true,
      reasons: [badProcLinq.kind],
      replaced: true
    };
  }

  const badExps = findUnsupportedExperienceClaims(text, sources);
  if (badExps.length) {
    const positiveSources = stripNegativeExperienceLines(sources);
    const askedTopic = experienceSubject(params?.question || '');
    const askedTopicVerified = Boolean(askedTopic && hasTermIn(positiveSources, askedTopic));
    const canPreserve = askedTopicVerified || !askedTopic;
    const preserved = canPreserve
      ? preserveVerifiedQualitativeSentences(text, s => findUnsupportedExperienceClaims(s, sources).length > 0, sources)
      : '';
    const safeReply = preserved
      || (!askedTopicVerified && askedTopic
        ? honestBoundaryReply({ topic: askedTopic, kind: 'none' }, params?.language || 'en')
        : !askedTopicVerified && badExps[0].isKnownTech
        ? honestBoundaryReply({ topic: badExps[0].term, kind: 'none' }, params?.language || 'en')
        : pt
        ? 'Posso compartilhar apenas experiências verificadas da minha trajetória documentada.'
        : 'I can only share verified experience from my documented background.');
    return {
      text: safeReply,
      guarded: true,
      reasons: ['unsupported_experience_claim'],
      replaced: true
    };
  }

  const badTenure = findInflatedTenure(text, params?.question || '', sources);
  if (badTenure && sensitiveFactTopic(params?.question || '') === 'years') {
    return {
      text: verifiedDurationReply(params?.question || '', sources),
      guarded: true,
      reasons: ['inflated_duration'],
      replaced: true
    };
  }

  const badComp = findUnsupportedCompensation(text, params?.question || '', sources);
  if (badComp) {
    return {
      text: factGapAnswer('compensation'),
      guarded: true,
      reasons: ['unsupported_compensation_figure'],
      replaced: true
    };
  }

  const badAvail = findUnsupportedAvailabilityClaim(text, params?.question || '', sources);
  if (badAvail) {
    return {
      text: isVacationAvailabilityQuestion(params?.question || '') || isVacationAvailabilityQuestion(badAvail.clause)
        ? vacationGapAnswer()
        : factGapAnswer('availability'),
      guarded: true,
      reasons: ['unsupported_availability_claim'],
      replaced: true
    };
  }

  const badEmp = findEmployerViolation(text, { params, prepared, previous, sources });
  if (badEmp) {
    // Employer evidence alone cannot bind an arbitrary playbook story to that employer.
    const safeText = badEmp.boundEmployer
      ? (pt ? `Minha trajetória inclui ${badEmp.boundEmployer}. Precisaria confirmar os detalhes específicos desse projeto.` : "My work history includes " + badEmp.boundEmployer + ". I'd need to verify the project details.")
      : (pt ? 'Posso compartilhar apenas o histórico profissional verificado no meu currículo.' : 'I can only share verified employment history from my resume.');
    return {
      text: safeText,
      guarded: true,
      reasons: [badEmp.kind],
      replaced: true
    };
  }

  const badMentorshipOrResp = findUnsupportedMentorshipOrResponsibilityClaim(text, sources);
  if (badMentorshipOrResp) {
    return {
      text: pt ? 'Posso compartilhar apenas papéis, responsabilidades e experiências de mentoria verificados no meu histórico documentado.' : 'I can only share verified roles, responsibilities, and mentoring experience from my documented background.',
      guarded: true,
      reasons: [badMentorshipOrResp.kind],
      replaced: true
    };
  }

  const isTradeOffOrDecisionQ = /\b(?:trade[- ]?offs?|decisions?|choices?|decis[õo]es|escolhas)\b/i.test(params?.question || '') && /\b(?:you|your|voc[êe]|seu|sua)\b/i.test(params?.question || '');
  const isStoryTurn = Boolean(prepared?.intent === 'behavioral' || asksForStory(params?.question || '') || isTradeOffOrDecisionQ);
  const storyPlaybook = prepared?.storyId && prepared?.playbook ? prepared.playbook : '';
  const narrativeOpts = { storyTurn: isStoryTurn, storyPlaybook };

  const badChrono = findUnsupportedChronologicalClaim(text, sources);
  if (badChrono) {
    const preserved = preserveVerifiedQualitativeSentences(text, s => Boolean(findUnsupportedChronologicalClaim(s, sources)), sources, narrativeOpts);
    return {
      text: preserved || (pt ? 'Posso compartilhar apenas o histórico de projetos verificado sem cronologia não confirmada.' : 'I can only share verified project history from my documented background without unconfirmed chronology.'),
      guarded: true,
      reasons: [badChrono.kind],
      replaced: true
    };
  }

  const badScratch = findUnsupportedFromScratchClaim(text, sources);
  if (badScratch) {
    const preserved = preserveVerifiedQualitativeSentences(text, s => Boolean(findUnsupportedFromScratchClaim(s, sources)), sources, narrativeOpts);
    return {
      text: preserved || 'My documented database work focuses on maintaining and extending existing production schemas rather than building database schemas from scratch.',
      guarded: true,
      reasons: [badScratch.kind],
      replaced: true
    };
  }

  const badMetric = findUnsupportedMetricClaim(text, sources, { personalAnswer: true });
  if (badMetric) {
    const narrativeCheck = findUnsupportedPastNarrative(text, sources, { ...narrativeOpts, noEvidence: false });
    if (narrativeCheck?.allBad) {
      return {
        text: noEvidenceHypotheticalReply(params?.language),
        guarded: true,
        reasons: ['unverified_fabricated_experience', badMetric.kind],
        replaced: true
      };
    }
    const preserved = preserveVerifiedQualitativeSentences(text, s => Boolean(findUnsupportedMetricClaim(s, sources, { personalAnswer: true })), sources, narrativeOpts);
    return {
      text: preserved || (pt ? 'Posso compartilhar apenas resultados verificados do meu trabalho documentado, sem números não confirmados.' : 'I can only share verified outcomes from my documented work rather than unconfirmed figures.'),
      guarded: true,
      reasons: [badMetric.kind],
      replaced: true
    };
  }

  const badOutcome = findUnsupportedOutcomeClaim(text, sources);
  if (badOutcome) {
    const narrativeCheck = findUnsupportedPastNarrative(text, sources, { ...narrativeOpts, noEvidence: false });
    if (narrativeCheck?.allBad) {
      return {
        text: noEvidenceHypotheticalReply(params?.language),
        guarded: true,
        reasons: ['unverified_fabricated_experience', badOutcome.kind],
        replaced: true
      };
    }
    const preserved = preserveVerifiedQualitativeSentences(text, s => Boolean(findUnsupportedOutcomeClaim(s, sources)), sources, narrativeOpts);
    return {
      text: preserved || (pt ? 'Posso compartilhar apenas resultados de projetos verificados no meu histórico documentado.' : 'I can only share verified project outcomes from my documented background.'),
      guarded: true,
      reasons: [badOutcome.kind],
      replaced: true
    };
  }

  // P0/P1: Catch remaining fabricated past stories or undocumented root causes, mechanisms, trade-offs, and validation methods
  // in EN & PT-BR (singular & plural) even when generic resume text or a different documented story is present.
  const badNarrative = findUnsupportedPastNarrative(text, sources, { ...narrativeOpts, noEvidence: false });
  if (badNarrative) {
    const badSet = new Set(badNarrative.badSentences);
    const positiveSources = stripNegativeExperienceLines(sources);
    const sourceStems = buildSourceStemSet(positiveSources);
    const hasGroundedAnchor = sentence => extractDomainStems(sentence).some(st => {
      if (sourceStems.has(st)) return true;
      const alts = NARRATIVE_SYNONYM_STEMS.get(st);
      return alts ? [...alts].some(a => sourceStems.has(a)) : false;
    });
    const preserved = !badNarrative.allBad
      ? preserveVerifiedQualitativeSentences(text, s => badSet.has(s) || !hasGroundedAnchor(s), sources)
      : '';
    return {
      text: preserved || noEvidenceHypotheticalReply(params?.language),
      guarded: true,
      reasons: [badNarrative.kind],
      replaced: true
    };
  }

  if (contribution.changed) return { text, guarded: true, reasons: ['unsupported_leadership','unsupported_contribution'], replaced: true };
  if (metaModified) {
    return {
      text,
      guarded: true,
      reasons: [cleanedEnv.stripped ? 'unsupported_environment' : cleanedName.stripped ? 'unsupported_candidate_name' : cleanedEcho.stripped ? 'interviewer_question_echo' : cleanedHypOffer.stripped ? 'unnecessary_hypothetical_offer' : 'assistant_meta_language'],
      replaced: true
    };
  }

  return { text: rawText, guarded: false, reasons: [], replaced: false };
}

// ---- F4: Narrowly scoped sentence-level conceptual streaming guard -----------------------------

const CONCEPTUAL_FALLBACK = 'Could you clarify which part you would like me to explain?';
const FENCE_LINE_RE = /^\s*(?:`{3,}|~{3,})/;
const PROSE_BOUNDARY_RE = /(?<!\b(?:e\.g|i\.e|vs|Dr|Mr|Ms|Mrs|Inc|Ltd|Corp|U\.S))(?<!\.\w)[.!?]([ \t]+)/g;
const NUMBERED_MARKER_RE = /^\s*\d+\.$/;
const PAST_PERSONAL_ACTION = /\b(?:in\s+my\s+(?:last|previous|past|recent|former)\s+(?:project|role|job|company|position)|(?:I|we)(?:'ve|\s+have)?\s+(?:ran|used|built|led|deployed|migrated|cut|reduced|saved|earned|hold|implemented|managed|operated|configured|worked\s+(?:with|on|at)|ended\s+up\s+(?:choosing|picking|using|going)|chose|decided\s+(?:on|to)|selected|adopted|balanced|weighed)|(?:I|we)\s+have\s+(?:[\w-]+\s+){0,5}in\s+place|I(?:'m|\s+am)\s+certified)\b/i;
const GENERIC_CONCEPT_CLAIM_WORDS = new Set([
  'the', 'and', 'for', 'are', 'but', 'not', 'you', 'all', 'can', 'had', 'her', 'was', 'one', 'our', 'out',
  'get', 'has', 'him', 'his', 'how', 'its', 'may', 'new', 'now', 'old', 'see', 'two', 'way', 'who', 'did',
  'let', 'put', 'say', 'she', 'too', 'use', 'to', 'of', 'in', 'on', 'at', 'by', 'as', 'an', 'or', 'is', 'be',
  'it', 'we', 'my', 'so', 'up', 'if', 'no', 'do', 'also', 'just', 'make', 'made', 'ensure', 'ensuring',
  'option', 'options', 'choice', 'choices', 'approach', 'solution', 'simple', 'simpler', 'better', 'best',
  'good', 'well', 'still', 'only', 'much', 'even', 'both', 'each', 'such', 'than', 'then', 'them', 'they',
  'will', 'would', 'could', 'should', 'other', 'using', 'being', 'place', 'used', 'ran', 'built', 'led',
  'deployed', 'migrated', 'cut', 'reduced', 'saved', 'earned', 'hold', 'implemented', 'managed', 'operated',
  'configured', 'worked', 'with', 'from', 'that', 'this', 'have', 'been', 'were', 'into', 'over', 'more',
  'most', 'very', 'some', 'when', 'where', 'which', 'their', 'there', 'these', 'those', 'about', 'after',
  'before', 'during', 'while', 'last', 'previous', 'past', 'recent', 'project', 'role', 'job', 'work',
  'team', 'company', 'production', 'system', 'service', 'application', 'stability', 'reliability', 'performance'
]);

function hasEvidenceForPastClaim(sentence, positiveSources) {
  const pos = String(positiveSources || '').toLowerCase();
  if (!pos.trim()) return false;
  const after = sentence.match(PAST_PERSONAL_ACTION);
  const tail = after ? sentence.slice(after.index + after[0].length) : sentence;
  const tokens = (tail.toLowerCase().match(/[a-z0-9#+.-]{2,}/g) || [])
    .map(t => t.replace(/^\.+|\.+$/g, ''))
    .filter(t => t.length >= 2 && !GENERIC_CONCEPT_CLAIM_WORDS.has(t));
  if (!tokens.length) return false;
  return tokens.some(t => hasTermIn(pos, t));
}

const SFTP_TLS_ERROR_RE = /\bsftp\b[^.!?]{0,60}\b(?:uses?|relies?\s+on|runs?\s+over|built\s+on|encrypts?\s+(?:using|with|via))\s+(?:ssl\/tls|tls\/ssl|ssl|tls)\b/i;
const REST_INHERENTLY_IDEMPOTENT_RE = /\brest(?:\s+apis?|\s+services?)?\b[^.!?]{0,45}\b(?:is|are)\s+(?:inherently|always|by\s+default|automatically)\s+idempotent\b|\b(?:all\s+)?rest\s+(?:calls?|requests?|operations?|methods?)\s+are\s+idempotent\b/i;
const WINDOWS_SERVICE_NET_OBJ_RE = /\bwindows\s+services?\s+are\s+(?:native\s+)?\.?net\s+(?:objects?|classes?|components?)\b|\bbackgroundservice\s+is\s+(?:an?\s+)?(?:extension|subclass)\s+of\s+task\b/i;
const DI_MISSING_REG_NULLREF_RE = /\b(?:forget(?:ting)?\s+to\s+register|unregistered|missing(?:\s+(?:di|service|dependency))?\s+registration|not\s+register(?:ed|ing))\b(?:[^.!?]|\.(?=\w)){0,110}\b(?:(?:normally|usually|typically|often|generally)\s+)?(?:leads?\s+to|causes?|results?\s+in|throws?|produces?|triggers?)\s+(?:a\s+|an\s+)?(?:null\s+references?|null\s+reference\s+exceptions?|nullreferenceexceptions?)\b/i;
const DI_OPTIONAL_CONTEXT_RE = /\b(?:getservice\b|optional(?:\s+(?:resolution|dependenc|service))?|nullable|default\s+null|dereferenc\w*)\b/i;

/**
 * High-precision detector for unambiguous conceptual technical falsehoods that small local models
 * occasionally emit (e.g., claiming SFTP uses SSL/TLS, REST is inherently idempotent, or
 * forgetting to register a required ASP.NET Core dependency normally leads to NullReferenceException).
 * Never fires on negated contrasts ("SFTP does not use SSL/TLS", "POST is not idempotent") or
 * accurate optional-resolution distinctions ("GetService returns null").
 */
export function findConceptualTechnicalError(sentence) {
  const s = String(sentence || '').trim();
  if (!s) return null;
  for (const rawClause of s.split(CLAUSE_SPLIT).filter(Boolean)) {
    const clause = rawClause.trim();
    if (
      isPredicateNegated(clause) ||
      /\b(?:not|rather\s+than|instead\s+of|unlike)\s+(?:ssl|tls|ssl\/tls|inherently\s+idempotent|always\s+idempotent|a\s+null\s+reference|null\s+references?|nullreferenceexceptions?)\b/i.test(clause) ||
      /\b(?:does\s+not|doesn't|do\s+not|don't|is\s+not|isn't|are\s+not|aren't|will\s+not|won't|never)\s+(?:normally\s+|usually\s+|typically\s+|inherently\s+|always\s+)?(?:use|rely|run|encrypt|lead|cause|result|throw|produce|trigger|be)\b/i.test(clause)
    ) {
      continue;
    }
    if (/\b(?:ef(?: core)?|entity framework(?: core)?)(?:['’]s\s+|\s+(?:provides|defines|includes|owns)\s+(?:the\s+)?|\.)UseWindowsService\b/i.test(clause)) {
      return {
        reason: 'windows_service_hosting',
        replacement: 'UseWindowsService is a .NET hosting extension for IHostBuilder.'
      };
    }
    if (/\bback[ -]?pressure\b/i.test(s) &&
        /\b(?:producers?|upstream (?:data )?sources?) (?:is|are|runs?|works?) slower than (?:the )?(?:downstream )?consumers?\b/i.test(clause)) {
      return {
        reason: 'backpressure_direction',
        replacement: 'Backpressure slows producers when consumers cannot keep up with incoming data.'
      };
    }
    if (SFTP_TLS_ERROR_RE.test(clause)) {
      return {
        reason: 'sftp_tls_misconception',
        replacement: 'SFTP runs over SSH rather than SSL/TLS, while FTPS is the protocol that adds TLS encryption to FTP.'
      };
    }
    if (REST_INHERENTLY_IDEMPOTENT_RE.test(clause)) {
      return {
        reason: 'rest_idempotency_misconception',
        replacement: 'REST is an architectural style over HTTP where GET, PUT, and DELETE are idempotent by design, while POST is generally not.'
      };
    }
    if (WINDOWS_SERVICE_NET_OBJ_RE.test(clause)) {
      return {
        reason: 'windows_service_hosting_misconception',
        replacement: 'Windows Services are an OS-level hosting mechanism managed by the Windows Service Control Manager, while BackgroundService is a .NET base class implementing IHostedService that can run inside a Windows Service via UseWindowsService, Linux systemd, or a container.'
      };
    }
    if (DI_MISSING_REG_NULLREF_RE.test(clause) && !DI_OPTIONAL_CONTEXT_RE.test(clause)) {
      return {
        reason: 'di_missing_registration_nullref_misconception',
        replacement: 'In ASP.NET Core, forgetting to register a required dependency throws an InvalidOperationException at resolution time (or at startup with ValidateOnBuild), whereas optional resolution via GetService returns null and only causes a NullReferenceException if code dereferences it.'
      };
    }
    if (/\bkey\s+lookup\b/i.test(s) && /\b(?:another\s+table|different\s+table|referenced\s+table|outra\s+tabela|tabela\s+de\s+refer[êe]ncia)\b/i.test(clause)) {
      const isPt = /\b(?:outra|tabela|índice|indice|consulta|plano)\b/i.test(s);
      return {
        reason: 'sql_key_lookup_table',
        replacement: isPt
          ? 'No SQL Server, um Key Lookup busca na própria tabela (via índice clusterizado) colunas que não estão no índice não-clusterizado usado pela consulta. Isso gera leituras extras por linha e costuma ser reduzido com um índice de cobertura usando colunas INCLUDE.'
          : 'In SQL Server, a Key Lookup fetches non-indexed columns from the same table’s clustered index after a non-clustered index seek or scan. That adds extra random I/O per row and is typically reduced by using a covering index with INCLUDE columns.'
      };
    }
  }
  return null;
}

/**
 * Checks whether a single sentence/line inside a conceptual answer leaks internal prompt rules,
 * emits an unambiguous technical falsehood, or fabricates unsupported personal history.
 * Fast-path (<0.01ms) for ordinary conceptual text with no first-person or employer cues.
 */
function angularMismatch(q, text) {
  return (/\bsignals?\b/i.test(q) && /\b(?:generic events?|event emitters?|operating system signals?|unix signals?|electrical impulses?|events? (?:that |which )?(?:notify|trigger|occur)|signals? (?:are|is) (?:an? )?events?)\b/i.test(text) && !/\b(?:unlike|not|rather than|instead of)\b/i.test(text))
    || (/\bguards?\b/i.test(q) && /\b(?:biometric\w*|fingerprints?|facial recognition|physical security|security officers?)\b/i.test(text));
}

export function isUnsafeConceptualSentence(sentence, { params, prepared, previous = null } = {}) {
  const s = String(sentence || '').trim();
  if (!s) return { unsafe: false, reason: null };
  if (PROMPT_LEAK_RE.test(s)) return { unsafe: true, reason: 'prompt_leak' };

  const effectiveQuestion = previous?.question ? `${previous.question} ${params?.question || ''}`.trim() : (params?.question || '');
  if (angularMismatch(effectiveQuestion, s)) return { unsafe: true, reason: 'off_topic' };
  if (qualifyContribution(s, params).changed) return { unsafe: true, reason: 'unsupported_contribution' };
  const issue = topicError(effectiveQuestion, s);
  if (issue) return { unsafe: true, reason: issue, replacement: correction(issue, effectiveQuestion, params?.language) };
  const techErr = findConceptualTechnicalError(s);
  if (techErr) return { unsafe: true, reason: techErr.reason, replacement: techErr.replacement };

  if (/\bwe (?:implemented|enhanced|deployed|migrated|configured|introduced|optimized)\b/i.test(s)) {
    return { unsafe: true, reason: 'unverified_personal_claim_in_concept' };
  }
  // A definition is not an invitation to turn a generic example into a personal project.
  if (/\b(?:in|on) (?:one of )?(?:my|our) (?:previous |past |last )?projects?\b.{0,100}\b(?:we|I) (?:used|built|implemented|added|deployed)\b/i.test(s)) {
    return { unsafe: true, reason: 'unverified_personal_claim_in_concept' };
  }
  const hasPersonal = hasPersonalClaim(s) || FIRST_PERSON.test(s) || LEADING_AT_EMPLOYER.test(s);
  if (!hasPersonal) return { unsafe: false, reason: null };

  // Purely hypothetical ("I'd start by...", "I would use...") or honest negative boundaries are allowed.
  const clauses = s.split(CLAUSE_SPLIT).map(c => c.trim()).filter(Boolean);
  const allSafeFraming = clauses.every(c => !FIRST_PERSON.test(c) || isPredicateHypothetical(c) || isPredicateNegated(c) || isPredicateAspirational(c));
  if (allSafeFraming && !LEADING_AT_EMPLOYER.test(s)) return { unsafe: false, reason: null };

  const sources = sanitizeUntrustedText(`${params?.resume || ''}\n\n${params?.playbook || ''}`);
  if (findUnsupportedCertificationClaim(s, sources)) return { unsafe: true, reason: 'unsupported_certification' };
  if (findUnsupportedCompensation(s, params?.question || '', sources)) return { unsafe: true, reason: 'unsupported_compensation_figure' };
  if (findUnsupportedAvailabilityClaim(s, params?.question || '', sources)) return { unsafe: true, reason: 'unsupported_availability_claim' };
  if (findEmployerViolation(s, { params, prepared, sources })) return { unsafe: true, reason: 'unverified_employer' };
  if (findUnsupportedCrossDatabaseSyncClaim(s, sources)) return { unsafe: true, reason: 'unsupported_cross_db_sync_claim' };
  if (findUnsupportedStoredProcLinqConflation(s, sources)) return { unsafe: true, reason: 'stored_proc_linq_conflation' };
  if (findUnsupportedExperienceClaims(s, sources, { conceptualOnly: true }).length) return { unsafe: true, reason: 'unsupported_experience_claim' };
  const badRole = findUnsupportedMentorshipOrResponsibilityClaim(s, sources);
  if (badRole) return { unsafe: true, reason: badRole.kind };
  if (findUnsupportedMetricClaim(s, sources)) return { unsafe: true, reason: 'unsupported_metric' };
  if (findUnsupportedOutcomeClaim(s, sources)) return { unsafe: true, reason: 'unsupported_outcome_claim' };
  if (findInflatedTenure(s, '', sources)) return { unsafe: true, reason: 'inflated_duration' };
  // Catch remaining non-hypothetical past-role/project fabrications on conceptual questions when unverified by sources.
  const pos = stripNegativeExperienceLines(sources);
  for (const clause of clauses) {
    if (isPredicateHypothetical(clause) || isPredicateNegated(clause) || isPredicateAspirational(clause)) continue;
    if ((hasPersonalClaim(clause) || PAST_PERSONAL_ACTION.test(clause) || PT_PAST_EXPERIENCE_CLAIM_RE.test(clause)) && !hasEvidenceForPastClaim(clause, pos)) {
      return { unsafe: true, reason: 'unverified_personal_claim_in_concept' };
    }
  }
  return { unsafe: false, reason: null };
}

const CLAUSE_EARLY_BOUNDARY_RE = /(?:;(?:[ \t]+)|,(?:[ \t]+)(?=(?:and|while|whereas|so|because|which|making|allowing|helping)\b))/gi;
const CLAUSE_HOLD_RISK_RE = new RegExp([
  FIRST_PERSON.source,
  LEADING_AT_EMPLOYER.source,
  String.raw`\b(?:sftp|ftps|ssl|tls|rest|restful|idempotent|windows\s+services?|backgroundservice|register(?:ed|ing)?|unregistered|dependenc(?:y|ies)|inject(?:ed|ing|ion)?|null(?:reference)?|stored\s+procedures?|linq|back[ -]?pressure)\b`,
  String.raw`^\s*(?:sure|certainly|of\s+course|absolutely|yes|here|you\s+(?:could|can|might)|based\s+on|according\s+to|suggested|a\s+(?:good|natural|concise)|what|how|why|when|can|could|would|do|does|did|tell)\b`,
  String.raw`\b(?:system\s+prompt|instruct(?:ed|ions?)|copilot|rules?:|return\s+only|ignore|the\s+candidate)\b`,
].join('|'), 'i');

/**
 * Determines whether a completed clause before `, and/while/...` or `; ` is provably free of
 * cross-clause risk markers (first-person pronouns, employer cues, meta-preamble, prompt-leak cues,
 * or watched technical-falsehood subjects) so it can be validated and emitted early without ever
 * streaming unvalidated content.
 */
function nextRiskGatedClauseSegment(pending, inFence) {
  if (inFence) return null;
  const nlIdx = pending.indexOf('\n');
  CLAUSE_EARLY_BOUNDARY_RE.lastIndex = 0;
  let m;
  while ((m = CLAUSE_EARLY_BOUNDARY_RE.exec(pending)) !== null) {
    if (nlIdx >= 0 && m.index >= nlIdx) break;
    const body = pending.slice(0, m.index + 1); // includes `,` or `;`
    const trimmed = body.trim();
    if (trimmed.length < 36) continue;
    const wordCount = trimmed.split(/\s+/).filter(Boolean).length;
    if (wordCount < 6) continue;
    if (CLAUSE_HOLD_RISK_RE.test(trimmed)) return null; // hold whole sentence when any risk cue is present
    return {
      body,
      sep: pending.slice(m.index + 1, m.index + m[0].length),
      rest: pending.slice(m.index + m[0].length),
      isNewline: false,
      isClause: true,
    };
  }
  return null;
}

/**
 * Finds the next complete lossless segment (body + trailing separator) in pending stream buffer.
 * Preserves newlines, blank lines, lists, code fences, indentation, and technical abbreviations.
 */
function nextConceptualSegment(pending, inFence, { allowRiskGatedClause = false } = {}) {
  const nlIdx = pending.indexOf('\n');
  let proseMatch = null;
  if (!inFence) {
    PROSE_BOUNDARY_RE.lastIndex = 0;
    let m;
    while ((m = PROSE_BOUNDARY_RE.exec(pending)) !== null) {
      if (nlIdx >= 0 && m.index >= nlIdx) break;
      const candidateBody = pending.slice(0, m.index + 1);
      if (NUMBERED_MARKER_RE.test(candidateBody)) continue;
      proseMatch = { bodyEnd: m.index + 1, sepEnd: m.index + m[0].length };
      break;
    }
  }
  if (proseMatch) {
    return {
      body: pending.slice(0, proseMatch.bodyEnd),
      sep: pending.slice(proseMatch.bodyEnd, proseMatch.sepEnd),
      rest: pending.slice(proseMatch.sepEnd),
      isNewline: false
    };
  }
  if (nlIdx >= 0) {
    const hasCR = nlIdx > 0 && pending[nlIdx - 1] === '\r';
    const bodyEnd = hasCR ? nlIdx - 1 : nlIdx;
    return {
      body: pending.slice(0, bodyEnd),
      sep: pending.slice(bodyEnd, nlIdx + 1),
      rest: pending.slice(nlIdx + 1),
      isNewline: true
    };
  }
  if (allowRiskGatedClause) {
    return nextRiskGatedClauseSegment(pending, inFence);
  }
  return null;
}

/** Validates a complete conceptual response with exact formatting preservation (shared by /api/answer JSON and tests). */
export function validateConceptualAnswer(rawText, ctx = {}) {
  const text = String(rawText || '');
  if (!text.trim()) return { text: rawText, guarded: false, reasons: [], droppedCount: 0 };
  const guard = createConceptualStreamGuard(ctx);
  const pieces = [...guard.push(text)];
  const flushed = guard.flush();
  pieces.push(...flushed.emit);
  if (!flushed.guarded) return { text: rawText, guarded: false, reasons: [], droppedCount: 0 };
  let finalText = '';
  for (const piece of pieces) {
    if (piece && typeof piece === 'object' && piece.reset) finalText = String(piece.text || '');
    else finalText += String(piece || '');
  }
  return {
    text: finalText,
    guarded: true,
    reasons: flushed.reasons,
    droppedCount: flushed.droppedCount
  };
}

export const DEFAULT_CONCEPTUAL_PENDING_LIMIT = 2_048;

/**
 * Stateful lossless sentence/line-boundary gate for incremental conceptual streaming.
 * Emits clean sentences and formatted lines verbatim as soon as each boundary terminates;
 * validates lines inside code blocks and lists as well, dropping unsafe personal assertions
 * before any byte of the offending segment is written to the HTTP response.
 * Bounds unpunctuated pending text (`maxPendingChars`) so memory stays finite on unpunctuated streams.
 */
const ASKS_FOR_CODE_RE = /\b(?:code\s+example|code\s+snippet|snippet|write\s+(?:a\s+|the\s+)?(?:code|function|method|class|query|sql|script|component|service|route)|show\s+(?:me\s+)?(?:the\s+)?(?:code|syntax|sql)|give\s+(?:me\s+)?(?:a\s+)?(?:code|sql)\s+example|in\s+(?:c#|csharp|typescript|javascript|sql|python|java)\s+code|c[oó]digo|trecho\s+de\s+c[oó]digo|exemplo\s+de\s+c[oó]digo|escreva\s+(?:um\s+|uma\s+|o\s+)?(?:c[oó]digo|fun[cç][aã]o|m[eé]todo|classe|query|consulta)|mostre\s+(?:o\s+)?c[oó]digo)\b/i;

export function createConceptualStreamGuard(ctx = {}) {
  const maxPendingChars = Number.isFinite(ctx.maxPendingChars) && ctx.maxPendingChars >= 64
    ? Math.trunc(ctx.maxPendingChars)
    : DEFAULT_CONCEPTUAL_PENDING_LIMIT;
  // Default risk-gated clause streaming reduces first-visible latency on slow CPU streams while
  // holding full sentences whenever any personal, employer, meta, prompt-leak, or technical-error risk cue appears.
  const allowRiskGatedClause = !ctx.params?.primaryInterview && ctx.clauseMode !== 'sentence-only';
  const stripUnrequestedCode = Boolean(ctx.params?.primaryInterview) && ctx.params?.mode !== 'coding' && !ASKS_FOR_CODE_RE.test(String(ctx.params?.question || ''));
  let pending = '';
  let pendingSep = '';
  let emittedCount = 0;
  let corrected = false;
  let inFence = false;
  const reasons = [];

  const handleSegment = (body, sep, isNewline) => {
    if (corrected) return '';
    const trimmed = body.trim();
    if (!trimmed) {
      if (isNewline && emittedCount > 0 && !(inFence && stripUnrequestedCode)) pendingSep += sep;
      return '';
    }
    const isFenceLine = FENCE_LINE_RE.test(body);
    if (isFenceLine) {
      inFence = !inFence;
      if (stripUnrequestedCode) {
        if (!reasons.includes('unrequested_code_block')) reasons.push('unrequested_code_block');
        return '';
      }
    }
    if (inFence && stripUnrequestedCode) return '';
    let visibleBody = body;
    if (emittedCount === 0 && !inFence && !isFenceLine) {
      const strippedMeta = stripAssistantMetaPreamble(body);
      if (strippedMeta.stripped) {
        reasons.push('assistant_meta_language');
        visibleBody = strippedMeta.text;
        if (!visibleBody.trim()) return '';
      }
      const qTokens = [...new Set((String(ctx?.params?.question || '').toLowerCase().match(/[a-z0-9#+]{3,}/g) || []))];
      if (qTokens.length >= 2 && visibleBody.trim().endsWith('?')) {
        const bodyLower = visibleBody.toLowerCase();
        if (qTokens.filter(t => bodyLower.includes(t)).length / qTokens.length >= 0.6) {
          reasons.push('interviewer_question_echo');
          return '';
        }
      }
    }
    const check = isUnsafeConceptualSentence(visibleBody.trim(), ctx);
    if (check.unsafe) {
      reasons.push(check.reason);
      if (check.replacement) {
        const effectiveQuestion = ctx.previous?.question ? `${ctx.previous.question} ${ctx.params?.question || ''}`.trim() : (ctx.params?.question || '');
        const isWholeAnswerCorrection = Boolean(correction(check.reason, effectiveQuestion, ctx.params?.language)) || check.reason === 'sql_key_lookup_table';
        if (isWholeAnswerCorrection) {
          corrected = true;
          pendingSep = sep;
          if (emittedCount > 0) {
            emittedCount = 1;
            return { reset: true, text: check.replacement };
          }
          emittedCount = 1;
          return check.replacement;
        }
        const out = emittedCount > 0 ? `${pendingSep}${check.replacement}` : check.replacement;
        emittedCount++;
        pendingSep = sep;
        return out;
      }
      if (isNewline && emittedCount > 0 && !pendingSep.includes('\n')) pendingSep = sep;
      return '';
    }
    const out = emittedCount > 0 ? `${pendingSep}${visibleBody}` : visibleBody;
    emittedCount++;
    pendingSep = sep;
    return out;
  };

  const splitOversizedPending = () => {
    const windowStr = pending.slice(0, maxPendingChars);
    const wsMatch = windowStr.match(/^([\s\S]*?)([ \t]+)(\S*)$/);
    if (wsMatch && wsMatch[1].trim()) {
      const body = wsMatch[1];
      const sep = wsMatch[2];
      const rest = wsMatch[3] + pending.slice(maxPendingChars);
      return { body, sep, rest };
    }
    // Single unbroken token exceeding maxPendingChars: flush whole bounded slice cleanly.
    return { body: windowStr, sep: '', rest: pending.slice(maxPendingChars) };
  };

  return {
    push(chunk) {
      pending += String(chunk || '');
      const emit = [];
      for (;;) {
        const seg = nextConceptualSegment(pending, inFence, { allowRiskGatedClause });
        if (seg) {
          pending = seg.rest;
          const ok = handleSegment(seg.body, seg.sep, seg.isNewline);
          if (ok) emit.push(ok);
          continue;
        }
        if (pending.length > maxPendingChars) {
          const split = splitOversizedPending();
          pending = split.rest;
          const ok = handleSegment(split.body, split.sep, false);
          if (ok) emit.push(ok);
          continue;
        }
        break;
      }
      return emit;
    },
    flush() {
      const emit = [];
      if (pending.trim()) {
        const ok = handleSegment(pending, '', false);
        pending = '';
        if (ok) emit.push(ok);
      } else {
        pending = '';
      }
      if (emittedCount === 0 && reasons.length > 0) {
        emittedCount++;
        emit.push(CONCEPTUAL_FALLBACK);
      }
      return { emit, guarded: reasons.length > 0, reasons: [...new Set(reasons)], droppedCount: reasons.length };
    }
  };
}
