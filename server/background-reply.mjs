import { candidateText, candidatePattern } from './private-data.mjs';
import { LEGACY_COMPATIBILITY, missingCandidateReply } from './private-data.mjs';
import { CV_PROFILE, PERSONAL, TUNING } from './private-data.mjs';
import { preparationSection, preparedFactReply } from './preparation-reply.mjs';

const educationChoiceAnswer = PERSONAL.find(entry => entry.id === 'education_choice')?.a || '';

/** Perguntas curtas sobre formação e residência usam o perfil confirmado, sem inferir datas. */
export function backgroundReply(params) {
  if (!LEGACY_COMPATIBILITY) return null;
  if (params.mode !== 'interview' || params.language !== 'en') return null;
  const allowPrivate = params.allowPrivateDataset !== false;
  const q = params.question;
  const postgraduate = /\b(?:post[ -]?graduat(?:e|ion)|postgraduate studies|specialization)\b/i.test(q);
  if (postgraduate && /\b(?:why|motivated|motivation|made you)\b/i.test(q)) return null; // motivação tem fluxo próprio
  if (!postgraduate && /\bwhy\b.{0,35}\b(?:choose|chose|pick(?:ed)?|select(?:ed)?|study|studied)\b.{0,45}\b(?:major|school|university|college|course|degree|program)\b/i.test(q)) {
    const custom = preparationSection(params.playbook, ['Education choice', 'Major choice', 'School choice']);
    const answer = custom || (allowPrivate ? educationChoiceAnswer : '');
    if (answer) {
      return preparedFactReply(answer, 'education_choice', custom ? { provenance: 'Playbook da preparação ativa' } : {});
    }
  }
  if (postgraduate && /\b(?:your|you)\b/i.test(q) && /\b(?:projects?|assignments?|thesis|dissertations?)\b/i.test(q)) {
    const confirmed = preparationSection(params.playbook, ['Confirmed postgraduate project']);
    if (confirmed) return preparedFactReply(confirmed, 'postgraduate_project', { provenance: 'Projeto confirmado na preparação ativa' });
    if (allowPrivate) return { source: 'needs-source', intent: 'postgraduate_project', answer: candidateText("background-reply-s1") };
  }
  if (!allowPrivate) return null;
  if (postgraduate && /\b(?:your|you|how about|what about)\b/i.test(q) && !/\b(?:projects?|assignments?|thesis|dissertations?|implemented|built)\b/i.test(q)) {
    const course = CV_PROFILE.education.find(item => item.status === 'Currently pursuing');
    if (!course) return null;
    return preparedFactReply(candidateText("background-reply-t2", [course.startDate,course.expectedCompletion]), 'postgraduate_education');
  }
  if (/\b(?:how about|what about|tell me about) your (?:degree|undergraduate (?:degree|education))\b|\bwhat (?:is|was) your (?:degree|undergraduate degree)\b/i.test(q)) {
    const course = CV_PROFILE.education.find(item => candidatePattern("background-reply-r3").test(item.institution));
    const year = course?.dates.match(/\d{4}$/)?.[0];
    if (!course || !year) return null;
    return preparedFactReply(candidateText("background-reply-t4", [course.course,year]), 'undergraduate_education');
  }
  const residenceRule = TUNING.residence;
  if (residenceRule) {
    const residence = CV_PROFILE.residenceHistory?.find(item => item.country === residenceRule.country && item.status === 'user-confirmed');
    if (!residence) return null;
    const escape = value => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const stayIntent = residenceRule.intents?.stay || 'residence_stay', returnIntent = residenceRule.intents?.return || 'residence_return';
    if (new RegExp('\\b(?:did you live|have you lived|how long did you (?:live|stay)|were you living) in ' + escape(residenceRule.country) + '\\b', 'i').test(q)) {
      return preparedFactReply(`${/how long/i.test(q) ? '' : 'Yes, '}I lived in ${residenceRule.country} for ${residence.approximateDuration}.`, stayIntent, { provenance: `Confirmação do usuário em ${residence.confirmedOn}` });
    }
    const returnQuestion = /\bwhy did you (?:return|come back|move back|leave)\b/i.test(q);
    const terms = [residenceRule.country, ...(residenceRule.contextTerms || [])].map(escape).join('|');
    const residenceContext = new RegExp('\\b(?:' + terms + ')\\b', 'i').test(q) || params.history?.at(-1)?.intent === stayIntent;
    if (returnQuestion && residenceContext && Array.isArray(residenceRule.returnParts) && residenceRule.returnParts.length === 3) {
      const [before, middle, after] = residenceRule.returnParts;
      return preparedFactReply(`${before}${residence.returnReason}${middle}${residence.remoteArrangement}${after}`, returnIntent, { provenance: `Confirmação do usuário em ${residence.confirmedOn}` });
    }
  }
  return null;
}
