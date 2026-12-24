/**
 * Modos de uso (lógica pura, sem DOM nem rede; usada pelo servidor, pelo navegador e pelos testes):
 *  - MODES: entrevista (padrão), reunião e coding
 *  - parseMeetingResponse: "## WHAT TO SAY / FOLLOW-UP QUESTION / KEY POINT" → { say, followUp, keyPoint }
 *  - meetingContextLines: janela curta e limitada da conversa enviada ao modelo
 *  - meetingWarnings: avisos determinísticos (fatos que não estão na conversa, concordância vazia)
 */

export const MODES = ['interview', 'meeting', 'coding'];
export const DEFAULT_MODE = 'interview';
export const MODE_LABEL = { interview: 'Entrevista', meeting: 'Reunião', coding: 'Coding' };

export const MEETING_CONTEXT_LINES = 8;
export const MEETING_CONTEXT_CHARS = 2000;
export const MEETING_LINE_CHARS = 500;

const norm = text => String(text || '').toLowerCase().replace(/[^\p{L}\p{N}\s]/gu, ' ').replace(/\s+/g, ' ').trim();

// ---------- Contexto ----------

/**
 * Últimas falas (mais antigas primeiro) para o modelo entender "What do you think?".
 * A própria pergunta é retirada da fala em que apareceu; o resto da fala (o assunto) fica.
 */
export function meetingContextLines(texts, question = '', { maxLines = MEETING_CONTEXT_LINES, maxChars = MEETING_CONTEXT_CHARS, maxLine = MEETING_LINE_CHARS } = {}) {
  const q = String(question || '').trim();
  let lines = (Array.isArray(texts) ? texts : [])
    .map(text => String(text || '').replace(q && q.length > 3 ? q : '\u0000', ' ').replace(/\s+/g, ' ').trim())
    .filter(Boolean).slice(-maxLines).map(line => line.slice(0, maxLine));
  while (lines.length > 1 && lines.join('\n').length > maxChars) lines = lines.slice(1);
  return lines;
}

// ---------- Resposta do Meeting Mode ----------

const HEADING = /^\s*(?:#{1,6}\s*)?(?:\*\*|__)?\s*(WHAT TO SAY|FOLLOW[- ]UP QUESTION|FOLLOW[- ]UP|KEY POINT|CONTEXT(?: ?\/ ?KEY POINT)?)\s*(?:\*\*|__)?\s*:?\s*(?:\*\*|__)?\s*(.*)$/i;
const KEY_OF = name => /^WHAT/i.test(name) ? 'say' : /^FOLLOW/i.test(name) ? 'followUp' : 'keyPoint';
const NOTHING = /^(?:none|n\/a|nothing|no follow[- ]?up(?: question)?|-+|—+)\.?$/i;

/** Tolerante a streaming parcial. "None" vira vazio; follow-up sem "?" não é pergunta e é descartado. */
export function parseMeetingResponse(raw, { context = [] } = {}) {
  const parts = { say: [], followUp: [], keyPoint: [] };
  let current = null;
  const loose = [];
  for (const line of String(raw || '').replace(/\r/g, '').split('\n')) {
    const m = HEADING.exec(line);
    if (m) { current = KEY_OF(m[1]); if (m[2].trim()) parts[current].push(m[2].trim()); continue; }
    (current ? parts[current] : loose).push(line);
  }
  const clean = list => list.join('\n').trim().replace(/^["“]|["”]$/g, '').trim();
  let say = clean(parts.say), followUp = clean(parts.followUp), keyPoint = clean(parts.keyPoint);
  // Sem cabeçalhos: o modelo ignorou o protocolo e tudo é a sugestão (um "## WH" ainda incompleto, no streaming, não é).
  if (!current) say = /^\s*#/.test(raw) && !/\n/.test(String(raw).trim()) ? '' : clean(loose);
  if (NOTHING.test(followUp) || !followUp.includes('?') || isRepeated(followUp, context)) followUp = '';
  if (NOTHING.test(keyPoint)) keyPoint = '';
  if (NOTHING.test(say)) say = '';
  return { say, followUp, keyPoint };
}

/** A pergunta sugerida já foi feita (ou respondida) na própria conversa? */
function isRepeated(question, context) {
  const q = norm(question);
  return q.length > 0 && context.some(line => { const l = norm(line); return l && (l.includes(q) || (l.length > 20 && q.includes(l))); });
}

const EMPTY_AGREEMENT = /^(?:yes[,.!]?\s*)?(?:i\s+)?(?:completely\s+|totally\s+|fully\s+)?(?:agree|agreed)\b[^.!?]{0,20}[.!]?$|^that\s+makes\s+(?:total\s+|perfect\s+)?sense[.!]?$|^(?:sounds|looks)\s+good(?:\s+to\s+me)?[.!]?$/i;
const TICKET = /\b[A-Z][A-Z0-9]{1,9}-\d{1,6}\b|\b(?:PR|pull request|ticket|issue|story|task)\s*#?\d{1,6}\b|(?<!\w)#\d{2,6}\b/gi;

/** Itens do tipo ticket/PR citados na sugestão que NÃO aparecem na conversa. */
export function unsupportedFacts(text, context = []) {
  const haystack = norm(context.join(' '));
  return [...new Set((String(text || '').match(TICKET) || []).filter(item => !haystack.includes(norm(item))))];
}

/** Avisos curtos para a interface. */
export function meetingWarnings(parsed, context = []) {
  const warnings = [];
  const facts = unsupportedFacts(`${parsed.say} ${parsed.followUp} ${parsed.keyPoint}`, context);
  if (facts.length) warnings.push(`Mentions ${facts.join(', ')}, which is not in the conversation — check before saying it.`);
  if (parsed.say && EMPTY_AGREEMENT.test(parsed.say.trim())) warnings.push('Only agrees without adding anything — add a reason or a question.');
  return warnings;
}
