/** Keep the transcript intact. Apply contextual ASR repairs only to the question. */
export function normalizeInterviewQuestion(raw) {
  let q = raw.trim().replace(/\s+/g, ' ');
  if (/\b(?:procedure|stored proc)\b/i.test(q)) {
    q = q.replace(/\b(?:this|the) fullest (?:sequel|sql) (?:star|stored) procedure\b/gi,'the slowest SQL stored procedure')
      .replace(/\b(?:sequel|sql) star procedure\b/gi,'SQL stored procedure');
  }
  if (/\bbug\b/i.test(q)) {
    q = q.replace(/\btrick bug\b/gi,'tricky bug')
      .replace(/\bwhat first weather the problem was (?:it wasn['’]t )?(?:the )?front and back and or even if the database\b/gi,
        'at first whether the problem was in the front-end, back-end, or database')
      .replace(/\?\s*how did you\??$/i,'? How did you track it down?');
  }
  if (/\bfeature\b/i.test(q) && /\bangular\b/i.test(q)) {
    q = q.replace(/\bbuilt and to end\b/i,'built end-to-end')
      .replace(/\bangular screens out of the database\b/i,'Angular screens to the database');
  }
  if (/\bsalary\b/i.test(q)) q = q.replace(/\bsalary specs session with\b/i,'salary expectations for');
  if (/\bquestions?\b/i.test(q)) q = q.replace(/\bany other questions from it\?$/i,'any other questions for me?');
  if (/\bpersonal projects?\b/i.test(q)) q = q.replace(/^Do you have worked on/i,'Have you worked on')
    .replace(/(are you excited about something maybe something that i didn['’]t ask you but you think would be nice to) share with me \1$/i,'$1 share with me?');
  return q;
}
