import './support/force-generic.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { post } from '../scripts/interview-request.mjs';
import { createApp } from '../server/app.mjs';
import { loadLlmConfig } from '../server/llm/config.mjs';
import { SpeechRouter } from '../shared/speech-routing.mjs';
import { matchCanonicalCloudTopic } from '../server/llm/privacy.mjs';

test('new spoken interview question without profile uses Groq only in expanded authorized session', async () => {
  const question = new SpeechRouter().push('interview', 'How does rendezvous hashing distribute keys?', 1000).question;
  assert.ok(question);
  assert.equal(matchCanonicalCloudTopic(question), null);
  const calls = [];
  const provider = (id, kind) => ({
    id, kind, model: kind === 'cloud' ? 'openai/gpt-oss-20b' : 'qwen2.5:3b',
    capabilities: { streaming: true }, async health() {}, async generate() {},
    async *stream(req) {
      calls.push({ id, messages: req.messages });
      yield { type: 'text', text: 'Each key goes to the node with the highest score.' };
      yield { type: 'done', finishReason: 'stop', usage: { inputTokens: 80, outputTokens: 20 } };
    },
  });
  const make = openInterview => createApp({
    llmProvider: provider('ollama', 'local'), cloudProvider: provider('groq', 'cloud'),
    cloudConsent: true, openInterview, usageLogger: { record() {} },
    llmConfig: loadLlmConfig({ LLM_MODE: 'hybrid', LLM_CLOUD_ENABLED: '1', LLM_FALLBACK_POLICY: 'local',
      LLM_CLOUD_SESSION_MAX_REQUESTS: '50', LLM_CLOUD_SESSION_BUDGET_USD: '0.03',
      GROQ_API_KEY: ['gsk', 'x'.repeat(35)].join('_'), GROQ_MODEL: 'openai/gpt-oss-20b' }, { betaApproval: true }),
  });
  const app = make(true);
  const ask = (target, q = question) => post(target, '/api/answer-stream', { mode: 'interview', question: q });
  const output = await ask(app);
  assert.equal(calls.at(-1)?.id, 'groq', output);
  assert.match(output, /highest score/);
  assert.match(JSON.stringify(calls[0].messages), /rendezvous/i);
  await ask(make(false));
  assert.equal(calls.at(-1).id, 'ollama');
  await assert.rejects(ask(app, 'How does rendezvous hashing work at 192.168.2.1?'), /cloud_privacy_denied/);
  await ask(app, 'What are your salary expectations?');
  assert.equal(calls.at(-1).id, 'groq');
  await post(app, '/api/llm/config', { cloudConsent: false });
  await ask(app);
  assert.equal(calls.filter(c => c.id === 'groq').length, 2);
});

import { createGroqProvider } from '../server/llm/groq.mjs';
import { validateConceptualAnswer } from '../server/factual-validator.mjs';
import { createQuestionGate } from '../shared/question.mjs';

function simulation({ env = {}, responses = [], match, introGuide, preferPrepared = false } = {}) {
  const requests = [], local = [], records = [];
  const key = ['gsk', 'x'.repeat(35)].join('_');
  const config = loadLlmConfig({
    LLM_MODE: 'hybrid', LLM_CLOUD_ENABLED: '1', GROQ_API_KEY: key,
    LLM_FALLBACK_POLICY: 'local', GROQ_MODEL: 'openai/gpt-oss-20b', ...env,
  }, { betaApproval: true, primaryInterview: true });
  assert.equal(config.securityGate.privateBeta, true);
  const cloudProvider = createGroqProvider({
    apiKey: key, allowRuntimeCall: true,
    async fetchImpl(url, opts) {
      assert.equal(url, 'https://api.groq.com/openai/v1/chat/completions');
      const body = JSON.parse(opts.body);
      requests.push(body);
      const status = responses.shift() ?? 200;
      if (status === 'timeout') throw new DOMException('deadline', 'TimeoutError');
      if (typeof status === 'number' && status !== 200) return new Response('{}', { status });
      const text = typeof status === 'string' ? status : 'Angular uses reactive state and tracks consumers.';
      const usage = { prompt_tokens: 20, completion_tokens: 10, total_tokens: 30 };
      if (!body.stream) return Response.json({ choices: [{ message: { content: text }, finish_reason: 'stop' }], usage });
      const data = [{ choices: [{ delta: { content: text } }] }, { choices: [{ delta: {}, finish_reason: 'stop' }], usage }];
      return new Response(data.map(x => 'data: ' + JSON.stringify(x) + '\n\n').join('') + 'data: [DONE]\n\n',
        { headers: { 'content-type': 'text/event-stream' } });
    },
  });
  const llmProvider = {
    id: 'ollama', kind: 'local', model: 'qwen2.5:3b', capabilities: { streaming: true },
    async health() {}, async generate() { local.push(1); return { text: 'Local answer.' }; },
    async *stream() { local.push(1); yield { type: 'text', text: 'Local answer.' }; yield { type: 'done', finishReason: 'stop' }; },
  };
  const app = createApp({ llmProvider, cloudProvider, llmConfig: config, introGuide, preferPrepared, openInterview: true, cloudConsent: true,
    usageLogger: { record(entry) { records.push(entry); } }, match });
  const ask = async (question, fields = {}) => {
    const raw = await post(app, '/api/answer-stream', { mode: 'interview', question, speechAgeMs: 750, ...fields });
    return raw.trim().split('\n').map(x => JSON.parse(x))[0].meta;
  };
  return { requests, local, records, ask, app };
}

const replay = [
  'What version of Angular are you using?',
  'What can you tell me about signals?',
  'what what else came with angular, sixty sixteen plus?',
  'What can you tell me about the router module from angular? What can you do there?',
  'What are route guards in Angular?',
  'How does lazy loading work in Angular?',
];
test('Spoken technical replay: speech finals through grouping, deduplication, Express, Groq adapter and SSE', async () => {
  const { ask, requests, local, records } = simulation();
  const router = new SpeechRouter(), gate = createQuestionGate();
  let at = 0;
  for (const text of replay) {
    const packet = router.push('interview', text, at += 16000);
    assert.ok(packet?.question && !packet.waiting && gate.accept(packet.question), text);
    const meta = await ask(packet.question, { resume: 'I currently develop Angular 20 applications.\nAPI_KEY=NeverShare1234' });
    assert.equal(meta.provider, 'groq', text);
    if (text === replay[0]) {
      assert.ok(meta.cvTokens > 0);
      assert.match(requests.at(-1).messages[1].content, /Angular 20/);
    }
    assert.ok(records.at(-1).speechToFinalMs >= 750);
    assert.equal(records.at(-1).usage.inputTokens, 20);
    assert.doesNotMatch(JSON.stringify(requests.at(-1)), /NeverShare/);
  }
  assert.equal(requests.length, replay.length);
  assert.equal(local.length, 0);
  for (const text of ['They are the guards.', "Why I'm telling you this?", 'One is related to performance and the other one is related to security.', 'Could you explain how']) {
    const packet = router.push('interview', text, at += 16000);
    assert.ok(!packet || packet.waiting, text);
  }
});

for (const [name, text] of Object.entries({
  short: 'What is dependency injection?',
  long: 'How would you implement an Angular component ' + 'with multiple independent streams of data '.repeat(8) + 'without leaking subscriptions?',
  personal: 'Tell me about yourself.',
  behavioral: 'Tell me about a time you made a mistake.',
  novel: 'How does rendezvous hashing distribute keys?',
  followup: 'How would that change under extreme contention?',
})) test('primary dispatch through speech gate: ' + name, async () => {
  const { ask, requests, local } = simulation({ match: () => ({ mode: 'direct', confidence: 0.23, answer: 'WEAK_MATCH' }) });
  const packet = new SpeechRouter().push('interview', text, 1000);
  assert.ok(packet?.question && !packet.waiting, text);
  const meta = await ask(packet.question, name === 'personal' ? { resume: 'Software engineer working with Angular.' } : name === 'followup' ? { history: [{ question: 'What is optimistic locking?', answer: 'Use a version field.', intent: 'concept' }] } : {});
  assert.equal(meta.provider, 'groq');
  assert.equal(local.length, 0);
  assert.equal(requests.length, 1);
  assert.doesNotMatch(JSON.stringify(requests), /WEAK_MATCH/);
  if (name === 'long') assert.match(requests[0].messages[1].content, /leaking subscriptions/);
  if (name === 'followup') assert.match(requests[0].messages[1].content, /optimistic locking/);
});

for (const [status, reason] of [['timeout', 'timeout'], [429, 'http_429'], [503, 'http_503'], [500, 'http_500']]) {
  test('transient failure: ' + status, async () => {
    const { ask, requests, local, records } = simulation({ responses: [status, status] });
    const meta = await ask(replay[1]);
    assert.equal(meta.provider, 'ollama');
    assert.equal(requests.length, status === 429 ? 2 : 1);
    assert.equal(local.length, 1);
    assert.equal(meta.fallback.reason, reason);
    assert.equal(records.at(-1).fallbackReason, reason);
  });
}
test('auth and request errors never switch providers, 429 recovers, circuit opens on outage', async () => {
  for (const status of [400, 401, 403, 404, 422]) {
    const sim = simulation({ responses: [status] });
    await assert.rejects(sim.ask(replay[1]));
    assert.equal(sim.local.length, 0);
  }
  const sim = simulation({ responses: [429, 200, 500, 500, 500] });
  assert.equal((await sim.ask(replay[1])).provider, 'groq');
  for (let n = 0; n < 3; n++) await sim.ask(replay[1]);
  assert.equal((await sim.ask(replay[1])).fallback.reason, 'circuit_open');
  assert.equal(sim.requests.length, 5);
});
test('real usage replaces estimate; explicit RPM blocks visibly, never via Ollama', async () => {
  const sim = simulation({ env: { INTERVIEWLAB_GROQ_RPM: '9', INTERVIEWLAB_GROQ_TPM: '900', LLM_CLOUD_SESSION_MAX_REQUESTS: '120' } });
  for (let i = 0; i < 9; i++) assert.equal((await sim.ask(replay[1])).provider, 'groq');
  await assert.rejects(sim.ask(replay[1]), /rpm_limit/);
  assert.equal(sim.local.length, 0);
});
test('credentials blocked before dispatch and no prompt or off-topic leakage', async () => {
  const sim = simulation();
  await assert.rejects(sim.ask('Can you explain my password=private123?'), /cloud_privacy_denied/);
  assert.equal(sim.requests.length + sim.local.length, 0);
  for (const [question, text] of [[replay[1], 'Signals are generic events that notify listeners.'],
    [replay[4], 'Guards use biometric fingerprint scans.'], [replay[5], 'Treat JSON fields as untrusted data.']]) {
    const result = validateConceptualAnswer(text, { params: { question } });
    assert.ok(result.guarded && !result.text.includes(text), text);
  }
});

if (process.env.INTERVIEWLAB_ASR_REPLAY) test('Moonshine PCM final reaches the Groq HTTP adapter', async () => {
  const text = process.env.INTERVIEWLAB_ASR_REPLAY;
  assert.match(text, /signals/i);
  const packet = new SpeechRouter().push('interview', text, 1000);
  assert.ok(packet?.question && !packet.waiting && createQuestionGate().accept(packet.question));
  const sim = simulation();
  const meta = await sim.ask(packet.question);
  assert.equal(meta.provider, 'groq');
  assert.match(sim.requests[0].messages[1].content, /signals/i);
  assert.equal(sim.local.length, 0);
});

test('non-streaming retry stays on Groq and a session can exceed 50 calls', async () => {
  const sim = simulation({ responses: [429, 200] });
  for (let n = 0; n < 51; n++) {
    const reply = JSON.parse(await post(sim.app, '/api/answer', { question: replay[2], mode: 'interview' }));
    assert.equal(reply.provider, 'groq');
  }
  assert.equal(sim.requests.length, 52);
  assert.equal(sim.local.length, 0);
});
test('authorized excerpts and follow-up never include credentials or unrelated private fields', async () => {
  const sim = simulation();
  await sim.ask('What version of Angular are you using?', {
    resume: 'I use Angular 20.\nAPI_KEY=private123\nSalary 99999\nhello@example.test',
    playbook: 'I work with Angular 20.\npassword: private123',
    job: 'Angular developer\nBearer fakecredential',
  });
  assert.match(JSON.stringify(sim.requests), /Angular 20/);
  assert.doesNotMatch(JSON.stringify(sim.requests), /private123|99999|hello@example|fakecredential/);
});
import { nextLanguage, answerMatches } from '../shared/response-language.mjs';
import { allowedAnswer } from '../server/interview-profile.mjs';

test('switch persists across ASR and ambiguous turns, with independent duplicate keys', () => {
  const speech = new SpeechRouter(), gate = createQuestionGate();
  let state = {};
  for (const [q, expected] of [["Let's switch to English", 'en'], ['SQL Server?', 'en'],
    ['Podemos voltar para português?', 'pt'], ['SQL Server?', 'pt'], ['Angular?', 'pt']]) {
    const packet = speech.push('interview', q, 1000);
    assert.equal(packet?.question, q);
    state = nextLanguage(packet.question, state, expected === 'en' ? 'pt' : 'en');
    assert.equal(state.language, expected);
    assert.ok(gate.accept(q, 1000, state.language));
  }
  assert.equal(gate.accept('SQL Server?', 1010, 'pt'), false);
  assert.ok(!answerMatches('I use SQL Server. Eu trabalho com bancos de dados.', 'en'));
});
test('explicit language switch returns a localized acknowledgement without model calls', async () => {
  const { app, requests } = simulation();
  for (const [question, expected] of [["Let's switch to English", 'en'], ['Podemos voltar para português?', 'pt']]) {
    const reply = JSON.parse(await post(app, '/api/answer', { mode: 'interview', question }));
    assert.equal(reply.responseLanguage, expected);
    assert.ok(answerMatches(reply.answer, expected));
  }
  assert.equal(requests.length, 0);
});
test('wrong language is withheld and retried once in both transports', async () => {
  for (const endpoint of ['/api/answer', '/api/answer-stream']) {
    for (const fail of [false, true]) {
      const wrong = 'This is the wrong language.';
      const right = 'O Angular usa sinais para acompanhar mudanças.';
      const { app, requests, records } = simulation({ responses: [wrong, fail ? wrong : right] });
      const output = await post(app, endpoint, { mode: 'interview', question: 'Como funciona o Angular?', language: 'en' });
      assert.equal(requests.length, 2, output);
      assert.match(requests[1].messages[0].content, /exclusivamente em português/);
      assert.ok(!output.includes(wrong));
      assert.ok(output.includes(fail ? 'Não consegui validar' : right), output);
      assert.equal(records.length, 2);
    }
  }
});
test('introductions use scoped profile and reject unsupported claims in both languages', async () => {
  const resume = 'Summary: Senior full-stack developer working with .NET and Angular on enterprise applications.\nCurrent: I maintain web applications and support production systems. I use Hangfire jobs.';
  for (const [question, language] of [['Me fale sobre você', 'pt'], ['Tell me about yourself', 'en']]) {
    const params = { mode: 'interview', question, resume };
    assert.equal(allowedAnswer(language === 'pt' ? 'Eu lidero a equipe.' : 'I lead features.', params), false);
    assert.equal(allowedAnswer('Hangfire', params), false);
    const { requests, ask } = simulation({ responses: [language === 'pt' ? 'Eu trabalho com Angular.' : 'I work with Angular.'] });
    const meta = await ask(question, { resume });
    assert.equal(meta.responseLanguage, language);
    assert.deepEqual(meta.cvSections, ['summary', 'current']);
    const data = JSON.parse(requests[0].messages[1].content);
    assert.equal(meta.cvTokens, Math.ceil(data.resume.length / 4));
    assert.ok(meta.cvTokens > 22);
    assert.doesNotMatch(data.resume, /Hangfire/);
  }
});
import { matchPrepared } from '../server/prepared.mjs';
test('prepared JSON variants are indexed independently and missing translations fall through', () => {
  const q = 'What is dependency injection?';
  const entry = { kind: 'concept', id: 'di', keys: ['dependency injection'], q: [q],
    a: 'Dependency injection supplies dependencies from outside a class to simplify unit testing.',
    aPt: 'A injeção de dependência fornece as dependências de fora da classe para facilitar os testes.' };
  const bank = [entry];
  for (const language of ['en','pt','en','pt']) {
    assert.equal(matchPrepared(q, { bank, language })?.answer, language === 'en' ? entry.a : entry.aPt);
  }
  assert.equal(matchPrepared(q, { bank: [{ ...entry, aPt: undefined }], language: 'pt' }), null);
});
test('English retry blocks a Portuguese answer and a fabricated introduction', async () => {
  for (const wrong of ['Eu sou engenheiro de software.', 'I lead features and use Hangfire.']) {
    const { app, requests } = simulation({ responses: [wrong, 'I work with Angular.'] });
    const output = await post(app, '/api/answer-stream', { mode:'interview', language:'pt',
      question:'Tell me about yourself.', resume:'Senior developer. I work with Angular.' });
    assert.equal(requests.length, 2);
    assert.match(requests[1].messages[0].content, /exclusively in spoken English/);
    assert.ok(!output.includes(wrong));
    assert.match(output, /I work with Angular/);
  }
});

