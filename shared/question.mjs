/**
 * Lógica pura (sem DOM, sem rede) usada pelo navegador e pelos testes:
 *  - extractQuestion: acha a pergunta mais provável dentro de uma transcrição suja;
 *  - createQuestionGate: evita responder duas vezes à mesma pergunta;
 *  - Endpointer: decide quando fechar um trecho de áudio (silêncio após fala).
 * O servidor serve este arquivo em /shared/question.mjs.
 */

import { detectCoding } from './coding.mjs';
import { normalizeSpeechText } from './speech.mjs';
import { isInterviewNarration } from './interview-input.mjs';
import { questionTopic } from './clarifiers.mjs';

const ABBREVIATION = /\b(?:mr|mrs|ms|dr|sr|jr|vs|e\.g|i\.e|etc|st|inc|ltd)\.$/i;
const FILLER = /^(?:(?:okay|ok|alright|all right|so|well|now|right|great|good|perfect|thanks|thank you|sorry|hi|hello|and|then|um|uh|yeah|yes|sure|next|first|second|third|bom|então|certo|ok)\b[,.:;!\s-]*)+/i;
const LABEL = /^(?:question|pergunta)\b[^:?.!]{0,24}:\s*/i;
const SMALL_TALK = /^(?:how are you|how's it going|how is it going|how have you been|how was your|how(?:'s| is) the weather|are you ready|ready to (?:jump|start|begin|move|continue)|can you hear|can you see|are you able to (?:see|hear)|do you hear|could you hear|tudo bem|como vai)/i;
const NON_ACTIONABLE_Q = /^(?:(?:can|could|may|should|shall)\s+(?:i|we)\s+(?:tell|explain|share|give|walk|go\s+ahead|get\s+started|jump\s+into|move\s+on|record|take\s+notes|start\s+by|briefly)|would\s+you\s+like\s+me\s+to\b|mind\s+if\s+(?:i|we)\b|is\s+it\s+(?:okay|ok|alright|fine)\s+if\s+(?:i|we)\b|did\s+you\s+get\s+(?:my|the)\s+(?:calendar|invite|link|email|message)\b|(?:you\s+know\s+what\s+i\s+mean|pretty\s+interesting(?:\s+stuff)?,?\s+right|interesting,?\s+right|makes\s+sense,?\s+right)\s*[?？]*$|let(?:'|’)?s\s+talk\s+about\s+(?:the\s+|our\s+)?(?:benefits|hiring\s+process|interview\s+process|next\s+steps|compensation\s+package|perks)\b)/i;
const NARRATOR = /^(?:(?:what|how)\s+(?:i|we|they|he|she|this|that|these|those|it)\b|(?:what|how|why|when)\s+you(?:'ll| will| should| need| want| must| can)\b)/i;

// "Tell me what you want to ask." começa como pedido, mas é convite/narração (ou transcrição errada de "tell me about yourself"):
// não há o que responder.
const INVITATION = /^tell me (?:what|if|whether) (?:you|i|we)\b.{0,30}\b(?:ask|know|want|need|say|like)\b/i;

// Começos típicos de pergunta. Mantidos como texto para montar a versão ancorada (início da frase)
// e a versão "depois de vírgula" (ver trimToQuestion).
const STRONG_SRC = String.raw`(?:tell me|why don(?:'|’)?t you|(?:start|begin) (?:by|with)|telling me|walk me through|talk me through|talk to me about|describe|explain|give (?:me )?an? (?:example|overview)|share (?:an? )?(?:example|time|situation|story)|introduce yourself|(?:the )?difference between|(?:can|could|would|will|do|did|have|are|were) you|i(?:'d| would) (?:like|love) (?:to|you to) (?:know|hear|understand|ask|walk)|i(?:'m| am) curious (?:about|to (?:hear|know))|let(?:'|’)?s talk about|please (?:tell|describe|explain|walk)|conte|me conte|fale|explique|descreva|você pode|poderia|pode me|já (?:trabalhou|usou|atuou))\b`;
const WH_AUX_SRC = String.raw`(?:(?:what|why|how|when|where|which|who)(?:'s|’s)?\s+(?:is|are|was|were|do|does|did|would|will|can|could|should|have|has|had|about|kind|type|sort|made|makes|motivates|interests|attracts|brings)|what(?:'s|’s))\b`;
const WH_NOUN_AUX_SRC = String.raw`(?:(?:what|which)\s+(?:(?!(?:i|we|he|she|they|this|that|it|there)\b)[\p{L}\p{N}#+.-]+\s+){1,4}(?:is|are|was|were|do|does|did|would|will|can|could|should|have|has|had)\b|how\s+(?:many|much|long|often|well|far|soon|comfortable|familiar|experienced)\b)`;
const WH_PT_SRC = String.raw`(?:qual|quais|como|por que|porque|quando|onde|quem|o que)\b`;
const STRONG = new RegExp(`^${STRONG_SRC}`, 'i');
const WH_AUX = new RegExp(`^${WH_AUX_SRC}`, 'i');
const WH_NOUN_AUX = new RegExp(`^${WH_NOUN_AUX_SRC}`, 'iu');
const WH_PT = new RegExp(`^${WH_PT_SRC}`, 'i');
const AFTER_CLAUSE = new RegExp(String.raw`(?:[,:;]\s+|\band\s+)(?=${STRONG_SRC}|${WH_AUX_SRC}|${WH_NOUN_AUX_SRC}|${WH_PT_SRC})`, 'iu');
// Short topical/conditional framing before a question ("In Angular, how do you...", "With SQL Server, what is...").
// Preserved so streaming ASR splits or pauses never strip framework/domain context from the question.
const SCOPE_LEAD = /^(?:in|on|with|for|when|using|regarding|about|inside|under|given|assuming)\b(?![^,]{0,120}\b(?:i|we|my|our)\b)[^.?!,]{1,110},\s+/i;
// Hypothetical or technical scenario premises ("Let's say an API is slow in production, how would you...").
// Preserved intact so troubleshooting/design questions never lose their scenario or constraints.
const HYPOTHETICAL_LEAD = /^(?:if|suppose|imagine|assume|assuming|let(?:'|’)?s\s+say|say|consider|picture|supposing|given(?:\s+that)?)\b[^.?!,]{3,140},\s+/i;
const HYPOTHETICAL_SENTENCE = /^(?:let(?:'|’)?s\s+say|suppose|imagine|assume|assuming|given(?:\s+that)?|consider\s+(?:a|an|the)|picture\s+(?:a|an|the)|if\s+(?:an?|the|you|we)\b)/i;
const BARE_CONFIRMATION = /^(?:(?:does|would|will)\s+(?:that|this)\s+(?:work|make\s+sense|sound\s+(?:good|okay|ok|fine|reasonable)|fit)(?:\s+for\s+you)?|(?:is|are)\s+(?:that|this|you)\s+(?:okay|ok|fine|comfortable|good|alright)(?:\s+with\s+(?:that|this))?|is\s+(?:that|this)\s+something\s+you(?:'d|\s+would)?\s+be\s+comfortable\s+with|how\s+does\s+(?:that|this)\s+sound)[?.!]*$/i;
const PROCESS_PREMISE_RE = /\b(?:process|stages?|steps?|rounds?|schedule|timeline|format|interview|session|chat|call)\b/i;

// Pedidos de código: "Implement a function…", "Write a SQL query…", "Create an API…", "Solve this problem…"
const CODING = /^(?:(?:implement|write|create|build|code|refactor|optimi[sz]e|debug)\b.{0,60}\b(?:function|method|class|program|algorithm|query|sql|script|api|endpoint|service|controller|test|code|problem|solution|loop|linq|stored procedure|regex)\b|solve\b|given (?:an?|the) (?:array|list|string|tree|graph|table|number|integer)\b)/i;

export function isCodingQuestion(text) {
  return CODING.test(cleanSentence(String(text || '')));
}

const MISSING_SPACE_AFTER_DOT = /([a-z0-9]\.)(?=(?:What|Why|How|When|Where|Who|Which|Tell|Can|Could|Would|Will|Do|Did|Have|Has|Are|Is|Walk|Describe|Explain|About|And|Also|Please|What's|How's)\b\s)/g;

export function splitSentences(text) {
  const normalized = String(text || '')
    .replace(/\s+/g, ' ')
    .replace(/([?!？])(?=[A-Z])/g, '$1 ')
    .replace(MISSING_SPACE_AFTER_DOT, '$1 ')
    .trim();
  const parts = normalized.split(/(?<=[.?!？])\s+/).filter(Boolean);
  const out = [];
  for (const part of parts) {
    if (out.length && ABBREVIATION.test(out.at(-1))) out[out.length - 1] += ` ${part}`;
    else out.push(part);
  }
  return out;
}

const COMPOUND_CONJ_RE = /,\s+and\s+(?=(?:what(?:'s|’s)?\b|why\b|how\b|when\b|where\b|which\b|who\b|can\s+you\b|could\s+you\b|would\s+you\b|do\s+you\b|did\s+you\b|have\s+you\b|are\s+you\b|tell\s+me\b|walk\s+me\b|describe\b))|\s+and\s+(?=(?:what(?:'s|’s)?|why|how|when|where|which)\s+(?:is|are|was|were|do|does|did|have|has|had|would|can|could|should|will|about|soon|much|long|you|interests|interested|excites|excited|attracts|attracted|motivates|motivated|appeals|draws|brings|brought|made)\b|(?:do|did|have|can|could|would|are)\s+you\b|(?:tell|walk)\s+me\b)/i;
const ANAPHORIC_TAIL_RE = /\b(?:it|them|that|those|these|they|its|their|one|ones)\b/i;
const INDEPENDENT_SCREENING_TAIL_RE = /\b(?:salary|compensation|hourly\s+rate|pay|start\s+date|notice\s+period|availability|available\s+to\s+start|can\s+you\s+start|could\s+you\s+start|vacation|pto|time\s+off|strengths?|weakness(?:es)?)\b/i;

/** Splits both multi-sentence inputs and single-sentence multi-question conjunctions ("What's your rate and when can you start?"),
 * while preserving unified compound questions whose second clause refers back to the first ("Which AI coding tools do you use and how do you use them?"). */
export function splitCompoundQuestions(text) {
  const sentences = splitSentences(text);
  const out = [];
  for (const sentence of sentences) {
    if (isCodingQuestion(sentence)) {
      out.push(sentence);
      continue;
    }
    const clauses = sentence.split(COMPOUND_CONJ_RE).map(c => c.trim()).filter(Boolean);
    const hasDependentTail = clauses.slice(1).some(c => ANAPHORIC_TAIL_RE.test(c) && !INDEPENDENT_SCREENING_TAIL_RE.test(c));
    if (clauses.length > 1 && !hasDependentTail && clauses.every(c => wordCount(c) >= 3)) {
      out.push(...clauses.map(c => (/[.?!？]$/.test(c) ? c : `${c}?`)));
    } else {
      out.push(sentence);
    }
  }
  return out;
}

/** Remove "Okay,", "Question 1:", "2." etc. do começo; devolve a frase "nua". */
function cleanSentence(sentence) {
  return sentence.trim().replace(/^\d+[.)]\s*/, '').replace(LABEL, '').replace(FILLER, '').replace(LABEL, '').trim();
}

const wordCount = text => (text.match(/[\p{L}\p{N}#+.']+/gu) || []).length;
const endsComplete = text => /[.?!？]["')\]]*$/.test(text) && !/(?:\.\.\.|…)["')\]]*$/.test(text);

/** Se a frase começa com uma introdução narrativa antes de vírgula, mantém só a parte que parece pergunta. */
function trimToQuestion(core) {
  core = core.replace(/^(?:that['’]s why )?i (?:would like|want) to ask you\s+(?=(?:why|what|how|when|which)\b)/i, '');
  if (STRONG.test(core) || WH_AUX.test(core) || WH_NOUN_AUX.test(core) || WH_PT.test(core)) return core;
  if (SCOPE_LEAD.test(core)) {
    const rest = core.replace(SCOPE_LEAD, '');
    if (STRONG.test(rest) || WH_AUX.test(rest) || WH_NOUN_AUX.test(rest) || WH_PT.test(rest)) return core;
  }
  if (HYPOTHETICAL_LEAD.test(core)) {
    const rest = core.replace(HYPOTHETICAL_LEAD, '');
    if (STRONG.test(rest) || WH_AUX.test(rest) || WH_NOUN_AUX.test(rest) || WH_PT.test(rest)) return core;
  }
  const match = AFTER_CLAUSE.exec(core);
  return match ? core.slice(match.index + match[0].length) : core;
}

function looksLikeQuestion(core, codingOptions) {
  if (!core || SMALL_TALK.test(core) || INVITATION.test(core) || NON_ACTIONABLE_Q.test(core)) return false;
  // Coding Mode: pedidos de código e, com sessão ativa, continuações ("Now make it async.") mesmo sem cara de pergunta.
  if (isCoding(core, codingOptions)) return wordCount(core) >= (codingOptions?.force ? 2 : 3);
  const words = wordCount(core);
  const hasMark = /[?？]["')\]]*$/.test(core);
  if (CODING.test(core)) return words >= 4;
  if (NARRATOR.test(core) && !hasMark) return false;
  if (hasMark) return words >= 3;
  const body = SCOPE_LEAD.test(core)
    ? core.replace(SCOPE_LEAD, '')
    : HYPOTHETICAL_LEAD.test(core)
    ? core.replace(HYPOTHETICAL_LEAD, '')
    : core;
  return words >= 3 && (STRONG.test(core) || WH_AUX.test(core) || WH_NOUN_AUX.test(core) || WH_PT.test(core) || STRONG.test(body) || WH_AUX.test(body) || WH_NOUN_AUX.test(body) || WH_PT.test(body));
}

/**
 * Devolve a pergunta mais provável do texto ('' se não houver). Perguntas da mesma fala são preservadas juntas; só as frases
 * da pergunta é devolvida — "Tell me about yourself. Okay, this is a Senior Software Engineer." → "Tell me about yourself."
 * Frases sem pontuação final (cortadas no meio do trecho) são ignoradas até que o próximo trecho as complete.
 */
const isCoding = (core, options) => CODING.test(core) || detectCoding(core, options).coding;

export function extractQuestions(text, { requireTerminal = true, codingSession = null, codingLanguage, codingMode = false } = {}) {
  const codingOptions = { session: codingSession, preferred: codingLanguage, force: codingMode };
  const sentences = splitSentences(normalizeSpeechText(text));
  const questions = [];
  let prevWasQuestion = false;
  for (let i = 0; i < sentences.length; i++) {
    const sentence = normalizeSpeechText(sentences[i]);
    if (isInterviewNarration(sentence)) { prevWasQuestion = false; continue; }
    if (!codingMode && /^(?:feel free to |please )?introduce yourself(?: and then we['’]ll continue with the technical questions)?[.?!]?$/i.test(sentence)) {
      if (!requireTerminal || endsComplete(sentence)) questions.push('Introduce yourself?');
      prevWasQuestion = true;
      continue;
    }
    if (/^why (?:i['’]m|am i) telling you this[.?!]?$/i.test(sentence)) { prevWasQuestion = false; continue; }
    let core = trimToQuestion(cleanSentence(sentence));
    if (requireTerminal && !endsComplete(core)) { prevWasQuestion = false; continue; }
    const prev = i > 0 && !prevWasQuestion ? cleanSentence(normalizeSpeechText(sentences[i - 1])) : '';
    const isProcessConfirmationFollow = Boolean(prev && prev.length <= 160 && !SMALL_TALK.test(prev) && !isInterviewNarration(prev) && BARE_CONFIRMATION.test(core) && PROCESS_PREMISE_RE.test(prev));
    if (!looksLikeQuestion(core, codingOptions) && !isProcessConfirmationFollow) { prevWasQuestion = false; continue; }
    if (isCoding(core, codingOptions)) return [`${core} ${sentences.slice(i + 1).join(' ')}`.trim().slice(0, 3000)];
    if (i > 0 && !prevWasQuestion) {
      const preservePremise = prev && prev.length <= 160 && !SMALL_TALK.test(prev) && !isInterviewNarration(prev) && (
        HYPOTHETICAL_SENTENCE.test(prev) || isProcessConfirmationFollow
      );
      if (preservePremise) core = `${prev} ${core}`.trim();
    }
    prevWasQuestion = true;
    const clauses = core.split(/\s+and\s+(?=(?:what|why|how|when|where|which)\s+(?:is|are|was|were|do|does|did|have|has|had|would|can|could|should|made)\b)/i);
    if (clauses.length > 1 && clauses.every(clause => looksLikeQuestion(clause, codingOptions))) {
      questions.push(...clauses.map(clause => endsComplete(clause) ? clause : `${clause}?`));
    } else questions.push(core);
  }
  return questions.slice(-4);
}
export function extractQuestion(text, options = {}) {
  return extractQuestions(text, options).join(' ').slice(0, 3000);
}

const FP_PHRASE_NOISE = /\b(?:can you|could you|would you|will you|a little bit|a bit)\b/g;
const FP_NOISE = /^(?:okay|ok|so|well|now|and|um|uh|please)$/;
export function fingerprint(question) {
  return String(question || '').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '')
    .replace(/[^a-z0-9#+ ]+/g, ' ').replace(FP_PHRASE_NOISE, ' ').split(/\s+/).filter(word => word && !FP_NOISE.test(word));
}

/**
 * Memória das perguntas já tratadas. Considera "a mesma pergunta" se as palavras forem quase iguais
 * (o Whisper pode variar pontuação/artigos entre dois trechos que repetem a mesma fala).
 */
export function createQuestionGate({ ttlMs = 120_000, threshold = 0.75 } = {}) {
  let seen = []; // { words:Set, parts, topic, at }
  const similar = (a, b) => {
    if (!a.size || !b.size) return false;
    let shared = 0; for (const word of a) if (b.has(word)) shared++;
    return shared / (a.size + b.size - shared) >= threshold;
  };
  return {
    /** true se for nova (e a registra); false se já foi tratada recentemente. */
    accept(question, now = Date.now(), language = null) {
      seen = seen.filter(entry => now - entry.at < ttlMs);
      const words = new Set(fingerprint(question));
      const parts = extractQuestions(question, { requireTerminal: false }).length;
      const topic = questionTopic(question);
      if (!words.size || seen.some(entry => entry.language === language && similar(entry.words, words) && parts <= entry.parts)) return false;
      // Deduplicate consecutive pure self-intro paraphrases ("Tell me about yourself" -> "Walk me through your background")
      // while still allowing a legitimate reformulation after the conversation moves to another topic.
      if (topic === 'intro' && seen.length && seen.at(-1).language === language && seen.at(-1).topic === 'intro' && parts <= seen.at(-1).parts) return false;
      seen.push({ language, words, parts, topic, at: now });
      return true;
    },
    clear() { seen = []; }
  };
}

export const SEGMENT_DEFAULTS = {
  voiceRms: 0.012,      // abaixo disso consideramos silêncio
  minSpeechMs: 400,     // fala mínima para valer a pena transcrever
  silenceMs: 700,       // pausa que encerra a fala
  minSegmentMs: 1200,
  maxSegmentMs: 8000,   // limite de segurança (música/ruído contínuo)
  idleMs: 5000          // trecho sem fala: descarta sem enviar ao Whisper
};

/**
 * Decide quando fechar o trecho atual de áudio. Alimente com update(rms, agora) a cada ~100 ms.
 * Retorna 'cut' (enviar ao Whisper), 'discard' (silêncio: descartar) ou null (continuar gravando).
 */
export class Endpointer {
  constructor(config = {}) { this.cfg = { ...SEGMENT_DEFAULTS, ...config }; this.reset(0); }
  reset(now) { this.startedAt = now; this.lastTick = now; this.firstVoiceAt = null; this.lastVoiceAt = now; this.speechMs = 0; }
  /** True when voice was detected recently enough to indicate active continuation of speech. */
  isVoiceActive(now, minMs = 200) {
    return this.speechMs >= minMs && now - this.lastVoiceAt < this.cfg.silenceMs;
  }
  /** Monotonic stage timing snapshot for capture/VAD telemetry (numeric only). */
  snapshot(now) {
    const leadingSilenceMs = this.firstVoiceAt === null ? Math.max(0, now - this.startedAt) : Math.max(0, this.firstVoiceAt - this.startedAt);
    const speechDurationMs = this.firstVoiceAt === null ? 0 : Math.max(0, this.lastVoiceAt - this.firstVoiceAt);
    const silenceWaitMs = this.firstVoiceAt === null ? 0 : Math.max(0, now - this.lastVoiceAt);
    return { startedAt: this.startedAt, firstVoiceAt: this.firstVoiceAt, lastVoiceAt: this.lastVoiceAt,
      speechMs: this.speechMs, leadingSilenceMs, speechDurationMs, silenceWaitMs };
  }
  update(rms, now) {
    const c = this.cfg;
    if (rms >= c.voiceRms) {
      if (this.firstVoiceAt === null) this.firstVoiceAt = now;
      this.speechMs += Math.max(0, now - this.lastTick);
      this.lastVoiceAt = now;
    }
    this.lastTick = now;
    const elapsed = now - this.startedAt;
    if (this.speechMs >= c.minSpeechMs) {
      const speechElapsed = this.firstVoiceAt === null ? elapsed : now - this.firstVoiceAt;
      if (speechElapsed >= c.maxSegmentMs || elapsed >= c.maxSegmentMs + c.idleMs) return 'cut';
      if (speechElapsed >= c.minSegmentMs && now - this.lastVoiceAt >= c.silenceMs) return 'cut';
      return null;
    }
    // Never discard while active voice is still accumulating toward minSpeechMs.
    if (this.speechMs > 0 && now - this.lastVoiceAt < c.silenceMs) return null;
    return elapsed >= c.idleMs ? 'discard' : null;
  }
}
