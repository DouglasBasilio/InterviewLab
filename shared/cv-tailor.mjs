import { renderPresentation } from './presentation.mjs';
import {
  analyzeOpportunity,
  buildApprovedEvidenceInventory,
  canonical,
  createCanonicalText,
  matchCandidateEvidence,
  requirementInPadded,
  tokens,
} from './cv-analyzer.mjs';
import { validateCvDraft } from './cv-validator.mjs';

export { canonical, tokens };

const ROLE_CATEGORY_PREFERENCE = {
  principal_staff: ['ai_engineering', 'architecture', 'distributed_systems', 'backend', 'leadership', 'databases', 'testing_devops', 'testing_quality', 'devops', 'engineering_practices', 'frontend'],
  architect: ['architecture', 'distributed_systems', 'backend', 'databases', 'cloud_infra', 'devops', 'testing_quality', 'leadership', 'ai_engineering'],
  tech_lead: ['leadership', 'architecture', 'backend', 'distributed_systems', 'ai_engineering', 'engineering_practices', 'testing_quality', 'databases', 'devops'],
  ai_engineering: ['ai_engineering', 'backend', 'architecture', 'testing_quality', 'devops', 'databases', 'cloud_infra'],
  fullstack: ['frontend', 'backend', 'databases', 'testing_quality', 'devops', 'architecture'],
  backend: ['backend', 'distributed_systems', 'architecture', 'databases', 'testing_quality', 'devops', 'cloud_infra', 'ai_engineering'],
  cloud_devops: ['cloud_infra', 'devops', 'distributed_systems', 'backend', 'databases', 'testing_quality'],
  legacy_modernization: ['domain', 'architecture', 'backend', 'databases', 'engineering_practices', 'testing_quality'],
  quality_engineering: ['testing_quality', 'devops', 'backend', 'engineering_practices', 'databases'],
  general_non_se: ['domain', 'leadership', 'databases', 'general'],
  general: ['backend', 'architecture', 'databases', 'frontend', 'testing_quality', 'devops'],
};

const ATOMIC_LABELS = {
  'c#': { en: 'C#', pt: 'C#' },
  '.net': { en: '.NET', pt: '.NET' },
  'asp.net core': { en: 'ASP.NET Core', pt: 'ASP.NET Core' },
  'rest api': { en: 'REST APIs', pt: 'APIs REST' },
  'python': { en: 'Python', pt: 'Python' },
  'fastapi': { en: 'FastAPI', pt: 'FastAPI' },
  'sql server': { en: 'SQL Server', pt: 'SQL Server' },
  'oracle': { en: 'Oracle', pt: 'Oracle' },
  't-sql': { en: 'T-SQL', pt: 'T-SQL' },
  'stored procedures': { en: 'stored procedures', pt: 'procedimentos armazenados' },
  'postgresql': { en: 'PostgreSQL', pt: 'PostgreSQL' },
  'entity framework': { en: 'Entity Framework', pt: 'Entity Framework' },
  'dapper': { en: 'Dapper', pt: 'Dapper' },
  'redis': { en: 'Redis', pt: 'Redis' },
  'clean architecture': { en: 'Clean Architecture', pt: 'Arquitetura Limpa' },
  'ddd': { en: 'DDD', pt: 'DDD' },
  'solid': { en: 'SOLID principles', pt: 'princípios SOLID' },
  'design patterns': { en: 'design patterns', pt: 'padrões de projeto' },
  'object-oriented design': { en: 'object-oriented design', pt: 'design orientado a objetos' },
  'distributed systems': { en: 'distributed systems', pt: 'sistemas distribuídos' },
  'microservices': { en: 'microservices', pt: 'microsserviços' },
  'rabbitmq': { en: 'RabbitMQ', pt: 'RabbitMQ' },
  'masstransit': { en: 'MassTransit', pt: 'MassTransit' },
  'kafka': { en: 'Kafka', pt: 'Kafka' },
  'angular': { en: 'Angular', pt: 'Angular' },
  'typescript': { en: 'TypeScript', pt: 'TypeScript' },
  'rxjs': { en: 'RxJS', pt: 'RxJS' },
  'react': { en: 'React', pt: 'React' },
  'javascript': { en: 'JavaScript', pt: 'JavaScript' },
  'html': { en: 'HTML', pt: 'HTML' },
  'css': { en: 'CSS', pt: 'CSS' },
  'xunit': { en: 'xUnit', pt: 'xUnit' },
  'unit testing': { en: 'automated testing', pt: 'testes automatizados' },
  'integration testing': { en: 'integration testing', pt: 'testes de integração' },
  'refactoring': { en: 'refactoring', pt: 'refatoração' },
  'ci/cd': { en: 'CI/CD', pt: 'CI/CD' },
  'azure devops': { en: 'Azure DevOps', pt: 'Azure DevOps' },
  'docker': { en: 'Docker', pt: 'Docker' },
  'aws': { en: 'AWS', pt: 'AWS' },
  'kubernetes': { en: 'Kubernetes', pt: 'Kubernetes' },
  'terraform': { en: 'Terraform', pt: 'Terraform' },
  'observability': { en: 'observability', pt: 'observabilidade' },
  'grafana': { en: 'Grafana', pt: 'Grafana' },
  'ai-assisted development': { en: 'AI-assisted software engineering', pt: 'engenharia de software assistida por IA' },
  'llm': { en: 'LLM integrations', pt: 'integrações com LLMs' },
  'rag': { en: 'RAG architectures', pt: 'arquiteturas RAG' },
  'prompt engineering': { en: 'prompt engineering', pt: 'engenharia de prompts' },
  'mentoring': { en: 'developer mentoring', pt: 'mentoria técnica' },
  'code review': { en: 'code reviews', pt: 'revisão de código' },
  'technical documentation': { en: 'technical documentation', pt: 'documentação técnica' },
  'architecture diagrams': { en: 'architecture diagrams', pt: 'diagramas de arquitetura' },
  'troubleshooting': { en: 'troubleshooting', pt: 'diagnóstico e resolução de incidentes' },
  'legacy modernization': { en: 'legacy modernization', pt: 'modernização de legados' },
  'visual basic 6': { en: 'Visual Basic 6', pt: 'Visual Basic 6' },
  'erp': { en: 'ERP systems', pt: 'sistemas ERP' },
  'financial analysis': { en: 'financial analysis', pt: 'análise financeira' },
  'budgeting': { en: 'budgeting', pt: 'orçamento' },
  'forecasting': { en: 'forecasting', pt: 'previsão financeira' },
  'ifrs reporting': { en: 'IFRS reporting', pt: 'relatórios IFRS' },
  'audit readiness': { en: 'audit readiness', pt: 'conformidade de auditoria' },
  'power bi': { en: 'Power BI', pt: 'Power BI' },
  'stakeholder management': { en: 'stakeholder management', pt: 'gestão de stakeholders' },
};

