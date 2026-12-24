import { candidateText, candidatePattern } from './private-data.mjs';
import { LEGACY_COMPATIBILITY, missingCandidateReply } from './private-data.mjs';
import { behavioralReply } from './behavioral-reply.mjs';
import { companyScopedReply, diagnose } from './company-scope.mjs';
import { questionBlockReply } from './question-block.mjs';
import { projectExperienceReply } from './project-experience.mjs';
import { candidateExperienceReply } from './candidate-experience.mjs';
import { interviewInputReply } from './interview-input.mjs';
import { screeningReply } from './screening-reply.mjs';
import { careerOverviewReply } from './preparation-reply.mjs';
import { matchPrepared } from './prepared.mjs';
import { isImprovementFollowUp, isBenefitFollowUp, isContextualFollowUp, isStoryFollowUp, isScopedRoleFollowUp, needsAntecedentClarification, isCompatibleAntecedent, resolveFollowUpAntecedent, isCrossOpportunityAntecedent } from '../shared/followup.mjs';
import { splitCompoundQuestions, isCodingQuestion } from '../shared/question.mjs';
import { isShortClarifier, questionTopic } from '../shared/clarifiers.mjs';
import { processConfirmationReply, workTermsReply, operationalSocialReply } from './candidate-facts.mjs';
const improvementAnswer = candidateText("conversation-s1");

function isDedicatedMultiPartPrompt(text) {
  if (/\b(?:who are you|tell me about yourself)\b/i.test(text) && /\bwhat have you studied\b/i.test(text)) return true;
  if (/strength/i.test(text) && /(?:weakness|area.{0,20}improv|working.{0,20}improv|development area|improvement area)/i.test(text)) return true;
  if (/\bchange jobs\b/i.test(text) && /\b(?:can you start|questions)\b/i.test(text)) return true;
  return false;
}

function compoundConversationReply(params) {
  if (params._compoundGuard || params.mode !== 'interview' || params.language !== 'en') return null;
  const text = String(params.question || '');
  if (isDedicatedMultiPartPrompt(text)) return null;
  const parts = splitCompoundQuestions(text);
  if (parts.length < 2 || parts.length > 3) return null;
  if (parts.some(s => isShortClarifier(s) || isCodingQuestion(s))) return null;
  if (parts.slice(1).some(s => isContextualFollowUp(s) || needsAntecedentClarification(s))) return null;
  const topics = [...new Set(parts.map(questionTopic).filter(Boolean))];
  if (topics.length === 1 && parts.every(s => questionTopic(s) === topics[0])) return null;
  const replies = parts.map(part => conversationReply({ ...params, question: part, _compoundGuard: true }));
  if (!replies.every(r => r && r.answer && r.source !== 'needs-context' && r.source !== 'needs-story' && r.intent !== 'clarification')) return null;
  const unique = [...new Map(replies.map(r => [r.intent || r.answer, r])).values()];
  if (unique.length < 2) return null;
  return {
    answer: unique.map(r => r.answer).join('\n\n'),
    source: unique.every(r => r.source === 'prepared') ? 'prepared' : unique.some(r => r.source === 'prepared') ? 'prepared' : unique[0].source,
    intent: 'compound_answer',
    intents: unique.map(r => r.intent).filter(Boolean),
    kind: unique.every(r => r.kind === 'personal') ? 'personal' : 'concept',
    confidence: Math.min(...unique.map(r => r.confidence ?? 0.95)),
    latencyMs: 1,
    provenance: [...new Set(unique.map(r => r.provenance).filter(Boolean))].join(' · ')
  };
}

/** Resolve a continuação de pontos a melhorar a partir do assunto anterior, sem buscar ferramentas no CV. */
export function conversationReply(params) {
  const processConfirm = processConfirmationReply(params);
  if (processConfirm) return processConfirm;
  const workTerms = workTermsReply(params);
  if (workTerms) return workTerms;
  const social = operationalSocialReply(params);
  if (social) return social;
  if (!LEGACY_COMPATIBILITY) return null;
  const allowPrivate = params.allowPrivateDataset !== false;
  const overview = careerOverviewReply(params, allowPrivate ? matchPrepared : null);
  if (overview) return overview;
  const input = interviewInputReply(params);
  if (input) return input;
  const compound = compoundConversationReply(params);
  if (compound) return compound;
  const behavioral = behavioralReply(params);
  if (behavioral) return behavioral;
  // Preserve actual antecedent for contextual/story follow-ups (examples, contributions, validation)
  // rather than letting static project/question-block handlers hijack them.
  if (params.mode === 'interview' && params.history?.length
    && !isImprovementFollowUp(params.question) && !isBenefitFollowUp(params.question)
    && (isContextualFollowUp(params.question) || isStoryFollowUp(params.question) || isScopedRoleFollowUp(params.question))) {
    const activeHistory = params.history.filter(turn => !isCrossOpportunityAntecedent(turn, params));
    if (resolveFollowUpAntecedent(params.question, activeHistory, matchPrepared)) return null;
  }
  if (allowPrivate) {
    const boundary = candidateExperienceReply(params);
    if (boundary) return boundary;
    const project = projectExperienceReply(params);
    if (project) return project;
  }
  const screening = screeningReply(params);
  if (screening) return screening;
  const block = questionBlockReply(params);
  if (block) return block;
  if (allowPrivate) {
    const scoped = companyScopedReply(params);
    if (scoped) { diagnose({ stage: 'reply', strategy: scoped.strategy, company: scoped.company, records: scoped.records, source: scoped.source, ai: false }); return scoped; }
  }
  if (!allowPrivate) return null;
  if (params.mode !== 'interview' || !(isImprovementFollowUp(params.question) || isBenefitFollowUp(params.question))) return null;
  const history = params.history || [];
  const last = history.at(-1);
  const compatibleWeakness = isImprovementFollowUp(params.question) && (isCompatibleAntecedent(params.question, last, matchPrepared) ||
    (isCompatibleAntecedent(last?.question, last, matchPrepared) && isImprovementFollowUp(last.question) && history.slice(0, -1).some(turn => isCompatibleAntecedent(params.question, turn, matchPrepared))));
  if (compatibleWeakness) {
    return { answer: params.language === 'pt' ? candidateText("conversation-s2") : improvementAnswer, source: 'prepared', intent: 'weaknesses', kind: 'personal',
      confidence: 0.99, followUp: true, latencyMs: 1 };
  }
  if (isBenefitFollowUp(params.question) && isCompatibleAntecedent(params.question, last, matchPrepared)) {
    return { answer: params.language === 'pt'
      ? candidateText("conversation-s3")
      : candidateText("conversation-s4"),
      source: 'prepared', intent: 'strengths', kind: 'personal', confidence: 0.99, followUp: true, latencyMs: 1 };
  }
  return { answer: params.language === 'pt' ? candidateText("conversation-s5")
    : 'Could you clarify which previous point you mean?', source: 'needs-context', intent: 'clarification', latencyMs: 1 };
}
