import { classifyQuestion } from './context.mjs';
import { affirmativeSources } from '../shared/deepen.mjs';
import { answerMatches } from '../shared/response-language.mjs';

const fold = s => s.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();
export function introduction(q) {
  if (careerScope(q) === 'history') return false;
  return classifyQuestion(q) === 'intro' || /\b(?:about yourself|introduce yourself|who are you|sobre voce|se apresente|apresente-se|sua trajetoria|seu curriculo|sua carreira)\b/.test(fold(q));
}
const beforeRole = /\b(?:before (?:joining|you joined|you started at|your current (?:role|job))|prior to joining|antes (?:de (?:entrar|ingressar|trabalhar|comecar)|do (?:seu )?(?:cargo|emprego) atual))\b/;
export function careerScope(question) {
  const q = fold(question);
  if (beforeRole.test(q) || /\b(?:what were your (?:main )?(?:responsibilities|duties) at|what was your role at|quais eram suas (?:principais )?responsabilidades na)\b/.test(q)) return 'history';
  if (/\b(?:voce (?:faz|trabalha) (?:hoje|atualmente|na|no)|voce esta trabalhando atualmente|you currently working|seu (?:emprego|cargo|trabalho) atual|what do you do (?:today|at|for)|your current (?:job|role|responsibilities))\b/.test(q)) return 'current';
  if (/\b(?:(?:outras?|anteriores?|passadas?) experiencias?|experiencias? (?:anteriores|passadas|profissionais)|empregos anteriores|empresas (?:anteriores|onde)|(?:voce )?(?:fez|fazia|trabalhou|atuou|trabalhava) (?:na|no|em)|sua passagem (?:pela|pelo)|(?:your )?(?:previous|other|past|prior|earlier) (?:work|roles?|jobs?|experience|employers?|companies)|what did you do at|(?:experience|time) (?:working )?at)\b/.test(q)) return 'history';
  return null;
}

function careerSections(scope, question, sections) {
  if (beforeRole.test(fold(question))) {
    // The named company marks the cutoff, not the employer to retrieve.
    return sections.filter(p => ['experience','history','modernization','collaboration','reliability'].includes(p.section));
  }
  const words = fold(question).match(/[a-z0-9]{3,}/g) ?? [];
  const terms = new Set(words.filter(t => !/^(?:meu|seu|sua|suas|seus|voce|conte|fale|sobre|outras?|experiencias?|anteriores|como|etc|hoje|faz|atualmente|your|you|what|about|other|previous|experience|roles|did|work|with|the|and|for)$/.test(t)));
  const candidates = sections.filter(p => !['skills','boundaries','summary'].includes(p.section));
  const rank = p => (fold(p.text).match(/[a-z0-9]{3,}/g) ?? []).filter(t => terms.has(t)).length;
  const named = candidates.filter(rank).sort((a,b) => rank(b)-rank(a));
  const relevant = candidates.filter(p => scope === 'current' ? p.section === 'current' :
    ['experience','history','modernization','collaboration','reliability'].includes(p.section));
  return [...new Set([...named, ...relevant])];
}

