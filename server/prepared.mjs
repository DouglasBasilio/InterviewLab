/**
 * Prepared Answer Matcher: antes de chamar o Ollama, tenta reconhecer a pergunta num banco de respostas
 * escritas à mão (data/answers). Sem embeddings: normalização + aliases + frases-chave + similaridade (Dice).
 *
 *   confiança >= DIRECT_MIN  → devolve a resposta pronta (sem LLM)
 *   ASSIST_MIN .. DIRECT_MIN → a resposta pronta vira contexto primário e o LLM adapta
 *   abaixo                   → pipeline normal (retrieval + Ollama)
 */
import { TECHNICAL } from './private-data.mjs';
import { PERSONAL } from './private-data.mjs';
import { isTechnicalApproach } from './technical-intent.mjs';

export const DIRECT_MIN = Number(process.env.PREPARED_DIRECT_MIN) || 0.85;
export const ASSIST_MIN = Number(process.env.PREPARED_ASSIST_MIN) || 0.6;
const BLEND_CAP = 0.84;     // perguntas de experiência pessoal nunca saem 100% prontas
const LONG_QUESTION = 14;   // pergunta com muitos termos é específica demais para a resposta genérica

const STOP = new Set(`a an the and or of to in on at for with by from as is are was were be been being do does did have has had it its this
that these those i you he she we they me my your our their what why how when where which who whom tell about can could would will should
please okay ok so just very really yes no not than then also give gave get got let us one any some more most much many such own same other
another each every both few all difference differences between versus vs like use used using explain describe mean means exactly basically
example examples real world practical uh um hmm well sure there here if into over under up down out little bit don today quick brief briefly
short first main key simple simply define definition concept overview word words anyway`.split(/\s+/));

// Generic conceptual framing words that do NOT narrow a foundational technical question into a sub-topic
// (e.g., "What is dependency injection and why is it useful in software engineering?").
// Domain/sub-topic terms (lifetimes, scoped, singleton, cancellationtoken, onpush, signals, etc.) are NEVER listed here.
const CONCEPT_FRAMING_TERMS = new Set(
  'work works useful matter matters important software engineering engineer practice benefit benefits purpose role help helps common commonly typical typically general generally modern application applications development programming design system systems code coding choose choosing pick prefer instead'.split(/\s+/).map(w => stem(w))
);
const DOTNET_HOST_QUALIFIERS = new Set(['aspnet', 'core', 'net']);
const IMPERSONAL_CONCEPT_MISTAKE_RE = /\b(?:most\s+)?(?:common|typical|frequent|usual)\s+(?:mistakes?|pitfalls?|errors?|problems?|issues?|antipatterns?|anti-patterns?)\b/i;
const COMPARISON_QUESTION_RE = new RegExp([
  String.raw`\b(?:vs\.?|versus|difference(?:s)?\s+between|compar(?:e|ing|ison)\s+(?:between\s+)?|differ(?:s|ed|ing)?\b|trade[- ]?offs?\s+between|pros\s+and\s+cons\s+(?:of|between))`,
  String.raw`\b(?:choose|choosing|pick|picking|prefer|preferring|use|using|select|selecting)\b[^?.!]{1,45}\b(?:over|instead\s+of|rather\s+than)\b`,
  String.raw`\b(?:choose|choosing|pick|picking|prefer|preferring|between)\b[^?.!]{1,35}\bor\b`,
].join('|'), 'i');

