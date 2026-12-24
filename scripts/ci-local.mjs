#!/usr/bin/env node
// Local CI-equivalent: runs the same mandatory checks a hosted pipeline would. No network, no uploads.
//   node scripts/ci-local.mjs [--skip-python]
import { spawnSync } from 'node:child_process';
import { readdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const npm = process.platform === 'win32' ? 'npm.cmd' : 'npm';
const py = [process.env.PYTHON, process.platform === 'win32' ? 'python' : 'python3'].find(Boolean);
const steps = [
  ['syntax', process.execPath, ['scripts/check-syntax.mjs']],
  ['workflow policy', process.execPath, ['scripts/check-workflows.mjs', '--strict']],
  ['node tests', process.execPath, ['--test', '--test-concurrency=2', ...readdirSync(path.join(root, 'tests')).filter(f => f.endsWith('.test.mjs')).map(f => `tests/${f}`)]],
];
steps.push(['generic startup smoke', process.execPath, ['scripts/smoke-generic.mjs']]);
if (!process.argv.includes('--skip-python')) {
  steps.push(['python tests (optional component)', py, ['-I', '-m', 'unittest', 'discover', '-s', 'python', '-p', 'test_*.py'], { optional: true }]);
}
// verify-source.py is run separately on a pristine extraction (node_modules/caches would count as unexpected files).

let failed = 0;
for (const [name, cmd, args, opts = {}] of steps) {
  const r = spawnSync(cmd, args, { cwd: root, stdio: 'inherit', shell: cmd === npm });
  const ok = r.status === 0;
  const skipped = !ok && opts.optional && r.error;
  console.log(`\n== ${name}: ${ok ? 'PASS' : skipped ? 'SKIPPED (tool unavailable)' : 'FAIL'}\n`);
  if (!ok && !skipped) failed++;
}
console.log(failed ? `CI-local: ${failed} step(s) failed` : 'CI-local: all mandatory steps passed');
process.exit(failed ? 1 : 0);