function priorityWeight(priority) {
  if (priority === 'high') return 11;
  if (priority === 'medium') return 5;
  return 2;
}

function scoreTextAgainstOpportunity(text, opportunity, jobTokens, tuning = {}) {
  const padded = createCanonicalText(text).padded;
  let score = 0;
  const priorityKeys = new Set(tuning.priorityKeys || []);
  for (const req of opportunity.requirements || []) {
    if (!requirementInPadded(padded, req, true)) continue;
    const categoryBoost = req.category === 'ai_engineering' ? 8 : req.category === 'architecture' || req.category === 'distributed_systems' ? 4 : 0;
    score += priorityWeight(req.priority) + categoryBoost + (priorityKeys.has(req.key) ? 6 : 0);
  }
  for (const token of tokens(text)) {
    if (jobTokens.has(token)) score += 0.25;
  }
  return score;
}

function sourceForExperience(experience, rules = {}) {
  if (experience.source) return experience.source;
  if (rules.sourceLabels?.[experience.id]) return rules.sourceLabels[experience.id];
  return 'Authored CV and LinkedIn profile';
}

export function analyzeRequirements(profile, job = '', { now = new Date() } = {}) {
  const tuning = profile?.tuning || {};
  const opportunity = analyzeOpportunity(job, { tuning });
  const matched = matchCandidateEvidence(profile, opportunity, { now });
  const items = matched.items.map(item => ({
    ...item,
    priority: item.legacyPriority,
    strategicPriority: item.priority,
    status: item.legacyStatus,
  }));
  return {
    items,
    conflicts: matched.conflicts,
    tenure: matched.tenure,
    rejectedSources: matched.rejectedSources,
    opportunity,
  };
}

export function knownSkills(profile) {
  const all = new Set();
  for (const group of profile.skillGroups || []) {
    for (const skill of group.skills || []) all.add(canonical(skill.replace(/\s*\([^)]*\)\s*/g, '')));
  }
  for (const exp of profile.experiences || []) {
    for (const item of [...(exp.tech || []), ...(exp.bullets || []).flatMap(b => b.tags || [])]) all.add(canonical(item));
  }
  return all;
}

export function analyzeKeywords(profile, job = '', options = {}) {
  const analysis = options._precomputedAnalysis || analyzeRequirements(profile, job, options);
  return {
    requested: analysis.items.map(item => item.key),
    matched: analysis.items.filter(item => item.status === 'professional' && item.constraintStatus !== 'unverified').map(item => item.key),
    unsupported: analysis.items.filter(item => item.status !== 'professional' || item.constraintStatus === 'unverified').map(item => item.key),
    evidence: analysis.items,
    conflicts: analysis.conflicts,
  };
}

function verifiedProfessionalItems(evidenceItems) {
  return evidenceItems.filter(
    item => item.evidenceLevel === 'production_professional' && (item.evidenceState === 'direct' || (item.evidenceState === 'partial' && item.constraintStatus === 'unverified'))
  );
}

function resolveBaseHeadlineTitle(profile, opportunity, verified) {
  const defaultTitle = String(profile.identity?.defaultTitle || '').trim();
  if (!defaultTitle) return '';
  const oppKeys = new Set((opportunity.requirements || []).map(r => r.key));
  const defaultIsFullStack = /\bfull[\s-]*stack\b|\bangular\b|\breact\b|\bvue\b|\bfrontend\b/i.test(defaultTitle);
  const oppWantsFrontend = opportunity.roleFamily === 'fullstack' || oppKeys.has('angular') || oppKeys.has('react') || oppKeys.has('vue') || oppKeys.has('frontend');

  if (defaultIsFullStack && !oppWantsFrontend && verified.length > 0) {
    const verifiedRole = (profile.experiences || [])
      .filter(exp => !exp.historical && typeof exp.role === 'string' && exp.role.trim())
      .map(exp => exp.role.trim())
      .find(role => !/\bfull[\s-]*stack\b|\bfrontend\b/i.test(role));
    if (verifiedRole) return verifiedRole;
  }
  return defaultTitle;
}

/**
 * Builds an opportunity-aligned factual headline strictly from verified competencies (F01, N02).
 * Never derives Cloud & Platform from Docker alone, nor Full-Stack/Distributed/AI without real support.
 */