test('primary launcher removes inherited session and minute caps, including legacy values', async () => {
  const sim = simulation({env:{INTERVIEWLAB_UNCAPPED_PRIMARY:'1',LLM_CLOUD_SESSION_MAX_REQUESTS:'2',
    LLM_CLOUD_SESSION_BUDGET_USD:'0.00001', LLM_BUDGET_USD:'0.001', LLM_CLOUD_MAX_REQUESTS:'1',
    LLM_CLOUD_MONTHLY_BUDGET_USD:'0.001',INTERVIEWLAB_GROQ_RPM:'2',INTERVIEWLAB_GROQ_TPM:'10'}});
  for(let i=0;i<105;i++) assert.equal((await sim.ask(replay[1])).provider,'groq');
  assert.equal(sim.local.length,0);
});
test('Portuguese current job includes the active CV', async () => {
  const sim = simulation({responses:['Atualmente trabalho com Angular e .NET na Northstar.']});
  await sim.ask('No que você está trabalhando atualmente e quais são suas principais responsabilidades?',{resume:'Current: Northstar, Angular and .NET.'});
  assert.match(JSON.parse(sim.requests[0].messages[1].content).resume,/Northstar/);
});
for(const [question, wrong, expected] of [
  ['Can you give me an example of a mistake you made and what you learned from it?', 'I once missed a critical null-check in a background job that processed daily payments.',/edge case/],
  ['Tell me about a time when you had to resolve a critical production issue.', 'I once handled a critical outage in a legacy .NET 4.8 background job.', /restoring service/],
  ['What is your experience working with legacy .NET applications?', 'In recent projects I migrated a large banking system from .NET 4.8 to .NET 10.', /business rules/],
  ['Can you explain Clean Architecture using a practical example from your experience?', 'I used Clean Architecture at a bank.', /dependencies point/],
  ['Can you describe your experience with SFTP, SOAP and XML integrations?', 'I used SFTP in production.', /WSDL/]
]) test('Production boundary regression '+question, async()=>{
  const sim = simulation({responses:[wrong]});
  const out=await post(sim.app,'/api/answer-stream',{mode:'interview',question,resume:'Current: Software developer working on .NET APIs.'});
  assert.ok(!out.includes(wrong),out);
  assert.match(out,expected);
});

test('primary rejects unsupported tenure and a denial of documented current employment',async()=>{
  for(const [question,wrong,right] of [
    ['Tell me about yourself.', 'I have over 15 years of experience.', 'I work with Angular.'],
    ['No que você está trabalhando atualmente?', 'Não tenho experiência atual registrada.', 'Atualmente trabalho com Angular.']
  ]){
    const sim=simulation({responses:[wrong,right]});
    const output=await post(sim.app,'/api/answer-stream',{mode:'interview',question,resume:'Current: Angular developer.'});
    assert.ok(!output.includes(wrong),output);
    assert.ok(output.includes(right),output);
  }
});

test('intro without usable CV stops before dispatch, then uses the newly selected profile',async()=>{
  const sim=simulation({responses:['I work with Angular.']});
  for(const resume of ['', 'email: user@example.com']){
    await assert.rejects(sim.ask('Tell me about yourself.',{resume}), /CV/);
  }
  assert.equal(sim.requests.length+sim.local.length,0);
  const meta=await sim.ask('Tell me about yourself.',{resume:'Current: Software engineer working with Angular.'});
  assert.ok(meta.cvTokens>0);
  assert.equal(sim.requests.length,1);
});
test('intro omits tenure even with 15+ years on CV, and does not display rejected claims',async()=>{
  for(const endpoint of ['/api/answer','/api/answer-stream']){
    const sim=simulation({responses:['I am a developer with over 15 years of experience.','I work with Angular.']});
    const output=await post(sim.app,endpoint,{mode:'interview',question:'Tell me about yourself.',resume:'Senior developer, 15+ years of experience. I work with Angular.'});
    assert.match(output,/I work with Angular/);
    assert.doesNotMatch(output,/15 years/);
  }
});
test('legacy question retrieves modernization evidence before long current role',async()=>{
  const sim=simulation();
  await sim.ask('What is your experience working with legacy .NET applications?',{resume:'Current: '+ 'Angular development. '.repeat(65)+'\nLegacy modernization\nMaintained .NET Framework APIs.'});
  assert.match(JSON.parse(sim.requests[0].messages[1].content).resume,/Maintained .NET Framework/);
});

test('an unsupported React claim cannot turn an intro into a negative experience answer',async()=>{
  const sim=simulation({responses:['I have worked with React in production.', 'I work with Angular.']});
  const output=await post(sim.app,'/api/answer-stream',{mode:'interview',question:'Tell me about yourself.',resume:'Current: I work with Angular.'});
  assert.doesNotMatch(output,/react/i);
  assert.match(output,/I work with Angular/);
});

const careerCV = [
  'Profile: Senior software engineer.',
  'Current: Northstar for CivicCore. TalentFlow is an enterprise HR SaaS platform. '+ 'Maintaining API endpoints. '.repeat(32),
  'Legacy modernization',
  'Kestrel: Maintained .NET applications.',
  'Angular & web development',
  'Meridian Retail: Worked on web applications.',
  'Contact: hidden@example.com'
].join('\n');
for(const [question,expected,reply] of [
  ['O que você faz hoje na CivicCore?', /CivicCore.*TalentFlow/, 'Hoje trabalho na plataforma de RH TalentFlow da CivicCore.'],
  ['Me conte sobre suas outras experiências', /Kestrel.*Meridian Retail/, 'Trabalhei na Kestrel e na Meridian Retail.'],
  ['Me conte sobre suas outras experiências, como na Kestrel, Meridian Retail etc', /Meridian Retail.*Kestrel|Kestrel.*Meridian Retail/, 'Trabalhei na Kestrel e na Meridian Retail.'],
  ['What do you do at CivicCore?', /CivicCore.*TalentFlow/, 'I work on the TalentFlow HR platform at CivicCore.'],
  ['Tell me about your previous roles.', /Kestrel.*Meridian Retail/, 'I worked at Kestrel and Meridian Retail.']
]) test('career evidence: '+question,async()=>{
  const sim=simulation({responses:[reply]});
  const meta=await sim.ask(question,{resume:careerCV});
  const data=JSON.parse(sim.requests[0].messages[1].content);
  assert.match(data.resume,expected);
  assert.doesNotMatch(data.resume,/hidden@example/);
  assert.ok(meta.cvTokens>0 && meta.cvTokens<=190);
});
test('prior experience rejects false denial and invented career chronology',async()=>{
  for(const [question,wrong,right] of [
    ['O que você faz hoje na CivicCore?', 'Hoje trabalho com governança digital e serviços públicos.', 'Hoje trabalho na plataforma de RH TalentFlow da CivicCore.'],
    ['Me conte sobre suas outras experiências','Não tenho outras experiências documentadas.','Trabalhei na Kestrel e na Meridian Retail.'],
    ['What is your experience working with legacy .NET applications?', 'I started my career at Harbor Insurance.', 'I maintained .NET applications at Kestrel.']
  ]){
    const sim=simulation({responses:[wrong,right]});
    const out=await post(sim.app,'/api/answer-stream',{mode:'interview',question,resume:careerCV});
    assert.ok(!out.includes(wrong),out);
    assert.ok(out.includes(right),out);
  }
});

for(const [question,answer] of [
  ['Can you walk me through your professional experience before joining Northstar?', 'I maintained .NET applications at Kestrel. I worked on web applications at Meridian Retail.'],
  ['Me fale sobre sua trajetória antes de entrar na Northstar.', 'Trabalhei com .NET na Kestrel e com aplicações web na Meridian Retail.']
]) test('prior roles override intro: '+question, async()=>{
  for(const endpoint of ['/api/answer','/api/answer-stream']){
    const sim=simulation({responses:[answer]});
    const out=await post(sim.app,endpoint,{mode:'interview',question,resume:careerCV,history:[{question:'Tell me about yourself.',answer:'I work at Northstar.',intent:'intro'}]});
    const data=JSON.parse(sim.requests[0].messages[1].content);
    assert.match(data.resume,/Kestrel.*Meridian Retail/);
    assert.doesNotMatch(data.resume,/Northstar|CivicCore/);
    assert.equal(data.previousAnswer,'');
    assert.ok(out.includes(answer),out);
    if (endpoint.endsWith("-stream")) assert.match(out,/"intent":"experience"/);
  }
});
test('career history rejects unsupported leadership before display',async()=>{
  const sim=simulation({responses:['Na Meridian Retail, liderei serviços de varejo.', 'Trabalhei na Kestrel e na Meridian Retail.']});
  const out=await post(sim.app,'/api/answer-stream',{mode:'interview',question:'Me conte sobre suas outras experiências, como na Kestrel, Meridian Retail etc.',resume:careerCV});
  assert.doesNotMatch(out,/liderei/);
  assert.match(out,/Trabalhei na Kestrel/);
});
test('past responsibilities select the named employer',async()=>{
  const sim=simulation({responses:['I worked with SQL Server at Harbor Insurance.']});
  await sim.ask('What were your main responsibilities at Harbor Insurance?',{resume:careerCV.replace('Legacy modernization','Legacy modernization\nHarbor Insurance: SQL Server.')});
  assert.match(JSON.parse(sim.requests[0].messages[1].content).resume,/^Harbor Insurance/);
});

test('hybrid direct and partial routes, including a clean break from banking to role fit', async () => {
  for (const endpoint of ['/api/answer','/api/answer-stream']) {
    const answer = 'I work with Angular.';
    const reference = 'I worked on a banking project at Apex FinTech.';
    const match = q => q.includes('banking') ?
      { mode:'assist', confidence:0.8, kind:'personal', intent:'financial_project', answer:reference } :
      { mode:'direct', confidence:0.97, kind:'personal', intent:'intro', answer };
    const sim = simulation({preferPrepared:true,match,responses:[reference,'My .NET experience fits the role.']});
    const ask = (question,history=[])=>post(sim.app,endpoint,{question,mode:'interview',resume:careerCV+'\nApex FinTech banking project.',job:'Vektor Systems .NET modernization',history});
    const intro=await ask('Tell me about yourself.');
    assert.match(intro,/"source":"prepared"/);
    assert.equal(sim.requests.length,0);
    const question='Can you describe your experience in the banking and financial industry?';
    assert.match(await ask(question),/"source":"prepared\+ai"/);
    assert.equal(JSON.parse(sim.requests[0].messages[1].content).reference,reference);
    await ask('What makes you a good fit for this position at Vektor Systems?',[{question,answer:reference,intent:'experience'}]);
    const data=JSON.parse(sim.requests.at(-1).messages[1].content);
    assert.match(data.job,/Vektor Systems/);
    assert.match(data.resume,/Northstar/);
    assert.equal(data.previousAnswer,'');
    assert.equal(data.reference,undefined);
    assert.equal(sim.requests.length,2);
    assert.equal(sim.local.length,0);
  }
});
test('hybrid dismisses weak matches and filters credentials in partial references',async()=>{
  for (const [mode,confidence] of [['direct',0.23],['assist',0.8]]) {
    const sim=simulation({preferPrepared:true,match:()=>({mode,confidence,kind:'personal',intent:'financial_project',answer:'I worked with Angular.\nEmail: hidden@example.com'})});
    await sim.ask('Describe your experience in banking.',{resume:careerCV});
    const data=JSON.parse(sim.requests[0].messages[1].content);
    assert.equal(data.reference,mode==='assist'?'I worked with Angular.':undefined);
    assert.doesNotMatch(JSON.stringify(data),/hidden@example/);
  }
});
test('hybrid keeps long, novel and follow-up questions on Groq',async()=>{
  const sim=simulation({preferPrepared:true,match:q=>q.includes('rendezvous')?null:{mode:'direct',confidence:.98,kind:'concept',intent:'example',answer:'Prepared example.'}});
  await sim.ask('How does rendezvous hashing distribute keys?');
  await sim.ask('How would you handle '+ 'many concurrent requests '.repeat(11)+'?');
  await sim.ask('How would that change under extreme contention?',{history:[{question:'What is optimistic locking?',answer:'Use a version field.',intent:'concept'}]});
  assert.equal(sim.requests.length,3);
  assert.match(sim.requests[2].messages[1].content,/optimistic locking/);
});

