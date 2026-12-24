import 'dotenv/config';
import { fileURLToPath } from 'node:url';
import { genericDataset } from './generic-data.mjs';
import { readExternalDataset, hydrateDataset } from './private-data-contract.mjs';
import { validatePattern } from './private-data-contract.mjs';
import { renderPresentation } from '../shared/presentation.mjs';
const root = fileURLToPath(new URL('../', import.meta.url));
const configured = process.env.INTERVIEWLAB_DATA_MODE;
export const DATA_MODE = configured || (process.env.INTERVIEWLAB_DATA_DIR ? 'private' : 'generic');
if (!['private','generic'].includes(DATA_MODE)) throw new Error('Invalid INTERVIEWLAB_DATA_MODE.');
export const dataset = DATA_MODE === 'generic' ? genericDataset() : DATA_MODE === 'private'
  ? readExternalDataset(process.env.INTERVIEWLAB_DATA_DIR || '', root)
  : genericDataset();
export const { CV_PROFILE, TECHNICAL, PERSONAL, PROFILE, LESSONS, REFERENCES, PLAYBOOK_ANSWERS,
  EXPERIENCE_INDEX, EXPERIENCE_BOUNDARIES, COMPANY_ALIASES, CURRENT_COMPANY, CURRENT_PROJECT_FACT_LABELS, CURRENT_PROJECT_SECTIONS } = hydrateDataset(dataset);
// Capability follows the validated data, not its location or a hidden user identity.
export const LEGACY_COMPATIBILITY = Boolean(dataset.presentation);
export const TUNING = dataset.tuning || {};
// Compatibility for datasets written before a playbook key was renamed: {currentKey: legacyKey}. Never overwrites an existing key.
for (const [current, legacy] of Object.entries(TUNING.playbookAliases || {})) {
  if (!(current in PLAYBOOK_ANSWERS) && Object.hasOwn(PLAYBOOK_ANSWERS, legacy)) PLAYBOOK_ANSWERS[current] = PLAYBOOK_ANSWERS[legacy];
}
export const candidateText = (key, values) => renderPresentation(dataset.presentation, key, values);
const patterns = Object.fromEntries(Object.entries(dataset.presentation?.patterns || {}).map(([key,value])=>[key,validatePattern(value)]));
export const candidatePattern = key => patterns[key] || /(?!)/;
if (TUNING.cv) CV_PROFILE.tuning = TUNING.cv;
if (dataset.presentation) {
  CV_PROFILE.presentation = { text: Object.fromEntries(Object.entries(dataset.presentation.text).filter(([key])=>key.startsWith('cv-tailor-'))) };
  CV_PROFILE.privacyRules = dataset.presentation.cvRules;
} else if (CV_PROFILE.professionalSummary === undefined) CV_PROFILE.professionalSummary = 'No verified professional summary provided.';
export function missingCandidateReply() {
  return { source: 'needs-source', intent: 'candidate_information', kind: 'personal', allowDeepen: false,
    answer: 'Candidate facts have not been confirmed for this question. Add a verified profile or playbook before answering.' };
}
