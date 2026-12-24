import { completeInterviewPrompt } from './interview-intent.mjs';
import { QuestionTurnBuffer } from './turns.mjs';
import { MeetingTurnBuffer, MEETING_MAX_AGE_MS } from './meeting-auto.mjs';
export function speechPolicy(mode){
 return mode==='meeting'
  ? {maxAgeMs:MEETING_MAX_AGE_MS,settleMs:2400,waitForAudio:true}
  : {maxAgeMs:15000,settleMs:1200,quietTargetMs:1500,minSettleMs:120,openHoldMs:1800,waitForAudio:true};
}
/**
 * Computes how long to wait after transcription arrival before triggering auto-answer.
 * For complete (closed) interview questions, quiet time already elapsed since end of speech
 * (silence detection + transcription) counts toward the settle window so slow transcription
 * never piles a redundant settle delay on top of unbroken silence.
 */
export function computeSettleDelayMs(mode, { cutAt = null, now = 0, open = false, finalQuestion = false } = {}) {
 const policy = speechPolicy(mode);
 if (mode === 'meeting') return policy.settleMs;
 if (open) return policy.openHoldMs ?? policy.settleMs;
 if (Number.isFinite(cutAt) && Number.isFinite(now) && now >= cutAt) {
  // A punctuated streaming final already passed endpointing. Keep the voice/queue checks at dispatch.
  const quietTarget = mode === 'interview' && finalQuestion ? 1000 : (policy.quietTargetMs ?? policy.settleMs);
  const floor = policy.minSettleMs ?? 120;
  return Math.max(floor, Math.round(quietTarget - (now - cutAt)));
 }
 return policy.settleMs;
}
// Keep the buffer open for continuations. Only accelerate dispatch after streaming endpointing.
export function interviewSettleOptions(mode, packet, current) {
 const streaming = mode === 'interview' && current.traceId?.startsWith('str-');
 const complete = streaming && !packet.waiting && !packet.dangling && completeInterviewPrompt(current.text);
 return {
  open: Boolean(packet.open && !complete),
  finalQuestion: Boolean(streaming && (complete || /\?\s*$/.test(current.text)))
 };
}

export class SpeechRouter {
 constructor(){this.interview=new QuestionTurnBuffer();this.meeting=new MeetingTurnBuffer();}
 push(mode,text,at,options={}){return mode==='meeting'?this.meeting.push(text,at):this.interview.push(text,at,{...options,codingMode:mode==='coding'});}
 ready(mode,{speaking=false,transcribing=false,pending=0,finalizing=0}={}){return !speechPolicy(mode).waitForAudio||!(speaking||transcribing||pending||finalizing);}
 reset(){this.interview=new QuestionTurnBuffer();this.meeting=new MeetingTurnBuffer();}
}

// Evita enviar pausas curtas como trechos isolados ("You need to" / "take a look").
export const MEETING_SEGMENT_CONFIG = { minSegmentMs: 3200, silenceMs: 1100, maxSegmentMs: 8000 };
// Equilibra responsividade e pausas naturais: 750 ms cobre pausas curtas de respiração/raciocínio
// enquanto corta trechos curtos sem espera artificial; idleMs menor evita silêncio acumulado no início.
export const INTERVIEW_SEGMENT_CONFIG = { minSegmentMs: 1200, silenceMs: 750, maxSegmentMs: 10000, idleMs: 3000 };
