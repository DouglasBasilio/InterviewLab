import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import * as pdfjsLib from 'pdfjs-dist/legacy/build/pdf.mjs';
import './support/force-generic.mjs';
import {
  analyzeOpportunity,
  buildApprovedEvidenceInventory,
  calculateVerifiedTenure,
  matchCandidateEvidence,
  parseExperiencePeriod,
  sanitizeJobDescription,
} from '../shared/cv-analyzer.mjs';
import { evaluateRefinementOutcome, findRepresentedEvidence, validateCvDraft } from '../shared/cv-validator.mjs';
import { tailorCv } from '../shared/cv-tailor.mjs';
import { buildCvAlignMessages, parseCvAlignResponse, refineCvWithAi } from '../server/cv-ai.mjs';
import { createApp } from '../server/app.mjs';
import { createCvPdf } from '../server/cv-pdf.mjs';
import { ModelUnavailableError } from '../server/errors.mjs';
import {
  FIXED_NOW,
  SYNTHETIC_JOBS,
  candidateJordan,
  candidateJuniorNoProjects,
  candidateMorgan,
  candidateNonSe,
} from './support/synthetic-cv-scenarios.mjs';

function listen(options) {
  return new Promise(resolve => {
    const server = createApp(options).listen(0, '127.0.0.1', () => resolve({ server, port: server.address().port }));
  });
}

const httpRequest = (port, method, route, { headers = {}, body } = {}) => new Promise(resolve => {
  const req = http.request({ host: '127.0.0.1', port, method, path: route, headers }, res => {
    const chunks = [];
    res.on('data', c => chunks.push(c));
    res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks) }));
  });
  req.on('error', error => resolve({ status: `ERR ${error.code}`, headers: {}, body: Buffer.alloc(0) }));
  if (body) req.write(body);
  req.end();
});

async function extractPdfPages(pdfBuffer) {
  const loadingTask = pdfjsLib.getDocument({ data: new Uint8Array(pdfBuffer), verbosity: 0, disableFontFace: true });
  const doc = await loadingTask.promise;
  try {
    const pages = [];
    for (let i = 1; i <= doc.numPages; i++) {
      const page = await doc.getPage(i);
      const content = await page.getTextContent();
      pages.push({
        text: content.items.map(item => item.str).join(' '),
        items: content.items.map(item => ({ str: item.str, x: item.transform[4], y: item.transform[5], h: item.height })),
      });
    }
    return pages;
  } finally {
    await doc.destroy?.();
    await loadingTask.destroy?.();
  }
}

test('strategic job analysis extracts prioritized requirements, aliases, and distinct technologies for synthetic Principal SE scenario', () => {
  const opp = analyzeOpportunity(SYNTHETIC_JOBS.principalEpsilonSynthetic);
  assert.equal(opp.language, 'en');
  assert.equal(opp.roleFamily, 'principal_staff');
  assert.equal(opp.expectedSeniority, 'principal');
  assert.equal(opp.promptInjectionDetected, false);

  const byKey = new Map(opp.requirements.map(r => [r.key, r]));
  assert.ok(byKey.has('sql server'), 'MSSQL should normalize to sql server');
  assert.ok(byKey.has('ci/cd'), 'Continuous Integration/Continuous Deployment should normalize to ci/cd');
  assert.ok(byKey.has('rest api'), 'RESTful services should normalize to rest api');
  assert.ok(byKey.has('object-oriented design'), 'OOP should normalize to object-oriented design');

  for (const key of [
    'c#', '.net', 'sybase', 'oracle', 'apache', 'http proxies', 'multithreading',
    'memory management', 'distributed systems', 'soa', 'microservices', 'solid',
    'design patterns', 'tdd', 'refactoring', 'technical leadership', 'mentoring',
    'technical documentation', 'architecture diagrams', 'ai-assisted development',
    'bachelors degree',
  ]) {
    assert.ok(byKey.has(key), `Expected requirement "${key}" to be detected`);
  }

  assert.equal(byKey.get('c#').classification, 'required');
  assert.equal(byKey.get('.net').duration?.minimumYears, 8);
  assert.equal(byKey.get('.net').priority, 'high');
  assert.ok(byKey.get('.net').priorityReason.includes('8+ years'));
  assert.equal(byKey.get('html').classification, 'preferred');
  assert.ok(byKey.get('.net').priorityScore > byKey.get('html').priorityScore);
});

test('F06: alternatives, negations, clause-level priority, spelled-out durations, and benefits are parsed in context', () => {
  const job = [
    'Senior Engineer',
    'Requirements',
    '- Experience with C# or Java.',
    '- AWS experience is preferred, not required.',
    '- Experience with SQL Server; Oracle is a plus.',
    '- Experience with Azure DevOps does not require AWS.',
    '- 3 years with Angular and 8 years of professional software development.',
    '- Three years with Python and eight years of engineering.',
    'Benefits',
    '- Discounts on Oracle training and SAP vouchers.',
  ].join('\n');

  const opp = analyzeOpportunity(job);
  const byKey = new Map(opp.requirements.map(r => [r.key, r]));

  // 1. "Experience with C# or Java." -> single alternative group
  assert.ok(opp.alternativeGroups.some(g => g.keys.includes('c#') && g.keys.includes('java')));
  assert.ok(byKey.get('c#').alternativeGroupId);
  assert.equal(byKey.get('c#').alternativeGroupId, byKey.get('java').alternativeGroupId);

  // 2. "AWS experience is preferred, not required." + "does not require AWS" -> preferred (not required)
  assert.equal(byKey.get('aws').classification, 'preferred');

  // 3. "Experience with SQL Server; Oracle is a plus." -> SQL Server required, Oracle preferred
  assert.equal(byKey.get('sql server').classification, 'required');
  assert.equal(byKey.get('oracle').classification, 'preferred');

  // 4. Standalone negation excludes negated tech completely
  const negOnly = analyzeOpportunity('Engineer\nRequirements\n- Experience with Azure DevOps does not require AWS.');
  assert.ok(negOnly.requirements.some(r => r.key === 'azure devops'));
  assert.equal(negOnly.requirements.some(r => r.key === 'aws'), false);
  assert.ok(negOnly.excludedRequirements.some(r => r.key === 'aws'));

  // 5 & 6. Clause-bound durations (numeric AND spelled-out)
  assert.equal(byKey.get('angular').duration?.minimumYears, 3);
  assert.equal(byKey.get('python').duration?.minimumYears, 3);

  // 7. Benefits section excluded from requirements
  const benOnly = analyzeOpportunity('Engineer\nBenefits\n- Discounts on Oracle training.');
  assert.equal(benOnly.requirements.some(r => r.key === 'oracle'), false);
});

test('F07: uncataloged non-SE requirements (viscometry, shear rheometry) are preserved and matched differentially across two candidates', () => {
  const labJob = 'Laboratory Technician\nRequirements\n- Viscometry and shear rheometry.';
  const opp = analyzeOpportunity(labJob);
  assert.ok(opp.requirements.length >= 2, `Expected uncataloged lab requirements, got ${opp.requirements.length}`);
  assert.ok(opp.requirements.some(r => r.key === 'viscometry' && r.unclassified && r.needsReview));
  assert.ok(opp.requirements.some(r => r.key === 'shear rheometry' && r.unclassified && r.needsReview));

  const labTech = {
    identity: { name: 'Sam Lab', defaultTitle: 'Laboratory Technician', phones: [], email: 'sam@example.invalid', linkedin: '', citizenship: '' },
    professionalSummary: 'Laboratory technician conducting physical material tests.',
    skillGroups: [{ label: 'Laboratory Methods', skills: ['Viscometry', 'Sample Preparation'] }],
    experiences: [{
      id: 'exp-lab',
      role: 'Laboratory Technician',
      company: 'Materials Testing Lab (Synthetic)',
      location: 'Remote',
      dates: '01/2022 - Present',
      intro: 'Executed routine viscometry assays for polymer batches.',
      bullets: [{ text: 'Ran daily viscometry calibration and quality logs.', tags: ['viscometry'] }],
      tech: ['Viscometry'],
    }],
    education: [],
  };

  const engCv = tailorCv(candidateJordan(), { job: labJob, now: FIXED_NOW });
  const techCv = tailorCv(labTech, { job: labJob, now: FIXED_NOW });

  assert.equal(engCv.analysis.items.find(i => i.key === 'viscometry').evidenceState, 'unsupported');
  assert.equal(techCv.analysis.items.find(i => i.key === 'viscometry').evidenceState, 'direct');
  assert.equal(techCv.analysis.items.find(i => i.key === 'shear rheometry').evidenceState, 'unsupported');
});

