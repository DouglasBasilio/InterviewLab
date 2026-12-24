import { candidateText, candidatePattern } from './private-data.mjs';
import { LEGACY_COMPATIBILITY, missingCandidateReply } from './private-data.mjs';
import { extractQuestions } from '../shared/question.mjs';
import { isShortClarifier, questionTopic } from '../shared/clarifiers.mjs';
import { isQualityEngineeringJob } from '../shared/opportunity.mjs';
import { PLAYBOOK_ANSWERS, TUNING } from './private-data.mjs';
const STORY_ALIASES = TUNING.storyAliases || {};
import { matchPrepared } from './prepared.mjs';
import { isHistoricalEmploymentQuestion, isContextualMistakeQuestion, availabilityEvidence, factGapAnswer } from './candidate-facts.mjs';
import { storyScaffold } from './interview.mjs';
import { isCompatibleAntecedent } from '../shared/followup.mjs';
import { factReply, preparationReply, preparationSection } from './preparation-reply.mjs';
const prepared = (answer,intent,extra={}) => ({answer,source:'prepared',intent,kind:'personal',confidence:0.98,latencyMs:1,provenance:'Playbook anexado pelo usuário',...extra});
const gap = (answer,intent) => ({answer,source:'needs-source',intent,latencyMs:1});
const source = id => PLAYBOOK_ANSWERS[id]?.a || (id === 'strengths' ? matchPrepared('What are your strengths?')?.answer : id === 'weaknesses' ? matchPrepared('What are your weaknesses?')?.answer : '') || '';
function explicitFact(playbook, label) {
 const line=String(playbook||'').split(/\r?\n/).find(line=>label.test(line));
 return line ? line.slice(line.indexOf(':')+1).trim().slice(0,1500) : '';
}
function roleMotivation(params) {
 const fact=preparationSection(params.playbook,['Target role motivation','Role motivation','Why this role','Company and role motivation']);
 if(fact)return fact;
 if(params.allowPrivateDataset===false)return '';
 if(isQualityEngineeringJob(params.job))return QUALITY_ANSWERS.why_role;
 return matchPrepared('Why are you interested in this role?')?.answer || source('why_role');
}
const QUALITY_ANSWERS = {
 why_role: candidateText("question-block-s1"),
 why_hire: candidateText("question-block-s2"),
 questions_for_interviewer: candidateText("question-block-s3")
};
const benefit = candidateText("question-block-s4");
const followupKind = text =>
 /specific contribution|what action or actions did you take|what actions did you take/i.test(text)?'contribution':
 /most challenging part/i.test(text)?'challenge':
 /what was the result|explain the results,? (?:the )?consequences of your action/i.test(text)?'result':
 /do differently/i.test(text)?'different':
 /concrete example/i.test(text)?'example':
 /how do you know.*worked/i.test(text)?'evidence':null;
