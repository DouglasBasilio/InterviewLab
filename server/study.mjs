import { TECHNICAL } from './private-data.mjs';
import { PERSONAL } from './private-data.mjs';
import { PROFILE, LESSONS, REFERENCES } from './private-data.mjs';
import { dataset, TUNING } from './private-data.mjs';
const starts = {
 value_vs_reference_types: 'C# e memória', stack_vs_heap: 'C# e memória', async_await: 'Concorrência',
 encapsulation: 'OOP e padrões', factory_pattern: 'OOP e padrões', clean_architecture: 'Arquitetura e SOLID',
 horizontal_vs_vertical_scaling: 'Sistemas distribuídos', rest_http_verbs: 'REST e segurança',
 normalization: 'SQL e dados', react_components_props_state: 'React e TypeScript', angular_components: 'Angular e TypeScript', unit_testing_frameworks: 'Testes'
};
export function buildPreparation() {
 const categories = { ...starts, ...(TUNING.studyCategories || {}) };
 let category = TUNING.studyDefaultCategory || 'C# e memória';
 const technical = TECHNICAL.map(e => {
   category = categories[e.id] || category;
   return { ...e, category: e.category || LESSONS[e.id]?.category || category };
 });
 const entries = [...technical, ...PERSONAL.map(e => ({...e, category: 'Carreira e liderança'}))];
 const cards = entries.map(({ id, kind, q, a, follow = [], category }) => ({
   id, kind, category, questions: q, answer: a, follow,
   lesson: LESSONS[id] || null,
   provenance: kind === 'personal' ? 'Modelo pessoal do banco existente; confira os fatos antes de falar.'
     : (TUNING.studyProvenance || 'Explicação conceitual; exemplos são hipotéticos.')
 }));
 return { profile: PROFILE, cards, references: REFERENCES, diagrams: dataset.presentation?.diagrams || {},
   counts: { total: cards.length, technical: TECHNICAL.length, personal: PERSONAL.length,
     lessons: cards.filter(c => c.lesson).length } };
}
export function preparedFollowups(intent) {
 const item = LESSONS[intent]?.followup;
 return item ? [{ label: item.q, text: item.a }] : [];
}
