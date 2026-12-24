// Builds a fictional schema-v1 dataset in a fresh temporary directory OUTSIDE the source tree.
import { mkdtempSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { genericDataset } from '../../server/generic-data.mjs';
import { encodeDataset } from '../../server/private-data-contract.mjs';
import { PRESENTATION_KEYS } from '../../server/presentation-keys.mjs';

const TECHNICAL = [
  { id: 'dependency_injection', kind: 'concept', q: ['What is dependency injection?'], keys: ['dependency injection'],
    a: 'Dependency injection passes collaborators in from outside so classes depend on abstractions.' },
  { id: 'solid', kind: 'concept', q: ['What are the SOLID principles?'], keys: ['solid principles', 'solid'],
    a: 'SOLID is five design principles: single responsibility, open closed, Liskov substitution, interface segregation and dependency inversion.' },
  { id: 'cqrs', kind: 'concept', q: ['What is CQRS?'], keys: ['cqrs'],
    a: 'CQRS separates the write model from the read model so each can be optimized independently.' }
];
const PERSONAL = [
  { id: 'strengths', kind: 'personal', q: ['What are your strengths?', 'What are your biggest strengths?'], keys: ['strength'], a: 'FICTIONAL: I document decisions and keep changes small.' },
  { id: 'weaknesses', kind: 'personal', q: ['What are your weaknesses?', 'What are your biggest weaknesses?'], keys: ['weakness'], a: 'FICTIONAL: I double-check edge cases before shipping.' }
];

/** `legacy: true` adds an inert synthetic `presentation` block, which is what switches the app into legacy-compatible routing. */
export function writeSyntheticDataset({ legacy = false } = {}) {
  const data = genericDataset();
  data.records.TECHNICAL = TECHNICAL;
  data.records.PERSONAL = PERSONAL;
  data.records.CV_PROFILE.identity.name = 'Fictional Example Candidate';
  if (legacy) {
    data.presentation = {
      text: Object.fromEntries(PRESENTATION_KEYS.text.map(key => [key, `Synthetic text for ${key}.`])),
      // `(?!)` never matches, so the dataset-specific handlers stay inert: this exercises routing, not private wording.
      patterns: Object.fromEntries(PRESENTATION_KEYS.patterns.map(key => [key, { $regex: '(?!)', flags: '' }])),
      cvRules: {}
    };
  }
  const dir = mkdtempSync(path.join(os.tmpdir(), 'interviewlab-synthetic-'));
  writeFileSync(path.join(dir, 'dataset.v1.json'), encodeDataset(data));
  return dir;
}
