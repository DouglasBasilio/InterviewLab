import { explicitSwitch, detectLanguage } from './response-language.mjs';
import { extractQuestion, extractQuestions, fingerprint } from './question.mjs';
import { completeInterviewPrompt, hasCompleteStrandedPreposition, hasCompleteObjectPronoun } from './interview-intent.mjs';
import { normalizeSpeechText } from './speech.mjs';
import { isShortClarifier, questionTopic } from './clarifiers.mjs';
import { isBenefitFollowUp, isImprovementFollowUp, isContextualFollowUp, isStoryFollowUp } from './followup.mjs';
import { isInterviewNarration, isIncompleteInterviewQuestion } from './interview-input.mjs';
const TOPIC_STOP=new Set(['what','why','how','when','where','which','who','is','are','was','were','do','does','did','can','could','would','should','will','have','has','had','the','a','an','of','to','in','on','at','for','from','with','by','about','explain','describe','difference','between','work','works','mean','means','used','use','using','it','that','this','they','them','there','their','you','your','design','designing','implement','implementing','build','building','create','creating','handle','handling','manage','managing','optimize','optimise','optimizing','improve','improving','make','making','get','getting','set','setting','write','writing','approach','approaches','best','practice','practices','good','way','ways','would','think','explain','tell','give','example','examples','really','also','about','typically','usually','large','scale','real','world','production','project','projects','application','applications','system','systems']);
const conceptTerms=text=>new Set(fingerprint(text).filter(w=>w.length>1&&!TOPIC_STOP.has(w)));
const hasOverlap=(a,b)=>{for(const w of a)if(b.has(w))return true;return false;};
// Optional continuation pairs supplied by the active dataset; empty by default.
let configuredJoins=[];
export function configureTurnJoins(joins){configuredJoins=(Array.isArray(joins)?joins:[]).flatMap(j=>{try{return [{previous:new RegExp(j.previous.regex,j.previous.flags),current:new RegExp(j.current.regex,j.current.flags)}];}catch{return [];}});}
const DANGLING=/^(?:why|what|how) do you think\??$/i;
const INCOMPLETE_TAIL=/\b(?:what is (?:a\s+\.?net|a|an|the|\.?net)|difference between|how do you handle|(?:in|on|using) ASP|from the moment (?:a |the )?(?:http )?requests? arrives?|to (?:deal|cope)|and|or)\s*[?.]?$/i;
const CANONICAL_PREAMBLE={strengths:'What are your biggest strengths?',weaknesses:'What are your biggest weaknesses?'};

