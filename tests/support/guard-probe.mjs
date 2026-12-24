// Child process used by tests/guard-regression.test.mjs: boots an app copy (possibly mutated), asks synthetic questions
// against a stubbed model and prints one `PROBE:` JSON line. Input arrives in IL_PROBE = { root, legacy, cases: [{ question, overrides }] }.
import { bootAnswerApp } from './answer-harness.mjs';

const { root, legacy, cases } = JSON.parse(process.env.IL_PROBE);
const app = await bootAnswerApp({ legacy, root: new URL(root), reply: () => 'In similar roles the range was typically $70K to $90K. I have 8 years of C# experience.' });
const results = [];
for (const { question, overrides, deepen } of cases) {
  if (deepen) { const d = await app.deepen(question, { ...overrides, raw: deepen }); results.push({ source: 'deepen', modelCalled: d.modelCalled, text: '', items: d.body.items.map(i => i.label), playbook: '' }); continue; }
  const r = await app.ask(question, overrides);
  results.push({ source: r.source, intent: r.meta?.intent, modelCalled: r.modelCalled, text: r.text, unverified: r.unverified ?? null, playbook: r.prompt?.playbook ?? '', resume: r.prompt?.resume ?? '' });
}
await app.close();
console.log(`PROBE:${JSON.stringify(results)}`);
process.exit(0);
