import { candidateText, candidatePattern } from './private-data.mjs';
import { LEGACY_COMPATIBILITY, missingCandidateReply } from './private-data.mjs';
import { backgroundReply } from './background-reply.mjs';
import { splitSentences } from '../shared/question.mjs';
import { PLAYBOOK_ANSWERS } from './private-data.mjs';
import { factReply, preparationSection, preparedFactReply } from './preparation-reply.mjs';
import { sensitiveFactTopic, isCurrentCompensationQuestion, currentCompensationGapAnswer, formatCompensationWithUnitClarification, processConfirmationReply, isVacationAvailabilityQuestion, vacationGapAnswer, availabilityEvidence, factSupported, factGapAnswer } from './candidate-facts.mjs';

const SOCIAL = /^(?:(?:hi|hello|hey)(?:\s+[\w'-]+)?|how are you(?: doing)?(?: today)?|thanks for (?:taking the time(?: to speak with me)?|joining(?: me)?)|(?:can|could) you hear me(?: (?:okay|ok|clearly|well))?)[?!.\s]*$/i;
const HEARING = /\b(?:can|could) you hear me\b/i;
const CONDITIONS = [
  ['contract_exclusivity', /\bexclusive (?:engagement|contract)\b|\b(?:comfortable with|accept|agree to) exclusivity\b|\b(?:client|engagement|contract)\b.{0,65}\bexclusivity\b/i,
    candidateText("screening-reply-s1")],
  ['hourly_rate', /\b(?:hourly rate|compensation expectations?|salary expectations?|(?:dollars|usd|eur|brl|reais) (?:per|an) hour)\b|\$\s*\d+(?:\.\d+)?\s*(?:\/\s*h(?:r|our)?\b|(?:per|an) hour\b)/i,
    candidateText("screening-reply-s2")],
  ['working_hours', /\b(?:working|available|overlap|business hours|schedule)\b.{0,85}\b(?:eastern time|u\.?s\.? business hours|time zones?)\b/i,
    candidateText("screening-reply-s3")],
  ['contract_arrangement', /\b(?:independent contractor|contractor arrangement|contract[- ]to[- ]hire)\b.{0,100}\b(?:comfortable|open to|work for you)|\b(?:comfortable|open to)\b.{0,90}\b(?:independent contractor|contractor arrangement|contract[- ]to[- ]hire)\b/i,
    candidateText("screening-reply-s4")]
];

/** Intenções de triagem que precisam de fatos pessoais ou de condições ainda abertas. */
export function screeningReply(params) {
  if (!LEGACY_COMPATIBILITY) return null;
  if (params.mode !== 'interview' || params.language !== 'en') return null;
  const question = params.question.replaceAll('’', "'");
  const sentences = splitSentences(question);
  // Encerramento não é convite para perguntas nem confirmação de termos da vaga.
  const allowPrivate = params.allowPrivateDataset !== false;
  const closing = /\b(?:thank you for your time|thanks for your time|nice (?:speaking|talking) (?:with|to) you|have a great (?:rest of your )?day|keep you (?:updated|posted))\b/i.test(question);
  const hasQuestion = /\?|\b(?:what|why|how|when|where) (?:is|are|did|do|would|could|about)|\b(?:can|could|would|do|did|have|are) you\b|\btell me\b/i.test(question);
  if (closing && !hasQuestion && allowPrivate) {
    return preparedFactReply(candidateText("screening-reply-s5"), 'closing', { provenance: 'Encerramento da conversa', kind: 'social', allowDeepen: false });
  }
  if (/^(?:got it|that makes sense|interesting|great|perfect)[.!\s]*$/i.test(question)) {
    return { source: 'needs-context', intent: 'acknowledgment', answer: 'Acknowledgment received. Wait for the next question.' };
  }
  const background = backgroundReply(params);
  if (background) return background;
  if (sentences.length && sentences.every(sentence => SOCIAL.test(sentence.trim()))) {
    const hearing = HEARING.test(question);
    const greeting = /\b(?:hi|hello|hey|how are you)\b/i.test(question);
    const answer = greeting ? `I'm doing well, thanks.${hearing ? ' Yes, I can hear you clearly.' : ''} How are you?`
      : hearing ? 'Yes, I can hear you clearly.' : 'Thanks for having me.';
    return preparedFactReply(answer, 'greeting', { provenance: 'Resposta de abertura', kind: 'social', allowDeepen: false });
  }

  const processConfirm = processConfirmationReply(params);
  if (processConfirm) return processConfirm;

  // Um convite para fazer perguntas pertence ao encerramento, mesmo se mencionar contrato ou valor.
  if (!/\b(?:do you have|have you got) any questions\b/i.test(question)) {
    // Salário atual e expectativa salarial são conceitos distintos: expectativa confirmada nunca expõe salário atual.
    if (isCurrentCompensationQuestion(question)) {
      const confirmedCurrent = preparationSection(params.playbook, ['Confirmed current compensation', 'Confirmed current salary']);
      if (confirmedCurrent) {
        return preparedFactReply(confirmedCurrent, 'current_salary', { provenance: 'Decisão confirmada na preparação ativa' });
      }
      return { source: 'needs-source', intent: 'current_salary', kind: 'personal', allowDeepen: false, answer: currentCompensationGapAnswer() };
    }
    if (sensitiveFactTopic(question) === 'compensation') {
      const confirmed = preparationSection(params.playbook, ['Confirmed compensation', 'Expected compensation', 'Confirmed compensation and schedule']);
      if (confirmed) {
        return preparedFactReply(formatCompensationWithUnitClarification(confirmed, question), 'hourly_rate', { provenance: 'Decisão confirmada na preparação ativa' });
      }
    }
    const condition = CONDITIONS.find(([, pattern]) => pattern.test(question));
    if (condition) {
      // Somente seções explicitamente confirmadas representam decisões do candidato.
      const titles = {
        contract_exclusivity: ['Confirmed exclusivity'],
        hourly_rate: ['Confirmed compensation', 'Expected compensation', 'Confirmed compensation and schedule'],
        working_hours: ['Confirmed working hours'],
        contract_arrangement: ['Confirmed contract arrangement']
      };
      const confirmed = preparationSection(params.playbook, titles[condition[0]]);
      const baseText = confirmed || (allowPrivate ? condition[2] : '');
      if (baseText) {
        const text = condition[0] === 'hourly_rate' ? formatCompensationWithUnitClarification(baseText, question) : baseText;
        return preparedFactReply(text, condition[0], {
          provenance: confirmed ? 'Decisão confirmada na preparação ativa' : 'Condições a confirmar'
        });
      }
    }
    if (sensitiveFactTopic(question) === 'compensation' && !factSupported('compensation', question, `${params.resume || ''}\n${params.playbook || ''}`)) {
      const currencyExpectation = /\b(?:us\s+dollars?|u\.?s\.?\s+dollars?|dollars?|usd|eur|euros?|gbp|pounds?|brl|reais|\$)\b/i.test(question)
        && /\bexpectations?\b/i.test(question);
      const fallbackRate = allowPrivate && currencyExpectation ? candidateText("screening-reply-s2") : '';
      if (fallbackRate && factSupported('compensation', question, fallbackRate)) {
        return preparedFactReply(formatCompensationWithUnitClarification(fallbackRate, question), 'hourly_rate', { provenance: 'Condições a confirmar' });
      }
      return { source: 'needs-source', intent: 'hourly_rate', kind: 'personal', allowDeepen: false, answer: factGapAnswer('compensation') };
    }
  }
  if (sensitiveFactTopic(question) === 'availability'
    || /\b(?:how soon|when)\b.{0,65}\b(?:available to start|could you start|can you start)\b/i.test(question)) {
    if (isVacationAvailabilityQuestion(question)) {
      const confirmedVac = preparationSection(params.playbook, ['Confirmed vacation', 'Planned vacation', 'Vacation', 'Time off', 'PTO'])
        || preparationSection(params.playbook, ['Confirmed availability', 'Availability']);
      if (confirmedVac && availabilityEvidence(confirmedVac, question).length > 0) {
        return preparedFactReply(confirmedVac, 'start_date', { provenance: 'Decisão confirmada na preparação ativa' });
      }
      return { source: 'needs-source', intent: 'start_date', kind: 'personal', allowDeepen: false, answer: vacationGapAnswer() };
    }
    const confirmed = preparationSection(params.playbook, ['Confirmed availability', 'Availability', 'Start date', 'Notice period']);
    if (confirmed && confirmed !== PLAYBOOK_ANSWERS.start_date?.a) {
      const verifiedAvail = availabilityEvidence(`Confirmed availability:\n${confirmed}`, question);
      if (verifiedAvail.length) {
        return preparedFactReply(verifiedAvail.join(' '), 'start_date', { provenance: 'Decisão confirmada na preparação ativa' });
      }
    }
    const playbookAvail = availabilityEvidence(params.playbook || '', question);
    if (playbookAvail.length) {
      return preparedFactReply(playbookAvail.join(' '), 'start_date', { provenance: 'Decisão confirmada na preparação ativa' });
    }
    return { source: 'needs-source', intent: 'start_date', kind: 'personal', allowDeepen: false, answer: factGapAnswer('availability') };
  }
  if (/\b(?:interviewing with other companies|interviewing elsewhere|other (?:interviews|interview processes)|other offers)\b/i.test(question)) {
    const confirmed = preparationSection(params.playbook, ['Other interviews', 'Interview status']);
    if (confirmed) return preparedFactReply(confirmed, 'other_interviews', { provenance: 'Playbook da preparação ativa' });
    if (allowPrivate) return { source: 'needs-source', intent: 'other_interviews', answer: candidateText("screening-reply-s7") };
  }
  if (/\b(?:prefer|looking ahead|moving (?:more )?deeply)\b/i.test(question) && /\bquality engineering\b/i.test(question)) {
    return factReply(params, 'career_focus', ['Career focus']);
  }
  if (/\b(?:quality engineering|test automation|sdet)\b/i.test(question) && /\b(?:fit|align|looking for|interested in)\b/i.test(question)) {
    return factReply(params, 'quality_career_fit', ['Quality engineering fit']);
  }
  if (/\b(?:post[ -]?graduat(?:e|ion)|specialization)\b/i.test(question) && /\b(?:why|motivated|motivation|made you)\b/i.test(question)) {
    return factReply(params, 'postgraduate_motivation', ['Postgraduate motivation']);
  }
  if (/\b(?:your experience|experience do you have|have you worked)\b/i.test(question) && /\b(?:automated testing|api testing|integration test(?:ing|s)?)\b/i.test(question)) {
    return factReply(params, 'testing_experience', ['Testing experience']);
  }
  if (/\b(?:your experience|worked in|your background)\b/i.test(question) && /\b(?:regulated industries|(?:healthcare|insurance|banking|finance|government|pharma\w*)\b.{0,65}\b(?:healthcare|insurance|banking|finance|government|pharma\w*))\b/i.test(question)) {
    return factReply(params, 'regulated_experience', ['Regulated industries']);
  }
  if (/\b(?:communicat\w*|working|speak\w*)\b.{0,18}\bin english\b/i.test(question) && /\b(?:comfortable|daily|based teams)\b/i.test(question)) {
    return factReply(params, 'english_proficiency', ['Working in English']);
  }
  if (/\b(?:what makes you open to|what is making you consider|what prompted you to explore)\b/i.test(question) && /\b(?:new|another) opportunity\b/i.test(question)) {
    return factReply(params, 'why_change', ['Reason for change', 'Why change', 'Why a new opportunity']);
  }
  if (/\b(?:what are you currently working on|tell me (?:a little )?(?:more )?about your current (?:role|project)|what (?:do you do|are you working on) in your current role)\b/i.test(question) && !/\b(?:about yourself|professional background|career journey)\b/i.test(question)) {
    return factReply(params, 'current_role', ['Current role', 'Current project']);
  }
  return null;
}