function buildFactualHeadline(profile, opportunity, evidenceItems, evidenceInventory, requestedTitle = '') {
  const manual = String(requestedTitle || '').trim();
  if (manual) return manual.slice(0, 100);

  const defaultTitle = String(profile.identity?.defaultTitle || '').trim();
  const jobClean = opportunity.sanitizedJob.trim();
  if (!jobClean || !defaultTitle) return defaultTitle;

  if (profile.privacyRules?.titles) {
    const value = canonical(jobClean);
    if (value.includes('backend') && (value.includes('.net') || value.includes('c#'))) return profile.privacyRules.titles.title1;
    if (value.includes('full stack')) return profile.privacyRules.titles.title2;
    if (value.includes('desenvolvedor') && value.includes('.net')) return profile.privacyRules.titles.title3;
    if (value.includes('engenheiro de software') && value.includes('.net')) return profile.privacyRules.titles.title4;
    if (value.includes('software engineer') || value.includes('developer') || opportunity.roleFamily === 'principal_staff') {
      return profile.privacyRules.titles.title5 || defaultTitle;
    }
  }

  const verified = verifiedProfessionalItems(evidenceItems);
  if (!verified.length) return defaultTitle;

  const baseTitle = resolveBaseHeadlineTitle(profile, opportunity, verified);

  const verifiedKeys = new Set([
    ...verified.map(i => i.key),
    ...(evidenceInventory || []).filter(e => e.kind === 'professional_competency').map(e => e.key),
  ]);
  const oppVerifiedKeys = new Set(verified.map(i => i.key));
  const hasAny = keys => keys.some(k => oppVerifiedKeys.has(k));

  const lang = opportunity.language === 'pt' ? 'pt' : 'en';
  const baseIsEnglish = /\b(engineer|developer|architect|analyst|manager|lead|technician|specialist)\b/i.test(baseTitle);
  const usePtLabels = lang === 'pt' && !baseIsEnglish;

  const pillars = [];
  const pushPillar = (enLabel, ptLabel) => {
    const label = usePtLabels ? ptLabel : enLabel;
    if (label && !pillars.includes(label) && !canonical(baseTitle).includes(canonical(label))) {
      pillars.push(label);
    }
  };

  const hasBackend = hasAny(['c#', '.net', 'asp.net core', 'rest api', 'backend', 'python', 'fastapi', 'java', 'node', 'golang']);
  const hasFrontend = hasAny(['angular', 'react', 'vue', 'typescript', 'javascript', 'frontend']);
  const hasArchitecture = hasAny(['clean architecture', 'system architecture', 'solid', 'design patterns', 'ddd', 'object-oriented design']) || verifiedKeys.has('clean architecture') || verifiedKeys.has('ddd');
  const hasDistributed = hasAny(['distributed systems', 'microservices', 'rabbitmq', 'masstransit', 'kafka']);
  const hasAi = hasAny(['ai-assisted development', 'llm', 'rag', 'prompt engineering', 'machine learning']);
  const hasLegacy = hasAny(['legacy modernization', 'visual basic 6']);
  // N02: Containerization (Docker) alone MUST NOT claim "Cloud & Platform" specialization!
  const hasCloudPlatform = hasAny(['aws', 'azure', 'gcp', 'kubernetes', 'terraform']);
  const hasQuality = hasAny(['xunit', 'unit testing', 'integration testing', 'automated test frameworks', 'playwright', 'cypress']);
  const hasMentoring = hasAny(['mentoring', 'code review', 'technical documentation']);

  if (opportunity.roleFamily === 'fullstack' && hasBackend && hasFrontend) {
    pushPillar('Full-Stack', 'Full-Stack');
  } else if (opportunity.roleFamily === 'legacy_modernization' && hasLegacy) {
    pushPillar('Legacy Modernization', 'Modernização de Legados');
  } else if (opportunity.roleFamily === 'ai_engineering' && hasAi) {
    pushPillar('AI-Assisted Engineering', 'Engenharia Assistida por IA');
  } else if (opportunity.roleFamily === 'cloud_devops' && hasCloudPlatform) {
    pushPillar('Cloud & Platform', 'Cloud e Plataforma');
  } else if (opportunity.roleFamily === 'quality_engineering' && hasQuality) {
    pushPillar('Automated Testing', 'Testes Automatizados');
  } else if (opportunity.roleFamily === 'general_non_se') {
    const topDomain = verified.filter(i => i.category === 'domain').slice(0, 2).map(i => i.label);
    if (topDomain.length) pushPillar(topDomain.join(' & '), topDomain.join(' e '));
  } else {
    if (hasArchitecture && (opportunity.roleFamily === 'principal_staff' || opportunity.roleFamily === 'architect' || opportunity.roleFamily === 'tech_lead')) {
      pushPillar('Architecture', 'Arquitetura');
    }
    if (hasDistributed && ['principal_staff', 'architect', 'backend'].includes(opportunity.roleFamily)) {
      pushPillar('Distributed Systems', 'Sistemas Distribuídos');
    }
    if (hasAi && ['principal_staff', 'ai_engineering', 'architect', 'tech_lead'].includes(opportunity.roleFamily)) {
      pushPillar('AI-Assisted Engineering', 'Engenharia Assistida por IA');
    }
    if (!pillars.length && hasMentoring && opportunity.roleFamily === 'tech_lead') {
      pushPillar('Technical Mentoring', 'Mentoria Técnica');
    }
  }

  if (!pillars.length) {
    const topTech = verified
      .filter(i => ['backend', 'frontend', 'databases', 'cloud_infra', 'ai_engineering', 'domain'].includes(i.category) && i.key !== 'backend' && i.key !== 'frontend')
      .slice(0, 2)
      .map(i => i.label);
    if (topTech.length) {
      pushPillar(topTech.join(' & '), topTech.join(' & '));
    }
  }

  if (!pillars.length) return baseTitle;
  const focus = pillars.slice(0, 2).join(' · ');
  const combined = `${baseTitle} — ${focus}`;
  return combined.length <= 100 ? combined : baseTitle;
}

function joinList(items, lang = 'en') {
  if (!items.length) return '';
  if (items.length === 1) return items[0];
  const conj = lang === 'pt' ? ' e ' : ' and ';
  if (items.length === 2) return `${items[0]}${conj}${items[1]}`;
  return `${items.slice(0, -1).join(', ')}${lang === 'pt' ? ' e ' : ', and '}${items[items.length - 1]}`;
}

function resolveSummaryIdentity(profile, headline, lang) {
  const cleanHeadline = String(headline || '').trim();
  if (cleanHeadline) {
    // Use the base role portion of the positioned headline so headline and summary stay consistent!
    const basePart = cleanHeadline.split(/\s+[—–]\s+/)[0].trim();
    if (basePart) return basePart;
  }
  return String(profile?.identity?.defaultTitle || (lang === 'pt' ? 'Engenheiro de Software' : 'Software Engineer')).trim();
}

function labelForEvidence(item, lang) {
  return ATOMIC_LABELS[item.key]?.[lang] || item.label;
}

/**
 * Deterministically composes a natural, recruiter-facing Professional Summary strictly from
 * approved evidence inventory items. Used identically by deterministic generation, AI-constrained
 * selection, and safe fallback (N01, Sections 13-14, 19). Zero internal validation jargon!
 */
