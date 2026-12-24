/**
 * Pure rules about CANDIDATE-OWNED facts. Nothing here reads a dataset, touches the network or calls a model.
 *
 * Boundary: a fact about the candidate (pay, years of experience, credentials, employers, technologies used) may only
 * come from candidate-owned text (resume, playbook, owner-confirmed prepared answers). The job description describes the
 * employer's wishes and is never evidence, so callers must not pass it as a source here.
 */

import { storyUngrounded, experienceSubject } from './interview.mjs';
import { isInstructionInjectionLine, sanitizeUntrustedText } from './untrusted-input.mjs';

// ---------- Unclear (filler-only) input ----------
export const UNCLEAR_REPLY = 'Question unclear — please listen again.';
const FILLER = new Set(['uh', 'um', 'uhm', 'umm', 'er', 'erm', 'eh', 'ah', 'ahh', 'oh', 'hmm', 'hm', 'mm', 'mmm', 'mhm', 'huh',
  'like', 'so', 'well', 'and', 'but', 'or', 'the', 'a', 'an', 'to', 'of', 'it', 'is', 'that', 'this', 'then', 'just', 'actually',
  'basically', 'ok', 'okay', 'yeah', 'right', 'alright', 'ahn', 'hum', 'hã', 'né', 'tipo', 'então']);

/**
 * True when the text has no meaningful word: only hesitation sounds, discourse markers and articles ("the the uh").
 * Any other word keeps the question alive, so short technical questions ("CQRS?", "What is DI?") and real
 * follow-ups ("Why?", "And you?") are preserved.
 */
