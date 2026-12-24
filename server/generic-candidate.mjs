import { careerOverviewReply, preparationSection, matchCompanyKnowledgeSection, matchPlaybookExperienceSection } from './preparation-reply.mjs';
import { isQualityEngineeringJob } from '../shared/opportunity.mjs';
import { classifyQuestion, retrieveContext, isGeneralStackQuery } from './context.mjs';
import { missingCandidateReply } from './private-data.mjs';
import { isPersonalIntent } from '../shared/deepen.mjs';
import { extractQuestions, splitCompoundQuestions, isCodingQuestion } from '../shared/question.mjs';
import { detectCoding } from '../shared/coding.mjs';
import { isShortClarifier, questionTopic } from '../shared/clarifiers.mjs';
import { isBenefitFollowUp, isImprovementFollowUp, isContextualFollowUp, isStoryFollowUp, isCompatibleAntecedent, resolveFollowUpAntecedent, needsAntecedentClarification, antecedentClarificationReply, isCrossOpportunityAntecedent } from '../shared/followup.mjs';
import { storyUngrounded, topicTerms } from './interview.mjs';
import { sensitiveFactTopic, isHistoricalEmploymentQuestion, isContextualMistakeQuestion, isCurrentCompensationQuestion, currentCompensationGapAnswer, formatCompensationWithUnitClarification, processConfirmationReply, workTermsReply, isWorkTermsQuestion, operationalSocialReply, isVacationAvailabilityQuestion, vacationGapAnswer, availabilityEvidence, factSupported, factGapAnswer, credentialGapReply, detectFalsePremise, technologyGap, explicitNegativeBoundary, explicitNegativeCredential, honestBoundaryReply, stripNegativeExperienceLines } from './candidate-facts.mjs';
const sections = [
  [/about yourself|who are you|introduc|professional background/i, ['Professional introduction','Elevator pitch']],
  [/current (?:role|project|job)|currently working|\byour (?:recent |last )?project\b/i, ['Current role','Current project']],
  [/\byour (?:current |recent )?architecture\b|\barchitecture of your\b/i, ['Architecture','System architecture','Current architecture','Current project']],
  [/\b(?:why\s+(?:did|have|'d|would)\s+(?:you|he|she|they|we|ya|u)\s+(?:leave|left|depart)|what\s+(?:made|led)\s+(?:you|he|she|they|him|her|them)\s+(?:to\s+)?(?:leave|left)|reason.*(?:leaving|left|departing))\b.{0,45}\b(?:previous|last|former|prior|past)\s+(?:position|role|job|company|employer)\b|\bwhy\b.{0,30}\b(?:leave|left|leaving)\b.{0,35}\b(?:your|the)\s+(?:previous|last|former|prior|past)\s+(?:position|role|job|company|employer)\b/i, ['Previous departure','Reason for leaving previous role','Why I left my previous role']],
  [/\bwhy (?:are you|do you feel) interested in (?:this|the) (?:opportunity|position|job)\b|\bwhat interests you about (?:this|the) (?:opportunity|position|job)\b|\bwhy (?:did you|what made you) apply\b/i, ['Target role motivation','Role motivation','Company and role motivation']],
  [/why.*(?:change|leave|leaving)/i, ['Reason for change','Why change']],
  [/strength/i, ['Strengths']], [/weakness|development area/i, ['Development areas','Weaknesses']],
  [/education|studied|degree/i, ['Education','Education choice']], [/salary|compensation|(?:your|hourly|expected|target)\s+(?:hourly\s+|expected\s+|target\s+)?rate\b(?!\s*limit)|\brate\b.{0,20}\b(?:negotiable|flexible|open)\b/i, ['Confirmed compensation','Expected compensation','Confirmed compensation and schedule']],
  [/\b(?:availability|start\s+date|notice\s+period)\b|\b(?:when|how soon)\b(?![^?]{0,35}\b(?:did\s+you|have\s+you|were\s+you|started|joined|began|working\s+with|your\s+career|your\s+(?:current|previous|last|former|prior)\s+(?:company|employer|role|job|project))\b).{0,35}\b(?:start|join)\b/i, ['Confirmed availability','Availability','Start date','Notice period']],
  [/conflict|disagree/i, ['Conflict or disagreement','Disagreement story','Conflict story']],
  [/\bmistake\b/i, ['Mistake story','Mistake and recovery']],
  [/deadline|pressure|stress/i, ['Deadline story','Stress story']],
  [/\b(?:challeng(?:e|ing)|difficult\s+(?:situation|problem|project|challenge)|toughest|hardest)\b/i, ['Difficult situation','Challenge story']]
];
const isPersonalTurn = turn => {
  if (!turn) return false;
  if (turn.intent === 'concept' || turn.intent === 'coding') return false;
  const q = turn.rootQuestion || turn.question || '';
  return isPersonalIntent(turn.intent) ||
    isPersonalIntent(turn.rootIntent) ||
    ['candidate_information', 'strengths', 'weaknesses', 'another_development_area'].includes(turn.intent) ||
    isPersonalIntent(classifyQuestion(q));
};
export function isCandidateRequest(params) {
  if (params.mode === 'meeting') return false;
  if (params.mode === 'coding' && detectCoding(params.question, { preferred: params.codingLanguage, session: params.codingSession, force: true }).coding) return false;
  // Pay, years, credentials and employment history are candidate facts even when the wording looks like a "concept" question.
  if (sensitiveFactTopic(params.question)) return true;
  if (isWorkTermsQuestion(params.question)) return true;
  if (isBenefitFollowUp(params.question) || isImprovementFollowUp(params.question) || isStoryFollowUp(params.question)) return true;
  const last = params.history?.at(-1);
  if (isContextualFollowUp(params.question) && (isPersonalTurn(last) || /\byour\b/i.test(params.question) || (needsAntecedentClarification(params.question) && !isCompatibleAntecedent(params.question, last)))) return true;
  const intent=classifyQuestion(params.question);
  if (intent==='concept'||intent==='coding') return false;
  return ['intro','motivation','experience','behavioral'].includes(intent) ||
    /\b(?:you|your|yourself|career|salary|experience|voc[eê]|sua?|carreira)\b/i.test(params.question) ||
    isPersonalTurn(last);
}
/**
 * Is there candidate-OWNED evidence (resume or playbook) for this personal question? Retrieval mirrors what the answer pipeline
 * would send to the model, but only the resume and playbook excerpts count: the job description states what the employer
 * wants, so it can never show that the candidate has a skill, title, salary or achievement.
 * No model and no extra dependency: one local BM25 pass over text the pipeline would retrieve anyway.
 */
export function hasCandidateEvidence({ question, resume = '', job = '', playbook = '' }) {
  const sources = `${resume}\n\n${playbook}`;
  const found = retrieveContext({ question, resume, job, playbook });
  const excerpt = `${found.resume}\n${found.playbook}`.trim();
  const topic = sensitiveFactTopic(question);
  if (topic && !factSupported(topic, question, sources, excerpt)) return false;
  if (technologyGap(question, sources).length) return false;
  if (!topic && explicitNegativeBoundary(question, sources)) return false;
  if (topic) return true;
  if (isGeneralStackQuery(question)) {
    const positive = stripNegativeExperienceLines(`${found.resume}\n${found.playbook}`).trim();
    return Boolean(positive);
  }
  // A question with no subject of its own ("Why do you want this role?", "Describe your project.") is only supported by material
  // that directly matches the question's own terms (not generic behavioral expansion terms like "story"/"result"). Intros may use the resume.
  if (!topicTerms(question).length) {
    if (found.intent === 'intro') return Boolean(excerpt);
    const headings = sections.find(([pattern]) => pattern.test(question))?.[1];
    if (headings && preparationSection(playbook, headings)) return true;
    if (found.intent === 'motivation' && preparationSection(playbook, ['Why this role', 'Target role motivation', 'Role motivation', 'Company motivation', 'Why this company', 'Company and role motivation'])) return true;
    const direct = retrieveContext({ question, resume: '', job: '', playbook }, { intent: 'experience' });
    return Boolean(direct.playbook.trim());
  }
  return Boolean(excerpt) && !storyUngrounded(question, excerpt);
}

function topicPreparedReply(topic, params, match, followUp = false) {
  const headings = topic === 'strengths' ? ['Strengths'] : ['Development areas', 'Weaknesses'];
  const section = preparationSection(params.playbook, headings);
  if (section) return { answer: section, source: 'prepared', intent: topic, kind: 'personal', allowDeepen: false, followUp, provenance: 'Active user-provided playbook' };
  const probe = topic === 'strengths' ? 'What are your strengths?' : 'What are your weaknesses?';
  const found = match?.(probe);
  if (found?.mode === 'direct') return { ...found, source: 'prepared', allowDeepen: false, followUp };
  return null;
}

/** Returns a deterministic reply, or null when the question is grounded and should continue through the normal answer pipeline. */
export function genericCandidateReply(params, match) {
  const overview = careerOverviewReply(params, match);
  if (overview) return overview;
  const earlyProcessConfirm = processConfirmationReply(params);
  if (earlyProcessConfirm) return earlyProcessConfirm;
  const earlyWorkTerms = workTermsReply(params);
  if (earlyWorkTerms) return earlyWorkTerms;
  const earlySocial = operationalSocialReply(params);
  if (earlySocial) return earlySocial;
  if (!params._compoundGuard && params.mode === 'interview' && params.language === 'en') {
    const clauses = splitCompoundQuestions(params.question);
    if (clauses.length >= 2 && clauses.length <= 3
      && !clauses.some(s => isShortClarifier(s) || isCodingQuestion(s))
      && !clauses.slice(1).some(s => isContextualFollowUp(s) || needsAntecedentClarification(s))) {
      const sentTopics = [...new Set(clauses.map(questionTopic).filter(Boolean))];
      const sameSingleTopic = sentTopics.length === 1 && clauses.every(s => questionTopic(s) === sentTopics[0]);
      if (!sameSingleTopic) {
        const subReplies = clauses.map(clause => genericCandidateReply({ ...params, question: clause, _compoundGuard: true }, match));
        if (subReplies.every(r => r && r.answer && (r.source === 'prepared' || r.source === 'needs-source' || r.source === 'no-experience'))) {
          const unique = [...new Map(subReplies.map(r => [r.answer, r])).values()];
          if (unique.length >= 2) {
            return {
              answer: unique.map(r => r.answer).join('\n\n'),
              source: unique.some(r => r.source === 'prepared') ? 'prepared' : unique[0].source,
              intent: 'compound_answer',
              intents: unique.map(r => r.intent).filter(Boolean),
              kind: 'personal',
              allowDeepen: false,
              provenance: [...new Set(unique.map(r => r.provenance).filter(Boolean))].join(' · ')
            };
          }
        }
      }
    }
  }
  const parts = extractQuestions(params.question, { requireTerminal: false });
  const topics = [...new Set(parts.map(questionTopic).filter(Boolean))];
  if (parts.length > 1 && topics.length === 1 && (topics[0] === 'strengths' || topics[0] === 'weaknesses')) {
    const compound = topicPreparedReply(topics[0], params, match);
    if (compound) return compound;
  }
  const falsePremise = detectFalsePremise(params.question, `${params.resume || ''}\n\n${params.playbook || ''}`, { language: params.language });
  if (falsePremise) {
    return {
      answer: falsePremise.text,
      source: falsePremise.source,
      intent: falsePremise.intent,
      kind: 'personal',
      allowDeepen: false,
      latencyMs: 1,
      ...(falsePremise.verificationNote ? { verificationNote: falsePremise.verificationNote } : {}),
    };
  }
  const activeHistory = (params.history || []).filter(turn => !isCrossOpportunityAntecedent(turn, params));
  const last = resolveFollowUpAntecedent(params.question, activeHistory, match) || activeHistory.at(-1);
  if (isBenefitFollowUp(params.question)) {
    if (!isCompatibleAntecedent(params.question, last, match)) return antecedentClarificationReply(params.language);
    return topicPreparedReply('strengths', params, match, true) || missingCandidateReply();
  }
  if (isImprovementFollowUp(params.question)) {
    const continues = isCompatibleAntecedent(params.question, last, match) ||
      (isCompatibleAntecedent(last?.question, last, match) && isImprovementFollowUp(last.question) &&
        activeHistory.slice(0, -1).some(turn => isCompatibleAntecedent(params.question, turn, match)));
    if (!continues) return antecedentClarificationReply(params.language);
    return topicPreparedReply('weaknesses', params, match, true) || missingCandidateReply();
  }
  const lastKnown = last && match?.(last.rootQuestion || last.question);
  const lastPersonal = isPersonalTurn(last) || lastKnown?.kind === 'personal';
  if (isStoryFollowUp(params.question)) {
    if (!isCompatibleAntecedent(params.question, last, match) || !lastPersonal) return antecedentClarificationReply(params.language);
    return hasCandidateEvidence({ ...params, question: `${last.question} ${params.question}` }) ? null : missingCandidateReply();
  }
  if (needsAntecedentClarification(params.question) && !isCompatibleAntecedent(params.question, last, match)) {
    return antecedentClarificationReply(params.language);
  }
  if (isContextualFollowUp(params.question) && isCompatibleAntecedent(params.question, last, match)) {
    if (!lastPersonal && !/\byour\b/i.test(params.question)) return null;
    return hasCandidateEvidence({ ...params, question: `${last.question} ${params.question}` }) ? null : missingCandidateReply();
  }
  // Current salary must remain strictly separate from expected compensation.
  if (isCurrentCompensationQuestion(params.question)) {
    const confirmedCurrent = preparationSection(params.playbook, ['Confirmed current compensation', 'Confirmed current salary']);
    if (confirmedCurrent) return { answer: confirmedCurrent, source: 'prepared', intent: 'current_salary', kind: 'personal', allowDeepen: false, provenance: 'Active user-provided playbook' };
    return { answer: currentCompensationGapAnswer(), source: 'needs-source', intent: 'current_salary', kind: 'personal', allowDeepen: false };
  }
  if (sensitiveFactTopic(params.question) === 'compensation') {
    const confirmedComp = preparationSection(params.playbook, ['Confirmed compensation', 'Expected compensation', 'Confirmed compensation and schedule']);
    if (confirmedComp) {
      return { answer: formatCompensationWithUnitClarification(confirmedComp, params.question), source: 'prepared', intent: 'hourly_rate', kind: 'personal', allowDeepen: false, provenance: 'Active user-provided playbook' };
    }
  }
  if (isVacationAvailabilityQuestion(params.question)) {
    const confirmedVac = preparationSection(params.playbook, ['Confirmed vacation', 'Planned vacation', 'Vacation', 'Time off', 'PTO'])
      || preparationSection(params.playbook, ['Confirmed availability', 'Availability']);
    if (confirmedVac && availabilityEvidence(confirmedVac, params.question).length > 0) {
      return { answer: confirmedVac, source: 'prepared', intent: 'start_date', kind: 'personal', allowDeepen: false, provenance: 'Active user-provided playbook' };
    }
    return { answer: vacationGapAnswer(), source: 'needs-source', intent: 'start_date', kind: 'personal', allowDeepen: false };
  }
  // Active user-selected playbook takes precedence over bundled profile facts.
  const companyKnowledge = matchCompanyKnowledgeSection(params.question, params.playbook, params.job);
  if (companyKnowledge) {
    return { answer: companyKnowledge, source: 'prepared', intent: 'about_company', kind: 'personal', allowDeepen: false, provenance: 'Active user-provided playbook' };
  }
  const headings = sections.find(([pattern, titles]) => {
    if (!pattern.test(params.question)) return false;
    if (titles[0] === 'Confirmed availability' && isHistoricalEmploymentQuestion(params.question)) return false;
    if (titles[0] === 'Mistake story' && isContextualMistakeQuestion(params.question)) return false;
    return true;
  })?.[1];
  const section = headings && preparationSection(params.playbook, headings);
  if (section) {
    if (headings[0] === 'Confirmed availability') {
      const verifiedAvail = availabilityEvidence(`Confirmed availability:\n${section}`, params.question);
      if (verifiedAvail.length) {
        return { answer: verifiedAvail.join(' '), source: 'prepared', intent: 'start_date', kind: 'personal', allowDeepen: false, provenance: 'Active user-provided playbook' };
      }
      return { answer: factGapAnswer('availability'), source: 'needs-source', intent: 'start_date', kind: 'personal', allowDeepen: false };
    }
    return { answer: section, source: 'prepared', intent: 'candidate_information', kind: 'personal', allowDeepen: false, provenance: 'Active user-provided playbook' };
  }
  const semanticIntent = classifyQuestion(params.question);
  if (semanticIntent === 'intro') {
    const introSection = preparationSection(params.playbook, ['Professional introduction', 'Elevator pitch', 'Career journey']);
    if (introSection) return { answer: introSection, source: 'prepared', intent: 'intro', kind: 'personal', allowDeepen: false, provenance: 'Active user-provided playbook' };
  }
  if (semanticIntent === 'motivation'
    && !/\b(?:why should (?:we|i) hire|why hire|what (?:can|do) you (?:bring|offer)|why (?:did|have|would) (?:you|he|she|they|we) (?:choose|leave|left)|(?:leave|leaving|left|depart(?:ed|ing)?)\b.{0,40}\b(?:previous|last|former|prior|past|current)\s+(?:position|role|job|company|employer|project)|considering (?:a )?change|looking for (?:a )?new)\b/i.test(params.question)) {
    const companyFocused = /\b(?:this|our|the)\s+(?:company|team|organization)\b|\b(?:work|join)\s+(?:here|us|with us|for us)\b/i.test(params.question);
    const motSection = preparationSection(params.playbook, companyFocused
      ? ['Company motivation', 'Why this company', 'Target role motivation', 'Role motivation', 'Company and role motivation']
      : ['Target role motivation', 'Role motivation', 'Company and role motivation']);
    if (motSection) return { answer: motSection, source: 'prepared', intent: companyFocused ? 'why_company' : 'why_role', kind: 'personal', allowDeepen: false, provenance: 'Active user-provided playbook' };
  }
  const topic = sensitiveFactTopic(params.question);
  const found=match(params.question);
  const skipGenericWhyRole = found?.intent === 'why_role' && Boolean(String(params.job || '').trim()) && !isQualityEngineeringJob(params.job);
  if(found?.mode==='direct' && !skipGenericWhyRole && found.intent !== 'salary' && found.intent !== 'start_date' && topic !== 'compensation' && topic !== 'availability')return {...found,source:'prepared',allowDeepen:false};
  if(headings?.includes('Professional introduction')&&params.resume?.trim()) return {
    answer:params.resume.trim().slice(0,1500),source:'prepared',intent:'candidate_information',kind:'personal',allowDeepen:false,provenance:'Active user-provided resume; no inferred facts'
  };
  const ownSources = `${params.resume || ''}\n\n${params.playbook || ''}`;
  if (topic === 'compensation' && !factSupported('compensation', params.question, ownSources)) {
    return { answer: factGapAnswer('compensation'), source: 'needs-source', intent: 'candidate_information', kind: 'personal', allowDeepen: false };
  }
  if (topic === 'availability') {
    const verifiedAvail = availabilityEvidence(params.playbook || '', params.question);
    if (verifiedAvail.length) {
      return { answer: verifiedAvail.join(' '), source: 'prepared', intent: 'start_date', kind: 'personal', allowDeepen: false, provenance: 'Active user-provided playbook' };
    }
    if (!factSupported('availability', params.question, ownSources)) {
      return { answer: factGapAnswer('availability'), source: 'needs-source', intent: 'start_date', kind: 'personal', allowDeepen: false };
    }
  }
  if (topic === 'credential' && !factSupported('credential', params.question, ownSources)) {
    const negCred = explicitNegativeCredential(params.question, ownSources);
    if (negCred) {
      const article = /^[aeiou]/i.test(negCred.subject) ? 'an' : 'a';
      return {
        answer: params.language === 'pt'
          ? `Não possuo a certificação ${negCred.subject}.`
          : `I don't hold ${article} ${negCred.subject} certification.`,
        source: 'needs-source', intent: 'candidate_information', kind: 'personal', allowDeepen: false, boundaryKind: 'none'
      };
    }
    const credGap = credentialGapReply(params.question, ownSources, params.language);
    return {
      answer: credGap.text,
      source: 'needs-source',
      intent: 'candidate_information',
      kind: 'personal',
      allowDeepen: false,
      ...(credGap.verificationNote ? { verificationNote: credGap.verificationNote } : {}),
    };
  }
  const negBoundary = topic !== 'compensation' && topic !== 'credential' && !isGeneralStackQuery(params.question) ? explicitNegativeBoundary(params.question, ownSources) : null;
  if (negBoundary) {
    return {
      answer: honestBoundaryReply(negBoundary, params.language),
      source: 'needs-source', intent: 'experience', kind: 'personal', allowDeepen: false, boundaryKind: negBoundary.kind
    };
  }
  const playbookExp = matchPlaybookExperienceSection(params.question, params.playbook);
  if (playbookExp) {
    return { answer: playbookExp, source: 'prepared', intent: 'experience', kind: 'personal', allowDeepen: false, provenance: 'Active user-provided playbook' };
  }
  return hasCandidateEvidence(params) ? null : missingCandidateReply();
}