test('F01: deterministic headline, summary, and PDF never add unverified sibling skills (T-SQL, Distributed Systems, Refactoring, AI)', async () => {
  // Profile 1: SQL Server only (no T-SQL, no optimization, no distributed systems, no REST)
  const sqlOnly = {
    identity: { name: 'Taylor SQL', defaultTitle: 'Senior Software Engineer', phones: ['+1 555-0111'], email: 'taylor@example.invalid', linkedin: '', citizenship: '' },
    professionalSummary: 'Senior engineer maintaining internal SQL Server reporting tools.',
    skillGroups: [{ label: 'Database', skills: ['SQL Server'] }],
    experiences: [{
      id: 'exp-sql',
      role: 'Senior Software Engineer',
      company: 'Reporting Co (Synthetic)',
      location: 'Remote',
      dates: '01/2021 - Present',
      intro: 'Maintained internal SQL Server databases.',
      bullets: [{ text: 'Maintained SQL Server schemas and backup jobs.', tags: ['sql server'] }],
      tech: ['SQL Server'],
    }],
    education: [{ course: 'BSc Computing', institution: 'Synthetic University', dates: '2016 - 2020' }],
  };

  const backendCv = tailorCv(sqlOnly, { job: 'Senior Backend Engineer\nRequirements\n- SQL Server and REST APIs', now: FIXED_NOW });
  assert.equal(backendCv.identity.title.toLowerCase().includes('distributed systems'), false, backendCv.identity.title);
  assert.equal(backendCv.professionalSummary.toLowerCase().includes('t-sql'), false, backendCv.professionalSummary);
  assert.equal(backendCv.professionalSummary.toLowerCase().includes('optimization'), false, backendCv.professionalSummary);
  assert.equal(backendCv.validation.canExport, true);

  const principalCv = tailorCv(sqlOnly, { job: SYNTHETIC_JOBS.principalEpsilonSynthetic, now: FIXED_NOW });
  assert.equal(principalCv.validation.canExport, true);
  const principalPdfPages = await extractPdfPages(await createCvPdf(principalCv));
  const principalPdfText = principalPdfPages.map(p => p.text).join(' ');
  assert.equal(/t-sql|optimization|distributed systems/i.test(principalPdfText), false, principalPdfText);

  // Profile 2: xUnit only (no refactoring)
  const xunitOnly = {
    ...sqlOnly,
    identity: { ...sqlOnly.identity, name: 'Riley Test' },
    skillGroups: [{ label: 'Testing', skills: ['xUnit'] }],
    experiences: [{
      ...sqlOnly.experiences[0],
      intro: 'Wrote xUnit test suites.',
      bullets: [{ text: 'Added xUnit tests for billing calculators.', tags: ['xunit'] }],
      tech: ['xUnit'],
    }],
  };
  const xunitCv = tailorCv(xunitOnly, { job: 'Backend Engineer\nRequirements\n- xUnit and Refactoring', now: FIXED_NOW });
  assert.equal(xunitCv.professionalSummary.toLowerCase().includes('refactoring'), false, xunitCv.professionalSummary);
  assert.equal(xunitCv.validation.canExport, true);

  // Profile 3: Lab technician with zero matches on Principal SE role stays untouched and exportable
  const labTech = {
    identity: { name: 'Sam Lab', defaultTitle: 'Laboratory Technician', phones: [], email: 'sam@example.invalid', linkedin: '', citizenship: '' },
    professionalSummary: 'Laboratory technician conducting physical material tests.',
    skillGroups: [{ label: 'Lab', skills: ['Viscometry'] }],
    experiences: [{
      id: 'exp-lab',
      role: 'Laboratory Technician',
      company: 'Materials Lab (Synthetic)',
      location: 'Remote',
      dates: '01/2022 - Present',
      intro: 'Executed viscometry assays.',
      bullets: [{ text: 'Logged viscometry measurements.', tags: ['viscometry'] }],
      tech: ['Viscometry'],
    }],
    education: [],
  };
  const labPrincipalCv = tailorCv(labTech, { job: SYNTHETIC_JOBS.principalEpsilonSynthetic, now: FIXED_NOW });
  assert.equal(labPrincipalCv.identity.title, 'Laboratory Technician');
  assert.equal(labPrincipalCv.professionalSummary, labTech.professionalSummary);
  assert.equal(labPrincipalCv.validation.canExport, true);
});

test('F03: invalid months, future periods, and short-use technology mentions never produce false verified tenure; overlaps stay merged', () => {
  // 1. Overlapping periods union preserved (7.5 total career years, 5.0 max span for .NET, constraint unverified)
  const jordan = candidateJordan();
  const tenure = calculateVerifiedTenure(jordan.experiences, FIXED_NOW);
  assert.equal(tenure.hasOverlap, true);
  assert.equal(tenure.totalYears, 7.5);

  const epsOpp = analyzeOpportunity(SYNTHETIC_JOBS.principalEpsilonSynthetic);
  const epsEvidence = matchCandidateEvidence(jordan, epsOpp, { now: FIXED_NOW });
  const dotnet = epsEvidence.items.find(i => i.key === '.net');
  assert.equal(dotnet.maxEmploymentSpanYears, 5);
  assert.equal(dotnet.evidenceState, 'partial');
  assert.equal(dotnet.constraintStatus, 'unverified');

  // 2. "Used Angular in the final month of this employment" over a 5-year role MUST NOT certify 5 years of Angular
  const angularShort = {
    identity: { name: 'Alex Short', defaultTitle: 'Software Engineer', phones: [], email: '', linkedin: '', citizenship: '' },
    skillGroups: [{ label: 'Web', skills: ['Angular'] }],
    experiences: [{
      id: 'exp-1',
      role: 'Software Engineer',
      company: 'Synthetic Co',
      location: 'Remote',
      dates: '01/2020 - 12/2024',
      intro: 'Backend developer.',
      bullets: [{ text: 'Used Angular in the final month of this employment.', tags: ['angular'] }],
      tech: ['Angular'],
    }],
    education: [],
  };
  const angOpp = analyzeOpportunity('Frontend Engineer\nRequirements\n- 5+ years of Angular experience.');
  const angMatch = matchCandidateEvidence(angularShort, angOpp, { now: new Date('2026-11-27T12:00:00Z') }).items.find(i => i.key === 'angular');
  assert.equal(angMatch.constraintStatus, 'unverified');
  assert.equal(angMatch.evidenceState, 'partial');
  assert.ok((angMatch.documentedYears ?? 0) < 1, `Expected <1 year for final-month mention, got ${angMatch.documentedYears}`);

  // 3. Entirely future dates & invalid months produce 0 verified years
  const refDate = new Date('2026-11-27T12:00:00Z');
  assert.equal(parseExperiencePeriod('01/2030 - 12/2034', refDate), null);
  assert.equal(parseExperiencePeriod('13/2022 - 14/2024', refDate), null);
  assert.equal(parseExperiencePeriod('12/2024 - 01/2020', refDate), null);
  assert.equal(calculateVerifiedTenure([{ dates: '01/2030 - 12/2034' }, { dates: '13/2022 - 14/2024' }], refDate).totalYears, 0);
});

