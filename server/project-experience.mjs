import { EXPERIENCE_INDEX } from './private-data.mjs';
import { matchPrepared } from './prepared.mjs';
import { namedCompanies } from './company-scope.mjs';
import { asksPersonalExperience } from './interview.mjs';
import { CURRENT_COMPANY } from './private-data.mjs';
import { diagnose } from './company-scope.mjs';

const SPECIFIC = /\b(?:tell me about|describe|give me an example|walk me through|example of)\b|\byou (?:implemented|wrote|built|delivered)\b/i;
const PERSONAL = /\b(?:you|your)\b/i;

/**
 * Pergunta pessoal sobre um tópico técnico em que o candidato tem experiência confirmada no projeto atual.
 * Conceitos ("How does Unleash work?") e perguntas sobre outra empresa não entram. Sem chamada ao modelo.
 */
export function projectExperienceReply({ question, mode, language }) {
  if (mode !== 'interview' || language !== 'en') return null;
  const named = namedCompanies(question);
  if (named.some(id => id !== CURRENT_COMPANY)) return null;
  const record = EXPERIENCE_INDEX.find(item => item.match.test(question));
  if (!record || !PERSONAL.test(question) || !(asksPersonalExperience(question) || SPECIFIC.test(question))) return null;
  // Respostas pessoais já curadas no banco preparado têm prioridade; o índice preenche as lacunas (e corrige conceito técnico genérico).
  const curated = matchPrepared(question);
  if (curated && curated.kind === 'personal' && curated.mode === 'direct') return null;
  const specific = SPECIFIC.test(question);
  const story = record.story || (record.storyQuestion && matchPrepared(record.storyQuestion)?.answer);
  const answer = specific && story ? story : `${record.platform} ${record.contribution}`;
  diagnose({ stage: 'reply', strategy: 'project-experience', records: [record.id], ai: false });
  return { answer, source: 'prepared', intent: 'project_experience', strategy: 'project-experience', records: [record.id], kind: 'personal',
    latencyMs: 1, provenance: `Índice de experiência confirmada (${record.status})` };
}
