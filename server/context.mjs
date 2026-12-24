/**
 * Recuperação local de contexto: em vez de mandar CV + vaga + roteiro inteiros ao LLM a cada pergunta,
 * escolhemos só os trechos relevantes. Sem vector DB: chunking + BM25 + regras de intenção (rápido, testável).
 *
 * Por que importa neste projeto: o Ollama roda em CPU (~90-150 tokens/s de leitura de prompt). Cada token
 * de contexto a mais custa tempo antes da primeira palavra, e acima de num_ctx o Ollama corta o prompt.
 */
import { createHash } from 'node:crypto';
import { interviewFamily } from '../shared/interview-intent.mjs';
import { normalizeTechnicalTerms } from '../shared/speech.mjs';
import { isCodingQuestion } from '../shared/question.mjs';
import { detectLanguage } from '../shared/response-language.mjs';
import { asksForStory, asksPersonalExperience, experienceSubject, MULTILINGUAL_SYNONYM_GROUPS } from './interview.mjs';
import { isTechnicalApproach } from './technical-intent.mjs';
import { sensitiveFactTopic } from './candidate-facts.mjs';
import { TUNING } from './private-data.mjs';
import { sanitizeUntrustedText } from './untrusted-input.mjs';

export const DEFAULT_MAX_CHARS = Number(process.env.CONTEXT_MAX_CHARS) || 1500;
export const estimateTokens = chars => Math.ceil(chars / 4);

const STOP_WORDS = new Set(`a an the and or but of to in on at for with by from as is are was were be been being do does did have has had
it its this that these those i you he she we they me my your our their him her them what why how when where which who whom whose tell about
can could would will should please okay ok so just very really yes no not than then also into over under up down out if else get got give
gave make made like let us one any some more most much many such own same other another each every both few all
o a os as um uma de do da dos das em no na nos nas por para com sem que e é ser foi como qual quais quando onde porque sua seu suas seus
você voce me minha meu fale conte sobre mais muito já`.split(/\s+/));

const SYNONYM_GROUPS = MULTILINGUAL_SYNONYM_GROUPS.map(group => [...group]);

function stem(word) {
  if (word.length <= 4) return word;
  if (word.endsWith('ies')) return `${word.slice(0, -3)}y`;
  if (word.length > 5 && word.endsWith('ing')) return word.slice(0, -3);
  if (word.length > 5 && word.endsWith('ed')) return word.slice(0, -2);
  if (word.endsWith('s') && !word.endsWith('ss')) return word.slice(0, -1);
  return word;
}

