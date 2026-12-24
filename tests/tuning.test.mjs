import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { genericDataset } from '../server/generic-data.mjs';
import { encodeDataset, decodeDataset, hydrateDataset, validateDataset, validateTuning } from '../server/private-data-contract.mjs';
import { migrateDataset, writeNewDataset } from '../server/private-data-migration.mjs';
import { configureSpeechCorrections, normalizeSpeechText } from '../shared/speech.mjs';
import { configureTurnJoins } from '../shared/turns.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const pat = (re, flags = '') => ({ $regex: re, flags });
// Entirely fictional values: nothing here describes a real person, employer or career.
const tuningSample = () => ({
  speechCorrections: [{ pattern: pat('fictional misheard', 'i'), replacement: 'fictional corrected' }],
  hotwords: 'FictionalTerm AnotherTerm',
  turnJoins: [{ previous: pat('first part', 'i'), current: pat('second part', 'i') }],
  studyCategories: { sample_topic: 'Sample category' },
  studyProvenance: 'Synthetic provenance.',
  playbookAliases: { why_company: 'legacy_why' }
});
const withTuning = t => { const d = genericDataset(); d.tuning = t; return d; };

test('generic dataset carries no tuning and corrections default to none', () => {
  assert.equal(genericDataset().tuning, undefined);
  configureSpeechCorrections([]); configureTurnJoins([]);
  assert.equal(normalizeSpeechText('fictional misheard'), 'fictional misheard');
});

test('valid tuning round-trips through the dataset contract', () => {
  const text = encodeDataset(withTuning(tuningSample()));
  const decoded = decodeDataset(text);
  assert.ok(hydrateDataset(decoded));
  assert.equal(decoded.tuning.speechCorrections.length, 1);
  assert.equal(validateTuning(tuningSample()).hotwords, 'FictionalTerm AnotherTerm');
});

test('tuning fails closed on unknown keys and malformed values', () => {
  const bad = [
    { unknownKey: 1 },
    { speechCorrections: [{ pattern: pat('a', 'g'), replacement: 'b' }] },
    { speechCorrections: [{ pattern: pat('(a+)+b'), replacement: 'b' }] },
    { speechCorrections: [{ pattern: pat('a'), replacement: 'b', extra: 1 }] },
    { speechCorrections: [{ pattern: pat('['), replacement: 'b' }] },
    { hotwords: 'x'.repeat(4001) },
    { turnJoins: [{ previous: pat('a') }] },
    { cv: { surprise: [] } }
  ];
  for (const t of bad) assert.throws(() => validateTuning(t), undefined, JSON.stringify(t).slice(0, 60));
  assert.throws(() => validateDataset({ ...genericDataset(), tuning: [] }));
});

test('speech corrections come only from configuration; bad rules are ignored', () => {
  configureSpeechCorrections([
    { regex: 'fictional misheard', flags: 'i', replacement: 'fictional corrected' },
    { regex: '[', flags: '', replacement: 'x' }
  ]);
  assert.equal(normalizeSpeechText('A Fictional MISHEARD phrase'), 'A fictional corrected phrase');
  configureSpeechCorrections([]);
  assert.equal(normalizeSpeechText('fictional misheard'), 'fictional misheard');
});

test('turn joins accept configuration and ignore malformed entries', () => {
  assert.doesNotThrow(() => configureTurnJoins([
    { previous: { regex: 'a', flags: 'i' }, current: { regex: 'b', flags: 'i' } },
    { previous: { regex: '[', flags: '' }, current: { regex: 'b', flags: '' } },
    null
  ]));
  configureTurnJoins([]);
});