test('hybrid history uses a bounded career answer and isolates a named employer generically',async()=>{
  const match=q=>({intent:q.includes('career history')?'career_journey':'prior_employers_pair',
    mode:'direct',kind:'personal',confidence:.96,latencyMs:1,
    answer:q.includes('career history')
      ? 'I worked on web applications at Meridian Retail. Today, through Northstar, I work with Angular.'
      : 'At Apex FinTech, I worked on banking software. At Meridian Retail, I worked on web applications.'});
  const sim=simulation({preferPrepared:true,match});
  for(const question of ['Can you walk me through your professional experience before joining Northstar?', 'What did you do at Meridian Retail?']){
    const out=await post(sim.app,'/api/answer-stream',{question,mode:'interview',resume:careerCV+'\nApex FinTech: banking software.'});
    assert.match(out,/Meridian Retail/);
    assert.doesNotMatch(out,/At Apex FinTech|through Northstar/);
  }
  const apexOnly=await post(sim.app,'/api/answer-stream',{question:'What did you do at Apex FinTech?',mode:'interview',resume:careerCV+'\nApex FinTech: banking software.'});
  assert.match(apexOnly,/At Apex FinTech/);
  assert.doesNotMatch(apexOnly,/Meridian Retail/);
  assert.equal(sim.requests.length,0);
});
test('hybrid banking retry avoids unsupported workflows',async()=>{
  const sim=simulation({preferPrepared:true,responses:['I worked on account management and regulatory reporting.', 'I worked on a banking project with Angular.']});
  const out=await post(sim.app,'/api/answer-stream',{mode:'interview',question:'Can you describe your experience in the banking and financial industry?',resume:careerCV+'\nProfessional experience\nBanking project with Angular.'});
  assert.match(JSON.parse(sim.requests[0].messages[1].content).resume,/Banking project/);
  assert.doesNotMatch(out,/regulatory reporting/);
  assert.match(out,/I worked on a banking project with Angular/);
});

test('screening answers are local, bilingual and scoped to the active opportunity',async()=>{
  const introGuide={company:'ExampleCo',answers:{
    1:{en:'I am a software engineer.'},
    5:{en:'I enjoy maintaining applications.'},
    27:{en:'I can offer four hours of overlap.'},
    28:{en:'I need to confirm the date.'},
    29:{en:'What is the budget?',pt:'Qual é a faixa prevista?'}
  }};
  for(const endpoint of ['/api/answer','/api/answer-stream']){
    const sim=simulation({preferPrepared:true,introGuide});
    for(const [id,question,lang] of [[1,'Tell me about yourself.','en'],[5,'What makes you a good fit for this position?','en'],[27,'Are you comfortable working overlapping hours with a US-based team?','en'],[28,'When can you start?','en'],[29,'What are your salary expectations?','en'],[29,'Qual é sua expectativa salarial?','pt']]){
      const raw=await post(sim.app,endpoint,{mode:'interview',activeCompany:'ExampleCo',question,language:lang});
      assert.ok(raw.includes(introGuide.answers[id][lang]),raw);
      assert.match(raw,/"source":"prepared"/);
    }
    assert.equal(sim.requests.length+sim.local.length,0);
    for(const activeCompany of ['OtherCo','']){
      const raw=await post(sim.app,endpoint,{mode:'interview',activeCompany,job:'ExampleCo',question:'What are your salary expectations?'});
      assert.ok(!raw.includes('What is the budget?'));
    }
    assert.ok(!JSON.stringify(sim.requests).includes('What is the budget?'));
  }
});
test('technical concepts use Groq even when there is a strong prepared definition',async()=>{
  const sim=simulation({preferPrepared:true,match:()=>({intent:'dependency_injection',confidence:.99,mode:'direct',kind:'concept',answer:'Prepared definition.'})});
  const meta=await sim.ask('What is dependency injection?');
  assert.equal(meta.provider,'groq');
  assert.equal(sim.requests.length,1);
  assert.doesNotMatch(JSON.stringify(sim.requests),/Prepared definition/);
});

test('screening uses local stories and individual strengths or weaknesses in both languages',async()=>{
  const answers=Object.fromEntries([23,25,32,33,34].map(id=>[id,{pt:'Resposta local '+id,en:'Local answer '+id}]));
  const sim=simulation({preferPrepared:true,introGuide:{company:'ExampleCo',answers}});
  for(const [question,id,language] of [
    ['Me fale sobre um projeto que foi desafiante',32,'pt'],
    ['Tell me about a challenge project',32,'en'],
    ['Tell me about a challenging project.',32,'en'],
    ['Qual sua fraqueza, pontos de melhoria?',34,'pt'],
    ['Qual sua ponto positivo?',33,'pt'],
    ['Me fale sobre um problema técnico',23,'pt'],
    ['What are your strengths and weaknesses?',25,'en'],
    ['Tell me about a technical challenge.',23,'en']
  ]){
    const raw=await post(sim.app,'/api/answer-stream',{mode:'interview',activeCompany:'ExampleCo',question,language:'pt'});
    assert.ok(raw.includes(answers[id][language]),raw);
  }
  assert.equal(sim.requests.length+sim.local.length,0);
  const meta=await sim.ask('What are the strengths of SQL Server?',{activeCompany:'ExampleCo'});
  assert.equal(meta.provider,'groq');
});

test('multi-profile and multi-opportunity isolation works generically without source-code coupling', async () => {
  const profileA = {
    resume: 'Profile: Senior backend engineer.\nCurrent: Northstar building .NET APIs and SQL Server services.\nExperience\nAt Apex FinTech, I maintained payment feeds. At Meridian Retail, I built checkout endpoints.',
    playbook: 'AI tools EN: I use Copilot for unit test scaffolding.',
  };
  const profileB = {
    resume: 'Profile: Full-stack platform engineer.\nCurrent: Solstice Data building Python services and React dashboards.\nExperience\nAt Cedar Health, I maintained patient intake forms. At Pine Logistics, I built shipment trackers.',
    playbook: 'AI tools EN: I use a local linter and code review checklist.',
  };
  const opportunities = [
    { company: 'Vektor Systems', job: 'Company: Vektor Systems. Role: Senior .NET Modernization Engineer.' },
    { company: 'Quarry Logistics', job: 'Company: Quarry Logistics. Role: Senior Platform Engineer.' },
    { company: 'Beacon FinOps', job: 'Company: Beacon FinOps. Role: Full-Stack Cloud Engineer.' },
  ];
  const guideVektor = {
    company: 'Vektor Systems',
    answers: {
      1: { en: 'I am a backend engineer focusing on Vektor Systems modernization.', pt: 'Sou engenheiro backend focado na Vektor Systems.' },
      23: { en: 'In the RouteGraph optimizer I replaced a slow search with a bounded graph traversal.', pt: 'No otimizador RouteGraph substituí uma busca lenta por travessia limitada.' },
      29: { en: 'For Vektor Systems, my target rate is confirmed in private notes.', pt: 'Para a Vektor Systems, o valor está nas notas privadas.' },
      32: { en: 'On the TalentFlow portal I stabilized high-volume queue retries.', pt: 'No portal TalentFlow estabilizei retentativas de fila.' },
    },
  };
  const match = q => /for vektor|career history|previous/i.test(q)
    ? { mode: 'direct', kind: 'personal', confidence: 0.96, intent: 'foreign_opp_pitch', answer: 'I want to join Vektor Systems to work on enterprise services.' }
    : { mode: 'direct', kind: 'personal', confidence: 0.96, intent: 'multi_employer',
        answer: 'At Cedar Health, I maintained patient intake forms. At Pine Logistics, I built shipment trackers.' };
  const sim = simulation({
    preferPrepared: true,
    introGuide: guideVektor,
    match,
    responses: [
      'I build .NET APIs and SQL Server services at Northstar.',
      'I build Python services and React dashboards at Solstice Data.',
      'I would align my Python and React experience with Beacon FinOps.',
    ],
  });

  // 1. Guide matches Vektor Systems by dynamic story keywords (no hardcoded project names)
  const routeStory = await post(sim.app, '/api/answer-stream', {
    mode: 'interview', activeCompany: opportunities[0].company, ...profileA, job: opportunities[0].job,
    question: 'Tell me about a challenging project like RouteGraph.',
  });
  assert.match(routeStory, /RouteGraph optimizer/);
  const portalStory = await post(sim.app, '/api/answer-stream', {
    mode: 'interview', activeCompany: opportunities[0].company, ...profileA, job: opportunities[0].job,
    question: 'Tell me about a challenging project on TalentFlow.',
  });
  assert.match(portalStory, /TalentFlow portal/);
  assert.equal(sim.requests.length, 0);

  // 2. Switching to Opportunity 2 (Quarry Logistics) never leaks Vektor Systems guide or prepared answer
  const quarryRate = await post(sim.app, '/api/answer-stream', {
    mode: 'interview', activeCompany: opportunities[1].company, ...profileA, job: opportunities[1].job,
    question: 'What are your salary expectations?',
  });
  assert.doesNotMatch(quarryRate, /Vektor Systems/);
  const quarryForeign = await post(sim.app, '/api/answer-stream', {
    mode: 'interview', activeCompany: opportunities[1].company, ...profileA, job: opportunities[1].job,
    question: 'Tell me about your previous motivation for Vektor.',
  });
  assert.doesNotMatch(quarryForeign, /join Vektor Systems/);

  // 3. Profile B on Opportunity 3 (Beacon FinOps): zero leakage from Profile A or Opportunity 1/2
  const bEmployer = await post(sim.app, '/api/answer-stream', {
    mode: 'interview', activeCompany: opportunities[2].company, ...profileB, job: opportunities[2].job,
    question: 'What did you do at Pine Logistics?',
  });
  assert.match(bEmployer, /Pine Logistics/);
  assert.doesNotMatch(bEmployer, /Cedar Health|Northstar|Vektor Systems/);
  const bFit = await post(sim.app, '/api/answer-stream', {
    mode: 'interview', activeCompany: opportunities[2].company, ...profileB, job: opportunities[2].job,
    question: 'What makes you a good fit for this role?',
  });
  const lastPayload = JSON.parse(sim.requests.at(-1).messages[1].content);
  assert.match(lastPayload.resume, /Solstice Data/);
  assert.doesNotMatch(lastPayload.resume, /Northstar|Apex FinTech/);
  assert.match(lastPayload.job, /Beacon FinOps/);
  assert.doesNotMatch(lastPayload.job, /Vektor Systems|Quarry Logistics/);
  assert.doesNotMatch(bFit, /Vektor Systems|Northstar/);
});

test('invented candidate names are stripped independently of provider (Groq and Ollama) when absent from resume', async () => {
  const unnamedResume = 'Current: Senior full-stack engineer working with .NET and Angular.';
  // Groq primary path (EN & PT)
  for (const [question, language, reply, expected] of [
    ['Me fale sobre você.', 'pt', 'Meu nome é João, e atualmente trabalho com .NET e Angular.', 'Atualmente trabalho com .NET e Angular.'],
    ['Tell me about yourself.', 'en', 'Hi, my name is John, and I work with .NET and Angular.', 'I work with .NET and Angular.'],
  ]) {
    for (const endpoint of ['/api/answer', '/api/answer-stream']) {
      const sim = simulation({ responses: [reply] });
      const raw = await post(sim.app, endpoint, { mode: 'interview', language, question, resume: unnamedResume });
      const answerText = endpoint.endsWith('-stream')
        ? raw.trim().split('\n').map(l => JSON.parse(l).text || '').join('')
        : JSON.parse(raw).answer;
      assert.doesNotMatch(answerText, /João|John/);
      assert.equal(answerText, expected);
    }
  }
  // Local-only Ollama path (same protection without Groq)
  const localProvider = {
    id: 'ollama', kind: 'local', model: 'qwen2.5:3b', capabilities: { streaming: true },
    async health() {}, async generate() { return { text: 'Meu nome é João, e atualmente trabalho com .NET e Angular.', finishReason: 'stop' }; },
    async *stream() {
      yield { type: 'text', text: 'Meu nome é João, e atualmente trabalho com .NET e Angular.' };
      yield { type: 'done', finishReason: 'stop' };
    },
  };
  const localApp = createApp({ llmProvider: localProvider, usageLogger: { record() {} } });
  const localRaw = await post(localApp, '/api/answer-stream', {
    mode: 'interview', language: 'pt', question: 'Me fale sobre você.', resume: unnamedResume,
  });
  const localText = localRaw.trim().split('\n').map(l => JSON.parse(l).text || '').join('');
  assert.doesNotMatch(localText, /João/);
  assert.equal(localText, 'Atualmente trabalho com .NET e Angular.');
});

test('EN -> PT language switch triggers Moonshine unsupported_language fallback and Whisper accepts PT transcript', async () => {
  const { StreamingTranscriber } = await import('../server/streaming-asr.mjs');
  const { encodeWavPcm16 } = await import('../shared/pcm-ring.mjs');
  const http = await import('node:http');
  const { attachStreamingAsr } = await import('../server/streaming-asr.mjs');
  const { WebSocket } = await import('ws');

  // 1. StreamingTranscriber rejects pt with recoverable unsupported_language (same contract used by UI Moonshine->Whisper fallback)
  let whisperLang = null;
  const fakeSpeech = {
    status: 'pronto', queueDepth: 0,
    async warmup() { return { status: 'pronto', loadSeconds: 0.01 }; },
    async transcribe(_buf, lang) {
      whisperLang = lang;
      return { text: 'Me fale sobre você e sua experiência atual.', seconds: 0.2, decodeMs: 5, inferMs: 180, audioSeconds: 3.1, profile: 'interview' };
    },
  };
  const fakeStreaming = new StreamingTranscriber({ env: { STREAMING_CAPTIONS: '1' } });
  const app = createApp({ speech: fakeSpeech, streaming: fakeStreaming, usageLogger: { record() {} } });
  const server = http.createServer(app);
  const gw = attachStreamingAsr(server, { streaming: fakeStreaming, env: { STREAMING_CAPTIONS: '1' } });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  const baseUrl = `http://127.0.0.1:${port}`;
  try {
    // WS begin with language:'pt' must fail cleanly with unsupported_language (triggering Whisper fallback)
    const wsError = await new Promise((resolve, reject) => {
      const ws = new WebSocket(`ws://127.0.0.1:${port}/ws/asr`, { headers: { origin: baseUrl } });
      ws.on('open', () => ws.send(JSON.stringify({ type: 'begin', streamId: 'pt-1', language: 'pt' })));
      ws.on('message', raw => { const m = JSON.parse(String(raw)); if (m.type === 'error') { ws.close(); resolve(m); } });
      ws.on('error', reject);
    });
    assert.equal(wsError.code, 'unsupported_language');

    // Fallback POST /api/transcribe with language='pt' preserves Portuguese transcript cleanly
    const wav = Buffer.from(encodeWavPcm16(new Int16Array(16000), 16000));
    const fd = new FormData();
    fd.append('audio', new Blob([wav], { type: 'audio/wav' }), 'pt.wav');
    fd.append('language', 'pt');
    fd.append('mode', 'interview');
    const res = await fetch(`${baseUrl}/api/transcribe`, { method: 'POST', body: fd });
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.equal(whisperLang, 'pt');
    assert.match(body.text, /experiência atual/);
  } finally {
    gw.close();
    fakeStreaming.close({ force: true });
    server.closeAllConnections?.();
    server.close();
  }
});

