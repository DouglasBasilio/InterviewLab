import { classifyDevelopmentQuestion, composeDevelopmentAnswer } from '../shared/behavioral.mjs';
import { isImprovementFollowUp, isCompatibleAntecedent } from '../shared/followup.mjs';
import { preparationSection, preparedFactReply } from './preparation-reply.mjs';
import { matchPrepared } from './prepared.mjs';

// Um texto de exemplo, uma vaga ou uma resposta anterior não confirmam fatos pessoais.
function confirmedDevelopment(playbook, another = false) {
  const prefix = another ? 'Confirmed alternative development' : 'Confirmed development';
  return {
    status: 'confirmed',
    area: preparationSection(playbook, [`${prefix} area`]),
    impact: preparationSection(playbook, [`${prefix} impact`]),
    action: preparationSection(playbook, [`${prefix} action`]),
    progress: preparationSection(playbook, [`${prefix} progress`]),
    example: preparationSection(playbook, [`${prefix} example`]),
    feedback: preparationSection(playbook, ['Confirmed manager feedback'])
  };
}

export function behavioralReply(params) {
  if (params.mode !== 'interview' || params.language !== 'en') return null;
  let kind = classifyDevelopmentQuestion(params.question);
  const previous = params.history?.at(-1);
  const hasPreviousAnswer = isCompatibleAntecedent(previous?.question, previous, matchPrepared);
  const continues = hasPreviousAnswer && (previous?.intent === 'weaknesses' || classifyDevelopmentQuestion(previous?.question) === 'weakness');
  if (!kind && continues && isImprovementFollowUp(params.question)) kind = 'action';
  if (!kind && continues && /\b(?:what progress|have you (?:overcome|resolved|fixed)|what (?:was|were) the results?|how has (?:it|that) improved)\b/i.test(params.question)) kind = 'progress';
  if (!kind && continues && /\b(?:give (?:me |us )?(?:an? |specific )?example|tell me about a time|specific example)\b/i.test(params.question)) kind = 'example';
  if (!kind) return null;
  const facts = confirmedDevelopment(params.playbook, kind === 'another');
  const part = ['feedback', 'action', 'progress', 'example'].includes(kind) ? kind : 'full';
  const answer = composeDevelopmentAnswer(facts, part);
  // Sem seções confirmadas não há exemplo pessoal: o banco preparado não é usado (o exemplo de "edge cases" era ilustrativo).
  const partial = [facts.area, facts.impact, facts.action].some(Boolean);
  const compound = kind === 'weakness' && /\bstren\w*/i.test(params.question);
  const intent = compound ? 'compound_answer' : kind === 'feedback' ? 'manager_feedback' : 'weaknesses';
  const strengthsText = compound
    ? (preparationSection(params.playbook, ['Strengths']) || (params.allowPrivateDataset !== false ? matchPrepared('What are your strengths?')?.answer : '') || '')
    : '';
  if (!answer) return {
    source: 'needs-source', intent, strategy: 'area-impact-action',
    answer: (compound && !partial && strengthsText ? `${strengthsText}\n\n` : '') + (kind === 'feedback'
      ? 'Falta um feedback real confirmado de gestor ou colega. Um exemplo de vídeo não comprova que você recebeu esse comentário.'
      : kind === 'example' ? 'Falta um exemplo real confirmado de desenvolvimento. Não vou atribuir a você uma história do vídeo.'
      : kind === 'progress' ? 'Falta um resultado ou progresso confirmado. Uma ação em andamento não comprova que a dificuldade foi superada.'
      : partial ? `Falta confirmar: ${['area', 'impact', 'action'].filter(key => !facts[key]).join(', ')}. Não vou completar o ponto de melhoria com um exemplo preparado.`
      : 'Falta um exemplo pessoal de desenvolvimento confirmado. Confirme um real e acrescente "Confirmed development area/impact/action" ao Playbook; até lá, não vou apresentar um exemplo preparado como fato seu.')
  };
  return preparedFactReply(compound && strengthsText ? `${strengthsText}\n\n${answer}` : answer, intent, {
    strategy: 'area-impact-action', provenance: 'Fatos de desenvolvimento confirmados na preparação ativa',
    followUp: kind === 'action' || (kind === 'progress' && continues),
    // Expansão livre não pode acrescentar feedback ou progresso à composição verificada.
    allowDeepen: false
  });
}
