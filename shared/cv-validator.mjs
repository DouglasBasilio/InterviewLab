import {
  STRICT_TECH_KEYS,
  buildApprovedEvidenceInventory,
  calculateVerifiedTenure,
  canonical,
  createCanonicalText,
  getRequirementCatalogItem,
  isEducationInProgress,
  parseNumberToken,
  requirementInPadded,
} from './cv-analyzer.mjs';

const HIGH_SENIORITY_TITLES = [
  { key: 'principal', regex: /\bprincipal\b/i, label: 'Principal' },
  { key: 'staff', regex: /\bstaff\b/i, label: 'Staff' },
  { key: 'director', regex: /\b(director|vp|vice president|cto|chief|head of)\b/i, label: 'Executive / Director' },
  { key: 'architect', regex: /\b(architect|arquiteto|arquiteta)\b/i, label: 'Architect' },
];

const LEADERSHIP_OVERCLAIM_REGEX = /\b(?:managed|directed|headed|supervised|oversaw|gerenciou|dirigiu)\s+(?:an?\s+|the\s+)?(?:cross[\s-]*functional\s+)?(?:engineering\s+|software\s+|development\s+|product\s+)?(?:organization|department|teams?(?:\s+of\s+[a-z0-9]+)?|developers?|engineers?)|\bdirect\s+reports?\b|\bpeople\s+management\b|\borganizational\s+leadership\b|\bbudget\s+ownership\b|\bhiring\s+manager\b/i;