export function composeStrategicSummary({
  profile,
  opportunity,
  evidenceInventory = [],
  evidenceMatches = { items: [] },
  headline = '',
  selectedIds = null,
  emphasisOrder = null,
  includeEducation = true,
  includeProjects = true,
  tuning = {},
}) {
  const jobClean = opportunity?.sanitizedJob?.trim() || '';
  const experiences = profile?.experiences || [];
  if (!jobClean || !experiences.length) {
    return profile?.professionalSummary || 'No professional summary provided.';
  }

  const presentation = profile?.presentation;
  const professionalKeys = new Set(verifiedProfessionalItems(evidenceMatches.items || []).map(item => item.key));

  // Preserve specialized legacy QA/ERP presentation templates only when explicitly applicable.
  if (presentation?.text && !selectedIds) {
    if (opportunity.qualityFocused && ['unit testing', 'integration testing', 'xunit'].some(key => professionalKeys.has(key))) {
      const api = professionalKeys.has('rest api') ? ' Works across REST APIs and application integrations.' : '';
      const sql = professionalKeys.has('sql server') ? renderPresentation(presentation, 'cv-tailor-s1') : '';
      const delivery = professionalKeys.has('ci/cd') ? renderPresentation(presentation, 'cv-tailor-s2') : '';
      const rendered = headline + renderPresentation(presentation, 'cv-tailor-s3') + api + sql + delivery;
      if (rendered.trim()) return rendered.trim();
    }
    if ((tuning.summaryErpKeys || []).some(key => professionalKeys.has(key))) {
      const rendered = renderPresentation(presentation, 'cv-tailor-t4', [headline]);
      if (rendered.trim()) return rendered.trim();
    }
    const legacyFocused = (evidenceMatches.items || []).some(item => (tuning.summaryLegacyKeys || []).includes(item.key));
    if (legacyFocused) {
      const rendered = renderPresentation(presentation, 'cv-tailor-t5', [headline]);
      if (rendered.trim()) return rendered.trim();
    }
  }

  // Filter approved inventory to selected IDs when AI-constrained selection is provided,
  // preserving the AI-chosen priority order within buckets so AI can reorder emphasis cleanly.
  let pool = evidenceInventory;
  if (Array.isArray(selectedIds) && selectedIds.length) {
    const orderIndex = new Map(selectedIds.map((id, idx) => [id, idx]));
    pool = evidenceInventory
      .filter(item => orderIndex.has(item.id))
      .sort((a, b) => (orderIndex.get(a.id) ?? 999) - (orderIndex.get(b.id) ?? 999));
  }

  // Require at least one directly opportunity-relevant professional item to adapt summary;
  // otherwise keep candidate's original summary untouched (F01).
  const hasOppMatch = pool.some(item => item.opportunityRelevant && item.scope === 'professional');
  if (!hasOppMatch) {
    return profile?.professionalSummary || `${resolveSummaryIdentity(profile, headline, opportunity.language)} with experience across software delivery.`;
  }

  const lang = opportunity.language === 'pt' ? 'pt' : 'en';
  const roleIdentity = resolveSummaryIdentity(profile, headline, lang);
  const compItems = pool.filter(i => i.kind === 'professional_competency' && !['backend', 'frontend', 'full stack'].includes(i.key));

  const dedupeLabels = list => {
    const out = [];
    const seen = new Set();
    for (const item of list) {
      const lbl = labelForEvidence(item, lang);
      const c = canonical(lbl);
      if (c && !seen.has(c)) {
        seen.add(c);
        out.push(lbl);
      }
    }
    return out;
  };

  // Bucket strictly verified competencies into natural editorial dimensions.
  const backendComps = compItems.filter(i => i.category === 'backend');
  const frontendComps = compItems.filter(i => i.category === 'frontend');
  const backendFocusedRole = ['principal_staff', 'backend', 'architect', 'tech_lead', 'cloud_devops'].includes(opportunity.roleFamily);
  const coreStack = dedupeLabels(
    backendFocusedRole && backendComps.length >= 2 ? backendComps : [...backendComps, ...frontendComps]
  ).slice(0, 4);
  const databases = dedupeLabels(compItems.filter(i => i.category === 'databases' && i.key !== 'relational databases')).slice(0, 3);
  const archDist = dedupeLabels(compItems.filter(i => i.category === 'architecture' || i.category === 'distributed_systems')).slice(0, 5);
  const engineering = dedupeLabels(compItems.filter(i => ['testing_quality', 'devops', 'cloud_infra', 'engineering_practices'].includes(i.category) && !['code review', 'technical documentation', 'troubleshooting'].includes(i.key))).slice(0, 4);
  const collabItems = dedupeLabels(compItems.filter(i => ['mentoring', 'code review', 'technical documentation', 'troubleshooting', 'stakeholder management'].includes(i.key))).slice(0, 4);
  const domainItems = dedupeLabels(compItems.filter(i => i.category === 'domain')).slice(0, 5);

  const aiWorkflow = pool.find(i => i.kind === 'ai_workflow');
  const genericAiComp = compItems.find(i => i.category === 'ai_engineering');
  const internationalCollab = pool.find(i => i.kind === 'collaboration' && i.key === 'international_collaboration');
  const eduItem = includeEducation ? pool.find(i => i.kind === 'education' && i.opportunityRelevant) || pool.find(i => i.kind === 'education') : null;
  const projectItem = includeProjects ? pool.find(i => i.kind === 'project') : null;

  const isNonSe = opportunity.roleFamily === 'general_non_se' && domainItems.length > 0 && !coreStack.length;
  const paragraphs = [];

  if (isNonSe) {
    const allDomain = [...domainItems, ...databases.slice(0, 2), ...collabItems.slice(0, 2)].slice(0, 6);
    paragraphs.push(
      lang === 'pt'
        ? `${roleIdentity} com experiência em ${joinList(allDomain, 'pt')}.`
        : `${roleIdentity} with experience in ${joinList(allDomain, 'en')}.`
    );
  } else {
    // Sparse profile check: keep single concise truthful sentence when few verified dimensions exist.
    const totalVerifiedCount = coreStack.length + databases.length + archDist.length + engineering.length + collabItems.length + domainItems.length + (aiWorkflow || genericAiComp ? 1 : 0);

    if (totalVerifiedCount <= 3 && !aiWorkflow && !internationalCollab && !eduItem && !projectItem) {
      const flat = [...coreStack, ...databases, ...archDist, ...engineering, ...collabItems, ...domainItems];
      if (!flat.length && genericAiComp) flat.push(labelForEvidence(genericAiComp, lang));
      paragraphs.push(
        lang === 'pt'
          ? `${roleIdentity} com experiência em ${joinList(flat, 'pt')}.`
          : `${roleIdentity} with experience in ${joinList(flat, 'en')}.`
      );
    } else {
      // Rich profile: 1-2 natural recruiter-facing paragraphs ordered by role emphasis (or AI emphasisOrder).
      const sentencesP1 = [];
      const openingSkills = [...coreStack, ...databases.slice(0, 2)];
      if (openingSkills.length) {
        sentencesP1.push(
          lang === 'pt'
            ? `${roleIdentity} com experiência no desenvolvimento de aplicações corporativas utilizando ${joinList(openingSkills, 'pt')}.`
            : `${roleIdentity} developing enterprise software using ${joinList(openingSkills, 'en')}.`
        );
      } else if (archDist.length || engineering.length) {
        sentencesP1.push(
          lang === 'pt'
            ? `${roleIdentity} com foco em ${joinList([...archDist, ...engineering].slice(0, 4), 'pt')}.`
            : `${roleIdentity} focused on ${joinList([...archDist, ...engineering].slice(0, 4), 'en')}.`
        );
      } else {
        sentencesP1.push(`${roleIdentity}.`);
      }

      const practiceParts = [...archDist, ...engineering, ...domainItems.slice(0, 2)].filter(
        lbl => !openingSkills.some(o => canonical(o) === canonical(lbl))
      ).slice(0, 6);
      if (practiceParts.length) {
        sentencesP1.push(
          lang === 'pt'
            ? `Experiência prática em ${joinList(practiceParts, 'pt')}.`
            : `Hands-on experience across ${joinList(practiceParts, 'en')}.`
        );
      }

      const sentencesP2 = [];
      if (collabItems.length || internationalCollab) {
        const teamSuffix = internationalCollab
          ? (lang === 'pt' ? ' em equipes internacionais de engenharia' : ' across international engineering teams')
          : '';
        if (collabItems.length) {
          sentencesP2.push(
            lang === 'pt'
              ? `Combina entrega técnica com ${joinList(collabItems, 'pt')}${teamSuffix}.`
              : `Combines hands-on engineering with ${joinList(collabItems, 'en')}${teamSuffix}.`
          );
        } else {
          sentencesP2.push(
            lang === 'pt'
              ? 'Colabora diretamente com equipes internacionais de engenharia.'
              : 'Collaborates directly across international engineering teams.'
          );
        }
      }

      if (aiWorkflow && (aiWorkflow.opportunityRelevant || emphasisOrder?.includes('ai_engineering'))) {
        const toolsText = joinList(aiWorkflow.tools, lang);
        const actsText = aiWorkflow.activities.length ? joinList(aiWorkflow.activities, lang) : '';
        const reviewText = aiWorkflow.hasHumanReview
          ? (lang === 'pt' ? ', com revisão e validação humana' : ', with human review and validation')
          : '';
        sentencesP2.push(
          lang === 'pt'
            ? `Utiliza ${toolsText} para apoiar ${actsText || 'o desenvolvimento de software'}${reviewText}.`
            : `Uses ${toolsText} to support ${actsText ? `software development, ${actsText}` : 'software development'}${reviewText}.`
        );
      } else if (genericAiComp && (genericAiComp.opportunityRelevant || emphasisOrder?.includes('ai_engineering'))) {
        sentencesP2.push(
          lang === 'pt'
            ? `Aplica ${labelForEvidence(genericAiComp, 'pt')} no ciclo de desenvolvimento.`
            : `Applies ${labelForEvidence(genericAiComp, 'en')} across the development lifecycle.`
        );
      }

      if (projectItem) {
        const kindLabel = projectItem.projectType === 'personal'
          ? (lang === 'pt' ? 'projeto pessoal' : 'personal project')
          : (lang === 'pt' ? 'projeto' : 'project');
        sentencesP2.push(
          lang === 'pt'
            ? `Complementa a atuação profissional com o ${kindLabel} ${projectItem.label}.`
            : `Complements professional work with the ${kindLabel} ${projectItem.label}.`
        );
      }

      if (eduItem) {
        sentencesP2.push(
          eduItem.inProgress
            ? (lang === 'pt' ? `Atualmente cursa ${eduItem.label} (em andamento).` : `Currently pursuing ${eduItem.label}.`)
            : (lang === 'pt' ? `Formação em ${eduItem.label}.` : `Academic background in ${eduItem.label}.`)
        );
      }

      // Respect AI-requested emphasis order when AI prioritizes AI/architecture/distributed dimensions.
      const leadDim = emphasisOrder?.[0] || '';
      if (leadDim === 'ai_engineering' && sentencesP2.length && sentencesP1.length) {
        paragraphs.push(`${sentencesP1[0]} ${sentencesP2.join(' ')}`);
        if (sentencesP1.length > 1) paragraphs.push(sentencesP1.slice(1).join(' '));
      } else if ((leadDim === 'architecture' || leadDim === 'distributed') && sentencesP1.length > 1 && sentencesP2.length) {
        paragraphs.push(`${sentencesP1[0]} ${sentencesP1[1]}`);
        paragraphs.push(sentencesP2.join(' '));
      } else {
        paragraphs.push(sentencesP1.join(' '));
        if (sentencesP2.length) paragraphs.push(sentencesP2.join(' '));
      }
    }
  }

  return paragraphs.filter(Boolean).join('\n\n');
}