// Variações faladas / siglas / grafias → forma canônica (aplicadas antes de tokenizar).
const ALIASES = [
  [/\b(?:slower|slowdowns?)\b/g, 'slow'],
  [/\blog\s+n\b/g, 'logarithmic'],
  [/\bwe+a?k+e?ness(?:es)?\b/g, 'weakness'],
  [/\bstren(?:ght|ghs|ghts|gth)s?\b/g, 'strength'],
  [/\bd\.?i\.?\b/g, 'dependency injection'],
  [/\bioc\b/g, 'dependency injection'],
  [/\binversion of control\b/g, 'dependency injection'],
  [/\bgc\b/g, 'garbage collector'],
  [/\bnon[\s-]+clustered\b/g, 'nonclustered'],
  [/\bthread[\s-]+pool\b/g, 'threadpool'],
  [/\bstateless\b/g, 'stateless'],
  [/\bc\s*sharp\b/g, 'c#'],
  [/\bdot\s*net\b/g, 'net'],
  [/\bsynchronisation\b/g, 'synchronization'],
  [/\boauth\s*2(?:\.0)?\b/g, 'oauth2'],
  [/\basp\s*\.?\s*net\b/g, 'aspnet'],
  [/\bentity\s+framework(?:\s+core)?\b/g, 'ef core'],
  [/\bef\s*core\b/g, 'ef core'],
  [/\bjson web tokens?\b/g, 'jwt'],
  [/\bcqrs\b/g, 'cqrs'],
  [/\bmulti[\s-]?thread(?:ing|ed)?\b/g, 'thread'],
  [/\bsql server\b/g, 'sql server'],
  [/\bsingle[\s-]+responsibility\b/g, 'single responsibility'],
  [/\bopen[\s/-]+closed\b/g, 'open closed'],
  [/\bto[\s-]?do\b/g, 'todo'],
  [/\bobservables?\s+(?:vs\.?|versus|or|and|compared to)\s+promises?\b/g, 'observable promise'],
  [/\bpromises?\s+(?:vs\.?|versus|or|and|compared to)\s+observables?\b/g, 'observable promise'],
  [/\bmany[\s-]+to[\s-]+many\b/g, 'join table relationship']
];

/** Radical simples e determinístico; aplicado igualmente às perguntas, chaves, needs e neg. */
export function stem(word) {
  let w = word;
  if (w.length <= 3) return w;
  if (w.endsWith('sses')) w = w.slice(0, -2);
  else if (w.endsWith('ies') && w.length > 4) w = `${w.slice(0, -3)}y`;
  else if (w.endsWith('s') && !w.endsWith('ss') && !w.endsWith('us')) w = w.slice(0, -1);
  if (w.length > 8 && w.endsWith('ation')) w = w.slice(0, -5);
  else if (w.length > 6 && w.endsWith('able')) w = w.slice(0, -4);
  else if (w.length > 5 && w.endsWith('ing')) w = w.slice(0, -3);
  if (w.length > 4 && w.endsWith('e')) w = w.slice(0, -1);
  return w;
}

