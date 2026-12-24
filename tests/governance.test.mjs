import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, cpSync, readFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const run = (script, ...args) => spawnSync(process.execPath, [script, ...args], { cwd: root, encoding: 'utf8' });
const tmp = () => mkdtempSync(path.join(os.tmpdir(), 'interviewlab-gov-'));

test('policy rejects automatic release, exposed Sonar secrets and removed audit authorization', () => {
  for (const [name, transform, error] of [
    ['release.yml', t => t.replace('  workflow_dispatch:', '  push:'), /manual only/],
    ['release.yml', t => t.replace('--draft --prerelease', '--prerelease'), /remain a draft/],
    ['sonar.yml', t => t.replace('on:\n', 'on:\n  pull_request:\n'), /push-only sonar/],
    ['security.yml', t => t.replace("vars.ENABLE_NPM_AUDIT == 'true'", 'true'), /ENABLE_NPM_AUDIT/],
    ['security.yml', t => t.replace("  trivy:\n", "  trivy:\n    continue-on-error: true\n"), /continue-on-error/],
    ['security.yml', t => t.replace("  npm-audit:\n", "  npm-audit:\n    continue-on-error: true\n"), /continue-on-error/],
  ]) {
    const dir = tmp();
    try {
      cpSync(path.join(root, '.github'), path.join(dir, '.github'), { recursive: true });
      const file = path.join(dir, '.github/workflows', name);
      writeFileSync(file, transform(readFileSync(file, 'utf8')));
      const result = run('scripts/check-workflows.mjs', '--dir', dir, '--strict');
      assert.equal(result.status, 1); assert.match(result.stderr, error);
    } finally { rmSync(dir, { recursive: true, force: true }); }
  }
});

test('the repository workflows satisfy the governance policy', () => {
  const result = run('scripts/check-workflows.mjs');
  assert.equal(result.status, 0, result.stderr);
});

test('policy check rejects unsafe workflows', () => {
  const dir = tmp();
  try {
    cpSync(path.join(root, '.github'), path.join(dir, '.github'), { recursive: true });
    writeFileSync(path.join(dir, '.github', 'workflows', 'bad.yml'),
      'name: bad\non:\n  pull_request_target:\npermissions: write-all\njobs:\n  x:\n    runs-on: ubuntu-latest\n    steps:\n      - uses: actions/checkout@v4\n      - run: echo ${{ secrets.TOKEN }}\n');
    const result = run('scripts/check-workflows.mjs', '--dir', dir);
    assert.equal(result.status, 1);
    for (const needle of ['pull_request_target', 'write-all', 'concurrency', 'timeout-minutes', 'persist-credentials', 'not pinned']) assert.match(result.stderr, new RegExp(needle));
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('strict mode accepts verified pins and rejects a reintroduced placeholder', () => {
  assert.equal(run('scripts/check-workflows.mjs', '--strict').status, 0);
  const dir = tmp();
  try {
    cpSync(path.join(root, '.github'), path.join(dir, '.github'), { recursive: true });
    const file = path.join(dir, '.github/workflows/ci.yml');
    writeFileSync(file, readFileSync(file, 'utf8').replace(/checkout@[a-f0-9]{40}/, 'checkout@REPLACE_WITH_REVIEWED_FULL_SHA'));
    const result = run('scripts/check-workflows.mjs', '--strict', '--dir', dir);
    assert.equal(result.status, 1); assert.match(result.stderr, /unpinned action/);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('source guard accepts a clean tree and rejects runtime or credential artifacts', () => {
  const dir = tmp();
  try {
    writeFileSync(path.join(dir, 'a.mjs'), 'export const ok = 1;\n');
    writeFileSync(path.join(dir, '.env.example'), 'PORT=3000\n');
    assert.equal(run('scripts/public-source-guard.mjs', dir).status, 0);
    mkdirSync(path.join(dir, 'logs')); writeFileSync(path.join(dir, 'logs', 'x.txt'), 'x');
    writeFileSync(path.join(dir, '.env'), 'X=1');
    writeFileSync(path.join(dir, 'cv.pdf'), 'x');
    writeFileSync(path.join(dir, 'k.txt'), '-----BEGIN ' + 'PRIVATE KEY-----');
    const bad = run('scripts/public-source-guard.mjs', dir);
    assert.equal(bad.status, 1);
    for (const needle of ['logs/', '.env', 'cv.pdf', 'credential-like']) assert.ok(bad.stderr.includes(needle), needle);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('no workflow or config introduces a publishing route', async () => {
  const { readdirSync, readFileSync } = await import('node:fs');
  const dir = path.join(root, '.github', 'workflows');
  for (const name of readdirSync(dir)) {
    const text = readFileSync(path.join(dir, name), 'utf8').replace(/^\s*#.*$/gm, '');
    assert.doesNotMatch(text, /npm publish|docker push|gh release (?!create)|--draft=false|gh pr merge|--auto|automerge/i, name);
    if (/gh release create/.test(text)) assert.match(text, /--draft/, `${name}: releases must stay drafts`);
  }
});