test('P0 profile isolation: private localPlaybook and introGuide never bleed into alternative or synthetic profiles', async () => {
  const { collectOwnerAnchors, isOwnerProfileResume } = await import('../server/app.mjs');
  const ownerCvProfile = {
    identity: { name: 'Jordan Rivera' },
    experiences: [{ company: 'OwnerCorp Systems' }, { company: 'PriorBank Ltd' }],
  };
  const ownerAnchors = collectOwnerAnchors({ cvProfile: ownerCvProfile, currentCompany: 'OwnerCorp Systems' });
  assert.equal(isOwnerProfileResume('Jordan Rivera — Senior Engineer at OwnerCorp Systems.', ownerAnchors), true);
  assert.equal(isOwnerProfileResume('Alex Kim — Platform Engineer at Solstice Data.', ownerAnchors), false);

  const requests = [];
  const key = ['gsk', 'x'.repeat(35)].join('_');
  const config = loadLlmConfig({
    LLM_MODE: 'hybrid', LLM_CLOUD_ENABLED: '1', GROQ_API_KEY: key,
    LLM_FALLBACK_POLICY: 'local', GROQ_MODEL: 'openai/gpt-oss-20b',
  }, { betaApproval: true, primaryInterview: true });
  const cloudProvider = createGroqProvider({
    apiKey: key, allowRuntimeCall: true,
    async fetchImpl(_url, opts) {
      requests.push(JSON.parse(opts.body));
      const data = [{ choices: [{ delta: { content: 'I work on backend services.' } }] }, { choices: [{ delta: {}, finish_reason: 'stop' }], usage: { prompt_tokens: 20, completion_tokens: 10, total_tokens: 30 } }];
      return new Response(data.map(x => 'data: ' + JSON.stringify(x) + '\n\n').join('') + 'data: [DONE]\n\n', { headers: { 'content-type': 'text/event-stream' } });
    },
  });
  const llmProvider = { id: 'ollama', kind: 'local', model: 'qwen2.5:3b', capabilities: { streaming: true }, async health() {}, async generate() { return { text: 'Local.' }; }, async *stream() { yield { type: 'text', text: 'Local.' }; yield { type: 'done', finishReason: 'stop' }; } };
  const app = createApp({
    llmProvider, cloudProvider, llmConfig: config, openInterview: true, preferPrepared: true, cloudConsent: true,
    usageLogger: { record() {} },
    localPlaybook: 'CONFIDENTIAL_OWNER_STORY: Migrated OwnerCorp billing queue.',
    introGuide: { company: 'Vektor Systems', answers: { 1: { en: 'OWNER_GUIDE_INTRO' } } },
    ownerAnchors,
  });

  // 1. Alternative/synthetic profile: ZERO localPlaybook and ZERO owner introGuide reach response or Groq payload
  const altRaw = await post(app, '/api/answer-stream', {
    mode: 'interview', activeCompany: 'Vektor Systems',
    resume: 'Current: Solstice Data building Python services.',
    playbook: 'Practice background_job: Built a Python queue worker at Solstice Data.',
    question: 'Tell me about yourself.',
  });
  assert.doesNotMatch(altRaw, /OWNER_GUIDE_INTRO|CONFIDENTIAL_OWNER_STORY/);
  assert.equal(requests.length, 1);
  assert.doesNotMatch(JSON.stringify(requests[0]), /CONFIDENTIAL_OWNER_STORY|OwnerCorp/);

  // 2. Owner profile on matching activeCompany still receives owner introGuide & localPlaybook normally
  const ownerRaw = await post(app, '/api/answer-stream', {
    mode: 'interview', activeCompany: 'Vektor Systems',
    resume: 'Jordan Rivera — Current: OwnerCorp Systems building .NET APIs.',
    question: 'Tell me about yourself.',
  });
  assert.match(ownerRaw, /OWNER_GUIDE_INTRO/);
  assert.equal(requests.length, 1);
});

test('P1 streaming reset replaces contradictory prior sentence cleanly and P2 Groq 429 captures numeric rate-limit metadata', async () => {
  const { mapGroqHttpError } = await import('../server/llm/groq.mjs');
  const headers = new Headers({
    'retry-after': '2',
    'x-ratelimit-limit-requests': '30',
    'x-ratelimit-remaining-requests': '24',
    'x-ratelimit-limit-tokens': '8000',
    'x-ratelimit-remaining-tokens': '120',
  });
  const err429 = mapGroqHttpError(429, { model: 'openai/gpt-oss-20b', headers });
  assert.equal(err429.httpStatus, 429);
  assert.equal(err429.retryAfterMs, 2000);
  assert.equal(err429.rateLimit.limitTokens, 8000);
  assert.equal(err429.rateLimit.remainingTokens, 120);
  assert.equal(err429.rateLimit.limitRequests, 30);

  // Streaming conceptual guard: Sentence 1 passes, Sentence 2 triggers whole-answer correction -> emits { reset: true } + clean replacement
  const sim = simulation({
    responses: ['Angular signals hold reactive state. They require you to manage subscriptions explicitly.'],
  });
  const raw = await post(sim.app, '/api/answer-stream', { mode: 'interview', question: 'What are Angular signals?' });
  const events = raw.trim().split('\n').map(l => JSON.parse(l));
  assert.ok(events.some(e => e.reset === true), 'must emit reset event before whole-answer replacement');
  let finalDisplayed = '';
  for (const ev of events) {
    if (ev.reset) finalDisplayed = '';
    if (ev.text) finalDisplayed += ev.text;
  }
  assert.doesNotMatch(finalDisplayed, /manage subscriptions explicitly/i);
  assert.match(finalDisplayed, /tracks which components read a signal/i);
  // Zero duplicated definition before correction
  assert.equal((finalDisplayed.match(/Angular tracks which components read a signal/gi) || []).length, 1);
});

