import { mkdirSync, realpathSync, writeFileSync, readFileSync, existsSync } from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { encodeDataset, decodeDataset, hydrateDataset, validateDataset } from './private-data-contract.mjs';
export function writeNewDataset(dataset, directory, sourceRoot) {
  if(!path.isAbsolute(directory))throw new Error('Destination must be absolute.');
  const text=encodeDataset(dataset);
  hydrateDataset(decodeDataset(text));
  const source=realpathSync(sourceRoot), requested=path.resolve(directory);
  const parent=realpathSync(path.dirname(requested)), target=path.join(parent,path.basename(requested));
  const rel=path.relative(source,target);
  if(rel===''||(!rel.startsWith('..'+path.sep)&&!path.isAbsolute(rel)))throw new Error('Destination must be outside source.');
  if(existsSync(target))throw new Error('Destination already exists; nothing overwritten.');
  mkdirSync(target);
  const file=path.join(target,'dataset.v1.json');
  writeFileSync(file,text,{flag:'wx',mode:0o600});
  const hash=value=>createHash('sha256').update(value).digest('hex');
  if(hash(readFileSync(file))!==hash(text))throw new Error('Export verification failed; originals unchanged.');
  return {written:true,sha256:hash(text)};
}

const KEY = /^[A-Za-z0-9_]{1,80}$/;
/**
 * Returns a NEW dataset object; the input is never modified. `renames` is a list of [oldKey, newKey] playbook
 * keys. `tuning` (optional) replaces the dataset's tuning section; `diagrams` (optional) is merged into presentation.diagrams. The result is validated before use.
 */
export function migrateDataset(dataset, { renames = [], tuning, diagrams } = {}) {
  const next = JSON.parse(JSON.stringify(dataset));
  const answers = next.records?.PLAYBOOK_ANSWERS;
  for (const [from, to] of renames) {
    if (!KEY.test(from) || !KEY.test(to)) throw new Error('Invalid playbook key name.');
    if (!answers || !Object.hasOwn(answers, from)) throw new Error('Playbook key to rename was not found.');
    if (Object.hasOwn(answers, to)) throw new Error('Rename target already exists; nothing changed.');
    answers[to] = answers[from];
    delete answers[from];
  }
  if (tuning !== undefined) next.tuning = tuning;
  if (diagrams !== undefined) {
    if (!next.presentation) throw new Error('Diagrams require a dataset with a presentation section.');
    next.presentation.diagrams = { ...(next.presentation.diagrams || {}), ...diagrams };
  }
  return validateDataset(next);
}
