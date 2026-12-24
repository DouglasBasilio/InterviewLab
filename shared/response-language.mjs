const fold = text => String(text ?? '').toLowerCase().normalize('NFD').replace(/\p{M}/gu, '').replace(/’/g, "'");
const words = list => new Set(list.split(' '));
const en = words('i my me myself we our you your yourself he she they their it its this that those these the an and or but with for from to of by into about in on at as is are was were do does did have has had will would can could should how what when why where which who tell explain describe introduce give walk please work works use used using want lets let answer english experience background years developer engineer currently project there not also each between helps allows keeps makes yes no thanks sure wrong language sentences sentence here hello world built build design developed implement manage database current strong team systems applications data example tools problems performance solution changes improve first usually support users uses tracks reactive state updates');
const pt = words('eu meu minha nos nossa nosso voce seu sua seus suas ele ela eles isso esse essa este esta estes aqui o os as uma um uns e ou mas com para por de da do dos das em na no nas ao sobre que se sao foi era tem tenho ha como qual quais quando onde quem porque pode poderia podemos fale fala conte explique descreva apresente diga gostaria trabalha trabalho funciona uso usa usaria utilizo experiencia anos desenvolvedor engenheiro atualmente projeto nao tambem cada entre resposta portugues sim obrigado claro bem mais permite ajuda fazer faria ola mundo errado errada idioma frase exemplo dados equipe sistemas aplicacoes mudancas utilizamos trabalhei atuo desenvolvi criar banco costumo primeiro pontos fortes fracos versao atual tecnologia tecnologias sinal sinais estado reativo acompanha usadas usada ja faz sou estou estamos seria vai');
export function detectLanguage(text) {
  let score = 0;
  // Hesitation fillers ("Um.", "uh,", "hmm...") carry no language signal; "um" is also a Portuguese article,
  // so only the standalone, punctuated form is dropped.
  const spoken = fold(text).replace(/\b(?:um|uh|uhm|umm|hm|hmm|ah|eh|er|erm|ahn|hum|like|so)\b(?=\s*(?:[,.…!?]|$))/g, ' ');
  for (const word of spoken.match(/[a-z]+/g) || []) {
    const weight = /^(?:como|qual|quais|explique|fale|voce|conte|eu|what|how|tell|yourself|i|why|explain)$/.test(word) ? 3 : 1;
    score += weight * (Number(pt.has(word)) - Number(en.has(word)));
  }
  return score > 0 ? 'pt' : score < 0 ? 'en' : null;
}
const PROFICIENCY_QUESTION_RE = /\b(?:comfortable|fluent|fluency|proficiency|proficient|level|learned|learn(?:ing)?|study|studied|studying|practice|practiced|used to|normally|usually|daily|at work|with clients|how well|how often|when you speak|do you speak|have you spoken|did you learn|how did you learn|confortavel|fluente|fluencia|nivel|aprendeu|aprender|aprendendo|estuda|estudou|pratica|praticou|costuma|no trabalho|com clientes|quando voce fala|voce fala)\b/;
const EXPLICIT_SWITCH_DIRECT_RE = /\b(?:switch(?: back)? to|go back to|change(?: back)? to|move(?: back)? to|continue in|answer in|respond in|reply in|conduct(?: the interview)? in|mudar para|trocar para|voltar (?:para|ao)|continuar em|seguir em|responda em|responder em|vamos (?:para|de))\s+(?:o |the )?(english|ingles|portugues(?:e)?)\b/;
const EXPLICIT_SPEAK_CMD_RE = /(?:(?:^|[.!?]\s+)(?:please\s+|por favor\s+)?(?:speak(?: in)?|talk in|falar em|fale em)|\b(?:let'?s|can we|could we|shall we|should we|would you|can you|could you|please|from now on|vamos|podemos|pode|poderia|por favor|a partir de agora)\s+(?:just\s+|now\s+)?(?:speak(?: in)?|talk in|falar em|fale em))\s+(?:o |the )?(english|ingles|portugues(?:e)?)\b/;

export function explicitSwitch(text) {
  const folded = fold(text).trim();
  const direct = folded.match(EXPLICIT_SWITCH_DIRECT_RE);
  if (direct) return direct[1].startsWith('portug') ? 'pt' : 'en';
  if (PROFICIENCY_QUESTION_RE.test(folded)) return null;
  const speakCmd = folded.match(EXPLICIT_SPEAK_CMD_RE);
  return speakCmd ? (speakCmd[1].startsWith('portug') ? 'pt' : 'en') : null;
}
export function switchOnly(text) {
  const folded = fold(text).trim();
  if (!explicitSwitch(folded)) return false;
  return /(?:english|ingles|portugues(?:e)?)(?:[, ]+(?:please|por favor|from now on|now|a partir de agora|agora))?[?.!\s]*$/.test(folded);
}
export function nextLanguage(text, state = {}, fallback = 'en') {
  const locked = explicitSwitch(text) || state.locked;
  return { locked, language: locked || detectLanguage(text) || state.language || fallback };
}
export function answerMatches(text, language) {
  // Ignore code and language-neutral names, check each prose sentence for switches.
  const prose = String(text).replace(/\x60{3}[\s\S]*?\x60{3}|\x60[^\x60]*\x60/g, '');
  return prose.split(/(?<=[.!?])\s+|\n/).every(sentence => {
    const detected = detectLanguage(sentence);
    return !detected || detected === language;
  });
}
export const languageInstruction = language => language === 'pt'
  ? 'Responda exclusivamente em português brasileiro. Reescreva todas as frases em português, inclusive os exemplos.'
  : 'Rewrite the entire answer exclusively in spoken English, including examples.';