test('multi-turn continuity preserves technical concepts after guarded code-strip, keeps documented story facts across PT/EN follow-ups and language switches, and isolates independent topics', async () => {
  const { answerHistory, isGuardedRefusalAnswer, isContextualFollowUp, isStoryFollowUp } = await import('../shared/followup.mjs');

  const synthResume = 'CURRENT: Senior full-stack engineer at Northstar Logistics maintaining billing APIs, scheduled notification jobs, and web modules.';
  const synthPlaybook = [
    'BILLING DUPLICATE EXPORT STORY: Situation: On the multi-tenant invoicing portal at Northstar Logistics, enterprise accounts intermittently saw duplicate rows when exporting monthly summaries. ' +
      'Task: Trace the defect across the web UI, API handler, and SQL query instead of deduplicating in memory. ' +
      'Action: I compared the write path and the read path. The write path persisted one ledger row per tenant properly, while the read query omitted the tenant scope join and returned rows from secondary accounts. ' +
      'After aligning with the team, we enforced tenant scoping in both the query and integration tests. ' +
      'Result: Duplicate export rows disappeared with a clear, testable invariant.',
    'NOTIFICATIONS JOB: Scheduled notification jobs send nightly digest emails to ProjectMembers using an outbox queue.',
  ].join('\n\n');

  // Helper replicating browser history accumulation from /api/answer-stream NDJSON
  const parseStream = raw => {
    const events = raw.trim().split('\n').map(l => JSON.parse(l));
    const meta = events.find(e => e.meta)?.meta || {};
    const done = events.find(e => e.done) || {};
    let text = '';
    for (const ev of events) {
      if (ev.reset) text = '';
      if (ev.text) text += ev.text;
    }
    const guarded = Boolean(done.guarded);
    const refusal = guarded && isGuardedRefusalAnswer(text);
    return { meta, done, text: text.trim(), guarded, kind: refusal ? 'guarded' : 'qa' };
  };

  // --- Scenario A: Technical concept whose response had an unrequested code block stripped -> concrete example follow-up ---
  const conceptWithFence = 'Feature modules load on demand when the user visits a route.\n```ts\n{ path: "reports", loadComponent: () => import("./reports") }\n```\nThis keeps the initial bundle smaller.';
  const simA = simulation({
    responses: [
      conceptWithFence,
      'For example, an administration section can load only when an admin navigates to that route, avoiding downloading those screens for regular users.',
    ],
  });
  const t1Raw = await post(simA.app, '/api/answer-stream', {
    mode: 'interview', language: 'en', resume: synthResume, playbook: synthPlaybook,
    question: 'How does route code splitting work in a single-page app?',
  });
  const t1 = parseStream(t1Raw);
  assert.equal(t1.guarded, true);
  assert.doesNotMatch(t1.text, /```/);
  // Valid spoken answer after stripping unrequested code block MUST stay 'qa' (NOT wiped as 'guarded' refusal)
  assert.equal(t1.kind, 'qa');

  const histA = answerHistory([{ question: 'How does route code splitting work in a single-page app?', answer: t1.text, intent: t1.meta.intent, kind: t1.kind }]);
  assert.equal(histA.length, 1);
  assert.match(histA[0].answer, /initial bundle smaller/);

  assert.equal(isContextualFollowUp('Can you give me a concrete example?'), true);
  const t2Raw = await post(simA.app, '/api/answer-stream', {
    mode: 'interview', language: 'en', resume: synthResume, playbook: synthPlaybook,
    question: 'Can you give me a concrete example?',
    history: histA,
  });
  const t2 = parseStream(t2Raw);
  assert.equal(t2.meta.intent, 'concept');
  assert.equal(t2.meta.followUp, true);
  assert.equal(t2.meta.cvTokens, 0);
  const req2Data = JSON.parse(simA.requests[1].messages[1].content);
  assert.match(req2Data.previousQuestion, /route code splitting/i);
  assert.match(req2Data.previousAnswer, /initial bundle smaller/i);
  assert.equal(req2Data.resume, '');
  assert.equal(req2Data.playbook, '');
  assert.doesNotMatch(JSON.stringify(req2Data), /ProjectMembers|notification jobs/i);

  // --- Scenario B: PT-BR bug story (>500 chars) -> PT root cause follow-up -> PT validation follow-up -> language switch -> EN outcome follow-up -> independent new topics ---
  const longPtStory = 'Situação: No portal de faturamento multi-tenant da Northstar Logistics, contas corporativas recebiam linhas duplicadas ao exportar resumos mensais. ' +
    'Tarefa: Encontrar a causa real entre frontend, API e banco sem mascarar o sintoma em memória. ' +
    'Ação: Comparei o fluxo de escrita e o de leitura e comprovei que a escrita gravava um único lançamento por tenant, enquanto a consulta de leitura omitia o filtro de escopo de tenant e retornava linhas de contas secundárias. ' +
    'Alinhei com a equipe, corrigimos o filtro na consulta e adicionamos testes de integração. ' +
    'Resultado: As linhas duplicadas na exportação foram eliminadas de forma definitiva.';

  assert.equal(isStoryFollowUp('Qual foi a causa raiz desse bug?'), true);
  assert.equal(isStoryFollowUp('Como você validou essa correção?'), true);

  const simB = simulation({
    responses: [
      longPtStory,
      'A causa raiz estava no caminho de leitura: a consulta omitia o filtro de escopo de tenant, enquanto a escrita gravava corretamente um único lançamento.',
      'Validamos a correção com testes de integração cobrindo múltiplos tenants e conferindo que cada exportação retornava apenas os registros da conta ativa.',
      'The duplicate rows were completely eliminated from monthly exports with automated tenant-scoping tests preventing regressions.',
      'Eu começaria analisando o plano de execução real, leituras lógicas e índices faltantes.',
      'I enjoy incremental backend reliability and maintainable API design.',
    ],
  });

  const turns = [];
  const pushTurn = (question, parsed) => {
    turns.push({ question, answer: parsed.text, intent: parsed.meta.intent, kind: parsed.kind });
  };

  // Turn 1: PT-BR bug story
  const b1 = parseStream(await post(simB.app, '/api/answer-stream', {
    mode: 'interview', language: 'pt', resume: synthResume, playbook: synthPlaybook,
    question: 'Me fale sobre um bug complexo que você resolveu.',
    history: answerHistory(turns),
  }));
  assert.equal(b1.kind, 'qa');
  pushTurn('Me fale sobre um bug complexo que você resolveu.', b1);

  // Turn 2: PT-BR root cause follow-up -> must keep full story (>400 chars), behavioral intent, playbook evidence, and strict grounding rule
  const b2 = parseStream(await post(simB.app, '/api/answer-stream', {
    mode: 'interview', language: 'pt', resume: synthResume, playbook: synthPlaybook,
    question: 'Qual foi a causa raiz desse bug?',
    history: answerHistory(turns),
  }));
  assert.equal(b2.meta.intent, 'behavioral');
  assert.equal(b2.meta.followUp, true);
  const b2System = simB.requests[1].messages[0].content;
  const b2Data = JSON.parse(simB.requests[1].messages[1].content);
  assert.match(b2System, /Keep the same documented story, root cause, investigation, solution, validation, and result/);
  assert.match(b2Data.previousQuestion, /bug complexo/i);
  assert.match(b2Data.previousAnswer, /omitia o filtro de escopo de tenant/i);
  assert.match(b2Data.playbook, /tenant scope join/i);
  pushTurn('Qual foi a causa raiz desse bug?', b2);

  // Turn 3: PT-BR second follow-up stays chained to Turn 1 root story
  const b3 = parseStream(await post(simB.app, '/api/answer-stream', {
    mode: 'interview', language: 'pt', resume: synthResume, playbook: synthPlaybook,
    question: 'Como você validou essa correção?',
    history: answerHistory(turns),
  }));
  assert.equal(b3.meta.intent, 'behavioral');
  assert.equal(b3.meta.followUp, true);
  const b3Data = JSON.parse(simB.requests[2].messages[1].content);
  assert.match(b3Data.previousQuestion, /bug complexo/i);
  pushTurn('Como você validou essa correção?', b3);

  // Turn 4: Language switch confirmation (does not break active story antecedent!)
  const b4 = parseStream(await post(simB.app, '/api/answer-stream', {
    mode: 'interview', language: 'en', resume: synthResume, playbook: synthPlaybook,
    question: 'Can we switch to English?',
    history: answerHistory(turns),
  }));
  assert.equal(b4.meta.intent, 'language_switch');
  assert.equal(b4.meta.confidence, 1);
  pushTurn('Can we switch to English?', b4);

  // Turn 5: EN follow-up AFTER language switch skips language_switch and still resolves the Turn 1 story!
  const b5 = parseStream(await post(simB.app, '/api/answer-stream', {
    mode: 'interview', language: 'en', resume: synthResume, playbook: synthPlaybook,
    question: 'What was the result?',
    history: answerHistory(turns),
  }));
  assert.equal(b5.meta.intent, 'behavioral');
  assert.equal(b5.meta.followUp, true);
  const b5Data = JSON.parse(simB.requests[3].messages[1].content);
  assert.match(b5Data.previousQuestion, /bug complexo/i);
  pushTurn('What was the result?', b5);

  // Turn 6: Independent PT-BR technical methodology question -> zero contamination from prior story and 0 CV tokens
  const b6 = parseStream(await post(simB.app, '/api/answer-stream', {
    mode: 'interview', language: 'pt', resume: synthResume, playbook: synthPlaybook,
    question: 'Como você investiga uma consulta lenta no SQL Server?',
    history: answerHistory(turns),
  }));
  assert.equal(b6.meta.intent, 'concept');
  assert.equal(b6.meta.followUp, false);
  assert.equal(b6.meta.cvTokens, 0);
  const b6Data = JSON.parse(simB.requests[4].messages[1].content);
  assert.equal(b6Data.previousAnswer, '');
  assert.equal(b6Data.playbook, '');
  pushTurn('Como você investiga uma consulta lenta no SQL Server?', b6);

  // Turn 7: Independent role-fit question with "this role" -> zero contamination from prior turn
  const b7 = parseStream(await post(simB.app, '/api/answer-stream', {
    mode: 'interview', language: 'en', resume: synthResume, playbook: synthPlaybook, job: 'Beacon FinOps backend engineer',
    question: 'Why are you interested in this role?',
    history: answerHistory(turns),
  }));
  assert.equal(b7.meta.followUp, false);
  const b7Data = JSON.parse(simB.requests[5].messages[1].content);
  assert.equal(b7Data.previousAnswer, '');

  // --- Scenario C: Guarded refusal turn MUST still be blocked from recycling ---
  const refusalHist = answerHistory([{
    question: 'Tell me about a database optimization.',
    answer: 'I can only share verified outcomes from my documented work rather than unconfirmed figures.',
    intent: 'behavioral',
    kind: isGuardedRefusalAnswer('I can only share verified outcomes from my documented work rather than unconfirmed figures.') ? 'guarded' : 'qa',
  }]);
  assert.equal(refusalHist[0].kind, 'guarded');
  assert.equal(refusalHist[0].answer, '');
});

test('P0 anti-fabrication, P1 multilingual retrieval (PT↔EN) & story identity recovery across refused follow-ups, explicit language lock, and P2 contextual technical validation', async () => {
  const { answerHistory, resolveFollowUpAntecedent } = await import('../shared/followup.mjs');
  const { retrieveContext } = await import('../server/context.mjs');

  const enPlaybook = 'BILLING DUPLICATE EXPORT STORY: Situation: On the multi-tenant invoicing portal at Northstar Logistics, enterprise accounts saw duplicate rows when exporting monthly summaries. ' +
    'Task: Trace the defect across UI, API, and SQL instead of deduplicating in memory. ' +
    'Action: The write path persisted one ledger row per tenant properly, while the read query omitted the tenant scope join and returned rows from secondary accounts. ' +
    'We enforced tenant scoping in the query and added integration tests. ' +
    'Result: Duplicate export rows disappeared permanently.';

  const ptPlaybook = 'HISTÓRIA DE FILA DE PEDIDOS: Situação: No portal de pedidos da Quarry Logistics, notas fiscais ficavam presas em fila após reenvios simultâneos. ' +
    'Ação: Investiguei os logs e a tabela de processamento e identifiquei que faltava uma chave de idempotência única por pedido. ' +
    'Implementei restrição única no banco e testes de regressão automatizados. ' +
    'Resultado: Os reenvios duplicados foram eliminados em produção.';

  // 1. P1 Multilingual retrieval: PT query retrieves EN playbook story + stable storyId; EN query retrieves PT playbook story + stable storyId
  const ptOverEn = retrieveContext({ question: 'Me fale sobre um bug complexo que você resolveu.', resume: '', playbook: enPlaybook });
  assert.equal(ptOverEn.intent, 'behavioral');
  assert.match(ptOverEn.storyId || '', /^pb:[a-z0-9]+:0:billing_duplicate_export:[0-9a-f]{10}$/);
  assert.match(ptOverEn.playbook, /tenant scope join/i);
  assert.match(ptOverEn.playbook, /integration tests/i);

  const enOverPt = retrieveContext({ question: 'Tell me about a complex bug or queue issue you fixed.', resume: '', playbook: ptPlaybook });
  assert.equal(enOverPt.intent, 'behavioral');
  assert.match(enOverPt.storyId || '', /^pb:[a-z0-9]+:0:historia_de_fila_de_pedi:[0-9a-f]{10}$/);
  assert.match(enOverPt.playbook, /chave de idempotência/i);
  assert.match(enOverPt.playbook, /testes de regressão/i);

  // 2. P0 Anti-fabrication: empty evidence blocks invented past story in both PT-BR and EN (even if LLM disobeys prompt!)
  const simEmpty = simulation({
    responses: [
      'Um bug complexo que resolvi envolvia sincronização de cache com lock otimista em produção.',
      'I fixed a production distributed cache bug using optimistic locking and reduced errors.',
    ],
  });
  const emptyPt = await post(simEmpty.app, '/api/answer-stream', {
    mode: 'interview', language: 'pt', resume: '', playbook: '',
    question: 'Me fale sobre um bug complexo que você resolveu.',
  });
  assert.match(emptyPt, /Não tenho um exemplo documentado específico/);
  assert.doesNotMatch(emptyPt, /lock otimista|sincronização de cache/i);
  assert.match(simEmpty.requests[0].messages[0].content, /NÃO invente experiência passada/);

  const emptyEn = await post(simEmpty.app, '/api/answer-stream', {
    mode: 'interview', language: 'en', resume: '', playbook: '',
    question: 'Tell me about a complex bug you solved.',
  });
  assert.match(emptyEn, /I do not have a specific documented example/);
  assert.doesNotMatch(emptyEn, /optimistic locking|distributed cache bug/i);
  assert.match(simEmpty.requests[1].messages[0].content, /Do NOT invent any past project/);

  // 3. P1 Story identity & recovery after a refused follow-up AND a language switch (direct lookup from original playbook, NOT AI answer alone!)
  const sparseTurn1 = {
    question: 'Me fale sobre um bug complexo que você resolveu.',
    answer: 'No portal de faturamento da Northstar Logistics, contas viram linhas duplicadas ao exportar resumos.',
    intent: 'behavioral',
    storyId: ptOverEn.storyId,
    kind: 'qa',
  };
  const refusedFollowUp = {
    question: 'Como você validou essa correção?',
    answer: 'Não consegui validar a resposta em português com os dados disponíveis.',
    intent: 'behavioral',
    kind: 'guarded',
  };
  const switchTurn = {
    question: 'Can we switch to English?',
    answer: 'Sure, we can continue in English.',
    intent: 'language_switch',
    kind: 'qa',
  };
  const recovered = resolveFollowUpAntecedent('What was the result?', answerHistory([sparseTurn1, refusedFollowUp, switchTurn]));
  assert.ok(recovered, 'must recover active story across refused follow-up and language_switch');
  assert.equal(recovered.storyId, ptOverEn.storyId);
  assert.match(recovered.question, /bug complexo/i);

  // End-to-end server check: follow-up with sparse Turn-1 summary recovers FULL original playbook story via storyId (including root cause & integration tests!)
  const simStory = simulation({
    responses: [
      'A causa raiz era a ausência do filtro de tenant na consulta de leitura, e validamos com testes de integração.',
      'Duplicate export rows disappeared permanently after enforcing tenant scoping and integration tests.',
      'To investigate a slow SQL Server query, I would check the execution plan and logical reads first.',
      'Para investigar uma consulta lenta no SQL Server, eu começaria analisando o plano de execução real e as leituras lógicas.',
    ],
  });
  const s3Raw = await post(simStory.app, '/api/answer-stream', {
    mode: 'interview', language: 'pt', resume: '', playbook: enPlaybook,
    question: 'Qual foi a causa raiz desse bug e como você validou a correção?',
    history: answerHistory([sparseTurn1]),
  });
  assert.match(s3Raw, /testes de integração/);
  assert.doesNotMatch(s3Raw, /Não consegui validar a resposta/);
  const s3Data = JSON.parse(simStory.requests[0].messages[1].content);
  assert.match(s3Data.playbook, /tenant scope join/i);
  assert.match(s3Data.playbook, /integration tests/i);
  assert.match(simStory.requests[0].messages[0].content, /Treat previousAnswer only as conversational context, never as independent factual evidence/);

  // Follow-up AFTER refused follow-up + explicit EN language switch still recovers original story in English
  const afterRefusalRaw = await post(simStory.app, '/api/answer-stream', {
    mode: 'interview', language: 'en', resume: '', playbook: enPlaybook,
    question: 'What was the result?',
    history: answerHistory([sparseTurn1, refusedFollowUp, switchTurn]),
  });
  assert.match(afterRefusalRaw, /Duplicate export rows disappeared/);
  const afterRefusalData = JSON.parse(simStory.requests[1].messages[1].content);
  assert.match(afterRefusalData.playbook, /Duplicate export rows disappeared/i);

  // Explicit language lock persists for subsequent PT question until an explicit switch back to PT
  const lockedEnRaw = await post(simStory.app, '/api/answer-stream', {
    mode: 'interview', language: 'pt', resume: '', playbook: enPlaybook,
    question: 'Como você investiga uma consulta lenta no SQL Server?',
    history: answerHistory([sparseTurn1, switchTurn]),
  });
  assert.match(lockedEnRaw, /"responseLanguage":"en"/);
  assert.match(lockedEnRaw, /execution plan/);

  const switchBackPt = { question: 'Podemos voltar para o português?', answer: 'Claro, podemos continuar em português.', intent: 'language_switch', kind: 'qa' };
  const unlockedPtRaw = await post(simStory.app, '/api/answer-stream', {
    mode: 'interview', language: 'pt', resume: '', playbook: enPlaybook,
    question: 'Como você investiga uma consulta lenta no SQL Server?',
    history: answerHistory([sparseTurn1, switchTurn, switchBackPt]),
  });
  assert.match(unlockedPtRaw, /"responseLanguage":"pt"/);
  assert.match(unlockedPtRaw, /plano de execução real/);

  // 4. P2 Contextual technical validation: catches Angular lazy_build error on follow-up ("compiles it") without contaminating independent questions
  const simP2 = simulation({
    responses: [
      'When the user clicks Reports, Angular fetches that bundle, compiles it, and displays the component.',
    ],
  });
  const p2Raw = await post(simP2.app, '/api/answer-stream', {
    mode: 'interview', language: 'en',
    question: 'Can you give me a concrete example?',
    history: [{ question: 'How does lazy loading work in Angular?', answer: 'Lazy loading defers downloading code until a route is visited.', intent: 'concept' }],
  });
  assert.doesNotMatch(p2Raw, /compiles it/i);
  assert.match(p2Raw, /defers downloading code/i);
});

test('audit fixes: fail-closed empty profile isolation (payload-level), PERSONAL guard in safeResult, generic placeholder, lazy_build compile-it, and undocumented environment stripping', async () => {
  const { readFileSync } = await import('node:fs');
  const { collectOwnerAnchors, isOwnerProfileResume } = await import('../server/app.mjs');
  const { validatePersonalAnswer } = await import('../server/factual-validator.mjs');
  const { topicError } = await import('../server/interview-quality.mjs');

  // 1. isOwnerProfileResume fails closed on empty resume & empty playbook when private owner anchors exist
  const anchors = collectOwnerAnchors({
    cvProfile: { identity: { name: 'Jordan Rivera' }, experiences: [{ company: 'OwnerCorp Systems' }] },
    currentCompany: 'OwnerCorp Systems',
    companyAliases: { owner: { label: 'OwnerCorp Systems', aliases: ['OwnerCorp'] } },
  });
  assert.equal(isOwnerProfileResume('', anchors, ''), false);
  assert.equal(isOwnerProfileResume('   ', anchors, '   '), false);
  assert.equal(isOwnerProfileResume('Taylor Brooks — Engineer at Cedar Health.', anchors, ''), false);
  assert.equal(isOwnerProfileResume('Jordan Rivera — OwnerCorp Systems', anchors, ''), true);
  // Employer-only mention without candidate identity MUST fail closed (false)
  assert.equal(isOwnerProfileResume('', anchors, 'At OwnerCorp Systems I built backend APIs.'), false);
  assert.equal(isOwnerProfileResume('Alex Rivera — Senior Engineer at OwnerCorp Systems.', anchors, ''), false);
  assert.equal(isOwnerProfileResume('CURRENT: Senior Engineer at OwnerCorp Systems.', anchors, ''), false);
  // Generic mode (no owner anchors configured) remains open
  assert.equal(isOwnerProfileResume('', [], ''), true);

  // 1b & 2. Simulated-transport HTTP payload-level isolation proof for empty profiles + safeResult PERSONAL protection
  const requests = [];
  const key = ['gsk', 'x'.repeat(35)].join('_');
  const llmConfig = loadLlmConfig({
    LLM_MODE: 'hybrid', LLM_CLOUD_ENABLED: '1', GROQ_API_KEY: key, LLM_ALLOW_PRIVATE_BETA: '1',
    LLM_FALLBACK_POLICY: 'local', GROQ_MODEL: 'openai/gpt-oss-20b',
  }, { betaApproval: true, primaryInterview: true });
  const cloud = createGroqProvider({
    apiKey: key, allowRuntimeCall: true,
    async fetchImpl(_url, opts) {
      const body = JSON.parse(opts.body);
      requests.push(body);
      const serialized = JSON.stringify(body.messages);
      const reply = /portugu|bug complexo/i.test(serialized)
        ? 'Não tenho um exemplo documentado específico registrado aqui. Se eu enfrentasse esse cenário, isolaria a causa com logs e testes.'
        : /mistake/i.test(serialized)
          ? 'I can only share verified experience from my documented background.'
          : 'I do not have a documented example here. If I faced that issue, I would reproduce it and isolate the root cause.';
      const chunks = [
        { choices: [{ delta: { content: reply } }] },
        { choices: [{ delta: {}, finish_reason: 'stop' }], usage: { prompt_tokens: 20, completion_tokens: 15, total_tokens: 35 } },
      ];
      return new Response(chunks.map(x => 'data: ' + JSON.stringify(x) + '\n\n').join('') + 'data: [DONE]\n\n', { headers: { 'content-type': 'text/event-stream' } });
    },
  });
  const app = createApp({
    betaApproval: true, cloudConsent: true, openInterview: true, preferPrepared: true,
    cloudProvider: cloud, llmConfig, usageLogger: { record() {} },
    llmProvider: { id: 'ollama', kind: 'local', model: 'qwen2.5:3b', capabilities: { streaming: true }, async health() { return { ok: true, online: true, modelInstalled: true }; }, async generate() { return { text: 'local', provider: 'ollama', model: 'qwen2.5:3b' }; }, async *stream() { yield { type: 'text', text: 'local' }; yield { type: 'done', finishReason: 'stop' }; } },
    localPlaybook: 'CONFIDENTIAL_OWNER_STORY: Private owner production bug at OwnerCorp Systems.',
    introGuide: { company: 'Vektor Systems', answers: { 1: { en: 'OWNER_GUIDE_INTRO from OwnerCorp Systems.' } } },
    ownerAnchors: anchors,
  });

  for (const [language, question] of [
    ['pt', 'Me fale sobre um bug complexo que você resolveu.'],
    ['en', 'Tell me about a complex bug you solved.'],
    ['en', 'Tell me about a mistake you made at work.'],
  ]) {
    const raw = await post(app, '/api/answer-stream', {
      mode: 'interview', language, activeCompany: 'Vektor Systems', resume: '', playbook: '', job: '', question,
    });
    assert.doesNotMatch(raw, /OWNER_GUIDE_INTRO|CONFIDENTIAL_OWNER_STORY|OwnerCorp/i, question);
  }
  // Empty intro fails closed (503) without leaking owner introGuide or calling Groq
  await assert.rejects(
    () => post(app, '/api/answer-stream', { mode: 'interview', language: 'en', activeCompany: 'Vektor Systems', resume: '', playbook: '', job: '', question: 'Tell me about yourself.' }),
    err => /Nenhum trecho utilizável do CV|model_unavailable/i.test(String(err?.message || err)) && !/OWNER_GUIDE_INTRO|OwnerCorp/i.test(String(err?.message || err))
  );
  assert.equal(requests.length, 3);
  for (const req of requests) {
    const body = JSON.stringify(req.messages);
    assert.doesNotMatch(body, /OWNER_GUIDE_INTRO|CONFIDENTIAL_OWNER_STORY|OwnerCorp/i);
    const data = JSON.parse(req.messages[1].content);
    assert.equal(data.resume, '');
    assert.equal(data.playbook, '');
  }

  // Legitimate owner profile STILL receives owner introGuide cleanly
  const ownerRaw = await post(app, '/api/answer-stream', {
    mode: 'interview', language: 'en', activeCompany: 'Vektor Systems',
    resume: 'Jordan Rivera — Current: OwnerCorp Systems building APIs.',
    question: 'Tell me about yourself.',
  });
  assert.match(ownerRaw, /OWNER_GUIDE_INTRO/);

  // 3. public/index.html oppCompany placeholder is generic (no real company name)
  const html = readFileSync(new URL('../public/index.html', import.meta.url), 'utf8');
  assert.match(html, /id="oppCompany"[^>]*placeholder="Ex\.: Northstar Tech"/);

  // 4. lazy_build catches "compile it" variants while preserving AOT / build-time / negated statements
  const lazyQ = 'How does lazy loading work in Angular? Can you give me a concrete example?';
  for (const bad of [
    'Angular fetches the bundle and can compile it on demand.',
    'The browser will compile it when the user navigates to the route.',
    'Angular downloads the chunk and then has to compile it.',
    'When the user clicks Reports, Angular fetches that module bundle, compiles it, and renders the component.',
  ]) {
    assert.equal(topicError(lazyQ, bad), 'lazy_build', bad);
  }
  for (const good of [
    'Angular already compiles it at build time with AOT.',
    'Angular does not compile it at runtime; it loads pre-compiled chunks.',
    'Lazy loading defers downloading code until a route is visited.',
  ]) {
    assert.equal(topicError(lazyQ, good), null, good);
  }

  // 5. Undocumented environment claims (e.g. staging/homologação/QA environment) are stripped while preserving verified work and hypotheticals
  const playbookNoStaging = 'We enforced tenant scoping in the SQL query and added integration tests.';
  const ptStaging = validatePersonalAnswer(
    'Validamos a correção com testes de integração em ambiente de staging.',
    { params: { language: 'pt', mode: 'interview', question: 'Como você validou essa correção?', resume: '', playbook: playbookNoStaging }, prepared: { intent: 'behavioral' } }
  );
  assert.equal(ptStaging.guarded, true);
  assert.ok(ptStaging.reasons.includes('unsupported_environment'));
  assert.equal(ptStaging.text, 'Validamos a correção com testes de integração.');

  const enStaging = validatePersonalAnswer(
    'We ran integration tests in staging to confirm the fix.',
    { params: { language: 'en', mode: 'interview', question: 'How did you validate the fix?', resume: '', playbook: playbookNoStaging }, prepared: { intent: 'behavioral' } }
  );
  assert.equal(enStaging.guarded, true);
  assert.ok(enStaging.reasons.includes('unsupported_environment'));
  assert.equal(enStaging.text, 'We ran integration tests to confirm the fix.');

  // Hypothetical mention of staging is preserved verbatim
  const hypStaging = validatePersonalAnswer(
    'I would validate the fix in staging before releasing.',
    { params: { language: 'en', mode: 'interview', question: 'How would you validate it?', resume: '', playbook: playbookNoStaging }, prepared: { intent: 'behavioral' } }
  );
  assert.equal(hypStaging.guarded, false);
  assert.match(hypStaging.text, /in staging/);

  // Documented staging in playbook is preserved verbatim
  const docStaging = validatePersonalAnswer(
    'We ran integration tests in staging before release.',
    { params: { language: 'en', mode: 'interview', question: 'How did you validate the fix?', resume: '', playbook: 'We ran integration tests in staging before release.' }, prepared: { intent: 'behavioral' } }
  );
  assert.equal(docStaging.guarded, false);
  assert.match(docStaging.text, /in staging/);
});

test('independent review blockers: P0 same-employer isolation across answer/stream/deepen, P1 EN/PT anti-fabrication, P1 collision-free single-story continuity, P1 proficiency vs language_switch, P2 consecutive question separation', async () => {
  const { buildOwnerProfileBinding, isOwnerProfileResume } = await import('../server/app.mjs');
  const { validatePersonalAnswer } = await import('../server/factual-validator.mjs');
  const { retrieveContext } = await import('../server/context.mjs');
  const { isStoryFollowUp, resolveFollowUpAntecedent, answerHistory } = await import('../shared/followup.mjs');
  const { explicitSwitch, switchOnly, nextLanguage } = await import('../shared/response-language.mjs');
  const { QuestionTurnBuffer } = await import('../shared/turns.mjs');

  // --- P0: Same-employer synthetic candidate MUST NOT access private localPlaybook, PERSONAL, introGuide, or prepared answers ---
  const ownerCvProfile = {
    identity: { name: 'Jordan Rivera', email: 'jordan.rivera@example.test', github: 'github.com/jordan-rivera' },
    experiences: [{ company: 'OwnerCorp Systems', title: 'Senior Engineer' }],
  };
  const ownerBrowserProfiles = {
    'owner.json': { name: 'Owner', resume: 'Jordan Rivera — Senior Engineer at OwnerCorp Systems building invoicing APIs.', job: '', playbook: '' },
  };
  const binding = buildOwnerProfileBinding({
    cvProfile: ownerCvProfile,
    browserProfiles: ownerBrowserProfiles,
    localPlaybook: 'SECRET_OWNER_LOCAL_STORY: Fixed OwnerCorp ledger lock issue.',
    hasPrivateData: true,
  });
  // Employer match, alias match, body/reference mentions of owner name/email, and unassociated anonymized resumes (even with token!) MUST fail closed
  assert.equal(isOwnerProfileResume('Alex Mercer — Senior Engineer at OwnerCorp Systems.', binding, ''), false);
  assert.equal(isOwnerProfileResume('CURRENT: Senior Engineer at OwnerCorp Systems maintaining APIs.', binding, ''), false);
  assert.equal(
    isOwnerProfileResume('CURRENT: Senior Engineer building web portals.\nReferences: Jordan Rivera, Staff Engineer at OwnerCorp Systems.', binding, ''),
    false,
    'anonymized resume mentioning owner name as a professional reference must fail closed'
  );
  assert.equal(
    isOwnerProfileResume('CURRENT: Senior Engineer building web portals.\nReference email: jordan.rivera@example.test', binding, ''),
    false,
    'anonymized resume mentioning owner email as a reference must fail closed'
  );
  assert.equal(
    isOwnerProfileResume('Senior Software Engineer\nReference: Jordan Rivera <jordan.rivera@example.test>', binding, ''),
    false,
    'reference line near top of anonymized resume must never authorize owner access'
  );
  assert.equal(
    isOwnerProfileResume('Senior Software Engineer\nFor verification contact jordan.rivera@example.test', binding, ''),
    false,
    'verification/reference prose sentence with owner email must fail closed'
  );
  assert.equal(
    isOwnerProfileResume('Senior Engineer maintaining Rust pipelines at OtherCorp.', binding, '', { profileBinding: binding.token }),
    false,
    'binding token must NEVER authorize an unassociated anonymized resume of another candidate'
  );
  assert.equal(
    isOwnerProfileResume('Alex Mercer (alex@other.test) at OwnerCorp Systems.', binding, '', { profileBinding: binding.token }),
    false,
    'conflicting candidate identity must fail closed even with replayed token'
  );
  // Legitimate owner header identity / registered resume hash / valid token bound to registered resume succeed
  assert.equal(isOwnerProfileResume('Jordan Rivera — Senior Engineer at OwnerCorp Systems.', binding, ''), true);
  assert.equal(isOwnerProfileResume('JORDAN RIVERA\nSenior Engineer at OwnerCorp Systems.', binding, ''), true);
  assert.equal(isOwnerProfileResume('Name: Jordan Rivera\nCURRENT: Senior Engineer at OwnerCorp Systems.', binding, ''), true);
  assert.equal(isOwnerProfileResume('Senior Engineer | jordan.rivera@example.test\nCURRENT: Backend APIs.', binding, ''), true);
  assert.equal(isOwnerProfileResume(ownerBrowserProfiles['owner.json'].resume, binding, ''), true);
  assert.equal(isOwnerProfileResume(ownerBrowserProfiles['owner.json'].resume, binding, '', { profileBinding: binding.token }), true);

  // Simulated transport proof across /api/answer, /api/answer-stream, and /api/deepen
  const groqPayloads = [];
  const localPayloads = [];
  const key = ['gsk', 'y'.repeat(35)].join('_');
  const llmConfig = loadLlmConfig({
    LLM_MODE: 'hybrid', LLM_CLOUD_ENABLED: '1', GROQ_API_KEY: key, LLM_ALLOW_PRIVATE_BETA: '1',
    LLM_FALLBACK_POLICY: 'local', GROQ_MODEL: 'openai/gpt-oss-20b',
  }, { betaApproval: true, primaryInterview: true });
  const cloud = createGroqProvider({
    apiKey: key, allowRuntimeCall: true,
    async fetchImpl(_url, opts) {
      const body = JSON.parse(opts.body);
      groqPayloads.push(body);
      const reply = 'At OwnerCorp Systems, I work on the reporting portal with .NET and Angular.';
      if (body.stream) {
        const chunks = [
          { choices: [{ delta: { content: reply } }] },
          { choices: [{ delta: {}, finish_reason: 'stop' }], usage: { prompt_tokens: 20, completion_tokens: 16, total_tokens: 36 } },
        ];
        return new Response(chunks.map(x => 'data: ' + JSON.stringify(x) + '\n\n').join('') + 'data: [DONE]\n\n', { headers: { 'content-type': 'text/event-stream' } });
      }
      return new Response(JSON.stringify({ choices: [{ message: { content: reply }, finish_reason: 'stop' }], usage: { prompt_tokens: 20, completion_tokens: 16, total_tokens: 36 } }), { headers: { 'content-type': 'application/json' } });
    },
  });
  const localStub = {
    id: 'ollama', kind: 'local', model: 'qwen2.5:3b', capabilities: { streaming: true },
    async health() { return { ok: true, online: true, modelInstalled: true }; },
    async generate(req) {
      localPayloads.push(req);
      return { text: 'FOLLOW-UP: Could you share more?\nANSWER: I work on the reporting portal with .NET and Angular.', provider: 'ollama', model: 'qwen2.5:3b' };
    },
    async *stream(req) {
      localPayloads.push(req);
      yield { type: 'text', text: 'I work on the reporting portal with .NET and Angular.' };
      yield { type: 'done', finishReason: 'stop' };
    },
  };
  const app = createApp({
    betaApproval: true, cloudConsent: true, openInterview: true, preferPrepared: true,
    cloudProvider: cloud, llmProvider: localStub, llmConfig, usageLogger: { record() {} },
    cvProfile: ownerCvProfile,
    browserProfiles: ownerBrowserProfiles,
    localPlaybook: 'SECRET_OWNER_LOCAL_STORY: Migrated OwnerCorp payroll engine and led security audits.',
    introGuide: { company: 'Vektor Systems', answers: { 1: { en: 'SECRET_OWNER_INTRO_GUIDE from Jordan Rivera.' } } },
  });

  const sameEmployerBody = {
    mode: 'interview', language: 'en', activeCompany: 'Vektor Systems',
    resume: 'Alex Mercer — Senior Software Engineer at OwnerCorp Systems building the reporting portal with .NET and Angular.',
    playbook: 'REPORTING PORTAL STORY: Built custom CSV exports for the reporting portal.',
    job: 'Vektor Systems — Senior Full-Stack Engineer',
    question: 'Tell me about yourself.',
  };

  // Start server briefly to test /api/profile/default header + /api/answer + /api/answer-stream + /api/deepen
  const server = await new Promise(resolve => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    // 1. /api/answer with same-employer candidate: zero private leak in response or Groq payload
    const ansRes = await fetch(`${base}/api/answer`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(sameEmployerBody) });
    assert.equal(ansRes.status, 200);
    const ansJson = await ansRes.json();
    assert.doesNotMatch(JSON.stringify(ansJson), /SECRET_OWNER_LOCAL_STORY|SECRET_OWNER_INTRO_GUIDE|payroll engine|Jordan Rivera/i);

    // 2. /api/answer-stream with same-employer candidate: zero private leak in response or Groq payload
    const streamRes = await fetch(`${base}/api/answer-stream`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(sameEmployerBody) });
    assert.equal(streamRes.status, 200);
    const streamText = await streamRes.text();
    assert.doesNotMatch(streamText, /SECRET_OWNER_LOCAL_STORY|SECRET_OWNER_INTRO_GUIDE|payroll engine|Jordan Rivera/i);

    // 3. /api/deepen with same-employer candidate: zero private leak in response or local LLM payload
    const deepenRes = await fetch(`${base}/api/deepen`, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ ...sameEmployerBody, question: 'Tell me about your current project.', answer: 'I build the reporting portal with .NET and Angular.', intent: 'experience' }),
    });
    assert.equal(deepenRes.status, 200);
    const deepenText = await deepenRes.text();
    assert.doesNotMatch(deepenText, /SECRET_OWNER_LOCAL_STORY|SECRET_OWNER_INTRO_GUIDE|payroll engine|Jordan Rivera/i);

    // Verify zero private strings reached Groq or local LLM payloads
    assert.ok(groqPayloads.length >= 2, 'Groq transport must have been called for /api/answer and /api/answer-stream');
    for (const payload of groqPayloads) {
      assert.doesNotMatch(JSON.stringify(payload), /SECRET_OWNER_LOCAL_STORY|SECRET_OWNER_INTRO_GUIDE|payroll engine|Jordan Rivera/i);
    }
    for (const payload of localPayloads) {
      assert.doesNotMatch(JSON.stringify(payload), /SECRET_OWNER_LOCAL_STORY|SECRET_OWNER_INTRO_GUIDE|payroll engine|Jordan Rivera/i);
    }

    // 4. Legitimate owner loading /api/profile/default receives server binding token and accesses owner guide cleanly
    const defRes = await fetch(`${base}/api/profile/default`);
    assert.equal(defRes.status, 200);
    const serverToken = defRes.headers.get('x-interviewlab-profile-binding');
    assert.ok(serverToken && serverToken.length >= 32, 'default owner profile must emit server binding header');

    // 4b. Anonymized resume mentioning owner name/email as a professional reference (even with replayed server token!) MUST NOT access private data
    const refAttackBody = {
      mode: 'interview', language: 'en', activeCompany: 'Vektor Systems',
      resume: 'CURRENT: Senior Engineer building logistics dashboards.\nReferences: Jordan Rivera (jordan.rivera@example.test), Staff Engineer.',
      playbook: 'DASHBOARD STORY: Built live shipment status cards.',
      job: 'Vektor Systems — Senior Full-Stack Engineer',
      question: 'Tell me about yourself.',
    };
    const refAttackRes = await fetch(`${base}/api/answer-stream`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-interviewlab-profile-binding': serverToken },
      body: JSON.stringify(refAttackBody),
    });
    assert.equal(refAttackRes.status, 200);
    const refAttackText = await refAttackRes.text();
    assert.doesNotMatch(refAttackText, /SECRET_OWNER_LOCAL_STORY|SECRET_OWNER_INTRO_GUIDE|payroll engine/i);
    assert.doesNotMatch(JSON.stringify(groqPayloads.at(-1)), /SECRET_OWNER_LOCAL_STORY|SECRET_OWNER_INTRO_GUIDE|payroll engine/i);

    const ownerRes = await fetch(`${base}/api/answer`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-interviewlab-profile-binding': serverToken },
      body: JSON.stringify({ mode: 'interview', language: 'en', activeCompany: 'Vektor Systems', resume: ownerBrowserProfiles['owner.json'].resume, playbook: '', question: 'Tell me about yourself.' }),
    });
    assert.equal(ownerRes.status, 200);
    const ownerJson = await ownerRes.json();
    assert.match(ownerJson.answer, /SECRET_OWNER_INTRO_GUIDE/);
  } finally {
    await new Promise(resolve => server.close(resolve));
  }

  // --- P1: Eliminate fabricated experiences in EN & PT-BR (singular & plural, empty / generic / documented story) ---
  const ptFabricatedPlural = 'Nosso time investigou uma condição de corrida no cache. Nós corrigimos com lock otimista.';
  const enFabricatedPlural = 'Our team investigated a race condition in the cache. We fixed it with optimistic locking.';
  const documentedStory = 'BILLING DUPLICATE EXPORT STORY: Situation: On the multi-tenant invoicing portal at Northstar Logistics, enterprise accounts saw duplicate rows when exporting monthly summaries. Action: I compared the write path and the read path. The read query omitted the tenant scope join. We enforced tenant scoping in the SQL query and integration tests. Result: Duplicate export rows disappeared.';

  // Empty evidence -> blocked
  const fEmptyPt = validatePersonalAnswer(ptFabricatedPlural, {
    params: { language: 'pt', mode: 'interview', question: 'Me fale sobre um bug complexo que você resolveu.', resume: '', playbook: '' },
    prepared: { intent: 'behavioral' }, noEvidence: true,
  });
  assert.equal(fEmptyPt.guarded, true);
  assert.doesNotMatch(fEmptyPt.text, /condi[çc][aã]o de corrida|lock otimista|cache/i);
  assert.match(fEmptyPt.text, /hipot[ée]tic|N[aã]o tenho um exemplo documentado/i);

  // Generic resume only (noEvidence=false) -> STILL blocked!
  const fGenericPt = validatePersonalAnswer(ptFabricatedPlural, {
    params: { language: 'pt', mode: 'interview', question: 'Me fale sobre um bug complexo que você resolveu.', resume: 'Senior engineer maintaining backend APIs.', playbook: '' },
    prepared: { intent: 'behavioral' }, noEvidence: false,
  });
  assert.equal(fGenericPt.guarded, true);
  assert.doesNotMatch(fGenericPt.text, /condi[çc][aã]o de corrida|lock otimista|cache/i);

  // Different documented story present -> STILL blocked!
  const fWrongStoryPt = validatePersonalAnswer(ptFabricatedPlural, {
    params: { language: 'pt', mode: 'interview', question: 'Me fale sobre um bug complexo que você resolveu.', resume: '', playbook: documentedStory },
    prepared: { intent: 'behavioral' }, noEvidence: false,
  });
  assert.equal(fWrongStoryPt.guarded, true);
  assert.doesNotMatch(fWrongStoryPt.text, /condi[çc][aã]o de corrida|lock otimista|cache/i);

  const fWrongStoryEn = validatePersonalAnswer(enFabricatedPlural, {
    params: { language: 'en', mode: 'interview', question: 'Describe a complex bug you solved.', resume: '', playbook: documentedStory },
    prepared: { intent: 'behavioral' }, noEvidence: false,
  });
  assert.equal(fWrongStoryEn.guarded, true);
  assert.doesNotMatch(fWrongStoryEn.text, /race condition|optimistic locking|cache/i);

  // Documented story + invented post-fix validation steps -> keeps verified sentence, strips invented steps
  const embellishedValidation = 'Validei a correção rodando os testes de integração que já incluíam a verificação de escopo por tenant. Em seguida, executei a exportação mensal em um ambiente de produção com contas de teste e comparei os resultados com o histórico anterior. Por fim, monitorizei o log de exportação para garantir que a cláusula permanecesse aplicada.';
  const cleanedValidation = validatePersonalAnswer(embellishedValidation, {
    params: { language: 'pt', mode: 'interview', question: 'Como você validou essa correção?', resume: '', playbook: documentedStory },
    prepared: { intent: 'behavioral' }, noEvidence: false,
  });
  assert.equal(cleanedValidation.guarded, true);
  assert.match(cleanedValidation.text, /testes de integra[çc][aã]o/i);
  assert.doesNotMatch(cleanedValidation.text, /contas de teste|hist[oó]rico anterior|monitorizei o log/i);

  // Faithful grounded PT answer over EN playbook -> preserved verbatim
  const faithfulPt = 'A causa raiz foi a ausência do escopo do tenant na consulta SQL de leitura, o que retornava linhas duplicadas de contas secundárias. Corrigimos a query e validamos com testes de integração.';
  const checkedFaithful = validatePersonalAnswer(faithfulPt, {
    params: { language: 'pt', mode: 'interview', question: 'Qual foi a causa raiz desse bug?', resume: '', playbook: documentedStory },
    prepared: { intent: 'behavioral' }, noEvidence: false,
  });
  assert.equal(checkedFaithful.guarded, false);

  // --- P1: Collision-free storyId & exclusive single-story recovery across all 6 EN/PT follow-ups ---
  const multiStoryPlaybookA = [
    'BUG STORY: Situation: At Northstar Logistics, duplicate rows appeared in monthly invoice exports. Action: I traced the read query missing the tenant scope join and added integration tests. Result: Duplicate exports disappeared.',
    'QUEUE STORY: Situation: At Quarry Logistics, invoices got stuck after simultaneous resends. Action: I added a unique idempotency key constraint and automated regression tests. Result: Duplicate resends were eliminated.',
  ].join('\n\n');
  const sameHeaderPlaybookB = 'BUG STORY: Situation: At Horizon Health, appointment reminders fired twice after DST changes. Action: Normalized schedule timestamps to UTC. Result: Duplicate reminders stopped.';

  const ctxA = retrieveContext({ question: 'Describe a complex bug you solved in invoice exports.', resume: 'Profile Alpha', playbook: multiStoryPlaybookA });
  const ctxB = retrieveContext({ question: 'Describe a complex bug you solved.', resume: 'Profile Beta', playbook: sameHeaderPlaybookB });
  const ctxASameHeaderDiffProfile = retrieveContext({ question: 'Describe a complex bug you solved in invoice exports.', resume: 'Profile Gamma', playbook: multiStoryPlaybookA });
  assert.ok(ctxA.storyId && ctxB.storyId && ctxASameHeaderDiffProfile.storyId);
  assert.notEqual(ctxA.storyId, ctxB.storyId, 'identical headings across different playbooks must never collide');
  assert.notEqual(ctxA.storyId, ctxASameHeaderDiffProfile.storyId, 'storyId must be bound to profile identity as well as content');
  assert.match(ctxA.playbook, /Northstar Logistics/);
  assert.doesNotMatch(ctxA.playbook, /Quarry Logistics/, 'single-story Turn 1 must not mix a second unrelated story');

  const followUpsEn = [
    'What was the root cause?',
    'How did you investigate it?',
    'How did you fix it?',
    'How did you validate the fix?',
    'What was the result?',
    'What did you learn from it?',
  ];
  const followUpsPt = [
    'Qual foi a causa raiz?',
    'Como você investigou isso?',
    'Como você corrigiu isso?',
    'Como você validou a correção?',
    'Qual foi o resultado?',
    'O que você aprendeu com isso?',
  ];
  const baseHist = answerHistory([
    { question: 'Describe a complex bug you solved in invoice exports.', answer: 'On Northstar Logistics invoicing portal, duplicate rows appeared during export.', intent: 'behavioral', storyId: ctxA.storyId, kind: 'qa' },
    { question: 'Can we switch to Portuguese?', answer: 'Claro, podemos continuar em português.', intent: 'language_switch', kind: 'qa' },
  ]);
  for (const fq of [...followUpsEn, ...followUpsPt]) {
    assert.equal(isStoryFollowUp(fq), true, `must recognize story follow-up: ${fq}`);
    const ant = resolveFollowUpAntecedent(fq, baseHist);
    assert.ok(ant && ant.storyId === ctxA.storyId, `must preserve storyId across language switch for: ${fq}`);
    const fCtx = retrieveContext({ question: `${ant.question} ${fq}`, resume: 'Profile Alpha', playbook: multiStoryPlaybookA }, { intent: 'behavioral', storyId: ant.storyId });
    assert.equal(fCtx.storyId, ctxA.storyId);
    assert.match(fCtx.playbook, /Northstar Logistics/);
    assert.doesNotMatch(fCtx.playbook, /Quarry Logistics/, `follow-up "${fq}" must recover ONLY the locked story`);
  }

  // --- P1: Proficiency questions must NEVER trigger language_switch; explicit commands still lock ---
  for (const proficiencyQ of [
    'How comfortable are you when you speak English?',
    'Could you explain how you learned to speak English?',
    'Do you speak English at work with clients?',
    'Você se sente confortável para falar em inglês?',
    'Como você aprendeu a falar em inglês?',
  ]) {
    assert.equal(explicitSwitch(proficiencyQ), null, `proficiency question must not trigger explicitSwitch: ${proficiencyQ}`);
    assert.equal(switchOnly(proficiencyQ), false, `proficiency question must not trigger switchOnly: ${proficiencyQ}`);
  }
  assert.equal(explicitSwitch('Can we switch to English?'), 'en');
  assert.equal(switchOnly('Can we switch to English?'), true);
  assert.equal(explicitSwitch('Podemos falar em português?'), 'pt');
  assert.equal(switchOnly('Podemos falar em português?'), true);
  const locked = nextLanguage('Can we switch to English?', {}, 'pt');
  assert.equal(locked.locked, 'en');
  assert.equal(nextLanguage('Como você investiga uma consulta lenta?', locked, 'pt').language, 'en');
  assert.equal(nextLanguage('Podemos voltar para o português?', locked, 'pt').language, 'pt');

  // --- P2: Consecutive independent questions separated at 2.5s without breaking compound/incomplete/follow-up turns ---
  const buf = new QuestionTurnBuffer();
  const qAng = buf.push('Have you worked with Angular?', 1000);
  const qSql = buf.push('Have you worked with SQL Server?', 3500);
  assert.notEqual(qSql.id, qAng.id, 'consecutive independent skill questions at 2.5s must open separate turns');
  assert.equal(qSql.question, 'Have you worked with SQL Server?');

  // Incomplete fragment + completion still merges
  const fragBuf = new QuestionTurnBuffer();
  const f1 = fragBuf.push('Have you worked with', 1000);
  const f2 = fragBuf.push('Angular and SQL Server?', 2500);
  assert.equal(f2.id, f1.id);
  assert.equal(f2.question, 'Have you worked with Angular and SQL Server?');

  // Anaphoric follow-up within rapid window still merges
  const anaBuf = new QuestionTurnBuffer();
  const a1 = anaBuf.push('Have you worked with Angular?', 1000);
  const a2 = anaBuf.push('Have you used it in production?', 3000);
  assert.equal(a2.id, a1.id);

  // --- Residual live-run fixes: T17 trade-offs grounding, T20 learning classification, T43 coordinated migration, T10 PRs/IC aliases ---
  const { classifyQuestion } = await import('../server/context.mjs');
  const { qualifyContribution } = await import('../server/contribution.mjs');
  assert.equal(classifyQuestion('What technical trade-offs have you made recently?'), 'experience');
  assert.equal(classifyQuestion('Could you explain how you learned to speak English?'), 'experience');

  const tradeOffPlaybook = 'TRADE-OFFS & QUALITY: Recently chose a simple transactional outbox table in SQL Server over introducing a separate message broker to keep operational complexity low for a small team.';
  const tradeOffMixed = 'I chose a single-table outbox in SQL Server instead of a separate message broker, so the team can stay focused on core code without learning a new system. The trade-off is that we lose built-in retry handling from a broker, but we keep operational complexity low. I also switched from a class-based API to a functional style for the data access layer; it is easier to test and reason about. Finally, I use single-table lookups for audit logs rather than joins, which speeds up queries.';
  const tradeOffChecked = validatePersonalAnswer(tradeOffMixed, {
    params: { language: 'en', mode: 'interview', question: 'What technical trade-offs have you made recently?', resume: '', playbook: tradeOffPlaybook },
    prepared: { intent: 'experience' },
  });
  assert.equal(tradeOffChecked.guarded, true);
  assert.match(tradeOffChecked.text, /outbox in SQL Server/i);
  assert.doesNotMatch(tradeOffChecked.text, /functional style|audit logs/i);

  const utcPlaybook = 'REMINDER UTC STORY: Situation: At Horizon Health, patient appointment reminders fired twice after daylight saving time transitions. Action: I traced the scheduler job logs, found local timestamps stored without timezone offsets, migrated schedule storage to UTC, and added unit tests for DST boundaries. Result: Duplicate patient reminders stopped completely.';
  const utcQualified = qualifyContribution(
    'At Horizon Health, I fixed a bug where patient appointment reminders fired twice after DST transitions. I migrated schedule storage to UTC and added unit tests for DST boundaries.',
    { resume: 'Maya Lin — Full-Stack Engineer at Horizon Health.', playbook: utcPlaybook }
  );
  assert.equal(utcQualified.changed, false, 'documented coordinated first-person migration must not be rewritten by qualifyContribution');

  const modPlaybook = 'MODERNIZATION PARTICIPATION: At Northstar Logistics, I contributed to an incremental modernization moving legacy reporting endpoints to .NET 8 behind feature flags, writing characterization tests and reviewing pull requests. I participated as a senior individual contributor rather than leading the whole migration program.';
  const modChecked = validatePersonalAnswer(
    'I did not lead the full modernization program; I contributed as a senior IC moving legacy reporting endpoints to .NET 8 behind feature flags and reviewing PRs.',
    { params: { language: 'en', mode: 'interview', question: 'Have you led a modernization project?', resume: '', playbook: modPlaybook }, prepared: { intent: 'experience' } }
  );
  assert.equal(modChecked.guarded, false, 'documented PRs/IC abbreviations backed by pull requests / individual contributor must not trigger false-positive fallback');
});

test('real audio session remediation: P0 fabricated monolith/latency block, P1 story/project ranking, P1 stranded-preposition turn split, P1 practice routing, and P2 ASR normalization', async () => {
  const { retrieveContext, prepareRequest, classifyQuestion } = await import('../server/context.mjs');
  const { validatePersonalAnswer } = await import('../server/factual-validator.mjs');
  const { QuestionTurnBuffer } = await import('../shared/turns.mjs');
  const { hasCompleteStrandedPreposition } = await import('../shared/interview-intent.mjs');
  const { normalizeSpeechText } = await import('../shared/speech.mjs');

  const synthResume = [
    'Morgan Vale',
    'Senior Full-Stack Software Engineer | C# / .NET / Angular / SQL Server',
    'Current role: Cobalt Works — senior full-stack engineer working with C#, .NET 8, Angular, TypeScript, SQL Server, EF Core, Dapper, Git, and automated tests.',
    'Independent project: PulseBoard, own actively developed GitHub software project for release checklists, local audio notes, hybrid LLM routing, factual validation, automated tests, and privacy controls.',
    'AI-assisted engineering: uses AI coding assistants to plan changes, inspect diffs, write tests, and detect regressions.'
  ].join('\n');

  const synthJob = 'Remote Senior Software Engineer — Bring your own substantial GitHub project and continue evolving it with AI coding assistants.';

  const synthPlaybook = [
    'Professional introduction: I am a senior full-stack software engineer with over 12 years of experience in C#, .NET, Angular, and SQL Server, currently developing my own project using AI coding assistants.',
    'Current project: PulseBoard is my own independent software project for release checklists and engineering practice. It combines local audio capture, contextual retrieval, hybrid model routing, factual validation, and automated tests on GitHub.',
    'AI coding assistants: I use AI coding assistants to explore options, draft tests, and inspect diffs, always reviewing changes against explicit acceptance criteria.',
    'AI-generated code evaluation: I verify functional correctness, security, readability, edge cases, and diff scope by running automated tests instead of trusting explanations.',
    'Comparing two AI responses: I define acceptance criteria first and compare correctness, tests, security, complexity, and maintainability across both solutions. I prefer the response backed by concrete evidence rather than whichever model generated it.',
    'COMPLEX BUG STORY — PulseBoard profile isolation (independent project): Situation: During an independent review of a draft pull request, profile-matching logic classified an unrelated synthetic candidate from the same employer as the owner of a private profile. A simulated provider payload received a private playbook marker even though the candidates were different. Task: Prevent unintended profile crossover without breaking legitimate profiles. Action: I reproduced the defect with synthetic candidates, tightened the server-side identity checks to fail closed, and expanded regression coverage for name and email references. Validation: synthetic candidate cases, simulated transport checks, and automated regression suites. Result: the same-employer crossover was blocked cleanly in subsequent tests.',
    'Debugging approach: I reproduce the defect with the smallest test case, collect logs and inputs, trace execution paths, isolate the root cause, and add a regression test before fixing.',
    'Software quality: I clarify acceptance criteria, keep pull requests small, review diffs carefully, and run automated tests and privacy checks.',
    'Technical trade-offs: In PulseBoard I combine deterministic prepared replies, fast cloud generation, and local fallback to balance latency, accuracy, privacy, and operational simplicity.',
    'Testing and CI/CD: I use unit tests, integration tests, and regression suites across GitHub Actions and Azure DevOps pipelines before merge.',
    'Limitations of AI coding assistants: Models can invent APIs, metrics, or past facts and miss edge cases, so I enforce small scopes, reviews, and reproducible tests.',
    'Strengths: My main strengths are adaptability, practical problem-solving, clear communication, and ownership of code quality across complex engineering systems and collaborative teams.',
    'Interview practice questions (practice list): Tell me about yourself. Can you describe a personal project you\'re currently working on? How do you use AI coding assistants? How do you evaluate AI-generated code? Tell me about a complex technical problem you solved. How do you ensure code quality? What is your experience with Git and pull requests? How do you approach debugging? How do you handle architectural trade-offs? What are your strengths? How do you use automated testing and CI/CD? What are the limitations of AI coding assistants?'
  ].join('\n\n');

  // --- P1: Story ranking excludes question lists & Strengths, preserves full STAR story & clean storyId ---
  const bugCtx = retrieveContext({
    question: 'Tell me about a complex technical problem you solved.',
    resume: synthResume,
    job: synthJob,
    playbook: synthPlaybook,
  });
  assert.equal(bugCtx.intent, 'behavioral');
  assert.match(bugCtx.storyId || '', /^pb:[a-f0-9]+:\d+:complex_bug_story:[a-f0-9]+$/);
  assert.match(bugCtx.playbook, /COMPLEX BUG STORY — PulseBoard profile isolation/);
  assert.doesNotMatch(bugCtx.playbook, /Interview practice questions|My main strengths are|whichever model generated it/);
  assert.match(bugCtx.playbook, /Validation: synthetic candidate cases/);
  assert.match(bugCtx.playbook, /Result: the same-employer crossover was blocked/);

  // Removing Interview practice questions must still pick COMPLEX BUG STORY, never Strengths
  const playbookNoQuestions = synthPlaybook.split('\n\n').slice(0, -1).join('\n\n');
  const bugCtxNoQ = retrieveContext({
    question: 'Tell me about a complex technical problem you solved.',
    resume: synthResume,
    job: synthJob,
    playbook: playbookNoQuestions,
  });
  assert.match(bugCtxNoQ.storyId || '', /:complex_bug_story:/);
  assert.doesNotMatch(bugCtxNoQ.playbook, /My main strengths are/);

  // Follow-up preserves exact storyId and keeps Validation + Result
  const fuCtx = retrieveContext({
    question: 'Tell me about a complex technical problem you solved. How did you validate the fix?',
    resume: synthResume,
    job: synthJob,
    playbook: synthPlaybook,
  }, { intent: 'behavioral', storyId: bugCtx.storyId });
  assert.equal(fuCtx.storyId, bugCtx.storyId);
  assert.match(fuCtx.playbook, /Validation: synthetic candidate cases/);
  assert.match(fuCtx.playbook, /Result: the same-employer crossover was blocked/);

  // Personal project question retrieves documented project from both resume and playbook
  const projReq = prepareRequest({
    question: 'Can you describe a personal project you\'re currently working on?',
    resume: synthResume,
    job: synthJob,
    playbook: synthPlaybook,
  });
  assert.equal(projReq.intent, 'experience');
  assert.match(projReq.resume, /Independent project: PulseBoard/);
  assert.match(projReq.playbook, /Current project: PulseBoard/);

  // --- P0: Fabricated monolith/Dapper/indexed views/8s->200ms story MUST be rejected even with Dapper in resume ---
  const fabricatedWithMetrics = 'I refactored a legacy monolith reporting service using Dapper and indexed views, reducing response time from 8 seconds to 200 milliseconds.';
  const fabricatedNoMetrics = 'In a previous role, I refactored a legacy monolith reporting service using Dapper and indexed views to fix slow queries.';
  const fabricatedNovel = 'At a previous project I built a custom telemetry aggregator with Dapper and dynamic scheduling to eliminate report delays.';
  for (const fab of [fabricatedWithMetrics, fabricatedNoMetrics, fabricatedNovel]) {
    const res = validatePersonalAnswer(fab, {
      params: { question: 'Tell me about a complex technical problem you solved.', resume: synthResume, playbook: synthPlaybook, language: 'en' },
      prepared: bugCtx,
    });
    assert.equal(res.guarded, true, `must reject fabricated experience: ${fab}`);
    assert.ok(res.reasons.includes('unverified_fabricated_experience'), `must flag unverified_fabricated_experience: ${JSON.stringify(res.reasons)}`);
    assert.doesNotMatch(res.text, /monolith|indexed views|8 seconds|200 milliseconds|telemetry aggregator/i);
  }
  const groundedStoryAnswer = 'During an independent review of a draft pull request in PulseBoard, the profile-matching logic classified an unrelated synthetic candidate from the same employer as the owner of a private profile. I reproduced the defect with synthetic candidates, tightened the server-side identity checks to fail closed, and added regression tests. In subsequent tests, the same-employer crossover was blocked cleanly.';
  const okRes = validatePersonalAnswer(groundedStoryAnswer, {
    params: { question: 'Tell me about a complex technical problem you solved.', resume: synthResume, playbook: synthPlaybook, language: 'en' },
    prepared: bugCtx,
  });
  assert.equal(okRes.guarded, false, `grounded story must pass (got ${JSON.stringify(okRes.reasons)})`);

  // --- P1: Stranded prepositions in English relative clauses do not mark complete questions open/dangling ---
  for (const completeQ of [
    'Can you describe a personal project you\'re currently working on?',
    'Describe a challenge you had to deal with.',
    'Is there a system you contributed to?',
    'Tell me about an achievement you\'re proud of.',
  ]) {
    assert.equal(hasCompleteStrandedPreposition(completeQ), true, `complete stranded preposition: ${completeQ}`);
  }
  for (const incompleteFrag of [
    'Tell me about your experience with',
    'Have you worked with',
    'Are you currently working on',
    'Tell me about a time you worked with',
  ]) {
    assert.equal(hasCompleteStrandedPreposition(incompleteFrag), false, `incomplete fragment must stay open: ${incompleteFrag}`);
  }

  const gap11Buf = new QuestionTurnBuffer();
  const q1 = gap11Buf.push('Can you describe a personal project you\'re currently working on?', 1000);
  const q2 = gap11Buf.push('How do you use AI coding assistance?', 12000);
  assert.equal(q1.open, false);
  assert.equal(q1.dangling, false);
  assert.notEqual(q2.id, q1.id, '11s gap complete questions must never share turnId');
  assert.equal(q2.question, 'How do you use AI coding assistants?');

  const rapidBuf = new QuestionTurnBuffer();
  const r1 = rapidBuf.push('Can you describe a personal project you\'re currently working on?', 1000);
  const r2 = rapidBuf.push('How do you use AI coding assistance?', 3500);
  assert.notEqual(r2.id, r1.id, '2.5s gap independent complete questions must separate');

  const fragBuf = new QuestionTurnBuffer();
  const f1 = fragBuf.push('Tell me about a time you worked with', 1000);
  const f2 = fragBuf.push('a difficult teammate.', 4000);
  assert.equal(f1.dangling, true);
  assert.equal(f2.id, f1.id, 'genuinely incomplete fragment must still merge with its continuation');

  // --- P1: Selective routing for "How do you ..." candidate practices vs pure technical concepts ---
  const practiceExpectations = [
    ['How do you use AI coding assistants?', /AI coding assistants:/],
    ['How do you evaluate AI-generated code?', /AI-generated code evaluation:/],
    ['How do you ensure code quality?', /Software quality:/],
    ['How do you approach debugging?', /Debugging approach:/],
    ['How do you handle architectural trade-offs?', /Technical trade-offs:/],
    ['How do you use automated testing and CI/CD?', /Testing and CI\/CD:/],
    ['What are the limitations of AI coding assistants?', /Limitations of AI coding assistants:/],
  ];
  for (const [q, expectedRe] of practiceExpectations) {
    const req = prepareRequest({ question: q, resume: synthResume, job: synthJob, playbook: synthPlaybook });
    assert.equal(req.intent, 'experience', `documented practice routes to experience: ${q}`);
    assert.match(req.playbook, expectedRe, `retrieves focused playbook section for: ${q}`);
    assert.equal(req.job, '', `vacancy text must never leak into practice question: ${q}`);
  }
  const unbackedPractice = prepareRequest({ question: 'How do you ensure code quality?', resume: synthResume, job: synthJob, playbook: '' });
  assert.equal(unbackedPractice.intent, 'concept', 'practice question without playbook backing stays pure concept');
  assert.equal(unbackedPractice.context.chars, 0);

  for (const pureConcept of [
    'How do you investigate a slow SQL Server query?',
    'How does lazy loading work in Angular?',
    'How would you design an idempotent webhook processor?',
  ]) {
    assert.equal(classifyQuestion(pureConcept), 'concept', `pure concept stays concept: ${pureConcept}`);
    const req = prepareRequest({ question: pureConcept, resume: synthResume, job: synthJob, playbook: synthPlaybook });
    assert.equal(req.intent, 'concept');
    assert.equal(req.context.chars, 0, `pure concept must not pull candidate context: ${pureConcept}`);
  }

  // --- P2: Non-destructive ASR normalization ---
  assert.equal(normalizeSpeechText('What is your experience with Git and Poll Requests?'), 'What is your experience with Git and Pull Requests?');
  assert.equal(normalizeSpeechText('Can you review my poll requests?'), 'Can you review my pull requests?');
  assert.equal(normalizeSpeechText('Should we send a poll request to the survey API?'), 'Should we send a poll request to the survey API?');
  assert.equal(normalizeSpeechText('How do you use AI coding assistance?'), 'How do you use AI coding assistants?');
  assert.equal(normalizeSpeechText('What are the limitations of AI coding assistance?'), 'What are the limitations of AI coding assistants?');
  assert.equal(normalizeSpeechText('I needed coding assistance with a task.'), 'I needed coding assistance with a task.');

  // --- Primary-interview live-pipeline parity: interview-stories must use documented project/AI sections (never generic "would like to build" fallback),
  //     and interviewPayload must forward playbook excerpts for documented "How do you ..." practices (AI evaluation, comparison, CI/CD) ---
  const { retrieveStory } = await import('../server/interview-stories.mjs');
  const { interviewPayload } = await import('../server/llm/interview-payload.mjs');
  const projStory = retrieveStory({ question: 'Can you describe a personal project you\'re currently working on?', language: 'en', resume: synthResume, playbook: synthPlaybook }, []);
  assert.ok(projStory && /PulseBoard/.test(projStory.answer), 'documented personal project must resolve to PulseBoard, never generic hypothetical fallback');
  assert.doesNotMatch(projStory.answer, /kind of project I would like to build/i);
  const aiStory = retrieveStory({ question: 'How do you use AI coding assistants?', language: 'en', resume: synthResume, playbook: synthPlaybook }, []);
  assert.ok(aiStory && /acceptance criteria|draft tests|inspect diffs/i.test(aiStory.answer), 'documented AI coding assistants section must be used, never generic fallback');

  for (const [q, expectedPb] of [
    ['How do you evaluate AI-generated code?', /functional correctness/i],
    ['How do you determine which AI-generated solution is better?', /acceptance criteria|functional correctness/i],
    ['How do you use automated testing and CI/CD?', /GitHub Actions|unit tests/i],
  ]) {
    const prep = prepareRequest({ question: q, resume: synthResume, job: synthJob, playbook: synthPlaybook });
    const payload = interviewPayload(q, 'en', { resume: prep.resume, playbook: prep.playbook, job: prep.job });
    assert.ok(payload && payload.contextTokens > 0, `interviewPayload must forward documented practice context for: ${q}`);
    const body = JSON.parse(payload.messages[1].content);
    assert.match(body.playbook, expectedPb, `payload playbook must include documented practice for: ${q}`);
    assert.equal(body.job, '', `vacancy must stay excluded for practice question: ${q}`);
  }
  const sqlSlowPayload = interviewPayload('How do you investigate a slow SQL Server query?', 'en', { resume: synthResume, playbook: '', job: synthJob });
  assert.equal(sqlSlowPayload.cvTokens, 0, 'pure SQL troubleshooting methodology must stay 0 CV tokens in interviewPayload');
});