/**
 * Promotes opportunity-relevant skills verified in professional experience into Core Skills
 * when missing from top-level skillGroups (Section 15), without inventing unsupported skills.
 */
function promoteVerifiedExperienceSkills(groups, evidenceInventory, opportunity) {
  const existingCanonical = new Set(
    groups.flatMap(g => g.skills || []).map(s => canonical(s.replace(/\s*\([^)]*\)\s*/g, '')))
  );
  const cloned = groups.map(g => ({ ...g, skills: [...g.skills] }));

  const findGroup = regex => cloned.find(g => regex.test(g.label));
  const addUnique = (group, label) => {
    if (!group) return;
    const c = canonical(label);
    if (!c || existingCanonical.has(c)) return;
    existingCanonical.add(c);
    group.skills.push(label);
  };

  // Promote verified AI workflow tools (Claude Code, GitHub Copilot) when AI is relevant to the opportunity.
  const aiRelevant = (opportunity.requirements || []).some(r => r.category === 'ai_engineering');
  const aiWorkflow = (evidenceInventory || []).find(e => e.kind === 'ai_workflow');
  if (aiRelevant && aiWorkflow) {
    let aiGroup = findGroup(/ai/i);
    if (!aiGroup) {
      aiGroup = { label: 'AI-Assisted Engineering', skills: [] };
      cloned.push(aiGroup);
    }
    for (const tool of aiWorkflow.tools || []) addUnique(aiGroup, tool);
    addUnique(aiGroup, 'AI-Assisted Development');
  }

  // Promote high-value verified competencies from experiences (e.g., Kafka, Distributed Systems, Refactoring, Mentoring, Documentation).
  const promotable = (evidenceInventory || []).filter(
    e => e.kind === 'professional_competency' && e.scope === 'professional' && (e.opportunityRelevant || ['kafka', 'clean architecture', 'ddd'].includes(e.key))
  );
  for (const item of promotable) {
    if (['backend', 'frontend', 'full stack'].includes(item.key)) continue;
    const c = canonical(item.label);
    if (existingCanonical.has(c) || existingCanonical.has(canonical(item.key))) continue;

    if (item.category === 'distributed_systems' || item.category === 'architecture' || item.category === 'backend') {
      addUnique(findGroup(/backend|architecture|distributed|messaging/i) || cloned[0], item.label);
    } else if (item.category === 'databases') {
      addUnique(findGroup(/database|data|sql/i) || cloned[0], item.label);
    } else if (item.category === 'testing_quality' || item.category === 'engineering_practices') {
      addUnique(findGroup(/test|quality|practice|devops|delivery/i) || cloned[0], item.label);
    } else if (item.category === 'ai_engineering' && aiRelevant) {
      addUnique(findGroup(/ai/i) || cloned[0], item.label);
    }
  }

  return cloned.filter(g => g.skills.length > 0);
}