const STORY_FOLLOWUPS = {
 integration_issue: {
  contribution: candidateText("question-block-s5"),
  challenge: candidateText("question-block-s6"),
  result: candidateText("question-block-s7"),
  different: candidateText("question-block-s8"),
  example: candidateText("question-block-s9"),
  evidence: candidateText("question-block-s10")
 },
 challenging_feature: {
  contribution: candidateText("question-block-s11"),
  challenge: candidateText("question-block-s12"),
  result: candidateText("question-block-s13"),
  different: candidateText("question-block-s14"),
  example: candidateText("question-block-s15"),
  evidence: candidateText("question-block-s16")
 },
 deadline_story: {
  contribution: candidateText("question-block-s17"),
  challenge: candidateText("question-block-s18"),
  result: candidateText("question-block-s19"),
  different: candidateText("question-block-s20"),
  example: candidateText("question-block-s21"),
  evidence: candidateText("question-block-s22")
 },
 initiative_story: {
  contribution: candidateText("question-block-s23"),
  challenge: candidateText("question-block-s24"),
  result: candidateText("question-block-s25"),
  different: candidateText("question-block-s26"),
  example: candidateText("question-block-s27"),
  evidence: candidateText("question-block-s28")
 },
 disagreement: {
  contribution: candidateText("question-block-s29"),
  challenge: candidateText("question-block-s30"),
  result: candidateText("question-block-s31"),
  different: candidateText("question-block-s32"),
  example: candidateText("question-block-s33"),
  evidence: candidateText("question-block-s34")
 }
};
STORY_FOLLOWUPS.production_issue_boundary = {
 contribution: candidateText("question-block-s35"),
 challenge: candidateText("question-block-s36"),
 result: candidateText("question-block-s37"),
 different: candidateText("question-block-s38"),
 example: candidateText("question-block-s39"),
 evidence: candidateText("question-block-s40")
};
STORY_FOLLOWUPS.domain_learning = {
 contribution: candidateText("question-block-s41"),
 challenge: candidateText("question-block-s42"),
 result: candidateText("question-block-s43"),
 different: candidateText("question-block-s44"),
 example: candidateText("question-block-s45"),
 evidence: candidateText("question-block-s46")
};
STORY_FOLLOWUPS.teamwork_story = STORY_FOLLOWUPS.challenging_feature;
/** As perguntas do mesmo bloco são resolvidas com um único caso, sem misturar empregadores. */
export function questionBlockReply(params) {
  if (!LEGACY_COMPATIBILITY) return null;
 if(params.mode!=='interview')return null;
 const allowPrivate = params.allowPrivateDataset !== false;
 const privateSource = id => allowPrivate ? source(id) : '';
 let text=params.question;
 const parts=extractQuestions(text,{requireTerminal:false});
 const qualityFocused=allowPrivate && params.language==='en' && isQualityEngineeringJob(params.job);
 const previous=params.history?.at(-1);
 const validPrevious=isCompatibleAntecedent(previous?.question,previous,matchPrepared);
 const followup=followupKind(text);
 const grounded=allowPrivate && validPrevious && followup && STORY_FOLLOWUPS[STORY_ALIASES[previous?.intent] || previous?.intent]?.[followup];
 if(grounded)return prepared(grounded,previous.intent,{followUp:true,storyId:previous.intent});
 if(followup && /what action or actions|what actions did you take|explain the results/i.test(text))return {answer:'Which confirmed example would you like me to explain?',source:'needs-context',intent:'clarification',latencyMs:1};
 if(parts.length && parts.every(isShortClarifier)){
   if(!validPrevious)return {answer:params.language==='pt'?'Qual exemplo você gostaria que eu detalhasse?':'Which example would you like me to explain?',source:'needs-context',intent:'clarification',latencyMs:1};
   text=`${previous.question} ${text}`;
 }
 if(params.language==='en' && /\b(?:do you have|have you got|any) (?:any )?questions? (?:for (?:us|me)|about (?:the )?(?:role|team|company))\b|\bdo you want to ask (?:me|us) (?:anything|any questions)\b|\bis there anything (?:you(?:'d| would)? (?:like|want) to ask|you want to know)\b|^what (?:do you want|would you like) to know[?!.\s]*$/i.test(text)){
   const section=preparationSection(params.playbook,['Questions for the interviewer','Questions for the recruiter or interviewer','Questions for interviewer','Recruiter questions']);
   if(section)return prepared(section,'questions_for_interviewer');
   if(qualityFocused)return prepared(QUALITY_ANSWERS.questions_for_interviewer,'questions_for_interviewer',{provenance:'Vaga ativa'});
   const questions=allowPrivate ? matchPrepared('Do you have any questions for me?') : null;
   if(questions)return {...questions,source:'prepared'};
 }
 const previousDeparture = /\b(?:why\s+(?:did|have|'d|would)\s+(?:you|he|she|they|we|ya|u)\s+(?:leave|left|depart)|what\s+(?:made|led)\s+(?:you|he|she|they|him|her|them)\s+(?:to\s+)?(?:leave|left)|reason.*(?:leaving|left|departing))\b.{0,45}\b(?:previous|last|former|prior|past)\s+(?:position|role|job|company|employer)\b/i.test(text)
   || /\bwhy\b.{0,30}\b(?:leave|left|leaving)\b.{0,35}\b(?:your|the)\s+(?:previous|last|former|prior|past)\s+(?:position|role|job|company|employer)\b/i.test(text)
   || (allowPrivate && candidatePattern("question-block-r47").test(text));
 if(previousDeparture){
   const fact=preparationSection(params.playbook,['Previous departure','Reason for leaving previous role','Why I left my previous role']) || explicitFact(params.playbook,/^\s*Previous departure\s*:/i);
   if(fact)return prepared(fact,'previous_departure',{provenance:'Playbook da preparação ativa'});
   if(allowPrivate)return prepared(privateSource('previous_departure'),'previous_departure',{storyId:candidateText("question-block-s48")});
 }
 if(params.language!=='en')return null;
 const preparation=preparationReply({...params,question:text},{roleMotivation});
 if(preparation)return preparation;
 if(allowPrivate && /\b(?:who are you|tell me about yourself)\b/i.test(text) && /\bwhat have you studied\b/i.test(text)) {
   const intro=factReply(params,'intro',['Professional introduction','Elevator pitch']).answer;
   return prepared(intro + candidateText("question-block-s49"), 'intro', {intents:['intro','education_choice','postgraduate_education']});
 }
 if(/^why you[?!.\s]*$/i.test(text)){
   const customHire=preparationSection(params.playbook,['Why hire me','Why should we hire you','Role fit']);
   if(customHire)return prepared(customHire,'why_hire',{provenance:'Playbook da preparação ativa'});
   const hire=allowPrivate ? matchPrepared('Why should we hire you?') : null;
   if(hire)return {...hire,source:'prepared'};
 }
 if(/^(?:when|how soon|how many (?:days|weeks))\b.*\b(?:start|join)\b/i.test(text) && !isHistoricalEmploymentQuestion(text)){
   const customAvail = preparationSection(params.playbook, ['Confirmed availability', 'Availability', 'Start date', 'Notice period']);
   if (customAvail) {
     const verifiedAvail = availabilityEvidence(`Confirmed availability:\n${customAvail}`, text);
     if (verifiedAvail.length) return prepared(verifiedAvail.join(' '), 'start_date', { provenance: 'Playbook da preparação ativa' });
     return { answer: factGapAnswer('availability'), source: 'needs-source', intent: 'start_date', kind: 'personal', allowDeepen: false };
   }
   return factReply(params, 'start_date', ['Confirmed availability', 'Availability', 'Start date']);
 }
 if(allowPrivate && /\b(?:considering (?:a )?new job|think (?:to|you will) leave your current job)\b/i.test(text)){
   const change=matchPrepared('Why are you considering a change?');
   if(change)return {...change,source:'prepared'};
 }
 if(parts.length && parts.every(part=>questionTopic(part)==='hire')){
   const customHire=preparationSection(params.playbook,['Why hire me','Why should we hire you','Role fit']);
   if(customHire)return prepared(customHire,'why_hire',{provenance:'Playbook da preparação ativa'});
   if(qualityFocused)return prepared(QUALITY_ANSWERS.why_hire,'why_hire',{provenance:'Vaga ativa e fatos confirmados'});
   const hire=allowPrivate ? matchPrepared('Why should we hire you?') : null;
   if(hire?.intent==='why_hire')return {...hire,source:'prepared'};
 }
 if(allowPrivate && /^(?:and )?how (?:do you think )?(?:those|that) plans?\b.{0,60}\b(?:impact|difference)\b/i.test(text)){
   if(!validPrevious || previous?.intent!=='first_steps')return gap('Which plan would you like me to explain?', 'clarification');
   return prepared(candidateText("question-block-s50"),'first_steps',{followUp:true,provenance:'Sugestão geral de preparação'});
 }
 const personalStory=/\b(?:tell me (?:about|what)|describe|walk me through|give (?:me )?(?:an? )?example|share (?:a|an) (?:time|situation|example)|how do you (?:handle|deal with)|how have you handled|have you ever|which was the project|how did you meet)\b/i.test(text);
 if(personalStory && /\b(?:customer service|complaint)\b/i.test(text)){
   const complaint=/\bcomplaint\b/i.test(text);
   const fact=explicitFact(params.playbook,complaint ? /^\s*Complaint story\s*:/i : /^\s*Customer service story\s*:/i);
   const intent=complaint?'complaint_story':'customer_service_story';
   return fact ? prepared(fact,intent) : {answer:storyScaffold(),source:'needs-story',intent};
 }
 if(personalStory && /\b(?:difficult|challenging) situation\b/i.test(text)){
   const custom=preparationSection(params.playbook,['Challenge story','Difficult situation']);
   if(custom)return prepared(custom,'challenging_feature',{provenance:'Playbook da preparação ativa',storyId:'challenging_feature'});
   if(allowPrivate)return prepared(privateSource('challenging_feature'),'challenging_feature',{storyId:'challenging_feature'});
 }
 if (/^(?:have you (?:ever )?disagreed with|have you (?:ever )?rejected) (?:an? )?AI[- ]generated (?:solution|plan|suggestion|answer)[.?!]?$/i.test(text)) {
   return factReply(params, 'ai_plan_verification_reject', ['AI review story']);
 }
 if((personalStory || /^how do you (?:handle|deal with)\b/i.test(text)) && /\b(?:conflict|disagreement|disagreed)\b/i.test(text)){
   const custom=preparationSection(params.playbook,['Conflict story','Disagreement story','Technical disagreement','Conflict or disagreement']);
   if(custom)return prepared(custom,'disagreement',{provenance:'Playbook da preparação ativa'});
   if(allowPrivate)return prepared(privateSource('disagreement'),'disagreement',{storyId:'current_evidence_based_scope'});
 }
 if(personalStory && /\bmistake\b/i.test(text)){
   const specific=allowPrivate ? matchPrepared(text) : null;
   if(specific?.mode==='direct' && specific.intent!=='mistake_story')return {...specific,source:'prepared'};
   if(isContextualMistakeQuestion(text))return null;
   const custom=preparationSection(params.playbook,['Mistake story','Mistake and recovery']);
   if(custom)return prepared(custom,'mistake_story',{provenance:'Playbook da preparação ativa'});
   const mistake=allowPrivate ? matchPrepared('Tell me about a time you made a mistake.') : null;
   if(mistake)return {...mistake,source:'prepared'};
 }
 if(personalStory && /\bpressure\b/i.test(text)){
   const custom=preparationSection(params.playbook,['Stress story','Pressure story','Deadline story']);
   if(custom)return prepared(custom,'deadline_story',{provenance:'Playbook da preparação ativa'});
   if(allowPrivate)return prepared(privateSource('deadline_story'),'deadline_story',{storyId:candidateText("question-block-s51")});
 }
 if(personalStory && /\bdeadlines?\b/i.test(text)){
   const fact=preparationSection(params.playbook,['Deadline story','Deadline example']) || explicitFact(params.playbook,/^\s*Deadline (?:story|example)\s*:/i);
   if(fact)return prepared(fact,'deadline_story',{provenance:'Playbook da preparação ativa'});
   if(allowPrivate)return prepared(privateSource('deadline_story'),'deadline_story',{storyId:candidateText("question-block-s52")});
 }
 if(personalStory && /\binitiative\b/i.test(text)){
   const custom=preparationSection(params.playbook,['Initiative story','Initiative example']);
   if(custom)return prepared(custom,'initiative_story',{provenance:'Playbook da preparação ativa'});
   if(allowPrivate){
     let answer=candidateText("question-block-t53", [privateSource('improve_mature_system')]);
     const rewrite=TUNING.storyRewrites?.initiative_story;
     for(const [from,to] of rewrite?.replacements||[])answer=answer.replace(from,()=>to);
     if(rewrite?.whenSuffix&&/when was|when did/i.test(text))answer+=rewrite.whenSuffix;
     return prepared(answer,'initiative_story',{storyId:rewrite?.storyId||'verified_initiative'});
   }
 }
 if(personalStory && /\bcommunication(?: skills?)?\b/i.test(text)){
   const custom=preparationSection(params.playbook,['Communication story','Communication example']);
   if(custom)return prepared(custom,'communication_story',{provenance:'Playbook da preparação ativa'});
   if(allowPrivate)return prepared(candidateText("question-block-s54"),'communication_story',{storyId:'current_qa_alignment'});
 }
 if(allowPrivate && /\bwhy did you apply\b/i.test(text) && candidatePattern("question-block-r55").test(text)){
   return prepared(`${privateSource('why_role')} ${privateSource('why_company')}`,'why_role');
 }
 if((/\b(?:why did you|what made you) apply\b/i.test(text) && /\b(?:this role|this job|interviewing)\b/i.test(text))
   || /\bwhy are you interviewing\b/i.test(text)
   || /\bwhy (?:are you|do you feel) interested in (?:this|the) (?:opportunity|role|position|job)\b/i.test(text)
   || /\bwhat interests you about (?:this|the) (?:opportunity|role|position|job)\b/i.test(text)){
   const motivation = roleMotivation(params);
   if(motivation) return prepared(motivation,'why_role',{provenance: preparationSection(params.playbook,['Target role motivation','Role motivation','Why this role','Company and role motivation']) ? 'Playbook da preparação ativa' : 'Playbook anexado pelo usuário'});
 }
 const topics=[...new Set(parts.map(questionTopic).filter(Boolean))];
 const topic=topics.length===1?topics[0]:null;
 if(/strength/i.test(text) && /(?:weakness|area.{0,20}improv|working.{0,20}improv|development area)/i.test(text) && privateSource('strengths') && privateSource('weaknesses'))return prepared(`${privateSource('strengths')} ${privateSource('weaknesses')}`,'compound_answer',{intents:['strengths','weaknesses']});
 if(parts.length>1 && topic==='strengths') {
   const base = factReply(params,'strengths',['Strengths'])?.answer || privateSource('strengths');
   if (base) return prepared(`${base} ${allowPrivate && /benefit/i.test(text)?benefit:''}`.trim(),'strengths');
 }
 if(parts.length>1 && topic==='weaknesses') {
   const base = factReply(params,'weaknesses',['Development areas','Weaknesses'])?.answer || privateSource('weaknesses');
   if (base) return prepared(base,'weaknesses');
 }
 if(parts.length>1 && topic==='motivation'){
   const mot = roleMotivation(params);
   if (mot) return prepared(mot,'why_role');
 }
 if(qualityFocused){
   const match=matchPrepared(text);
   const intent=match?.mode==='direct'?match.intent:null;
   if(intent==='intro')return factReply(params,'intro',['Professional introduction','Elevator pitch']);
   if(intent==='career_relevant')return prepared(candidateText("question-block-t56", [matchPrepared('How would you describe your career journey?')?.answer || '']),'career_relevant',{provenance:'Vaga ativa e trajetória confirmada'});
   if(intent==='why_hire')return prepared(QUALITY_ANSWERS[intent],intent,{provenance:'Vaga ativa e fatos confirmados'});
   if(intent==='why_role')return prepared(roleMotivation(params),'why_role');
 }
 if(allowPrivate && parts.length>1){
   // Uma resposta escrita especificamente para a frase inteira é melhor que concatenar duas respostas parciais.
   const whole=matchPrepared(text);
   if(whole?.mode==='direct' && whole.confidence>=0.95)return {...whole,source:'prepared'};
   const hits=parts.map(q=>matchPrepared(q));
   if(hits.every(hit=>hit?.mode==='direct')){
     const unique=[...new Map(hits.map(hit=>[hit.intent,hit])).values()];
     return prepared(unique.map(hit=>hit.answer).join(' '),'compound_answer',{kind:unique.every(hit=>hit.kind==='personal')?'personal':'concept',intents:unique.map(hit=>hit.intent)});
   }
 }
 return null;
}
