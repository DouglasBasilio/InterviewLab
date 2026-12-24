import { TUNING, dataset } from './private-data.mjs';
import { configureSpeechCorrections } from '../shared/speech.mjs';
import { configureTurnJoins } from '../shared/turns.mjs';
const pattern = p => ({ regex: p.$regex, flags: p.flags });
/** Serializable, already-validated rules for the browser. Empty in generic mode. */
export function speechRules(tuning = TUNING) {
  return {
    speech: (tuning.speechCorrections || []).map(rule => ({ ...pattern(rule.pattern), replacement: rule.replacement })),
    turnJoins: (tuning.turnJoins || []).map(join => ({ previous: pattern(join.previous), current: pattern(join.current) }))
  };
}
/** Browser-facing payload: speech rules, turn joins and optional diagram specs. */
export function runtimeTuning(tuning = TUNING, diagrams = dataset.presentation?.diagrams || {}) {
  return { ...speechRules(tuning), diagrams };
}
export function applyTuning(tuning = TUNING) {
  const rules = speechRules(tuning);
  configureSpeechCorrections(rules.speech);
  configureTurnJoins(rules.turnJoins);
  return rules;
}
applyTuning();
