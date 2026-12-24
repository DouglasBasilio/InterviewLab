// Offline only. Real opportunity profiles stay in memory. Print metrics without CV text.
import assert from 'node:assert/strict';
import { createApp } from '../server/app.mjs';
import { dataset } from '../server/private-data.mjs';
import { loadLlmConfig } from '../server/llm/config.mjs';
import { post } from './interview-request.mjs';
import { cases, profile } from './interview-quality-cases.mjs';
const questions = [...cases.map(c => c.question), 'Tell me about yourself.', 'Me fale sobre você.',
  'Walk me through your resume.', 'What are your strengths?', 'Quais são seus pontos fortes?',
  'What is your current role?', 'Por que você quer esta vaga?', 'SQL Server?'];
const args = process.argv.slice(2);
const forceSynthetic = args.includes('--synthetic');
const prefixes = args.filter(a => !a.startsWith('--')).map(a => a.toLowerCase());
const profiles = forceSynthetic ? [] : Object.entries(dataset.browserProfiles ?? {})
  .filter(([name]) => !prefixes.length || prefixes.some(p => name.toLowerCase().startsWith(p)))
  .map(([name, entry]) => [name.replace(/\.interviewlab\.json$|\.json$/i, ''), entry.profile]);
if (!profiles.length) profiles.push(['synthetic', profile]);
const rows = questions.map(q => [q]);
for (const [name, fields] of profiles) {
  let sent;
  const provider = (id,kind) => ({ id, kind, model: kind === 'cloud' ? 'openai/gpt-oss-20b' : 'qwen2.5:3b',
    capabilities: { streaming: true }, async health() {}, async generate() { throw Error('unexpected generation'); },
    async *stream(req) {
      assert.equal(kind, 'cloud');
      sent = JSON.parse(req.messages[1].content);
      yield { type: 'text', text: /português/.test(req.messages[0].content) ? 'Eu trabalho com software.' : 'I work with software.' };
      yield { type: 'done', finishReason: 'stop', usage: { inputTokens: 500, outputTokens: 10 } };
    } });
  const app = createApp({ llmProvider: provider('ollama','local'), cloudProvider: provider('groq','cloud'),
    openInterview: true, cloudConsent: true, usageLogger: { record() {} },
    llmConfig: loadLlmConfig({ LLM_MODE:'hybrid', LLM_CLOUD_ENABLED:'1', LLM_CLOUD_SESSION_MAX_REQUESTS:'100',
      LLM_CLOUD_SESSION_BUDGET_USD:'1', GROQ_API_KEY:'gsk_' + 'x'.repeat(35), GROQ_MODEL:'openai/gpt-oss-20b' },
      { betaApproval:true, primaryInterview:true }) });
  for (const [index,question] of questions.entries()) {
    sent = null;
    const raw = await post(app, '/api/answer-stream', { ...fields, mode:'interview', question });
    const { meta } = JSON.parse(raw.split('\n')[0]);
    assert.ok(sent, name + ' ' + question);
    assert.equal(meta.cvTokens, Math.ceil(sent.resume.length / 4));
    if (index >= cases.length && index < questions.length - 1) assert.ok(meta.cvTokens > 22, question);
    rows[index].push([meta.cvTokens, ...meta.cvSections].join(' '));
  }
}
const report = ['# Contexto do CV por pergunta', '',
  'Validação local com provedor simulado. Cada célula mostra a estimativa de tokens (caracteres divididos por quatro, arredondados para cima) e as seções presentes no JSON após os filtros. Zero indica que nenhum trecho do CV foi enviado ao provedor simulado.', '',
  'Profile indica o cabeçalho profissional, current o cargo atual, matched um trecho selecionado pela busca, reliability o controle de mudanças, modernization a modernização de sistemas e boundaries os limites de experiência. A contagem exclui vaga, playbook e histórico.', '',
  '| Pergunta | ' + profiles.map(([name]) => name).join(' | ') + ' |', '|' + '---|'.repeat(profiles.length + 1),
  ...rows.map(row => '| ' + row.join(' | ') + ' |')];
console.log(report.join('\n'));
