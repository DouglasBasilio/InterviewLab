import { candidateText, candidatePattern } from './private-data.mjs';
import { CV_PROFILE } from './private-data.mjs';
import { COMPANY_ALIASES, CURRENT_COMPANY, CURRENT_PROJECT_FACT_LABELS, CURRENT_PROJECT_SECTIONS } from './private-data.mjs';
import { log } from './log.mjs';

const escapeRe = text => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const companies = Object.entries(COMPANY_ALIASES).map(([id, { label, aliases }]) => ({
  id, label, pattern: new RegExp(`\\b(?:${aliases.map(escapeRe).join('|')})\\b`, 'i')
}));
const sections = new Set(CURRENT_PROJECT_SECTIONS);

/** Empresas citadas na pergunta (ids de CV_PROFILE.experiences). */
export const namedCompanies = text => companies.filter(company => company.pattern.test(String(text || ''))).map(company => company.id);

const INCIDENT = /\b(?:incidents?|issues?|bugs?|outages?|problems?|challenges?|challenging|difficult|hard|failures?|mistakes?|production|conflicts?|crisis|troubleshoot\w*)\b/i;
const DETAIL = /\b(?:stor(?:y|ies)|features?|built|develop(?:ed)?|implemented|achievements?|accomplish\w*|results?|ownership|contribut\w*|decisions?|tested|testing|quality|lessons?|proud|a time|an example|worked on|responsib\w*|experience|what did you do)\b/i;
const PERSONAL = /\b(?:you|your)\b|^\s*(?:describe|tell me|give me|share)\b/i;

/** Pergunta que pede um fato específico (incidente, funcionalidade, resultado) sobre o trabalho em uma empresa. */
export function asksCompanyDetail(question) {
  return PERSONAL.test(question) && (INCIDENT.test(question) || DETAIL.test(question));
}

// Parágrafo do projeto atual que não cita a empresa: cabeçalho conhecido ou rótulo de data/local/perform-facts.md.
const isCurrentProjectParagraph = paragraph => {
  const first = paragraph.trim().split(/\r?\n/, 1)[0].trim();
  return sections.has(first) || CURRENT_PROJECT_FACT_LABELS.test(first);
};

/**
 * Remove, para a empresa perguntada, parágrafos que citam outra empresa (sem citar esta) e, para uma empresa
 * anterior, o material do projeto atual. Nunca altera os registros; só reduz o que segue ao modelo.
 */
export function scopeText(text, companyId) {
  if (!text) return { text: '', removed: 0 };
  const own = companies.find(company => company.id === companyId);
  const others = companies.filter(company => company.id !== companyId);
  let removed = 0;
  const kept = String(text).split(/\n{2,}/).filter(paragraph => {
    const foreign = !own.pattern.test(paragraph) && (others.some(company => company.pattern.test(paragraph)) ||
      (companyId !== CURRENT_COMPANY && isCurrentProjectParagraph(paragraph)));
    if (foreign) removed++;
    return !foreign;
  });
  return { text: kept.join('\n\n'), removed };
}

const PREVIOUS_JOB_REF = /\b(?:at|in|during|from)\s+(?:your|the)\s+(?:last|previous|former|prior)\s+(?:job|role|position|company|employer)\b/i;
const DATED_ENTRY_RE = /\b(?:19|20)\d{2}\s*(?:-|–|—|to)\s*(?:(?:19|20)\d{2}|present|current)\b/i;
const CURRENT_RANGE_RE = /\b(?:19|20)\d{2}\s*(?:-|–|—|to)\s*(?:present|current)\b/i;

