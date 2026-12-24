// Optional, data-driven corrections supplied by the active dataset (see /api/speech-rules). Empty by default.
let configured = [];

// Only repair the ambiguous sound on captured speech in explicit SOAP-vs-REST comparisons, never typed Rust questions.
export function normalizeCapturedInterview(text, job, playbook) {
  const context = String(job || '') + '\n' + String(playbook || '');
  const normalized = normalizeSpeechText(text, context);
  if (!/\bsoap\b/i.test(context) || !/\bREST\b/i.test(context) || /\brust\b/i.test(context)) return normalized;
  return normalized
    .replace(/\b(how does soap compare (?:to|with) |compare soap (?:to|with|and) |soap (?:vs\.?|versus) )rust\b/gi, '$1REST')
    .replace(/\b(difference(?:s)? between soap and )rust\b/gi, '$1REST')
    .replace(/\b(difference(?:s)? between )rust( and soap)\b/gi, '$1REST$2')
    .replace(/\brust( (?:vs\.?|versus) soap)\b/gi, 'REST$1');
}
export function configureSpeechCorrections(rules) {
  configured = (Array.isArray(rules) ? rules : []).flatMap(rule => {
    try { return [{ re: new RegExp(rule.regex, String(rule.flags || '').replace(/g/g, '') + 'g'), replacement: String(rule.replacement) }]; } catch { return []; }
  });
}
function applyConfiguredCorrections(text) {
  for (const { re, replacement } of configured) text = text.replace(re, replacement);
  return text;
}
export function normalizeTechnicalTerms(value) {
  // Repair word boundaries only. Keep qualifiers, names, negations and punctuation intact.
  return String(value || '')
    .replace(/\bback[ -]pressure(?= (?:in|for|on) (?:a |the )?(?:streaming|streams?|reactive|asynchronous|event[- ]driven|distributed)\b)/gi, 'backpressure')
    .replace(/\bmicro service(s?)\b/gi, 'microservice$1')
    .replace(/\bweb hook(s?)\b/gi, 'webhook$1')
    .replace(/\bmiddle ware\b/gi, 'middleware')
    .replace(/\bdead lock(s?)\b/gi, 'deadlock$1')
    .replace(/\bASP dot net core\b/gi, 'ASP.NET Core')
    .replace(/\bASP dot net\b/gi, 'ASP.NET')
    .replace(/\b(?:rx\s+js|r\s+x\s+j\s+s)\b/gi, 'RxJS')
    .replace(/\bazure\s+dev\s+ops\b/gi, 'Azure DevOps')
    .replace(/\bs\s+f\s+t\s+p\b/gi, 'SFTP')
    .replace(/\bc\s+i\s*\/?\s*c\s+d\b/gi, 'CI/CD')
    .replace(/\be\s+f\s+core\b/gi, 'EF Core')
    .replace(/\bentity\s+frame\s+work\b/gi, 'Entity Framework');
}

/**
 * Context-supported ASR phonetic normalization: corrects high-confidence interview ASR slips
 * unconditionally and resolves ambiguous homophones only when supported by active session context.
 */
export function normalizeContextSpeech(text, context = '') {
  let out = normalizeTechnicalTerms(text)
    .replace(/\b(?:claw\s*code|claud\s*code|clad\s*code)\b/gi, 'Claude Code')
    .replace(/\b(?:sword|store)\s+procedure(s)?\b/gi, (_, plural) => `stored procedure${plural || ''}`)
    .replace(/\bhourly\s+write[- ]?in\b/gi, 'hourly rate')
    .replace(/\b(database|table|sql)[,\s]+(?:schgraph|skema|skima|scema|schem)(s)?\b/gi, (_, noun, plural) => `${noun} schema${plural || ''}`);
  // Conservative cue-gated ASR repairs for common software-engineering homophones:
  // "Poll Requests" -> "Pull Requests" when Git/PR terminology is present in the utterance or session context,
  // and "AI coding assistance" -> "AI coding assistants" in tool-usage/evaluation phrasing or when supported by context.
  const ctx = String(context || '');
  if (/\b(?:git|github|gitlab|branch(?:es)?|commit(?:s)?|merge|review(?:s|ing)?|draft|code\s+review|ci\s*\/?\s*cd)\b/i.test(out) || /\bpull\s+requests?\b/i.test(ctx)) {
    out = out.replace(/\bpoll\s+request(s)?\b/gi, (match, plural) => {
      const cap = /^[A-Z]/.test(match);
      const reqCap = /\s+R/.test(match);
      return `${cap ? 'Pull' : 'pull'} ${reqCap ? 'Request' : 'request'}${plural || ''}`;
    });
  }
  out = out.replace(
    /\b(use|using|used|work(?:ing)?\s+with|limitations?\s+of|evaluate|evaluating|compare|comparing|rely(?:ing)?\s+on|trust(?:ing)?|manage|managing|handle|handling)\s+(ai\s+coding)\s+assistance\b/gi,
    '$1 $2 assistants'
  );
  if (!ctx) return out;
  if (/\b(?:ai\s+)?coding\s+assistants?\b/i.test(ctx)) {
    out = out.replace(/\b(ai\s+coding)\s+assistance\b/gi, '$1 assistants');
  }
  if (/\bwinforms\b/i.test(ctx)) out = out.replace(/\bwin[dt]?\s+forms\b/gi, 'WinForms');
  if (/\bsql server\b/i.test(ctx)) out = out.replace(/\bsequel server\b/gi, 'SQL Server');
  if (/\b(?:onpush|angular)\b/i.test(ctx)) out = out.replace(/\bon\s+push\b/gi, 'OnPush');
  if (/\bdapper\b/i.test(ctx)) out = out.replace(/\bdaper\b/gi, 'Dapper');
  if (/\biis\b/i.test(ctx)) out = out.replace(/\bi\s+i\s+s\b/gi, 'IIS');
  if (/\brxjs\b/i.test(ctx)) out = out.replace(/\barx\s*js\b/gi, 'RxJS');
  if (/\bclaude\s+code\b/i.test(ctx)) {
    out = out.replace(/\b(?:cloud\s+code|claude\s+coat|clot\s+code)\b/gi, 'Claude Code');
  }
  if (/\bstored\s+procedures?\b/i.test(ctx)) {
    out = out.replace(/\b(?:stewart|star|short)\s+procedure(s)?\b/gi, (_, plural) => `stored procedure${plural || ''}`);
  }
  if (/\b(?:hourly\s+rate|compensation|salary)\b/i.test(ctx)) {
    out = out.replace(/\bhourly\s+(?:write|right|weight|raid)\b/gi, 'hourly rate');
  }
  return out;
}

