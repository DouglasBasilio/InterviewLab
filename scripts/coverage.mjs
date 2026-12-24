import { mkdirSync, readdirSync, readFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
mkdirSync('coverage', { recursive: true });
const tests = readdirSync('tests').filter(f => f.endsWith('.test.mjs')).map(f => `tests/${f}`);
const result = spawnSync(process.execPath, ['--test', '--test-concurrency=2', '--experimental-test-coverage', '--test-reporter=spec', '--test-reporter-destination=stdout', '--test-reporter=lcov', '--test-reporter-destination=coverage/lcov.info', ...tests], { stdio: 'inherit' });
let valid = false;
try { const report = readFileSync('coverage/lcov.info', 'utf8'); valid = /^SF:/m.test(report) && /^DA:/m.test(report) && /end_of_record/m.test(report); } catch {}
if (!valid) console.error('Missing or invalid LCOV report');
process.exit(result.status === 0 && valid ? 0 : 1);
