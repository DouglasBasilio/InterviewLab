/** Extração conservadora de regras de presença de um ID. Só usa texto recebido, sem catálogo de regras do projeto. */
function flat(text) {
  return String(text || '').replace(/\.{3,}|…/g, ' ').replace(/[.!?]/g, ' ').replace(/\s+/g, ' ').trim();
}
function labelOf(value) {
  // Em "not A, but B", A não é a ação positiva do ramo.
  const text = /\b(?:not to|do not|don't)\b[\s\S]*?\bbut\b/i.test(value)
    ? value.slice(value.toLowerCase().indexOf('but') + 3) : value;
  const candidates = [
    [/\bnew logic\b/i, 'new logic'],
    [/\bassignment[- ]related (?:logic|data)\b/i, 'assignment-related logic'],
    [/\b(?:use|call)\b.{0,65}\bexisting method\b/i, 'existing method'],
    [/\b(?:use|call)\b.{0,65}\bthe method\b/i, 'existing method'],
    [/\b(?:follows?|keep|use|apply)\b.{0,50}\bexisting\b.{0,35}\blogic\b/i, 'existing logic']
  ].map(([pattern, label]) => ({match:pattern.exec(text), label})).filter(x=>x.match && !/\b(?:not|never|don't)\b(?:\s+\w+){0,3}\s*$/i.test(text.slice(0,x.match.index)));
  // Uma referência à 'nova lógica' não prova que ela deve ser usada (p.ex. 'is not ready').
  const usable = candidates.filter(x => {
    if (x.label === 'new logic' || x.label === 'assignment-related logic') {
      const prefix = text.slice(Math.max(0,x.match.index-120),x.match.index);
      if (!/\b(?:use|call|apply|do|doing|run)\b.{0,115}$/i.test(prefix)) return false;
      if (/^(?:new logic|assignment[- ]related (?:logic|data))\s+(?:is|was)\s+not\b/i.test(text.slice(x.match.index))) return false;
    }
    return true;
  });
  usable.sort((a,b)=>a.match.index-b.match.index);
  return usable[0]?.label || null;
}

export function extractPresenceRule(value) {
  const text = flat(value);
  // O subconjunto aceito exige um nome de ID explícito, condição e ação reconhecíveis.
  const condition = /\bif\b(.{0,140}?)\b(?:has|contains|have)\s+(?:an?\s+|the\s+)?((?:assignment|customer|account|tenant|location|order) id)\b/i.exec(text);
  if (!condition) return null;
  const negative = /\b(?:not|no|doesn't|does not|without)\b/i.test(condition[1]);
  const tail = text.slice(condition.index + condition[0].length);
  const split = /\b(?:otherwise|else|if it (?:doesn't|does not|has no)|if (?:the \w+ )?(?:does not|doesn't) have)\b/i.exec(tail);
  const first = labelOf(split ? tail.slice(0,split.index) : tail);
  const second = split ? labelOf(tail.slice(split.index + split[0].length)) : null;
  if (!first) return {field:condition[2].toLowerCase(), present:null, absent:null};
  // Uma condição sem ação completa não autoriza afirmar um comportamento.
  return { field:condition[2].toLowerCase(), present:negative ? second : first, absent:negative ? first : second };
}

export function presenceConfirmation(rule) {
  if (!rule) return null;
  const id = rule.field.replace(/ id$/, ' ID');
  const article = /^[aeiou]/i.test(id) ? 'an' : 'a';
  if (!rule.present && !rule.absent) return `## WHAT TO SAY\nCould you confirm what should happen with and without ${article} ${id}?\n## FOLLOW-UP QUESTION\nNone\n## KEY POINT\nConfirm each branch before making the change.`;
  const action = label => label === 'existing logic' ? 'keep the existing logic' : `use the ${label}`;
  let say;
  if (rule.present && rule.absent) say = `If there is ${article} ${id}, I can ${action(rule.present)}; otherwise, I would ${action(rule.absent)}.`;
  else if (rule.present) say = `When there is ${article} ${id}, I can ${action(rule.present)}.`;
  else say = `When there is no ${id}, I can ${action(rule.absent)}.`;
  const ask = rule.present && rule.absent ? 'None' : `Could you confirm the behavior ${rule.present ? 'without' : 'with'} ${article} ${id}?`;
  return `## WHAT TO SAY\n${say}\n## FOLLOW-UP QUESTION\n${ask}\n## KEY POINT\nConfirm the paths based on ${id} presence.`;
}