function orderSkills(profile, opportunity, jobTokens, evidenceInventory, { erpRequested, tuning }) {
  const aiKeys = new Set(['ai-assisted development', 'llm', 'prompt engineering', 'agentic workflows', 'rag', 'ai evaluation', 'machine learning']);
  const aiRequested = opportunity.requirements.some(item => aiKeys.has(item.key));
  const backendRequested = opportunity.requirements.some(item => ['c#', '.net', '.net framework', 'asp.net core', 'asp.net mvc', 'rest api', 'backend', 'microservices'].includes(item.key));
  const orders = tuning.groupOrders || {};
  const preferredLabels = opportunity.qualityFocused
    ? (orders.quality || orders.default || [])
    : backendRequested
      ? (orders.backend || orders.default || [])
      : (orders.default || []);

  const visibleBase = (profile.skillGroups || []).filter(
    group => !group.conditional || (group.conditional === 'erp' && erpRequested) || (group.conditional === 'ai' && aiRequested)
  );
  const enriched = promoteVerifiedExperienceSkills(visibleBase, evidenceInventory, opportunity);
  const categoryOrder = ROLE_CATEGORY_PREFERENCE[opportunity.roleFamily] || ROLE_CATEGORY_PREFERENCE.general;

  return enriched
    .map((group, groupIndex) => {
      const rankedSkills = [...(group.skills || [])]
        .map((skill, skillIndex) => ({
          skill,
          skillIndex,
          score: scoreTextAgainstOpportunity(skill, opportunity, jobTokens, tuning),
        }))
        .sort((a, b) => b.score - a.score || a.skillIndex - b.skillIndex);

      const groupLabelScore = scoreTextAgainstOpportunity(group.label, opportunity, jobTokens, tuning);
      const skillsScore = rankedSkills.reduce((sum, item) => sum + item.score, 0);
      const matchedCategories = new Set();
      const groupPadded = createCanonicalText(`${group.label} ${(group.skills || []).join(' ')}`).padded;
      for (const req of opportunity.requirements) {
        if (requirementInPadded(groupPadded, req, true)) matchedCategories.add(req.category);
      }
      const bestCategoryIdx = matchedCategories.size
        ? Math.min(...[...matchedCategories].map(c => {
          const idx = categoryOrder.indexOf(c);
          return idx === -1 ? 40 : idx;
        }))
        : 40;
      const categoryBonus = Math.max(0, 32 - bestCategoryIdx * 3);
      const isAiGroup = /ai/i.test(group.label);
      const aiPriorityBoost = aiRequested && isAiGroup && ['principal_staff', 'ai_engineering'].includes(opportunity.roleFamily) ? 45 : 0;
      const tuningRank = preferredLabels.indexOf(group.label);
      const totalGroupScore = skillsScore + groupLabelScore * 1.5 + categoryBonus + aiPriorityBoost;

      return {
        label: group.label,
        groupIndex,
        tuningRank: tuningRank < 0 ? 99 : tuningRank,
        isAiBoosted: aiPriorityBoost > 0,
        totalGroupScore,
        skills: rankedSkills.map(item => item.skill),
      };
    })
    .filter(group => group.skills.length > 0)
    .sort((a, b) => {
      // Allow high-priority AI groups to surface near the top even when static tuning.groupOrders exists.
      if (aiRequested && ['principal_staff', 'ai_engineering'].includes(opportunity.roleFamily)) {
        return b.totalGroupScore - a.totalGroupScore || a.groupIndex - b.groupIndex;
      }
      if (preferredLabels.length && a.tuningRank !== b.tuningRank) return a.tuningRank - b.tuningRank;
      return b.totalGroupScore - a.totalGroupScore || a.groupIndex - b.groupIndex;
    })
    .map(({ label, skills }) => ({ label, skills }));
}

function withConfirmedClaims(profile, confirmed) {
  const accepted = new Set(Array.isArray(confirmed) ? confirmed : []);
  const candidates = (profile.confirmationCandidates || []).filter(candidate => accepted.has(candidate.id));
  const experiences = (profile.experiences || []).map(experience => {
    const own = candidates.filter(candidate => candidate.experienceId === experience.id);
    return {
      ...experience,
      tech: [...(experience.tech || []), ...own.flatMap(candidate => candidate.tech || []).filter(name => !(experience.tech || []).includes(name))],
      bullets: [...(experience.bullets || []), ...own.filter(candidate => candidate.bullet).map(candidate => ({ ...candidate.bullet, confirmedId: candidate.id }))],
    };
  });
  const skillGroups = (profile.skillGroups || []).map(group => {
    const added = candidates.map(candidate => candidate.skill).filter(skill => skill?.group === group.label && !(group.skills || []).includes(skill.name)).map(skill => skill.name);
    return added.length ? { ...group, skills: [...group.skills, ...added] } : group;
  });
  return { ...profile, experiences, skillGroups };
}

