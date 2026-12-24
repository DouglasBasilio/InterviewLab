import { EXPERIENCE_BOUNDARIES } from './private-data.mjs';
import { asksPersonalExperience } from './interview.mjs';

const escape = text => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const boundaries = EXPERIENCE_BOUNDARIES.map(item => ({
  ...item, topic: new RegExp('\\b(?:' + [item.label, ...item.aliases].map(escape).join('|') + ')\\b', 'i')
}));

/** Uma confirmação negativa não se torna experiência por aparecer no anúncio ou num perfil antigo. */
export function candidateExperienceReply({ question, mode = 'interview', language = 'en' }) {
  const pastContribution = /\b(?:how|what|which|when)\b.{0,50}\b(?:did you|have you|was your|were your)\b/i.test(question);
  const comfort = /\b(?:how comfortable are you|are you comfortable|how familiar are you|are you familiar)\b.{0,45}\b(?:working|work|using|with)\b/i.test(question);
  if (mode !== 'interview' || !(asksPersonalExperience(question) || pastContribution || comfort)) return null;
  const boundary = boundaries.find(item => item.topic.test(question));
  if (!boundary) return null;
  return {
    answer: language === 'pt' ? boundary.pt : boundary.en, source: 'no-experience',
    intent: 'experience', topic: boundary.label, kind: 'personal', latencyMs: 1, confirmed: true,
    provenance: boundary.source
  };
}
