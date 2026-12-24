#!/usr/bin/env node
// Local, explicit, non-destructive dataset migration. Reads one external dataset and writes a NEW one.
// The source is never modified and an existing destination is never overwritten.
//   node scripts/migrate-private-data.mjs --from <abs dir> --to <abs NEW dir>
//        [--rename-playbook-key OLD=NEW]... [--tuning-file <abs json>] [--diagrams-file <abs json>] [--dry-run]
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { readExternalDataset, validateTuning } from '../server/private-data-contract.mjs';
import { migrateDataset, writeNewDataset } from '../server/private-data-migration.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const args = process.argv.slice(2);
const options = { renames: [], dryRun: false };
for (let i = 0; i < args.length; i++) {
  const arg = args[i];
  if (arg === '--dry-run') options.dryRun = true;
  else if (arg === '--from') options.from = args[++i];
  else if (arg === '--to') options.to = args[++i];
  else if (arg === '--tuning-file') options.tuningFile = args[++i];
  else if (arg === '--diagrams-file') options.diagramsFile = args[++i];
  else if (arg === '--rename-playbook-key') {
    const [from, to, ...extra] = String(args[++i] || '').split('=');
    if (!from || !to || extra.length) { console.error('Use --rename-playbook-key OLD=NEW.'); process.exit(2); }
    options.renames.push([from, to]);
  } else { console.error('Unknown argument.'); process.exit(2); }
}
if (!options.from || !options.to || !path.isAbsolute(options.from) || !path.isAbsolute(options.to)) {
  console.error('Both --from and --to must be absolute paths.'); process.exit(2);
}
try {
  const source = readExternalDataset(options.from, root);
  const tuning = options.tuningFile ? validateTuning(JSON.parse(readFileSync(options.tuningFile, 'utf8'))) : undefined;
  const diagrams = options.diagramsFile ? JSON.parse(readFileSync(options.diagramsFile, 'utf8')) : undefined;
  const migrated = migrateDataset(source, { renames: options.renames, tuning, diagrams });
  if (options.dryRun) { console.log('Dry run OK: migrated dataset is valid. Nothing written.'); process.exit(0); }
  const result = writeNewDataset(migrated, options.to, root);
  console.log(`Wrote new dataset. SHA-256 ${result.sha256}. Source untouched.`);
} catch (error) {
  console.error(`Migration refused: ${error.message || 'invalid input'}`);
  process.exit(1);
}
