#!/usr/bin/env node
// Dependency-free policy check for .github/ (text based; it does not replace a YAML parser or GitHub's own validation).
//   node scripts/check-workflows.mjs [--dir <repo root>] [--strict]
// --strict additionally requires every third-party action to be pinned to a 40-hex commit SHA (the Phase 6B gate).
import { readdirSync, readFileSync, existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const args = process.argv.slice(2);
const strict = args.includes('--strict');
const root = args.includes('--dir') ? path.resolve(args[args.indexOf('--dir') + 1]) : path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const wfDir = path.join(root, '.github', 'workflows');
const problems = [];
const notes = [];
const count = (text, re) => (text.match(re) || []).length;

if (!existsSync(wfDir)) problems.push('missing .github/workflows');
const files = existsSync(wfDir) ? readdirSync(wfDir).filter(f => /\.ya?ml$/.test(f)) : [];
let placeholders = 0;
for (const name of files) {
  const text = readFileSync(path.join(wfDir, name), 'utf8').replace(/^\s*#.*$/gm, '');
  const bad = message => problems.push(`${name}: ${message}`);
  if (!/^permissions:/m.test(text)) bad('missing top-level permissions');
  if (/write-all/.test(text)) bad('write-all permissions');
  if (!/^concurrency:/m.test(text)) bad('missing concurrency');
  if (/pull_request_target/.test(text)) bad('pull_request_target is not allowed');
  if (/^\s*workflow_run:/m.test(text)) bad('workflow_run is not allowed');
  if (/secrets\.(?!GITHUB_TOKEN)/.test(text) && (name !== 'sonar.yml' || /^\s*pull_request:/m.test(text) || /^    env:/m.test(text))) bad('repository secrets must be step-scoped in push-only sonar');
  const gates = { 'ci.yml': ['ENABLE_CI'], 'codeql.yml': ['ENABLE_CODEQL', 'PRIVATE_CODE_SECURITY_AVAILABLE'], 'security.yml': ['ENABLE_TRIVY', 'ENABLE_NPM_AUDIT', 'ENABLE_DEPENDENCY_REVIEW', 'PRIVATE_CODE_SECURITY_AVAILABLE'], 'sonar.yml': ['ENABLE_SONAR'], 'release.yml': ['ENABLE_DRAFT_RELEASE'] };
  for (const gate of gates[name] || []) if (!text.includes(`vars.${gate} == 'true'`)) bad(`missing opt-in gate ${gate}`);
  if (name === 'security.yml') {
    if (/^\s*continue-on-error:\s*true\b/m.test(text)) bad('security scanners must not ignore failures with continue-on-error: true');
    if (!/exit-code:\s*['"]?1['"]?/.test(text)) bad('trivy scan must fail on findings with exit-code: 1');
    if (!/npm audit --omit=dev --audit-level=high/.test(text)) bad('npm audit must enforce --omit=dev --audit-level=high');
  }
  if (name === 'release.yml') {
    if (!/^  workflow_dispatch:/m.test(text) || /^  (push|pull_request|schedule):/m.test(text)) bad('release must be manual only');
    if (!/--draft --prerelease --verify-tag/.test(text)) bad('release must remain a draft for an existing tag');
    if (text.indexOf('scripts/package-source.py') > text.indexOf('run: npm ci')) bad('package must precede dependency installation');
  }
  if (count(text, /^\s+runs-on:/gm) !== count(text, /^\s+timeout-minutes:/gm)) bad('every job needs timeout-minutes');
  if (count(text, /actions\/checkout@/g) !== count(text, /persist-credentials:\s*false/g)) bad('every checkout needs persist-credentials: false');
  for (const m of text.matchAll(/^\s*-?\s*uses:\s*(\S+)/gm)) {
    const ref = m[1];
    if (ref.startsWith('./')) continue;
    const sha = ref.split('@')[1] || '';
    if (/^[0-9a-f]{40}$/.test(sha)) continue;
    if (sha === 'REPLACE_WITH_REVIEWED_FULL_SHA') { placeholders++; if (strict) bad(`unpinned action ${ref.split('@')[0]}`); } else bad(`action ${ref} is not pinned to a full commit SHA`);
  }
  if (count(text, /upload-artifact@/g) !== count(text, /retention-days:/g)) bad('upload-artifact needs retention-days');
  if (/upload-artifact@[\s\S]*?path:\s*(\.|\*\*|\$\{\{\s*github\.workspace)/.test(text)) bad('artifact path must be explicit, never the workspace');
  const usesSecrets = /secrets\.(?!GITHUB_TOKEN)/.test(text);
  const onPullRequest = /^\s*pull_request:/m.test(text);
  if (usesSecrets && onPullRequest && !/head\.repo\.full_name == github\.repository/.test(text)) bad('secrets on pull_request without a same-repository guard');
}
const dependabot = path.join(root, '.github', 'dependabot.yml');
if (!existsSync(dependabot)) problems.push('missing .github/dependabot.yml');
else {
  const text = readFileSync(dependabot, 'utf8');
  for (const eco of ['npm', 'pip', 'github-actions']) if (!text.includes(`package-ecosystem: ${eco}`)) problems.push(`dependabot: missing ${eco}`);
  if (/auto-?merge/i.test(text.replace(/^\s*#.*$/gm, ''))) problems.push('dependabot: auto-merge must not be configured');
  if (count(text, /interval:\s*weekly/g) < 3) problems.push('dependabot: weekly schedule required');
}
if (placeholders) notes.push(`${placeholders} action reference(s) still use the SHA placeholder (allowed until Phase 6B; --strict fails on them)`);
for (const n of notes) console.log(`note: ${n}`);
if (problems.length) { for (const p of problems) console.error(`FAIL ${p}`); process.exit(1); }
console.log(`governance check passed (${files.length} workflow files${strict ? ', strict' : ''})`);