const TOKEN = /[\p{L}\p{N}][\p{L}\p{N}#+]*(?:[.\-'’][\p{L}\p{N}#+]+)*/gu;
/** Termos normalizados (minúsculas, sem acento, stem simples). Tokens como "asp.net" também geram "asp" e "net". */
export function tokenize(text) {
  const out = [];
  const normalized = String(text || '').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '');
  for (const raw of normalized.match(TOKEN) || []) {
    const parts = /[.\-'’]/.test(raw) ? [raw, ...raw.split(/[.\-'’]/)] : [raw];
    for (const part of parts) if (part && !STOP_WORDS.has(part) && (part.length > 1 || /[#+]/.test(part))) out.push(stem(part));
  }
  return out;
}

// Dataset-provided additions: each {anchor, add} inserts words right after `anchor` inside its existing group.
for (const { anchor, add } of TUNING.synonymAdditions || []) {
  const group = SYNONYM_GROUPS.find(items => items.includes(anchor));
  if (group) group.splice(group.indexOf(anchor) + 1, 0, ...add.filter(word => !group.includes(word)));
}
const SYNONYMS = new Map();
for (const group of SYNONYM_GROUPS) {
  const stems = group.flatMap(word => tokenize(word));
  for (const term of stems) SYNONYMS.set(term, [...(SYNONYMS.get(term) || []), ...stems.filter(other => other !== term)]);
}

const isBullet = line => /^[-•*·▪●–]\s*/.test(line);
const DATED_HEADER = /\b(?:19|20)\d{2}\s*(?:-|–|—|to)\s*(?:(?:19|20)\d{2}|present|current)\b/i;
const isDatedHeader = line => !isBullet(line) && line.length <= 120 && DATED_HEADER.test(line);
/**
 * Divide em trechos de ~420 chars: respeita parágrafos e entradas ("Empresa — Cargo (anos)"). Trechos
 * continuados repetem o cabeçalho da entrada para não perder "onde isto aconteceu".
 * Nunca funde dois empregadores datados diferentes no mesmo trecho.
 */
export function chunkTextWithBlocks(text, maxChars = 420) {
  const blocks = String(text || '').replace(/\r\n?/g, '\n').split(/\n\s*\n/).map(block => block.trim()).filter(Boolean);
  const chunks = [];
  for (let blockIndex = 0; blockIndex < blocks.length; blockIndex++) {
    const block = blocks[blockIndex];
    const lines = block.split('\n').map(line => line.trim()).filter(Boolean);
    const datedCount = lines.filter(isDatedHeader).length;
    if (block.length <= maxChars && datedCount <= 1) { chunks.push({ text: block, blockIndex }); continue; }
    // Linha única e longa: quebra por frases.
    const units = lines.length === 1 ? block.split(/(?<=[.!?])\s+/) : lines;
    let header = '';
    let current = '';
    const flush = () => { if (current.trim()) chunks.push({ text: current.trim(), blockIndex }); current = ''; };
    for (const unit of units) {
      const isHeader = lines.length > 1 && !isBullet(unit) && unit.length <= 100;
      const startsNewEmployer = isDatedHeader(unit) && DATED_HEADER.test(current);
      if (startsNewEmployer || (isHeader && current.length >= 150)) flush();       // nova entrada (novo cargo/empresa)
      if (current && current.length + unit.length + 1 > maxChars) flush();
      if (!current && header && !isHeader && lines.length > 1) current = header;
      if (isHeader) header = unit;
      current += `${current ? '\n' : ''}${unit}`;
    }
    flush();
  }
  // Rótulos curtos ("Skills") grudam no trecho seguinte, sem fundir dois empregadores datados distintos
  // e sem anexar a última frase de um parágrafo anterior ao cabeçalho de outro bloco.
  const merged = [];
  for (let i = 0; i < chunks.length; i++) {
    const next = chunks[i + 1];
    const prevBlock = i > 0 ? chunks[i - 1].blockIndex : -1;
    const sameBlock = Boolean(next && chunks[i].blockIndex === next.blockIndex);
    const isShortStandaloneLabel = Boolean(
      next && !sameBlock && chunks[i].blockIndex !== prevBlock && !/[.!?]\s*$/.test(chunks[i].text.trim())
    );
    const bothDated = next && DATED_HEADER.test(chunks[i].text) && DATED_HEADER.test(next.text);
    if (!bothDated && (sameBlock || isShortStandaloneLabel) && chunks[i].text.length < 80 && i + 1 < chunks.length && chunks[i].text.length + next.text.length <= maxChars * 1.3) {
      chunks[i + 1] = { text: `${chunks[i].text}\n${next.text}`, blockIndex: next.blockIndex };
    } else merged.push(chunks[i]);
  }
  return merged;
}

export function chunkText(text, maxChars = 420) {
  return chunkTextWithBlocks(text, maxChars).map(item => item.text);
}

/** BM25 sobre todos os trechos de todas as fontes; query = Map(termo → peso). */
function scoreChunks(chunks, query) {
  const N = chunks.length || 1;
  const avgLen = chunks.reduce((sum, chunk) => sum + chunk.len, 0) / N || 1;
  const docFreq = new Map();
  for (const chunk of chunks) for (const term of chunk.tf.keys()) docFreq.set(term, (docFreq.get(term) || 0) + 1);
  const k1 = 1.4; const b = 0.75;
  for (const chunk of chunks) {
    let score = 0;
    for (const [term, weight] of query) {
      const tf = chunk.tf.get(term);
      if (!tf) continue;
      const df = docFreq.get(term);
      const idf = Math.log(1 + (N - df + 0.5) / (df + 0.5));
      score += weight * idf * ((tf * (k1 + 1)) / (tf + k1 * (1 - b + b * (chunk.len / avgLen))));
    }
    chunk.score = score;
  }
}

const INTENT_RULES = [
  ['intro', /\b(?:tell me (?:a (?:little|bit) )?(?:more )?about (?:yourself|your (?:(?:professional|work|career|overall) )?(?:background|career(?:\s+so\s+far)?|journey|experience(?:\s+so\s+far)?\b(?!\s+(?:with|in|on|of|using|[a-z]+ing)\b)))|about yourself|introduce yourself|(?:walk|talk|take) me through (?:your )?(?:(?:professional|work|career|overall|technical) )?(?:resume|cv|background|career|experience\b(?!\s+(?:with|in|on|of|using|[a-z]+ing)\b)|journey|history)|(?:give|share) (?:me )?(?:an? )?(?:brief |quick |short |high[- ]level )?(?:overview|summary) of (?:your )?(?:(?:professional|work|career|overall) )?(?:background|career|experience\b(?!\s+(?:with|in|on|of|using|[a-z]+ing)\b)|resume|work(?:\s+history)?)|(?:professional|career) (?:trajectory|journey|path|history|summary|overview)|your (?:(?:professional|work|career|overall) )?background\b(?!\s+(?:with|in|on|of|using)\b)|how did you get (?:into|started in) (?:software|tech|technology|engineering|development|programming|coding)|(?:fale|conte|me fale) sobre voc[eê]|se apresent)/i],
  ['motivation', /\b(?:considering|thinking (?:of|about)) (?:a |making a )?(?:change|move|switch)|\bnew (?:opportunity|opportunities)|\bwhy (?:do you want|would you (?:like|want)|are you (?:interested|applying|considering|exploring|looking|leaving|interviewing)|did you (?:apply|leave|choose)|should (?:we|i) (?:hire|choose|pick)|this (?:role|position|company|job|opportunity|team)|us\b)|\bwhat (?:interests|interested|attracts|attracted|excites|excited|motivates|motivated|appeals|appealed|draws|drew|brings|brought)(?:\s+to)?\s+you|\bwhat (?:caught your (?:attention|eye|interest)|sparked your interest|made you (?:interested|curious|want to (?:apply|speak|talk|join|connect)))\b|\bwhy .*\b(?:position|role|company|job|opportunity|team|vaga|empresa)\b|\bpor que (?:voc[eê] )?(?:quer|se interessa|dever[ií]amos|devemos)|\bwhat (?:can|do) you (?:bring|offer)/i],
  ['behavioral', /\b(?:tell me about a time|describe a (?:time|situation)|tell me about (?:the |a |an |one )?[a-z -]{0,50}\b(?:you|your)\b|describe (?:the |a |an |one )?[a-z -]{0,50}\b(?:you|your)\b|walk me through a (?:project|system|feature)|give me an example|strengths?|weakness(?:es)?|conflict|disagree|challenge|challenging|hardest|toughest|most difficult|failure|mistake|proud|proudest|achievement|accomplishment|leadership|deadlines?|pressure|stress(?:ful)?|career goals?|five years|biggest|greatest|ponto forte|ponto fraco|(?:me\s+)?(?:fale|conte|descreva)\s+(?:sobre|de)\s+(?:um|uma)\s+(?:bug|erro|defeito|incidente|problema|desafio|projeto|caso|situa[çc][aã]o|feature|funcionalidade|conflito|prazo)|um(?:a)?\s+(?:bug|erro|defeito|incidente|problema|desafio|caso|situa[çc][aã]o)\s+(?:complex[oa]\s+|dif[ií]cil\s+|cr[ií]tic[oa]\s+)?que\s+voc[êe])\b/i],
  ['experience', /\b(?:your (?:(?:current|previous|last|former|past|recent|own|practical|hands[- ]on|production) )?(?:experience|role|job|position|company|employer|work|project|responsibilit|contribution|architecture|system|service|services|application|platform|codebase|stack)|how\s+you\s+(?:used|applied|implemented|built|worked|designed|handled|solved|improved|migrated|refactored|maintained|tested|learned|studied|practiced)|(?:what|which|how much|how many years?(?:\s+of)?)\b.{0,45}\b(?:experience|exposure|background)\b.{0,25}\b(?:do|did|have)\s+you\b|do you have (?:any |much |some |hands-on |direct |professional |real |previous |prior )?(?:experience|exposure|background)|(?:how\s+(?:familiar|comfortable|experienced)\s+are\s+you|are you (?:familiar|comfortable|experienced))|(?:which|what)\s+(?:versions?|editions?)\s+of\b.{0,45}\b(?:have|did)\s+you\b|(?:trade[- ]?offs?|decisions?|choices?)\b.{0,35}\b(?:have|did)\s+you\s+(?:make|made|take|took|face|faced)|have you (?:worked|used|ever|built|led|managed|implemented|designed|applied|developed|made|chosen|decided|faced|taken|evaluated|balanced)|did you (?:work|use|build|lead|learn|study|choose|decide|make)|you(?:'ve|\s+have)\s+(?:ever\s+)?(?:done|built|worked|used|improved|optimized|tuned|designed|made|chosen|decided)|experi[eê]ncia|voc[eê] (?:j[aá] )?(?:trabalhou|usou|investigou|otimizou|resolveu|liderou|migrou|implementou|construiu|atuou|aprendeu|estudou|tomou|escolheu))\b/i],
  ['concept', /^(?:\s*(?:what (?:is|are|does)|explain|difference between|how (?:does|do|would)|why (?:is|are|do)|when (?:would|should)|o que [eé]|qual a diferen[cç]a)\b|(?!.*\b(?:your|yourself|my|our|sua|seu|suas|seus|that|this|it|them|those|these|first approach|second approach)\b)(?!.*\b(?:you|voc[eê])\s+(?:did|have|had|used|worked|built|led|managed|implemented|deployed|designed|fixed|solved|handled|faced|chose|improved|optimized|learned|studied|practiced|made|decided|fez|usou|trabalhou|construiu|liderou|implementou|aprendeu|estudou|decidiu|escolheu)\b)\s*(?:(?:can|could|would)\s+you\s+(?:please\s+)?(?:briefly\s+)?(?:explain|describe|define|compare)|(?:can|does|do|is|are)\s+(?:a|an)\b|(?:please\s+)?(?:briefly\s+)?(?:compare|define)|(?:voc[eê]\s+)?(?:pode|poderia)\s+(?:me\s+)?(?:explicar|descrever|definir|comparar)|explique|como\s+funciona)\b)/i]
];
// Anchored so a specific employer, technology, or story never becomes a general introduction.
export function isCareerOverview(question) {
  return ['intro', 'previous_experience'].includes(interviewFamily(question));
}

const PERSONAL_PROJECT_Q = /\b(?:(?:personal|own|side|independent|current|github)\s+projects?|projects?\s+(?:(?:that|which)\s+)?you(?:'re|\s+are|\s+have|\s+'ve)?\s+(?:currently\s+|actively\s+)?(?:working\s+on|building|maintaining|developing)|projects?\s+you\s+own|projetos?\s+(?:pessoais?|pessoal|pr[óo]prios?|pr[óo]prio|independentes?|atuais?|atual))\b/i;

const PROFESSIONAL_PRACTICE_RE = new RegExp([
  String.raw`\bhow\s+do\s+you\s+(?:use|work\s+with|evaluate|assess|review|verify|validate|compare|determine|decide|choose|ensure|maintain|improve|approach|handle|manage|balance|weigh|organize|structure|apply)\b.{0,75}\b(?:ai\b|artificial\s+intelligence|coding\s+assistants?|ai[- ]generated|ai\s+(?:responses?|solutions?|tools?|agents?)|code\s+quality|software\s+quality|quality|debugging|architectural\s+trade[- ]?offs?|technical\s+trade[- ]?offs?|trade[- ]?offs?|automated\s+testing|testing|tests?|ci\s*\/?\s*cd|git\b|pull\s+requests?|code\s+reviews?)`,
  String.raw`\bwhat\s+(?:are|do\s+you\s+see\s+as)\s+(?:the\s+)?(?:main\s+|key\s+|biggest\s+)?limitations?\s+of\s+(?:ai\s+(?:coding\s+)?assistants?|ai\s+tools?|ai[- ]assisted\s+(?:coding|development))\b`,
  String.raw`\bcomo\s+voc[êe]\s+(?:usa|utiliza|avalia|revisa|verifica|valida|compara|escolhe|decide|garante|mant[ée]m|aborda|lida\s+com|gerencia|equilibra|organiza|aplica)\b.{0,75}\b(?:ia\b|intelig[êe]ncia\s+artificial|assistentes?\s+de\s+c[óo]digo|c[óo]digo\s+gerado\s+por\s+ia|qualidade(?:\s+de\s+(?:c[óo]digo|software))?|depura[çc][aã]o|debugging|trade[- ]?offs?(?:\s+(?:arquiteturais|t[ée]cnicos))?|testes?\s+automatizados?|ci\s*\/?\s*cd|git\b|pull\s+requests?|code\s+reviews?)`,
].join('|'), 'i');

/** True when a "How do you ..." question asks about the candidate's engineering workflow/practices (AI, quality, debugging, trade-offs, CI/CD, Git/PRs) rather than a pure technical concept or hypothetical troubleshooting scenario. */
export function isProfessionalPracticeQuestion(question) {
  const q = String(question || '');
  if (/\b(?:if|suppose|imagine|assume|how\s+would\s+you)\b/i.test(q)) return false;
  return PROFESSIONAL_PRACTICE_RE.test(q);
}

export function classifyQuestion(question) {
  question = normalizeTechnicalTerms(question);
  if (isCareerOverview(question)) return 'intro';
  if (isCodingQuestion(question)) return 'coding';
  // Candidate-owned sensitive facts (salary/compensation, availability/vacation, credentials, tenure, history) must never be misclassified as 'concept' and rely on verified fact-line injection.
  if (sensitiveFactTopic(question)) return 'general';
  if (PERSONAL_PROJECT_Q.test(question)) return 'experience';
  if (asksPersonalExperience(question) && experienceSubject(question) && !/\b(?:a time|a situation|an incident|challenging|hardest|toughest|most difficult|biggest|greatest|proudest|tell me about (?:a|an|one)\s+(?:backend |frontend |technical )?(?:feature|project|bug|issue|problem|outage|incident))\b/i.test(question)) return 'experience';
  if (isProfessionalPracticeQuestion(question)) return 'experience';
  if (isTechnicalApproach(question)) return 'concept';
  const found = INTENT_RULES.find(([, rule]) => rule.test(question));
  return found ? found[0] : 'general';
}

// caps = máximo de caracteres por fonte; head = quantos primeiros trechos da fonte entram sempre (resumo/cabeçalho);
// minScore = nota BM25 mínima; expand = termos extras; jobTerms = usa termos-chave da vaga para escolher trechos do CV.
const PLAN = {
  coding: { caps: { resume: 0, job: 0, playbook: 0 } },
  concept: { caps: { resume: 450, job: 0, playbook: 350 }, minScore: 0.8, maxChunks: 2 },
  intro: { caps: { resume: 800, job: 250, playbook: 450 }, head: { playbook: 1, resume: 3, job: 1 }, minScore: 0.8, expand: ['summary', 'profile', 'background', 'experience'] },
  motivation: { caps: { resume: 650, job: 800, playbook: 450 }, head: { resume: 1, job: 1 }, minScore: 0.4, jobTerms: true, expand: ['motivation', 'interest', 'goal', 'why'] },
  behavioral: { caps: { resume: 650, job: 0, playbook: 1100 }, minScore: 0.4, expand: ['story', 'example', 'result'] },
  experience: { caps: { resume: 1000, job: 0, playbook: 650 }, minScore: 0.4 },
  general: { caps: { resume: 700, job: 350, playbook: 500 }, minScore: 1 }
};

function topTerms(text, count = 12) {
  const freq = new Map();
  for (const term of tokenize(text)) if (term.length > 2) freq.set(term, (freq.get(term) || 0) + 1);
  return [...freq].sort((a, b) => b[1] - a[1] || b[0].length - a[0].length).slice(0, count).map(([term]) => term);
}

function buildQuery(question, plan, job) {
  const query = new Map();
  const add = (term, weight) => query.set(term, Math.max(query.get(term) || 0, weight));
  for (const term of tokenize(question)) add(term, 1);
  for (const term of [...query.keys()]) for (const related of SYNONYMS.get(term) || []) add(related, 0.4);
  for (const term of plan.expand || []) for (const stemmed of tokenize(term)) add(stemmed, 0.3);
  if (plan.jobTerms) for (const term of topTerms(job)) add(term, 0.5);
  return query;
}

const STACK_QUERY = /\b(?:(?:what|which)\b.{0,45}\b(?:technolog(?:y|ies)|tech\s+stack|stack|skills?|tools?|languages?|frameworks?)\b.{0,65}\b(?:you|your|have\s+you\s+(?:used|worked)|do\s+you\s+(?:use|know|have))|(?:what|which)\b.{0,40}\b(?:this\s+company|the\s+company|the\s+role|this\s+role|the\s+team|we)\b.{0,40}\b(?:use|uses|using|stack|technolog(?:y|ies))\b.{0,65}\b(?:you|your)|(?:what(?:'s| is)\s+)?your\s+(?:main\s+|primary\s+|core\s+)?(?:tech\s+stack|technology\s+stack|stack|skill\s*set|technical\s+skills|technical\s+background|programming\s+languages?))\b/i;
const COMPANY_STACK_REF = /\b(?:this\s+company|the\s+company|the\s+role|this\s+role|the\s+team|our\s+stack)\b/i;
const STORY_META_TERMS = new Set(['story', 'example', 'situation', 'task', 'action', 'result', 'note', 'notes', 'normal', 'added', 'found', 'moved', 'wrote', 'restor', 'servic', 'built', 'work', 'team', 'time']);
const DIRECT_GENERIC_TERMS = new Set([
  'experienc', 'work', 'project', 'system', 'role', 'design', 'team', 'company', 'product', 'production',
  'background', 'skill', 'hand', 'build', 'built', 'us', 'using', 'used', 'year', 'time', 'situat', 'exampl',
]);
const SHORT_TECH_TERM = /^(?:api|sql|c#|net|aws|gcp|aks|eks|ecs|ci|cd|ui|db|ef|di|bi|ml|ai|go)$/;

/** True when the question asks generally about the candidate's verified technology stack/skills or overlap with the company's stack. */
export function isGeneralStackQuery(question) {
  return STACK_QUERY.test(String(question || ''));
}

export function asksCompanyStack(question) {
  return COMPANY_STACK_REF.test(String(question || ''));
}

const CLOSING_QUESTION_RE = /\b(?:any (?:other |more |final |further )?questions(?: (?:from|for) (?:me|us))?|questions (?:for|to) (?:me|us)|what would you like to ask|anything else before we (?:finish|wrap up)|alguma (?:outra )?pergunta|perguntas para (?:mim|n[oó]s)|alguma d[uú]vida)\b/i;
const PLAYBOOK_CLOSING_LINE_RE = /^(?:practice\s+closing(?:_\w+)?\s*:|questions\s+for\s+(?:the\s+)?interviewer\b|closing\s+questions?\b|perguntas\s+para\s+o\s+entrevistador\b)/i;
const PLAYBOOK_SECTION_HEAD_RE = /^(?:[A-ZÀ-Ú][A-ZÀ-Ú0-9 &/_-]{2,}|#{1,4}\s+\S|practice\s+[a-z0-9_]+\s*:)/;

const PLAYBOOK_QUESTION_LIST_HEAD_RE = /\b(?:(?:interview|practice|sample|mock|example|common|prep(?:aration)?)\s+questions?|perguntas\s+(?:de\s+)?(?:entrevista|treino|pr[áa]tica|exemplo))\b/i;

function isQuestionListBlock(block) {
  const trimmed = String(block || '').trim();
  if (!trimmed) return false;
  const firstLine = trimmed.split('\n')[0];
  const heading = firstLine.split(':')[0];
  if (PLAYBOOK_QUESTION_LIST_HEAD_RE.test(heading)) return true;
  const qMarks = (trimmed.match(/\?/g) || []).length;
  if (qMarks < 3) return false;
  const sentences = trimmed.split(/[.!?]+/).map(s => s.trim()).filter(Boolean).length;
  return sentences > 0 && (qMarks / sentences) >= 0.45;
}

function stripClosingPlaybookEntries(text, question) {
  if (!text) return text;
  const allowClosing = CLOSING_QUESTION_RE.test(String(question || ''));
  const cleanedBlocks = String(text)
    .replace(/\r\n?/g, '\n')
    .split(/\n\s*\n/)
    .filter(block => allowClosing || !isQuestionListBlock(block))
    .join('\n\n');
  if (allowClosing) return cleanedBlocks;
  const lines = cleanedBlocks.split('\n');
  const kept = [];
  let skippingSection = false;
  for (const line of lines) {
    const trimmed = line.trim();
    if (PLAYBOOK_CLOSING_LINE_RE.test(trimmed)) {
      // Single-line "Practice closing: ..." entries only skip that line; ALL-CAPS/heading sections skip until next heading.
      skippingSection = !/^practice\s+closing/i.test(trimmed);
      continue;
    }
    if (skippingSection) {
      if (!trimmed) continue;
      if (PLAYBOOK_SECTION_HEAD_RE.test(trimmed)) skippingSection = false;
      else continue;
    }
    kept.push(line);
  }
  return kept.join('\n');
}

const STORY_CATEGORIES = [
  ['defect_debug', /\b(?:bug|defect|error|403|500|root cause|trace|debug|investigat\w*|duplicate|(?:technical|complex|difficult|challenging|hardest|toughest)\s+(?:problem|issue)|problem\s+(?:you\s+)?solved|audit|isolation|crossover|leak|erro|defeito|falha|causa raiz|investig\w*|duplicad\w*|rastrea\w*|problema\s+(?:tecnico|complexo|dificil))\b/i],
  ['outage_incident', /\b(?:outage|incident|production (?:issue|failure)|rollback|monitor\w*|alert|incidente|indisponibilidade)\b/i],
  ['performance_sql', /\b(?:slow|slowdown|latency|stored procedure|execution plan|index\w*|query|lento|lenta|lentidao|latencia|plano de execucao|indice|consulta)\b/i],
  ['modernization', /\b(?:moderniz\w*|legacy|migrat\w*|upgrad\w*|feature flag|legad[oa]|migrac\w*|atualizac\w*)\b/i],
  ['mistake', /\b(?:mistake|wrong|reverted|learned|errei|engano|aprendi|erro que)\b/i],
  ['leadership_team', /\b(?:mentor\w*|code review|conflict|disagree\w*|onboarding|lider\w*|mentoria|conflito|desacordo)\b/i],
  ['feature_delivery', /\b(?:feature|built|delivered|implemented|architecture|funcionalidade|construi|entreguei|implementei|arquitetura)\b/i],
];

const STAR_MARKER_RE = /\b(?:situation|task|action|validation|result|lesson|root\s+cause|outcome|situacao|tarefa|acao|validacao|resultado|causa\s+raiz|aprendizado)\s*:/gi;
const STORY_HEADING_RE = /\b(?:story|historia|incident|outage|bug|defect|case\s+study|postmortem|example)\b/i;
const NON_STORY_META_HEADING_RE = /^(?:strengths?|weakness(?:es)?|motivation|factual\s+boundar\w*|honest\s+boundar\w*|boundaries|style|answer\s+style|professional\s+introduction|introduction|career\s+journey|career\s+overview|project\s+ownership|privacy|limitations?\s+of|comparing\s+two|ai\s+coding\s+assistants?|ai[- ]generated\s+code|software\s+quality|code\s+quality|debugging\s+approach|git\s+and\s+pull\s+requests?|testing\s+and\s+ci|technical\s+trade[- ]?offs?|current\s+project|independent\s+project|pontos?\s+fortes?|pontos?\s+fracos?|motivacao|limites?|estilo|apresentacao)\b/i;
const PAST_NARRATIVE_VERB_RE = /\b(?:(?:i|we)\s+(?:traced|investigated|debugged|found|identified|fixed|resolved|migrated|rebuilt|isolated|compared|reproduced|requested|implemented|added|updated|built|discovered|spotted|handled|solved|caught|prevented|avoided|refactored|redesigned|designed|shipped|wrote|created)|(?:eu|nos)\s+(?:investiguei|investigamos|resolvi|resolvemos|corrigi|corrigimos|encontrei|encontramos|identifiquei|identificamos|implementei|implementamos|migrei|migramos|validei|validamos|comparei|comparamos|encontrei|peguei|evitei))\b/i;
const PAST_EVENT_CUE_RE = /\b(?:during|when|occurred|intermittently|failed|fired|returned|classified|received|omitted|blocked|blocking|stopped|disappeared|eliminados|ocorria|falhou|gerava|ficavam|presas|outage|incident|bug|defect|error|403|500|duplicate|duplicad\w*|timeout|deadlock|race|leak|crossover|mismatch|mistake|broken|wrong|regression|conflict|disagree|slow|slowed|bottleneck|latency)\b/i;

function classifyPlaybookStory(fullText) {
  const folded = foldSimple(fullText);
  const heading = folded.split('\n')[0].split(':')[0].trim();
  const starLabels = new Set([...folded.matchAll(STAR_MARKER_RE)].map(m => m[0].replace(/\s*:\s*$/, '')));
  const starCount = starLabels.size;
  const hasStoryHeading = STORY_HEADING_RE.test(heading);
  const isNonStoryMeta = NON_STORY_META_HEADING_RE.test(heading);
  const hasPastVerbs = PAST_NARRATIVE_VERB_RE.test(folded);
  const hasEventCue = PAST_EVENT_CUE_RE.test(folded);
  const narrative = !isQuestionListBlock(fullText) && (
    starCount >= 2 ||
    (!isNonStoryMeta && ((hasStoryHeading && (hasPastVerbs || hasEventCue)) || (hasPastVerbs && hasEventCue)))
  );
  const narrativeScore = narrative
    ? starCount * 3 + (hasStoryHeading ? 2 : 0) + (hasPastVerbs ? 2 : 0) + (hasEventCue ? 1 : 0)
    : 0;
  return { narrative, narrativeScore, starCount };
}

function foldSimple(text) {
  return String(text || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
}

function profileFingerprint(resume = '') {
  const norm = foldSimple(resume).replace(/\s+/g, ' ').trim();
  return norm ? createHash('sha256').update(norm).digest('hex').slice(0, 8) : 'anon';
}

function storyIdForBlock(text, blockIndex, profileHash = 'anon') {
  const canonical = foldSimple(text).replace(/\s+/g, ' ').trim();
  const contentHash = createHash('sha256').update(canonical).digest('hex').slice(0, 10);
  const firstLine = foldSimple(text).split('\n')[0].replace(/[:—-].*$/, '').trim();
  const slug = firstLine.replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 24) || 'story';
  return `pb:${profileHash}:${blockIndex}:${slug}:${contentHash}`;
}

function detectStoryCategories(text) {
  const folded = foldSimple(text);
  return STORY_CATEGORIES.filter(([, re]) => re.test(folded)).map(([name]) => name);
}

/**
 * Escolhe os trechos de CV / vaga / roteiro relevantes à pergunta.
 * Retorna { intent, mode, resume, job, playbook, storyId, chars, tokens, picked } — textos já recortados.
 */
export function retrieveContext({ question, resume = '', job = '', playbook = '' }, { maxChars = DEFAULT_MAX_CHARS, intent: forcedIntent, storyId: requestedStoryId = null } = {}) {
  const intent = forcedIntent || classifyQuestion(question);
  const plan = PLAN[intent];
  const stackQuery = intent !== 'coding' && isGeneralStackQuery(question);
  const effectiveCaps = { ...plan.caps };
  let effectiveMaxChars = maxChars;
  if (requestedStoryId && intent !== 'coding') {
    effectiveCaps.playbook = Math.max(effectiveCaps.playbook || 0, 1800);
    effectiveMaxChars = Math.max(effectiveMaxChars, 2200);
  }
  if (stackQuery && asksCompanyStack(question) && String(job || '').trim() && effectiveCaps.job < 350) {
    effectiveCaps.job = 350;
  }
  const sources = {
    resume: sanitizeUntrustedText(resume),
    job: sanitizeUntrustedText(job),
    playbook: sanitizeUntrustedText(stripClosingPlaybookEntries(playbook, question))
  };
  const chunks = [];
  const totals = {};
  const playbookBlockMeta = new Map();
  for (const [source, text] of Object.entries(sources)) {
    const list = chunkTextWithBlocks(text);
    totals[source] = list.length;
    list.forEach(({ text: body, blockIndex }, index) => {
      if (source === 'playbook') {
        const entry = playbookBlockMeta.get(blockIndex) || { blockIndex, texts: [] };
        entry.texts.push(body);
        playbookBlockMeta.set(blockIndex, entry);
      }
      const terms = tokenize(body);
      const tf = new Map(); for (const term of terms) tf.set(term, (tf.get(term) || 0) + 1);
      chunks.push({ source, index, blockIndex, body, tf, len: terms.length || 1, score: 0 });
    });
  }
  const profileHash = profileFingerprint(sources.resume);
  const playbookStories = [...playbookBlockMeta.values()].map(entry => {
    const fullText = entry.texts.join('\n');
    const storyClass = classifyPlaybookStory(fullText);
    return {
      blockIndex: entry.blockIndex,
      storyId: storyIdForBlock(fullText, entry.blockIndex, profileHash),
      narrative: storyClass.narrative,
      narrativeScore: storyClass.narrativeScore,
      categories: detectStoryCategories(fullText),
      fullText,
    };
  });
  const picked = { resume: [], job: [], playbook: [] };
  const used = { resume: 0, job: 0, playbook: 0 };
  let total = 0;
  const taken = new Set();
  const take = (chunk, { allowPartial = false } = {}) => {
    const key = `${chunk.source}:${chunk.index}`;
    const room = Math.min(effectiveCaps[chunk.source] - used[chunk.source], effectiveMaxChars - total);
    if (room < 120 || taken.has(key)) return false;
    taken.add(key);
    // Um trecho que não cabe é cortado só se for o primeiro da fonte (ou continuação de uma história travada); caso contrário, é pulado.
    const body = chunk.body.length <= room ? chunk.body : ((picked[chunk.source].length && !allowPartial) ? null : chunk.body.slice(0, room));
    if (body === null) return false;
    picked[chunk.source].push({ ...chunk, body });
    used[chunk.source] += body.length + 2; total += body.length + 2;
    return true;
  };
  let resolvedStoryId = null;
  let lockedPlaybookBlock = null;
  const asksProjectOverview = PERSONAL_PROJECT_Q.test(question) || /\b(?:describe|explain|tell me about)\s+your\s+project\b/i.test(question);
  const singleStoryTurn = Boolean(requestedStoryId || (intent === 'behavioral' && asksForStory(question) && !asksProjectOverview));
  if (singleStoryTurn && intent !== 'coding') {
    effectiveCaps.playbook = Math.max(effectiveCaps.playbook || 0, 1600);
    effectiveMaxChars = Math.max(effectiveMaxChars, 2200);
  }

  if (chunks.length && intent !== 'coding') {
    // 1. Direct verifiable story identity lookup on follow-ups (bound to profile + content hash, never collides across playbooks).
    if (requestedStoryId) {
      const exactStory = playbookStories.find(s => s.storyId === requestedStoryId);
      if (exactStory) {
        const storyChunks = chunks.filter(c => c.source === 'playbook' && c.blockIndex === exactStory.blockIndex);
        for (const sc of storyChunks) take(sc, { allowPartial: true });
        if (picked.playbook.length) {
          resolvedStoryId = exactStory.storyId;
          lockedPlaybookBlock = exactStory.blockIndex;
        }
      }
    }
    // Generic expand words ("example", "story", "result") and generic interview words ("experience", "project", "work")
    // must NEVER inflate directMatches on unrelated employer chunks.
    const directTerms = new Set(tokenize(question).filter(t => (t.length >= 3 || SHORT_TECH_TERM.test(t)) && !DIRECT_GENERIC_TERMS.has(t)));
    for (const chunk of chunks) {
      let direct = 0;
      for (const term of directTerms) if (chunk.tf.has(term)) direct++;
      chunk.directMatches = direct;
    }
    const fullQuery = buildQuery(question, plan, sources.job);
    const resumeQuery = buildQuery(question, { ...plan, expand: [] }, sources.job);
    const nonResumeChunks = chunks.filter(chunk => chunk.source !== 'resume');
    const resumeChunks = chunks.filter(chunk => chunk.source === 'resume');
    if (nonResumeChunks.length) scoreChunks(nonResumeChunks, fullQuery);
    if (resumeChunks.length) scoreChunks(resumeChunks, resumeQuery);

    // Reward chunks whose explicit section heading ("Title: ...") matches the query's terms/synonyms
    // on experience/behavioral turns, and boost documented project sections on personal/independent/current project questions.
    if (intent === 'experience' || intent === 'behavioral') {
      for (const chunk of chunks) {
        if (chunk.source !== 'playbook' && chunk.source !== 'resume') continue;
        const firstLine = chunk.body.split('\n')[0];
        const colonIdx = firstLine.indexOf(':');
        if (colonIdx > 1 && colonIdx <= 80) {
          const headingTokens = new Set(tokenize(firstLine.slice(0, colonIdx)));
          let headBoost = 0;
          for (const [term, weight] of fullQuery) {
            if (headingTokens.has(term)) headBoost += weight * 1.4;
          }
          if (headBoost > 0) chunk.score += headBoost;
        }
        if (asksProjectOverview) {
          const isProjectHeading = /^(?:(?:current|independent|personal|side|own|featured|main)\s+projects?|projetos?\s+(?:pessoais?|pessoal|atuais?|atual|pr[óo]prios?|pr[óo]prio|independentes?))\s*:/i.test(firstLine);
          const isIntroHeading = /^(?:professional\s+introduction|introduction|career\s+journey|summary|profile|apresenta[çc][aã]o)\s*:/i.test(firstLine);
          if (isProjectHeading) {
            chunk.score += 6.0;
            chunk.directMatches = Math.max(chunk.directMatches || 0, 2);
          } else if (!isIntroHeading && /\b(?:personal|independent|own|side|github)\s+(?:software\s+)?project\b/i.test(chunk.body)) {
            chunk.score += 2.5;
            chunk.directMatches = Math.max(chunk.directMatches || 0, 2);
          }
        }
      }
    }

    // On single-story behavioral prompts (e.g. "Tell me about a complex technical problem you solved"),
    // prioritize genuine narrative stories (STAR / situation-action-result) over generic non-story sections
    // such as Strengths, Motivation, or Methodology notes.
    if (singleStoryTurn && lockedPlaybookBlock === null) {
      const narrativeCandidates = playbookStories.filter(s => s.narrative);
      if (narrativeCandidates.length) {
        const qCats = detectStoryCategories(question);
        const specificSubject = experienceSubject(question);
        const subjectMissing = Boolean(specificSubject && !foldSimple(sources.playbook).includes(foldSimple(specificSubject)));
        if (!subjectMissing) {
          const bestNarrative = narrativeCandidates
            .map(story => {
              const storyChunks = chunks.filter(c => c.source === 'playbook' && c.blockIndex === story.blockIndex);
              const bm25 = storyChunks.reduce((max, c) => Math.max(max, c.score || 0), 0);
              const direct = storyChunks.reduce((max, c) => Math.max(max, c.directMatches || 0), 0);
              const catOverlap = qCats.filter(c => story.categories.includes(c)).length;
              const rankScore = bm25 + direct * 2.5 + catOverlap * 2.0 + Math.min(story.narrativeScore, 18) * 0.15;
              return { story, storyChunks, bm25, direct, catOverlap, rankScore };
            })
            .filter(item => item.bm25 > 0 || item.catOverlap > 0 || item.direct > 0)
            .sort((a, b) => b.rankScore - a.rankScore || a.story.blockIndex - b.story.blockIndex)[0];
          if (bestNarrative) {
            for (const sc of bestNarrative.storyChunks) take(sc, { allowPartial: true });
            if (picked.playbook.length) {
              lockedPlaybookBlock = bestNarrative.story.blockIndex;
              resolvedStoryId = bestNarrative.story.storyId;
            }
          }
        }
      }
    }

    for (const [source, count] of Object.entries(plan.head || {})) {
      if (source === 'playbook' && lockedPlaybookBlock !== null) continue;
      chunks.filter(chunk => chunk.source === source).slice(0, count).forEach(take);
    }
    const minScore = plan.minScore ?? 1;
    const ranked = chunks
      .filter(chunk => chunk.score >= minScore || (intent === 'experience' && chunks.length <= 3 && chunk.directMatches >= 1 && chunk.score >= 0.2))
      .sort((a, b) => b.score - a.score);
    // Noise cutoff is relative to the best chunk OF THE SAME SOURCE: a vacancy chunk boosted by job terms must not hide a relevant resume/playbook fact.
    const best = {};
    const maxDirect = {};
    for (const chunk of ranked) {
      best[chunk.source] ??= chunk.score;
      maxDirect[chunk.source] = Math.max(maxDirect[chunk.source] ?? 0, chunk.directMatches || 0);
    }
    const tightRelevance = intent === 'experience' || intent === 'behavioral';
    let extra = 0;
    for (const chunk of ranked) {
      // Never mix a second playbook story into a locked follow-up or a single-story behavioral turn.
      if (chunk.source === 'playbook' && lockedPlaybookBlock !== null && chunk.blockIndex !== lockedPlaybookBlock) continue;
      if (chunk.score < best[chunk.source] * 0.35) continue;        // cauda fraca: ruído
      const strongSource = tightRelevance && (maxDirect[chunk.source] || 0) >= 2;
      // When a source has multi-term direct matches for the asked topic, skip synonym-only or single-broad-word unrelated cases.
      if (strongSource && chunk.directMatches === 0) continue;
      if (strongSource && chunk.directMatches <= 1 && chunk.score < best[chunk.source] * 0.55) continue;
      if (plan.maxChunks && extra >= plan.maxChunks) break;
      if (take(chunk)) {
        extra++;
        // Keep ALL continuation chunks of the exact same playbook story paragraph intact (so root cause / actions / validation / result are never cut off).
        if ((intent === 'behavioral' || intent === 'experience') && chunk.source === 'playbook') {
          if (singleStoryTurn && lockedPlaybookBlock === null) {
            const storyMeta = playbookStories.find(s => s.blockIndex === chunk.blockIndex && s.narrative);
            if (storyMeta) {
              lockedPlaybookBlock = chunk.blockIndex;
              resolvedStoryId ||= storyMeta.storyId;
            }
          }
          const conts = chunks.filter(c => c.source === 'playbook' && c.blockIndex === chunk.blockIndex && c.index > chunk.index);
          for (const cont of conts) take(cont, { allowPartial: lockedPlaybookBlock === chunk.blockIndex });
        }
      }
    }

    // Semantic story-category fallback when BM25 found no playbook story (e.g., cross-lingual query or short single-story playbook),
    // never returning a story when the question asks for a specific unverified technology.
    if (!picked.playbook.length && (intent === 'behavioral' || asksForStory(question)) && playbookStories.length) {
      const qCats = detectStoryCategories(question);
      const specificSubject = experienceSubject(question);
      const subjectMissing = Boolean(specificSubject && !foldSimple(sources.playbook).includes(foldSimple(specificSubject)));
      if (qCats.length && !subjectMissing) {
        const bestStory = playbookStories
          .filter(s => s.narrative)
          .map(s => ({ s, overlap: qCats.filter(c => s.categories.includes(c)).length }))
          .filter(x => x.overlap > 0)
          .sort((a, b) => b.overlap - a.overlap || a.s.blockIndex - b.s.blockIndex)[0];
        if (bestStory) {
          const storyChunks = chunks.filter(c => c.source === 'playbook' && c.blockIndex === bestStory.s.blockIndex);
          for (const sc of storyChunks) take(sc);
          if (picked.playbook.length) resolvedStoryId = bestStory.s.storyId;
        }
      }
    }
    if (!resolvedStoryId && picked.playbook.length && (intent === 'behavioral' || intent === 'experience' || asksForStory(question))) {
      const primaryBlock = picked.playbook[0].blockIndex;
      const meta = playbookStories.find(s => s.blockIndex === primaryBlock && s.narrative);
      if (meta) resolvedStoryId = meta.storyId;
    }

    // Ensure documented project bullets (dated roles) are not hidden by a short high-BM25 Skills line on experience questions.
    if (intent === 'experience' && resumeChunks.length && !picked.resume.some(c => DATED_HEADER.test(c.body))) {
      const topDated = resumeChunks
        .filter(chunk => chunk.score >= 0.35 && DATED_HEADER.test(chunk.body) && ((maxDirect.resume || 0) < 2 || chunk.directMatches >= 1))
        .sort((a, b) => b.score - a.score || a.index - b.index);
      for (const chunk of topDated.slice(0, 2)) take(chunk);
    }

    // Playbook-to-resume entity binding: only bind strongly matched playbook stories to their matching employer/project resume chunk.
    const bindablePlaybook = picked.playbook.filter(chunk => directTerms.size <= 1 ? chunk.directMatches >= 1 : chunk.directMatches >= 2 || (maxDirect.playbook || 0) < 2);
    if ((intent === 'behavioral' || intent === 'experience') && bindablePlaybook.length && resumeChunks.length) {
      const storyTerms = new Set(
        bindablePlaybook.flatMap(chunk => tokenize(chunk.body))
          .filter(term => (term.length >= 4 || SHORT_TECH_TERM.test(term)) && !STORY_META_TERMS.has(term))
      );
      if (storyTerms.size) {
        const linked = resumeChunks
          .map(chunk => {
            let overlap = 0;
            for (const term of storyTerms) if (chunk.tf.has(term)) overlap++;
            return { chunk, overlap };
          })
          .filter(item => item.overlap > 0 && ((maxDirect.resume || 0) < 2 || item.chunk.directMatches >= 1 || intent === 'behavioral'))
          .sort((a, b) => b.overlap - a.overlap || b.chunk.score - a.chunk.score || a.chunk.index - b.chunk.index);
        if (linked.length) {
          const topOverlap = linked[0].overlap;
          const limit = topOverlap >= 2 && (linked[1]?.overlap ?? 0) < topOverlap ? 1 : 2;
          for (const item of linked.slice(0, limit)) {
            if (item.overlap >= Math.max(1, Math.ceil(topOverlap * 0.6))) take(item.chunk);
          }
        }
      }
    }

    // General stack/background queries ("Which technologies have you worked with?"): include verified Skills and primary role chunks from resume.
    if (stackQuery) {
      const skillsChunks = resumeChunks.filter(chunk => /\b(?:skills?|tech(?:nical)?\s+skills?|stack|technologies)\s*:/i.test(chunk.body));
      for (const chunk of skillsChunks) take(chunk);
      for (const chunk of resumeChunks) take(chunk);
      if (asksCompanyStack(question)) {
        const jobChunks = chunks.filter(chunk => chunk.source === 'job');
        if (jobChunks.length) take(jobChunks[0]);
      }
    }
  }

  const out = { intent, mode: intent === 'coding' ? 'code' : 'qa', storyId: resolvedStoryId, picked: {}, totals };
  for (const source of Object.keys(sources)) {
    const list = picked[source].sort((a, b) => a.index - b.index);
    out[source] = list.map(chunk => chunk.body).join('\n\n');
    out.picked[source] = list.map(chunk => chunk.index);
  }
  out.chars = out.resume.length + out.job.length + out.playbook.length;
  out.tokens = estimateTokens(out.chars);
  return out;
}

/**
 * Entrada → tudo que o Ollama precisa. O CV/vaga/roteiro completos NÃO seguem adiante: só o recorte.
 * `question` é limitada para que um falso positivo enorme não estoure o prompt.
 */
function hasFocusedPracticeMatch(question, playbookText) {
  const text = String(playbookText || '').trim();
  if (!text) return false;
  const qTerms = [...new Set(tokenize(question).filter(t => (t.length >= 3 || SHORT_TECH_TERM.test(t)) && !DIRECT_GENERIC_TERMS.has(t)))];
  if (!qTerms.length) return false;
  const blocks = text.split(/\n\s*\n/).map(b => b.trim()).filter(Boolean);
  for (const block of blocks) {
    const firstLine = block.split('\n')[0];
    const colonIdx = firstLine.indexOf(':');
    if (colonIdx > 1 && colonIdx <= 80) {
      const headingTerms = new Set(tokenize(firstLine.slice(0, colonIdx)));
      if (qTerms.some(t => headingTerms.has(t))) return true;
    }
    const bodyTerms = new Set(tokenize(block));
    const directHits = qTerms.filter(t => bodyTerms.has(t)).length;
    if (directHits >= 2) return true;
  }
  return false;
}

export function prepareRequest({ question, resume = '', job = '', playbook = '', style = '', language = 'en' }, options) {
  const started = performance.now();
  const trimmed = String(question).trim().slice(0, 700);
  const practiceQuestion = isProfessionalPracticeQuestion(trimmed) && !options?.stripCandidateContext;
  let intent = options?.intent || classifyQuestion(trimmed);
  const intentMs = performance.now() - started;
  // Generic engineering concepts, integrations, and hypothetical approaches must never pull unrelated CV/job/playbook
  // chunks that derail the model or fabricate personal production setups.
  const personalSubject = asksPersonalExperience(trimmed)
    || isGeneralStackQuery(trimmed)
    || PERSONAL_PROJECT_Q.test(trimmed)
    || /\b(?:my|your)\s+(?:current\s+|previous\s+|last\s+|own\s+|recent\s+|main\s+|primary\s+|core\s+)?(?:project|role|experience|work|system|architecture|team|company|codebase|service|services|api|tech\s+stack|stack|solution)\b/i.test(trimmed);
  let context;
  if (practiceQuestion && !options?.intent && !personalSubject) {
    // Selective retrieval for "How do you ..." professional practice questions:
    // require focused practice material in the candidate's playbook (heading match or >= 2 direct terms)
    // so generic conceptual questions without playbook backing stay pure concept.
    const playbookProbe = String(playbook || '').trim()
      ? retrieveContext({ question: trimmed, resume: '', job: '', playbook }, { ...options, intent: 'experience' })
      : null;
    if (playbookProbe?.playbook && hasFocusedPracticeMatch(trimmed, playbookProbe.playbook)) {
      intent = 'experience';
      context = retrieveContext({ question: trimmed, resume, job: '', playbook }, { ...options, intent: 'experience' });
    } else {
      intent = 'concept';
      context = retrieveContext({ question: trimmed, resume: '', job: '', playbook: '' }, { ...options, intent: 'concept' });
    }
  } else {
    const technical = intent === 'concept' && (options?.stripCandidateContext === true || isTechnicalApproach(trimmed) || !personalSubject);
    const effectiveJob = practiceQuestion ? '' : (technical ? '' : job);
    context = retrieveContext({ question: trimmed, resume: technical ? '' : resume, job: effectiveJob, playbook: technical ? '' : playbook }, { ...options, intent });
  }
  return {
    question: trimmed, style, language, mode: context.mode, intent: context.intent,
    resume: context.resume, job: context.job, playbook: context.playbook, storyId: context.storyId || null,
    context: { chars: context.chars, tokens: context.tokens, picked: context.picked, totals: context.totals,
      fullChars: resume.length + job.length + playbook.length },
    intentMs, prepMs: performance.now() - started
  };
}

/** Termos "técnicos" do CV/vaga (C#, .NET, nomes próprios, siglas) para o Whisper usar como hotwords. */
export function extractHintTerms(text, { maxTerms = 40, maxChars = 360 } = {}) {
  const seen = new Set();
  const terms = [];
  let length = 0;
  const source = String(text || '');
  for (const match of source.matchAll(/[A-Za-z][A-Za-z0-9#+.]*[A-Za-z0-9#+]|[A-Za-z]#|[A-Za-z]{2,}/g)) {
    const raw = match[0];
    const key = raw.toLowerCase();
    const special = /[#+.]|[a-z][A-Z]|^[A-Z]{2,}$/.test(raw);
    // Nome próprio só conta no meio da frase: "Strong"/"Summary" no começo de linha são só palavras comuns.
    const before = source.slice(0, match.index).trimEnd().slice(-1);
    const proper = /^[A-Z][a-z]{3,}$/.test(raw) && before !== '' && !/[.!?:\-•*–—\n]/.test(before) &&
      !/\n\s*$/.test(source.slice(0, match.index));
    if (seen.has(key) || STOP_WORDS.has(key) || !(special || proper) || raw.length > 24) continue;
    if (terms.length >= maxTerms || length + raw.length + 1 > maxChars) break;
    seen.add(key); terms.push(raw); length += raw.length + 1;
  }
  return terms.join(' ');
}
