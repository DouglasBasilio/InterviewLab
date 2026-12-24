import { isInterviewNarration, isIncompleteInterviewQuestion } from '../shared/interview-input.mjs';

/** Falas de orientação e perguntas sem objeto não autorizam o modelo a completar fatos. */
export function interviewInputReply({ question, mode, language }) {
  if (mode !== 'interview') return null;
  if (isInterviewNarration(question)) return {
    answer: language === 'pt' ? 'Esse trecho é uma orientação de treino. Aguarde ou informe a pergunta da entrevista.' : 'This passage gives interview advice. Please provide the actual interview question.',
    source: 'needs-context', intent: 'training_narration', latencyMs: 1
  };
  if (isIncompleteInterviewQuestion(question)) return {
    answer: language === 'pt' ? 'A pergunta ficou incompleta. Qual é o restante?' : 'The question was cut off. Could you repeat the rest?',
    source: 'needs-context', intent: 'incomplete_question', latencyMs: 1
  };
  return null;
}
