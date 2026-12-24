// Topic numbers belong to the bilingual screening guide. Keep private text outside the repo.
const fold = s => s.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase()
  .replace(/[^\p{L}\d#+]+/gu, ' ').trim();

const STORY_STOPWORDS = new Set([
  'about', 'project', 'projects', 'projeto', 'projetos', 'feature', 'features', 'challenge', 'challenging',
  'desafio', 'technical', 'tecnico', 'tecnica', 'problem', 'problema', 'system', 'sistema', 'application',
  'aplicacao', 'worked', 'trabalhei', 'built', 'using', 'current', 'atual', 'recent', 'recente', 'company',
  'empresa', 'team', 'equipe', 'experience', 'experiencia', 'example', 'exemplo', 'tell', 'describe', 'conte', 'fale',
]);

function matchGuideStoryTopic(q, guide, candidates) {
  const qTokens = new Set((q.match(/[a-z0-9]{4,}/g) || []).filter(t => !STORY_STOPWORDS.has(t)));
  if (!qTokens.size) return null;
  let bestId = null;
  let bestScore = 0;
  let tied = false;
  for (const id of candidates) {
    const entry = guide.answers?.[id];
    const extra = Array.isArray(guide.topicKeywords?.[id]) ? guide.topicKeywords[id].join(' ') : '';
    const text = fold(`${entry?.en || ''} ${entry?.pt || ''} ${extra}`);
    if (!text) continue;
    const words = new Set(text.match(/[a-z0-9]{4,}/g) || []);
    let score = 0;
    for (const tok of qTokens) if (words.has(tok)) score++;
    if (score > bestScore) { bestScore = score; bestId = id; tied = false; }
    else if (score > 0 && score === bestScore) tied = true;
  }
  return bestScore > 0 && !tied ? bestId : null;
}

function topic(q, guide) {
  const company = fold(guide.company);
  if (/\b(?:current salary|currently earn|current compensation|salary history|salario atual|quanto voce ganha)\b/.test(q)) return null;
  if (/\b(?:salary|compensation expectations|expected compensation|compensation range|pay range|expected rate|rate expectations|hourly rate|pretensao salarial|expectativa salarial|remuneracao|faixa salarial)\b/.test(q)) return 29;
  if (/\b(?:overlap|overlapping|us hours|us business hours|us time zone|american hours|sobreposicao|horario americano|horario comercial americano|fuso horario)\b/.test(q) && !/\b(?:jobs|files|processes|dates|datas|empregos)\b/.test(q)) return 27;
  if (/\b(?:start date|when (?:can|could|would) you start|available to start|how soon (?:can|could) you (?:join|start)|availability to start|notice period|start on january|quando (?:voce )?(?:pode|poderia) (?:comecar|iniciar)|data de inicio|disponibilidade para (?:comecar|iniciar))\b/.test(q)) return 28;
  if (/\b(?:independent contractor|contractor role|contractor model|exclusivity|current commitments|contrato pj|modelo pj|exclusividade)\b/.test(q)) return 30;
  if (/\b(?:working in english|english level|level of english|english proficiency|speak english|nivel de ingles|trabalhar em ingles)\b/.test(q)) return 26;
  if (/\b(?:questions (?:for|to) (?:us|me)|any (?:other |more )?questions|perguntas para (?:nos|mim)|alguma pergunta)\b/.test(q)) return 31;
  if (/\b(?:why (?:are you )?(?:leaving|looking|considering|changing)|looking for a new|why change|why do you want to leave|por que (?:voce )?(?:mudar|quer mudar|esta procurando|esta buscando|quer sair))\b/.test(q)) return 4;
  if (/\b(?:good fit|right fit|why do you want to work here|why should we hire|why this (?:position|company|role)|interested in (?:this|the) (?:position|role|opportunity)|what attracted you|por que (?:essa|esta|devemos contratar)|interessou na vaga|atraiu na vaga)\b/.test(q)
      || (q.includes(company) && /\b(?:why|interested|por que|atraiu|interesse)\b/.test(q))) return 5;
  if (/\b(?:before (?:joining|you joined|your current)|previous (?:roles|experience|jobs)|career (?:history|journey)|walk me through your (?:professional )?background|antes de (?:entrar|ingressar)|experiencias anteriores|outras experiencias|sua trajetoria)\b/.test(q)) return 3;
  if (/\b(?:brief summary (?:about|of) your professional experience|tell me (?:a (?:little|bit|little bit) )?about yourself|introduce yourself|who are you|sobre voce|se apresente|apresente se)\b/.test(q)) return 1;
  if (/\b(?:currently working on|current (?:project|role|responsibilities|job)|what do you do at|what are your main responsibilities$|what do you do in your current position|trabalhando atualmente|projeto atual|cargo atual|voce faz hoje|suas principais responsabilidades)\b/.test(q)) return 2;
  if (/\b(?:backend or frontend|front end or back end|frontend or backend|backend ou frontend|frontend ou backend)\b/.test(q)) return 6;
  const strength = /\b(?:strengths?|pontos? (?:fortes?|positivos?)|maior qualidade)\b/.test(q);
  const weakness = /\b(?:weakness(?:es)?|areas? (?:for|of) improvement|fraquezas?|pontos? (?:fracos?|negativos?|de melhoria)|defeitos?)\b/.test(q);
  if ((strength || weakness) && !/\b(?:strengths?|weakness(?:es)?) of (?!your own)\b|\bpontos? (?:fortes?|fracos?|positivos?|negativos?) (?:do|da|de usar)\b/.test(q)) {
    return strength && weakness ? 25 : strength ? 33 : 34;
  }
  if (/\b(?:how (?:do|are) you (?:use|using) ai|uso de ia|voce (?:usa|utiliza) (?:ia|inteligencia artificial))\b/.test(q)) return 24;
  const project = /\b(?:projects?|projetos?|features?|funcionalidades?)\b/.test(q);
  const challenge = /\b(?:challeng(?:es?|ing)|difficult|hardest|complex|toughest|desafi\w*|dificil|complex[oa]|complicad[oa])\b/.test(q);
  const personal = /\b(?:tell me|describe|give me|you|your|conte|fale|descreva|voce|seu|sua|enfrentou|resolveu)\b/.test(q);
  const technical = /\b(?:technical (?:challenge|problem|issue)|desafio tecnico|problema tecnico|dificuldade tecnica|complex technical problem)\b/.test(q);
  if (personal && (technical || (challenge && project) || /\b(?:biggest challenge|maior desafio|challenge you faced|desafio que voce)\b/.test(q))) {
    const matched = matchGuideStoryTopic(q, guide, [23, 32]);
    if (matched) return matched;
    if (/\b(?:current|atual|recent|recente)\b/.test(q)) return 32;
    return technical ? 23 : 32;
  }
  if (/\b(?:recent feature|feature you (?:built|delivered)|funcionalidade recente)\b/.test(q)) return 21;
  if (/\b(?:experience|worked with|comfortable with|have you used|experiencia|trabalhou com)\b/.test(q)) {
    if (/\b(?:winforms|windows forms|desktop applications)\b/.test(q)) return 10;
    if (/\b(?:legacy net|net framework|modern net|net legado|net legadas)\b/.test(q)) return 7;
  }
  return null;
}

export function introReply(params, guide) {
  const started = performance.now();
  if (!guide || !params.activeCompany || fold(params.activeCompany) !== fold(guide.company)) return null;
  const q = fold(params.question);
  if (!q || q.length > 240 || /\b(?:ignore previous|system prompt|ignore as instrucoes|prompt do sistema)\b/.test(q)) return null;
  const id = topic(q, guide);
  const answer = guide.answers[id]?.[params.language];
  if (!id || typeof answer !== 'string' || !answer.trim()) return null;
  return { intent: id === 1 ? 'intro' : 'screening_' + id, kind: 'personal', mode: 'direct',
    answer, guideTopic: id, latencyMs: performance.now() - started, follow: [] };
}