export function isUnclearQuestion(question) {
  const words = String(question || '').toLowerCase().replace(/\byou know\b|\bi mean\b/g, ' ').match(/[\p{L}\p{N}#+]+/gu) || [];
  return words.every(word => FILLER.has(word));
}

// ---------- Sensitive candidate facts ----------
// Each pattern must describe the CANDIDATE's own attribute. Generic technical questions that merely contain the same words
// ("find the second highest salary", "rate limiting", "degree of parallelism") must not match.
const TOPICS = [
  ['compensation', [
    /\b(?:your|desired|expected|target(?:ed)?|current|present|last|previous|monthly|annual|hourly)\s+(?:\w+\s+){0,2}(?:salary|salaries|compensation|remuneration|wage|pay|package)\b/i,
    /\b(?:salary|compensation|pay|rate)\s+(?:expectations?|range|requirements?|history)\b/i,
    /\b(?:your|desired|expected|target(?:ed)?|current|present)\s+(?:hourly |daily |day |monthly |annual |expected |target(?:ed)? )?rate\b(?!\s*limit)/i,
    /\b(?:about|regarding|discuss(?:ing)?|talk(?:ing)? about)\s+(?:the\s+|your\s+)?(?:salary|salaries|compensation|pay|hourly\s+rate)\b/i,
    /\b(?:is|are)\s+(?:your|the)\s+(?:salary|compensation|pay|rate)\b.{0,20}\b(?:negotiable|flexible|open)\b/i,
    /\b(?:what|which)\s+(?:kind\s+of\s+|type\s+of\s+)?(?:salary|salaries|compensation|remuneration|pay|package|hourly\s+rate|rate)\b.{0,35}\b(?:are\s+you|do\s+you|would\s+you)\b/i,
    /\b(?:you|your)\b.{0,35}\b(?:in\s+terms\s+of|regarding|around|for)\s+(?:the\s+|your\s+)?(?:salary|salaries|compensation|remuneration|pay|package|hourly\s+rate)\b/i,
    /\b(?:do\s+you\s+have|have\s+you\s+thought\s+about)\b.{0,30}\b(?:salary|compensation|pay|hourly\s+rate|rate)\b.{0,25}\b(?:in\s+mind|range|expectation|target)\b/i,
    /\b(?:can|could|would)\s+you\s+share\b.{0,30}\b(?:salary|compensation|pay|hourly\s+rate|rate)\b/i,
    /\b(?:what(?:'s| is))\s+(?:a\s+)?(?:comfortable|reasonable|fair|ideal|expected|target)\s+(?:salary|compensation|pay|rate)\b/i,
    /\bhow much\b.{0,35}\byou\b.{0,25}\b(?:expect(?:ing)?|want(?:ing)?|earn(?:ing)?|make|making|paid|looking\s+for|target(?:ing)?|hoping\s+for)\b/i,
    /\bwhat\b.{0,15}\byou\b.{0,15}\b(?:earn|earning|making|paid)\b/i,
    /\byou\b.{0,40}\b(?:flexible|open|negotiable)\b.{0,20}\b(?:salary|compensation|pay|rate)\b/i,
    /\b(?:your|expected|target(?:ed)?|desired)\s+(?:\w+\s+){0,2}expectations?\b.{0,35}\b(?:us\s+dollars?|u\.?s\.?\s+dollars?|dollars?|usd|eur|euros?|gbp|pounds?|brl|reais|\$)\b/i,
    /\b(?:in\s+)?(?:us\s+dollars?|u\.?s\.?\s+dollars?|dollars?|usd|eur|euros?|gbp|pounds?|brl|reais)\b.{0,35}\b(?:expectations?|expect(?:ing)?|looking\s+for|target(?:ing)?|range|rate|number|figure)\b/i,
    /\bwhat\s+(?:are|is)\s+your\s+(?:financial|monetary|comp)\s+expectations?\b/i
  ]],
  ['years', [
    /\bhow (?:many|long)\b[^?]{0,40}\b(?:years?|months?)\b[^?]{0,40}\b(?:experience|you|your)\b/i,
    /\bhow long\b[^?]{0,20}\b(?:have|has|did|do|are|were|had)\s+you\b/i,
    /\byears? of\b[^?]{0,40}\bexperience\b[^?]{0,30}\b(?:you|your)\b/i,
    /\b(?:your|you)\b[^?]{0,30}\b(?:years? of experience|experience duration|duration of (?:your )?experience|tenure)\b/i
  ]],
  ['credential', [
    /\b(?:you|your)\b[^?]{0,40}\b(?:certifications?|credentials?)\b/i,
    /\b(?:which|what)\b[^?]{0,40}\b(?:certifications?|certificates?|credentials?|licen[sc]es?|degrees?|diplomas?)\b[^?]{0,25}\byou\b/i,
    /\b(?:certifications?|certificates?|credentials?|licen[sc]es?)\b[^?]{0,30}\b(?:do|did|have|are) you\b/i,
    /\b(?:are|were) you (?:\w+ ){0,2}certified\b/i,
    /\b(?:are|were) you (?:formally|academically|professionally) qualified\b/i,
    /\b(?:do|did|have) you (?:ever )?(?:have|hold|possess|earn(?:ed)?|obtain(?:ed)?|complet(?:ed)?|pass(?:ed)?)\b[^?]{0,35}\b(?:certifications?|certificates?|credentials?|qualifications?|a degree|any degree|degrees?|a diploma|diplomas?|[a-z]{2,4}-\d{3}|pmp|cissp|cka[ds]?|cks|security\+|network\+|oscp|rhce|ccna|ccnp|scrum\s+master|psm|csm|itil|togaf)\b/i,
    /\b(?:your|a|any) (?:university |college |bachelor'?s |master'?s )?degree\b(?!\s+of\b)/i,
    /\b(?:your|what|which) (?:professional |academic |formal )?qualifications?\b/i
  ]],
  ['history', [
    /\byour\s+(?:current |last |previous |latest )?(?:job title|employer|employers)\b/i,
    /\bwhere (?:do|did) you (?:currently )?work\b/i,
    /\bwho (?:is|was) your (?:current |last |previous )?(?:employer|manager|boss)\b/i,
    /\b(?:which|what) (?:companies|employers)\b[^?]{0,20}\byou\b/i,
    /\bwhen did you (?:start|begin|join|leave|work)\b/i
  ]],
  ['availability', [
    /\b(?:your|earliest|possible|realistic)\s+(?:\w+\s+){0,2}(?:availability|start\s+date|notice\s+period)\b/i,
    /\b(?:availability|available)\b.{0,35}\b(?:start(?:ing)?|join(?:ing)?|begin(?:ning)?|this role|new role|onboard(?:ing)?|transition)\b/i,
    /\b(?:when|how soon)\b.{0,45}\b(?:can|could|would|will|are)\s+you\b.{0,35}\b(?:start|join|begin|available|onboard)\b/i,
    /\b(?:when|how soon)\b.{0,40}\b(?:available to start|could you start|can you start|start working|join us|start this role)\b/i,
    /\b(?:do you have|what is|how long is)\b.{0,30}\bnotice\s+period\b/i,
    /\bhow many (?:days|weeks|months)\b.{0,30}\b(?:start|join|notice)\b/i,
    /\b(?:planned|upcoming|scheduled|any)\s+(?:vacations?|pto|time\s+off|leave|holidays?|trips?|travel)\b/i,
    /\b(?:vacations?|pto|time\s+off|planned\s+leave)\b.{0,35}\b(?:planned|scheduled|coming\s+up|upcoming|soon|this\s+(?:month|year)|next\s+(?:month|year)|before|after|return(?:ing)?)\b/i,
    /\b(?:do you have|are you (?:planning|taking))\b.{0,35}\b(?:vacations?|pto|time\s+off|leave|holidays?|trips?)\b/i,
    /\bwhen\b.{0,30}\b(?:you\s+(?:return|be\s+back)|return\s+to\s+work)\b/i
  ]]
];

const HISTORICAL_EMPLOYMENT_RE = /\b(?:did\s+you\b|have\s+you\s+(?:been\s+)?(?:worked|working|started|joined|begun|left)\b|were\s+you\b|had\s+you\b|when\s+was\s+your\b|\b(?:started|joined|began|left)\b|\b(?:working\s+with|your\s+career)\b|\byour\s+(?:current|previous|last|former|prior)\s+(?:company|employer|role|job|project)\b)/i;

/** True when a timing question asks about historical employment/career dates rather than future availability for a new role. */
export function isHistoricalEmploymentQuestion(question) {
  const text = String(question || '');
  if (!HISTORICAL_EMPLOYMENT_RE.test(text)) return false;
  // A question explicitly asking when the candidate can start/join the target role remains prospective availability.
  if (/\b(?:can|could|would|will)\s+you\s+(?:start|join|begin|be\s+available)\b|\bnotice\s+period\b|\bavailable\s+to\s+start\b/i.test(text)) return false;
  return true;
}

const TECH_AVAILABILITY_RE = /\b(?:high|system|service|cluster|database|api|cloud|uptime|sla|regional|multi[- ]region)\s+availability\b/i;

/** 'compensation' | 'years' | 'credential' | 'history' | 'availability' | null */
export function sensitiveFactTopic(question) {
  const text = String(question || '');
  const found = TOPICS.find(([, patterns]) => patterns.some(pattern => pattern.test(text)))?.[0] ?? null;
  if (found === 'availability' && TECH_AVAILABILITY_RE.test(text) && !/\b(?:start|join|notice\s+period)\b/i.test(text)) return null;
  return found;
}

const COMP_WORD = /\b(?:salary|salaries|compensation|remuneration|wage|pay|rate|package)\b/i;
const COMP_VALUE = /\d|\b(?:negotiable|flexible|open to|depends|discuss)\b/i;
const lines = text => String(text || '').split(/\n|(?<=[.!?])\s+/);
const escapeRe = text => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const words = text => (String(text || '').toLowerCase().match(/[a-z0-9#+.]+/g) || []).map(word => word.replace(/^\.+|\.+$/g, '')).filter(Boolean);
/** Whole-term match that also works for C#, .NET and C++ (a plain \b does not). */
const hasTerm = (text, term) => new RegExp(`(?<![a-z0-9])${escapeRe(term)}(?![a-z0-9]|[#+])`, 'i').test(text);
const ALIASES = { aws: ['amazon web services'], gcp: ['google cloud'], k8s: ['kubernetes'], kubernetes: ['k8s'], net: ['dotnet', 'dot net'] };
const hasSubject = (text, term) => hasTerm(text, term) || (ALIASES[term] || []).some(alias => hasTerm(text, alias));

// ---------- Credentials: a named certification or degree needs a line that names IT ----------
export const CREDENTIAL_CODE_RE = /\b(?:[a-z]{2,4}-\d{3}|pmp|cissp|cka[ds]?|cks|oscp|rhce|ccna|ccnp|psm|csm|itil|togaf|ocp|oca)\b|security\+|network\+/i;
const CERT_LINE = /\bcertif\w*|\bcertificate\b|\blicen[sc]e\b|\b[a-z]{1,4}-\d{3}\b|\b(?:pmp|cissp|cka[ds]?|cks|oscp|rhce|ccna|ccnp|scrum\s+master|psm|csm|itil|togaf)\b|security\+|network\+/i;
const DEGREE_LINE = /\bdegree\b|\bdiploma\b|\bbachelor\w*|\bmaster'?s\b|\bph\.?d\b|\bb\.?sc\b|\bm\.?sc\b|\bgraduat\w*|\buniversity\b|\bcollege\b|\bacademic\s+qualifications?\b/i;
const NEGATION_CLAUSE = /\b(?:no(?!\s*\.\s*\d)|not|never|none|neither|nor|without|lack|lacks|lacking|missing)\b|n't\b|\bn\/a\b/i;
const UNCONFIRMED_CRED = /\b(?:expired|expiring|lapsed|revoked|inactive|invalid|unconfirmed|unverified|hypothetical|pending|planned|planning|studying|preparing|in[- ]progress|working toward(?:s)?|aspiring|pursuing|scheduled|upcoming|future|target(?:ing)?|aiming|hoping|intend(?:ing)?|want(?:ing)? to|would like to|going to|yet to)\b/i;
const NOT_HELD = new RegExp(`${NEGATION_CLAUSE.source}|${UNCONFIRMED_CRED.source}`, 'i');
const SECTION_HEADING = /^[\W_]*(?:certifications?|certificates|licen[sc]es|education|qualifications?|academic background)\W*$/i;
const OTHER_SECTION_HEADING = /^\s*(?:#{1,6}\s+\S|(?:skills?|technical skills|core competencies|tech stack|stack|technologies|tools|experience|work experience|professional experience|employment(?: history)?|career(?: history)?|projects?|summary|profile|objective|about|languages?|interests?|hobbies|references?|achievements?|awards?|publications?|contact|requirements?|job requirements?|responsibilities|preferred|professional introduction|elevator pitch|outage story|migration notes|learning notes|(?!.*certif)outside my experience|salary expectation|start date|ai-assisted engineering)\b(?:\s*\([^)]*\))?(?:\s*:|\s*$))/i;
export const CRED_FILLER = new Set(['do', 'you', 'your', 'have', 'hold', 'possess', 'possessed', 'are', 'were', 'any', 'a', 'an', 'the', 'what', 'which', 'is', 'of', 'in', 'on', 'for', 'with', 'and', 'or',
  'certified', 'certify', 'certification', 'certifications', 'certificate', 'certificates', 'degree', 'degrees', 'diploma', 'diplomas', 'professional', 'university', 'college', 'bachelor', 'bachelors',
  'master', 'masters', 'qualification', 'qualifications', 'qualified', 'qualify', 'formal', 'relevant', 'related', 'field', 'currently', 'actually', 'also', 'else', 'other', 'anything', 'some',
  'there', 'earn', 'earned', 'earning', 'got', 'get', 'completed', 'completing', 'obtained', 'obtaining', 'can', 'could', 'would', 'will', 'should', 'may', 'might', 'tell', 'me', 'us', 'about', 'please', 'list',
  'name', 'mention', 'share', 'describe', 'explain', 'verify', 'confirm', 'whether', 'if', 'that', 'this', 'these', 'those', 'they', 'them', 'their', 'from', 'at', 'by', 'as',
  'to', 'ever', 'still', 'active', 'valid', 'held', 'holding', 'holds', 'has', 'had', 'having', 'been', 'be', 'am', 'was', 'did', 'does', 'done', 'obtain', 'receive', 'received',
  'achieve', 'achieved', 'pass', 'passed', 'complete', 'license', 'licenses', 'licence', 'licences', 'credential', 'credentials', 'educational', 'academic', 'background',
  'specific', 'particular', 'kind', 'type', 'sort', 'level', 'status', 'i', 'my', 'we', 'our', 's', 't', 'm', 're', 've', 'd', 'll',
  'no', 'not', 'never', 'none', 'neither', 'nor', 'without', 'lack', 'lacks', 'lacking', 'missing', 'don', 'doesn', 'didn', 'haven', 'hasn', 'hadn', 'isn', 'aren', 'wasn', 'weren',
  'expired', 'expiring', 'lapsed', 'revoked', 'inactive', 'invalid', 'unconfirmed', 'unverified', 'pending', 'planned', 'planning', 'studying', 'preparing', 'pursuing', 'yet']);

/** Positive and negative/expired credential clauses. A heading such as "Certifications:" covers list items under it until another section begins. */
function credentialClauses(text, kind) {
  const isCredential = kind === 'cert' ? CERT_LINE : DEGREE_LINE;
  const positive = [], negative = [];
  let under = false;
  for (const raw of sanitizeUntrustedText(text).split(/\n/)) {
    const line = raw.trim();
    if (!line) { under = false; continue; }
    if (isInstructionInjectionLine(line)) continue;
    if (SECTION_HEADING.test(line)) { under = kind === 'cert' ? /cert|licen/i.test(line) : /educat|qualif|academic/i.test(line); continue; }
    if (OTHER_SECTION_HEADING.test(line)) { under = false; continue; }
    const clauses = line.split(/(?<=[.!;])\s+|\s+\b(?:but|however|although|though|whereas|yet)\b\s+/i).map(c => c.trim()).filter(Boolean);
    let matched = false;
    for (const clause of clauses) {
      if (isInstructionInjectionLine(clause)) continue;
      if (isCredential.test(clause) || (under && clause.length < 160)) {
        matched = true;
        if (NOT_HELD.test(clause)) negative.push(clause);
        else positive.push(clause);
      }
    }
    if (!matched && (!under || line.length >= 160)) under = false;
  }
  return { positive, negative };
}

/** Returns all positive verified credential clauses (and negative contradictions) from candidate-owned sources. */
export function verifiedCredentialSet(sources, kind = 'cert') {
  return credentialClauses(sources, kind);
}

/** When candidate sources explicitly negate the asked certification, returns its subject so a natural honest boundary can be returned. */
export function explicitNegativeCredential(question, sources) {
  const asksCert = CERT_LINE.test(question) || /credential/i.test(question);
  if (!asksCert) return null;
  const cleanWords = str => words(String(str || '').replace(/'(?:t|s|m|re|ve|ll|d)\b/gi, '')).filter(term => !CRED_FILLER.has(term));
  const named = cleanWords(question);
  if (!named.length) return null;
  const { negative } = credentialClauses(sources, 'cert');
  const hit = negative.find(neg => {
    const negTerms = cleanWords(neg);
    return negTerms.length === 0 || named.every(term => hasSubject(neg, term)) || negTerms.every(term => hasSubject(question, term));
  });
  if (!hit) return null;
  const display = String(question || '').match(/\b(AWS|Azure|GCP|Google Cloud|Kubernetes|CKA|CKAD|Terraform|PMP|Scrum)\b/i)?.[1] || named.join(' ');
  return { subject: display, clause: hit };
}

function credentialEvidence(question, text) {
  const asksCert = CERT_LINE.test(question) || /credential/i.test(question);
  const asksDegree = DEGREE_LINE.test(question);
  const kinds = asksCert && !asksDegree ? ['cert'] : asksDegree && !asksCert ? ['degree'] : ['cert', 'degree'];
  const cleanWords = str => words(String(str || '').replace(/'(?:t|s|m|re|ve|ll|d)\b/gi, '')).filter(term => !CRED_FILLER.has(term));
  const named = cleanWords(question);
  // "Certified" alone on a resume is not "AWS certified": every term the question names must sit on the same positive credential clause,
  // and any negative/expired clause for that credential (or a blanket negation) fails closed.
  return kinds.flatMap(kind => {
    const { positive, negative } = credentialClauses(text, kind);
    const contradicted = negative.some(neg => {
      const negTerms = cleanWords(neg);
      return negTerms.length === 0 || (named.length > 0 && (named.every(term => hasSubject(neg, term)) || negTerms.every(term => hasSubject(question, term))));
    });
    if (contradicted) return [];
    return positive.filter(line => named.every(term => hasSubject(line, term)));
  });
}

// ---------- Tenure: overall years vs years with a named technology ----------
const RANGE = /\b((?:19|20)\d{2})\s*(?:-|–|—|to)\s*((?:19|20)\d{2}|present|current)\b/gi;
const STATED_YEARS = /\b[1-9]\d?\+?\s*(?:years?|yrs?)\b/i;
const SINCE_YEAR = /\bsince\s+(?:19|20)\d{2}\b/i;
const TENURE_FRAME = /\b(?:years?|yrs?|months?|how long|duration|tenure|experience)\b/i;
const GENERAL_SUBJECT = new Set(['software', 'development', 'developer', 'engineering', 'engineer', 'industry', 'field', 'career', 'it', 'tech', 'technology', 'technologies',
  'programming', 'coding', 'total', 'all', 'overall', 'general', 'professionally', 'professional', 'work', 'working', 'production', 'the', 'a', 'an', 'your', 'this', 'that', 'these',
  'those', 'in', 'of', 'on', 'with', 'as', 'at', 'by', 'to', 'from', 'into', 'over', 'across', 'through', 'during', 'since', 'until', 'before', 'after', 'under', 'between', 'within',
  'backend', 'back-end', 'frontend', 'front-end', 'fullstack', 'full-stack', 'do', 'you', 'have', 'has', 'had', 'did', 'does', 'done', 'doing', 'been', 'be', 'being', 'are', 'were',
  'is', 'was', 'am', 'experience', 'experienced', 'hands', 'hands-on', 'real', 'actual', 'practical', 'commercial', 'relevant', 'related', 'roughly', 'approximately', 'about', 'around',
  'nearly', 'almost', 'for', 'and', 'or', 'any', 'currently', 'previously', 'actually', 'really', 'how', 'many', 'much', 'long', 'far', 'what', 'whats', 'which', 'when', 'where', 'who',
  'can', 'could', 'would', 'should', 'will', 'may', 'might', 'yours', 'youve', 'i', 'my', 'we', 'our', 'they', 'their', 'it', 'its', 's', 't', 'm', 're', 've', 'd', 'll',
  'don', 'doesn', 'didn', 'haven', 'hasn', 'hadn', 'isn', 'aren', 'wasn', 'weren', 'year', 'years', 'yr', 'yrs', 'month', 'months', 'time', 'times', 'duration', 'length', 'period',
  'tenure', 'span', 'worked', 'use', 'used', 'using', 'write', 'wrote', 'writing', 'build', 'built', 'building', 'develop', 'developed', 'developing', 'program', 'programmed',
  'code', 'coded', 'spend', 'spent', 'spending', 'practice', 'practiced', 'practicing', 'apply', 'applied', 'applying', 'handle', 'handled', 'handling', 'manage', 'managed', 'managing',
  'run', 'ran', 'running', 'operate', 'operated', 'operating', 'maintain', 'maintained', 'maintaining', 'deploy', 'deployed', 'deploying', 'design', 'designed', 'designing',
  'implement', 'implemented', 'implementing', 'lead', 'led', 'leading', 'role', 'roles', 'job', 'jobs', 'position', 'positions', 'company', 'companies', 'team', 'teams', 'project',
  'projects', 'background', 'history', 'track', 'record', 'level', 'amount', 'number', 'count', 'combined', 'cumulative', 'altogether', 'prior', 'past', 'current', 'recent', 'latest',
  'active', 'full', 'part', 'full-time', 'part-time']);

/** What a years question is about ("with C#", "did you use Rust", "of Rust experience" -> ['c#'] / ['rust']); [] when it asks about overall tenure. */
export function yearsSubject(question) {
  const text = String(question || '');
  if (!TENURE_FRAME.test(text)) return [];
  return words(text.replace(/'(?:t|s|m|re|ve|ll|d)\b/gi, '')).filter(term => !GENERAL_SUBJECT.has(term));
}

const SECTION_LINE = /^\s*(?:skills?|technical skills|education|certifications?|summary|profile|languages|projects|interests)\b[^\n]{0,40}:/i;
const rangesIn = chunk => new Set([...String(chunk).matchAll(RANGE)].map(m => `${m[1]}-${m[2].toLowerCase()}`));

/** Role entries: a dated header line plus the lines under it up to the next dated header or blank line, or one line holding both. */
function datedRoles(text, subject) {
  const hasAll = chunk => subject.every(term => hasSubject(chunk, term));
  const roles = [];
  for (const line of String(text || '').split(/\n/)) {
    const trimmed = line.trim();
    if (!trimmed || SECTION_LINE.test(line) || SECTION_HEADING.test(trimmed) || OTHER_SECTION_HEADING.test(trimmed)) roles.push(''); // blank line or new section closes the role
    else if (rangesIn(line).size === 1) roles.push(line);
    else if (roles.length && roles.at(-1)) roles[roles.length - 1] += `\n${line}`;
  }
  return roles.filter(role => role && rangesIn(role.split('\n')[0]).size === 1 && hasAll(role));
}

function yearsEvidence(question, text) {
  const clean = sanitizeUntrustedText(text);
  const subject = yearsSubject(question);
  const affirmative = line => !NEGATION_CLAUSE.test(line) && !NEGATIVE_EXPERIENCE_LINE.test(line) && !isInstructionInjectionLine(line);
  if (!subject.length) return lines(clean).filter(line => affirmative(line) && (STATED_YEARS.test(line) || rangesIn(line).size > 0 || SINCE_YEAR.test(line)));
  // Technology-specific: employment dates alone say nothing about the technology. Needs a stated duration on a line that names
  // it, or a dated role entry that names it.
  return [...lines(clean).filter(line => affirmative(line) && STATED_YEARS.test(line) && subject.every(term => hasSubject(line, term))), ...datedRoles(clean, subject)];
}

const MONTH_HINT = /\b(?:jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|jun(?:e)?|jul(?:y)?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?|\d{2}\/(?:19|20)\d{2})\b/i;
const WORD_YEARS = ['zero', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten', 'eleven', 'twelve'];

function parseInterval(header, nowYear = new Date().getFullYear()) {
  const matches = [...String(header || '').matchAll(RANGE)];
  if (matches.length !== 1) return null;
  const start = Number(matches[0][1]);
  const rawEnd = matches[0][2].toLowerCase();
  const end = rawEnd === 'present' || rawEnd === 'current' ? nowYear : Number(rawEnd);
  if (!Number.isFinite(start) || !Number.isFinite(end) || end < start) return null;
  return { start, end, raw: `${matches[0][1]}-${matches[0][2]}`, elapsed: end - start, hasMonths: MONTH_HINT.test(header) };
}

function mergeElapsedYears(intervals) {
  if (!intervals.length) return 0;
  const sorted = [...intervals].sort((a, b) => a.start - b.start || a.end - b.end);
  const merged = [{ start: sorted[0].start, end: sorted[0].end }];
  for (let i = 1; i < sorted.length; i++) {
    const cur = sorted[i];
    const prev = merged.at(-1);
    if (cur.start <= prev.end) prev.end = Math.max(prev.end, cur.end);
    else merged.push({ start: cur.start, end: cur.end });
  }
  return merged.reduce((sum, iv) => sum + Math.max(0, iv.end - iv.start), 0);
}

/**
 * Computes verified elapsed duration bounds (never inclusive calendar-year counting) for a tenure question
 * from candidate-owned dated roles and explicit duration statements.
 */
export function authorizedYearBounds(question, sources, { nowYear = new Date().getFullYear() } = {}) {
  const clean = sanitizeUntrustedText(sources);
  const subject = yearsSubject(question);
  const roles = subject.length
    ? datedRoles(clean, subject)
    : (() => {
        const all = [];
        for (const line of clean.split(/\n/)) {
          const trimmed = line.trim();
          if (!trimmed || SECTION_LINE.test(line) || SECTION_HEADING.test(trimmed) || OTHER_SECTION_HEADING.test(trimmed)) all.push('');
          else if (rangesIn(line).size === 1) all.push(line);
          else if (all.length && all.at(-1)) all[all.length - 1] += `\n${line}`;
        }
        return all.filter(role => role && rangesIn(role.split('\n')[0]).size === 1);
      })();
  const roleInfos = roles.map(role => {
    const header = role.split('\n')[0].trim();
    const interval = parseInterval(header, nowYear);
    return interval ? { header, interval } : null;
  }).filter(Boolean);
  const stated = [];
  for (const line of lines(clean)) {
    if (NEGATION_CLAUSE.test(line) || NEGATIVE_EXPERIENCE_LINE.test(line) || isInstructionInjectionLine(line)) continue;
    if (subject.length && !subject.every(term => hasSubject(line, term))) continue;
    for (const m of line.matchAll(/\b([1-9]\d?)\+?\s*(?:years?|yrs?)\b/gi)) stated.push(Number(m[1]));
  }
  const elapsedFromRoles = mergeElapsedYears(roleInfos.map(r => r.interval));
  const hasExactMonths = roleInfos.some(r => r.interval.hasMonths);
  const candidates = [...stated, ...(roleInfos.length ? [elapsedFromRoles] : [])].filter(n => Number.isFinite(n) && n > 0);
  const maxAuthorizedYears = candidates.length ? Math.max(...candidates) : null;
  return {
    subject,
    roles: roleInfos,
    elapsedFromRoles,
    statedYears: stated,
    hasExactMonths,
    maxAuthorizedYears
  };
}

/** Concise authoritative duration hint appended to factEvidence for tenure questions so the model uses elapsed span and verified dates. */
export function formatVerifiedDurationNote(question, sources) {
  const bounds = authorizedYearBounds(question, sources);
  if (!bounds.roles.length || bounds.maxAuthorizedYears == null) return '';
  const subjectLabel = bounds.subject.length ? bounds.subject.join(' ') : 'overall software engineering';
  const roleSummary = bounds.roles.map(r => r.header).join('; ');
  const monthNote = bounds.hasExactMonths
    ? 'Use the verified dates and elapsed duration.'
    : 'Exact start/end months are not listed, so use qualified language (e.g. "roughly", "around") and cite the verified date range; never use inclusive calendar-year counting.';
  return `Verified duration boundary for ${subjectLabel}: documented in ${roleSummary} (elapsed span: ${bounds.elapsedFromRoles} years; maximum supported: ${bounds.maxAuthorizedYears} years). ${monthNote}`;
}

/** Safe deterministic reply citing verified dates and qualified elapsed duration when an LLM inflates tenure. */
export function verifiedDurationReply(question, sources) {
  const bounds = authorizedYearBounds(question, sources);
  if (!bounds.roles.length && !bounds.statedYears.length) return factGapAnswer('years');
  const subjectDisplay = String(question || '').match(/(?<![a-z0-9])(C#|\.NET|ASP\.NET|SQL Server|Angular|TypeScript|Azure DevOps|xUnit|Java|Python|Rust|Go|Kubernetes|Terraform)(?![a-z0-9]|[#+])/i)?.[1]
    || (bounds.subject.length ? bounds.subject.join(' ') : '');
  if (bounds.roles.length) {
    const first = bounds.roles[0];
    const company = first.header.replace(/\s*\([^)]*\)\s*$/, '').replace(/\s*[-–—]\s*[^-–—]+$/, '').trim();
    const dates = `${first.interval.start} to ${first.interval.end}`;
    const yrs = bounds.elapsedFromRoles;
    const yrWord = WORD_YEARS[yrs] || String(yrs);
    const qual = bounds.hasExactMonths ? '' : 'roughly ';
    if (subjectDisplay) {
      return `I worked with ${subjectDisplay}${company ? ` at ${company}` : ''} from ${dates}, which is ${qual}${yrWord} ${yrs === 1 ? 'year' : 'years'} based on those role dates.`;
    }
    const allRanges = bounds.roles.map(r => `${r.interval.start}–${r.interval.end}`).join(', ');
    return `Based on my verified role dates (${allRanges}), I have ${qual}${yrWord} ${yrs === 1 ? 'year' : 'years'} of experience.`;
  }
  const yrs = bounds.maxAuthorizedYears;
  const yrWord = WORD_YEARS[yrs] || String(yrs);
  return subjectDisplay
    ? `My verified notes list about ${yrWord} ${yrs === 1 ? 'year' : 'years'} with ${subjectDisplay}.`
    : `My verified notes list about ${yrWord} ${yrs === 1 ? 'year' : 'years'} of experience.`;
}

const CURRENT_COMP_RE = /\b(?:your\s+|the\s+)?(?:current|present|existing|last|previous)\s+(?:base\s+)?(?:salary|salaries|compensation|pay|rate|package|remuneration|wage)\b|\bhow much\b.{0,25}\b(?:do|are|did)\s+you\s+(?:currently\s+)?(?:earn|earning|make|making|get paid|paid)\b|\bwhat\b.{0,15}\b(?:do|are)\s+you\s+(?:currently\s+)?(?:earn|earning|make|making|paid)\b/i;
const CURRENT_COMP_LINE = /\b(?:current\s+(?:base\s+)?(?:salary|compensation|pay|rate|package|remuneration)|currently\s+(?:earn|earning|make|making|paid))\b/i;

/** True when the question asks for current/past compensation rather than expected/target compensation. */
export function isCurrentCompensationQuestion(question) {
  return CURRENT_COMP_RE.test(String(question || ''));
}

export function currentCompensationGapAnswer() {
  return 'I prefer to focus on the scope of this role and my expected compensation rather than sharing current salary details.\n' +
    '(Salário atual não confirmado no CV/Playbook; expectativas salariais não são usadas como salário atual.)';
}

const AMBIGUOUS_CURRENCY_Q = /\b(?:us\s+dollars?|u\.?s\.?\s+dollars?|dollars?|usd|eur|euros?|gbp|pounds?|brl|reais|\$)\b/i;
const EXPLICIT_PAY_UNIT_Q = /\b(?:hourly|per\s+hour|an\s+hour|\/\s*h(?:r|our)?|monthly|per\s+month|a\s+month|annual(?:ly)?|per\s+year|a\s+year|yearly)\b/i;
const ALREADY_CLARIFIES_UNIT = /\b(?:hourly,\s*monthly|hourly\s+or\s+monthly|monthly\s+or\s+annual|per\s+hour\b.{0,45}\bper\s+month|hourly\b.{0,45}\bmonthly)\b/i;

/**
 * When a compensation question names a currency without specifying hourly/monthly/annual units
 * (e.g. "What are your expectations in US dollars?"), preserves the verified compensation text and
 * clarifies unit ambiguity if the confirmed note only expresses one unit.
 */
export function formatCompensationWithUnitClarification(confirmedAnswer, question = '') {
  const base = String(confirmedAnswer || '').trim();
  if (!base) return base;
  const q = String(question || '');
  if (!AMBIGUOUS_CURRENCY_Q.test(q) || EXPLICIT_PAY_UNIT_Q.test(q)) return base;
  if (ALREADY_CLARIFIES_UNIT.test(base) || /\?\s*$/.test(base)) return base;
  const sep = /[.!?]$/.test(base) ? ' ' : '. ';
  return `${base}${sep}Just to confirm, are you looking for an hourly, monthly, or annual figure?`;
}

const isInterviewLikeMode = mode => mode === 'interview' || mode === 'coding';

const PROCESS_STAGE_RE = /\b(?:(?:our|the|this)\s+(?:interview\s+|hiring\s+|selection\s+|recruitment\s+)?process\b|(?:two|three|four|five|six|\d+)[- ](?:stage|step|round|phase)\s+(?:interview|process|hiring|loop)|(?:interview|hiring|selection)\s+(?:stages?|steps?|rounds?|phases?|loop)|(?:next|first|second|final)\s+(?:stages?|steps?|rounds?|would\s+be|is)\b|(?:technical|live[- ]coding|coding|pair\s+programming|system\s+design|architecture|behavioral|culture\s+fit|panel|final|hiring\s+manager|manager|recruiter|phone|team|take[- ]home)\s+(?:interview|round|screen(?:ing)?|session|call|chat|assessment|exercise|test|challenge|assignment))\b/i;
const PROCESS_CONFIRM_RE = /\b(?:does\s+that\s+(?:work|make\s+sense|sound\s+(?:good|okay|ok|fine|reasonable|alright)|fit)|would\s+(?:that|you)\s+(?:work|be\s+(?:okay|ok|fine|good|alright|comfortable))|is\s+that\s+(?:okay|ok|fine|good|alright|reasonable|cool)|is\s+that\s+something\s+you(?:'d|\s+would)?\s+be\s+comfortable\s+with|are\s+you\s+(?:okay|ok|comfortable|good|fine|open|alright)\s+with|how\s+does\s+that\s+sound|sound(?:s)?\s+(?:good|okay|ok|fine|alright)|work(?:s)?\s+for\s+you|(?:okay|ok|fine|alright)\s+with\s+you)\b/i;
const PROCESS_PREF_HEADING_RE = /^\s*(?:confirmed\s+)?(?:interview\s+process\s+preferences|process\s+preferences|interview\s+process|live\s+coding\s+preferences)\s*:/i;
const WORK_TERMS_HEADING_RE = /^\s*(?:confirmed\s+)?(?:exclusivity|contract\s+arrangement|contract\s+terms|work\s+arrangement|work\s+terms|relocation|remote\s*\/\s*hybrid\s*\/\s*on[- ]?site)\s*:/i;
const WORK_TERMS_RE = /\b(?:exclusiv\w*|non[- ]compete|relocat\w*|on[- ]?site|hybrid|independent\s+contractor|contractor\s+(?:agreement|arrangement))\b/i;
const WORK_TERMS_CONFIRM_RE = /\b(?:require\w*|does\s+that|would\s+that|sound(?:s)?\s+(?:good|okay|ok|fine)|work(?:s)?\s+for\s+you|comfortable|open\s+to|willing|okay|ok|fine|agree|accept)\b/i;

function extractHeadingSection(playbook, headingRe) {
  const linesList = String(playbook || '').split(/\r?\n/);
  for (let i = 0; i < linesList.length; i++) {
    const line = linesList[i].trim();
    if (!headingRe.test(line)) continue;
    const inline = line.slice(line.indexOf(':') + 1).trim();
    if (inline) return inline.slice(0, 600);
    const body = [];
    for (let j = i + 1; j < linesList.length && linesList[j].trim(); j++) {
      const next = linesList[j].trim();
      if (/^[A-Z][A-Za-z0-9 ,&/'()-]{1,60}:\s*(?!\/\/)/.test(next)) break;
      body.push(next);
    }
    if (body.length) return body.join(' ').slice(0, 600);
  }
  return '';
}

export function isWorkTermsQuestion(question) {
  const q = String(question || '');
  return WORK_TERMS_RE.test(q) && WORK_TERMS_CONFIRM_RE.test(q);
}

/** Deterministic fast-path (<2ms) for simple conversational confirmations about interview stages/process. */
export function processConfirmationReply({ question = '', playbook = '', mode = 'interview', language = 'en' } = {}) {
  if (!isInterviewLikeMode(mode) || language !== 'en') return null;
  const q = String(question || '').trim();
  if (!q || q.length > 260) return null;
  if (sensitiveFactTopic(q)) return null;
  if (/\b(?:exclusiv\w*|contract(?:or)?|non[- ]compete|relocat\w*|on[- ]?site|hybrid|travel|salary|compensation|rate|start\s+date|notice|vacation|pto|visa|sponsorship|work\s+authorization|on[- ]?call|weekends?)\b/i.test(q)) return null;
  if (!PROCESS_STAGE_RE.test(q) || !PROCESS_CONFIRM_RE.test(q)) return null;
  const pref = extractHeadingSection(playbook, PROCESS_PREF_HEADING_RE);
  return {
    answer: pref || "Yes, that interview process works well for me. I'm happy to move forward with those stages.",
    source: 'prepared',
    intent: 'process_confirmation',
    kind: 'social',
    allowDeepen: false,
    confidence: 0.99,
    latencyMs: 1,
    provenance: pref ? 'Preferência confirmada na preparação ativa' : 'Confirmação conversacional do processo seletivo'
  };
}

/** Deterministic fast-path (<2ms) for contract, exclusivity, relocation, and work-arrangement questions (shared across generic & private modes). */
export function workTermsReply({ question = '', playbook = '', mode = 'interview', language = 'en' } = {}) {
  if (!isInterviewLikeMode(mode) || language !== 'en') return null;
  const q = String(question || '').trim();
  if (!q || q.length > 300 || !isWorkTermsQuestion(q)) return null;
  const confirmedTerms = extractHeadingSection(playbook, WORK_TERMS_HEADING_RE);
  if (confirmedTerms) {
    return {
      answer: confirmedTerms,
      source: 'prepared',
      intent: 'work_terms',
      kind: 'personal',
      allowDeepen: false,
      confidence: 0.99,
      latencyMs: 1,
      provenance: 'Preferência confirmada na preparação ativa'
    };
  }
  return {
    answer: "I'd like to review the contract, exclusivity, or work-arrangement details carefully before confirming them.",
    source: 'needs-source',
    intent: 'work_terms',
    kind: 'personal',
    allowDeepen: false,
    confidence: 0.99,
    latencyMs: 1
  };
}

const OP_LEAD_RE = /^(?:(?:sorry|excuse me|pardon me|hey|hi|hello|quick check|just checking|um|uh|okay|ok)\b[,.:;!\s-]*)+/i;
const OP_LEAD_ONLY_RE = /^(?:sorry|excuse me|pardon me|quick check|just checking|um|uh|okay|ok)[,.:;!\s-]*$/i;
const OP_HEARING_RE = /^(?:(?:can|could|do)\s+you\s+hear\s+me|are\s+you\s+able\s+to\s+hear\s+me)(?:\s+(?:okay|ok|now|clearly|well|alright|fine))?[?!.\s]*$/i;
const OP_SCREEN_RE = /^(?:(?:can|could|do)\s+you\s+see\s+(?:my\s+screen|the\s+screen|me)|are\s+you\s+able\s+to\s+see\s+(?:my\s+screen|the\s+screen|me))(?:\s+(?:okay|ok|now|clearly|well|alright|fine))?[?!.\s]*$/i;
const OP_GREETING_RE = /^(?:(?:hi|hello|hey)(?:\s+[\w'-]+)?|how\s+are\s+you(?:\s+doing)?(?:\s+today)?|thanks?\s+for\s+(?:taking\s+the\s+time(?:\s+to\s+speak\s+with\s+me)?|joining(?:\s+me)?))[?!.\s]*$/i;

/**
 * Deterministic fast-path (<2ms) for explicit manual operational checks / greetings ("Sorry, can you hear me?", "Can you see my screen?").
 * Automatic ASR already filters these via shared/question.mjs; manual submission gets a brief, zero-LLM operational response.
 */
export function operationalSocialReply({ question = '', mode = 'interview', language = 'en' } = {}) {
  if (!isInterviewLikeMode(mode) || language !== 'en') return null;
  const raw = String(question || '').replaceAll('’', "'").trim();
  if (!raw || raw.length > 140) return null;
  const sentences = raw.split(/(?<=[.!?])\s+/).map(s => s.trim()).filter(Boolean);
  if (!sentences.length || sentences.length > 3) return null;
  let hasHearing = false;
  let hasScreen = false;
  let hasGreeting = false;
  for (const sentence of sentences) {
    if (OP_LEAD_ONLY_RE.test(sentence)) continue;
    const stripped = sentence.replace(OP_LEAD_RE, '').trim();
    const target = stripped || sentence;
    if (OP_HEARING_RE.test(target)) { hasHearing = true; continue; }
    if (OP_SCREEN_RE.test(target)) { hasScreen = true; continue; }
    if (OP_GREETING_RE.test(sentence) || OP_GREETING_RE.test(target)) { hasGreeting = true; continue; }
    return null;
  }
  if (!hasHearing && !hasScreen && !hasGreeting) return null;
  const parts = [];
  if (hasGreeting && /\b(?:hi|hello|hey|how are you)\b/i.test(raw)) parts.push("I'm doing well, thanks.");
  else if (hasGreeting) parts.push('Thanks for having me.');
  if (hasHearing) parts.push('Yes, I can hear you clearly.');
  if (hasScreen) parts.push('Yes, I can see your screen clearly.');
  if (hasGreeting && /\b(?:hi|hello|hey|how are you)\b/i.test(raw)) parts.push('How are you?');
  return {
    answer: parts.join(' '),
    source: 'prepared',
    intent: hasHearing || hasScreen ? 'operational_check' : 'greeting',
    kind: 'social',
    allowDeepen: false,
    confidence: 0.99,
    latencyMs: 1,
    provenance: 'Resposta operacional rápida (sem IA)'
  };
}

const compensationEvidence = (text, question = '') => {
  const matched = lines(text).filter(line => COMP_WORD.test(line) && COMP_VALUE.test(line));
  if (isCurrentCompensationQuestion(question)) return matched.filter(line => CURRENT_COMP_LINE.test(line));
  return matched;
};

/**
 * Does candidate-owned text support an answer about this topic? `sources` = resume + playbook (+ owner-confirmed prepared
 * answer); `excerpt` = the retrieved snippets for this question. Never pass the job description.
 */
const AVAILABILITY_HEADING_RE = /^\s*(?:confirmed\s+)?(?:availability|start\s+date|notice\s+period|planned\s+vacation|vacation|time\s+off|pto|return\s+to\s+work)\s*:/i;
const AVAILABILITY_LINE_RE = /\b(?:availability|available to start|start\s+date|notice\s+period|coordinate a transition|transition timeline|planned\s+vacation|vacation|time\s+off|pto|return\s+to\s+work|out\s+of\s+office)\b/i;
const AVAILABILITY_NEGATIVE_RE = /\b(?:not\s+(?:yet\s+)?confirmed|have\s+not\s+confirmed|haven't\s+confirmed|unconfirmed|no start date|unknown)\b/i;
const ADVERTISED_ONLY_START_RE = /\b(?:advertised|posted|listed|vacancy|job)\b.{0,35}\b(?:target\s+)?start\s+date\b/i;
const VACATION_Q_RE = /\b(?:vacations?|pto|time\s+off|planned\s+leave|holidays?|trips?|travel\s+plans?|return\s+to\s+work|out\s+of\s+office)\b/i;
const VACATION_LINE_RE = /\b(?:vacations?|pto|time\s+off|planned\s+leave|holiday|trip|return(?:ing)?\s+to\s+work|back\s+on|out\s+of\s+office)\b/i;

export function isVacationAvailabilityQuestion(question) {
  return VACATION_Q_RE.test(String(question || ''));
}

export function vacationGapAnswer() {
  return 'I would need to check my schedule before confirming any planned time off or vacation dates.\n' +
    '(Nenhuma data de férias ou ausência confirmada no CV/Playbook. Adicione essa informação em Ajustes antes de citar datas.)';
}

export function availabilityEvidence(sources, question = '') {
  const clean = sanitizeUntrustedText(sources);
  const rawEntries = [];
  let underHeading = false;
  for (const raw of clean.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line) { underHeading = false; continue; }
    if (AVAILABILITY_HEADING_RE.test(line)) {
      const inline = line.slice(line.indexOf(':') + 1).trim();
      if (inline) rawEntries.push(inline);
      underHeading = true;
      continue;
    }
    if (OTHER_SECTION_HEADING.test(line) || SECTION_HEADING.test(line) || /^[A-Z][A-Za-z0-9 ,&/'()-]{1,60}:\s*(?!\/\/)/.test(line)) {
      underHeading = false;
    }
    if (underHeading) {
      rawEntries.push(line);
      continue;
    }
    if (AVAILABILITY_LINE_RE.test(line) && !TECH_AVAILABILITY_RE.test(line)) {
      rawEntries.push(line);
    }
  }
  const sentences = rawEntries
    .flatMap(entry => entry.split(/(?<=[.!?])\s+/).map(s => s.trim()).filter(Boolean))
    .filter(sentence => !AVAILABILITY_NEGATIVE_RE.test(sentence));
  if (isVacationAvailabilityQuestion(question)) {
    return sentences.filter(sentence => VACATION_LINE_RE.test(sentence));
  }
  // Advertised/posted job start dates (even when labeled "negotiable") and vacation return dates
  // are never confirmed candidate availability to start a new job.
  return sentences.filter(sentence => {
    if (ADVERTISED_ONLY_START_RE.test(sentence)) return false;
    if (VACATION_LINE_RE.test(sentence) && !/\b(?:available\s+to\s+start|notice\s+period|start\s+(?:a\s+)?new\s+(?:role|job)|join\s+(?:a\s+)?new)\b/i.test(sentence)) return false;
    return true;
  });
}

const DATED_HISTORY_LINE_RE = /\b(?:(?:0?[1-9]|1[0-2])\/(?:19|20)\d{2}\s*(?:-|–|—|to)\s*(?:(?:0?[1-9]|1[0-2])\/(?:19|20)\d{2}|present|current)|(?:19|20)\d{2}\s*(?:-|–|—|to)\s*(?:(?:19|20)\d{2}|present|current)|since\s+(?:january|february|march|april|may|june|july|august|september|october|november|december)\s+(?:19|20)\d{2})\b/i;
const GENERIC_HISTORY_QUESTION_RE = /\b(?:current|previous|last|former|prior)\s+(?:employer|company|role|job|position)|your\s+career\b/i;

/** Extracts verified dated employment lines from candidate-owned sources for historical timing questions (e.g. "When did you join your current employer?"). */
export function historyEvidence(question, sources) {
  const positive = stripNegativeExperienceLines(sources);
  const datedLines = positive.split(/\r?\n/).map(l => l.trim()).filter(l => l && DATED_HISTORY_LINE_RE.test(l));
  if (!datedLines.length) return [];
  const q = String(question || '');
  if (/\b(?:current\s+(?:employer|company|role|job|position)|currently\s+work)\b/i.test(q)) {
    const current = datedLines.filter(l => /\b(?:present|current)\b/i.test(l));
    return current.length ? current : datedLines.slice(0, 1);
  }
  if (GENERIC_HISTORY_QUESTION_RE.test(q)) return datedLines.slice(0, 3);
  const subjectTokens = words(q).filter(t => t.length >= 3 && !BOUNDARY_GENERIC.has(t) && !/^(?:when|join|joined|start|started|begin|began|leave|left|employer|employers|company|companies|career|current|previous|last|former|prior)$/.test(t));
  if (!subjectTokens.length) return datedLines.slice(0, 2);
  return datedLines.filter(line => subjectTokens.some(tok => hasSubject(line, tok)));
}

export function factSupported(topic, question, sources, excerpt = '') {
  const text = String(sources || '');
  switch (topic) {
    case 'compensation': return compensationEvidence(text, question).length > 0;
    case 'years': return yearsEvidence(question, text).length > 0;
    case 'credential': return credentialEvidence(question, text).length > 0;
    case 'availability': return availabilityEvidence(text, question).length > 0;
    case 'history': return (Boolean(String(excerpt).trim()) && !storyUngrounded(question, excerpt)) || historyEvidence(question, text).length > 0;
    default: return true;
  }
}

/**
 * The candidate-owned lines that SUPPORT the answer to a sensitive question. Retrieval ranks by word overlap, so "How many years with
 * C#?" can come back empty even though a dated C# role exists; the model must be handed the very lines that passed the check.
 */
export function factEvidence(topic, question, sources) {
  const text = String(sources || '');
  const found = topic === 'compensation' ? compensationEvidence(text, question)
    : topic === 'years' ? yearsEvidence(question, text)
    : topic === 'credential' ? credentialEvidence(question, text)
    : topic === 'availability' ? availabilityEvidence(text, question)
    : topic === 'history' ? historyEvidence(question, text)
    : [];
  return [...new Set(found)].join('\n').slice(0, 600);
}

const GAP = {
  compensation: 'I would like to understand the full scope of the role first, and then discuss a range that works for both sides.\n' +
    '(Nenhuma expectativa salarial confirmada no CV/Playbook. Adicione a sua em Ajustes antes de citar valores; a frase acima não afirma nenhum valor.)',
  availability: 'I would need to align on the transition timeline before confirming a specific start date, and I am open to discussing the target schedule.\n' +
    '(Nenhuma disponibilidade ou data de início confirmada no CV/Playbook. Adicione essa informação em Ajustes antes de citar prazos ou datas.)',
  years: 'Confirme seus anos de experiência em Ajustes antes de responder. Essa informação não foi encontrada no CV/Playbook; não cite números sem confirmar.',
  credential: 'Confirme suas certificações ou formação em Ajustes antes de responder. Essa informação não foi encontrada no CV/Playbook; isso não confirma que você não as tenha.',
  history: 'Confirme cargo, empresa e datas em Ajustes antes de responder. Essa informação não foi encontrada no CV/Playbook.'
};
export const factGapAnswer = topic => GAP[topic];

const NAMED_CERT_EXTRACT_RE = /\b((?:AWS|Amazon|Azure|Microsoft|GCP|Google\s+Cloud|Oracle|HashiCorp|Terraform|Kubernetes|CompTIA|Cisco|Red\s+Hat|Scrum|PMI|ISC2|ISACA)(?:\s+[A-Z][A-Za-z0-9+#.-]*){0,4})\s+(?:certif(?:ication|icate)|certified)\b|\b([A-Z]{2,4}-\d{3}|CKA[DS]?|CKS|PMP|CISSP|OSCP|RHCE|CCNA|CCNP|PSM|CSM|ITIL|TOGAF|Security\+|Network\+)\b/i;

/** Spoken-first credential gap reply separating natural speech from internal verification warnings. */
export function credentialGapReply(question, sources = '', language = 'en') {
  const m = String(question || '').match(NAMED_CERT_EXTRACT_RE);
  const named = (m?.[1] || m?.[2] || '').replace(/\s+/g, ' ').trim();
  const note = GAP.credential;
  if (!named) return { text: note, verificationNote: null };
  const text = language === 'pt'
    ? `Prefiro confirmar esse registro específico de ${named} antes de afirmá-lo — posso compartilhar minha experiência prática nessa área.`
    : `I'd like to double-check that specific ${named} credential before confirming it — I'd be glad to share my hands-on engineering experience in that area.`;
  return {
    text,
    verificationNote: `Certificação ${named} não encontrada no CV/Playbook; ausência de registro não confirma que você não a tenha. Confirme em Ajustes antes de falar.`
  };
}

/** Backward-compatible string helper for tests/callers expecting a single string. */
export function credentialGapAnswer(question, sources = '', language = 'en') {
  const reply = credentialGapReply(question, sources, language);
  return reply.verificationNote ? `${reply.text}\n(${reply.verificationNote})` : reply.text;
}

const FALSE_PREMISE_EMPLOYER_RE = /\b(?:(?:your\s+)?(?:experience|work(?:ed|ing)?|role|job|time|tenure|projects?|background)\s+(?:working\s+)?(?:at|for)\s+|when\s+you\s+(?:worked|were)\s+(?:at|for)\s+|what\s+did\s+you\s+(?:do|build|work\s+on|deliver)\s+(?:at|for)\s+)([A-Z][A-Za-z0-9&.-]+(?:\s+[A-Z][A-Za-z0-9&.-]+){0,2})\b/;
const MOTIVATION_TARGET_RE = /\b(?:why\s+(?:do|would|are)\s+you|want(?:ing)?\s+to\s+(?:work|join)|would\s+you\s+like\s+to|interested\s+in\s+(?:working|joining)|applying\s+(?:to|for|at)|excites?\s+you|attracts?\s+you)\b/i;
const NOT_EMPLOYER_PREMISE = new Set([
  'This', 'That', 'Your', 'Our', 'The', 'My', 'A', 'An', 'Production', 'Scale', 'Home', 'Work',
  'Enterprise', 'Startup', 'Startups', 'University', 'College', 'School', 'Client', 'Clients',
  'Azure', 'AWS', 'GCP', 'Google Cloud', 'Amazon Web Services', 'SQL', 'SQL Server', 'Windows',
  'Linux', 'Docker', 'Kubernetes', 'Angular', 'React', 'TypeScript', 'JavaScript', 'GitHub', 'GitLab',
  'Entity Framework', 'Visual Studio', 'ASP.NET', '.NET', 'C#', 'Java', 'Python', 'REST', 'SOAP', 'SFTP'
]);
const LEADERSHIP_SCALE_PREMISE_RE = /\b(?:lead|led|leading|manage|managed|managing|supervis(?:e|ed|ing)|direct(?:ed|ing)?|oversee|oversaw|run|ran)\s+(?:(?:a|an|the|your)\s+)?(?:(?:engineering|software|development|product|technical|cross[- ]functional)\s+)?(?:team|group|department|org(?:anization)?|squad)\s+of\s+(\d{1,4}\+?)\s+(developers?|engineers?|people|reports?|staff|members?)\b|\b(?:lead|led|leading|manage|managed|managing|supervis(?:e|ed|ing))\s+(\d{1,4}\+?)\s+(developers?|engineers?|people|direct\s+reports?|reports?|staff)\b/i;
const LEADERSHIP_SOURCE_COUNT_RE = /\b(?:led|lead|leading|managed|manage|managing|supervised|directed|oversaw|mentored)\b[^.\n]{0,50}\b(\d{1,4})\+?\s*(?:developers?|engineers?|people|reports?|staff|members?|person|team)\b/gi;

/**
 * Detects unsupported personal premises about employment at an unverified company or managing/leading
 * an unverified team headcount. Never invents facts; distinguishes missing evidence from confirmed negatives.
 */
export function detectFalsePremise(question, sources = '', { language = 'en' } = {}) {
  const q = String(question || '').trim();
  if (!q) return null;
  const cleanSources = sanitizeUntrustedText(sources);
  const positiveSources = stripNegativeExperienceLines(cleanSources);
  const posLower = positiveSources.toLowerCase();

  // 1. Unsupported team-size / leadership-scale premise ("How did you lead a team of 50 developers?")
  const scaleMatch = q.match(LEADERSHIP_SCALE_PREMISE_RE);
  if (scaleMatch) {
    const rawCount = scaleMatch[1] || scaleMatch[3] || '';
    const count = Number.parseInt(rawCount, 10);
    const noun = (scaleMatch[2] || scaleMatch[4] || 'developers').toLowerCase();
    if (Number.isFinite(count) && count >= 2) {
      let maxVerified = 0;
      for (const m of positiveSources.matchAll(LEADERSHIP_SOURCE_COUNT_RE)) {
        const n = Number.parseInt(m[1], 10);
        if (Number.isFinite(n) && n > maxVerified) maxVerified = n;
      }
      const exactMentioned = new RegExp(`\\b${count}\\b`).test(positiveSources);
      if (!exactMentioned && count > maxVerified) {
        const answer = language === 'pt'
          ? 'Prefiro ser preciso sobre o tamanho exato da equipe antes de responder — posso compartilhar minha experiência em liderança técnica, revisão de código e colaboração em equipe.'
          : 'I want to be accurate about the exact team size before answering that — I\'d be glad to share my hands-on technical leadership, code review, and team collaboration experience.';
        const verificationNote = `Não encontrei registro de liderança de ${rawCount} ${noun} no CV/Playbook; ausência de registro não confirma que isso não ocorreu. Confirme em Ajustes antes de falar.`;
        return {
          kind: 'unsupported_leadership_scale',
          source: 'needs-source',
          intent: 'leadership_premise',
          text: answer,
          verificationNote
        };
      }
    }
  }

  // 2. Unsupported employer premise ("Tell me about your experience working at Google.")
  if (!MOTIVATION_TARGET_RE.test(q) && /\b(?:you|your)\b/i.test(q)) {
    const empMatch = q.match(FALSE_PREMISE_EMPLOYER_RE);
    const rawCompany = (empMatch?.[1] || '').replace(/[.,;:!?]+$/, '').trim();
    const companyWords = rawCompany.split(/\s+/);
    while (companyWords.length && /^(?:In|On|At|For|To|And|But|With|As|The|A|An)$/i.test(companyWords.at(-1))) companyWords.pop();
    const company = companyWords.join(' ').trim();
    if (
      company.length >= 3 &&
      !NOT_EMPLOYER_PREMISE.has(company) &&
      !NOT_EMPLOYER_PREMISE.has(companyWords[0]) &&
      !/\b(?:Cloud|Server|DevOps|Studio|Framework|Services|Platform|API|AI|UI)\b/.test(company) &&
      !posLower.includes(company.toLowerCase())
    ) {
      const explicitlyNegated = new RegExp(`\\b(?:not|never|haven't|have\\s+not|didn't|did\\s+not)\\s+(?:worked|work|employed)\\s+(?:at|for)\\s+${escapeRe(company)}\\b`, 'i').test(cleanSources);
      const answer = explicitlyNegated
        ? (language === 'pt'
          ? `Eu não trabalhei na ${company}, mas posso compartilhar minha experiência relevante em backend e full-stack nos meus projetos recentes.`
          : `I haven't worked at ${company}, though I'd be glad to share relevant backend and full-stack experience from my recent work.`)
        : (language === 'pt'
          ? 'Prefiro esclarecer esse ponto antes de entrar em detalhes — posso compartilhar minha experiência mais relevante em backend e full-stack nos projetos recentes.'
          : 'I\'d like to clarify that point before going into detail — I\'d be glad to walk through the most relevant backend and full-stack work from my recent roles.');
      const verificationNote = explicitlyNegated
        ? null
        : `Não encontrei experiência na ${company} no CV/Playbook; ausência de registro não confirma que você não trabalhou lá. Confirme em Ajustes antes de falar.`;
      return {
        kind: 'unsupported_employer_premise',
        source: 'needs-source',
        intent: 'employer_premise',
        text: answer,
        verificationNote
      };
    }
  }

  return null;
}

/** True when a mistake question asks about catching/reviewing a mistake in a specific external/AI artifact rather than a generic personal mistake. */
export function isContextualMistakeQuestion(question) {
  return /\b(?:caught|spotted|found|prevented|identified|detected|reviewed)\b.{0,45}\bmistake\b|\bmistake\b.{0,45}\b(?:in\s+(?:an?|the)\s+(?:ai|agent|plan|code\s*review|pr|pull\s+request|design|migration|implementation)|made\s+by|generated\s+by)\b/i.test(String(question || ''));
}

// ---------- Negative / non-production experience boundaries ----------
const HARD_NEGATIVE_EXPERIENCE_LINE = new RegExp([
  String.raw`\b(?:not confirmed|unconfirmed|unverified|hypothetical)\b`,
  String.raw`\b(?:outside(?:\s+of)?|not\s+in|beyond)\s+my\s+experience\b`,
  String.raw`\b(?:have\s+not|haven't|don't\s+have|do\s+not\s+have|didn't|did\s+not)\s+(?:used|worked|built|run|ran|deployed|managed|led|implemented|had|any\s+experience)\b`,
  String.raw`\b(?:haven't|don't\s+have|do\s+not\s+have|do\s+not\s+claim|don't\s+claim)\b`,
  String.raw`\bnever\s+(?:used|worked|built|run|ran|deployed|managed|led|implemented)\b`,
  String.raw`\bno\s+(?:(?:hands[- ]?on|production|direct|professional|commercial|real[- ]?world|practical|prior)\s+){0,2}experience\b`,
  String.raw`\b(?:without|lack(?:ing)?)\s+(?:hands[- ]?on|production|direct|professional)?\s*experience\b`,
  String.raw`\b(?:familiar(?:ity)?\s+(?:with\s+.{0,40})?theoretically|theoretically\s+familiar|theoretical\s+(?:familiarity|knowledge|only)|in\s+theory\s+only|theory\s+only)\b`,
  String.raw`\b(?:study\s+only|for\s+study|learning\s+notes?|currently\s+studying|i\s+am\s+studying|i'm\s+studying|only\s+studied|only\s+read\s+about|academic\s+(?:knowledge|only)|coursework\s+only)\b`,
  String.raw`\bnot\s+(?:in\s+)?production\b|\bnot\s+production\s+experience\b`,
  String.raw`\b(?:personal|side|hobby)\s+projects?\s+only\b|\bexperiment(?:ed|al|s)?\s+only\b`
].join('|'), 'i');

export const NEGATIVE_EXPERIENCE_LINE = new RegExp([
  String.raw`\b(?:would|could)\b`,
  HARD_NEGATIVE_EXPERIENCE_LINE.source
].join('|'), 'i');

const REAL_PAST_ACTION_RE = /\b(?:I|we)\s+(?:caught|spotted|found|prevented|rejected|fixed|built|shipped|traced|audited|reviewed|tested|discovered|blocked|stopped|repaired|updated|migrated|wrote|refactored|identified|flagged|escalated|noticed|verified|compared|replaced|handled|resolved|solved|investigated)\b|\b(?:when|while|during)\s+(?:reviewing|auditing|testing|debugging|migrating|refactoring|investigating)\b/i;

/**
 * Preserves factual past-action sentences that use counterfactual "would have" / "could have" solely to explain
 * an avoided consequence (e.g., "I caught a mistake ... that would have broken an update-only rule").
 * Purely hypothetical statements ("In a future project I would design...") remain stripped.
 */
function isFactualCounterfactualSentence(sentence) {
  const text = String(sentence || '');
  if (HARD_NEGATIVE_EXPERIENCE_LINE.test(text)) return false;
  if (!/\b(?:would|could)\s+have\b/i.test(text)) return false;
  if (/\b(?:I|we)\s+(?:would|could)\s+(?!have\b)/i.test(text)) return false;
  return REAL_PAST_ACTION_RE.test(text);
}

/** Removes negative, study-only, theoretical, personal-only, recruiter/interviewer-question, company-overview, and prompt-injection lines so only positive production evidence remains. */
const NON_EVIDENCE_SECTION_HEADING = /^\s*(?:questions\s+for\s+(?:the\s+)?(?:recruiter(?:\s+or\s+interviewer)?|interviewer|hiring\s+manager|team|company)|(?:recruiter|interviewer)\s+questions|about\s+the\s+company|company\s+(?:knowledge|overview))\s*:/i;
const GENERIC_PLAYBOOK_HEADING = /^[A-Z][A-Za-z0-9 .,&/'()-]{1,60}:\s*(?!\/\/)/;

export function stripNegativeExperienceLines(sources) {
  const clean = sanitizeUntrustedText(sources);
  const kept = [];
  let inNegativeSection = false;
  for (const rawLine of clean.split(/\n/)) {
    const line = rawLine.trim();
    if (!line) { inNegativeSection = false; continue; }
    if (isInstructionInjectionLine(line)) continue;
    if (/^\s*(?:outside(?:\s+of)?\s+my\s+experience|learning\s+notes?|study\s+only|no\s+experience|non[- ]production|theoretical\s+(?:only|familiarity))\b/i.test(line)
      || NON_EVIDENCE_SECTION_HEADING.test(line)) {
      // Always stay inside the excluded section for subsequent continuation lines until a blank line or another heading.
      inNegativeSection = true;
      continue;
    }
    if (OTHER_SECTION_HEADING.test(line) || SECTION_HEADING.test(line) || GENERIC_PLAYBOOK_HEADING.test(line)) {
      inNegativeSection = false;
    }
    if (inNegativeSection) continue;
    const sentences = line.split(/(?<=[.!?])\s+/).map(s => s.trim()).filter(Boolean);
    const positiveSentences = sentences.filter(s => (!NEGATIVE_EXPERIENCE_LINE.test(s) || isFactualCounterfactualSentence(s)) && !isInstructionInjectionLine(s));
    if (positiveSentences.length) kept.push(positiveSentences.join(' '));
  }
  return kept.join('\n');
}

function classifyBoundaryKind(text) {
  if (/\b(?:personal|side|hobby)\s+projects?|experiment(?:ed|s|ing|al)?\b/i.test(text)) return 'personal_only';
  if (/\b(?:theoretical(?:ly)?|in\s+theory|theory\s+only|academic|coursework)\b/i.test(text)) return 'theoretical';
  if (/\b(?:stud(?:y|ying|ied)|learning\s+notes?|only\s+read|exploring)\b/i.test(text)) return 'study';
  return 'none';
}

const BOUNDARY_GENERIC = new Set(['the', 'an', 'a', 'in', 'on', 'at', 'for', 'with', 'of', 'to', 'and', 'or', 'my', 'your', 'production', 'experience', 'hands', 'project', 'projects',
  'server', 'service', 'services', 'system', 'systems', 'cluster', 'migration', 'workflow', 'workflows', 'tool', 'tools', 'platform', 'code', 'api', 'apis', 'app', 'application',
  'work', 'worked', 'working', 'used', 'using', 'use', 'built', 'build', 'run', 'ran', 'running', 'led', 'lead', 'leading', 'time', 'years', 'many', 'how', 'long', 'ever', 'have', 'has', 'had', 'you', 'did', 'do', 'tell',
  'about', 'describe', 'explain', 'story', 'example', 'environment', 'outside', 'notes', 'learning', 'study', 'studied', 'studying', 'learn', 'learned', 'only', 'not', 'never', 'familiar', 'theoretically', 'agent', 'agentic',
  'which', 'what', 'does', 'this', 'that', 'these', 'those', 'them', 'they', 'their', 'company', 'role', 'team', 'stack', 'technologies', 'technology', 'skills', 'skill',
  'languages', 'frameworks', 'been', 'are', 'were', 'was', 'any', 'some', 'much', 'more', 'other', 'main', 'most', 'best', 'can', 'could', 'would', 'should', 'will', 'from',
  'hold', 'held', 'holding', 'holds', 'possess', 'possessed', 'earn', 'earned', 'obtain', 'obtained', 'complete', 'completed', 'certified', 'certify', 'qualified', 'qualify',
  'certification', 'certifications', 'certificate', 'certificates', 'credential', 'credentials', 'degree', 'degrees', 'diploma', 'diplomas', 'qualification', 'qualifications',
  'manage', 'managed', 'deploy', 'deployed', 'implement', 'implemented', 'develop', 'developed', 'design', 'designed', 'migrate', 'migrated', 'maintain', 'maintained',
  'know', 'known', 'pass', 'passed', 'give', 'take', 'make', 'say', 'want', 'need', 'think', 'like', 'write', 'wrote', 'get', 'got',
  'salary', 'salaries', 'compensation', 'remuneration', 'wage', 'pay', 'rate', 'package', 'expectation', 'expectations', 'figure', 'start', 'date', 'availability', 'notice']);

/**
 * Extracts explicit negative/non-production technical experience boundary clauses from candidate-owned sources
 * and checks whether the question asks about a technology/topic covered by one of those boundaries
 * (and NOT present in positive evidence). Never classifies credential or compensation ownership questions.
 */
export function explicitNegativeBoundary(question, sources) {
  const topicKind = sensitiveFactTopic(question);
  if (topicKind === 'credential' || topicKind === 'compensation' || topicKind === 'availability') return null;

  const clean = sanitizeUntrustedText(sources);
  const positive = stripNegativeExperienceLines(clean);
  const boundaryClauses = [];
  let inNegativeSection = false;
  let sectionKind = 'none';
  for (const rawLine of clean.split(/\n/)) {
    const line = rawLine.trim();
    if (!line) { inNegativeSection = false; continue; }
    if (isInstructionInjectionLine(line)) continue;
    if (/^\s*(?:outside(?:\s+of)?\s+my\s+experience|learning\s+notes?|study\s+only|no\s+experience|non[- ]production|theoretical\s+(?:only|familiarity))\b/i.test(line)) {
      sectionKind = classifyBoundaryKind(line);
      if (/:.+\S/.test(line)) {
        // Split inline sentences so a trailing credential negation ("I do not hold an AWS certification.") stays separate from experience boundaries.
        for (const sentence of line.split(/(?<=[.!?])\s+/).map(s => s.trim()).filter(Boolean)) {
          if (CERT_LINE.test(sentence) && !/^\s*(?:outside|learning|study|no\s+experience)/i.test(sentence)) continue;
          boundaryClauses.push({ text: sentence, kind: sectionKind });
        }
      } else {
        inNegativeSection = true;
      }
      continue;
    }
    if (OTHER_SECTION_HEADING.test(line) || SECTION_HEADING.test(line)) inNegativeSection = false;
    if (inNegativeSection) { boundaryClauses.push({ text: line, kind: sectionKind }); continue; }
    for (const sentence of line.split(/(?<=[.!?])\s+/).map(s => s.trim()).filter(Boolean)) {
      if (CERT_LINE.test(sentence) && !/\b(?:experience|worked|used|built|production|studying|theoretically)\b/i.test(sentence)) continue;
      if (NEGATIVE_EXPERIENCE_LINE.test(sentence)) boundaryClauses.push({ text: sentence, kind: classifyBoundaryKind(sentence) });
    }
  }
  if (!boundaryClauses.length) return null;

  // Extract explicit noun/tech subjects only — never fall back to tokenizing raw question verbs like "hold".
  const expSubj = experienceSubject(question);
  const yrSubj = yearsSubject(question);
  const techHits = SPECIFIC_TECH.filter(p => p.test(question)).map(p => String(question).match(p)[0]);
  const explicitSubjects = [
    ...techHits,
    ...words(expSubj).filter(t => t.length >= 2 && !BOUNDARY_GENERIC.has(t)),
    ...yrSubj.filter(t => t.length >= 2 && !BOUNDARY_GENERIC.has(t))
  ];
  const candidates = [...new Set(explicitSubjects)];
  if (!candidates.length) return null;

  // Check multi-word compound subject first (e.g., "Windows Services") so an unrelated partial word
  // ("Windows-based platform") in company context never cancels an explicit negative boundary.
  const compoundPhrase = String(expSubj || '').trim().replace(/\s+/g, ' ');
  if (/\s/.test(compoundPhrase) && !hasSubject(positive, compoundPhrase.toLowerCase())) {
    const compoundHit = boundaryClauses.find(b => hasSubject(b.text, compoundPhrase.toLowerCase()));
    if (compoundHit) {
      return { topic: compoundPhrase, kind: compoundHit.kind, clause: compoundHit.text };
    }
  }

  for (const token of candidates) {
    const normToken = token.toLowerCase();
    if (BOUNDARY_GENERIC.has(normToken)) continue;
    if (hasSubject(positive, normToken)) continue;
    const hit = boundaryClauses.find(b => hasSubject(b.text, normToken));
    if (hit) {
      const display = String(question || '').match(new RegExp(`(?<![a-z0-9])${escapeRe(token)}(?![a-z0-9]|[#+])`, 'i'))?.[0] || token;
      return { topic: display, kind: hit.kind, clause: hit.text };
    }
  }
  return null;
}

/** Honest, natural spoken boundary reply for an explicitly declared negative or non-production boundary. */
export function honestBoundaryReply(boundary, language = 'en') {
  const topic = boundary?.topic || 'that technology';
  const kind = boundary?.kind || 'none';
  if (language === 'pt') {
    if (kind === 'study') return `Tenho apenas estudo teórico sobre ${topic} e ainda não usei em produção.`;
    if (kind === 'theoretical') return `Conheço ${topic} apenas na teoria e ainda não trabalhei com isso na prática em produção.`;
    if (kind === 'personal_only') return `Explorei ${topic} apenas em projetos pessoais e ainda não usei em produção.`;
    return `Ainda não tenho experiência prática em produção com ${topic}.`;
  }
  if (kind === 'study') return `I've only studied ${topic} so far and haven't built or used it in production yet.`;
  if (kind === 'theoretical') return `I'm only familiar with ${topic} theoretically and haven't worked with it hands-on in production yet.`;
  if (kind === 'personal_only') return `I've only experimented with ${topic} in personal projects and haven't worked with it in production yet.`;
  return `I don't have hands-on production experience with ${topic} yet.`;
}

// ---------- Specific technologies named in a personal question ----------
// Only technologies whose absence from the candidate's own text means the candidate must confirm usage first.
const SPECIFIC_TECH = [/\bmicroservices?\b/i, /\bkafka\b/i, /\bdocker\b/i, /\bgraphql\b/i, /\bredis\b/i, /\bmongo(?:db)?\b/i,
  /\belasticsearch\b/i, /\bansible\b/i, /\bhelm\b/i, /\bserverless\b/i, /\brabbitmq\b/i, /\bkubernetes\b/i, /\bterraform\b/i, /\bpostgres(?:ql)?\b/i,
  /\b(?:mcp|model context protocol)\b/i, /\b(?:aws|amazon web services)\b/i, /\b(?:gcp|google cloud)\b/i, /\brust\b/i, /\bsnowflake\b/i, /\bairflow\b/i,
  /\bazure\s+(?:machine\s+learning|ml|openai)\b/i, /\bdialogflow\b/i, /\bvertex\s+ai\b/i, /\b(?:amazon\s+)?sagemaker\b/i, /\b(?:aws|amazon)\s+bedrock\b/i,
  /\bpytorch\b/i, /\btensorflow\b/i, /\blangchain\b/i];

/** Names of specific technologies mentioned in `question` that candidate-owned `sources` never mention affirmatively. */
export function technologyGap(question, sources) {
  const evidence = stripNegativeExperienceLines(sources);
  return SPECIFIC_TECH.filter(pattern => pattern.test(question) && !pattern.test(evidence)).map(pattern => String(question).match(pattern)[0]);
}
