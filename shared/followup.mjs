import { isShortClarifier, questionTopic } from './clarifiers.mjs';
/**
 * Pergunta complementar que só faz sentido junto da anterior ("Give me an example.", "Can you explain that better?").
 * Conservador de propósito: "Give me an example of a time you disagreed" é uma pergunta NOVA e não entra aqui.
 */
const LEAD = /^(?:(?:ok(?:ay)?|and|so|well|right|great|nice|thanks?|thank you|got it|i see|cool|alright|yeah|certo|beleza|entao|legal|otimo|bom|e|mas|entendi|obrigado|obrigada|claro|perfeito|tudo bem|ta)\b[\s,.!-]*)+/;
const TAIL = String.raw`(?:\s+(?:of|for) (?:it|that|this|them)|\s+please|\s+in practice|\s+in real life|\s+in code|\s+(?:in|with|using) (?!your\b)[\w#.+-]+(?: [\w#.+-]+)?)?`;
const ORDINAL_REF = String.raw`(?:the )?(?:(?:first|second|third|fourth|last|next|previous|other|former|latter) (?:one|option|approach|choice|alternative|method|pattern|solution|tool|model|way|idea|point|part|case|side|design|database)|(?:former|latter))`;
const ORDINAL_REF_RE = new RegExp(String.raw`\b(?:the )?(?:first|second|third|fourth|last|other|former|latter) (?:one|option|approach|choice|alternative|method|pattern|solution|tool|model|way|idea|point|part|case|side|design|database)\b|\bthe (?:former|latter)\b`);

