import { normalizeSpeechText, isFreshAudio } from './speech.mjs';
export const MEETING_MAX_AGE_MS = 60_000;
const FILLER = /^(?:ok(?:ay)?|alright|right|yes|yeah|no|thanks?(?: you)?|thank you|interesting|uh|um|mhm)[,.!\s]*$/i;
const REQUEST = /\b(?:(?:you|we) (?:also )?(?:need to|have to)|you(?:'ll| will| would) (?:also )?(?:need to|have to|review|add|update|check|test|investigate|finish|move)|(?:i|we) (?:need|want) you to|i(?:'d| would) like you to|what you need to do|your part\b.{0,45}\b(?:will|would)|(?:^|[.!?,]\s*)please|please\s+(?:\w+\s+)?(?:check|review|add|update|send|share|look|take|confirm|try|make|fix|test|verify|create)|(?:can|could|would|will) you please|let's|let us|double[ -]check|check if|try to (?:detect|find|add|review|check|test|investigate))\b/i;
const IMPERATIVE = /^(?:take a look|check|review|verify|compare|update|test|create|add|include|try to|do (?:some |a )?check|follow up|send|share|investigate)\b/i;
const LEAD_ONLY = /\bwhat you need to do[.!?\s]*$/i;
const CONTINUATION = /^(?:if\b|then\b|but\b|and if\b|otherwise\b|else\b|instead\b|is to\b|in the same\b)/i;
const INCOMPLETE = /(?:\.{3,}|…|\b(?:existing|previous|the|a|an|to|at|of|for|with|and|or|because|your|our|new|if|see|will|would|could|should|since|you know|for you|like))\s*[.!?]?$/i;
const stripFiller = text => text.replace(/^(?:(?:okay|ok|so|and|well|basically|alright|then|uh|um)\b[\s,.!-]*)+/i, '').trim();

/** Perguntas sobre o que está na tela não são, por si só, pedidos dirigidos ao usuário. */
export function isMeetingAside(value) {
  const text = stripFiller(normalizeSpeechText(value));
  const words = text.split(/\s+/).length;
  if (/^(?:what|how) the .{0,80}\b(?:would|will) be\b.*\bi (?:would|will)\b/i.test(text)) return true;
  if (/\bno need to (?:do|work|review|check|test)\b/i.test(text)) return true;
  if (/\blet me (?:see|find|check|look)\b/i.test(text) && !/\b(?:can|could|would|will|do|did) you\b/i.test(text)) return true;
  // Busca na tela / pensar em voz alta: curto, sem endereçar o usuário ("where is the method", "which one is it", "let me see").
  return /^(?:where (?:is|are)\b.{0,80}|where (?:is|are) (?:it|this|that|they|we|the (?:\w+ )?(?:method|function|file|table|column|class|code|line|ticket))|what(?:'s| is) (?:this|that|it)|which (?:one|file|method|table|column)(?: is (?:it|this|that))?|is (?:it|this|that) (?:the )?task type(?: like)?|let me (?:see|find|check|look)|here we go|there it is)\s*[.!?]*$/i.test(text) && words <= 12
    || /^(?:what|where)\s+(?:he(?:'s| is|r|re)?|she|his|her|it(?:'s| is)?)\b/i.test(text);
}
export function isUnderstandingCheck(value) {
  return /\b(?:did you (?:manage to )?(?:figure it out|understand|get it)|does that make sense|is that clear|are you (?:following|with me))\b/i.test(value);
}
function meetingQuestion(text) {
  const core = stripFiller(text);
  return /^(?:(?:can|could|would|will|should|do|did|have|are|were) (?:you|we|i)\b|(?:what|why|how|where|when|which|who)\b.{0,100}\b(?:you|your|we|our|i)\b|what do you think\b|(?:how|where|when|what) should (?:i|we)\b|(?:is|are) (?:it|this|that|there)\b.{0,80}\b(?:you|your|we|our)\b|any (?:blockers|questions|concerns)|thoughts)/i.test(core);
}
function kindOf(text) {
  if (isMeetingAside(text)) return '';
  if (isUnderstandingCheck(text)) return 'understanding';
  if (REQUEST.test(text) || IMPERATIVE.test(stripFiller(text))) return 'request';
  const core = stripFiller(text);
  // Narração com pontuação errada: "What his job does?" não é uma pergunta ao participante.
  if (/^(?:what|how)\s+(?:his|her|he|she|it|this|that)\b/i.test(core)) return '';
  return meetingQuestion(text) ? 'question' : '';
}
function incomplete(text) {
  const ending = text.replace(/(?:[\s,.!?]+)(?:(?:so\s+)?basically\s+)?you know[.!?]*$/i, '');
  if (INCOMPLETE.test(ending) || LEAD_ONLY.test(text) || /(?:^|[.!?]\s+)(?:but\s+)?in (?:this|that|the same) condition[.!?]*$/i.test(text)) return true;
  const clause = text.slice(text.toLowerCase().lastIndexOf('if '));
  const isCheck = /\b(?:check|verify|confirm|see)\s+if\b/i.test(text);
  const openIf = !isCheck && /\bif\b/i.test(text) && !/[,;]|\b(?:then|use|call|follow|means|do|don't|not to|would|should|will)\b/i.test(clause);
  const unfinishedNegativeBranch = /\bif\b[\s\S]*\b(?:not to|do not|don't)\b/i.test(text)
    && !/(?:\b(?:but|instead|otherwise|rather than)\b|\belse[,:]|\belse\s+(?:use|call|follow))/i.test(text);
  return openIf || unfinishedNegativeBranch;
}

/** Reúne a instrução e seus complementos; pontuação do ASR não prova que o raciocínio terminou. */
export class MeetingTurnBuffer {
  constructor() { this.clear(); }
  clear() { this.partial = null; this.active = null; this.serial = 0; this.reason = ''; }
  push(value, at) {
    let current = normalizeSpeechText(value);
    // "Where is it? So what his job does." : a busca na tela no início não deve contaminar o resto da fala.
    const lead = current.match(/^(.+?[.!?])\s+(\S.*)$/);
    if (lead && isMeetingAside(lead[1])) current = lead[2];
    if (!current || FILLER.test(current)) return null;
    if (isMeetingAside(current)) { this.reason = 'screen'; return null; }
    if (this.partial && (at < this.partial.at || at - this.partial.startedAt >= MEETING_MAX_AGE_MS)) this.partial = null;
    if (this.active && (at < this.active.at || at - this.active.startedAt >= MEETING_MAX_AGE_MS)) this.active = null;
    const kind = kindOf(current);
    const core = stripFiller(current);
    const continuation = CONTINUATION.test(core);
    const freshStart = REQUEST.exec(core)?.index === 0 || /^(?:(?:can|could|would|will|should|do|did|have|are) (?:you|we)|what do you think|any (?:blockers|questions|concerns))\b/i.test(core);
    const old = this.partial;
    let block = null;
    if (old && at >= old.at && at - old.at < 15_000 && at - old.startedAt < MEETING_MAX_AGE_MS && !(kind && freshStart && !continuation)) block = old;
    // Enquanto o áudio ainda está chegando, toda fala útil pertence ao mesmo turno. O chamador
    // consome o turno quando gera o cartão; assim duas perguntas/instruções não viram cartões separados.
    if (!block && this.active && at >= this.active.at && at - this.active.at < 15_000 && at - this.active.startedAt < MEETING_MAX_AGE_MS) block = this.active;
    const text = block ? `${block.text} ${current}`.slice(-1800) : current;
    this.partial = null;
    const intent = block?.kind || kindOf(text);
    if (!intent) { this.reason = 'context'; return null; }
    const id = block?.id || ++this.serial;
    const next = { id, text, at, kind: intent, startedAt: block?.startedAt ?? at };
    if (incomplete(text)) { this.partial = next; this.reason = 'incomplete'; return null; }
    this.active = next; this.reason = 'ready';
    return { id, question: text, at, kind: intent };
  }
  consume(id) {
    if (this.active?.id === id) this.active = null;
    if (this.partial?.id === id) this.partial = null;
  }
}

/** Uma geração em andamento e só o pedido mais recente aguardando. */
export class MeetingRequestQueue {
  constructor() { this.pending = null; }
  offer(request, now) { if (!isFreshAudio(request.options.cutAt, now, MEETING_MAX_AGE_MS)) return false; this.pending = request; return true; }
  take(now) { const request = this.pending; this.pending = null; return request && isFreshAudio(request.options.cutAt, now, MEETING_MAX_AGE_MS) ? request : null; }
  clear() { this.pending = null; }
}
