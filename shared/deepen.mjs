/**
 * "Aprofundar": perguntas complementares prováveis com a resposta pronta para falar (2-4 frases).
 * O modelo devolve blocos `Q:`/`A:` (Entrevista) ou `WHAT TO SAY:`/`WHAT TO ASK:`/`MY SUGGESTION:` (Reunião);
 * aqui o texto é interpretado e filtrado — o que não for confiável é descartado, nunca "consertado".
 */
export const PERSONAL_INTENTS = new Set(['intro', 'motivation', 'behavioral', 'experience']);
export const isPersonalIntent = intent => PERSONAL_INTENTS.has(intent);

export const NOT_IN_SOURCES = 'NOT IN SOURCES';
export const MAX_ITEMS = 4;
const MIN_ANSWER = 25;
const MAX_ANSWER = 520;
const MAX_QUESTION = 120;

// Perguntas fixas de complemento para respostas sobre a própria carreira (respondidas só a partir de fontes verificadas).
export const PERSONAL_QUESTIONS = {
  story: ['What was your role?', 'How did you solve it?', 'What was the result?', 'What did you learn?'],
  profile: ['What is your current role and focus?', 'What are you looking for in your next role?', 'What are you most proud of?']
};
export const personalQuestions = intent => (intent === 'intro' || intent === 'motivation' ? PERSONAL_QUESTIONS.profile : PERSONAL_QUESTIONS.story);

export const MEETING_LABELS = ['WHAT TO SAY', 'WHAT TO ASK', 'MY SUGGESTION'];
const MEETING_TITLE = { 'WHAT TO SAY': 'What to say', 'WHAT TO ASK': 'What to ask', 'MY SUGGESTION': 'My suggestion' };

// Experiência pessoal afirmada numa resposta técnica = invenção (o modelo pequeno faz isso).
const PERSONAL_CLAIM = new RegExp([
  '\\b(?:my|our)\\s+(?:(?:\\w+\\s+){0,2})(?:job|company|employer|role|position|team|project|career|experience|background|client|customer|production|system|service|api|database|outage|incident|migration|certification|degree)s?\\b',
  "\\b(?:i've|we've|i'm|we're)\\b",
  '\\b(?:i|we)\\s+(?:(?:\\w+ly|also|never|always|often|already|just|still|recently|previously|once|ever)\\s+)?(?:have|had)\\b(?!\\s+to\\b)',
  '\\b(?:i|we)\\s+(?:(?:\\w+ly|also|already|still|recently|previously|once)\\s+)?(?:am|are|was|were)\\b',
  '\\b(?:i|we)\\s+(?:(?:\\w+ly|also|once|ever|never|always|often|already|just|still)\\s+)?(?:saved|reduced|improved|increased|decreased|lowered|cut|eliminated|automated|optimized|optimised|sped|accelerated|migrated|built|designed|architected|implemented|developed|created|wrote|refactored|led|managed|mentored|coached|owned|operated|deployed|maintained|supported|worked|used|applied|adopted|handled|resolved|fixed|debugged|diagnosed|investigated|found|discovered|identified|moved|added|introduced|configured|integrated|scaled|secured|tested|delivered|launched|shipped|achieved|accomplished|earned|obtained|held|hold|possess|completed|graduated|studied|learned|faced|encountered|dealt|ran)\\b'
].join('|'), 'i');

