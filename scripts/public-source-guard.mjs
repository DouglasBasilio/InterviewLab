#!/usr/bin/env node
// Refuses a tree that contains runtime/private artifacts or obvious credentials. Complements verify-source.py (exact file set).
//   node scripts/public-source-guard.mjs [root]
// It cannot know what is private to the owner; the owner-side marker scan in the Phase 4-6 procedure covers that.
import { readdirSync, readFileSync, statSync, lstatSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(process.argv[2] || path.join(path.dirname(fileURLToPath(import.meta.url)), '..'));
const skipDirs = new Set(['node_modules', '.git', 'coverage', '.scannerwork']);
const forbiddenDir = /^(logs|data|backups?|\.venv|venv|\.playwright-mcp|profiles|browser-profile|release|private[-_a-z0-9]*)$/i;
const forbiddenFile = [/\.(log|pdf|wav|webm|mp3|m4a|sqlite3?|db|pem|key|pfx|p12|zip|bak)$/i, /^\.env(\..*)?$/, /^\.npmrc\.local$/, /^id_(rsa|ed25519)/];
const allowedFile = new Set(['.env.example']);
const secretPatterns = [/-----BEGIN [A-Z ]*PRIVATE KEY-----/, /\bgh[pousr]_[A-Za-z0-9]{30,}\b/, /\bAKIA[0-9A-Z]{16}\b/, /\bxox[baprs]-[A-Za-z0-9-]{10,}/, /\bsqp_[0-9a-f]{30,}\b/];
const maxBytes = 2 * 1024 * 1024;
const problems = [];

(function walk(dir) {
  for (const name of readdirSync(dir)) {
    const full = path.join(dir, name);
    const rel = path.relative(root, full).split(path.sep).join('/');
    const info = lstatSync(full);
    if (info.isSymbolicLink()) { problems.push(`symlink: ${rel}`); continue; }
    if (info.isDirectory()) {
      if (skipDirs.has(name)) continue;
      if (forbiddenDir.test(name)) { problems.push(`forbidden directory: ${rel}/`); continue; }
      walk(full); continue;
    }
    if (!allowedFile.has(name) && forbiddenFile.some(re => re.test(name))) { problems.push(`forbidden file type: ${rel}`); continue; }
    if (statSync(full).size > maxBytes) { problems.push(`file larger than 2 MiB: ${rel}`); continue; }
    if (/\.(mjs|js|json|md|html|css|py|cmd|yml|yaml|txt|properties)$/.test(name)) {
      const text = readFileSync(full, 'utf8');
      for (const re of secretPatterns) if (re.test(text)) problems.push(`credential-like pattern in ${rel}`);
    }
  }
})(root);

if (problems.length) { for (const p of problems) console.error(`FAIL ${p}`); process.exit(1); }
console.log('public source guard passed');
