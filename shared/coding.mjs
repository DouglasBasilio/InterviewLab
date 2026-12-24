/**
 * Coding Mode — lógica pura (sem DOM, sem rede), usada pelo servidor, pelo navegador e pelos testes:
 *  - detectCoding: a frase inteira é um pedido de código / revisão de código / continuação da sessão de código?
 *  - endsCodingSession: pergunta claramente comportamental → encerra a sessão
 *  - parseCodingResponse: protocolo de seções "## HEADING" (tolerante a streaming parcial) → seções + código
 *  - sessão de código (startCodingSession / applyCodingTurn) e tokenizeCode (realce de sintaxe leve)
 * O servidor serve este arquivo em /shared/coding.mjs.
 */

export const CODING_LANGUAGES = ['auto', 'csharp', 'typescript', 'javascript', 'sql'];
export const LANGUAGE_LABEL = { csharp: 'C#', typescript: 'TypeScript', javascript: 'JavaScript', sql: 'SQL' };
export const DEFAULT_CODING_LANGUAGE = 'csharp';

const norm = text => String(text || '').replace(/[’‘]/g, "'").replace(/\s+/g, ' ').trim();
const wordCount = text => (text.match(/[\p{L}\p{N}#+.']+/gu) || []).length;

// "Okay, so can you …" → começa no verbo/pergunta de verdade.
const LEAD = /^(?:(?:okay|ok|alright|all right|so|well|now|right|great|good|perfect|then|and|also|please|um|uh|yeah|sure|next|let's|let us|go ahead and|i'd like you to|i would like you to|i want you to|i need you to|can you|could you|would you|will you|try to)\b[,.:;!\s-]*)+/i;
const stripLead = text => text.replace(LEAD, '').trim();

// ---------- Linguagem ----------
// Nome explícito da linguagem tem prioridade sobre pistas de framework, e a primeira citada vence.
const NAMED = [
  ['csharp', /(?:^|[^\w])(?:c#|c sharp|csharp)(?![\w])/],
  ['typescript', /\btypescript\b|\bts\b/],
  ['javascript', /\bjavascript\b|\bnode\.?js\b|\bjs\b/],
  ['sql', /\bsql\b|\bt-sql\b|\btsql\b|\bpostgres(?:ql)?\b|\bmysql\b/]
];
const HINTS = [
  ['csharp', /\basp\.?net\b|(?:^|[^\w])\.net\b|\bdotnet\b|\blinq\b|\bentity framework\b|\bef core\b|\befcore\b|\bnuget\b|\bxunit\b/],
  ['typescript', /\brxjs\b|\bangular\b|\bngrx\b/],
  ['javascript', /\breact\b|\bexpress\b/],
  ['sql', /\bqueries\b|\bquery\b|\bstored procedures?\b|\bselect statement\b/]
];

function earliest(low, table) {
  let best = null;
  for (const [language, pattern] of table) {
    const m = pattern.exec(low);
    if (m && (!best || m.index < best.index)) best = { language, index: m.index };
  }
  return best?.language || null;
}

/** Linguagem citada na própria frase (nome ou pista de framework), ou null. */
export function explicitLanguage(text) {
  const low = norm(text).toLowerCase();
  return earliest(low, NAMED) || earliest(low, HINTS);
}

/** Explícita na frase > linguagem da sessão (só em continuações) > preferência do usuário > C#. */
export function resolveLanguage(text, { preferred = DEFAULT_CODING_LANGUAGE, session = null, followUp = false } = {}) {
  const low = norm(text).toLowerCase();
  if (/\breact\b/.test(low) && (preferred === 'typescript' || preferred === 'javascript')) {
    return { language: preferred, explicit: true };
  }
  const explicit = explicitLanguage(text);
  if (explicit) return { language: explicit, explicit: true };
  if (followUp && session?.language) return { language: session.language, explicit: false };
  const language = preferred && preferred !== 'auto' && LANGUAGE_LABEL[preferred] ? preferred : DEFAULT_CODING_LANGUAGE;
  return { language, explicit: false };
}

// ---------- Detecção ----------
const NOUN = /\b(?:functions?|methods?|class(?:es)?|programs?|algorithms?|quer(?:y|ies)|sql|scripts?|apis?|endpoints?|services?|controllers?|tests?|unit tests?|code|loops?|linq|stored procedures?|regex|middleware|helpers?|interfaces?|caches?|checkers?|validators?|parsers?|handlers?|components?|pipes?|directives?|decorators?|records?|mechanisms?|snippets?|statements?|views?|triggers?|solutions?|implementations?|extensions?|workers?|pipelines?|rate limiters?|retry|logic|commands?|tables?|indexes|index|lru|debounce|throttle)\b/i;

// Perguntas de experiência / conceito / comportamento nunca são pedidos de código.
const EXCLUDE = /^(?:have you|has |did you|do you|are you|were you|what (?:is|are|was|were)\b|what's\b|tell me|describe|explain|walk me through|talk (?:to me )?about|why\b|which\b|who\b|when\b|where\b|how (?:do|did|does|have|was|is|are) (?:you|your|it|the)\b|what (?:do|does|did) (?:you|it)\b|i(?:'d| would) like to (?:know|hear))/i;

const REVIEW = [
  /^(?:what(?:'s| is| are)|whats) (?:wrong|the (?:bug|issue|problem|mistake))\b/i,
  /^(?:is|are) there (?:a |any )?(?:bugs?|issues?|problems?|mistakes?)\b/i,
  /^(?:can you |could you )?(?:spot|find|see) (?:the|any|a) (?:bugs?|issues?|problems?|mistakes?)\b/i,
  /^why (?:does|is|do|would) (?:this|that|it|the (?:code|query|method|function|test|loop|program))\b.*\b(?:deadlock\w*|hangs?|throws?|fail\w*|crash\w*|blocks?|leaks?|slow|returns?|wrong|break\w*|time\s?outs?)\b/i,
  /^what does (?:this|that|the) (?:code|method|function|query|snippet|program|class|loop)\b.*\bdo\b/i,
  /^review (?:this|that|the|my)\b/i
];
const FIX_VERBS = /^(?:fix|refactor|optimi[sz]e|debug|rewrite|complete|finish|improve|simplify|clean up)\b(.*)$/i;
const THIS_CODE = /^\s*(?:this|that|the|these|my|your|it)\b/i;
const LIVE = /\b(?:live coding|pseudo-?code|coding (?:problem|challenge|exercise|question)|whiteboard)\b/i;
const PROCESS_META_MENTION = /\b(?:(?:our|the|this)\s+(?:interview\s+|hiring\s+|selection\s+|recruitment\s+)?process|(?:interview|hiring|selection|recruitment)\s+process|(?:live[- ]coding|coding\s+(?:round|stage|step|assessment|challenge|exercise|test|session)|whiteboard|take[- ]home|system\s+design)\s+(?:round|stage|step|interview|session|phase|assessment|exercise|test)|next\s+(?:stage|step|round)|culture\s+fit|hiring\s+manager|comfortable\s+with|sound\s+(?:good|okay|ok)|work\s+for\s+you|is\s+that\s+(?:okay|ok|fine|alright)|does\s+that\s+make\s+sense)\b/i;
const DESIGN_IMPLEMENT = /\bdesign and implement\b/i;
const GIVEN = /^given (?:an?|the|two|some) (?:array|list|string|tree|graph|table|number|integer|matrix|linked list|sorted|binary)\b/i;

// No modo Coding, o nome isolado de um exercício conhecido também significa "implemente isto".
// A lista é deliberadamente conservadora para não transformar perguntas conceituais do modo Entrevista em código.
const BARE_EXERCISE = /^(?:binary search|reverse (?:a )?linked list|linked list reversal|palindrome(?: checker)?|two sum|merge sort|valid parentheses|find duplicates|frequency counter|retry(?: mechanism)?|idisposable|strategy pattern|observer pattern|singleton(?: pattern)?|race condition|rate limiter|lru cache|parallel api calls|cancellation token|producer consumer|thread[- ]safe cache|asp\.?net core endpoint|(?:configure )?jwt authentication(?: in asp\.?net core)?|react form validation|angular(?:\s*\/\s*| and )?rxjs(?: exercise| search)?|rxjs(?: exercise| search)?|xunit tests?|second highest salary|sql (?:join|pagination)|window function)$/i;

/** Pedido novo de código/revisão. { kind: 'write'|'review', confidence, strong } ou null. */
function freshSingle(low) {
  const s = stripLead(low);
  if (!s) return null;
  if (REVIEW.some(pattern => pattern.test(s))) return { kind: 'review', confidence: 0.88, strong: false };
  if (DESIGN_IMPLEMENT.test(s)) return { kind: 'write', confidence: 0.9, strong: true };
  const fix = FIX_VERBS.exec(s);
  if (fix && (!fix[1].trim() || THIS_CODE.test(fix[1]))) return { kind: 'review', confidence: 0.88, strong: false };
  if (EXCLUDE.test(s)) return null;
  const create = /^(?:write|create|build|develop|code|program|make|add|generate|draft)\b(.{0,80})/i.exec(s);
  if (create && NOUN.test(create[1])) {
    return { kind: 'write', confidence: 0.92, strong: /^\s*(?:an?|the|some|me an?|us an?)\b/i.test(create[1]) };
  }
  const implement = /^(?:implement|code up)\b(.*)$/i.exec(s);
  if (implement && wordCount(implement[1]) >= 2) return { kind: 'write', confidence: 0.9, strong: /^\s*(?:an?|the)\b/i.test(implement[1]) };
  if (/^solve\b\s*(?:this|the|it|that)\b/i.test(s)) return { kind: 'write', confidence: 0.85, strong: true };
  const how = /^how (?:would|could|can|should) (?:you|i|we) (?:implement|code|write)\b(.{3,})/i.exec(s);
  if (how) return { kind: 'write', confidence: 0.85, strong: false };
  if (GIVEN.test(s) && wordCount(s) >= 6) return { kind: 'write', confidence: 0.8, strong: true };
  if (LIVE.test(s) && !PROCESS_META_MENTION.test(low)) return { kind: 'write', confidence: 0.8, strong: false };
  return null;
}

/** "Let's do some coding. Implement a retry mechanism in C#." → o pedido pode vir depois de uma frase de abertura. */
function freshRequest(low) {
  const whole = freshSingle(low);
  if (whole) return whole;
  const sentences = low.split(/(?<=[.!?])\s+/).map(x => x.trim()).filter(Boolean);
  if (sentences.length < 2) return null;
  for (const sentence of sentences) { const found = freshSingle(sentence); if (found) return found; }
  return null;
}

// Perguntas comportamentais / de carreira: encerram a sessão de código (lista conservadora).
const BEHAVIORAL = /^(?:tell me about (?:yourself|a time|your (?:background|experience|career|strengths|weaknesses))|tell me a bit about|why do you want|why are you (?:leaving|looking|interested)|what are your (?:strengths|weaknesses|salary|expectations|goals)|what(?:'s| is) your (?:salary|notice|biggest|greatest|favorite)|where do you see|do you have any questions|walk me through your (?:resume|background|career)|describe a (?:time|situation)|what motivates|how do you (?:handle|deal with) (?:conflict|stress|pressure|deadlines|disagreements)|when could you start|are you (?:open|willing)|what (?:salary|compensation))/i;

export function endsCodingSession(text) {
  const s = stripLead(norm(text));
  return (BEHAVIORAL.test(s) || /\bdo you want to ask (?:me|us) anything\b/i.test(s)) && !freshRequest(s.toLowerCase());
}

const REF = /\b(?:it|this|that|these|them|your (?:solution|code|method|function|implementation|approach|query|answer)|the (?:solution|code|method|function|implementation|approach|query|class))\b/i;
const TOPIC = /\b(?:null\w*|empty|zero|negative|duplicate\w*|large|huge|big|million\w*|billions?|unicode|case|whitespace|overflow|thread\w*|concurren\w*|parallel\w*|async\w*|cancel\w*|exception\w*|error\w*|fail\w*|timeout\w*|retr\w+|perform\w*|memory|sorted|unsorted|order\w*|test\w*|scal\w+|fast\w*|slow\w*|complexit\w*|deadlock\w*|race|lock\w*|safe|safety|immutable|generic\w*|linq|recurs\w*|iterat\w*|stream\w*|paginat\w*|index\w*|optimi[sz]\w*|simplif\w*|refactor\w*|readab\w*|edge|corner|bug\w*|wrong|improv\w*|better|alternative\w*|space|time|big-?o|sql|query|typescript|javascript|c#)\b/i;
const MAX_FOLLOWUP_WORDS = 30;

/** Continuação da sessão de código: pergunta curta sobre/alterando a solução atual. */
function isFollowUp(low) {
  const s = stripLead(low);
  if (!s || wordCount(s) > MAX_FOLLOWUP_WORDS) return false;
  if (/\bcomplexity\b|\bbig[- ]?o\b/.test(s)) return true;
  if (/\bwithout (?:using |the )?(?:an? )?[\w#.]+/.test(s) && (/^(?:can|could|how|do|would|write|implement|solve|try|now)\b/.test(s) || wordCount(s) <= 12)) return true;
  if (/^(?:(?:now|then|also|and) )?(?:make|turn|convert|change|rewrite|update|modify|adapt|extend|refactor|improve|simplify|optimi[sz]e|do|solve|implement|write|show|port)\b/.test(s) && (REF.test(s) || wordCount(s) <= 10)) return true;
  if (/^(?:(?:now|then|also|and) )?(?:add|support|handle|include|use)\b/.test(s) && wordCount(s) <= 12) return true;
  if (/^(?:what|how) (?:about|if)\b|^what (?:happens|would happen|will happen)\b/.test(s) && (TOPIC.test(s) || REF.test(s))) return true;
  if (/^(?:is|does|will|would|can|could|should|why|how|what|do)\b/.test(s) && REF.test(s) && TOPIC.test(s)) return true;
  if (/^(?:can|could) you (?:explain|walk me through|talk me through)\b.*\b(?:it|this|that|solution|code|approach)\b/.test(s)) return true;
  if (/^(?:explain|walk me through|talk me through) (?:it|this|that|your (?:solution|code|approach)|the (?:solution|code|approach))\b/.test(s)) return true;
  if (/^(?:why|how) did you (?:use|choose|pick|implement|write|return|add|go|decide|handle)\b/.test(s)) return true;
  return false;
}

/**
 * Analisa a FRASE INTEIRA (não só palavras-chave).
 * → { coding, followUp, review, kind: 'write'|'review'|'followup'|null, language, explicit, confidence }
 * Sem sessão ativa, continuações ("Can you do it without LINQ?") não são código. Com sessão, um pedido novo e
 * explícito ("Write a SQL query…") inicia outro problema; o resto continua a solução atual.
 */
export function detectCoding(text, { preferred = DEFAULT_CODING_LANGUAGE, session = null, force = false } = {}) {
  const low = norm(text).toLowerCase();
  const none = { coding: false, followUp: false, review: false, kind: null, language: null, explicit: false, confidence: 0 };
  if (!low) return none;
  const active = Boolean(session?.active);
  const bare = stripLead(low).replace(/[.?!:;]+$/, '').trim();
  const fresh = freshRequest(low) || (force && BARE_EXERCISE.test(bare)
    ? { kind: 'write', confidence: 0.9, strong: true }
    : null);
  let kind = null; let confidence = 0;
  if (active) {
    if (BEHAVIORAL.test(stripLead(low)) && !fresh) return none;
    if (fresh?.kind === 'write' && fresh.strong) ({ kind, confidence } = { kind: 'write', confidence: fresh.confidence });
    else if (isFollowUp(low) || fresh) { kind = 'followup'; confidence = fresh ? Math.min(fresh.confidence, 0.85) : 0.82; }
  } else if (fresh) ({ kind, confidence } = fresh);
  if (!kind) return none;
  const followUp = kind === 'followup';
  const { language, explicit } = resolveLanguage(low, { preferred, session, followUp });
  if (explicit && kind !== 'followup') confidence = Math.min(0.98, confidence + 0.04);
  return { coding: true, followUp, review: kind === 'review', kind, language, explicit, confidence: Number(confidence.toFixed(2)) };
}

// ---------- Sessão de código ----------
const clip = (text, max) => String(text || '').slice(0, max);

export function startCodingSession({ question, language }) {
  return { active: true, language, problem: clip(question, 1500), clarifications: [], solution: '', turns: 1 };
}

/**
 * Nova sessão após uma resposta. Pedido novo → recomeça; continuação → acumula o esclarecimento e, se a resposta
 * trouxe código novo, ele passa a ser a solução atual.
 */
export function applyCodingTurn(session, { question, kind, language, parsed }) {
  const code = parsed?.code && !parsed.unchanged ? parsed.code : '';
  if (!session?.active || kind !== 'followup') {
    return { ...startCodingSession({ question, language }), solution: clip(code, 6000) };
  }
  return {
    ...session, language: language || session.language,
    clarifications: [...session.clarifications, clip(question, 400)].slice(-8),
    solution: code ? clip(code, 6000) : session.solution, turns: session.turns + 1
  };
}

// ---------- Protocolo de seções ----------
const HEADINGS = new Map([
  ['APPROACH', 'approach'], ['PLAN', 'approach'], ['IDEA', 'approach'], ['ASSUMPTIONS', 'approach'], ['ASSUMPTION', 'approach'],
  ['CODE', 'code'], ['QUERY', 'code'], ['FIXED CODE', 'code'], ['FIXED QUERY', 'code'], ['SOLUTION', 'code'],
  ['UPDATED CODE', 'code'], ['IMPLEMENTATION', 'code'],
  ['WHAT TO SAY', 'say'], ['WHAT TO SAY ALOUD', 'say'], ['EXPLANATION', 'say'], ['SAY', 'say'],
  ['WHY IT WORKS', 'why'], ['WHY', 'why'],
  ['COMPLEXITY', 'complexity'], ['TIME COMPLEXITY', 'complexity'],
  ['PERFORMANCE NOTES', 'perf'], ['PERFORMANCE', 'perf'],
  ['EDGE CASES', 'edge'], ['RISKS', 'edge'], ['RISKS / EDGE CASES', 'edge'], ['RISKS AND EDGE CASES', 'edge'],
  ['ISSUE', 'issue'], ['ISSUES', 'issue'], ['PROBLEM', 'issue']
]);

function headingOf(line) {
  const m = /^\s*(#{1,6}\s*)?(\*\*|__)?\s*([A-Za-z][A-Za-z /&-]{1,30}?)\s*(?::\s*)?(\*\*|__)?\s*(?::\s*(\S.*))?$/.exec(line);
  if (!m) return null;
  const name = m[3].trim().toUpperCase();
  const key = HEADINGS.get(name);
  if (!key) return null;
  const marked = m[1] || m[2] || m[3] === m[3].toUpperCase();   // "## Approach", "**Approach**" ou "APPROACH:"
  return marked ? { key, title: name, rest: m[5] || '' } : null;
}

const FENCE = /^\s*(`{3,}|~{3,})\s*([\w#+.-]*)\s*$/;

function extractCode(lines) {
  const start = lines.findIndex(line => FENCE.test(line));
  let body; let lang = '';
  if (start >= 0) {
    lang = FENCE.exec(lines[start])[2].toLowerCase();
    const rest = lines.slice(start + 1);
    const end = rest.findIndex(line => FENCE.test(line));
    body = end >= 0 ? rest.slice(0, end) : rest;
  } else body = lines;
  return { code: body.join('\n').replace(/^(?:[ \t]*\n)+/, '').trimEnd(), lang };
}

/**
 * Texto (possivelmente parcial, durante o streaming) → { sections, code, lang, explanation, unchanged, hasCode }.
 * Seção: { key, title, kind: 'code'|'text', body, lang? }. Nunca lança; sem cabeçalhos, deduz as seções pelo bloco de código.
 */
export function parseCodingResponse(raw, { final = true } = {}) {
  let lines = String(raw || '').replace(/\r/g, '').split('\n');
  if (!final && lines.length) {
    const last = lines.at(-1);
    if (/^\s*#{1,6}\s*[A-Za-z /]*$/.test(last) || /^\s*`{1,2}$/.test(last)) lines = lines.slice(0, -1);
  }
  const pre = []; const raws = []; let current = null; let inFence = false;
  for (const line of lines) {
    if (FENCE.test(line)) { inFence = !inFence; (current ? current.lines : pre).push(line); continue; }
    const heading = inFence ? null : headingOf(line);
    if (heading) {
      current = { key: heading.key, title: heading.title, lines: heading.rest ? [heading.rest] : [] };
      raws.push(current);
      continue;
    }
    (current ? current.lines : pre).push(line);
  }
  let sections = raws.map(item => {
    if (item.key === 'code') {
      const { code, lang } = extractCode(item.lines);
      return { key: item.key, title: item.title, kind: 'code', body: code, lang };
    }
    return { key: item.key, title: item.title, kind: 'text', body: item.lines.join('\n').trim() };
  });
  if (!sections.length) {
    // O modelo ignorou o protocolo: texto antes do 1º bloco → APPROACH, bloco → CODE, texto depois → WHAT TO SAY.
    const first = pre.findIndex(line => FENCE.test(line));
    if (first >= 0) {
      const before = pre.slice(0, first).join('\n').trim();
      const { code, lang } = extractCode(pre.slice(first));
      const closing = pre.findIndex((line, i) => i > first && FENCE.test(line));
      const after = closing >= 0 ? pre.slice(closing + 1).join('\n').trim() : '';
      sections = [
        ...(before ? [{ key: 'approach', title: 'APPROACH', kind: 'text', body: before }] : []),
        { key: 'code', title: 'CODE', kind: 'code', body: code, lang },
        ...(after ? [{ key: 'say', title: 'WHAT TO SAY', kind: 'text', body: after }] : [])
      ];
    } else if (pre.join('\n').trim() && !/^\s*#/.test(pre[0] || '')) {
      sections = [{ key: 'say', title: 'ANSWER', kind: 'text', body: pre.join('\n').trim() }];
    }
  }
  const codeSection = sections.find(s => s.kind === 'code');
  const unchanged = Boolean(codeSection && /^(?:no change|unchanged|same code|no changes needed)\.?$/i.test(codeSection.body.trim()));
  const say = sections.find(s => s.key === 'say') || sections.find(s => s.key === 'why') || sections.find(s => s.key === 'approach');
  return {
    sections, unchanged, code: codeSection && !unchanged ? codeSection.body : '', lang: codeSection?.lang || '',
    hasCode: Boolean(codeSection && !unchanged && codeSection.body), explanation: say?.body || ''
  };
}

// ---------- Realce de sintaxe leve (sem dependências) ----------
const words = list => new Set(list.split(/\s+/));
const KEYWORDS = {
  csharp: words(`abstract as async await base bool break case catch char checked class const continue decimal default delegate do double else enum event
    explicit extern false finally fixed float for foreach goto if implicit in int interface internal is lock long namespace new null object operator out
    override params private protected public readonly record ref return sbyte sealed short sizeof stackalloc static string struct switch this throw true try
    typeof uint ulong unchecked unsafe ushort using var virtual void volatile while yield init required with when`),
  typescript: words(`abstract as async await boolean break case catch class const constructor continue declare default delete do else enum export extends false
    finally for from function get if implements import in infer instanceof interface is keyof let namespace never new null number of private protected
    public readonly return set static string super switch this throw true try type typeof undefined unknown var void while yield any`),
  javascript: words(`async await break case catch class const constructor continue default delete do else export extends false finally for from function get if
    import in instanceof let new null of return set static super switch this throw true try typeof undefined var void while yield`),
  sql: words(`select from where group by having order join inner left right full outer cross on as and or not in is null like between exists union all
    distinct top limit offset fetch next rows only insert into values update set delete create table index view procedure function alter drop with case
    when then else end over partition row_number rank dense_rank lag lead sum count avg min max asc desc primary key foreign references unique default
    declare begin return if while true false cast convert coalesce isnull`)
};

const TOKEN = {
  sql: /(\/\*[\s\S]*?(?:\*\/|$))|(--[^\n]*)|('(?:[^'\n]|'')*'?|"[^"\n]*"?)|(\b\d[\d_]*(?:\.\d+)?\b)|([A-Za-z_@#][A-Za-z0-9_]*)|([\s\S])/g,
  code: /(\/\*[\s\S]*?(?:\*\/|$))|(\/\/[^\n]*)|(@?\$?"(?:[^"\\\n]|\\.)*"?|'(?:[^'\\\n]|\\.)*'?|`(?:[^`\\]|\\.)*`?)|(\b\d[\d_]*(?:\.\d+)?[a-zA-Z]*\b)|([A-Za-z_$][A-Za-z0-9_$]*)|([\s\S])/g
};

/** Quebra o código em [{ type: 'comment'|'string'|'number'|'keyword'|'type'|'plain', text }]; juntar os textos devolve o original. */
export function tokenizeCode(code, language = 'csharp') {
  const isSql = language === 'sql';
  const re = new RegExp((isSql ? TOKEN.sql : TOKEN.code).source, 'g');
  const keywords = KEYWORDS[language] || KEYWORDS.csharp;
  const out = [];
  const push = (type, text) => {
    const last = out.at(-1);
    if (last && last.type === type && type === 'plain') last.text += text; else out.push({ type, text });
  };
  for (const m of String(code || '').matchAll(re)) {
    if (m[1] !== undefined) push('comment', m[1]);
    else if (m[2] !== undefined) push('comment', m[2]);
    else if (m[3] !== undefined) push('string', m[3]);
    else if (m[4] !== undefined) push('number', m[4]);
    else if (m[5] !== undefined) {
      const word = m[5];
      if (keywords.has(isSql ? word.toLowerCase() : word)) push('keyword', word);
      else if (!isSql && /^[A-Z][a-z]/.test(word)) push('type', word);
      else push('plain', word);
    } else push('plain', m[6]);
  }
  return out;
}