function words(text) {
  let t = String(text || '').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '');
  for (const [pattern, to] of ALIASES) t = t.replace(pattern, to);
  t = t.replace(/(\w)\.(\w)/g, '$1 $2').replace(/[\/_]/g, ' ');           // task.run, async/await
  return t.match(/[a-z0-9][a-z0-9#+]*/g) || [];
}

/** { all: todos os radicais, content: radicais sem palavras de enchimento } */
export function normalize(text) {
  const all = new Set(); const content = new Set();
  for (const word of words(text)) {
    const s = stem(word);
    all.add(s);
    if (!STOP.has(word) && !STOP.has(s) && (s.length > 1 || s === 'c')) content.add(s);
  }
  return { all, content };
}

const stems = list => (list || []).flatMap(item => words(item).map(stem));
const dice = (a, b) => {
  if (!a.size || !b.size) return 0;
  let shared = 0; for (const t of a) if (b.has(t)) shared++;
  return (2 * shared) / (a.size + b.size);
};

function answerContentTerms(text) {
  const base = normalize(text).content;
  // Also index camelCase sub-words from API identifiers (e.g., toObservable -> observ, DbContext -> context).
  for (const token of String(text || '').match(/[A-Za-z][A-Za-z0-9]*/g) || []) {
    if (!/[a-z][A-Z]/.test(token)) continue;
    const split = token.replace(/([a-z])([A-Z])/g, '$1 $2');
    for (const part of normalize(split).content) base.add(part);
  }
  return base;
}

const buildIndex = entries => entries.map(entry => ({
  entry,
  internalNote: entry.kind === 'concept' && /(?:\b[\w/-]+\.mjs\b|\bthe model never mixes contexts\b)/i.test(entry.a),
  keys: entry.keys.map(key => [...normalize(key).content]).filter(key => key.length),
  needs: entry.needs ? new Set(stems(entry.needs)) : null,
  neg: entry.neg ? new Set(stems(entry.neg)) : null,
  examples: entry.q.map(q => normalize(q).content),
  answerTerms: answerContentTerms(entry.a),
  isCompleteConcept: entry.kind === 'concept' && String(entry.a || '').trim().split(/\s+/).filter(Boolean).length >= 10,
  isDotNetConcept: entry.kind === 'concept' && /\b(?:dbcontext|aspnet|asp\.net|ef\s*core|ihostedservice|backgroundservice|kestrel|linq|c#|\.net)\b/i.test(`${(entry.q || []).join(' ')} ${entry.a || ''}`),
}));

const DEFAULT_BANK = [...TECHNICAL, ...PERSONAL];
const BANK_CACHE = new WeakMap();

function resolveIndex(bank = DEFAULT_BANK, language = 'en') {
  let indexes = BANK_CACHE.get(bank);
  if (!indexes) {
    indexes = new Map();
    BANK_CACHE.set(bank, indexes);
  }
  if (!indexes.has(language)) {
    // Existing JSON uses a for English. Missing translations must fall through to generation.
    const entries = language === 'en' ? bank : bank.filter(entry => entry.aPt?.trim())
      .map(entry => ({ ...entry, a: entry.aPt, follow: [] }));
    indexes.set(language, buildIndex(entries));
  }
  return indexes.get(language);
}
resolveIndex();
export const bankSize = () => DEFAULT_BANK.length;

/**
 * Melhor resposta preparada para a pergunta, ou null. Resultado:
 * { intent, kind, confidence, mode: 'direct' | 'assist', answer, blend, follow, latencyMs }
 */
export function matchPrepared(question, { directMin = DIRECT_MIN, assistMin = ASSIST_MIN, bank, language = 'en' } = {}) {
  if (!['en','pt'].includes(language)) return null;
  const index = resolveIndex(bank, language);
  const started = performance.now();
  const q = normalize(question);
  if (!q.content.size) return null;
  let best = null;
  let technical = null;
  const impersonalMistake = IMPERSONAL_CONCEPT_MISTAKE_RE.test(question) && !/\b(?:you\s+made|your\s+(?:mistake|failure)|a\s+time\s+you)\b/i.test(question);
  const isComparisonQuestion = COMPARISON_QUESTION_RE.test(question);
  for (const item of index) {
    // Internal implementation notes are unsuitable for spoken concept definitions.
    if (item.internalNote) continue;
    if (item.entry.kind === 'personal') {
      if (impersonalMistake) continue;
      if (technical === null) technical = isTechnicalApproach(question);
      if (technical) continue;
    }
    if (item.neg && [...item.neg].some(term => q.all.has(term))) continue;
    if (item.needs && ![...item.needs].some(term => q.all.has(term))) continue;
    let bestExample = item.examples[0] || new Set();
    let similarity = 0;
    for (const example of item.examples) {
      const score = dice(q.content, example);
      if (score > similarity) { similarity = score; bestExample = example; }
    }
    const hit = item.keys.filter(key => key.every(term => q.content.has(term)));
    let confidence;
    let directAllowed = false;
    if (hit.length) {
      const promptTerms = new Set([...bestExample, ...hit.flat()]);
      const isCompleteConcept = item.isCompleteConcept;
      const rawExtraTerms = [...q.content].filter(term => !promptTerms.has(term));
      const extraTerms = isCompleteConcept
        ? rawExtraTerms.filter(term => !CONCEPT_FRAMING_TERMS.has(term))
        : rawExtraTerms;
      const unexplainedTerms = extraTerms.filter(term => !item.answerTerms.has(term));
      const promptCoverage = (q.content.size - extraTerms.length) / q.content.size;
      // Narrower sub-topic questions (e.g., "DI lifetimes in ASP.NET Core") or weak keyword collisions
      // (<= 50% prompt coverage with unexplained topic terms) must not hijack unrelated questions.
      if (promptCoverage < 0.55 && unexplainedTerms.length >= 2) continue;
      // Only treat .NET host qualifiers (ASP.NET Core / .NET) as covered when a .NET concept entry already explains every real topic term.
      const onlyDotNetHostQualifiers = item.isDotNetConcept && unexplainedTerms.length > 0 && unexplainedTerms.every(t => DOTNET_HOST_QUALIFIERS.has(t));
      const effectiveExtraTerms = onlyDotNetHostQualifiers ? extraTerms.filter(t => !DOTNET_HOST_QUALIFIERS.has(t)) : extraTerms;
      const effectiveUnexplained = onlyDotNetHostQualifiers ? [] : unexplainedTerms;
      const effectiveCoverage = (q.content.size - effectiveExtraTerms.length) / q.content.size;
      if (effectiveCoverage <= 0.5 && effectiveUnexplained.length === 1) continue;
      if (item.entry.kind === 'personal' && effectiveCoverage < 0.65 && effectiveUnexplained.length >= 1 && similarity < 0.5) continue;
      // Single-topic definitions (e.g., "What is REST?") must not hijack explicit two-sided comparisons ("SOAP vs REST") when the other side is absent.
      if (isComparisonQuestion && item.entry.kind === 'concept' && effectiveUnexplained.length >= 1) continue;
      const fullyExplainedCompleteConcept = isCompleteConcept && effectiveUnexplained.length === 0 && (
        effectiveCoverage >= 0.75 ||
        (isComparisonQuestion && effectiveCoverage >= 0.5 && effectiveExtraTerms.length <= 2)
      );
      const effectiveSimilarity = fullyExplainedCompleteConcept
        ? Math.max(similarity, 0.72)
        : similarity;
      confidence = 0.75 + 0.23 * effectiveSimilarity;
      if (q.content.size > LONG_QUESTION) confidence = Math.min(confidence, 0.8);
      directAllowed = (effectiveCoverage >= 0.75 && effectiveUnexplained.length === 0) || fullyExplainedCompleteConcept;
      if (!directAllowed) confidence = Math.min(confidence, Math.max(assistMin, directMin - 0.05));
      // desempate: entrada com condição `needs` satisfeita e chave mais longa é mais específica
      confidence += (item.needs ? 0.004 : 0) + Math.min(0.003, 0.001 * Math.max(...hit.map(key => key.length)));
    } else if (similarity >= 0.66) {
      // Prevent similarity-only matches (no key hit) from hijacking explicit comparisons or introducing unrelated entries (e.g., api_security on SOAP vs REST).
      const rawExtraTerms = [...q.content].filter(term => !bestExample.has(term));
      const extraTerms = item.isCompleteConcept
        ? rawExtraTerms.filter(term => !CONCEPT_FRAMING_TERMS.has(term))
        : rawExtraTerms;
      const unexplainedTerms = extraTerms.filter(term => !item.answerTerms.has(term));
      const onlyDotNetHostQualifiers = item.isDotNetConcept && unexplainedTerms.length > 0 && unexplainedTerms.every(t => DOTNET_HOST_QUALIFIERS.has(t));
      const effectiveUnexplained = onlyDotNetHostQualifiers ? [] : unexplainedTerms;
      if (isComparisonQuestion && item.entry.kind === 'concept' && effectiveUnexplained.length >= 1) continue;
      if (item.entry.kind === 'concept' && effectiveUnexplained.length >= 1 && (q.content.size - extraTerms.length) / q.content.size < 0.75) continue;
      confidence = 0.6 + (similarity - 0.66) * 0.5;
    } else continue;
    if (item.entry.blend) confidence = Math.min(confidence, BLEND_CAP);
    confidence = Math.min(confidence, 0.99);
    if (!best || confidence > best.confidence) best = { item, confidence, directAllowed };
  }
  if (!best || best.confidence < assistMin) return null;
  const { entry } = best.item;
  const direct = best.directAllowed && (best.confidence >= directMin || Boolean(entry.exact));
  return {
    intent: entry.id, kind: entry.kind, confidence: Number(best.confidence.toFixed(2)),
    mode: direct ? 'direct' : 'assist',
    answer: entry.a, blend: Boolean(entry.blend), follow: entry.follow || [],
    latencyMs: performance.now() - started
  };
}