function selectExperiences(experiences, opportunity, jobTokens, { erpRequested, tuning }, rules = {}) {
  const scored = (experiences || []).map((experience, index) => ({
    experience,
    index,
    score: scoreTextAgainstOpportunity(
      `${experience.role} ${experience.company} ${experience.intro} ${(experience.tech || []).join(' ')} ${(experience.bullets || []).map(b => `${b.text} ${(b.tags || []).join(' ')}`).join(' ')}`,
      opportunity,
      jobTokens,
      tuning
    ),
  }));

  const legacyOrErp = erpRequested || opportunity.roleFamily === 'legacy_modernization';
  const recovered = scored.filter(item => legacyOrErp && item.experience.historical && item.score >= 8);
  const selected = scored.filter(item => !item.experience.historical || recovered.includes(item));

  while (selected.length > 7) {
    const removable = selected.filter(item => item.index > 1 && !item.experience.historical).sort((a, b) => a.score - b.score || b.index - a.index)[0];
    if (!removable) break;
    selected.splice(selected.indexOf(removable), 1);
  }
  selected.sort((a, b) => a.index - b.index);

  return {
    experiences: selected.map(item => item.experience),
    recovered: recovered.map(item => ({
      id: item.experience.id,
      role: item.experience.role,
      company: item.experience.company,
      source: sourceForExperience(item.experience, rules),
      reason: opportunity.roleFamily === 'legacy_modernization'
        ? 'Selected because the opportunity prioritizes legacy modernization and enterprise migration.'
        : 'Selected because the vacancy requests ERP or related enterprise processes.',
    })),
  };
}

function selectBullets(experience, opportunity, jobTokens, index, tuning = {}, rules = {}) {
  const ranges = rules.bulletRanges || {};
  const [minimum, maximum] = ranges[experience.id] || (experience.historical ? [2, 2] : index < 2 ? [4, 5] : [1, 3]);
  const aiRequested = (opportunity.requirements || []).some(r => r.category === 'ai_engineering');

  const ranked = (experience.bullets || [])
    .map((bullet, position) => {
      const textAndTags = `${bullet.text} ${(bullet.tags || []).join(' ')}`;
      const aiBoost = aiRequested && /claude\s+code|github\s+copilot|ai-assisted/i.test(textAndTags) ? 18 : 0;
      return {
        ...bullet,
        position,
        qualityEvidence: opportunity.qualityFocused && (bullet.tags || []).some(tag => ['unit testing', 'integration testing', 'load testing', 'xunit'].includes(tag)),
        score: scoreTextAgainstOpportunity(textAndTags, opportunity, jobTokens, tuning) + aiBoost + (bullet.confirmedId ? 4 : 0),
      };
    })
    .sort((a, b) => Number(b.qualityEvidence) - Number(a.qualityEvidence) || b.score - a.score || a.position - b.position);

  const count = Math.max(minimum, Math.min(maximum, ranked.filter(item => item.score > 0).length || minimum));
  return ranked.slice(0, count).map(({ text, tags, confirmedId }) => ({ text, tags, confirmedId }));
}

function selectProjects(profile, opportunity, jobTokens, tuning = {}) {
  const projects = Array.isArray(profile.projects) ? profile.projects : [];
  if (!projects.length || !opportunity.sanitizedJob.trim()) return [];
  return projects
    .map((project, index) => ({
      project,
      index,
      score: scoreTextAgainstOpportunity(`${project.name} ${project.summary} ${(project.tech || []).join(' ')}`, opportunity, jobTokens, tuning),
    }))
    .filter(item => item.score >= 5)
    .sort((a, b) => b.score - a.score || a.index - b.index)
    .slice(0, 3)
    .map(({ project }) => ({
      id: project.id || '',
      name: project.name,
      type: project.type === 'professional' ? 'professional' : 'personal',
      dates: project.dates || '',
      summary: project.summary || '',
      tech: Array.isArray(project.tech) ? [...project.tech] : [],
      source: project.source || (project.type === 'professional' ? 'Verified Professional Project' : 'Personal Project (non-commercial)'),
    }));
}

export function planContentStrategy(profile, opportunity, evidenceMatches, { targetTitle = '', tuning = {}, jobTokens, now = new Date() } = {}) {
  const tokensSet = jobTokens || tokens(opportunity.sanitizedJob);
  const erpKeys = (opportunity.qualityFocused ? tuning.focusKeys?.quality : tuning.focusKeys?.default) || ['erp', 'visual basic 6', 'legacy modernization', 'protheus'];
  const erpRequested = evidenceMatches.items.some(item => erpKeys.includes(item.key));

  const evidenceInventory = buildApprovedEvidenceInventory(profile, opportunity, evidenceMatches, { now });
  const selectedProjects = selectProjects(profile, opportunity, tokensSet, tuning);
  const title = buildFactualHeadline(profile, opportunity, evidenceMatches.items, evidenceInventory, targetTitle);
  const summary = composeStrategicSummary({
    profile,
    opportunity,
    evidenceInventory,
    evidenceMatches,
    headline: title,
    tuning,
  });
  const skillGroups = orderSkills(profile, opportunity, tokensSet, evidenceInventory, { erpRequested, tuning });
  const selectedExps = selectExperiences(profile.experiences || [], opportunity, tokensSet, { erpRequested, tuning }, profile.privacyRules || {});
  const experiences = selectedExps.experiences.map((exp, index) => ({
    ...exp,
    bullets: selectBullets(exp, opportunity, tokensSet, index, tuning, profile.privacyRules || {}),
  }));

  const promotedStrengths = evidenceInventory
    .filter(e => e.opportunityRelevant && e.scope === 'professional')
    .slice(0, 6)
    .map(e => e.label);

  const changesApplied = [];
  if (title && title !== profile.identity?.defaultTitle) {
    changesApplied.push(`Adapted headline positioning to "${title}" strictly from verified evidence.`);
  }
  if (skillGroups.length && profile.skillGroups?.length && skillGroups[0].label !== profile.skillGroups[0].label) {
    changesApplied.push(`Prioritized "${skillGroups[0].label}" as the leading skill category for this ${opportunity.roleFamily.replace(/_/g, ' ')} opportunity.`);
  }
  if (selectedProjects.length) {
    changesApplied.push(`Included ${selectedProjects.length} relevant verified project(s) with explicit personal/professional classification.`);
  }
  if (selectedExps.recovered.length) {
    changesApplied.push(`Recovered ${selectedExps.recovered.length} relevant historical experience(s).`);
  }
  if (opportunity.sanitizedJob.trim() && summary !== profile.professionalSummary) {
    changesApplied.push(`Composed opportunity-specific summary in ${opportunity.language === 'pt' ? 'Brazilian Portuguese' : 'US English'} strictly from approved candidate evidence.`);
  }

  return {
    roleFamily: opportunity.roleFamily,
    language: opportunity.language,
    title,
    summary,
    skillGroups,
    experiences,
    recoveredExperiences: selectedExps.recovered,
    projects: selectedProjects,
    evidenceInventory,
    promotedStrengths,
    changesApplied,
  };
}

