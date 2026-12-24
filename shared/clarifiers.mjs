const clean = text => String(text || '').toLowerCase().replace(/^(?:(?:and|so|okay|ok|well|alright)\b[\s,.!-]*)+/,'').replace(/[?!.,;:"“”]/g,' ').replace(/\s+/g,' ').trim();
export function isShortClarifier(text) {
 const s=clean(text);
 return /^(?:when was (?:it|that|this)|when did (?:it|that|this) happen|what was (?:it|that|this)|what did you do|what happened next|what did it consist of|how was it resolved|(?:what|which) was the (?:outcome|result|project)|how did you meet the deadline)(?: and how did you meet the deadline)?$/.test(s);
}
export function questionTopic(text) {
 const s=clean(text);
 if(/^(?:(?:can|could|would) you )?(?:tell me (?:a (?:little bit|little|bit) )?(?:more )?about (?:yourself|your (?:(?:professional|work|career|overall) )?(?:background|career|journey|experience))(?: and (?:your )?(?:background|experience|career|journey))?|introduce yourself|(?:walk|talk|take) me through (?:your )?(?:(?:professional|work|career|overall) )?(?:background|resume|cv|career|experience|journey)(?: and (?:your )?(?:background|experience|career|journey))?)$/.test(s))return 'intro';
 if(/^why (?:should we|do you think we should) (?:(?:hire|choose|pick) you|give (?:this|the) (?:job|role) to you)\b/.test(s))return 'hire';
 if(/^why (?:are you (?:the )?best candidate|do you think you are (?:the )?right fit)\b/.test(s))return 'hire';
 if(/strength|what you do (?:the )?best|what you(?: are|'re) best at|strongest (?:areas?|points?|skills?|qualit(?:y|ies))/.test(s))return 'strengths';
 if(/weakness|development areas?|improvement areas?|areas? (?:for|of|to) improv\w*|(?:something|areas?|things?|skills?) (?:where )?(?:you(?: are|'re)|to) (?:still )?(?:working|trying) to improve/.test(s))return 'weaknesses';
 // "apply SOLID" is technical; motivation requires applying for/to a job or an explicit why-this-role phrase.
 if(/\bappl(?:y|ied|ying)\s+(?:for|to)\b|why.*(?:interview|work here|this job|this role)/.test(s))return 'motivation';
 if(/deadline/.test(s))return 'deadline';
 if(/initiative/.test(s))return 'initiative';
 if(/communication skills/.test(s))return 'communication';
 return null;
}
