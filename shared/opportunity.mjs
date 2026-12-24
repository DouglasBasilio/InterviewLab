/** Reconhece vagas de qualidade sem confundir testes de rotina com o foco da função. */
export function isQualityEngineeringJob(job = '') {
  const text = String(job);
  if (/^\s*(?:(?:senior|lead|staff|principal)\s+)?(?:sdet|software development engineer in test|qa automation engineer|quality automation engineer)\b/i.test(text)) {
    return true;
  }
  const specialty = /\b(?:sdet|software development engineer in test|(?:quality engineering|test engineering) services|(?:provide|providing) (?:software )?(?:quality assurance|quality engineering|test engineering))\b/i;
  const automation = /\b(?:test automation|automated test frameworks?|automation frameworks?|automated testing solutions)\b/i;
  return specialty.test(text) && automation.test(text);
}