const PATTERNS = [
  /^(?:how did you do (?:that|it)|have you (?:ever )?used (?:it|that|this) in production|(?:can|could) you explain (?:it|that|this) in more detail)$/,
  new RegExp(String.raw`^(?:(?:can|could|would) you (?:please )?(?:give|show|provide|share|tell) me|(?:give|show) me|(?:can|could) i (?:get|have)) (?:an?|one|another|some|a few)?\s*(?:\w+ )?examples?${TAIL}$`),
  new RegExp(String.raw`^(?:for )?(?:an? )?(?:(?:practical|real|concrete|quick|simple) )?examples?${TAIL}$`),
  /^(?:and )?(?:what|how) about (?:in )?(?:practice|real life|production)$/,
  new RegExp(String.raw`^(?:and )?(?:what|how) about ${ORDINAL_REF}(?: in (?:practice|real life|production))?$`),
  /^in (?:practice|real life|production)$/,
  new RegExp(String.raw`^(?:can|could|would) you (?:please )?(?:tell me|explain|elaborate|clarify|expand|detail|go deeper|describe|walk me through)(?: (?:a )?(?:bit |little )?more)?(?: (?:on|about))?(?: (?:it|that|this|${ORDINAL_REF}))?(?: (?:a )?(?:bit |little )?(?:more|better|further|again|in detail|in practice))?$`),
  new RegExp(String.raw`^(?:please )?(?:elaborate|expand|go deeper|tell me(?: (?:a )?(?:bit |little )?)?more(?: about (?:it|that|this|${ORDINAL_REF}))?|say more|explain (?:it|that|${ORDINAL_REF}) (?:better|again|more))$`),
  /^(?:why|how so|why is that|how come|why not)$/,
  new RegExp(String.raw`^(?:when|where|why) (?:would|do|can|should) (?:you|we|i) (?:use|apply|pick|choose|prefer|avoid|not use|replace|refactor|migrate|index|cache|optimize|tune|debug|test|version|monitor|profile) (?:it|that|this|them|those|these|one|${ORDINAL_REF})$`),
  new RegExp(String.raw`^(?:when|where|why) (?:would|do|can|should) (?:you|we|i) (?:avoid|stop) (?:using|writing|relying on) (?:it|that|this|them|those|these|one|${ORDINAL_REF})$`),
  new RegExp(String.raw`^how (?:would|does|do|could|can|will) (?:it|that|this|${ORDINAL_REF}) work(?: in (?:practice|real life|production|detail))?$`),
  new RegExp(String.raw`^how (?:would|do|does|could|can|will|did) (?:you|we|i) (?:debug|troubleshoot|test|unit test|validate|verify|review|check|confirm|measure|version|optimize|tune|profile|monitor|refactor|migrate|maintain|deploy|handle|secure|scale|fix|improve|avoid|prevent|mitigate|detect|catch|resolve|overcome|address|protect against|guard against|structure|write|manage) (?:it|that|this|them|those|these|one|(?:the|that|those|these) (?:output|code|generated code|result|results|change|changes|fix|solution|approach|suggestion|suggestions|behavior|problem|problems|mistake|mistakes|issue|issues|pitfall|pitfalls|error|errors|risk|risks|bug|bugs|limitation|limitations|drawback|drawbacks|downside|downsides|trade-?off|trade-?offs|edge case|edge cases|failure|failures|bottleneck|bottlenecks|antipattern|antipatterns|anti-pattern|anti-patterns)|${ORDINAL_REF})(?: (?:in (?:practice|real life|production|detail)|before (?:merging|shipping|committing|using it)|well|safely|effectively|properly|at scale|over time))?$`),
  new RegExp(String.raw`^how (?:would|do|does|could|can|will|did) (?:you|we|i) (?:test and validate|validate and test|review and validate|ensure|make sure) (?:it|that|this|them|those|these|(?:the|that|those) (?:output|code|generated code|result|results|change|changes|fix|solution))(?: (?:worked|works|was safe|is safe|in practice|in production|before merging))?$`),
  /^(?:and )?(?:what|how) about (?:debugging|testing|unit testing|validation|validating|verification|reviewing|versioning|deployment|deploying|maintainability|maintenance|performance|scaling|security|locking|transactions|error handling|migration|refactoring|monitoring)(?: (?:(?:it|that|this|them|those|these)|(?:of|for|with) (?:it|that|this|them|those|these)))?$/,
  /^what (?:if|happens (?:if|when)|do you do (?:if|when)|would you do (?:if|when)) (?:it|they|that|this|one)\b.+$/,
  /^(?:(?:can|could|would) you (?:please )?(?:(?:give|show|share|provide)(?: me)?|walk me through)|(?:give|show|share) me|do you have|i want (?:you to give me )?)\s*(?:an?|one)?\s*(?:real |concrete |practical |specific |professional )?examples?(?: of (?:it|that|this|them))?(?: (?:in|from) your (?:current |recent |real |daily |own |professional |past )?(?:project|work|experience|career|background|role|team|system|code|codebase|job|platform|app|product))?$/,
  /^which (?:one |of them |of those )?(?:do you|would you|did you) (?:prefer|choose|pick|use|recommend)(?: more| most| and why)?$/,
  new RegExp(String.raw`^what (?:are|is) (?:the |its |some )?(?:(?:most )?(?:common|typical|usual|frequent|main|biggest|primary|key|major) )?(?:pros and cons|pros|cons|advantages?|disadvantages?|benefits?|drawbacks?|trade-?offs?|downsides?|limitations?|risks?|mistakes?|pitfalls?|problems?|issues?|errors?|gotchas?|bugs?|antipatterns?|anti-patterns?)(?: (?:people|developers?|engineers?|teams?) make)?(?: (?:of|with|in|around|about|when (?:using|implementing|working with|applying|designing|building with)) (?:it|that|this|them|those|these|${ORDINAL_REF}))?$`),
  new RegExp(String.raw`^what (?:usually |commonly |typically )?(?:can |could )?go(?:es)? wrong(?: (?:when (?:using|implementing|working with|applying)|with|in) (?:it|that|this|them|those|these|${ORDINAL_REF}))?$`),
  new RegExp(String.raw`^what (?:(?:kind|kinds) of )?(?:(?:main|biggest|primary|key|major) )?(?:trade-?offs?|pros and cons|risks?|challenges?|limitations?|downsides?|constraints?|pitfalls?|alternatives?|options?|benefits?|advantages?|disadvantages?) (?:did you|would you|do you|should (?:you|we)|are there|come(?:s)? with (?:it|that|this)|exist)(?: (?:consider|face|weigh|evaluate|watch out for|look at|see|have to consider|have))?(?: (?:there|(?:with|in|for) (?:it|that|this|them|${ORDINAL_REF})))?$`),
  new RegExp(String.raw`^(?:and )?(?:what|how) about (?:the )?(?:trade-?offs?|risks?|limitations?|downsides?|challenges?|alternatives?|pros and cons)(?: (?:of|with|for) (?:it|that|this|them|${ORDINAL_REF}))?$`),
  new RegExp(String.raw`^how (?:does|would) (?:it|that|this|${ORDINAL_REF}) compare(?: to (?:the )?(?:other|alternative|default|standard)(?: one| approach| option)?)?$`),
  /^what would (?:a |an )?(?:concrete |practical |real |simple )?example(?: of (?:it|that|this))? look like$/,
  /^(?:(?:voce )?(?:pode|poderia) (?:me )?(?:dar|mostrar|passar|trazer|compartilhar|citar)|me (?:da|de|mostra|mostre|conte|passe|traga)|(?:tem|teria)|(?:qual seria)) (?:um |uma |outro |mais um )?(?:exemplo|exemplos)(?: (?:concreto|pratico|real|simples|especifico))?(?: (?:disso|disto|de uso|na pratica|em producao|real|pratico|concreto))?$/,
  /^(?:por exemplo|um exemplo(?: (?:concreto|pratico|real|disso))?)$/,
  /^(?:(?:voce )?(?:pode|poderia) (?:me )?(?:explicar|detalhar|aprofundar|elaborar|esclarecer)|me (?:fale|fala|conte|conta|explique|detalhe))(?: (?:um pouco )?(?:mais|melhor))?(?: (?:sobre )?(?:isso|isto|disso|nisso|esse ponto|essa parte))?(?: (?:mais|melhor|em detalhes|na pratica))?$/,
  /^(?:como assim|por que|e na pratica|na pratica como (?:funciona|seria)|como (?:isso|isto) funciona(?: na pratica| em producao| em detalhes)?)$/,
  /^(?:quando|onde|por que) (?:voce )?(?:usaria|usa|escolheria|evitaria|evita|aplicaria|recomendaria) (?:isso|isto|esse|essa|este|esta)(?: (?:na pratica|em producao))?$/,
  /^(?:quais|qual) (?:sao|e|seriam) (?:os |as |o |a )?(?:principais |maiores )?(?:pros e contras|vantagens|desvantagens|beneficios|trade-?offs?|riscos?|limitacoes|problemas?|armadilhas?|erros comuns?)(?: (?:disso|disto|nisso|de usar (?:isso|isto)|(?:desse|dessa|deste|desta) (?:abordagem|padrao|solucao|tecnica|recurso)))?$/,
  /^o que (?:pode|costuma) dar errado(?: (?:nisso|com (?:isso|isto)|ao usar (?:isso|isto)))?$/,
  /^como (?:voce )?(?:testaria|testa|debugaria|depuraria|investigaria|monitoraria|otimizaria|evitaria|evita|resolveria|lidaria com|trataria|validaria|garantiria|implementaria|configuraria) (?:isso|isto|(?:esse|essa|este|esta) (?:problema|erro|risco|gargalo|limitacao|comportamento|mudanca|solucao))(?: (?:na pratica|em producao))?$/,
  /^(?:e quanto a|e sobre) (?:performance|desempenho|seguranca|testes|escalabilidade|manutencao|observabilidade|trade-?offs?|riscos?|limitacoes)(?: (?:disso|nisso))?$/,
  /^(?:e se|o que acontece se) (?:isso|isto|ele|ela)\b.+$/,
  /^(?:qual (?:deles|delas|desses|dessas|opcao|abordagem) voce (?:prefere|escolheria|recomendaria)|como (?:isso|isto) se compara com (?:a outra|o outro|a alternativa))$/
];