/** Limpeza conservadora de ruído observado no Whisper/Moonshine. Não interpreta instruções. */
export function normalizeSpeechText(value, context = '') {
  let text = String(value || '').replace(/\s+/g, ' ').trim();
  text = text.replace(/^tell about\b/i, 'Tell me about').replace(/\byou you\b/gi, 'you');
  // Correções conservadoras de frases observadas nas gravações de treino. São expressões completas,
  // para não transformar palavras parecidas fora do contexto de entrevista.
  // O Whisper divide "ASP.NET" em "ASP? ASB? ASB?" + "SP.NET" (trecho seguinte). Reparo só dessas formas.
  text = text
    .replace(/\bAS[PB][?.,]?(?:\s+AS[PB][?.,]?)*\s+S?P\.?\s?NET\b/gi, 'ASP.NET')
    .replace(/\bAS[PB][?.,]?(?:\s+AS[PB][?.,]?)+\s*$/i, 'ASP')
    .replace(/\b(in|on|with|using) ASP\?$/i, '$1 ASP')
    .replace(/^S\.?P\.?NET\b/i, 'ASP.NET')
    .replace(/\bAS[PB]\s+ASP\.NET\b/gi, 'ASP.NET');
  text = text
    .replace(/^(?:okay|ok|so|right)[,.]?\s+the (?:first |next )?question is[,:]?\s+(?=(?:walk|tell|explain|describe|how|what|why|when|where|can|could)\b)/i, '')
    .replace(/\bcurrent (?:correct )?(role|project)\b/gi, 'current $1')
    .replace(/\byour correct (role|project)\b/gi, 'your current $1');
  text = normalizeContextSpeech(text, context);
  text = applyConfiguredCorrections(text);
  text = text.replace(/,\s*\?/g, '?');
  // Outras frases de agradecimento continuam intactas. Só o encerramento de vídeo observado é removido.
  text = text.replace(/(?:\b(?:thank you|thanks) for watching[.!?]?\s*)+$/i, '').trim();
  if (/^(?:(?:please )?subscribe(?: to (?:my|the) channel)?[.!]?|\[?(?:music|silence|applause)\]?)[.!]?$/i.test(text)) return '';
  // Encerramento do vídeo usado na simulação. Exige vocabulário típico de plataforma/treino
  // para não esconder uma pergunta semelhante feita por um entrevistador real.
  if (/\b(?:thumb (?:it )?up|comments? section below|subscribe to (?:my|the) channel|card on the right (?:side )?of (?:your|the) screen|watching from a mobile phone|rewatch from a bigger|go back and practice this all over again|found this video useful|help you (?:to )?prepare (?:for|to) all of your job interview questions)\b/i.test(text)) return '';
  if (/^now you should do a little checklist for each question\b/i.test(text)) return '';
  if (/^how (?:fluent and natural|do you think you performed)\b/i.test(text)) return '';
  if (/^do you think you hit all the bullet points\b/i.test(text)) return '';
  return text;
}
/** A fala mais nova tem prioridade. Uma frase já encerrada não é reciclada por um novo "Okay". */
export function questionWindow(previous, current) {
  const now = normalizeSpeechText(current), before = normalizeSpeechText(previous);
  if (!now) return '';
  return before && !/[.!?]["')\]]*$/.test(before) ? `${before} ${now}` : now;
}
export const MAX_AUTO_QUESTION_AGE_MS = 15_000;
export const isFreshAudio = (cutAt, now, maxAgeMs = MAX_AUTO_QUESTION_AGE_MS) =>
  Number.isFinite(cutAt) && now >= cutAt && now - cutAt <= maxAgeMs;
