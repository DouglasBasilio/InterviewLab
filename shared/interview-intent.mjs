import { isContextualFollowUp, isStoryFollowUp } from './followup.mjs';

// Whole utterances only. A trailing employer, technology, or second question changes the intent.
const families = [
  ['why_change', /^(?:why (?:do you want to leave|are you leaving) your current (?:company|employer|role|job)|what made you (?:decide to )?explore the market|what would make you leave your current (?:employer|company)|what are you looking for in your next (?:position|job|role))$/],
  ['employed', /^(?:are you (?:currently|still) (?:employed|working)|i['’]m curious whether you['’]re still employed|do you currently have a job)$/],
  ['level_fit', /^(?:why would you move from (?:a )?senior to (?:a )?mid[ -]level(?: role| position)?|you(?: are|['’]re) already a senior (?:developer|engineer),? right[?.!]? (?:so )?why this (?:position|role)|isn['’]t (?:this|that)(?: role)? a step backwards?(?: for you)?|why (?:take|apply for) a mid[ -]level role)$/],
  ['overqualified', /^(?:are you|don['’]t you think you['’]re|do you feel) overqualified(?: for this (?:role|position|job))?$/],
  ['scope_fit', /^(?:(?:would you be|are you) (?:comfortable|okay) with (?:fewer|less) responsibilities|what if the responsibilities are below your current experience|what about a smaller scope)$/],
  ['reporting', /^(?:would you be|are you) (?:comfortable|okay) reporting to (?:another|a) (?:technical|tech|team) lead$/],
  ['motivation', /^(?:what motivates you(?: at work)?|what keeps you motivated|what drives you)$/],
  ['why_company', /^(?:why (?:are you interested in )?(?:this|our) company|why (?:do you want to )?work (?:here|with us))$/],
  ['retention', /^(?:would you leave if you (?:received|got) a senior(?:[ -]level)? offer|(?:and )?if a senior offer came along|how can we be sure (?:that )?you(?: will|['’]ll) stay(?: with us)?|what would make you stay)$/],
  ['self_assessment', /^what are your strengths and weaknesses$/],
  ['english_proficiency', /^how comfortable are you working in english$/],
  ['closing', /^(?:(?:ok(?:ay)?|so|and|well)[, ]+){0,3}(?:(?:do you (?:do )?have )?any (?:(?:other|more|final|further) )?questions(?: for (?:me|us))?|what questions do you have for (?:me|us)|what would you like to ask (?:me|us)|is there anything(?: else)? you(?:['’]d| would) like to (?:know|ask)(?: (?:me|us))?|anything else before we (?:finish|wrap up))(?:, [a-z]{2,18})?$/],
  ['intro', /^(?:feel free to introduce yourself(?: and then we['’]ll continue with the technical questions)?|(?:can|could) you (?:give us a quick introduction|tell us a little about your background)|please introduce yourself)$/],
  ['why_change', /^(?:why (?:do you want to|would you) (?:change jobs|leave your current position)|why are you (?:open to|looking for) (?:a change|new opportunities)|what made you start looking)$/],
  ['salary', /^(?:what (?:is your expected (?:salary|rate)|are your (?:monthly |hourly )?(?:salary|rate|compensation) expectations)|how much are you (?:expecting|looking for)|what(?:['’]s| is) your (?:expected|desired) (?:monthly |hourly )?(?:salary|rate|compensation))$/],
  ['start_date', /^(?:when (?:are you available|would you be able) to start|(?:can|could|would) you start (?:on )?january (?:4(?:th)?|fourth)(?:,? 2027)?|how much notice do you need)$/],
  ['overlap', /^(?:how (?:many hours can you|much can you) overlap with us (?:business |working )?hours|are you available (?:during|to work) us (?:business |working )?hours)$/],
  ['current_technologies', /^(?:what (?:is|was) the (?:latest |current )?version of (?:angular|\.?net) you (?:use|work with|have worked with)|(?:which|what) (?:version(?:s)? of (?:angular|\.?net)|(?:angular|\.?net) versions?) (?:do you (?:currently )?(?:use|work with)|are you (?:using|working with)|have you (?:used|worked with))|was the (?:ah,? )?the latest version that you work\?? with in angular)$/],
  ['dotnet_versions', /^(?:can you (?:describe|tell me about)|what is) your experience with (?:both )?\.?net framework(?: (?:and|vs) (?:modern )?\.?net(?: core)?)?$/],
  ['production_issue_boundary', /^(?:can you (?:describe|tell me about)|tell me about|describe) a (?:time you (?:handled|resolved) a )?(?:critical |major )?production (?:issue|incident|outage)(?: you (?:handled|resolved))?$/],
  ...['winforms', 'windows services', 'sftp', 'soap'].map(topic => [
    topic.replace(' ', '_'), new RegExp('^(?:can you tell (?:me|us) about your experience with|what is your experience with|how (?:comfortable|familiar) are you with|have you (?:ever )?(?:used|worked with)|do you have (?:any |hands-on |production )?experience (?:in|with)) ' + (topic === 'winforms' ? '(?:win ?forms|windows forms)' : topic) + '(?: before| in production)?$')
  ]),
  ['intro', /^(?:introduce yourself|tell (?:me|us) (?:a (?:little|bit|little bit) )?about yourself|(?:walk|talk) (?:me|us) through your (?:resume|cv|background|career)|(?:describe|summarize|tell (?:me|us) about) your (?:professional |career |work )?background)$/],
  ['previous_experience', /^(?:tell (?:me|us) (?:a (?:little|bit|little bit) )?about|describe|(?:walk|talk) (?:me|us) through|summarize|give (?:me|us) (?:a brief |an )?overview of) your (?:(?:previous|prior|past|earlier) (?:(?:professional|work|job) )?experience|(?:professional|work) experience|employment history)$/],
  ['current_company_business', /^what does your current company do$/],
  ['current_role', /^(?:what are you (?:(?:currently )?working on(?: (?:now|these days|currently))?)|(?:describe|tell me about) your current (?:role|job|project)|what do you do in your current role)$/],
  ['current_responsibilities', /^(?:what (?:are|is) your (?:(?:current|main|primary|key|day to day) )?responsibilit(?:y|ies)|what are you responsible for)(?: in your current (?:job|role|project))?$/],
  ['current_technologies', /^(?:what is your (?:current )?(?:tech(?:nology)? )?stack|(?:what|which) technologies (?:do you (?:currently use|use (?:today|in your current role))|are you (?:currently )?(?:using|working with)))$/],
  ['why_change', /^why are you (?:looking for (?:a |another )?(?:new )?(?:opportunity|role|job)|considering a change|leaving your current (?:job|role))$/],
  ['why_role', /^(?:why (?:are you interested in|did you apply for)|what interests you about) (?:this|the|our) (?:role|job|position|opportunity)$/],
  ['why_hire', /^(?:why should (?:we|i) hire you|what makes you a good fit(?: for this role)?)$/],
  ['strengths', /^what (?:is|are) your (?:(?:main|greatest|biggest|key|top) )?strengths?$/],
  ['independent_work', /^how do you work independently(?: when requirements are unclear)?$/],
  ['remote_updates', /^how do you keep (?:a|your) remote team (?:informed|updated)$/],
  ['weaknesses', /^what (?:is|are) your (?:(?:main|greatest|biggest) )?(?:weaknesses|weakness|development areas?)$/],
  ['achievement', /^(?:what is your (?:biggest|greatest|proudest) (?:professional )?(?:achievement|accomplishment)|what are you most proud of)$/],
  ['challenging_feature', /^(?:tell (?:me|us) about|describe|walk me through) (?:a|your most|the most) (?:challenging|difficult|complex) (?:project|feature)(?: you (?:worked on|implemented|built))?$/],
  ['production_issue_boundary', /^(?:tell (?:me|us) about|describe) (?:a|an) (?:production (?:incident|issue|outage)|incident in production)(?: you handled)?$/],
  ['mistake_story', /^(?:tell (?:me|us) about|describe) (?:a mistake you (?:made|have made)|a time you made a mistake)(?: at work)?$/],
  ['pressure_deadlines', /^how do you (?:(?:handle|manage|deal with) (?:pressure|stress|tight deadlines)|work under pressure)$/],
  ['disagreement', /^how do you (?:resolve|handle|deal with) (?:team )?(?:disagreements?|conflicts?)(?: (?:in|with) (?:a|your|the) (?:small )?team)?$/],
  ['priorities', /^how do you (?:prioritize|organize|manage) (?:your |competing )?(?:tasks|priorities|work|workload)$/],
  ['five_years', /^what are your (?:long term |short term )?(?:career|professional) goals$|^where do you see yourself in (?:five|5) years$/],
  ['salary', /^(?:what are your (?:salary|compensation|pay|rate) expectations|what (?:salary|rate|compensation) are you looking for)$/],
  ['start_date', /^(?:(?:when|how soon) (?:can|could|would) you (?:start|join)|what is your (?:availability|notice period|earliest start date))$/],
  ['english_proficiency', /^(?:how comfortable are you (?:speaking|with) english|how is your english|what is your english level)$/],
  ['international_teams', /^(?:have you (?:ever )?worked with|do you have experience (?:working )?with|how do you (?:work|collaborate) with) (?:international|global|distributed) teams$/],
  ['seniority', /^what makes you a senior(?: software)? (?:engineer|developer)$/],
  ['ai_assisted_engineering', /^how do you (?:use|work with) (?:ai|artificial intelligence)(?: tools)?(?: (?:in|for) (?:your )?(?:software development|daily work|workflow|coding|development process))?$/],
  ['dotnet_versions', /^(?:have you (?:worked with|used)|do you have experience with) (?:both )?\.?net framework and (?:modern )?\.?net$/],
  ['level_fit', /^(?:you(?: are|['’]re) a senior (?:engineer|developer)[.,]? )?(?:why (?:are you (?:considering|applying for)|consider)|why would you take) a mid[ -]level (?:role|position|job)$/],
  ['overlap', /^(?:can|could) you (?:overlap with|work during) (?:us|u\.s\.) (?:business|working) hours$/],
  ...['winforms', 'windows services', 'sftp', 'soap'].map(topic => [
    topic.replace(' ', '_'), new RegExp('^(?:have you (?:ever )?(?:worked with|used)|what experience do you have with|tell me about your experience with|do you have experience with) ' + topic + '(?: in production)?$')
  ])
];

const WH_STRANDED_PREP_HEAD = /^(?:(?:so|and|okay|ok|well|now|also|alright|right|yeah|um|uh|hmm|actually)[,\s]+)*(?:(?:can|could|would)\s+you\s+(?:tell\s+(?:me|us)|share|explain)\s+)?(?:what|which|who|whom|where)\b/i;
const WH_STRANDED_PREP_PREDICATE = new RegExp([
  String.raw`\b(?:working|worked|work|focus(?:ing|ed)?|depend(?:s|ed|ing)?|rely(?:ing)?|relied|based|built|running|operating|involved|concentrat(?:ing|ed)?|plan(?:ning)?)\s+on$`,
  String.raw`\b(?:working|worked|work|deal(?:ing|t)?|familiar|comfortable|experienced|involved|integrat(?:ing|ed)?|struggl(?:ing|ed)?|help(?:ing|ed)?|start(?:ing|ed)?|agree(?:ing)?|disagree(?:ing)?|collaborat(?:ing|ed)?|interact(?:ing|ed)?|pair(?:ing|ed)?)\s+with$`,
  String.raw`\b(?:responsible|looking|known|used|built|designed|waiting|hoping|aiming|applying|preparing|asking|good|suited|meant|intended|needed|required)\s+for$`,
  String.raw`\b(?:proud|capable|afraid|aware|fond|sure|tired|part|made|composed|consist(?:s|ing)?)\s+of$`,
  String.raw`\b(?:report(?:s|ing|ed)?|belong(?:s|ing)?|refer(?:s|ring|red)?|lead(?:s|ing)?|led|similar|compared|used|accustomed|open|exposed|connect(?:s|ed|ing)?|linked|related|listen(?:ing)?|talk(?:ing|ed)?|speak(?:ing)?|spoke|spoken|contribute(?:s|d)?|contributing|reply(?:ing)?|respond(?:ing)?|migrating|migrated|moving|moved)\s+to$`,
  String.raw`\b(?:interested|involved|experienced|specialized|specializing|working|worked|participating|participated|invested|included|stored|written|implemented|deployed|running|used|based|located)\s+in$`,
  String.raw`\b(?:good|looking|working|aiming|skilled|proficient|strong)\s+at$`,
  String.raw`\b(?:come(?:s|ing)?|came|coming|learn(?:ed|ing)?|heard|hearing|derived|different|differ(?:s|ing)?|recover(?:ing|ed)?|migrating|migrated|moving|moved|benefit(?:s|ing|ed)?)\s+from$`,
  String.raw`\b(?:passionate|excited|curious|concerned|worried|thinking|thought|talking|talked|speaking|caring|care|learning|learned|asking|asked|enthusiastic|unsure|sure)\s+about$`,
  String.raw`\b(?:get(?:ting)?|got|run(?:ning)?|ran|look(?:ing|ed)?|turning|turned|diving|dived|dove|go(?:ing)?|went|split(?:ting)?|broken|breaking|integrated|integrating)\s+into$`,
].join('|'), 'i');
const WH_NOUN_HAVE_EXPERIENCE_WITH = /^(?:(?:so|and|okay|ok|well|now|also|alright|right|yeah|um|uh|hmm|actually)[,\s]+)*(?:what|which)\s+(?:[\p{L}\p{N}#+.-]+\s+){1,4}(?:do|did|have|would)\s+you\s+(?:have|had)\s+(?:[\w-]+\s+){0,2}(?:experience|exposure)\s+with$/iu;
const NON_ANTECEDENT_WORD = /^(?:are|is|was|were|am|do|does|did|have|has|had|can|could|would|should|will|shall|might|may|when|where|why|how|if|whether|because|while|so|and|or|but|time|times|situation|moment|occasion|day|week|month|year|period)$/i;
const REL_STRANDED_SUBJECT_RE = /\b([a-z][a-z0-9#+.-]{1,})\s+(?:(?:that|which|who)\s+)?(?:i|you|we|they|he|she)(?:['’](?:re|ve|d|ll)|\s+(?:are|were|have|had|do|did|can|could|would|should|will|might|may))?\s+(?:(?:been|have\s+been|had\s+to|need(?:ed)?\s+to|want(?:ed)?\s+to|currently|actively|recently|mostly|primarily|often|usually|always|also|particularly|especially|very|really|most|just|still)\s+){0,4}(?:working|worked|work|focus(?:ing|ed)?|depend(?:s|ed|ing)?|rely(?:ing)?|relied|based|built|running|operating|involved|concentrat(?:ing|ed)?|plan(?:ning)?|deal(?:ing|t)?|familiar|comfortable|experienced|integrat(?:ing|ed)?|struggl(?:ing|ed)?|help(?:ing|ed)?|start(?:ing|ed)?|agree(?:ing)?|disagree(?:ing)?|collaborat(?:ing|ed)?|interact(?:ing|ed)?|pair(?:ing|ed)?|responsible|looking|known|used|designed|waiting|hoping|aiming|applying|preparing|asking|good|suited|meant|intended|needed|required|proud|capable|afraid|aware|fond|sure|tired|part|made|composed|consist(?:s|ing)?|report(?:s|ing|ed)?|belong(?:s|ing)?|refer(?:s|ring|red)?|lead(?:s|ing)?|led|similar|compared|accustomed|open|exposed|connect(?:s|ed|ing)?|linked|related|listen(?:ing)?|talk(?:ing|ed)?|speak(?:ing)?|spoke|spoken|contribute(?:s|d)?|contributing|reply(?:ing)?|respond(?:ing)?|migrating|migrated|moving|moved|interested|specialized|specializing|participating|participated|invested|included|stored|written|implemented|deployed|located|skilled|proficient|strong|come(?:s|ing)?|came|coming|learn(?:ed|ing)?|heard|hearing|derived|different|differ(?:s|ing)?|recover(?:ing|ed)?|benefit(?:s|ing|ed)?|passionate|excited|curious|concerned|worried|thinking|thought|caring|care|enthusiastic|unsure|get(?:ting)?|got|run(?:ning)?|ran|turning|turned|diving|dived|dove|go(?:ing)?|went|split(?:ting)?|broken|breaking)\s+(?:on|with|for|of|to|in|at|from|about|into)$/i;

/**
 * True when an English interrogative or relative-clause prompt ends in a grammatically complete
 * stranded preposition (e.g. "What are you currently working on?", "Can you describe a personal
 * project you're currently working on?", "Describe a challenge you had to deal with."), while
 * rejecting incomplete fragments ("Tell me about", "Tell me about your experience with",
 * "Have you worked with", "Are you currently working on", "Tell me about a time you worked with").
 */
export function hasCompleteStrandedPreposition(text) {
  const body = String(text || '').trim().replace(/[?.!？"')\]\s]+$/, '');
  if (!body || body.split(/\s+/).length < 4) return false;
  if (WH_NOUN_HAVE_EXPERIENCE_WITH.test(body)) return true;
  if (WH_STRANDED_PREP_HEAD.test(body)) {
    // Require a finite/auxiliary verb somewhere before the final predicate so bare noun fragments stay incomplete.
    if (/\b(?:is|are|was|were|am|do|does|did|have|has|had|can|could|would|will|should|['’]re|['’]s|['’]ve|['’]d)\b/i.test(body) && WH_STRANDED_PREP_PREDICATE.test(body)) {
      return true;
    }
  }
  const relMatch = body.match(REL_STRANDED_SUBJECT_RE);
  if (relMatch && !NON_ANTECEDENT_WORD.test(relMatch[1]) && WH_STRANDED_PREP_PREDICATE.test(body)) {
    return true;
  }
  return false;
}

const COMPLETE_OBJECT_PRONOUN_RE = /\b(?:elaborate\s+on|expand\s+on|explain|clarify|describe|solve|solved|fix|fixed|handle|handled|resolve|resolved|test|tested|debug|debugged|validate|validated|review|reviewed|do|did|done|mean\s+by|think\s+(?:of|about)|feel\s+about|work\s+with|worked\s+with|learn\s+from|learned\s+from|example\s+of|more\s+about|depends?\s+on)\s+(?:that|this|it|them)$/i;

/**
 * True when an utterance ends in an object pronoun ("that", "this", "it", "them") that completes
 * a full verb/preposition phrase (e.g. "Could you elaborate on that", "How did you solve that").
 */
export function hasCompleteObjectPronoun(text) {
  const body = String(text || '').trim().replace(/[?.!？"')\]\s]+$/, '');
  if (!body) return false;
  if (!/\b(?:that|this|it|them)$/i.test(body)) return false;
  if (isContextualFollowUp(body) || isStoryFollowUp(body)) return true;
  return body.split(/\s+/).length >= 4 && COMPLETE_OBJECT_PRONOUN_RE.test(body);
}

export function interviewFamily(question) {
  const text = String(question || '').trim().toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '')
    .replace(/\s+/g, ' ').replace(/^(?:so,? |okay,? )?(?:(?:can|could|would) you )?(?:please )?(?:briefly )?(?=introduce|tell|describe|walk|talk|give|summarize)/, '')
    .replace(/^what['’]s /, 'what is ').replace(/(?<!\.)[.?!]$/, '').replace(/,? please$/, '');
  return families.find(([, pattern]) => pattern.test(text))?.[0] || '';
}

export function completeInterviewPrompt(text) {
  const trimmed = String(text || '').trim();
  if (!trimmed) return false;
  return Boolean(interviewFamily(trimmed))
    || hasCompleteStrandedPreposition(trimmed)
    || isContextualFollowUp(trimmed)
    || isStoryFollowUp(trimmed)
    || /^(?:(?:can|could) you )?(?:explain|what (?:is|are)|describe) (?:the )?(?:dependency injection|solid principles|clean architecture|(?:database )?sharding|back ?pressure(?: in streaming systems)?|difference between (?:soap and rest|rest and soap|ef core and dapper|dapper and ef core|(?:an )?observable and (?:a )?promise))[?.!]*$/i.test(trimmed);
}