test('migration renames a playbook key without mutating the source and refuses collisions', () => {
  const source = genericDataset();
  source.records.PLAYBOOK_ANSWERS = { legacy_why: { a: 'Synthetic answer.' } };
  const frozen = JSON.stringify(source);
  const next = migrateDataset(source, { renames: [['legacy_why', 'why_company']], tuning: tuningSample() });
  assert.equal(JSON.stringify(source), frozen);
  assert.equal(next.records.PLAYBOOK_ANSWERS.why_company.a, 'Synthetic answer.');
  assert.equal(Object.hasOwn(next.records.PLAYBOOK_ANSWERS, 'legacy_why'), false);
  assert.throws(() => migrateDataset(source, { renames: [['missing', 'x']] }), /not found/);
  source.records.PLAYBOOK_ANSWERS.why_company = { a: 'present' };
  assert.throws(() => migrateDataset(source, { renames: [['legacy_why', 'why_company']] }), /already exists/);
});

test('writeNewDataset never overwrites and keeps output outside the source tree', () => {
  const base = mkdtempSync(path.join(os.tmpdir(), 'interviewlab-migrate-'));
  try {
    const target = path.join(base, 'new-data');
    assert.equal(writeNewDataset(genericDataset(), target, root).written, true);
    assert.throws(() => writeNewDataset(genericDataset(), target, root), /already exists/);
    assert.throws(() => writeNewDataset(genericDataset(), path.join(root, 'inside'), root), /outside source/);
    assert.throws(() => writeNewDataset(genericDataset(), 'relative', root), /absolute/);
  } finally { rmSync(base, { recursive: true, force: true }); }
});

test('migration CLI is explicit, non-destructive and fails closed', () => {
  const base = mkdtempSync(path.join(os.tmpdir(), 'interviewlab-cli-'));
  try {
    const from = path.join(base, 'old'), to = path.join(base, 'new');
    const source = genericDataset(); source.records.PLAYBOOK_ANSWERS = { legacy_why: { a: 'Synthetic answer.' } };
    mkdirSync(from);
    const file = path.join(from, 'dataset.v1.json');
    writeFileSync(file, encodeDataset(source));
    const before = readFileSync(file, 'utf8');
    const tuningFile = path.join(base, 'tuning.json');
    writeFileSync(tuningFile, JSON.stringify(tuningSample()));
    const run = args => spawnSync(process.execPath, [path.join(root, 'scripts/migrate-private-data.mjs'), ...args], { encoding: 'utf8' });
    const common = ['--from', from, '--to', to, '--rename-playbook-key', 'legacy_why=why_company', '--tuning-file', tuningFile];
    assert.equal(run([...common, '--dry-run']).status, 0);
    assert.equal(existsSync(to), false);
    assert.equal(run(common).status, 0);
    assert.equal(readFileSync(file, 'utf8'), before);
    const migrated = decodeDataset(readFileSync(path.join(to, 'dataset.v1.json'), 'utf8'));
    assert.ok(migrated.records.PLAYBOOK_ANSWERS.why_company);
    assert.equal(run(common).status, 1);
    assert.equal(run(['--from', 'relative', '--to', to]).status, 2);
    assert.equal(run(['--from', from, '--to', path.join(base, 'x'), '--rename-playbook-key', 'bad']).status, 2);
  } finally { rmSync(base, { recursive: true, force: true }); }
});

function isolatedRuntimeEnv(extraEnv = {}) {
  const env = { ...process.env };
  for (const key of ['INTERVIEWLAB_DATA_MODE', 'INTERVIEWLAB_DATA_DIR', 'LOG_FILE', 'LOG_PERF']) {
    delete env[key];
  }
  return { ...env, ...extraEnv };
}