const MAX_WORDS = 14;
const MAX_MULTI_WORDS = 24;
const clean = text => String(text || '').normalize('NFD').replace(/\p{M}/gu, '').toLowerCase()
  .replace(/\bwhat['’]s\b/g, 'what is')
  .replace(/\bhow['’]s\b/g, 'how is')
  .replace(/[?!.,;:"“”]/g, ' ').replace(/\s+/g, ' ').trim();

const splitFollowUpSentences = text => String(text || '')
  .split(/(?<=[.!?])\s+/)
  .map(part => clean(part).replace(LEAD, '').trim())
  .filter(Boolean);

function isSingleContextual(s) {
  return Boolean(s) && s.split(' ').length <= MAX_WORDS && (PATTERNS.some(pattern => pattern.test(s)) || isImprovementFollowUp(s) || isBenefitFollowUp(s) || isShortClarifier(s));
}

export function isContextualFollowUp(question) {
  const s = clean(question).replace(LEAD, '').trim();
  if (isSingleContextual(s)) return true;
  const parts = splitFollowUpSentences(question);
  return parts.length >= 2 && parts.length <= 3 && s.split(' ').length <= MAX_MULTI_WORDS
    && parts.every(part => isSingleContextual(part) || isSingleStory(part))
    && parts.some(part => isSingleContextual(part));
}

// Perguntas que continuam uma história profissional que acabou de ser contada ("What was your role?").
const STORY = [
  /^(?:in )?(?:which|what) (?:type|kind|sort)? ?(?:of )?(?:projects?|teams?|companies|systems?|products?)\b.*\b(?:challenge|problem|issue|situation|happened|faced|that|this|it)$/,
  /^(?:what|which) (?:was|were) (?:your|the) (?:(?:specific|personal|direct|main|exact|own|individual) )?(?:role|part|responsibility|responsibilities|contribution|contributions|involvement)(?: (?:there|(?:in|on) (?:it|that|this|(?:that|this) (?:project|work|effort|initiative|change|fix))))?$/,
  /^(?:what|which) (?:part|parts|piece|pieces)? ?(?:specifically |exactly )?did you (?:personally |directly |actually )?(?:contribute|build|own|implement|change|do|handle|work on)(?: (?:there|(?:in|on|for) (?:it|that|this|there)))?$/,
  /^how did you (?:solve|fix|handle|resolve|deal with|overcome|investigate|debug|diagnose|trace|track down|find|identify|isolate|reproduce|validate|verify|test|review|check|confirm) (?:it|that|this|them|(?:the|that|this|those) (?:root cause|cause|bug|issue|problem|incident|outage|defect|error|failure|slowdown|bottleneck|output|code|generated code|result|results|change|changes|fix|solution))(?: (?:in practice|in production|before merging))?$/,
  /^what (?:was|were) the (?:result|results|outcome|impact|biggest difficulty|hardest part|main difficulty)(?: of (?:it|that|this|(?:the|that|this) (?:fix|change|solution|project|work)))?$/,
  /^what did you learn(?: from (?:it|that|this|(?:that|this) (?:experience|incident|bug|issue|project|situation)))?$/,
  /^what would you do differently$/,
  /^what happened (?:next|then|after that)$/,
  /^why did you (?:choose|pick|use|take|decide on) (?:this|that|it|the)(?: (?:approach|way|option|solution|method|strategy|design))?$/,
  /^(?:what|which) (?:technologies|tools|tech stack|stack|frameworks?|languages?) did you (?:use|work with)(?: (?:there|(?:in|on|for) (?:it|that|this|(?:that|this) (?:project|work|system|feature|effort))))?$/,
  /^(?:did you (?:lead|manage|own|head)|were you (?:the |a )?(?:lead|tech(?:nical)? lead|team lead|project lead|engineering lead|manager)(?: (?:on|of|for))?) (?:that|this|it)(?: (?:project|work|team|effort|initiative|feature))?$/,
  /^(?:what|which) (?:was|were) the (?:true |exact |real |actual |underlying |main )?(?:root cause|cause|reason|bottleneck|underlying problem|underlying issue)(?: of (?:it|that|this|(?:the|that|this) (?:bug|issue|problem|incident|outage|error|failure|slowdown|bottleneck|defect|behavior|case)))?$/,
  /^(?:qual|quais) (?:foi|foram|era|eram) (?:a |as |o |os )?(?:verdadeira |real |principal |exata )?(?:causa raiz|causa|motivo|origem|gargalo|problema)(?: (?:disso|disto|de tudo isso|(?:desse|dessa|deste|desta|do|da) (?:bug|erro|problema|incidente|falha|lentidao|gargalo|defeito|comportamento|caso|situacao)))?$/,
  /^(?:qual|quais) (?:foi|foram) (?:o |a |os |as )?(?:seu|sua|seus|suas) (?:papel|participacao|contribuicao|responsabilidade|responsabilidades)(?: (?:nisso|la|(?:nesse|nessa|neste|nesta|no|na) (?:projeto|trabalho|caso|incidente|bug|iniciativa|mudanca|correcao)))?$/,
  /^o que voce (?:fez|implementou|mudou|alterou|corrigiu|construiu)(?: exatamente| especificamente)?(?: (?:nisso|la|(?:nesse|nessa|neste|nesta|no|na) (?:caso|projeto|bug|problema|incidente|situacao)))?$/,
  /^como voce (?:resolveu|corrigiu|investigou|encontrou|identificou|descobriu|diagnosticou|depurou|rastreou|isolou|reproduziu|tratou|lidou com|validou|testou|verificou|evitou|mitigou)(?: (?:isso|isto|ele|ela|(?:esse|essa|este|esta|o|a) (?:causa raiz|causa|bug|erro|problema|incidente|falha|caso|situacao|correcao|solucao|mudanca)))?(?: (?:na pratica|em producao))?$/,
  /^(?:qual|quais) (?:foi|foram) (?:o |a |os |as )?(?:resultado|resultados|impacto|desfecho|maior dificuldade|parte mais dificil)(?: (?:disso|disto|(?:desse|dessa|deste|desta|do|da) (?:projeto|caso|mudanca|correcao|trabalho|bug|incidente)))?$/,
  /^o que voce aprendeu(?: com (?:isso|isto|esse caso|essa experiencia|essa situacao|esse bug|esse incidente))?$/,
  /^o que voce faria diferente(?: hoje| agora)?$/,
  /^o que aconteceu (?:depois|em seguida|na sequencia)$/,
  /^por que voce (?:escolheu|optou por|decidiu por|usou) (?:essa|esta|esse|este|isso)(?: (?:abordagem|solucao|opcao|estrategia|caminho|arquitetura|desenho))?$/,
  /^(?:quais|que) (?:tecnologias|ferramentas|stack|frameworks?|linguagens?) voce (?:usou|utilizou)(?: (?:nisso|la|(?:nesse|nessa|neste|nesta) (?:projeto|caso|sistema|trabalho)))?$/,
  /^voce (?:liderou|gerenciou|conduziu) (?:esse|essa|este|esta|isso)(?: (?:projeto|iniciativa|trabalho|mudanca|migracao|equipe|time))?$/,
  /^em (?:qual|que) (?:projeto|empresa|time|equipe|contexto|sistema) (?:isso|esse (?:bug|problema|caso|incidente)) aconteceu$/
];

// Present-tense project/role follow-ups that bind to an active current-project turn when history exists,
// without triggering an antecedent-clarification block when asked standalone.
const CONTEXTUAL_ROLE_FOLLOWUP = [
  /^(?:what|which) (?:technologies|tools|tech stack|stack|frameworks?|languages?) are you (?:currently )?(?:using|working with)(?: (?:there|(?:in|on) (?:it|that|this|(?:that|this) project)))?$/,
  /^what (?:is|are) your (?:main |primary |key |day to day )?responsibilit(?:y|ies)(?: (?:there|(?:in|on) (?:it|that|this|(?:that|this) project)))?$/
];

export function isScopedRoleFollowUp(question) {
  const s = clean(question).replace(LEAD, '').trim();
  return Boolean(s) && s.split(' ').length <= MAX_WORDS && CONTEXTUAL_ROLE_FOLLOWUP.some(pattern => pattern.test(s));
}

function isSingleStory(s) {
  return Boolean(s) && s.split(' ').length <= MAX_WORDS && STORY.some(pattern => pattern.test(s));
}

export function isStoryFollowUp(question) {
  const s = clean(question).replace(LEAD, '').trim();
  if (isSingleStory(s)) return true;
  const parts = splitFollowUpSentences(question);
  return parts.length >= 2 && parts.length <= 3 && s.split(' ').length <= MAX_MULTI_WORDS
    && parts.every(part => isSingleStory(part) || isSingleContextual(part))
    && parts.some(part => isSingleStory(part));
}

// Referência a algo já dito. Um objeto explícito como "database performance" é um assunto novo.
export function isImprovementFollowUp(question) {
  const s = clean(question).replace(LEAD, '').trim();
  if (/^explain the measures you took to improve(?: (?:it|that|this|them))?$/.test(s)) return true;
  return /^(?:what (?:have you done|did you do|are you doing|do you do)|how (?:have you worked|are you working|did you work)) to (?:improve|address|work on) (?:it|that|this|them|those|these)(?: (?:so far|since then|recently|in practice))?$/.test(s) ||
    /^how (?:have you|did you) (?:improve|address) (?:it|that|this|them|those|these)(?: (?:so far|since then|recently))?$/.test(s);
}
/** Inclui pergunta pendente, mesmo se a geração foi interrompida pela continuação. Mantém até 6 turnos para cadeias multi-turno com trocas de idioma ou recusas pontuais. */
export function answerHistory(answers, pending = null) {
  const list = answers.filter(turn => turn.kind === 'qa' || turn.kind === 'guarded');
  if ((pending?.kind === 'qa' || pending?.kind === 'guarded') && list.at(-1) !== pending) list.push(pending);
  return list.slice(-6).map(turn => ({
    question: turn.question,
    answer: turn.kind === 'guarded' ? '' : String(turn.answer || '').slice(0, 1200),
    intent: turn.intent || '',
    ...(turn.storyId ? { storyId: turn.storyId } : {}),
    ...(turn.kind === 'guarded' ? { kind: 'guarded' } : {}),
  }));
}

export function isBenefitFollowUp(question) {
  const s = clean(question).replace(LEAD, '').trim();
  return /^how (?:do you think )?(?:our company|the company|the team|we) would benefit from (?:it|that|this|them|those|these)$/.test(s) ||
    /^how would (?:our company|the company|the team|we) benefit(?: from (?:it|that|this|them|those|these))?$/.test(s);
}

/** Tópico específico exigido pela pergunta complementar ("strengths" ou "weaknesses"), ou null se for genérica. */
export function followUpTopic(question) {
  if (isBenefitFollowUp(question)) return 'strengths';
  if (isImprovementFollowUp(question)) return 'weaknesses';
  return null;
}

const GUARDED_INTENTS = new Set(['clarification', 'unclear', 'training_narration', 'incomplete_question']);
const GUARDED_ANSWER = /\[your real example\]|Candidate facts have not been confirmed|I can only share verified|I can describe my own contribution, but I cannot confirm a leadership title|I will keep this answer focused on the technical concept|Could you clarify which (?:previous point you mean|part you would like me to explain)\?|Poderia esclarecer a qual ponto anterior você se refere\?|I don[’']t have another verified detail to add here\.|I could not verify an English answer with the available information\.|Não consegui validar a resposta em português com os dados disponíveis\.|Question unclear — please listen again\.|Confirme (?:sua experiência|seus anos de experiência|suas certificações|cargo, empresa e datas) em Ajustes|Essa informação não foi encontrada no CV\/Playbook|Nenhuma expectativa salarial confirmada no CV\/Playbook|Sem (?:fonte confirmada|história verificada) no CV\/Playbook|Falta (?:um exemplo|um feedback|um resultado|confirmar)/i;

/** True only when an answer text is a guard refusal/scaffold/clarification rather than a valid answered turn. */
export function isGuardedRefusalAnswer(answer) {
  const text = String(answer || '').trim();
  return !text || GUARDED_ANSWER.test(text);
}

/** Verifica se o turno anterior foi efetivamente respondido (não vazio, sem ser guarda ou roteiro STAR com lacunas) e é compatível. */
export function isCompatibleAntecedent(question, turn, match) {
  if (!turn || turn.kind === 'guarded' || GUARDED_INTENTS.has(turn.intent)) return false;
  const q = String(turn.question || '').trim(), a = String(turn.answer || '').trim();
  if (!q || !a || GUARDED_ANSWER.test(a)) return false;
  const required = followUpTopic(question);
  if (!required) return true;
  const known = match?.(q);
  const intent = turn.intent || known?.intent || '';
  const topic = questionTopic(q);
  if (required === 'strengths') return intent === 'strengths' || topic === 'strengths';
  if (required === 'weaknesses') return intent === 'weaknesses' || intent === 'another_development_area' || topic === 'weaknesses';
  return false;
}

/** Resolve o turno antecedente preservando o tópico original em cadeias multi-turno de follow-ups pronominais. */
export function resolveFollowUpAntecedent(question, history = [], match) {
  const substantive = (history || []).filter(turn => turn?.intent !== 'acknowledgment' && turn?.intent !== 'language_switch');
  let targetIdx = substantive.length - 1;
  // A refused follow-up must not destroy an active verified story/topic from earlier in the same chain,
  // while a standalone guarded refusal (not a follow-up) still returns null and is never recycled.
  while (targetIdx >= 0 && !isCompatibleAntecedent(question, substantive[targetIdx], match)) {
    const cur = substantive[targetIdx];
    const isRefusedFollowUp = Boolean(cur && (isContextualFollowUp(cur.question) || isStoryFollowUp(cur.question) || isScopedRoleFollowUp(cur.question)));
    if (!isRefusedFollowUp) return null;
    targetIdx--;
  }
  const last = targetIdx >= 0 ? substantive[targetIdx] : null;
  if (!last || !isCompatibleAntecedent(question, last, match)) return null;
  let rootIdx = targetIdx;
  while (rootIdx > 0) {
    const cur = substantive[rootIdx];
    const prev = substantive[rootIdx - 1];
    if ((isContextualFollowUp(cur.question) || isStoryFollowUp(cur.question) || isScopedRoleFollowUp(cur.question)) && isCompatibleAntecedent(cur.question, prev, match)) {
      rootIdx--;
    } else {
      break;
    }
  }
  const root = substantive[rootIdx];
  const storyId = last.storyId || root?.storyId || '';
  if (root && root !== last) {
    return {
      ...last,
      question: `${root.question} ${last.question}`.trim(),
      rootQuestion: root.question,
      rootIntent: root.intent || '',
      intent: last.intent || root.intent,
      ...(storyId ? { storyId } : {}),
    };
  }
  return storyId && !last.storyId ? { ...last, storyId } : last;
}

/** Pergunta com referência pronominal ("it", "that", "them") ou ordinal ("the second one", "the first approach") que não pode ser respondida sozinha sem antecedente válido. */
export function needsAntecedentClarification(question) {
  if (isBenefitFollowUp(question) || isImprovementFollowUp(question) || isShortClarifier(question) || isStoryFollowUp(question)) return true;
  const s = clean(question).replace(LEAD, '').trim();
  if (!isContextualFollowUp(question)) return false;
  return /\b(?:it|that|this|them|those|these|its|they|one|isso|isto|disso|disto|nisso|nisto|desse|dessa|desses|dessas|deste|desta|nesse|nessa|neste|nesta|nele|nela|deles|delas)\b/.test(s) ||
    /\b(?:the|that|those|these) (?:output|code|generated code|result|results|change|changes|fix|solution|problem|problems|mistake|mistakes|issue|issues|pitfall|pitfalls|error|errors|risk|risks|bug|bugs|limitation|limitations|drawback|drawbacks|downside|downsides|trade-?off|trade-?offs|edge case|edge cases|failure|failures|bottleneck|bottlenecks|antipattern|antipatterns|anti-pattern|anti-patterns)\b/.test(s) ||
    ORDINAL_REF_RE.test(s) ||
    /^(?:which (?:one|of)|(?:and )?(?:what|how) about (?:(?:in )?(?:practice|real life|production)|(?:the )?(?:trade-?offs?|risks?|limitations?|downsides?|challenges?|alternatives?|pros and cons)|debugging|testing|unit testing|validation|validating|verification|reviewing|versioning|deployment|deploying|maintainability|maintenance|performance|scaling|security|locking|transactions|error handling|migration|refactoring|monitoring)|what (?:(?:kind|kinds) of )?(?:(?:most )?(?:common|typical|usual|frequent|main|biggest|primary|key|major) )?(?:trade-?offs?|pros and cons|risks?|challenges?|limitations?|downsides?|constraints?|pitfalls?|mistakes?|problems?|issues?|alternatives?|options?)(?: (?:did you|would you|do you|should (?:you|we)|are there|exist))?(?: (?:consider|face|weigh|evaluate|watch out for|look at|see|have to consider|have))?(?: there)?|in (?:practice|real life|production)|(?:please )?(?:elaborate|expand|go deeper|tell me more|say more)|(?:can|could|would) you (?:please )?(?:explain|elaborate|clarify|expand|detail|go deeper))$/.test(s);
}

const COMPANY_TARGET = /\b(?:interested in|work(?:ing)? (?:at|for)|join(?:ing)?|know about|about|(?:rate|compensation|salary|role|position)\s+(?:at|with|for))\s+([A-Z][A-Za-z0-9&.-]+(?:\s+[A-Z][A-Za-z0-9&.-]+){0,3})\b/g;
const NOT_COMPANY = new Set(['This', 'That', 'Your', 'Our', 'The', 'REST', 'SQL', 'NoSQL', 'Azure', 'AWS', 'GCP', 'Kubernetes', 'Terraform', 'Docker', 'CQRS', 'SOLID', 'Clean Architecture', 'Model Context Protocol', 'Claude Code', 'ASP.NET', 'Entity Framework']);

/**
 * Detects whether a history turn belongs to a different company/opportunity than the active context
 * so stale cross-opportunity turns cannot leak into follow-ups.
 */
export function isCrossOpportunityAntecedent(turn, { job = '', resume = '', playbook = '', question = '' } = {}) {
  if (!turn || !String(job || '').trim()) return false;
  const active = `${job}\n${resume}\n${playbook}\n${question}`.toLowerCase();
  const texts = [String(turn.question || ''), String(turn.answer || '')];
  for (const text of texts) {
    for (const match of text.matchAll(COMPANY_TARGET)) {
      const candidate = match[1].replace(/['’]s$/i, '').trim();
      if (!candidate || candidate.length < 3 || NOT_COMPANY.has(candidate)) continue;
      if (!active.includes(candidate.toLowerCase())) return true;
    }
  }
  return false;
}

export function antecedentClarificationReply(language = 'en') {
  return {
    answer: language === 'pt' ? 'Poderia esclarecer a qual ponto anterior você se refere?' : 'Could you clarify which previous point you mean?',
    source: 'needs-context',
    intent: 'clarification',
    allowDeepen: false,
    latencyMs: 1
  };
}