// Trecho cortado no meio da frase (o áudio é fatiado por tempo, não por sentido): vale para qualquer assunto.
const TERMINAL=/[.?!？]["')\]]*$/;
const ELLIPSIS=/(?:\.\.\.|…)["')\]]*$/;
const DANGLING_WORD=String.raw`the|a|an|of|to|in|on|at|for|from|with|without|by|and|or|but|between|about|into|through|than|as|if|until|because|so|my|our|their|your|his|her|is|are|was|were|do|does|did|can|could|would|should|will|have|has|had|how|what|where|when|why|which|who|whose|that|this|these|those|you|we|i|it`;
const STRONG_DANGLING=/\b(?:the|a|an|of|to|in|on|at|for|from|with|without|by|and|or|but|between|about|into|through|than|as|if|until|because|my|our|their|your)$/i;
const WEAK_DANGLING=new RegExp(String.raw`\b(?:${DANGLING_WORD})$`,'i');
/** true se o trecho parece interrompido: sem pontuação final, termina em palavra de ligação ou em reticências. */
export function isOpenFragment(text){
 const t=String(text||'').trim();if(!t)return false;
 if(!TERMINAL.test(t)||ELLIPSIS.test(t)||INCOMPLETE_TAIL.test(t))return true;
 const body=t.replace(/[?.!？"')\]\s]+$/,'');
 if(hasCompleteStrandedPreposition(body)||hasCompleteObjectPronoun(body))return false;
 // Com "?" a frase costuma estar completa ("...experience with that?"); só palavras de ligação indicam corte.
 return /[?？]["')\]]*$/.test(t)?STRONG_DANGLING.test(body):WEAK_DANGLING.test(body);
}
// Começos que só fazem sentido como continuação da frase anterior.
const CONTINUES=/^(?:until|because|which|including|especially|whereas|while|or|plus|over (?:the )?other candidates)\b/i;
// Short open topical framing emitted on its own by streaming ASR ("In Angular,", "With SQL Server,", "In ASP.NET Core,").
const LEAD_CLAUSE=/^(?:in|on|with|for|when|using|regarding|about|inside|under|given|assuming)\b(?![^?!.]{0,120}\b(?:i|we|my|our)\b)[^?!.]{1,120}[,:;]?\s*$/i;
// Same short framing closed with a period instead of a comma ("In Angular."): ASR punctuates framing phrases inconsistently. Limited to a few words and never generic discourse markers.
const LEAD_PERIOD=/^(?!(?:for (?:example|instance)|in (?:general|practice|fact|short|summary|conclusion|particular|addition|other words|this case)|with that)\b)(?:in|on|with|for|using|regarding|inside|under)\b(?![^?!.]{0,60}\b(?:i|we|my|our)\b)[^?!.,;:]{1,40}\.\s*$/i;
const leadWords=t=>(String(t).match(/[\p{L}\p{N}#+.']+/gu)||[]).length;
// Standalone filler between a framing lead and its question ("In Angular," / "Okay." / question).
const FILLER_ONLY=/^(?:(?:okay|ok|alright|all right|so|well|now|right|um|uh|hmm|yeah|yes|sure|great|good|and|then)\b[,.:;!\s-]*)+$/i;
// Complete declarative statements that are not question continuations ("This is a senior position on our team.").
const DECLARATIVE_START=/^(?:(?:this|these|those|we|our|i|my|there|they|he|she|you(?:'ll| will| are|'re)|the (?:role|position|team|company|job|process|project))\b|(?:that|it)(?:'s| is| was| has)\b|let(?:'|’)?s\b)/i;
const HAS_SCOPE_PREFIX=/^(?:in|on|with|for|when|using|regarding|about|inside|under|given|assuming)\b/i;
// General multi-part background/intro prompts ("Who are you?", "What have you studied?", "What has been your experience?")
// belong to the same opening turn, unlike independent skill/technology questions ("Have you worked with Angular?" vs "Have you worked with SQL Server?").
const GENERAL_INTRO_Q=/^\s*(?:who are you|what have you studied(?:\s+so\s+far)?|what has been your (?:experience|background)|tell me (?:a (?:little|bit) )?about yourself|introduce yourself|walk me through your (?:background|career|resume|cv)|how did you get (?:into|started in) (?:software|tech|engineering)|quem [eé] voc[êe]|me fale sobre voc[êe]|se apresente)\b[?.!\s]*$/i;
const isGeneralIntroTurn=text=>{
 const parts=extractQuestions(text,{requireTerminal:false});
 return parts.length>0&&parts.every(p=>GENERAL_INTRO_Q.test(String(p||'').trim()));
};
const isDanglingOpen=text=>{
 const t=String(text||'').trim();if(!t)return false;
 if(ELLIPSIS.test(t)||INCOMPLETE_TAIL.test(t))return true;
 const body=t.replace(/[?.!？"')\]\s]+$/,'');
 if(hasCompleteStrandedPreposition(body)||hasCompleteObjectPronoun(body))return false;
 return /[?？]["')\]]*$/.test(t)?STRONG_DANGLING.test(body):WEAK_DANGLING.test(body);
};
// Same-topic technical follow-up that refers back by pronoun ("How does it affect rendering performance?").
const PRONOUN_FOLLOWUP=/^(?:and )?(?:how|why|what|when|where|which)\s+(?:does|do|did|is|are|was|were|would|will|can|could|should)\s+(?:it|they|them|its|that|this)\b(?!\s+(?:like|about)\b)|^(?:and )?(?:how|why|what|when|where)\s+(?:does|do|did|would|will|can|could|should)\s+(?:you|we)\s+\w+(?:\s+\w+)?\s+(?:it|them)\b/i;
const isPronounFollowUp=q=>String(q||'').split(/\s+/).length<=14&&PRONOUN_FOLLOWUP.test(String(q).trim().replace(/^(?:(?:okay|ok|so|well|and)\b[,.\s]*)+/i,''));
const RAPID_MS=6000;
// Open only because the transcript lacks final punctuation (not because it ends on a connector word).
const oldOnlyUnpunctuated=old=>!old.dangling&&!old.waiting&&!INCOMPLETE_TAIL.test(old.question);
/** Junta partes da mesma pergunta sem chamar modelo nem alterar o processamento de áudio. */
export class QuestionTurnBuffer {
 constructor({gapMs=8000,openGapMs=14000}={}){this.gapMs=gapMs;this.openGapMs=openGapMs;this.clear();}
 clear(){this.current=null;this.preamble=null;this.lead=null;this.serial=0;}
 push(text,at,options={}){
  const old=this.current;
  const raw=normalizeSpeechText(text);if(!raw)return null;
  if(!options.codingMode && (explicitSwitch(raw) || (!old?.waiting && !old?.dangling && /^(?:SQL Server|Angular|\.NET|C#|TypeScript|Azure|Docker|Kubernetes)\s*\?$/i.test(raw)) ||
    (detectLanguage(raw)==='pt' && (
      (/^(?:me )?(?:fale|conte|explique|descreva|apresente|se apresente|como|qual|quais|por que|voce|você|o que)\s/i.test(raw) && /[?]$|sobre voc[eê]\s*[.!]?$/i.test(raw)) ||
      (/^(?:me )?(?:fale|conte|explique|descreva|apresente|se apresente)\s+(?:sobre|como|um|uma|o|a|os|as|seu|sua|seus|suas)\b/i.test(raw) && /[.?!]$/.test(raw))
    )))) {
    this.lead=this.preamble=null;
    return this.current={id:++this.serial,question:raw,at,open:false,dangling:false,waiting:false};
  }
  if(isInterviewNarration(raw))return null;
  const gap=old&&at>=old.at?at-old.at:Infinity;
  const lead=this.lead&&at>=this.lead.at&&at-this.lead.at<=this.gapMs?this.lead:null;
  if(lead&&FILLER_ONLY.test(raw))return null; // "Okay." between a framing lead and its question must not discard the lead
  this.lead=null;
  const rawExtract=extractQuestion(raw,{...options,requireTerminal:false});
  const oldDangling=Boolean(old&&(old.dangling||old.waiting||INCOMPLETE_TAIL.test(old.question)));
  const rawDisjointStandalone=Boolean(
   old&&rawExtract&&!oldDangling&&!(isGeneralIntroTurn(old.question)&&isGeneralIntroTurn(rawExtract))&&!/^(?:and|also|or)\b/i.test(raw)&&
   (()=>{const a=conceptTerms(old.question),b=conceptTerms(rawExtract);return a.size>0&&b.size>0&&!hasOverlap(a,b);})()
  );
  // A fresh question after the normal join window must not revive a complete
  // unpunctuated final or stitch two unrelated terminal interrogatives across a long pause.
  const freshAfterGap = Boolean(
    old && gap > this.gapMs && rawExtract && /[?？]["')\]]*$/.test(old.question.trim()) && /[?？]["')\]]*$/.test(raw.trim()) &&
    /^(?:what|why|how|when|where|which|who|can you|could you|do you|did you|have you|are you|tell me|describe|explain)\b/i.test(raw.trim()) &&
    !/^(?:and|also|or|but|so)\b/i.test(raw.trim()) &&
    (() => { const a = conceptTerms(old.question), b = conceptTerms(rawExtract); return a.size > 0 && b.size > 0 && !hasOverlap(a, b); })()
  );
  const newTurn=old&&!options.codingMode&&gap>this.gapMs&&rawExtract&&!old.waiting&&
   (completeInterviewPrompt(old.question)||freshAfterGap||(oldOnlyUnpunctuated(old)&&/^(?:what|why|how|when|where|which|can you|could you|tell me|explain)\b/i.test(raw)))&&!/^(?:and|also|or)\b/i.test(raw);
  const oldOpen=Boolean(!newTurn&&old&&(old.open||INCOMPLETE_TAIL.test(old.question))&&!rawDisjointStandalone&&!lead);
  const declarativeBreak=Boolean(old&&oldOnlyUnpunctuated(old)&&!rawExtract&&TERMINAL.test(raw)&&leadWords(raw)>=4&&DECLARATIVE_START.test(raw)&&!CONTINUES.test(raw));
  const joinsIncomplete=old && !newTurn && !declarativeBreak && gap<=this.openGapMs && !lead && (
   (gap<=this.gapMs&&INCOMPLETE_TAIL.test(old.question))||oldOpen||CONTINUES.test(raw));
  const useLead=Boolean(!joinsIncomplete&&lead&&!questionTopic(raw)&&!HAS_SCOPE_PREFIX.test(raw));
  const effectiveRaw=useLead?`${lead.text} ${raw}`:raw;
  const candidate=joinsIncomplete?`${old.question.replace(/[?.]\s*$/,'')} ${raw}`:effectiveRaw;
  const strict=extractQuestion(candidate,options), relaxed=extractQuestion(candidate,{...options,requireTerminal:false});
  const question=relaxed.length>strict.length?relaxed:strict;
  if(!question||DANGLING.test(question)||/^what do you make\??$/i.test(question)){
   const topic=questionTopic(raw);
   if(topic&&CANONICAL_PREAMBLE[topic])this.preamble={topic,text:raw,at};
   else if(!topic&&((!TERMINAL.test(raw)&&LEAD_CLAUSE.test(raw))||(LEAD_PERIOD.test(raw)&&leadWords(raw)<=6)))this.lead={text:raw.replace(/[,:;.]?\s*$/,','),at};
   return null;
  }
  const preamble=this.preamble&&at>=this.preamble.at&&at-this.preamble.at<=this.openGapMs?this.preamble:null;
  this.preamble=null;
  const contextTopic=questionTopic(raw)||preamble?.topic;
  const newTopic=questionTopic(question);
  const oldTopic=old?questionTopic(old.question):null;
  const anchoredTopic=!newTopic&&((isBenefitFollowUp(question)&&contextTopic==='strengths')||(isImprovementFollowUp(question)&&contextTopic==='weaknesses'))?contextTopic:null;
  const isFollowUpClause=extractQuestions(question,{requireTerminal:false}).every(q=>isShortClarifier(q)||isContextualFollowUp(q)||isStoryFollowUp(q)||isPronounFollowUp(q));
  const isConfiguredJoin=Boolean(old&&configuredJoins.some(join=>join.previous.test(old.question)&&join.current.test(question)));
  const disjointConcepts=Boolean(
   old&&!oldOpen&&!old.waiting&&!isFollowUpClause&&!isConfiguredJoin&&!(newTopic&&newTopic===oldTopic)&&!/^(?:and|also|or)\b/i.test(raw)&&
   !(isGeneralIntroTurn(old.question)&&isGeneralIntroTurn(question))&&
   (()=>{const a=conceptTerms(old.question),b=conceptTerms(question);return a.size>0&&b.size>0&&!hasOverlap(a,b);})()
  );
  // Two complete, self-contained questions (e.g. "What are Angular signals?" followed by "How does lazy loading work in Angular?",
  // or "Have you worked with Angular?" followed by "Have you worked with SQL Server?") must open distinct turns even within RAPID_MS
  // when each introduces its own distinct subject without referencing the previous turn.
  const FRESH_COMPLETE_START=/^(?:what|how|why|when|where|which|who|can you|could you|do you|did you|have you|are you|is |explain|describe|tell me|walk me|como|qual|quais|o que|por que|voc[eê]|me fale|me conte|fale|conte|explique|descreva)\b/i;
  const ANAPHORA_REF=/\b(?:it|its|they|them|their|that|this|those|these|same|previous|earlier|isso|disso|nisso|desse|dessa|deste|desta|ele|ela|eles|elas|mesmo|anterior)\b/i;
  const independentCompleteQuestions=Boolean(
   old&&!oldOpen&&!old.waiting&&!oldDangling&&!isFollowUpClause&&!isConfiguredJoin&&!anchoredTopic&&
   !(newTopic&&newTopic===oldTopic)&&!/^(?:and|also|or|but|so|then|what about|how about|e\b|mas\b)\b/i.test(raw)&&
   !(isGeneralIntroTurn(old.question)&&isGeneralIntroTurn(question))&&
   /[?？.]["')\]]*$/.test(old.question.trim())&&/[?？.]["')\]]*$/.test(question.trim())&&
   FRESH_COMPLETE_START.test(question.trim())&&!ANAPHORA_REF.test(question)&&
   (()=>{
     const a=conceptTerms(old.question),b=conceptTerms(question);
     if(!a.size||!b.size)return false;
     const aOnly=[...a].filter(w=>!b.has(w));
     const bOnly=[...b].filter(w=>!a.has(w));
     return aOnly.length>0&&bOnly.length>0;
   })()
  );
  const distinctTopic=Boolean(
   (newTopic&&newTopic!==oldTopic)||
   (oldTopic&&!newTopic&&!anchoredTopic&&!isFollowUpClause&&!isConfiguredJoin)||
   disjointConcepts||
   independentCompleteQuestions
  );
  const related=old && !newTurn && gap<=this.openGapMs && (
   joinsIncomplete||
   (!anchoredTopic&&!distinctTopic&&(
   gap<=RAPID_MS||   // pergunta que chega logo depois de outra, sem tempo de ter sido respondida: é a continuação dela
   (gap<=this.gapMs&&(
   isConfiguredJoin||
   isFollowUpClause||
   /^(?:and )?(?:what was your (?:role|contribution)(?:[^a-z]+(?:and )?how did you (?:find|identify|diagnose|isolate) (?:the )?(?:cause|problem|issue))?|how did you (?:find|identify|diagnose|isolate) (?:the )?(?:cause|problem|issue)|how did you handle it)\??$/i.test(question)||
   (newTopic&&newTopic===oldTopic)||
   /(?:\.\.\.|…)\s*$/.test(old.question)))))||
   (anchoredTopic&&oldTopic===anchoredTopic)
  );
  let value=joinsIncomplete ? question : related ? (old.question.toLowerCase().includes(question.toLowerCase()) ? old.question : `${old.question} ${question}`.slice(0, 3000)) : question;
  if (anchoredTopic && !questionTopic(value)) {
    // O trecho (ou a introdução declarativa imediatamente anterior) menciona o tópico, mesmo quando só a pergunta complementar foi reconhecida.
    const anchor = CANONICAL_PREAMBLE[anchoredTopic];
    value = related && !/^what are you\??$/i.test(old.question) ? (old.question + ' ' + anchor + ' ' + question).slice(0, 3000) : anchor + ' ' + question;
  }
  const waiting=isIncompleteInterviewQuestion(value);
  const next={id:related?old.id:++this.serial,question:value,at,open:isOpenFragment(raw)||waiting,dangling:isDanglingOpen(raw)||waiting,waiting};
  this.current=next;return next;
 }
}