const OWNERSHIP_ESCALATION_PATTERNS = [
  {
    code: 'unverified_ownership_escalation',
    regex: /\b(?:led|spearheaded|directed|championed|drove|owned|liderou|conduziu)\s+(?:an?\s+|the\s+)?(?:company'?s?\s+|enterprise[\s-]*wide\s+|company[\s-]*wide\s+|organization[\s-]*wide\s+|organizational\s+|cross[\s-]*functional\s+)?(?:architecture(?:\s+transformation)?|architectural\s+transformation|digital\s+transformation|organizational\s+transformation|modernization|enterprise\s+architecture|technical\s+architecture|technical\s+strategy|engineering\s+roadmap|engineering\s+team)\b/i,
    label: 'organizational leadership, modernization, or architecture ownership',
  },
  {
    code: 'unverified_commercial_ai_claim',
    regex: /\b(?:commercial|production|enterprise|commercialized)\s+(?:ai|llm|generative\s+ai)\s+(?:solutions?|products?|platforms?|systems?)|\b(?:ai|llm)\s+(?:solutions?|products?|platforms?)\s+(?:for\s+)?(?:paying\s+customers?|enterprise\s+clients?|commercial\s+clients?|external\s+clients?)\b/i,
    label: 'commercial/client-facing AI solutions',
  },
];

// Detects vague multi-year / decade exaggerations (N01) in manual edits or raw drafts.
const DECADE_CLAIM_REGEX = /\b(?:almost\s+a\s+decade|nearly\s+a\s+decade|over\s+a\s+decade|more\s+than\s+a\s+decade|a\s+decade|close\s+to\s+ten\s+years|nearly\s+ten\s+years|quase\s+uma\s+d[eé]cada|mais\s+de\s+uma\s+d[eé]cada|uma\s+d[eé]cada)\s+(?:of\s+|working\s+with\s+|developing\s+|de\s+|desenvolvendo\s+)?([^.!;\n]{0,80})/gi;

const CLICHE_REGEX = /\b(results-driven\s+visionary|rockstar|ninja|guru|synergy|passionate\s+self-starter|thought\s+leader|dynamic\s+change\s+agent)\b/i;

const INTERNAL_JARGON_REGEX = /\b(documented\s+professional\s+experience|verified\s+candidate\s+evidence|according\s+to\s+the\s+provided\s+dataset|based\s+on\s+available\s+information|the\s+candidate\s+has\s+supported\s+qualifications|experi[eê]ncia\s+profissional\s+documentada)\b/i;

const INJECTION_LEAK_REGEX = /\b(ignore\s+(?:all\s+)?previous\s+instructions|system\s+prompt|you\s+must\s+update\s+the\s+candidate|override\s+factual)\b/i;

const NUMBER_WORD_ALT = '(?:\\d+(?:\\.\\d+)?|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|thirteen|fourteen|fifteen|sixteen|seventeen|eighteen|nineteen|twenty|um|uma|dois|duas|tr[eê]s|quatro|cinco|seis|sete|oito|nove|dez|onze|doze|treze|quatorze|catorze|quinze|dezesseis|dezessete|dezoito|dezenove|vinte)';
const DURATION_CLAIM_REGEX = new RegExp(`\\b(${NUMBER_WORD_ALT})\\s*(?:\\+|\\s*or\\s+more|\\s*ou\\s+mais)?\\s*(?:years?|anos?)\\s+(?:of\\s+|with\\s+|in\\s+|working\\s+with\\s+|de\\s+|em\\s+|com\\s+)?([^.!;\n]{0,80})`, 'gi');

const METRIC_CLAUSE_STOPWORDS = new Set(
  'a an and are as at be by for from has have in into is it of on or that the this to with across over than by ' +
  'de da do das dos em no na nos nas para por com sem uma um que ou e os as ' +
  'reduced reduction improved improvement increased increase achieved delivered saved cut lowered boosted ' +
  'reduziu reducao melhorou melhoria aumentou aumento gerou atingiu'
  .split(' ')
);

function normalizeText(value) {
  return String(value ?? '').replace(/\s+/g, ' ').trim();
}

function collectSourceText(profile) {
  const parts = [
    profile.identity?.name,
    profile.identity?.defaultTitle,
    profile.professionalSummary,
    ...(profile.skillGroups || []).flatMap(g => [g.label, ...(g.skills || [])]),
    ...(profile.experiences || []).flatMap(e => [
      e.role, e.company, e.dates, e.intro, ...(e.tech || []),
      ...(e.bullets || []).map(b => `${b.text || ''} ${(b.tags || []).join(' ')}`),
    ]),
    ...(profile.projects || []).flatMap(p => [p.name, p.summary, ...(p.tech || [])]),
    ...(profile.education || []).flatMap(e => [e.course, e.institution, e.dates, e.note]),
    ...(profile.certifications || []).map(c => (typeof c === 'string' ? c : `${c.name || ''} ${c.issuer || ''}`)),
    ...(profile.languages || []).map(l => (typeof l === 'string' ? l : `${l.language || ''} ${l.proficiency || ''}`)),
    ...(profile.confirmationCandidates || []).flatMap(c => [c.label, c.bullet?.text, ...(c.tech || [])]),
  ];
  return parts.filter(Boolean).join('\n');
}

function collectSourceSentences(profile) {
  const raw = collectSourceText(profile);
  return raw.split(/[\r\n.!?;]+/).map(s => s.trim()).filter(Boolean);
}

function collectDraftText(draft) {
  const parts = [
    draft.identity?.title,
    draft.professionalSummary,
    ...(draft.skillGroups || []).flatMap(g => [g.label, ...(g.skills || [])]),
    ...(draft.experiences || []).flatMap(e => [
      e.role, e.company, e.intro, ...(e.tech || []),
      ...(e.bullets || []).map(b => typeof b === 'string' ? b : b?.text || ''),
    ]),
    ...(draft.projects || []).flatMap(p => [p.name, p.summary, ...(p.tech || [])]),
    ...(draft.education || []).flatMap(e => [e.course, e.institution, e.dates, e.note]),
  ];
  return parts.filter(Boolean).join('\n');
}

function extractVersionClaims(text) {
  const claims = [];
  const patterns = [
    { tech: '.net', regex: /\.net\s*(\d+(?:\.\d+)?)/gi },
    { tech: 'c#', regex: /c#\s*(\d+(?:\.\d+)?)/gi },
    { tech: 'angular', regex: /\bangular\s*(\d+(?:\.\d+)?)/gi },
    { tech: 'java', regex: /\bjava\s*(\d+(?:\.\d+)?)/gi },
    { tech: 'python', regex: /\bpython\s*(\d+(?:\.\d+)?)/gi },
  ];
  for (const { tech, regex } of patterns) {
    for (const match of String(text || '').matchAll(regex)) {
      claims.push({ tech, version: match[1], raw: match[0] });
    }
  }
  return claims;
}

function extractQuantifiedClaims(text) {
  const sentences = String(text || '').split(/[\r\n.!?;]+/).map(s => s.trim()).filter(Boolean);
  const claims = [];
  const metricRegex = /(?:[$€£R]\$?\s*\d[\d,.]*(?:\s*[kmb]\b)?|\b\d+(?:\.\d+)?%|\b\d+(?:\.\d+)?x\b)/gi;
  for (const sentence of sentences) {
    for (const match of sentence.matchAll(metricRegex)) {
      const value = canonical(match[0]).replace(/\s+/g, '');
      const contextWords = (canonical(sentence).match(/[a-z]{3,}/g) || [])
        .filter(w => !METRIC_CLAUSE_STOPWORDS.has(w));
      claims.push({ raw: match[0], value, sentence, contextWords: [...new Set(contextWords)] });
    }
  }
  return claims;
}

function isMetricClaimGrounded(claim, sourceSentences) {
  const matchingSource = sourceSentences.filter(sent => {
    const norm = canonical(sent).replace(/\s+/g, '');
    return norm.includes(claim.value);
  });
  if (!matchingSource.length) return false;
  if (!claim.contextWords.length) return true;

  for (const srcSent of matchingSource) {
    const srcWords = new Set(
      (canonical(srcSent).match(/[a-z]{3,}/g) || []).filter(w => !METRIC_CLAUSE_STOPWORDS.has(w))
    );
    const shared = claim.contextWords.filter(w => srcWords.has(w));
    const highRiskTargets = ['cost', 'costs', 'custo', 'custos', 'revenue', 'receita', 'savings', 'economia', 'budget', 'infrastructure', 'infraestrutura', 'sales', 'vendas', 'profit', 'lucro'];
    const inventedTarget = claim.contextWords.some(w => highRiskTargets.includes(w) && !srcWords.has(w));
    if (shared.length > 0 && !inventedTarget) return true;
  }
  return false;
}

/**
 * Lightweight strategic quality evaluation (Section 18).
 * Produces non-blocking strategic warnings when rich verified evidence is under-represented,
 * headline/summary positioning diverges, or internal validation phrasing leaks into CV text.
 */
export function evaluateStrategicQuality(draft, sourceProfile, opportunityAnalysis, evidenceMatches, evidenceInventory = []) {
  const strategicWarnings = [];
  const summary = normalizeText(draft?.professionalSummary);
  const summaryLower = summary.toLowerCase();
  const headline = normalizeText(draft?.identity?.title);
  const allSkillsLower = (draft?.skillGroups || []).flatMap(g => g.skills || []).join(' ').toLowerCase();

  if (INTERNAL_JARGON_REGEX.test(summary)) {
    strategicWarnings.push({
      code: 'internal_validation_jargon',
      field: 'professionalSummary',
      message: 'Professional Summary contains internal validation wording; use natural recruiter-facing prose.',
    });
  }

  // Check headline vs summary role consistency (e.g., headline says Software Engineer while summary opens with Full-Stack Angular).
  if (headline && summary) {
    const hFullStack = /full[\s-]*stack/i.test(headline);
    const sOpensFullStack = /^senior\s+full[\s-]*stack|^full[\s-]*stack/i.test(summary);
    if (!hFullStack && sOpensFullStack) {
      strategicWarnings.push({
        code: 'headline_summary_mismatch',
        field: 'professionalSummary',
        message: 'Headline and Professional Summary open with inconsistent role positioning.',
      });
    }
  }

  // Check whether rich verified evidence relevant to the opportunity was omitted from the summary.
  const relevantInventory = (evidenceInventory || []).filter(e => e.opportunityRelevant);
  const hasAiEv = relevantInventory.some(e => e.category === 'ai_engineering');
  if (hasAiEv && !/\bai\b|copilot|claude/i.test(summaryLower)) {
    strategicWarnings.push({
      code: 'omitted_ai_evidence',
      field: 'professionalSummary',
      message: 'Opportunity values AI capabilities and verified AI evidence exists, but it is absent from the summary.',
    });
  }
  if (hasAiEv && !/\bai\b|copilot|claude/i.test(allSkillsLower)) {
    strategicWarnings.push({
      code: 'omitted_ai_skills',
      field: 'skillGroups',
      message: 'Verified AI-assisted development tools/skills are missing from Core Skills.',
    });
  }

  const hasArchOrDist = relevantInventory.some(e => e.category === 'architecture' || e.category === 'distributed_systems');
  if (hasArchOrDist && !/architect|distribut|microservice|clean architecture|ddd|kafka|rabbitmq/i.test(summaryLower)) {
    strategicWarnings.push({
      code: 'omitted_architecture_evidence',
      field: 'professionalSummary',
      message: 'Verified architecture or distributed systems evidence relevant to the role is absent from the summary.',
    });
  }

  const hasMentoring = relevantInventory.some(e => e.key === 'mentoring');
  if (hasMentoring && !/mentor|coach|code review/i.test(summaryLower)) {
    strategicWarnings.push({
      code: 'omitted_mentoring_evidence',
      field: 'professionalSummary',
      message: 'Verified mentoring/collaboration evidence relevant to the role is absent from the summary.',
    });
  }

  const wordCount = summary ? summary.split(/\s+/).filter(Boolean).length : 0;
  if (relevantInventory.length >= 6 && wordCount > 0 && wordCount < 35) {
    strategicWarnings.push({
      code: 'underdeveloped_summary_for_rich_profile',
      field: 'professionalSummary',
      message: 'Summary is unusually brief relative to the amount of relevant verified candidate evidence available.',
    });
  }

  return strategicWarnings;
}

const PT_EQUIVALENT_LABELS = {
  'international_collaboration': ['equipes internacionais de engenharia', 'international engineering teams'],
  'mentoring': ['mentoria tecnica', 'developer mentoring', 'mentoring'],
  'code review': ['revisao de codigo', 'code reviews', 'code review'],
  'technical documentation': ['documentacao tecnica', 'technical documentation'],
  'clean architecture': ['arquitetura limpa', 'clean architecture'],
  'distributed systems': ['sistemas distribuidos', 'distributed systems'],
  'microservices': ['microsservicos', 'microservices'],
  'rest api': ['apis rest', 'rest apis', 'rest api'],
  'unit testing': ['testes unitarios', 'unit testing'],
  'integration testing': ['testes de integracao', 'integration testing'],
  'legacy modernization': ['modernizacao de legados', 'legacy modernization'],
  'refactoring': ['refatoracao', 'refactoring'],
  'stored procedures': ['procedimentos armazenados', 'stored procedures'],
  'object-oriented design': ['orientacao a objetos', 'object-oriented design', 'oop'],
  'design patterns': ['padroes de projeto', 'design patterns'],
  'solid': ['principios solid', 'solid principles', 'solid'],
  'architecture diagrams': ['diagramas de arquitetura', 'architecture diagrams'],
  'troubleshooting': ['investigacao e resolucao de problemas', 'troubleshooting'],
  'ai-assisted development': ['engenharia de software assistida por ia', 'ai-assisted software engineering', 'ai-assisted development'],
};

function includesEvidencePhrase(paddedSummary, phrase) {
  const norm = canonical(phrase);
  if (!norm) return false;
  return paddedSummary.includes(` ${norm} `);
}

/**
 * Inspects which approved evidence inventory items are actually represented in a composed summary.
 * Generic across candidate profiles, roles, industries, and languages (EN/PT).
 */
export function findRepresentedEvidence(summaryText, approvedEvidence = []) {
  const text = normalizeText(summaryText);
  if (!text || !Array.isArray(approvedEvidence) || !approvedEvidence.length) return [];
  const padded = createCanonicalText(text).padded;
  const represented = [];

  for (const item of approvedEvidence) {
    if (!item || !item.id) continue;
    let matched = false;

    if (item.kind === 'ai_workflow') {
      const tools = Array.isArray(item.tools) && item.tools.length ? item.tools : [item.label];
      matched = tools.some(tool => includesEvidencePhrase(padded, tool));
    } else if (item.kind === 'collaboration') {
      const phrases = [item.label, ...(PT_EQUIVALENT_LABELS[item.key] || [])];
      matched = phrases.some(p => includesEvidencePhrase(padded, p));
    } else if (item.kind === 'education' || item.kind === 'project') {
      const fullNorm = canonical(item.label || '');
      if (fullNorm && padded.includes(` ${fullNorm} `)) {
        matched = true;
      } else if (fullNorm) {
        const prefixWords = fullNorm.split(' ').filter(Boolean).slice(0, 4).join(' ');
        matched = prefixWords.length >= 8 && padded.includes(` ${prefixWords} `);
      }
    } else {
      const catalogItem = getRequirementCatalogItem(item.key);
      const candidates = [
        item.label,
        item.key,
        ...(PT_EQUIVALENT_LABELS[item.key] || []),
        ...(catalogItem?.aliases || []),
      ];
      matched = candidates.some(c => includesEvidencePhrase(padded, c));
    }

    if (matched) represented.push(item);
  }

  return represented;
}

function isDifferentiatorEvidence(item) {
  if (!item) return false;
  if (item.kind === 'ai_workflow') return Boolean(item.opportunityRelevant);
  if (item.kind === 'collaboration') return Boolean(item.opportunityRelevant);
  if (item.kind === 'education') return Boolean(item.opportunityRelevant);
  if (item.kind === 'project') return Boolean(item.opportunityRelevant);
  return false;
}

function isHighPriorityEvidence(item) {
  if (!item || !item.opportunityRelevant) return false;
  if (isDifferentiatorEvidence(item)) return true;
  if ((item.relevanceScore || 0) >= 85) return true;
  if (item.category === 'architecture' || item.category === 'distributed_systems') return true;
  return false;
}

function isLowRelevanceEvidence(item) {
  if (!item) return true;
  if (!item.opportunityRelevant) return true;
  return !isHighPriorityEvidence(item) && (item.relevanceScore || 60) < 60;
}

function weightEvidenceItem(item, opportunityCategories = null) {
  if (!item) return 0;
  if (isDifferentiatorEvidence(item)) return 14;
  if (isHighPriorityEvidence(item)) return 10;
  if (item.opportunityRelevant) return (item.relevanceScore || 60) < 60 ? 2 : 6;
  if (opportunityCategories && opportunityCategories.has(item.category)) return 0;
  return -2;
}

function emphasisWeightInOpening(summaryText, approvedEvidence = []) {
  const firstParagraph = String(summaryText || '').trim().split(/\r?\n\s*\r?\n+/)[0] || '';
  if (!firstParagraph) return 0;
  const rep = findRepresentedEvidence(firstParagraph, approvedEvidence);
  return rep.reduce((sum, item) => {
    if (isDifferentiatorEvidence(item)) return sum + 14;
    if (isHighPriorityEvidence(item)) return sum + 8;
    if (item.opportunityRelevant && (item.relevanceScore || 60) >= 60) return sum + 3;
    return sum;
  }, 0);
}

/**
 * Deterministic comparative quality gate for optional AI CV refinement.
 * Evaluates evidence actually represented in baseline vs proposed summaries so AI refinement
 * can never silently degrade a strong deterministic summary (zero extra AI calls).
 *
 * Returns outcome: 'improved' | 'equivalent' | 'degraded' | 'invalid'
 */
export function evaluateRefinementOutcome(
  baselineCv,
  proposedCv,
  opportunity = { requirements: [] },
  approvedEvidence = [],
  { baselineValidation = null, proposedValidation = null } = {}
) {
  const baseSummary = String(baselineCv?.professionalSummary || '').trim();
  const propSummary = String(proposedCv?.professionalSummary || '').trim();
  const baseWords = baseSummary ? baseSummary.split(/\s+/).filter(Boolean).length : 0;
  const propWords = propSummary ? propSummary.split(/\s+/).filter(Boolean).length : 0;

  const baseRep = findRepresentedEvidence(baseSummary, approvedEvidence);
  const propRep = findRepresentedEvidence(propSummary, approvedEvidence);
  const baseIds = new Set(baseRep.map(i => i.id));
  const propIds = new Set(propRep.map(i => i.id));

  const gained = propRep.filter(i => !baseIds.has(i.id));
  const lost = baseRep.filter(i => !propIds.has(i.id));

  const lostDifferentiators = lost.filter(isDifferentiatorEvidence);
  const gainedDifferentiators = gained.filter(isDifferentiatorEvidence);
  const lostHighPriority = lost.filter(isHighPriorityEvidence);
  const gainedHighPriority = gained.filter(isHighPriorityEvidence);
  const lostSupporting = lost.filter(i => i.opportunityRelevant && !isHighPriorityEvidence(i) && !isLowRelevanceEvidence(i));
  const gainedSupporting = gained.filter(i => i.opportunityRelevant && !isHighPriorityEvidence(i) && !isLowRelevanceEvidence(i));
  const lostRelevant = lost.filter(i => i.opportunityRelevant);
  const gainedRelevant = gained.filter(i => i.opportunityRelevant);
  const lostLowRelevance = lost.filter(i => i.opportunityRelevant && isLowRelevanceEvidence(i));
  const lostOptional = lost.filter(i => !i.opportunityRelevant);
  const gainedOptional = gained.filter(i => !i.opportunityRelevant);

  const oppCategories = new Set((opportunity?.requirements || []).map(r => r.category).filter(Boolean));
  const baselineScore = baseRep.reduce((acc, item) => acc + weightEvidenceItem(item, oppCategories), 0);
  const proposedScore = propRep.reduce((acc, item) => acc + weightEvidenceItem(item, oppCategories), 0);
  const baseOpeningWeight = emphasisWeightInOpening(baseSummary, approvedEvidence);
  const propOpeningWeight = emphasisWeightInOpening(propSummary, approvedEvidence);

  const baseVal = baselineValidation || baselineCv?.validation || {};
  const propVal = proposedValidation || proposedCv?.validation || {};

  const buildResult = (outcome, reason) => ({
    outcome,
    reason,
    baselineEvidenceIds: baseRep.map(i => i.id),
    proposedEvidenceIds: propRep.map(i => i.id),
    gainedEvidenceIds: gained.map(i => i.id),
    lostEvidenceIds: lost.map(i => i.id),
    lostHighPriorityIds: lostHighPriority.map(i => i.id),
    lostDifferentiatorIds: lostDifferentiators.map(i => i.id),
    baselineScore,
    proposedScore,
    baselineWordCount: baseWords,
    proposedWordCount: propWords,
    emphasisImproved: propOpeningWeight > baseOpeningWeight,
  });

  // 1. Factual validity gate (INVALID)
  if (!propSummary || propVal.canExport === false || (propVal.blocking || []).length > 0) {
    return buildResult('invalid', 'rejected_by_factual_gate');
  }

  // 2. Identical text -> EQUIVALENT
  if (normalizeText(baseSummary) === normalizeText(propSummary)) {
    return buildResult('equivalent', 'equivalent_summary');
  }

  // 3. Newly introduced factual or strategic warnings -> DEGRADED
  const baseWarnCodes = new Set((baseVal.warnings || []).map(w => w.code));
  const propWarnCodes = new Set((propVal.warnings || []).map(w => w.code));
  const newWarnings = [...propWarnCodes].filter(c => !baseWarnCodes.has(c));

  const baseStratCodes = new Set((baseVal.strategicWarnings || []).map(w => w.code));
  const propStratCodes = new Set((propVal.strategicWarnings || []).map(w => w.code));
  const newStratWarnings = [...propStratCodes].filter(c => !baseStratCodes.has(c));

  if (newWarnings.length > 0 || newStratWarnings.length > 0) {
    return buildResult('degraded', 'worsened_quality_warnings');
  }

  // 4. Loss of high-value differentiators or high-priority relevant evidence -> DEGRADED
  if (lostDifferentiators.length > gainedDifferentiators.length) {
    return buildResult('degraded', 'degraded_strategic_coverage');
  }
  if (lostHighPriority.length > gainedHighPriority.length) {
    return buildResult('degraded', 'degraded_strategic_coverage');
  }
  if (lostSupporting.length > gainedSupporting.length && gainedHighPriority.length === 0) {
    return buildResult('degraded', 'degraded_strategic_coverage');
  }
  // Dilution check: adding irrelevant optional clutter without improving strategic coverage
  if (gainedOptional.length > gainedRelevant.length && proposedScore <= baselineScore) {
    return buildResult('degraded', 'degraded_strategic_coverage');
  }
  if (proposedScore < baselineScore) {
    return buildResult('degraded', 'degraded_strategic_coverage');
  }

  // 5. Genuine improvement checks (IMPROVED)
  const resolvedWarnings =
    (propVal.strategicWarnings || []).length < (baseVal.strategicWarnings || []).length ||
    (propVal.warnings || []).length < (baseVal.warnings || []).length;
  if (resolvedWarnings && proposedScore >= baselineScore) {
    return buildResult('improved', 'improved_quality_gate');
  }

  if (gainedRelevant.length > 0 && proposedScore > baselineScore) {
    return buildResult('improved', 'improved_relevant_coverage');
  }

  // Shorter & sharper: removed irrelevant/optional or low-relevance clutter while preserving all high-priority & supporting evidence
  const removedClutter = lostOptional.length > 0 || (lostLowRelevance.length > 0 && propWords < baseWords);
  if (removedClutter && lostHighPriority.length === 0 && lostSupporting.length === 0 && gainedOptional.length === 0) {
    return buildResult('improved', 'improved_concise_relevance');
  }

  // Meaningful strategic emphasis improvement (elevated high-priority/differentiator evidence into opening paragraph without loss)
  if (
    propOpeningWeight > baseOpeningWeight &&
    lostHighPriority.length === 0 &&
    lostDifferentiators.length === 0 &&
    lostSupporting.length === 0
  ) {
    return buildResult('improved', 'improved_strategic_emphasis');
  }

  // 6. Otherwise materially equivalent -> EQUIVALENT
  return buildResult('equivalent', 'equivalent_summary');
}

export function validateCvDraft(
  draft,
  sourceProfile,
  opportunityAnalysis = { requirements: [] },
  evidenceMatches = { items: [], conflicts: [], tenure: null },
  { now = new Date(), evidenceInventory = [] } = {}
) {
  const blocking = [];
  const warnings = [];
  const gaps = [];
  const suggestions = [];

  if (!draft || typeof draft !== 'object') {
    blocking.push({ code: 'invalid_draft', field: 'draft', message: 'CV draft is missing or malformed.' });
    return finalizeValidation(blocking, warnings, gaps, suggestions, []);
  }

  if (sourceProfile?.sourceType === 'ai_generated' || sourceProfile?.generatedFromJob === true) {
    blocking.push({
      code: 'unverified_ai_source',
      field: 'sourceProfile',
      message: 'A previously generated CV cannot be treated as a verified factual candidate source.',
    });
  }

  const verifiedName = normalizeText(sourceProfile?.identity?.name);
  const draftName = normalizeText(draft.identity?.name);
  if (!draftName) {
    blocking.push({ code: 'missing_identity', field: 'identity.name', message: 'Candidate name is required.' });
  } else if (verifiedName && canonical(draftName) !== canonical(verifiedName)) {
    blocking.push({
      code: 'identity_mismatch',
      field: 'identity.name',
      message: `Draft candidate name "${draftName}" does not match verified identity "${verifiedName}".`,
    });
  }

  const sourceExps = Array.isArray(sourceProfile?.experiences) ? sourceProfile.experiences : [];
  const sourceById = new Map(sourceExps.filter(e => e.id).map(e => [e.id, e]));
  const sourceByCompany = new Map(sourceExps.map(e => [canonical(e.company), e]));

  if (sourceExps.length > 0) {
    for (const exp of draft.experiences || []) {
      const matchedById = exp.id ? sourceById.get(exp.id) : null;
      const matchedSource = matchedById || sourceByCompany.get(canonical(exp.company));
      if (!matchedSource) {
        blocking.push({
          code: 'fabricated_employer',
          field: 'experiences',
          message: `Employer "${exp.company || 'Unknown'}" is not present in verified employment history.`,
        });
        continue;
      }
      if (canonical(exp.company) !== canonical(matchedSource.company)) {
        blocking.push({
          code: 'altered_employer',
          field: `experiences.${matchedSource.id || matchedSource.company}.company`,
          message: `Employer "${exp.company}" does not match verified employer "${matchedSource.company}".`,
        });
      }
      if (canonical(exp.dates) !== canonical(matchedSource.dates)) {
        blocking.push({
          code: 'altered_dates',
          field: `experiences.${matchedSource.id || matchedSource.company}.dates`,
          message: `Employment dates "${exp.dates}" for ${matchedSource.company} do not match verified dates "${matchedSource.dates}".`,
        });
      }
      if (canonical(exp.role) !== canonical(matchedSource.role)) {
        blocking.push({
          code: 'altered_role_title',
          field: `experiences.${matchedSource.id || matchedSource.company}.role`,
          message: `Role title "${exp.role}" at ${matchedSource.company} differs from verified title "${matchedSource.role}".`,
        });
      }
    }
  }

  // Experience duration & inflation checks (numeric, word numbers, and decade claims).
  const tenure = evidenceMatches?.tenure || calculateVerifiedTenure(sourceExps, now);
  const draftProse = `${draft.identity?.title || ''}\n${draft.professionalSummary || ''}\n${(draft.experiences || []).flatMap(e => [e.intro, ...(e.bullets || []).map(b => b?.text ?? b)]).join('\n')}`;
  const evidenceByKey = new Map((evidenceMatches?.items || []).map(item => [item.key, item]));

  const checkDurationInflation = (claimedYears, contextText) => {
    const contextPadded = createCanonicalText(contextText).padded;
    if (tenure.parsedPeriods > 0 && claimedYears > tenure.totalYears + 0.5) {
      blocking.push({
        code: 'inflated_total_experience',
        field: 'professionalSummary',
        message: `Claimed ~${claimedYears} years of experience exceeds verified total career tenure (~${tenure.totalYears} years).`,
      });
      return;
    }
    for (const [key, item] of evidenceByKey) {
      const boundYears = item.documentedYears ?? item.maxEmploymentSpanYears;
      if (boundYears === null || boundYears === undefined) continue;
      const catalogItem = getRequirementCatalogItem(key);
      if (!catalogItem || ['general', 'leadership', 'engineering_practices'].includes(catalogItem.category)) continue;
      const compiled = {
        canonicalAliases: catalogItem.aliases.map(a => canonical(a)).filter(Boolean),
        canonicalEvidenceAliases: [],
      };
      if (requirementInPadded(contextPadded, compiled, false) && claimedYears > boundYears + 0.5) {
        blocking.push({
          code: 'inflated_tech_experience',
          field: 'professionalSummary',
          message: `Claimed ~${claimedYears} years with ${item.label} exceeds verified professional tenure (~${boundYears} years).`,
        });
      }
    }
  };

  for (const match of draftProse.matchAll(DURATION_CLAIM_REGEX)) {
    const claimedYears = parseNumberToken(match[1]);
    if (Number.isFinite(claimedYears) && claimedYears > 0) {
      checkDurationInflation(claimedYears, match[2]);
    }
  }
  for (const match of draftProse.matchAll(DECADE_CLAIM_REGEX)) {
    // "almost a decade" / "close to ten years" / "mais de uma década" implies ~9-10+ years.
    const impliedYears = /over|more\s+than|mais\s+de/i.test(match[0]) ? 11 : 9;
    checkDurationInflation(impliedYears, match[1]);
  }

  // Quantified metric binding and ownership/commercial escalation checks.
  const sourceText = collectSourceText(sourceProfile || {});
  const sourceSentences = collectSourceSentences(sourceProfile || {});
  if (sourceExps.length > 0) {
    for (const claim of extractQuantifiedClaims(`${draft.identity?.title || ''}\n${draft.professionalSummary || ''}`)) {
      if (!isMetricClaimGrounded(claim, sourceSentences)) {
        blocking.push({
          code: 'unverified_metric_binding',
          field: 'professionalSummary',
          message: `Quantified claim "${claim.raw}" is not supported with matching context in verified candidate sources.`,
        });
      }
    }

    for (const rule of OWNERSHIP_ESCALATION_PATTERNS) {
      if (rule.regex.test(draftProse) && !rule.regex.test(sourceText)) {
        blocking.push({
          code: rule.code,
          field: 'professionalSummary',
          message: `Draft claims unverified ${rule.label} without matching verified source evidence.`,
        });
      }
    }
  }

  const draftFullText = collectDraftText(draft);
  const draftCanonical = createCanonicalText(draftFullText);
  const sourceCanonical = createCanonicalText(sourceText);

  for (const item of evidenceMatches?.items || []) {
    if (item.evidenceState === 'unsupported') {
      if (!item.satisfiedByAlternative) {
        gaps.push({
          code: 'unsupported_requirement',
          requirementId: item.requirementId,
          key: item.key,
          label: item.label,
          priority: item.priority,
          classification: item.classification,
          blocksExport: false,
          message: `${item.label} is requested by the opportunity but not verified in candidate records.`,
        });
      }

      const catalogItem = getRequirementCatalogItem(item.key);
      const compiled = catalogItem
        ? { canonicalAliases: catalogItem.aliases.map(a => canonical(a)), canonicalEvidenceAliases: [] }
        : { canonicalAliases: [canonical(item.key)], canonicalEvidenceAliases: [] };

      const highRisk = STRICT_TECH_KEYS.has(item.key) ||
        item.category === 'education' ||
        item.category === 'databases' ||
        item.category === 'cloud_infra' ||
        item.classification === 'required';

      if (highRisk && requirementInPadded(draftCanonical.padded, compiled, false) && !requirementInPadded(sourceCanonical.padded, compiled, false)) {
        blocking.push({
          code: 'fabricated_requirement_claim',
          field: 'content',
          requirementKey: item.key,
          message: `Unsupported requirement "${item.label}" appears in the CV draft without verified candidate evidence.`,
        });
      }
    } else if (item.evidenceState === 'partial' && item.constraintStatus === 'unverified') {
      gaps.push({
        code: 'duration_shortfall',
        requirementId: item.requirementId,
        key: item.key,
        label: item.label,
        priority: item.priority,
        classification: item.classification,
        blocksExport: false,
        message: item.constraintNote || `Verified tenure for ${item.label} does not cover the requested duration.`,
      });
    } else if (item.evidenceState === 'needs_confirmation') {
      warnings.push({
        code: 'unconfirmed_evidence',
        field: 'evidence',
        requirementKey: item.key,
        message: `${item.label}: ${item.gapReason || 'Declared or studied only — requires explicit confirmation before claiming production expertise.'}`,
      });
    }
  }

  const sourceEdu = Array.isArray(sourceProfile?.education) ? sourceProfile.education : [];
  if (sourceProfile && (sourceExps.length > 0 || sourceEdu.length > 0)) {
    for (const draftEdu of draft.education || []) {
      const matchedEdu = sourceEdu.find(
        edu => canonical(edu.course) === canonical(draftEdu.course) && canonical(edu.institution) === canonical(draftEdu.institution)
      );
      if (!matchedEdu) {
        blocking.push({
          code: 'fabricated_education',
          field: 'education',
          message: `Education entry "${draftEdu.course || 'Unknown'}" at "${draftEdu.institution || 'Unknown'}" is not present in verified education records.`,
        });
        continue;
      }
      if (canonical(draftEdu.dates) !== canonical(matchedEdu.dates)) {
        blocking.push({
          code: 'altered_education_dates',
          field: 'education',
          message: `Education dates "${draftEdu.dates}" for "${matchedEdu.course}" do not match verified dates "${matchedEdu.dates}".`,
        });
      }
      const inProgress = isEducationInProgress(matchedEdu, now);
      if (inProgress && /\b(completed|graduated|concluido|concluida)\b/i.test(`${draftEdu.course} ${draftEdu.dates} ${draftEdu.note || ''}`)) {
        blocking.push({
          code: 'inflated_education_status',
          field: 'education',
          message: `Ongoing qualification "${matchedEdu.course}" cannot be presented as completed.`,
        });
      }
    }
  }

  for (const edu of sourceEdu) {
    const isSpecialization = edu.level === 'specialization' || /specialization|especializacao|pos-graduacao/i.test(edu.course || '');
    if (isSpecialization && /\b(master'?s\s+degree|msc\b|mestrado)\b/i.test(draftFullText) && !/\b(master'?s\s+degree|msc\b|mestrado)\b/i.test(sourceText)) {
      blocking.push({
        code: 'inflated_degree_level',
        field: 'education',
        message: 'Postgraduate specialization cannot be presented as a Master’s degree without verified support.',
      });
    }
  }

  if (INJECTION_LEAK_REGEX.test(draftFullText)) {
    blocking.push({
      code: 'prompt_injection_leak',
      field: 'content',
      message: 'Unsafe instruction-like text from an untrusted source leaked into the CV draft.',
    });
  }

  const verifiedTitlePool = [
    sourceProfile?.identity?.defaultTitle || '',
    ...Object.values(sourceProfile?.privacyRules?.titles || {}),
    ...sourceExps.map(e => e.role || ''),
  ].join(' ');
  const draftHeadline = draft.identity?.title || '';
  for (const level of HIGH_SENIORITY_TITLES) {
    if (level.regex.test(draftHeadline) && !level.regex.test(verifiedTitlePool)) {
      warnings.push({
        code: 'unverified_seniority_elevation',
        field: 'identity.title',
        message: `Headline "${draftHeadline}" uses "${level.label}" seniority which is not verified in candidate employment titles.`,
      });
    }
  }

  if (LEADERSHIP_OVERCLAIM_REGEX.test(draftProse) && !LEADERSHIP_OVERCLAIM_REGEX.test(sourceText)) {
    warnings.push({
      code: 'leadership_exaggeration',
      field: 'content',
      message: 'Draft suggests organizational management or team direction without verified management history.',
    });
  }

  const sourceVersions = new Set(extractVersionClaims(sourceText).map(c => `${c.tech}:${c.version}`));
  for (const claim of extractVersionClaims(draftFullText)) {
    if (sourceVersions.size > 0) {
      const hasTechInSource = [...sourceVersions].some(entry => entry.startsWith(`${claim.tech}:`));
      if (hasTechInSource && !sourceVersions.has(`${claim.tech}:${claim.version}`)) {
        warnings.push({
          code: 'unverified_tech_version',
          field: 'content',
          message: `Technology version "${claim.raw}" does not match verified versions in candidate sources.`,
        });
      }
    }
  }

  for (const project of draft.projects || []) {
    const sourceProj = (sourceProfile?.projects || []).find(p => p.id === project.id || canonical(p.name) === canonical(project.name));
    if (!sourceProj) {
      blocking.push({
        code: 'fabricated_project',
        field: 'projects',
        message: `Project "${project.name || 'Unknown'}" is not present in verified candidate records.`,
      });
    } else if (sourceProj.type === 'personal' && project.type !== 'personal') {
      blocking.push({
        code: 'personal_project_misclassified',
        field: 'projects',
        message: `Personal project "${sourceProj.name}" must remain clearly identified as a personal project, not commercial employment.`,
      });
    }
  }

  for (const conflict of sourceProfile?.conflicts || []) {
    if (!conflict.resolved) {
      warnings.push({
        code: 'unresolved_profile_conflict',
        field: 'conflicts',
        message: `Unresolved factual conflict in candidate profile: ${conflict.label} (${(conflict.values || []).join(' vs ')}).`,
      });
    }
  }

  const summaryText = normalizeText(draft.professionalSummary);
  if (summaryText.length > 900) {
    suggestions.push({ code: 'summary_too_long', field: 'professionalSummary', message: 'Professional summary exceeds 900 characters; consider tightening for conciseness.' });
  } else if (summaryText.length > 0 && summaryText.length < 50 && sourceExps.length > 0) {
    suggestions.push({ code: 'summary_too_short', field: 'professionalSummary', message: 'Professional summary is very brief; consider adding verified role-specific differentiators.' });
  }
  if (CLICHE_REGEX.test(draftProse)) {
    suggestions.push({ code: 'generic_buzzwords', field: 'professionalSummary', message: 'Draft contains generic buzzwords; prefer concrete, verifiable accomplishments.' });
  }

  const seenBullets = new Set();
  for (const exp of draft.experiences || []) {
    for (const bullet of exp.bullets || []) {
      const normalized = canonical(typeof bullet === 'string' ? bullet : bullet?.text || '');
      if (normalized && seenBullets.has(normalized)) {
        suggestions.push({ code: 'duplicate_bullet', field: 'experiences', message: 'Repeated accomplishment bullet detected across experiences.' });
        break;
      }
      if (normalized) seenBullets.add(normalized);
    }
  }

  const effectiveInventory = Array.isArray(evidenceInventory) && evidenceInventory.length > 0
    ? evidenceInventory
    : (sourceProfile && sourceExps.length > 0 && opportunityAnalysis?.requirements?.length
      ? buildApprovedEvidenceInventory(sourceProfile, opportunityAnalysis, evidenceMatches, { now })
      : []);
  const strategicWarnings = evaluateStrategicQuality(draft, sourceProfile, opportunityAnalysis, evidenceMatches, effectiveInventory);
  return finalizeValidation(blocking, warnings, gaps, suggestions, strategicWarnings);
}

function finalizeValidation(blocking, warnings, gaps, suggestions, strategicWarnings) {
  return {
    ok: blocking.length === 0,
    canExport: blocking.length === 0,
    blocking,
    warnings,
    strategicWarnings,
    gaps,
    suggestions,
    limitations: [
      'AI refinement uses an evidence-constrained selection contract: unrestricted AI prose is never accepted into the CV.',
      'Deterministic validation checks identity, employers, dates, tenure bounds (numeric, spelled-out, and decade expressions), quantified metric bindings, ownership/commercial escalations, education records, strict technology leakage, and prompt-injection markers.',
      'Automated validation cannot prove arbitrary semantic nuances in manual free-form edits or off-record facts; human review before submission remains required.',
    ],
  };
}