function extractEmployerTitle(paragraph) {
  const first = String(paragraph || '').trim().split(/\r?\n/, 1)[0];
  const beforeDate = first.split(/\s*(?:\(|\||—|–|\b(?:19|20)\d{2}\b)/, 1)[0].trim();
  return beforeDate.length >= 3 && beforeDate.length <= 60 ? beforeDate : '';
}

function scopePreviousEmployerFromResume(resume, playbook) {
  const paras = String(resume || '').split(/\n{2,}/);
  const datedIdx = [];
  for (let i = 0; i < paras.length; i++) {
    if (DATED_ENTRY_RE.test(paras[i])) datedIdx.push(i);
  }
  if (datedIdx.length < 2) return null;
  const firstIdx = datedIdx[0];
  const prevIdx = datedIdx[1];
  if (!CURRENT_RANGE_RE.test(paras[firstIdx]) || CURRENT_RANGE_RE.test(paras[prevIdx])) return null;
  const currentName = extractEmployerTitle(paras[firstIdx]);
  const prevName = extractEmployerTitle(paras[prevIdx]);
  const scopedResume = paras.filter((_, idx) => !datedIdx.includes(idx) || idx === prevIdx).join('\n\n').trim();
  if (!scopedResume) return null;
  let scopedPlaybook = String(playbook || '');
  if (scopedPlaybook && currentName) {
    const curRe = new RegExp(`\\b${escapeRe(currentName)}\\b`, 'i');
    const prevRe = prevName ? new RegExp(`\\b${escapeRe(prevName)}\\b`, 'i') : null;
    scopedPlaybook = scopedPlaybook.split(/\n{2,}/).filter(p => !(curRe.test(p) && (!prevRe || !prevRe.test(p)))).join('\n\n');
  }
  return { resume: scopedResume, playbook: scopedPlaybook };
}

/** Pergunta de entrevista sobre uma única empresa (ou emprego anterior): o prompt recebe apenas material dessa empresa. */
export function scopeParams(params, { allowPrivateAliases = true } = {}) {
  if (params.mode === 'meeting') return params;
  const named = allowPrivateAliases ? namedCompanies(params.question) : [];
  if (named.length === 1) {
    const playbook = scopeText(params.playbook, named[0]), resume = scopeText(params.resume, named[0]);
    diagnose({ stage: 'scope', company: named[0], removedPlaybook: playbook.removed, removedResume: resume.removed });
    return { ...params, playbook: playbook.text, resume: resume.text };
  }
  if (named.length === 0 && PREVIOUS_JOB_REF.test(params.question)) {
    const prevExp = allowPrivateAliases
      ? (CV_PROFILE?.experiences || []).find(exp => exp.id && exp.id !== CURRENT_COMPANY && companies.some(c => c.id === exp.id))
      : null;
    if (prevExp) {
      const own = companies.find(c => c.id === prevExp.id);
      if (own && own.pattern.test(`${params.resume}\n${params.playbook}`)) {
        const playbook = scopeText(params.playbook, prevExp.id), resume = scopeText(params.resume, prevExp.id);
        diagnose({ stage: 'scope', company: prevExp.id, strategy: 'previous-job-profile', removedPlaybook: playbook.removed, removedResume: resume.removed });
        return { ...params, playbook: playbook.text, resume: resume.text };
      }
    }
    const datedScoped = scopePreviousEmployerFromResume(params.resume, params.playbook);
    if (datedScoped) {
      diagnose({ stage: 'scope', strategy: 'previous-job-resume-dates' });
      return { ...params, resume: datedScoped.resume, playbook: datedScoped.playbook };
    }
  }
  return params;
}

const sentence = text => {
  const clean = text.trim().replace(/\.$/, '');
  return /^[A-Z][a-z]+ed\b/.test(clean) ? `I ${clean[0].toLowerCase()}${clean.slice(1)}.` : `${clean}.`;
};
const words = text => new Set(String(text).toLowerCase().match(/[a-z0-9#+]{4,}/g) || []);

/**
 * Pergunta de detalhe sobre uma empresa anterior: responde só com o registro estruturado dessa empresa, sem chamar o modelo.
 * Nenhum incidente, funcionalidade ou resultado é criado; a lacuna é declarada.
 */
export function companyScopedReply({ question, mode, language }) {
  if (mode === 'meeting' || language !== 'en') return null;
  const named = namedCompanies(question);
  if (named.length !== 1 || named[0] === CURRENT_COMPANY || !asksCompanyDetail(question)) return null;
  const record = CV_PROFILE.experiences.find(item => item.id === named[0]);
  if (!record) return null;
  const label = COMPANY_ALIASES[named[0]].label;
  const asked = words(question);
  const bullets = record.bullets
    .map((bullet, index) => ({ bullet, index, score: [...words(`${bullet.text} ${(bullet.tags || []).join(' ')}`)].filter(word => asked.has(word)).length }))
    .sort((a, b) => b.score - a.score || a.index - b.index).slice(0, 3).sort((a, b) => a.index - b.index);
  const incident = INCIDENT.test(question);
  const spoken = [`At ${label}, I worked as a ${record.role}.`, ...bullets.map(item => sentence(item.bullet.text))];
  const note = incident
    ? candidateText("company-scope-t1", [label])
    : candidateText("company-scope-t2", [label]);
  return {
    answer: incident ? candidateText("company-scope-t3", [note,spoken.join(' ')]) : spoken.join(' '),
    source: incident ? 'needs-source' : 'prepared', intent: 'company_experience', strategy: 'company-scoped-facts',
    company: named[0], records: [record.id], kind: 'personal', allowDeepen: false, latencyMs: 1, provenance: 'Registro estruturado do CV'
  };
}

const CURRENT_ONLY = /\b(?:403|secondary assignments?|multiple[- ]assignments?|direct manager|managers? rating|rater|hangfire|masstransit|feature flags?)\b/i;
const COMPLETED_REMOVAL = /\b(?:deprecated|decommissioned|retired|removed|eliminated|shut down)\b[^.]{0,60}\bendpoints?\b|\bendpoints?\b[^.]{0,40}\b(?:were|was|been)\s+(?:deprecated|decommissioned|retired|removed)\b/i;

/** Alegações sem sustentação no registro da empresa perguntada; vão para o aviso "detalhes sem fonte". */
export function unsupportedClaims(answer, question) {
  const named = namedCompanies(question);
  const flags = [];
  if (named.length === 1 && named[0] !== CURRENT_COMPANY && CURRENT_ONLY.test(answer) && !CURRENT_ONLY.test(question)) flags.push(candidateText("company-scope-s4"));
  if (COMPLETED_REMOVAL.test(answer)) flags.push(candidateText("company-scope-s5"));
  return flags;
}

/** Diagnóstico opcional (INTERVIEW_LAB_DIAG=1). Registra ids e estratégia, nunca a transcrição nem texto do candidato. */
export function diagnose(event) {
  if (process.env.INTERVIEW_LAB_DIAG === '1') log('Attribution', JSON.stringify(event));
}
