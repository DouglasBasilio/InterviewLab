/** Sinais explícitos de aula e de frase cortada; não removem vocabulário técnico legítimo. */
export function isInterviewNarration(text) {
  if (/^(?:(?:ok(?:ay)?|so|well|and|right)[, ]+)*(?:they (?:are|'re) (?:the )?(?:route )?guards|why (?:i['\u2019]m|i am|am i) telling you this|one is related to performance and the other (?:one )?is related to security)[.!?\s]*$/i.test(text.trim())) return true;
  return /\b(?:subscribe\b.{0,60}(?:below|channel|bell)|hit (?:the |that )?(?:little )?bell|don['’]t forget to like|welcome back to (?:the|our|my) channel|in this video we(?:'ll| will) (?:cover|walk through|go over|look at|discuss)|pause the video|notice how the candidate|here(?:'s| is) an? example of an? (?:strong|great|good|winning) (?:response|answer)|sample answers?|interview tips?|how to ace your|coming up with your own response|your self-response is all about|is (?:that|this) question guaranteed|this question (?:is bound to|doesn['’]t go away)|best way to (?:answer|respond)|use situation,? the first part of your answer|(?:can also be|also) asked (?:as|with slight variations)|explain (?:to )?them why you are|remember that the interviewers|interviewers and recruiters usually know|chances of getting a job offer)\b/i.test(text)
    || /\bgive an example where describe a project or idea\b/i.test(text)
    || /\b(?:what['’]s really important is to answer|did you know that a bad hiring decision|another common .{0,20}interview question)\b/i.test(text)
    || /^(?:which made a big difference and helped me|which is why i['’]m so passionate)\b/i.test(text)
    || /\b(?:how|what)\b.{0,30}\b(?:you should|you must) (?:answer|respond)\b/i.test(text);
}

export function isIncompleteInterviewQuestion(text) {
  const value = String(text || '').trim();
  return /^(?:tell (?:me|us) about(?: your (?:previous )?experience with)?|what is the difference between|could you explain how|in your previous project|what would you do if)[?.!]*$/i.test(value)
    || /(?:\.\.\.|…)\s*$/.test(value)
    || /\b(?:why do you|what is the best|could you please tell (?:us|me)|what are your greatest w-|what do you think is more important|how do you think you can contribute to overcome|what is it about this job that you are particularly)[?.!\s]*$/i.test(value)
    || /^are you really the right f\*+ing[?.!\s]*$/i.test(value);
}
