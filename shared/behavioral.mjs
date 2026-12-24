/** Estratégia de comunicação; não contém fatos de nenhum candidato. */
export function classifyDevelopmentQuestion(question) {
  const q = String(question || '').replaceAll('’', "'");
  if (/\b(?:what (?:did|has|would) your (?:manager|boss|team|colleagues?) (?:say|said|tell)|(?:feedback|criticism) (?:did|have) you (?:receive|received|get|got)|(?:have you|you've) been told|your (?:manager|boss)\b.{0,45}\b(?:feedback|said|told))\b/i.test(q)) return 'feedback';
  const weakness = /\b(?:strengths? (?:and|&|or) (?:w[ea]+k+e?ness(?:es)?|(?:improvement|development) areas?)|(?:w[ea]+k+e?ness(?:es)?|(?:improvement|development) areas?) (?:and|&|or) strengths?|your (?:(?:biggest|greatest|main) )?w[ea]+k+e?ness(?:es)?|(?:biggest|greatest|main|another) w[ea]+k+e?ness|(?:your |another )?(?:development|improvement) areas?|areas? (?:for|of) improvement|room (?:for|to) improv\w*|aspects? of (?:your )?[a-z]+ (?:are you|you're|you are) improv\w*|(?:something|one area) (?:where )?(?:you are|you're) (?:still )?(?:working|trying) to improve|(?:skill|ability) (?:do you think you|that you think you) could develop more|working to improve|(?:area|thing|skill)s? (?:that )?(?:you )?(?:need|have) to improve)\b/i.test(q);
  if (!weakness) return null;
  if (/\banother\b/i.test(q)) return 'another';
  if (/\b(?:progress|overcome|resolved|fixed|improvement completed)\b/i.test(q)) return 'progress';
  return 'weakness';
}

export function composeDevelopmentAnswer(facts, part = 'full') {
  if (facts?.status !== 'confirmed') return null;
  const keys = part === 'full' ? ['area', 'impact', 'action'] : [part];
  if (keys.some(key => typeof facts[key] !== 'string' || !facts[key].trim())) return null;
  return keys.map(key => facts[key].trim()).join(' ');
}
