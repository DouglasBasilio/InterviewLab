import { PERSONAL } from './private-data.mjs';

const GENERAL_SECTIONS = [
  ['CAREER JOURNEY', 'career_journey'],
  ['CURRENT ROLE', 'current_role'],
  ['REASON FOR CHANGE', 'why_change'],
  ['NEXT OPPORTUNITY', 'looking_for'],
  ['DATES OVERLAP', 'dates_overlap'],
  ['PREVIOUS DEPARTURE', 'previous_departure'],
  ['STRENGTHS', 'strengths'],
  ['DEVELOPMENT AREAS', 'weaknesses'],
  ['DIFFICULT SITUATION', 'challenging_feature'],
  ['CONFLICT OR DISAGREEMENT', 'disagreement'],
  ['DEADLINE STORY', 'deadline_story'],
  ['INITIATIVE AND IMPROVEMENT', 'improve_mature_system'],
  ['MISTAKE AND LEARNING', 'mistake_story'],
  ['EDUCATION', 'education_choice'],
  ['POSTGRADUATE EDUCATION', 'postgraduate_education'],
  ['AVAILABILITY', 'start_date'],
  ['PLAYWRIGHT VIA CLAUDE CODE', 'playwright_via_claude_code'],
  ['AWS EXPERIENCE', 'aws_experience_gap']
];

export function buildGeneralPlaybook() {
  const entries = new Map(PERSONAL.map(entry => [entry.id, entry]));
  const sections = GENERAL_SECTIONS.map(([title, id]) => {
    const entry = entries.get(id);
    if (!entry) return null;
    return { id, title, answer: entry.a };
  }).filter(Boolean);
  return {
    scope: 'general',
    text: sections.map(section => section.title + '\n' + section.answer).join('\n\n'),
    sections
  };
}