export function roleFitQuestion(q) {
  return /\b(?:good fit|right fit|why (?:this|our|should we hire)|fit for|interested in (?:this|the)|por que (?:essa|esta|devemos)|perfil para)\b/i.test(q);
}
export function leadershipQuestion(q) {
  return /\b(?:have you (?:ever )?(?:led|managed|headed|spearheaded|owned|run)|did you (?:lead|manage|own)|were you (?:the )?(?:lead|leader|tech(?:nical)? lead|team lead|manager)|leadership (?:experience|role)|voce (?:ja )?(?:liderou|gerenciou|conduziu)|sua experiencia (?:de |em |com )?lideranca)\b/.test(fold(q));
}
export function profileQuestion(q) {
  if (roleFitQuestion(q)) return true;
  if (leadershipQuestion(q)) return true;
  if (careerScope(q)) return true;
  return introduction(q) || /\b(?:voce esta trabalhando|trabalhando atualmente|suas principais responsabilidades|you currently working|your current technology stack|your (?:biggest |greatest |main |current |professional )?(?:strengths?|weaknesses?|role|job|background|experience|stack|skills?|responsibilities)|why (?:are you|should we)|have you (?:ever )?(?:used|worked|built|migrated|upgraded|modernized)|are you using|voce (?:usa|trabalha|ja|tem)|seus? (?:pontos|cargo|perfil|trabalho)|suas? (?:experiencias?|habilidades|responsabilidades)|por que voce)\b/.test(fold(q));
}
const backgroundJobs = q => /\b(?:hangfire|background (?:jobs?|tasks?|processing)|scheduled jobs?|jobs? agendados?|segundo plano)\b/.test(fold(q));
export function allowedAnswer(text, params) {
  if (params.mode !== 'interview') return true;
  // Candidate-facing system notices (story scaffold, missing-source guidance) are bilingual by design; they are not spoken answers.
  const systemNotice = !params.primaryInterview && /\[your real example\]|\bCV\/Playbook\b|\bem Ajustes\b|^\s*(?:Falta|Confirme|Nenhuma|Sem) /i.test(String(text));
  if (!systemNotice && !answerMatches(text, params.language)) return false;
  if (params.primaryInterview && /(?:trabalhando atualmente|voce esta trabalhando|currently working)/.test(fold(params.question))
      && /(?:current|atual|present)/i.test(params.resume)
      && /nao tenho experiencia atual|nao (?:estou trabalhando|trabalho atualmente)|no current (?:role|experience)/.test(fold(text))) return false;
  if (params.primaryInterview && /\b(?:banking|financial industry|bancario|financeiro)\b/.test(fold(params.question))) {
    const evidence = fold(params.resume + '\n' + params.playbook);
    for (const claim of ['account management','transaction processing','regulatory reporting','core banking','gestao de contas','processamento de transacoes','relatorios regulatorios']) {
      if (fold(text).includes(claim) && !evidence.includes(claim)) return false;
    }
  }
  if (params.primaryInterview && careerScope(params.question) === 'history') {
    const leadership = /\b(?:liderei|coordenei|liderava|i (?:led|headed|managed the team)|guided the team)\b/;
    if (leadership.test(fold(text)) && !leadership.test(fold(affirmativeSources(params.resume)))) return false;
  }
  if (params.primaryInterview && careerScope(params.question) === 'current') {
    const governmentProduct = /\b(?:governanca digital|portal do cidadao|experiencia do cidadao|servicos publicos|digital government|citizen portal|public services)\b/;
    if (governmentProduct.test(fold(text)) && !governmentProduct.test(fold(params.resume))) return false;
  }
  if (params.primaryInterview && careerScope(params.question) && params.resume.trim() &&
      /\b(?:nao tenho (?:outras experiencias|registros|experiencias anteriores)|buscaria (?:informacoes publicas|projetos de codigo aberto)|i have no (?:record|other experience))\b/.test(fold(text))) return false;
  if (params.primaryInterview && /\b(?:i started my career|my first job|comecei minha carreira|iniciei minha carreira|meu primeiro emprego)\b/.test(fold(text)) &&
      !/\b(?:started my career|first job|comecei minha carreira|iniciei minha carreira|primeiro emprego)\b/.test(fold(params.resume))) return false;
  if (!introduction(params.question)) return true;
  // Introductions are deliberately duration-free. Explicit tenure questions use the facts validator.
  if (params.primaryInterview && /\b(?:\d{1,2}\+?|fifteen|quinze)[\s-]+(?:years?|anos?)\b/i.test(text.normalize('NFKC'))) return false;
  if (!backgroundJobs(params.question) && /\bhangfire\b/i.test(text)) return false;
  if (!/\b(?:lead|leads|leading|led|leader|leadership|manage a team|head of|lider\w*|gerencio)\b/.test(fold(text))) return true;
  // Only a verified role in the scoped CV counts. A generated pitch or job requirement cannot verify itself.
  return affirmativeSources(params.resume).split(/\n|[.!?] /).some(line =>
    !/\b(?:not|never|no|nao|sem|aspiring|want|report|reports|reported|under|with|our)\b/.test(fold(line)) &&
    /\b(?:tech(?:nical)? lead|team lead(?:er)?|lead (?:developer|engineer)|engineering manager|lider tecnico|lider de equipe)\b/.test(fold(line)));
}
export function technicalSections(q) {
  const topic = fold(q);
  if (/\b(?:moderniz\w*|legacy|legad[oa]s?)\b/.test(topic)) return ['modernization','reliability','boundaries'];
  if (/\b(?:outages?|production (?:issues?|incidents?|failures?)|incidente em producao|jobs?|duplicate processing|processamento duplicado|stored procedures?)\b/.test(topic))
    return ['reliability','boundaries','modernization'];
  return [];
}
export function profileSections(params, prepared) {
  const intro = introduction(params.question);
  const personal = profileQuestion(params.question);
  const topics = technicalSections(params.question);
  if (!personal && !prepared.resume && !topics.length) return [];
  const lines = params.resume.split(/\n+/).map(s => s.trim()).filter(Boolean);
  const sections = [];
  let section = 'profile';
  for (const line of lines) {
    const s = fold(line).replace(/^#+\s*/, '');
    if (/^(?:(?:professional|career) )?(?:summary|profile|overview|resumo|perfil)\b/.test(s)) section = 'summary';
    else if (/^(?:current|atual|present|cargo atual)\b/.test(s)) section = 'current';
    else if (/^(?:skills|stack|technical skills|competencias|habilidades)\b/.test(s)) section = 'skills';
    else if (/^(?:legacy modernization|modernization|modernizacao)/.test(s)) section = 'modernization';
    else if (/^(?:change control|reliability|confiabilidade)/.test(s)) section = 'reliability';
    else if (/^angular &/.test(s)) section = 'history';
    else if (/^collaboration/.test(s)) section = 'collaboration';
    else if (/^(?:honest boundaries|boundaries|limites)/.test(s)) section = 'boundaries';
    else if (/^(?:education|formacao|contact|contato|references|languages|idiomas|personal details)\b/.test(s)) section = 'skip';
    else if (/^(?:experience|professional experience|experiencia)\b/.test(s) || /\b(?:19|20)\d\d\s*[-–]/.test(s)) section = 'experience';
    if (section === 'skip' || /^(?:ai tools|personal projects|ferramentas de ia|projetos pessoais)(?: (?:pt|en))?:/i.test(s)) continue;
    const text = intro && !backgroundJobs(params.question) ? line.replace(/\bHangfire(?: background)?(?: jobs?)?,?\s*/gi, '') : line;
    sections.push({ section, text });
  }
  const matched = prepared.resume.split(/\n+/).filter(Boolean).map(text => ({
    section: sections.find(part => part.text.includes(text))?.section ?? 'matched', text
  }));
  if (topics.length && !intro && !careerScope(params.question)) {
    const orderedTopics = leadershipQuestion(params.question) && topics.includes('modernization')
      ? ['current', 'modernization', 'boundaries']
      : topics;
    const selected = orderedTopics.flatMap(section => sections.filter(p=>p.section===section));
    if (selected.length) return selected;
  }
  if (!personal) return matched;
  if (/\b(?:banking|financial industry|bancario|financeiro)\b/.test(fold(params.question))) {
    const finance = sections.filter(p => /\b(?:banking|financial|fixed.income|bancari[oa]|financeir[oa]|renda fixa)\b/.test(fold(p.text)));
    if (finance.length) return finance;
  }
  const scope = careerScope(params.question);
  if (scope) {
    const relevant = careerSections(scope, params.question, sections);
    if (relevant.length || beforeRole.test(fold(params.question))) return relevant;
  }
  const priority = ['summary','profile','current','skills','experience'];
  sections.sort((a,b) => priority.indexOf(a.section) - priority.indexOf(b.section));
  const result = sections.filter(x => ['summary','profile','current'].includes(x.section)).map(x => ({ ...x }));
  if (!intro && prepared.resume) {
    // Leave room for evidence about a specific technology, including explicit gaps.
    const specific = /\b(?:have you|experience with|experiencia com|voce ja)\b/.test(fold(params.question));
    if (specific) {
      for (const part of result) if (part.section === 'current') part.text = part.text.slice(0, 210).replace(/\s+\S*$/, '');
    }
    for (const part of matched) {
      if (result.some(existing => existing.text.includes(part.text) || part.text.startsWith(existing.text))) continue;
      result.push(part);
    }
  }
  if (!result.length || result.map(x => x.text).join(' ').length < 240)
    result.push(...sections.filter(x => ['skills','experience'].includes(x.section)).slice(0, 2));
  if (!intro && /legacy|legad[oa]|moderniz/i.test(params.question)) {
    const relevant = sections.filter(p => p.section === 'modernization' ||
      (p.section === 'experience' && /legacy|legad[oa]|\.net framework|moderniz/i.test(p.text)));
    if (relevant.length) return [...relevant, ...result];
  }
  return result;
}