const WORD_QTY = '(?:zero|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|thirteen|fourteen|fifteen|sixteen|seventeen|eighteen|nineteen|twenty|thirty|forty|fifty|sixty|seventy|eighty|ninety|hundred|thousand|million|billion|dozen|couple|several|half)(?:[-\\s](?:one|two|three|four|five|six|seven|eight|nine|hundred|thousand))?';
const QTY_UNIT = '(?:months?|weeks?|days?|hours?|hrs?|minutes?|mins?|seconds?|secs?|milliseconds?|millis?|ms|microseconds?|decades?|percent|dollars?|euros?|reais?|people|engineers?|developers?|members?|teams?|clients?|customers?|incidents?|outages?)';
const QUANTITY_CLAIM = new RegExp(`\\b(?:\\d+(?:[.,]\\d+)?\\+?\\s*|${WORD_QTY}\\s+)${QTY_UNIT}\\b|\\b\\d+(?:[.,]\\d+)?\\s?%`, 'gi');
const IMPACT_STMT = /\b(sav(?:e|ed|ing)|reduc(?:e|ed|ing)|increas(?:e|ed|ing)|decreas(?:e|ed|ing)|lower(?:ed|ing)?|cut(?:ting)?|eliminat(?:e|ed|ing)|dropp(?:ed|ing)|drop|fell|shrank|doubl(?:e|ed|ing)|tripl(?:e|ed|ing)|halv(?:e|ed|ing)|achiev(?:e|ed|ing)|improv(?:e|ed|ing)|acceler(?:ate|ated|ating)|boost(?:ed|ing)?|gain(?:ed|ing)?)\b/gi;
const COMPLETED_VERB_MAP = {
  saved: 'saved', saving: 'saved',
  reduced: 'reduced', reducing: 'reduced',
  increased: 'increased', increasing: 'increased',
  decreased: 'decreased', decreasing: 'decreased',
  lowered: 'lowered', lowering: 'lowered',
  cut: 'cut', cutting: 'cut',
  eliminated: 'eliminated', eliminating: 'eliminated',
  dropped: 'reduced', dropping: 'reduced',
  fell: 'reduced', shrank: 'reduced',
  doubled: 'doubled', doubling: 'doubled',
  tripled: 'tripled', tripling: 'tripled',
  halved: 'halved', halving: 'halved',
  achieved: 'achieved', achieving: 'achieved',
  improved: 'improved', improving: 'improved',
  accelerated: 'accelerated', accelerating: 'accelerated',
  boosted: 'boosted', boosting: 'boosted',
  gained: 'gained', gaining: 'gained'
};
const CLAIM_VERB_MAP = {
  ...COMPLETED_VERB_MAP,
  save: 'saved', reduce: 'reduced', increase: 'increased', decrease: 'decreased', lower: 'lowered',
  eliminate: 'eliminated', drop: 'reduced', double: 'doubled', triple: 'tripled', halve: 'halved', achieve: 'achieved',
  improve: 'improved', accelerate: 'accelerated', boost: 'boosted', gain: 'gained'
};
const CLAUSE_SPLIT = /\r?\n|[.!?]+|;+|\s*,\s+(?=(?:but|however|although|though|whereas|while|yet)\b)|\s+\b(?:but|however|although|though|whereas|while|yet)\b\s+|\s*,?\s+\band\s+(?=(?:the|a|an|it|this|that|our|my|we|i|they|deployment|task|job|migration|outage|incident)\b)/i;
const NON_AFFIRMATIVE_CLAUSE = /\b(?:no(?!\s*\.\s*\d)|not|never|none|neither|nor|without|lack|lacks|lacking|missing|cannot|can't|would|could|should|might|may|can|will|shall|must|ought|plan|planned|planning|intend|intended|intending|hope|hoped|hoping|aim|aimed|aiming|target|targeted|targeting|want|wanted|wanting|wish|wished|going to|try|tried|trying|attempt|attempted|attempting|expect|expected|expecting|estimate|estimated|hypothetical|unconfirmed|unverified|if)\b|n't\b|'d\b|'ll\b/i;
const SUBORDINATE_TAIL = /\s+\b(?:after|before|when|while|because|since|so\b|by\s+[a-z]+ing|through\s+[a-z]+ing|via\s+|which\s+|that\s+|where\s+)\b[\s\S]*$/i;
const TENS = { twenty: 20, thirty: 30, forty: 40, fifty: 50, sixty: 60, seventy: 70, eighty: 80, ninety: 90 };
const ONES = { zero: 0, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9,
  ten: 10, eleven: 11, twelve: 12, thirteen: 13, fourteen: 14, fifteen: 15, sixteen: 16, seventeen: 17, eighteen: 18, nineteen: 19, hundred: 100, thousand: 1000 };
const escapeRe = text => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

export function canonicalizeNumbers(text) {
  return String(text || '')
    .replace(/\b(twenty|thirty|forty|fifty|sixty|seventy|eighty|ninety)[-\s]+(one|two|three|four|five|six|seven|eight|nine)\b/gi,
      (_, t, o) => String(TENS[t.toLowerCase()] + ONES[o.toLowerCase()]))
    .replace(/\b(zero|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|thirteen|fourteen|fifteen|sixteen|seventeen|eighteen|nineteen|twenty|thirty|forty|fifty|sixty|seventy|eighty|ninety|hundred|thousand)\b/gi,
      m => String(ONES[m.toLowerCase()] ?? TENS[m.toLowerCase()]))
    .replace(/\b(\d+(?:[.,]\d+)?)\s+percent\b/gi, '$1%');
}

const clausesOf = text => String(text || '').split(CLAUSE_SPLIT).map(c => c.trim()).filter(Boolean);
const isAffirmativeClause = c => !NON_AFFIRMATIVE_CLAUSE.test(c);
const normQty = q => q.replace(/\s+/g, ' ').trim().toLowerCase();

export function hasPersonalClaim(text) {
  return PERSONAL_CLAIM.test(String(text || ''));
}

function normalizeSpan(text, verbMap) {
  return canonicalizeNumbers(text)
    .toLowerCase()
    .replace(IMPACT_STMT, m => verbMap[m.toLowerCase()] || m.toLowerCase())
    .replace(/\b(?:a|an|the)\b/g, ' ')
    .replace(/[,:()]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function extractAchievementPhrase(clause) {
  const firstVerb = new RegExp(IMPACT_STMT.source, 'i').exec(clause);
  const firstQty = new RegExp(QUANTITY_CLAIM.source, 'i').exec(clause);
  const startIdx = firstVerb && firstQty ? Math.min(firstVerb.index, firstQty.index) : firstVerb ? firstVerb.index : 0;
  const fromStart = clause.slice(startIdx);
  const core = fromStart.replace(SUBORDINATE_TAIL, '');
  return normalizeSpan(core, CLAIM_VERB_MAP);
}

const hasBoundedPhrase = (haystack, phrase) =>
  Boolean(phrase) && new RegExp(`(?<![a-z0-9.])${escapeRe(phrase)}(?![a-z0-9%])`, 'i').test(haystack);

function clauseSupports(src, phrase) {
  const normSrc = normalizeSpan(src, COMPLETED_VERB_MAP);
  return hasBoundedPhrase(normSrc, phrase);
}

function clauseContradicts(neg, phrase) {
  const cleanNeg = String(neg || '').replace(/\b(?:no|not|never|any|ever|actually|really)\b/gi, ' ');
  const normNeg = normalizeSpan(cleanNeg, CLAIM_VERB_MAP);
  if (hasBoundedPhrase(normNeg, phrase)) return true;
  const negPhrase = new RegExp(IMPACT_STMT.source, 'i').test(cleanNeg) ? extractAchievementPhrase(cleanNeg) : '';
  return negPhrase.split(' ').length >= 2 && hasBoundedPhrase(phrase, negPhrase);
}

export const affirmativeSources = sources => clausesOf(sources).filter(isAffirmativeClause).join('\n');

export function unsupportedQuantities(text, sources) {
  const canonicalText = canonicalizeNumbers(text);
  const matches = [...canonicalText.matchAll(QUANTITY_CLAIM)].map(m => m[0].trim());
  if (!matches.length) return [];
  const knownQtys = new Set(
    [...canonicalizeNumbers(affirmativeSources(sources)).matchAll(QUANTITY_CLAIM)].map(m => normQty(m[0]))
  );
  return matches.filter(qty => !knownQtys.has(normQty(qty)));
}

export function unsupportedImpact(text, sources) {
  const phrases = [];
  for (const rawClause of clausesOf(text)) {
    const clause = canonicalizeNumbers(rawClause);
    if (new RegExp(IMPACT_STMT.source, 'i').test(clause)) {
      phrases.push(extractAchievementPhrase(clause));
    }
  }
  if (!phrases.length) return false;
  const firstTokens = [...new Set(phrases.map(p => p.split(' ')[0].slice(0, 3)).filter(Boolean))];
  const allClauses = clausesOf(sources).filter(c => {
    const low = c.toLowerCase();
    return !firstTokens.length || firstTokens.some(t => low.includes(t));
  });
  const affClauses = allClauses.filter(isAffirmativeClause);
  const negClauses = allClauses.filter(c => !isAffirmativeClause(c));
  for (const phrase of phrases) {
    if (negClauses.some(neg => clauseContradicts(neg, phrase))) return true;
    const supported = affClauses.some(src => clauseSupports(src, phrase));
    if (!supported) return true;
  }
  return false;
}

const words = text => new Set(String(text || '').toLowerCase().match(/[a-z0-9#.+]{3,}/g) || []);
const normalize = text => String(text || '').toLowerCase().replace(/[^a-z0-9 ]/g, ' ').replace(/\s+/g, ' ').trim();

function overlap(a, b) {
  const x = words(a), y = words(b);
  if (!x.size || !y.size) return 0;
  let shared = 0;
  for (const w of x) if (y.has(w)) shared++;
  return shared / Math.min(x.size, y.size);
}

const clean = text => String(text || '').replace(/[*_`#>]+/g, '').replace(/\s+/g, ' ').trim();

/** Lê blocos "<rótulo>: texto" (continuações de linha entram no bloco anterior). */
function readBlocks(raw, startRe) {
  const blocks = [];
  for (const line of String(raw || '').split(/\r?\n/)) {
    const start = line.replace(/^[\s>*\-\d.)]*\**/, '').match(startRe);
    if (start) blocks.push({ key: start[1], value: start[2] || '' });
    else if (blocks.length && line.trim()) blocks.at(-1).value += ` ${line.trim()}`;
  }
  return blocks;
}

// Resposta pessoal só vale se as palavras de conteúdo dela aparecem nas fontes (CV/Playbook/resposta verificada).
const GROUNDED_MIN = 0.5;
function grounded(text, sources) {
  const content = [...words(text)].filter(w => w.length >= 6);
  if (!content.length) return true;
  const known = [...words(sources)];
  // Flexões contam (own/owned, work/working): um termo conhecido é prefixo do outro.
  const seen = w => known.some(k => k === w || (k.length >= 3 && w.startsWith(k)) || (w.length >= 5 && k.startsWith(w.slice(0, 5))));
  return content.filter(seen).length / content.length >= GROUNDED_MIN;
}

function answerOk(text, { personal, answer, sources }) {
  if (text.length < MIN_ANSWER || text.length > MAX_ANSWER) return false;
  if (text.toUpperCase().includes(NOT_IN_SOURCES)) return false;
  if (!personal && hasPersonalClaim(text)) return false;
  if (personal && sources && !grounded(text, sources)) return false;
  return overlap(text, answer) < 0.75;   // não é a resposta principal com outras palavras
}

/** Entrevista: [{label: pergunta provável, text: resposta}]. */
export function parseInterviewDeepen(raw, { question = '', answer = '', personal = false, expected = [], sources = '' } = {}) {
  const blocks = readBlocks(raw, /^(Q|A)\s*:\s*(.*)$/i);
  const items = [];
  let current = null;
  for (const { key, value } of blocks) {
    if (/^q$/i.test(key)) { current = { label: clean(value), text: '' }; items.push(current); }
    else if (current && !current.text) current.text = clean(value);
    else if (current) current.text += ` ${clean(value)}`;
  }
  const seen = new Set([normalize(question)]);
  const out = [];
  for (const item of items) {
    const label = item.label, id = normalize(label);
    if (!label.endsWith('?') || label.length > MAX_QUESTION || seen.has(id)) continue;
    if (personal && expected.length && !expected.some(q => normalize(q) === id)) continue;
    if (!answerOk(item.text, { personal, answer, sources })) continue;
    seen.add(id); out.push({ label, text: item.text });
    if (out.length >= MAX_ITEMS) break;
  }
  return out;
}

/** Reunião: [{label: 'What to say' | 'What to ask' | 'My suggestion', text}] */
export function parseMeetingDeepen(raw, { answer = '' } = {}) {
  const blocks = readBlocks(raw, /^(WHAT TO SAY|WHAT TO ASK|MY SUGGESTION)\s*:\s*(.*)$/i);
  const out = [];
  for (const { key, value } of blocks) {
    const label = MEETING_TITLE[key.toUpperCase()];
    const text = clean(value);
    if (!label || out.some(item => item.label === label)) continue;
    if (text.length < MIN_ANSWER - 10 || text.length > MAX_ANSWER || /^none\.?$/i.test(text) || overlap(text, answer) >= 0.75) continue;
    if (label === 'What to ask' && !text.includes('?')) continue;
    out.push({ label, text });
  }
  return out;
}