test('runtime applies validated tuning and legacy playbook aliases from an external dataset', () => {
  const base = mkdtempSync(path.join(os.tmpdir(), 'interviewlab-runtime-'));
  try {
    const d = genericDataset(); d.records.PLAYBOOK_ANSWERS = { legacy_why: { a: 'Synthetic answer.' } };
    d.tuning = tuningSample();
    writeFileSync(path.join(base, 'dataset.v1.json'), encodeDataset(d));
    const script = "const p=await import('./server/private-data.mjs');const t=await import('./server/tuning.mjs');" +
      "const r=t.runtimeTuning();console.log(JSON.stringify({alias:p.PLAYBOOK_ANSWERS.why_company?.a,rules:r.speech.length,joins:r.turnJoins.length,mode:p.DATA_MODE}))";
    const out = spawnSync(process.execPath, ['--input-type=module', '-e', script], { cwd: root, encoding: 'utf8', env: isolatedRuntimeEnv({ INTERVIEWLAB_DATA_DIR: base, LOG_FILE: '0' }) });
    assert.equal(out.status, 0, out.stderr.slice(0, 300));
    assert.deepEqual(JSON.parse(out.stdout.trim().split('\n').pop()), { alias: 'Synthetic answer.', rules: 1, joins: 1, mode: 'private' });
  } finally { rmSync(base, { recursive: true, force: true }); }
});

test('GET /api/tuning serves validated rules, never caches, and is empty without a dataset', async () => {
  const { spawn } = await import('node:child_process');
  const serve = async (env, port) => {
    const child = spawn(process.execPath, ['server/index.mjs'], { cwd: root, env: isolatedRuntimeEnv({ ...env, PORT: String(port), SKIP_WARMUP: '1', LOG_FILE: '0' }), stdio: 'ignore' });
    try {
      for (let i = 0; i < 60; i++) {
        try { const res = await fetch(`http://127.0.0.1:${port}/api/tuning`); return { cache: res.headers.get('cache-control'), body: await res.json() }; }
        catch { await new Promise(r => setTimeout(r, 250)); }
      }
      throw new Error('server did not start');
    } finally { child.kill(); }
  };
  const base = mkdtempSync(path.join(os.tmpdir(), 'interviewlab-http-'));
  try {
    const empty = await serve({ INTERVIEWLAB_DATA_DIR: '', INTERVIEWLAB_DATA_MODE: 'generic' }, 3931);
    assert.equal(empty.cache, 'no-store');
    assert.deepEqual([empty.body.speech, empty.body.turnJoins], [[], []]);
    writeFileSync(path.join(base, 'dataset.v1.json'), encodeDataset(withTuning(tuningSample())));
    const full = await serve({ INTERVIEWLAB_DATA_DIR: base }, 3932);
    assert.equal(full.body.speech.length, 1);
    assert.equal(full.body.turnJoins.length, 1);
  } finally { rmSync(base, { recursive: true, force: true }); }
});

test('isolated subprocess env helper strips inherited parent runtime overrides cleanly', () => {
  const prevMode = process.env.INTERVIEWLAB_DATA_MODE;
  const prevLogFile = process.env.LOG_FILE;
  const prevLogPerf = process.env.LOG_PERF;
  process.env.INTERVIEWLAB_DATA_MODE = 'generic';
  process.env.LOG_FILE = '0';
  process.env.LOG_PERF = '0';
  try {
    const cleaned = isolatedRuntimeEnv({ INTERVIEWLAB_DATA_DIR: '/tmp/synthetic-example' });
    assert.equal('INTERVIEWLAB_DATA_MODE' in cleaned, false);
    assert.equal('LOG_FILE' in cleaned, false);
    assert.equal('LOG_PERF' in cleaned, false);
    assert.equal(cleaned.INTERVIEWLAB_DATA_DIR, '/tmp/synthetic-example');
  } finally {
    if (prevMode === undefined) delete process.env.INTERVIEWLAB_DATA_MODE; else process.env.INTERVIEWLAB_DATA_MODE = prevMode;
    if (prevLogFile === undefined) delete process.env.LOG_FILE; else process.env.LOG_FILE = prevLogFile;
    if (prevLogPerf === undefined) delete process.env.LOG_PERF; else process.env.LOG_PERF = prevLogPerf;
  }
});