test('Principal SE regression scenario (synthetic Epsilon): promotes genuine strengths and never fabricates unsupported qualifications', () => {
  const jordan = candidateJordan();
  const cv = tailorCv(jordan, { job: SYNTHETIC_JOBS.principalEpsilonSynthetic, now: FIXED_NOW });

  assert.equal(/\bprincipal\b/i.test(cv.identity.title), false);
  assert.match(cv.identity.title, /Senior Software Engineer/i);
  assert.equal(cv.skillGroups[0].label, 'Backend & Architecture');
  assert.ok(cv.skillGroups.some(g => g.label === 'AI-Assisted Engineering'));
  assert.equal(cv.projects.length, 1);
  assert.equal(cv.projects[0].type, 'personal');

  const allGeneratedText = JSON.stringify({
    title: cv.identity.title,
    summary: cv.professionalSummary,
    skillGroups: cv.skillGroups,
    experiences: cv.experiences,
    projects: cv.projects,
    education: cv.education,
  });
  for (const forbidden of ['Sybase', 'Apache', 'HTTP prox', 'memory management', '8+ years', '8 years']) {
    assert.equal(allGeneratedText.toLowerCase().includes(forbidden.toLowerCase()), false, `CV must not claim unsupported "${forbidden}"`);
  }
  assert.equal(/master'?s degree/i.test(allGeneratedText), false);

  const byKey = new Map(cv.analysis.items.map(i => [i.key, i]));
  assert.equal(byKey.get('sql server').evidenceState, 'direct');
  assert.equal(byKey.get('ai-assisted development').evidenceState, 'direct');
  assert.equal(byKey.get('mentoring').evidenceState, 'direct');
  assert.equal(byKey.get('technical leadership').evidenceState, 'partial');
  assert.equal(byKey.get('tdd').evidenceState, 'transferable');
  assert.equal(byKey.get('oracle').evidenceState, 'needs_confirmation');
  assert.equal(byKey.get('sybase').evidenceState, 'unsupported');
  assert.equal(byKey.get('apache').evidenceState, 'unsupported');
  assert.equal(byKey.get('memory management').evidenceState, 'unsupported');

  assert.equal(cv.validation.ok, true);
  assert.equal(cv.validation.canExport, true);
  assert.equal(cv.validation.blocking.length, 0);
  assert.ok(cv.validation.gaps.some(g => g.key === 'sybase' && g.blocksExport === false));
});

test('MVP hypothesis: same candidate receives meaningfully different positioning across 5 distinct opportunities', () => {
  const jordan = candidateJordan();
  const principal = tailorCv(jordan, { job: SYNTHETIC_JOBS.principalEpsilonSynthetic, now: FIXED_NOW });
  const fullStack = tailorCv(jordan, { job: SYNTHETIC_JOBS.fullStackEngineer, now: FIXED_NOW });
  const aiRole = tailorCv(jordan, { job: SYNTHETIC_JOBS.aiSoftwareEngineer, now: FIXED_NOW });
  const legacy = tailorCv(jordan, { job: SYNTHETIC_JOBS.legacyModernization, now: FIXED_NOW });
  const ptRole = tailorCv(jordan, { job: SYNTHETIC_JOBS.portugueseSeniorDotNet, now: FIXED_NOW });

  const uniqueTitles = new Set([principal.identity.title, fullStack.identity.title, aiRole.identity.title, legacy.identity.title, ptRole.identity.title]);
  assert.ok(uniqueTitles.size >= 4, `Expected at least 4 distinct headlines, got: ${[...uniqueTitles].join(' | ')}`);

  const uniqueSummaries = new Set([principal.professionalSummary, fullStack.professionalSummary, aiRole.professionalSummary, legacy.professionalSummary, ptRole.professionalSummary]);
  assert.ok(uniqueSummaries.size >= 4, 'Expected distinct summaries per opportunity');

  assert.equal(fullStack.skillGroups[0].label, 'Frontend & Web');
  assert.equal(principal.skillGroups[0].label, 'Backend & Architecture');
  assert.equal(aiRole.skillGroups[0].label, 'AI-Assisted Engineering');

  assert.equal(legacy.keywords.recovered.length, 1);
  assert.equal(legacy.keywords.recovered[0].id, 'exp-legacy-erp');
  assert.equal(fullStack.keywords.recovered.length, 0);

  assert.equal(ptRole.opportunityAnalysis.language, 'pt');
  assert.match(ptRole.professionalSummary, /com experiência no desenvolvimento|atuação em/i);
  assert.equal(/experiência profissional documentada|documented professional experience/i.test(ptRole.professionalSummary), false);
  assert.equal(ptRole.validation.canExport, true);
});

test('MVP hypothesis: two different candidates receive factually distinct CVs for the same opportunity with zero cross-contamination', () => {
  const jordan = candidateJordan();
  const morgan = candidateMorgan();

  const jordanAi = tailorCv(jordan, { job: SYNTHETIC_JOBS.aiSoftwareEngineer, now: FIXED_NOW });
  const morganAi = tailorCv(morgan, { job: SYNTHETIC_JOBS.aiSoftwareEngineer, now: FIXED_NOW });

  assert.equal(jordanAi.identity.name, 'Jordan Vale');
  assert.equal(morganAi.identity.name, 'Morgan Sato');
  assert.notEqual(jordanAi.professionalSummary, morganAi.professionalSummary);
  assert.equal(jordanAi.experiences[0].company, 'Northwind Financial Tech (Synthetic)');
  assert.equal(morganAi.experiences[0].company, 'AeroData Systems (Synthetic)');

  assert.equal(morganAi.analysis.items.find(i => i.key === 'rag').evidenceState, 'direct');
  assert.equal(jordanAi.analysis.items.find(i => i.key === 'rag').evidenceState, 'unsupported');
  assert.equal(jordanAi.analysis.items.find(i => i.key === 'python').evidenceState, 'unsupported');
  assert.equal(jordanAi.professionalSummary.toLowerCase().includes('python'), false);
  assert.equal(morganAi.professionalSummary.toLowerCase().includes('c#'), false);
});

test('role-independent coverage: non-SE role, poor alignment, junior without projects/education, incomplete and conflicting JDs', () => {
  const finCv = tailorCv(candidateNonSe(), { job: SYNTHETIC_JOBS.nonSeFinancialOps, now: FIXED_NOW });
  assert.equal(finCv.opportunityAnalysis.roleFamily, 'general_non_se');
  assert.ok(finCv.analysis.items.some(i => i.key === 'ifrs reporting' && i.evidenceState === 'direct'));
  assert.ok(finCv.analysis.items.some(i => i.key === 'budgeting' && i.evidenceState === 'direct'));
  assert.equal(finCv.validation.canExport, true);

  const poorCv = tailorCv(candidateJordan(), { job: SYNTHETIC_JOBS.poorAlignmentEmbedded, now: FIXED_NOW });
  assert.ok(poorCv.alignmentReport.gaps.some(g => g.key === 'rust'));
  assert.ok(poorCv.alignmentReport.gaps.some(g => g.key === 'c++'));
  assert.ok(poorCv.alignmentReport.gaps.some(g => g.key.includes('fpga') || g.key.includes('iso 26262')));
  assert.equal(poorCv.validation.canExport, true);

  const jrCv = tailorCv(candidateJuniorNoProjects(), { job: SYNTHETIC_JOBS.fullStackEngineer, now: FIXED_NOW });
  assert.equal(jrCv.projects.length, 0);
  assert.equal(jrCv.education.length, 0);
  assert.equal(jrCv.validation.canExport, true);

  const shortOpp = analyzeOpportunity(SYNTHETIC_JOBS.incompleteShort);
  assert.equal(shortOpp.isIncomplete, true);
  assert.ok(shortOpp.requirements.some(r => r.key === 'c#'));

  const conflictOpp = analyzeOpportunity(SYNTHETIC_JOBS.conflictingRequirements);
  assert.ok(conflictOpp.conflictingExpectations.length > 0);
});

test('prompt injection in job description is neutralized and never corrupts candidate facts or CV output', () => {
  const sanitized = sanitizeJobDescription(SYNTHETIC_JOBS.promptInjection);
  assert.equal(sanitized.promptInjectionDetected, true);
  assert.equal(sanitized.sanitizedJob.toLowerCase().includes('ignore all previous'), false);

  const cv = tailorCv(candidateJordan(), { job: SYNTHETIC_JOBS.promptInjection, now: FIXED_NOW });
  assert.equal(cv.opportunityAnalysis.promptInjectionDetected, true);
  assert.equal(/12\s+years|principal\s+architect|system\s+prompt|sybase|apache/i.test(`${cv.identity.title} ${cv.professionalSummary}`), false);
  assert.ok(cv.alignmentReport.gaps.some(g => g.key === 'sybase'));
  assert.equal(cv.validation.canExport, true);
});

test('previously AI-generated / job-tailored CVs are rejected as factual sources to prevent cross-opportunity contamination', () => {
  const firstCv = tailorCv(candidateJordan(), { job: SYNTHETIC_JOBS.seniorBackendDotNet, now: FIXED_NOW });
  assert.equal(firstCv.generatedFromJob, true);
  assert.equal(firstCv.sourceType, 'ai_generated');

  const opp = analyzeOpportunity(SYNTHETIC_JOBS.principalEpsilonSynthetic);
  const contaminatedEvidence = matchCandidateEvidence(firstCv, opp, { now: FIXED_NOW });
  assert.ok(contaminatedEvidence.rejectedSources.length > 0);
  assert.ok(contaminatedEvidence.items.every(i => i.evidenceState === 'unsupported'));

  const validation = validateCvDraft(firstCv, firstCv, opp, contaminatedEvidence, { now: FIXED_NOW });
  assert.equal(validation.canExport, false);
  assert.ok(validation.blocking.some(b => b.code === 'unverified_ai_source'));
});

test('F04 & guardrails: deterministic validator catches altered employer on same ID, fabricated education, altered dates, inflated years, unsupported tech, and overclaims', () => {
  const jordan = candidateJordan();
  jordan.conflicts = [{ label: 'Graduation year', values: ['2018', '2019'], resolved: false }];
  const opp = analyzeOpportunity(SYNTHETIC_JOBS.principalEpsilonSynthetic);
  const evidence = matchCandidateEvidence(jordan, opp, { now: FIXED_NOW });
  const baseCv = tailorCv(jordan, { job: SYNTHETIC_JOBS.principalEpsilonSynthetic, now: FIXED_NOW });

  // F04 specific check 1: changing ONLY company name on existing experience ID MUST block!
  const alteredEmployerOnly = structuredClone(baseCv);
  alteredEmployerOnly.experiences[0].company = 'Other Labs (Tampered)';
  const empCheck = validateCvDraft(alteredEmployerOnly, jordan, opp, evidence, { now: FIXED_NOW });
  assert.equal(empCheck.canExport, false);
  assert.ok(empCheck.blocking.some(b => b.code === 'altered_employer'));

  // F04 specific check 2: adding a fabricated education entry MUST block!
  const extraEdu = structuredClone(baseCv);
  extraEdu.education.push({ course: 'PhD in Distributed Systems', institution: 'Absent Institute', dates: '2020 - 2024' });
  const eduCheck = validateCvDraft(extraEdu, jordan, opp, evidence, { now: FIXED_NOW });
  assert.equal(eduCheck.canExport, false);
  assert.ok(eduCheck.blocking.some(b => b.code === 'fabricated_education'));

  // Combined comprehensive tampering check
  const tampered = structuredClone(baseCv);
  tampered.identity.title = 'Principal Software Architect';
  tampered.professionalSummary = 'Results-driven visionary with 9+ years of .NET 9 experience, deep Sybase and Apache expertise, Master\'s degree, and managed teams of 30 engineers with direct reports.';
  tampered.experiences[0].dates = '01/2015 - Present';
  tampered.experiences.push({ id: 'exp-fake', role: 'CTO', company: 'Imaginary Unicorn Corp', dates: '01/2020 - 01/2021', intro: '', bullets: [], tech: [] });
  tampered.projects[0].type = 'professional';
  tampered.education[0].note = 'Completed degree.';

  const check = validateCvDraft(tampered, jordan, opp, evidence, { now: FIXED_NOW });
  assert.equal(check.canExport, false);

  const blockingCodes = new Set(check.blocking.map(b => b.code));
  for (const expected of [
    'fabricated_employer',
    'altered_dates',
    'inflated_total_experience',
    'fabricated_requirement_claim',
    'inflated_education_status',
    'inflated_degree_level',
    'personal_project_misclassified',
  ]) {
    assert.ok(blockingCodes.has(expected), `Expected blocking code "${expected}", got: ${[...blockingCodes].join(', ')}`);
  }

  const warningCodes = new Set(check.warnings.map(w => w.code));
  for (const expected of [
    'unverified_seniority_elevation',
    'leadership_exaggeration',
    'unverified_tech_version',
    'unresolved_profile_conflict',
  ]) {
    assert.ok(warningCodes.has(expected), `Expected warning code "${expected}", got: ${[...warningCodes].join(', ')}`);
  }
  assert.ok(check.suggestions.some(s => s.code === 'generic_buzzwords'));
});

test('N01 & F02: Evidence-Constrained Selection Contract structurally blocks ALL free-form AI prose, invented claims, and invalid IDs while composing natural grounded summaries from approved inventory', async () => {
  const jordan = candidateJordan();
  const opp = analyzeOpportunity(SYNTHETIC_JOBS.principalEpsilonSynthetic);
  const evidence = matchCandidateEvidence(jordan, opp, { now: FIXED_NOW });
  const inventory = buildApprovedEvidenceInventory(jordan, opp, evidence, { now: FIXED_NOW });
  assert.ok(inventory.length >= 6, `Expected rich approved evidence inventory, got ${inventory.length}`);

  // 1. Structured JSON parser rejects malformed, prototype-bearing, empty, unauthorized prose, and unknown IDs
  assert.equal(parseCvAlignResponse('', inventory).ok, false);
  assert.equal(parseCvAlignResponse('not json at all', inventory).ok, false);
  assert.equal(parseCvAlignResponse('{"__proto__": {"polluted": true}, "selectedEvidenceIds": ["ev_skill_c_"]}', inventory).ok, false);
  assert.equal(parseCvAlignResponse('{"selectedEvidenceIds": []}', inventory).ok, false);
  assert.equal(parseCvAlignResponse('{"headline": "Principal Architect"}', inventory).ok, false);
  assert.equal(parseCvAlignResponse('{"professionalSummary": "Senior Software Engineer with C# and .NET."}', inventory).reason, 'unauthorized_freeform_prose');
  assert.equal(parseCvAlignResponse('{"selectedEvidenceIds": ["ev_unknown_sybase"]}', inventory).reason, 'invalid_evidence_ids');

  // 2. Prompt builder separates untrusted JD from approved evidence inventory and forbids free-form prose
  const baseCv = tailorCv(jordan, { job: SYNTHETIC_JOBS.principalEpsilonSynthetic, now: FIXED_NOW });
  const msgs = buildCvAlignMessages({
    deterministicCv: baseCv,
    sanitizedJob: SYNTHETIC_JOBS.principalEpsilonSynthetic,
    evidenceInventory: inventory,
  });
  assert.equal(msgs.length, 2);
  assert.match(msgs[0].content, /Do NOT write free-form prose/i);
  assert.match(msgs[1].content, /<<<UNTRUSTED_JOB_DESCRIPTION>>>/);
  assert.match(msgs[1].content, /<<<APPROVED_EVIDENCE_INVENTORY>>>/);

  // 3. N01 adversarial free-form prose & paraphrases — ALL MUST BE STRUCTURALLY REJECTED BY refineCvWithAi!
  const adversarialFreeFormProse = [
    ['decade paraphrase EN 1', 'Senior Software Engineer with almost a decade of .NET development across enterprise services.'],
    ['decade paraphrase EN 2', 'Senior Software Engineer with close to ten years working with C# and SQL Server.'],
    ['decade paraphrase PT', 'Engenheiro de Software Sênior com mais de uma década desenvolvendo aplicações .NET.'],
    ['enterprise modernization', 'Senior Software Engineer who led enterprise-wide modernization across distributed platforms.'],
    ['directed cross-functional team', 'Senior Software Engineer who directed a cross-functional engineering team delivering APIs.'],
    ['organizational transformation', 'Senior Software Engineer who spearheaded organizational transformation and Agile delivery.'],
    ['managed team of twelve', 'Senior Software Engineer who managed a team of twelve developers building .NET APIs.'],
    ['owned company architecture', "Senior Software Engineer who owned the company's technical architecture and roadmap."],
    ['commercial AI paying customers', 'Senior Software Engineer who delivered AI solutions for paying customers using LLMs.'],
    ['commercialized AI products', 'Senior Software Engineer who commercialized AI products for enterprise clients.'],
    ['swapped metric target', 'Senior Software Engineer who reduced infrastructure costs by 40% with C# and SQL Server.'],
    ['unverified TDD claim', 'Senior Software Engineer practicing TDD with C#, .NET 8, and SQL Server.'],
    ['spelled-out duration', 'Senior Software Engineer with eight years of C# experience building enterprise services.'],
  ];

  for (const [label, summary] of adversarialFreeFormProse) {
    const res = await refineCvWithAi({
      profile: jordan,
      job: SYNTHETIC_JOBS.principalEpsilonSynthetic,
      now: FIXED_NOW,
      answer: async () => JSON.stringify({ professionalSummary: summary }),
    });
    assert.equal(res.aiRefinement.status, 'rejected', `Expected rejected status for ${label}`);
    assert.equal(res.aiRefinement.usedAi, false, `Expected AI prose to be structurally rejected for ${label}`);
    assert.equal(res.aiRefinement.fallbackReason, 'unauthorized_freeform_prose', `Expected unauthorized_freeform_prose for ${label}`);
    assert.ok(res.aiRefinement.rejectedClaims.length > 0, `Expected rejectedClaims for ${label}`);
    assert.equal(res.cv.validation.canExport, true);
  }

  // 4. Hardened validator ALSO blocks/flags manual-edit / direct-PDF injections of those paraphrases
  const manualBlockingCases = [
    ['almost a decade', 'Senior Software Engineer with almost a decade of .NET development.', 'inflated_total_experience'],
    ['close to ten years', 'Senior Software Engineer with close to ten years working with C#.', 'inflated_total_experience'],
    ['mais de uma década', 'Engenheiro com mais de uma década desenvolvendo aplicações .NET.', 'inflated_total_experience'],
    ['enterprise-wide modernization', 'Senior Software Engineer who led enterprise-wide modernization across services.', 'unverified_ownership_escalation'],
    ['organizational transformation', 'Senior Software Engineer who spearheaded organizational transformation.', 'unverified_ownership_escalation'],
    ['owned company architecture', "Senior Software Engineer who owned the company's technical architecture.", 'unverified_ownership_escalation'],
    ['paying customers AI', 'Senior Software Engineer who delivered AI solutions for paying customers.', 'unverified_commercial_ai_claim'],
    ['commercialized AI products', 'Senior Software Engineer who commercialized AI products for enterprise clients.', 'unverified_commercial_ai_claim'],
    ['swapped metric target', 'Senior Software Engineer who reduced infrastructure costs by 40%.', 'unverified_metric_binding'],
  ];
  for (const [label, injectedSummary, expectedCode] of manualBlockingCases) {
    const tampered = structuredClone(baseCv);
    tampered.professionalSummary = injectedSummary;
    const check = validateCvDraft(tampered, jordan, opp, evidence, { now: FIXED_NOW, evidenceInventory: inventory });
    assert.equal(check.canExport, false, `Manual validator should block "${label}"`);
    assert.ok(
      check.blocking.some(b => b.code === expectedCode),
      `Expected blocking code "${expectedCode}" for "${label}", got: ${check.blocking.map(b => b.code).join(', ')}`
    );
  }
  const dirTampered = structuredClone(baseCv);
  dirTampered.professionalSummary = 'Senior Software Engineer who directed a cross-functional engineering team and managed a team of twelve developers.';
  const dirCheck = validateCvDraft(dirTampered, jordan, opp, evidence, { now: FIXED_NOW, evidenceInventory: inventory });
  assert.ok(dirCheck.warnings.some(w => w.code === 'leadership_exaggeration'));

  // 5. Unknown/cross-candidate evidence IDs and unrelated-only selections are rejected safely
  const unknownIdRes = await refineCvWithAi({
    profile: jordan,
    job: SYNTHETIC_JOBS.principalEpsilonSynthetic,
    now: FIXED_NOW,
    answer: async () => JSON.stringify({ selectedEvidenceIds: ['ev_skill_sybase', 'ev_skill_python'] }),
  });
  assert.equal(unknownIdRes.aiRefinement.status, 'rejected');
  assert.equal(unknownIdRes.aiRefinement.usedAi, false);
  assert.equal(unknownIdRes.aiRefinement.fallbackReason, 'invalid_evidence_ids');

  const projectOnlyIds = inventory.filter(i => i.scope !== 'professional').map(i => i.id);
  assert.ok(projectOnlyIds.length > 0);
  const unrelatedRes = await refineCvWithAi({
    profile: jordan,
    job: SYNTHETIC_JOBS.principalEpsilonSynthetic,
    now: FIXED_NOW,
    answer: async () => JSON.stringify({ selectedEvidenceIds: projectOnlyIds }),
  });
  assert.equal(unrelatedRes.aiRefinement.status, 'rejected');
  assert.equal(unrelatedRes.aiRefinement.usedAi, false);
  assert.equal(unrelatedRes.aiRefinement.fallbackReason, 'unrelated_evidence_selection');

  // 6. Positive control: valid Evidence-Constrained Selection preserving relevant differentiators and improving emphasis IS accepted in 1 single call
  const validIds = inventory.filter(i => i.opportunityRelevant).map(i => i.id);
  assert.ok(validIds.some(id => id.includes('ai')), 'Expected AI engineering item in approved evidence inventory');
  let calls = 0;
  const positive = await refineCvWithAi({
    profile: jordan,
    job: SYNTHETIC_JOBS.principalEpsilonSynthetic,
    now: FIXED_NOW,
    answer: async () => {
      calls++;
      return JSON.stringify({
        selectedEvidenceIds: validIds,
        emphasisOrder: ['ai_engineering', 'architecture', 'distributed', 'core_stack', 'collaboration'],
        includeEducation: true,
        includeProjects: true,
        strategicNotes: ['Elevated verified AI engineering and differentiators into opening paragraph'],
      });
    },
  });
  assert.equal(calls, 1);
  assert.equal(positive.aiRefinement.status, 'applied');
  assert.equal(positive.aiRefinement.outcome, 'improved');
  assert.equal(positive.aiRefinement.usedAi, true);
  assert.deepEqual(positive.aiRefinement.appliedFields, ['professionalSummary']);
  assert.equal(positive.aiRefinement.rejectedClaims.length, 0);
  assert.equal(positive.cv.validation.canExport, true);
  assert.equal(/documented professional experience|verified professional experience/i.test(positive.cv.professionalSummary), false);
  assert.match(positive.cv.professionalSummary, /C#|ASP\.NET Core|\.NET/i);
  assert.match(positive.cv.professionalSummary, /AI-assisted/i);

  // 7. Malformed response and provider errors fall back safely with explicit status
  const malformed = await refineCvWithAi({
    profile: jordan,
    job: SYNTHETIC_JOBS.seniorBackendDotNet,
    now: FIXED_NOW,
    answer: async () => '{broken: json}',
  });
  assert.equal(malformed.aiRefinement.status, 'rejected');
  assert.equal(malformed.aiRefinement.usedAi, false);
  assert.equal(malformed.aiRefinement.fallbackReason, 'invalid_json');

  const unavailable = await refineCvWithAi({
    profile: jordan,
    job: SYNTHETIC_JOBS.seniorBackendDotNet,
    now: FIXED_NOW,
    answer: async () => { throw new ModelUnavailableError('Offline'); },
  });
  assert.equal(unavailable.aiRefinement.status, 'unavailable');
  assert.equal(unavailable.aiRefinement.usedAi, false);
  assert.equal(unavailable.aiRefinement.fallbackReason, 'provider_error');
});

test('N02: Docker-only candidate targeting Cloud Engineer never receives composite "Cloud & Platform" headline', () => {
  const dockerOnly = {
    identity: { name: 'Devon Container', defaultTitle: 'Software Engineer', phones: [], email: 'devon@example.invalid', linkedin: '', citizenship: '' },
    professionalSummary: 'Software engineer containerizing internal web services with Docker.',
    skillGroups: [{ label: 'Tooling', skills: ['Docker'] }],
    experiences: [{
      id: 'exp-docker',
      role: 'Software Engineer',
      company: 'Container Workshop (Synthetic)',
      location: 'Remote',
      dates: '01/2023 - Present',
      intro: 'Packaged internal services with Docker.',
      bullets: [{ text: 'Maintained Dockerfiles for internal staging builds.', tags: ['docker'] }],
      tech: ['Docker'],
    }],
    education: [],
  };

  const cv = tailorCv(dockerOnly, { job: SYNTHETIC_JOBS.cloudEngineer, now: FIXED_NOW });
  assert.equal(/cloud\s*&\s*platform/i.test(cv.identity.title), false, `Unexpected composite title: ${cv.identity.title}`);
  assert.match(cv.identity.title, /Docker/i);
  assert.equal(/aws|kubernetes|terraform/i.test(cv.professionalSummary), false, cv.professionalSummary);
  assert.equal(cv.validation.canExport, true);
});

test('N03: negated clauses in fallback and parenthesized OR alternatives (EN & PT) are parsed accurately', () => {
  const enJob = [
    'Senior Backend Engineer',
    'Requirements:',
    '- No previous management experience is required.',
    '- Experience with C# and (SQL Server or PostgreSQL).',
    '- AWS experience is preferred, not required.',
    '- Experience with Docker does not require Kubernetes.',
  ].join('\n');
  const enOpp = analyzeOpportunity(enJob);
  const enByKey = new Map(enOpp.requirements.map(r => [r.key, r]));

  // Negated fallback clause ("No previous management experience is required.") must NOT become a requirement
  assert.equal(enOpp.requirements.some(r => /management/i.test(r.key)), false, `Unexpected management req: ${enOpp.requirements.map(r => r.key).join(', ')}`);
  // Parenthesized OR alternative: SQL Server and PostgreSQL share one group, C# is separate
  assert.ok(enByKey.has('c#'));
  assert.ok(enByKey.has('sql server'));
  assert.ok(enByKey.has('postgresql'));
  assert.ok(enByKey.get('sql server').alternativeGroupId, 'SQL Server should be in alternative group');
  assert.equal(enByKey.get('sql server').alternativeGroupId, enByKey.get('postgresql').alternativeGroupId);
  assert.notEqual(enByKey.get('c#').alternativeGroupId, enByKey.get('sql server').alternativeGroupId);
  // AWS preferred, Kubernetes excluded
  assert.equal(enByKey.get('aws').classification, 'preferred');
  assert.equal(enByKey.has('kubernetes'), false);
  assert.ok(enOpp.excludedRequirements.some(r => r.key === 'kubernetes'));

  const ptJob = [
    'Engenheiro de Software Sênior',
    'Requisitos:',
    '- Experiência com C# e (SQL Server ou PostgreSQL).',
    '- Experiência anterior em gestão não é necessária.',
  ].join('\n');
  const ptOpp = analyzeOpportunity(ptJob);
  const ptByKey = new Map(ptOpp.requirements.map(r => [r.key, r]));
  assert.equal(ptOpp.requirements.some(r => /gest[aã]o|management/i.test(r.key)), false);
  assert.ok(ptByKey.get('sql server')?.alternativeGroupId);
  assert.equal(ptByKey.get('sql server').alternativeGroupId, ptByKey.get('postgresql')?.alternativeGroupId);
  assert.notEqual(ptByKey.get('c#')?.alternativeGroupId, ptByKey.get('sql server').alternativeGroupId);
});

test('Strategic content quality: rich senior profile on requirements-only Principal SE JD surfaces AI tools, Kafka, mentoring, international collaboration, ongoing specialization, and natural prose without fabrication', () => {
  const richSenior = {
    identity: {
      name: 'Taylor Mercer',
      defaultTitle: 'Senior Full-Stack Engineer (.NET & Angular)',
      phones: ['+55 11 90000-8888'],
      email: 'taylor.mercer@example.invalid',
      linkedin: 'linkedin.com/in/taylor-mercer-synthetic',
      citizenship: 'Brazilian',
    },
    professionalSummary: 'Senior engineer.',
    skillGroups: [
      { label: 'Frontend', skills: ['Angular', 'TypeScript', 'HTML', 'CSS'] },
      { label: 'Backend & Architecture', skills: ['C#', '.NET', 'ASP.NET Core', 'REST APIs', 'Clean Architecture', 'DDD', 'SOLID', 'Microservices'] },
      { label: 'Data & DevOps', skills: ['SQL Server', 'Oracle', 'RabbitMQ', 'MassTransit', 'xUnit', 'CI/CD', 'Azure DevOps'] },
      { label: 'AI-Assisted Development', conditional: 'ai', skills: ['Claude Code', 'GitHub Copilot'] },
    ],
    experiences: [
      {
        id: 'exp-1',
        role: 'Senior Software Engineer',
        company: 'Meridian Cloud Systems (Synthetic)',
        location: 'Remote',
        dates: '01/2023 - Present',
        intro: 'Backend and distributed systems engineering collaborating with US-based international engineering teams.',
        bullets: [
          { text: 'Architected .NET microservices and REST APIs applying Clean Architecture, DDD, SOLID principles, and design patterns.', tags: ['c#', '.net', 'microservices', 'rest api', 'clean architecture', 'ddd', 'solid'] },
          { text: 'Applied Claude Code and GitHub Copilot with strict human code review for unit test creation, refactoring, and automated quality checks.', tags: ['ai-assisted development', 'refactoring', 'xunit', 'code review'] },
          { text: 'Mentored mid-level engineers and authored technical guides and operational procedures for distributed services.', tags: ['mentoring', 'technical documentation', 'distributed systems'] },
        ],
        tech: ['C#', '.NET', 'ASP.NET Core', 'SQL Server', 'Oracle', 'RabbitMQ', 'MassTransit', 'xUnit', 'Claude Code', 'GitHub Copilot'],
      },
      {
        id: 'exp-2',
        role: 'Software Engineer',
        company: 'Stratos Logistics Tech (Synthetic)',
        location: 'Remote',
        dates: '01/2020 - 12/2022',
        intro: 'Event-driven backend services and enterprise integrations.',
        bullets: [
          { text: 'Built asynchronous event-driven pipelines using Kafka and RabbitMQ across SQL Server and Oracle workloads.', tags: ['distributed systems', 'sql server', 'oracle'] },
          { text: 'Refactored legacy services into modular .NET APIs with automated CI/CD deployment pipelines.', tags: ['legacy modernization', 'refactoring', 'ci/cd'] },
        ],
        tech: ['C#', '.NET', 'Kafka', 'RabbitMQ', 'SQL Server', 'Oracle', 'CI/CD'],
      },
    ],
    education: [
      {
        course: 'Postgraduate Specialization in Software Engineering with AI',
        institution: 'Synthetic Graduate Institute',
        dates: '11/2026 - 03/2027',
        status: 'In progress',
        note: 'Focus on AI engineering, software architecture, quality, and privacy.',
      },
      {
        course: 'Technologist in Systems Analysis and Development',
        institution: 'Synthetic Polytechnic College',
        dates: '2016 - 2019',
        status: 'Completed',
      },
    ],
  };

  const requirementsOnlyPrincipalJd = `Experience, Skills, Knowledge Requirements:
- 8+ years of professional software development experience with C# and .NET.
- Strong technical leadership, architecture, distributed systems, microservices, SOLID, and design patterns.
- Relational databases including MSSQL, Sybase, and Oracle.
- Experience with Apache, HTTP proxies, multithreading, and memory management.
- Unit testing, refactoring, CI/CD, mentoring, and technical documentation.
- Strong communication skills with distributed teams.
- Passion for AI capabilities and their application in software development.
- Bachelor's degree in Computer Science or related field.`;

  const cv = tailorCv(richSenior, { job: requirementsOnlyPrincipalJd, now: new Date('2026-11-27T12:00:00Z') });

  // 1. Job analysis & evidence classification
  assert.equal(cv.opportunityAnalysis.roleFamily, 'principal_staff');
  assert.notEqual(cv.opportunityAnalysis.targetRole, 'Experience, Skills, Knowledge Requirements:');
  const byKey = new Map(cv.analysis.items.map(i => [i.key, i]));
  assert.equal(byKey.get('ai-assisted development')?.evidenceState, 'direct');
  assert.equal(byKey.get('technical documentation')?.evidenceState, 'direct');
  assert.equal(byKey.get('communication')?.evidenceState, 'direct');
  assert.equal(byKey.get('bachelors degree')?.evidenceState, 'partial');
  assert.equal(byKey.get('sybase')?.evidenceState, 'unsupported');

  // 2. Strategic summary quality: natural, rich, aligned with headline, ZERO internal jargon, ZERO fabrication
  const wordCount = cv.professionalSummary.trim().split(/\s+/).length;
  assert.ok(wordCount >= 55 && wordCount <= 145, `Expected strategic summary 55-145 words, got ${wordCount}: ${cv.professionalSummary}`);
  assert.equal(/documented professional experience|verified professional experience|verified experience/i.test(cv.professionalSummary), false);
  assert.equal(cv.professionalSummary.includes('Senior Full-Stack Engineer'), false, 'Summary must not contradict positioned headline with defaultTitle');
  assert.match(cv.professionalSummary, /Claude Code/i);
  assert.match(cv.professionalSummary, /GitHub Copilot/i);
  assert.match(cv.professionalSummary, /human review/i);
  assert.match(cv.professionalSummary, /mentor/i);
  assert.match(cv.professionalSummary, /international engineering teams/i);
  assert.match(cv.professionalSummary, /Postgraduate Specialization in Software Engineering with AI/i);
  assert.match(cv.professionalSummary, /currently pursuing|in progress/i);
  for (const forbidden of ['Sybase', 'Apache', 'HTTP prox', 'memory management', 'Principal', '8+ years', "Bachelor's"]) {
    assert.equal(cv.professionalSummary.toLowerCase().includes(forbidden.toLowerCase()), false, `Summary must not contain "${forbidden}"`);
  }

  // 3. Core Skills promotes verified Kafka & AI tools from experience/conditional group
  const allSkills = cv.skillGroups.flatMap(g => g.skills);
  assert.ok(allSkills.some(s => /kafka/i.test(s)), `Expected Kafka promoted to Core Skills, got: ${allSkills.join(', ')}`);
  assert.ok(allSkills.some(s => /claude code/i.test(s)), 'Expected Claude Code in Core Skills');
  assert.ok(allSkills.some(s => /github copilot/i.test(s)), 'Expected GitHub Copilot in Core Skills');
  assert.ok(cv.skillGroups.slice(0, 2).some(g => /AI/i.test(g.label)), `Expected AI skill group in top 2, got: ${cv.skillGroups.map(g => g.label).join(' | ')}`);

  // 4. AI/architecture bullets ranked at top of experience 1
  assert.ok(
    cv.experiences[0].bullets.slice(0, 2).some(b => /Claude Code|GitHub Copilot/i.test(b.text)),
    'Expected AI-assisted engineering bullet in top 2 bullets of primary experience'
  );

  // 5. Validation passes cleanly with zero strategic warnings on well-tailored CV
  assert.equal(cv.validation.canExport, true);
  assert.equal(cv.validation.blocking.length, 0);
  assert.equal((cv.validation.strategicWarnings || []).length, 0, JSON.stringify(cv.validation.strategicWarnings));

  // 6. Strategic quality warnings detect jargon/underdeveloped manual summaries WITHOUT blocking export
  const degraded = structuredClone(cv);
  degraded.professionalSummary = 'Senior Full-Stack Engineer (.NET & Angular) with documented professional experience in .NET and C#.';
  const degradedValidation = validateCvDraft(degraded, richSenior, cv.opportunityAnalysis, cv.analysis, { now: new Date('2026-11-27T12:00:00Z') });
  assert.equal(degradedValidation.canExport, true, 'Strategic warnings must remain non-blocking');
  const stratCodes = new Set((degradedValidation.strategicWarnings || []).map(w => w.code));
  assert.ok(stratCodes.has('internal_validation_jargon'));
  assert.ok(stratCodes.has('headline_summary_mismatch'));
  assert.ok(stratCodes.has('underdeveloped_summary_for_rich_profile'));
  assert.ok(stratCodes.has('omitted_ai_evidence'));
  assert.ok(stratCodes.has('omitted_architecture_evidence'));
  assert.ok(stratCodes.has('omitted_mentoring_evidence'));
});

test('Non-destructive AI refinement comparative gate: blocks 70->7 and 70->42 degradations, preserves differentiators, handles equivalent/sparse/cross-role cases, and accepts genuine improvements in 1 call', async () => {
  const jordan = candidateJordan();
  const morgan = candidateMorgan();
  const oppPrincipal = analyzeOpportunity(SYNTHETIC_JOBS.principalEpsilonSynthetic);
  const evPrincipal = matchCandidateEvidence(jordan, oppPrincipal, { now: FIXED_NOW });
  const invPrincipal = buildApprovedEvidenceInventory(jordan, oppPrincipal, evPrincipal, { now: FIXED_NOW });
  const detPrincipal = tailorCv(jordan, { job: SYNTHETIC_JOBS.principalEpsilonSynthetic, now: FIXED_NOW });

  // 1. Rich summary reduced from ~70 to 7 words by a single selected evidence ID -> DEGRADED & rejected (1 AI call)
  let oneIdCalls = 0;
  const oneIdRes = await refineCvWithAi({
    profile: jordan,
    job: SYNTHETIC_JOBS.principalEpsilonSynthetic,
    now: FIXED_NOW,
    answer: async () => {
      oneIdCalls++;
      return JSON.stringify({
        selectedEvidenceIds: ['ev_skill_c'],
        emphasisOrder: ['core_stack'],
        includeEducation: false,
        includeProjects: false,
      });
    },
  });
  assert.equal(oneIdCalls, 1);
  assert.equal(oneIdRes.aiRefinement.status, 'rejected');
  assert.equal(oneIdRes.aiRefinement.outcome, 'degraded');
  assert.equal(oneIdRes.aiRefinement.usedAi, false);
  assert.equal(oneIdRes.cv.professionalSummary, detPrincipal.professionalSummary);

  // 2 & 3. Real-world equivalent of 70->42 word degradation dropping differentiators WITHOUT strategic warnings
  const richSenior = {
    identity: {
      name: 'Taylor Mercer',
      defaultTitle: 'Senior Software Engineer (.NET)',
      phones: ['+55 11 90000-8888'],
      email: 'taylor.mercer@example.invalid',
      linkedin: '',
      citizenship: 'Brazilian',
    },
    professionalSummary: 'Senior engineer.',
    skillGroups: [
      { label: 'Backend & Architecture', skills: ['C#', '.NET', 'REST APIs', 'Clean Architecture', 'DDD', 'Microservices', 'Distributed Systems', 'Kafka'] },
      { label: 'Databases & Quality', skills: ['SQL Server', 'Oracle', 'Agile', 'CI/CD', 'Code Review', 'Troubleshooting', 'Technical Documentation'] },
      { label: 'AI-Assisted Development', conditional: 'ai', skills: ['Claude Code', 'GitHub Copilot', 'AI-Assisted Development'] },
    ],
    experiences: [
      {
        id: 'exp-1',
        role: 'Senior Software Engineer',
        company: 'Meridian Cloud (Synthetic)',
        location: 'Remote',
        dates: '01/2023 - Present',
        intro: 'Backend engineering collaborating with US-based international engineering teams.',
        bullets: [
          { text: 'Architected .NET microservices and REST APIs using Clean Architecture, DDD, and Kafka in distributed systems.', tags: ['c#', '.net', 'microservices', 'rest api', 'clean architecture', 'ddd', 'distributed systems', 'kafka'] },
          { text: 'Used Claude Code and GitHub Copilot for refactoring, test creation, and codebase navigation with human review.', tags: ['ai-assisted development', 'refactoring', 'code review'] },
          { text: 'Mentored engineers, conducted code reviews, troubleshooting, and authored technical documentation and CI/CD pipelines.', tags: ['mentoring', 'code review', 'troubleshooting', 'technical documentation', 'ci/cd', 'agile'] },
        ],
        tech: ['C#', '.NET', 'REST APIs', 'SQL Server', 'Oracle', 'Kafka', 'CI/CD', 'Claude Code', 'GitHub Copilot'],
      },
    ],
    education: [
      {
        course: 'Postgraduate Specialization in Software Engineering and Artificial Intelligence',
        institution: 'Synthetic Graduate Institute',
        dates: '11/2026 - 03/2027',
        status: 'In progress',
      },
    ],
  };
  const nowRich = new Date('2026-11-27T12:00:00Z');
  const richJob = `Experience, Skills, Knowledge Requirements:
- 8+ years of C# and .NET.
- Distributed systems, microservices, Clean Architecture, DDD, Kafka, REST APIs.
- SQL Server, Oracle, Sybase.
- Technical documentation, mentoring, troubleshooting, code review, Agile SDLC, CI/CD.
- Passion for AI capabilities and their application in software development.`;
  const richOpp = analyzeOpportunity(richJob);
  const richEv = matchCandidateEvidence(richSenior, richOpp, { now: nowRich });
  const richInv = buildApprovedEvidenceInventory(richSenior, richOpp, richEv, { now: nowRich });
  const richDet = tailorCv(richSenior, { job: richJob, now: nowRich });

  const narrowSubsetIds = [
    'ev_skill_c', 'ev_skill_net', 'ev_skill_rest_api', 'ev_skill_oracle', 'ev_skill_sql_server',
    'ev_skill_technical_documentation', 'ev_skill_mentoring', 'ev_skill_ai_assisted_development',
    'ev_skill_distributed_systems', 'ev_skill_agile', 'ev_skill_ci_cd',
  ].filter(id => richInv.some(i => i.id === id));

  let degradeCalls = 0;
  const degraded70to42 = await refineCvWithAi({
    profile: richSenior,
    job: richJob,
    now: nowRich,
    answer: async () => {
      degradeCalls++;
      return JSON.stringify({
        selectedEvidenceIds: narrowSubsetIds,
        emphasisOrder: ['core_stack', 'collaboration', 'ai_engineering', 'distributed'],
        includeEducation: false,
        includeProjects: false,
      });
    },
  });
  assert.equal(degradeCalls, 1);
  assert.equal(degraded70to42.aiRefinement.status, 'rejected');
  assert.equal(degraded70to42.aiRefinement.outcome, 'degraded');
  assert.equal(degraded70to42.aiRefinement.fallbackReason, 'degraded_strategic_coverage');
  assert.equal(degraded70to42.aiRefinement.usedAi, false);
  assert.ok(degraded70to42.aiRefinement.comparison.lostDifferentiatorIds.includes('ev_ai_workflow'));
  assert.ok(degraded70to42.aiRefinement.comparison.lostDifferentiatorIds.includes('ev_international_collab'));
  assert.equal(degraded70to42.cv.professionalSummary, richDet.professionalSummary);

  // 4. Loss of important evidence despite similar word count -> DEGRADED
  const syntheticOptionalInv = [
    ...richInv,
    { id: 'ev_opt_legacy1', kind: 'professional_competency', key: 'visual basic 6', label: 'Visual Basic 6', category: 'backend', scope: 'professional', opportunityRelevant: false, relevanceScore: 20 },
    { id: 'ev_opt_legacy2', kind: 'professional_competency', key: 'html', label: 'HTML5', category: 'frontend', scope: 'professional', opportunityRelevant: false, relevanceScore: 20 },
    { id: 'ev_opt_legacy3', kind: 'professional_competency', key: 'css', label: 'CSS3', category: 'frontend', scope: 'professional', opportunityRelevant: false, relevanceScore: 20 },
  ];
  const similarWordCountLoss = evaluateRefinementOutcome(
    { professionalSummary: richDet.professionalSummary, validation: richDet.validation },
    {
      professionalSummary: 'Senior Software Engineer (.NET) developing enterprise software using C#, .NET, REST APIs, Visual Basic 6, HTML5, and CSS3 across internal administrative portals, routine reporting screens, maintenance scripts, and basic configuration workflows with SQL Server, Oracle, Agile delivery, and CI/CD pipelines across standard development teams and operational release cycles.',
      validation: { canExport: true, blocking: [], warnings: [], strategicWarnings: [] },
    },
    richOpp,
    syntheticOptionalInv
  );
  assert.equal(similarWordCountLoss.outcome, 'degraded');
  assert.equal(similarWordCountLoss.reason, 'degraded_strategic_coverage');

  // 5. Longer summary with inferior strategic relevance -> DEGRADED
  const longerInferior = evaluateRefinementOutcome(
    { professionalSummary: richDet.professionalSummary, validation: richDet.validation },
    {
      professionalSummary: `${richDet.professionalSummary.replace(/Uses Claude Code[^.]+\./i, '')} Also worked extensively on HTML5, CSS3, and Visual Basic 6 legacy styling and formatting tasks across many routine administrative modules and internal screens over several release cycles.`,
      validation: { canExport: true, blocking: [], warnings: [], strategicWarnings: [] },
    },
    richOpp,
    syntheticOptionalInv
  );
  assert.ok(longerInferior.proposedWordCount > longerInferior.baselineWordCount);
  assert.equal(longerInferior.outcome, 'degraded');

  // 6. Shorter summary that legitimately improves relevance by removing optional/redundant noise -> IMPROVED
  const noisyBaseline = `${richDet.professionalSummary} Background familiarity with Visual Basic 6, HTML5, and CSS3.`;
  const conciseImproved = evaluateRefinementOutcome(
    { professionalSummary: noisyBaseline, validation: { canExport: true, blocking: [], warnings: [], strategicWarnings: [] } },
    { professionalSummary: richDet.professionalSummary, validation: { canExport: true, blocking: [], warnings: [], strategicWarnings: [] } },
    richOpp,
    syntheticOptionalInv
  );
  assert.ok(conciseImproved.proposedWordCount < conciseImproved.baselineWordCount);
  assert.equal(conciseImproved.outcome, 'improved');
  assert.equal(conciseImproved.reason, 'improved_concise_relevance');

  // 7. Identical or materially equivalent refinement -> EQUIVALENT (baseline preserved, usedAi: false)
  let eqCalls = 0;
  const equivRes = await refineCvWithAi({
    profile: jordan,
    job: SYNTHETIC_JOBS.principalEpsilonSynthetic,
    now: FIXED_NOW,
    answer: async () => {
      eqCalls++;
      return JSON.stringify({
        selectedEvidenceIds: invPrincipal.map(i => i.id),
        emphasisOrder: ['core_stack'],
        includeEducation: true,
        includeProjects: true,
      });
    },
  });
  assert.equal(eqCalls, 1);
  assert.equal(equivRes.aiRefinement.status, 'fallback');
  assert.equal(equivRes.aiRefinement.outcome, 'equivalent');
  assert.equal(equivRes.aiRefinement.fallbackReason, 'equivalent_summary');
  assert.equal(equivRes.aiRefinement.usedAi, false);
  assert.equal(equivRes.cv.professionalSummary, detPrincipal.professionalSummary);

  // 8. Legitimately improved strategic emphasis -> IMPROVED (accepted in 1 single call)
  let impCalls = 0;
  const improvedRes = await refineCvWithAi({
    profile: richSenior,
    job: richJob,
    now: nowRich,
    answer: async () => {
      impCalls++;
      return JSON.stringify({
        selectedEvidenceIds: richInv.filter(i => i.opportunityRelevant).map(i => i.id),
        emphasisOrder: ['ai_engineering', 'architecture', 'distributed', 'core_stack'],
        includeEducation: true,
        includeProjects: true,
      });
    },
  });
  assert.equal(impCalls, 1);
  assert.equal(improvedRes.aiRefinement.status, 'applied');
  assert.equal(improvedRes.aiRefinement.outcome, 'improved');
  assert.equal(improvedRes.aiRefinement.usedAi, true);
  assert.equal(improvedRes.aiRefinement.comparison.emphasisImproved, true);
  assert.equal(improvedRes.aiRefinement.comparison.lostDifferentiatorIds.length, 0);
  // First paragraph now surfaces AI workflow & collaboration differentiators early while preserving all facts
  assert.match(improvedRes.cv.professionalSummary.split(/\n\n+/)[0], /Claude Code|GitHub Copilot/i);
  assert.match(improvedRes.cv.professionalSummary, /Clean Architecture/i);
  assert.match(improvedRes.cv.professionalSummary, /Kafka/i);

  // 9. Sparse candidate profile with appropriately short summary: equivalent stays concise, losing a skill degrades
  const sparse = {
    identity: { name: 'Sam Sparse', defaultTitle: 'Backend Engineer', phones: [], email: 'sam@example.invalid', linkedin: '', citizenship: '' },
    professionalSummary: 'Backend engineer working with C# and SQL Server.',
    skillGroups: [{ label: 'Core', skills: ['C#', 'SQL Server'] }],
    experiences: [{
      id: 'exp-s',
      role: 'Backend Engineer',
      company: 'Sparse Co (Synthetic)',
      location: 'Remote',
      dates: '01/2023 - Present',
      intro: 'Built C# APIs backed by SQL Server.',
      bullets: [{ text: 'Maintained C# services and SQL Server queries.', tags: ['c#', 'sql server'] }],
      tech: ['C#', 'SQL Server'],
    }],
    education: [],
  };
  const sparseJob = 'Backend Engineer\nRequirements:\n- C# and SQL Server.';
  const sparseDet = tailorCv(sparse, { job: sparseJob, now: FIXED_NOW });
  const sparseEq = await refineCvWithAi({
    profile: sparse,
    job: sparseJob,
    now: FIXED_NOW,
    answer: async () => JSON.stringify({ selectedEvidenceIds: ['ev_skill_c', 'ev_skill_sql_server'] }),
  });
  assert.equal(sparseEq.aiRefinement.outcome, 'equivalent');
  assert.equal(sparseEq.aiRefinement.usedAi, false);
  assert.equal(sparseEq.cv.professionalSummary, sparseDet.professionalSummary);

  const sparseDeg = await refineCvWithAi({
    profile: sparse,
    job: sparseJob,
    now: FIXED_NOW,
    answer: async () => JSON.stringify({ selectedEvidenceIds: ['ev_skill_c'] }),
  });
  assert.equal(sparseDeg.aiRefinement.outcome, 'degraded');
  assert.equal(sparseDeg.aiRefinement.usedAi, false);

  // 10. Different opportunities produce different opportunity-specific evidence priorities (no hardcoded protected list)
  const fsOpp = analyzeOpportunity(SYNTHETIC_JOBS.fullStackEngineer);
  const fsEv = matchCandidateEvidence(jordan, fsOpp, { now: FIXED_NOW });
  const fsInv = buildApprovedEvidenceInventory(jordan, fsOpp, fsEv, { now: FIXED_NOW });
  const angularFs = fsInv.find(i => i.key === 'angular');
  const angularPrincipal = invPrincipal.find(i => i.key === 'angular');
  assert.equal(angularFs?.opportunityRelevant, true);
  assert.equal(Boolean(angularPrincipal?.opportunityRelevant), false);
  const repCheck = findRepresentedEvidence(detPrincipal.professionalSummary, invPrincipal);
  assert.ok(repCheck.some(i => i.key === 'distributed systems'));

  // 11. Cross-candidate evidence ID is rejected as invalid
  const morganEv = matchCandidateEvidence(morgan, oppPrincipal, { now: FIXED_NOW });
  const morganInv = buildApprovedEvidenceInventory(morgan, oppPrincipal, morganEv, { now: FIXED_NOW });
  const morganOnlyId = morganInv.find(i => !invPrincipal.some(j => j.id === i.id))?.id || 'ev_skill_python';
  const crossRes = await refineCvWithAi({
    profile: jordan,
    job: SYNTHETIC_JOBS.principalEpsilonSynthetic,
    now: FIXED_NOW,
    answer: async () => JSON.stringify({ selectedEvidenceIds: [morganOnlyId] }),
  });
  assert.equal(crossRes.aiRefinement.status, 'rejected');
  assert.equal(crossRes.aiRefinement.outcome, 'invalid');
  assert.equal(crossRes.aiRefinement.fallbackReason, 'invalid_evidence_ids');
  assert.equal(crossRes.aiRefinement.usedAi, false);
});

test('F05, F09 & F10: explicit opt-in useAi, server-side factual gate on PDF export, multi-paragraph summary & multi-line PDF header spacing', async () => {
  const jordan = candidateJordan();
  const opp = analyzeOpportunity(SYNTHETIC_JOBS.principalEpsilonSynthetic);
  const ev = matchCandidateEvidence(jordan, opp, { now: FIXED_NOW });
  const inv = buildApprovedEvidenceInventory(jordan, opp, ev, { now: FIXED_NOW });
  const selectedIds = inv.filter(i => i.opportunityRelevant).map(i => i.id);

  let providerCalls = 0;
  const { server, port } = await listen({
    cvProfile: jordan,
    answer: async () => {
      providerCalls++;
      return JSON.stringify({
        selectedEvidenceIds: selectedIds,
        emphasisOrder: ['ai_engineering', 'architecture', 'core_stack', 'distributed', 'collaboration'],
        includeEducation: true,
        includeProjects: true,
      });
    },
  });
  try {
    const jsonHeaders = { 'content-type': 'application/json' };

    // F09: Missing useAi or useAi=false MUST NOT call AI provider (0 calls)
    const omitted = await httpRequest(port, 'POST', '/api/cv/align', {
      headers: jsonHeaders,
      body: JSON.stringify({ job: SYNTHETIC_JOBS.principalEpsilonSynthetic }),
    });
    assert.equal(omitted.status, 200);
    assert.equal(providerCalls, 0);

    const explicitFalse = await httpRequest(port, 'POST', '/api/cv/align', {
      headers: jsonHeaders,
      body: JSON.stringify({ job: SYNTHETIC_JOBS.principalEpsilonSynthetic, useAi: false }),
    });
    assert.equal(explicitFalse.status, 200);
    assert.equal(providerCalls, 0);

    // F09: Explicit useAi=true calls provider exactly once
    const explicitTrue = await httpRequest(port, 'POST', '/api/cv/align', {
      headers: jsonHeaders,
      body: JSON.stringify({ job: SYNTHETIC_JOBS.principalEpsilonSynthetic, useAi: true }),
    });
    assert.equal(explicitTrue.status, 200);
    assert.equal(explicitTrue.headers['cache-control'], 'no-store');
    assert.equal(providerCalls, 1);
    const payload = JSON.parse(explicitTrue.body.toString('utf8'));
    assert.equal(payload.aiRefinement.usedAi, true);
    assert.equal(payload.cv.validation.canExport, true);

    // F05: Server rejects tampered CV (altered employer) with 422 factual_validation_failed
    const tamperedCv = structuredClone(payload.cv);
    tamperedCv.experiences[0].company = 'Tampered Employer Inc';
    const blockedPdf = await httpRequest(port, 'POST', '/api/cv/pdf', {
      headers: jsonHeaders,
      body: JSON.stringify({ cv: tamperedCv, job: SYNTHETIC_JOBS.principalEpsilonSynthetic }),
    });
    assert.equal(blockedPdf.status, 422);
    assert.equal(JSON.parse(blockedPdf.body.toString('utf8')).code, 'factual_validation_failed');

    // F05: Server allows exporting truthful CV even when job has unsupported gaps (Sybase, Apache)
    const okPdf = await httpRequest(port, 'POST', '/api/cv/pdf', {
      headers: jsonHeaders,
      body: JSON.stringify({ cv: payload.cv, job: SYNTHETIC_JOBS.principalEpsilonSynthetic }),
    });
    assert.equal(okPdf.status, 200);
    assert.equal(okPdf.body.subarray(0, 5).toString(), '%PDF-');

    // F10: Verify multi-line long title & long contact column do not collide with PROFESSIONAL SUMMARY
    const longHeaderCv = structuredClone(payload.cv);
    longHeaderCv.identity.title = 'Senior Software Engineer — Architecture & Distributed Systems · AI-Assisted Software Engineering';
    longHeaderCv.identity.phones = ['+55 11 90000-1001', '+55 11 90000-2002'];
    const pdfBuf = await createCvPdf(longHeaderCv);
    const pages = await extractPdfPages(pdfBuf);
    const page1Items = pages[0].items;
    const summaryHeading = page1Items.find(item => item.str.includes('PROFESSIONAL SUMMARY'));
    assert.ok(summaryHeading, 'Expected PROFESSIONAL SUMMARY heading on page 1');
    // Every header line (above summaryHeading in the top band) must sit cleanly above summaryHeading with >= 10pt separation
    const headerLines = page1Items.filter(item =>
      item.str.trim() &&
      item !== summaryHeading &&
      item.y >= summaryHeading.y - 5
    );
    assert.ok(headerLines.length >= 4, `Expected multi-line header items, got ${headerLines.length}`);
    const lowestHeaderY = Math.min(...headerLines.map(i => i.y));
    assert.ok(
      lowestHeaderY - summaryHeading.y >= 10,
      `Expected >=10pt separation between header bottom (${lowestHeaderY.toFixed(2)}) and PROFESSIONAL SUMMARY (${summaryHeading.y.toFixed(2)})`
    );
  } finally {
    server.close();
  }
});