export function buildAlignmentReport(opportunity, evidenceMatches, strategy, validation) {
  const byState = state => evidenceMatches.items.filter(item => item.evidenceState === state);
  return {
    targetRole: opportunity.targetRole || 'Unspecified role',
    roleFamily: opportunity.roleFamily,
    expectedSeniority: opportunity.expectedSeniority,
    language: opportunity.language,
    promptInjectionDetected: opportunity.promptInjectionDetected,
    conflictingJobExpectations: opportunity.conflictingExpectations,
    excludedRequirements: opportunity.excludedRequirements || [],
    alternativeGroups: opportunity.alternativeGroups || [],
    tenure: evidenceMatches.tenure,
    summaryCounts: {
      totalRequirements: evidenceMatches.items.length,
      direct: byState('direct').length,
      transferable: byState('transferable').length,
      partial: byState('partial').length,
      needsConfirmation: byState('needs_confirmation').length,
      conflicting: byState('conflicting').length,
      unsupported: byState('unsupported').filter(i => !i.satisfiedByAlternative).length,
    },
    directlySupported: byState('direct'),
    transferable: byState('transferable'),
    partial: byState('partial'),
    needsConfirmation: byState('needs_confirmation'),
    conflicting: byState('conflicting'),
    gaps: byState('unsupported').filter(i => !i.satisfiedByAlternative),
    strategicChanges: strategy.changesApplied,
    promotedStrengths: strategy.promotedStrengths,
    relevantProjects: strategy.projects.map(p => ({ name: p.name, type: p.type, source: p.source })),
    qualityGate: {
      canExport: validation.canExport,
      blockingCount: validation.blocking.length,
      warningCount: validation.warnings.length,
      strategicWarningCount: (validation.strategicWarnings || []).length,
      gapCount: validation.gaps.length,
      suggestionCount: validation.suggestions.length,
    },
  };
}

export function tailorCv(profile, { job = '', targetTitle = '', confirmed = [], now = new Date() } = {}) {
  const tuning = profile?.tuning || {};
  const cleanJob = String(job ?? '').slice(0, 20000);
  const effective = withConfirmedClaims(profile || { identity: {}, experiences: [], skillGroups: [], education: [] }, confirmed);

  const analysis = analyzeRequirements(effective, cleanJob, { now });
  const opportunity = analysis.opportunity;
  const keywords = analyzeKeywords(effective, cleanJob, { _precomputedAnalysis: analysis });
  const jobTokens = tokens(opportunity.sanitizedJob);

  const strategy = planContentStrategy(effective, opportunity, analysis, { targetTitle, tuning, jobTokens, now });

  const draft = {
    ...effective,
    tuning: undefined,
    identity: { ...(effective.identity || {}), title: strategy.title },
    professionalSummary: strategy.summary,
    skillGroups: strategy.skillGroups,
    experiences: strategy.experiences,
    projects: strategy.projects,
    keywords: { ...keywords, recovered: strategy.recoveredExperiences },
    analysis: {
      items: analysis.items,
      conflicts: analysis.conflicts,
      tenure: analysis.tenure,
      qualityFocused: opportunity.qualityFocused,
      roleFamily: opportunity.roleFamily,
      targetRole: opportunity.targetRole,
      expectedSeniority: opportunity.expectedSeniority,
      language: opportunity.language,
      promptInjectionDetected: opportunity.promptInjectionDetected,
    },
    opportunityAnalysis: {
      language: opportunity.language,
      targetRole: opportunity.targetRole,
      roleFamily: opportunity.roleFamily,
      expectedSeniority: opportunity.expectedSeniority,
      qualityFocused: opportunity.qualityFocused,
      promptInjectionDetected: opportunity.promptInjectionDetected,
      injectionDetections: opportunity.injectionDetections,
      conflictingExpectations: opportunity.conflictingExpectations,
      excludedRequirements: opportunity.excludedRequirements,
      alternativeGroups: opportunity.alternativeGroups,
      isIncomplete: opportunity.isIncomplete,
      requirements: opportunity.requirements.map(({ canonicalAliases, canonicalEvidenceAliases, ...pub }) => pub),
    },
    contentStrategy: {
      roleFamily: strategy.roleFamily,
      language: strategy.language,
      promotedStrengths: strategy.promotedStrengths,
      changesApplied: strategy.changesApplied,
      selectedSkillGroups: strategy.skillGroups.map(g => g.label),
      selectedProjectIds: strategy.projects.map(p => p.id || p.name),
      evidenceInventoryIds: strategy.evidenceInventory.map(e => e.id),
    },
    confirmedClaims: [...confirmed],
    generatedFromJob: Boolean(cleanJob.trim()),
    sourceType: 'ai_generated',
  };

  const validation = validateCvDraft(draft, effective, opportunity, analysis, { now, evidenceInventory: strategy.evidenceInventory });
  const alignmentReport = buildAlignmentReport(opportunity, analysis, strategy, validation);

  return {
    ...draft,
    validation,
    alignmentReport,
  };
}
