import './support/force-generic.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import {validatePersonalAnswer} from '../server/factual-validator.mjs';
import {retrieveStory} from '../server/interview-stories.mjs';
import {normalizeInterviewQuestion} from '../shared/interview-normalize.mjs';
import {interviewPayload} from '../server/llm/interview-payload.mjs';
import {profileSections} from '../server/interview-profile.mjs';
const resume='CURRENT: I work with Angular 22 and .NET 10. My colleagues led the .NET 10 and Angular 22 upgrades.\nLEGACY MODERNIZATION: '+ 'Legacy enterprise maintenance. '.repeat(35)+'\nCHANGE CONTROL & RELIABILITY: Use safe rollback. \nHONEST BOUNDARIES: No confirmed WinForms work.';
const params={language:'en',mode:'interview',question:'Tell me about yourself.',resume,playbook:''};
test('leadership, ownership and design require action-specific first-person evidence',()=>{
  const prepared={intent:'intro'};
  for(const claim of ["I've led migrations from .NET Framework to .NET 10 and upgraded Angular from 11 to 22.",'I owned the migration.','I designed the upgrade.','I contributed and led the rollout.','Eu liderei a migração.']){
    const out=validatePersonalAnswer(claim,{params:{...params,job:claim},prepared:{...prepared,preparedAnswer:claim}});
    assert.ok(out.guarded,out.text);
    assert.doesNotMatch(out.text,/I(?:'ve)? (?:led|owned|designed)|and led|liderei|11 to 22/i);
  }
  const answer='I designed the task workflow.';
  assert.equal(validatePersonalAnswer(answer,{params:{...params,playbook:answer},prepared}).text,answer);
  assert.match(validatePersonalAnswer('I owned the task workflow.',{params:{...params,playbook:'I worked on the task workflow.'},prepared}).text,/worked on the task workflow/);
});
test('ASR repairs remain scoped and idempotent',()=>{
  const q="A trick bug where you didn't know what first weather the problem was it wasn't the front and back and or even if the database?";
  const clean=normalizeInterviewQuestion(q);
  assert.match(clean,/tricky bug.*at first whether.*front-end, back-end, or database/);
  assert.equal(normalizeInterviewQuestion(clean),clean);
  assert.match(normalizeInterviewQuestion('Take me through this fullest sequel star procedure.'),/slowest SQL stored procedure/);
  assert.equal(normalizeInterviewQuestion('What is the weather today?'),'What is the weather today?');
});
test('all three bounded profile sections survive filtering for technical questions',()=>{
  for(const question of ['How would you modernize a legacy system?', 'What causes a production outage?', 'How do you avoid duplicate jobs?']){
    const sections=profileSections({...params,question},{resume:''});
    const payload=interviewPayload(question,'en',{sections});
    assert.deepEqual(payload.cvSections.sort(),['boundaries','modernization','reliability']);
    assert.ok(payload.cvTokens>0 && payload.cvTokens<=190);
  }
});
test('profile supports EN and PT overrides and non-fabricated fallbacks',()=>{
  for(const [question,language,field,answer] of [
    ['Which AI tools are you using?','en','AI tools EN','I use an editor assistant.'],
    ['What personal projects have you built?','en','Personal projects EN','I built a local app.'],
    ['Que ferramentas de IA você usa?','pt','Ferramentas de IA PT','Uso um assistente.'],
    ['Quais projetos pessoais você fez?','pt','Projetos pessoais PT','Criei um aplicativo.']
  ]) {
    const ctx={question,language,resume:field+': '+answer};
    assert.equal(retrieveStory(ctx).answer,answer);
    assert.doesNotMatch(retrieveStory({...ctx,resume:''}).answer,/documented|didn yet|only share|could not verify/);
  }
});
test('relevant confirmed examples outrank an empty answer',()=>{
  for(const [question,key] of [['Tell me about a tricky bug across layers','cross_layer_defect'],['What was the slowest SQL stored procedure you had to fix?','background_job'],['Tell me about a mistake you made','mistake_story'],['Tell me about your experience with modernization','modernization'],['What did you do in your first few weeks to be productive?','independent_work']]){
    const story=retrieveStory({...params,question,playbook:'Practice '+key+': I checked the logs.'});
    assert.match(story.answer,/I checked the logs/);
  }
});
test('unverified invented candidate names are omitted in EN and PT while verified names are preserved',()=>{
  const unnamedResume='CURRENT: Senior software engineer working with .NET 10, Angular 22, and SQL Server.';
  for (const [language, input, expected] of [
    ['pt', 'Meu nome é João, e atualmente trabalho como engenheiro de software com .NET e Angular.', 'Atualmente trabalho como engenheiro de software com .NET e Angular.'],
    ['pt', 'Olá, eu sou o Carlos, engenheiro de software trabalhando com .NET.', 'Sou engenheiro de software trabalhando com .NET.'],
    ['pt', 'Oi, me chamo Maria Silva. Trabalho com Angular e SQL Server.', 'Trabalho com Angular e SQL Server.'],
    ['en', 'Hi, my name is John, and I work with .NET and Angular.', 'I work with .NET and Angular.'],
    ['en', "Hi, I'm Alex, a senior software engineer working with .NET.", "I'm a senior software engineer working with .NET."],
  ]) {
    const out = validatePersonalAnswer(input, { params: { ...params, language, resume: unnamedResume }, prepared: { intent: 'intro' } });
    assert.equal(out.guarded, true, input);
    assert.ok(out.reasons.includes('unsupported_candidate_name'), JSON.stringify(out));
    assert.equal(out.text, expected);
  }
  // Verified name present in resume is preserved verbatim
  const namedResume = 'Jordan Rivera — Senior software engineer working with .NET and Angular.';
  const verified = 'My name is Jordan Rivera, and I work with .NET and Angular.';
  const kept = validatePersonalAnswer(verified, { params: { ...params, language: 'en', resume: namedResume }, prepared: { intent: 'intro' } });
  assert.equal(kept.guarded, false);
  assert.equal(kept.text, verified);
  // Role descriptions without a person name are never falsely stripped
  const roleOnly = 'Eu sou engenheiro de software trabalhando com .NET e Angular.';
  const keptRole = validatePersonalAnswer(roleOnly, { params: { ...params, language: 'pt', resume: unnamedResume }, prepared: { intent: 'intro' } });
  assert.equal(keptRole.guarded, false);
  assert.equal(keptRole.text, roleOnly);
});

test('role motivation and learning interest are not confused with unverified experience while strict boundaries hold', async () => {
  const { validateConceptualAnswer } = await import('../server/factual-validator.mjs');
  const boundaryResume = 'Profile: Senior .NET and Angular engineer.\nHonest boundaries: No hands-on production experience with WinForms, SFTP, or Rust.';
  const roleQ = 'Why are you interested in this role?';
  // 1. Expressing interest in a role that involves WinForms / learning opportunity is preserved intact
  const validInterest = 'I am interested in this role because it focuses on .NET modernization, and I am open to learning WinForms as part of supporting legacy workflows.';
  const outInterest = validatePersonalAnswer(validInterest, { params: { language: 'en', mode: 'interview', question: roleQ, resume: boundaryResume, playbook: '' }, prepared: { intent: 'motivation' } });
  assert.equal(outInterest.guarded, false, JSON.stringify(outInterest));
  assert.equal(outInterest.text, validInterest);
  // 2. Mixed motivation answer: strips false production claim while preserving verified motivation sentence
  const mixedMotivation = 'I enjoy incremental .NET modernization and keeping production APIs reliable. I built WinForms desktop apps in production.';
  const outMixed = validatePersonalAnswer(mixedMotivation, { params: { language: 'en', mode: 'interview', question: roleQ, resume: boundaryResume, playbook: '' }, prepared: { intent: 'motivation' } });
  assert.equal(outMixed.guarded, true);
  assert.match(outMixed.text, /incremental \.NET modernization/);
  assert.doesNotMatch(outMixed.text, /WinForms/i);
  // 3. Direct experience question on unverified boundary tech still refuses strictly
  const directClaim = 'I used WinForms in production to build desktop apps.';
  const outDirect = validatePersonalAnswer(directClaim, { params: { language: 'en', mode: 'interview', question: 'Have you used WinForms in production?', resume: boundaryResume, playbook: '' }, prepared: { intent: 'experience' } });
  assert.equal(outDirect.guarded, true);
  assert.match(outDirect.text, /don't have hands-on production experience with WinForms/i);
  // 4. Conceptual technical-error replacements reset prior contradictory sentences cleanly (guards, signals, SQL Key Lookup)
  const badGuards = validateConceptualAnswer(
    'Route guards in Angular are services that decide whether a route can be activated. CanLoad is preferred.',
    { params: { question: 'What are route guards in Angular?', language: 'en' } }
  );
  assert.equal(badGuards.guarded, true);
  assert.doesNotMatch(badGuards.text, /guards in Angular are services|CanLoad/i);
  assert.match(badGuards.text, /Angular route guards control navigation/);
  const badSignals = validateConceptualAnswer(
    'Angular signals hold reactive state. They require you to manage subscriptions explicitly.',
    { params: { question: 'What are Angular signals?', language: 'en' } }
  );
  assert.equal(badSignals.guarded, true);
  assert.doesNotMatch(badSignals.text, /manage subscriptions explicitly/i);
  assert.match(badSignals.text, /tracks which components read a signal/i);
  const badKeyLookup = validateConceptualAnswer(
    'O plano mostra um gargalo. Um key lookup ocorre quando o otimizador precisa buscar o valor de uma coluna que está em outra tabela.',
    { params: { question: 'E se o plano de execução mostrar um key lookup?', language: 'pt' } }
  );
  assert.equal(badKeyLookup.guarded, true);
  assert.doesNotMatch(badKeyLookup.text, /outra tabela/i);
  assert.match(badKeyLookup.text, /própria tabela.*INCLUDE/i);
});

test('indirect migration and leadership attribution is guarded generically in EN and PT-BR while preserving legitimate participation', async () => {
  const { isUnsafeConceptualSentence } = await import('../server/factual-validator.mjs');
  const { qualifyContribution } = await import('../server/contribution.mjs');

  const peerEnResume = 'CURRENT: I work with .NET 10 and Angular 22. My colleagues led the .NET 10 and Angular 22 upgrades.';
  const peerGenericResume = 'CURRENT: I work with Java 21 and PostgreSQL 16. My colleagues led the Java 21 and PostgreSQL 16 upgrades.';
  const peerPtResume = 'ATUAL: Trabalho com Java 21 e PostgreSQL 16. Meus colegas lideraram a atualização para Java 21 e PostgreSQL 16.';
  const plainEnResume = 'CURRENT: I maintain backend APIs in Python and PostgreSQL.';
  const plainPtResume = 'ATUAL: Mantenho APIs backend em Python e PostgreSQL.';

  // 1. Indirect EN claims with peer-led migration reframe to colleague attribution (technology-agnostic)
  for (const [candidateResume, claim] of [
    [peerEnResume, 'My experience upgrading to .NET 10 and Angular 22 shows I can help modernize legacy systems.'],
    [peerGenericResume, 'My experience migrating legacy services to Java 21 prepares me for this role.'],
    [peerGenericResume, 'My background leading the PostgreSQL 16 migration helps me reduce deployment risk.'],
    [peerGenericResume, 'I have hands-on experience upgrading to Java 21.'],
    [peerGenericResume, 'Having upgraded the core platform to Java 21, I know how to plan safe rollbacks.'],
    [peerGenericResume, 'I was responsible for the PostgreSQL 16 migration.'],
    [peerGenericResume, 'My experience with the PostgreSQL 16 upgrade shows I can lead complex changes.'],
  ]) {
    const out = validatePersonalAnswer(claim, {
      params: { language: 'en', mode: 'interview', question: 'Tell me about your modernization experience.', resume: candidateResume, playbook: '' },
      prepared: { intent: 'modernization' },
    });
    assert.equal(out.guarded, true, claim);
    assert.match(out.text, /My colleagues led the upgrades\. I worked on the application with the team\./, claim);
  }

  // 2. Indirect EN claims without peer-led note reframe cleanly without inventing execution
  for (const claim of [
    'My experience upgrading legacy services to Python 3.12 prepares me for this role.',
    'My leadership of the migration ensured smooth delivery.',
    'I have experience leading platform migrations.',
  ]) {
    const out = validatePersonalAnswer(claim, {
      params: { language: 'en', mode: 'interview', question: 'Tell me about your background.', resume: plainEnResume, playbook: '' },
      prepared: { intent: 'intro' },
    });
    assert.equal(out.guarded, true, claim);
    assert.doesNotMatch(out.text, /experience (?:upgrading|leading)|leadership of the migration/i, claim);
  }

  // 3. Indirect PT-BR claims reframe cleanly (both peer-led and plain resumes, technology-agnostic)
  for (const claim of [
    'Minha experiência atualizando para Java 21 e PostgreSQL 16 mostra que posso ajudar a modernizar sistemas legados.',
    'Minha experiência migrando o banco para PostgreSQL 16 mostra que posso conduzir a modernização.',
    'Minha experiência na migração para Java 21 trouxe mais estabilidade.',
    'Tenho experiência prática migrando bancos para PostgreSQL 16.',
    'Fui responsável pela migração para Java 21.',
    'Ao liderar a migração para Java 21, priorizei validação incremental.',
  ]) {
    const out = validatePersonalAnswer(claim, {
      params: { language: 'pt', mode: 'interview', question: 'Fale sobre sua experiência com modernização.', resume: peerPtResume, playbook: '' },
      prepared: { intent: 'modernization' },
    });
    assert.equal(out.guarded, true, claim);
    assert.match(out.text, /Meus colegas lideraram as atualizações\. Eu trabalhei na aplicação com a equipe\./, claim);
  }

  const plainPtOut = validatePersonalAnswer(
    'Minha experiência migrando APIs para Python 3.12 me preparou para liderar projetos.',
    { params: { language: 'pt', mode: 'interview', question: 'Fale sobre você.', resume: plainPtResume, playbook: '' }, prepared: { intent: 'intro' } }
  );
  assert.equal(plainPtOut.guarded, true);
  assert.match(plainPtOut.text, /Posso explicar como eu abordaria esse trabalho/);

  // 4. Legitimate participation, honest negation, and learning interest are preserved verbatim in EN & PT-BR
  for (const [language, candidateResume, valid] of [
    ['en', peerEnResume, 'My colleagues led the upgrades. I worked on the application with the team.'],
    ['en', peerEnResume, 'I worked on the application while my colleagues led the upgrades.'],
    ['en', peerGenericResume, 'I helped the team work on the application during the Java 21 migration.'],
    ['en', peerGenericResume, 'I participated in the modernization by keeping existing endpoints stable.'],
    ['en', peerEnResume, 'My experience working on the application during the upgrades taught me how to keep production stable.'],
    ['en', peerEnResume, 'My experience with modernization comes from maintaining legacy enterprise applications.'],
    ['en', peerGenericResume, 'My experience with the upgrade was supporting the team on API bug fixes.'],
    ['en', plainEnResume, "I don't have experience leading a full platform migration yet."],
    ['en', plainEnResume, 'I would like to gain experience leading a modernization initiative.'],
    ['pt', peerPtResume, 'Meus colegas lideraram as atualizações. Eu trabalhei na aplicação com a equipe.'],
    ['pt', peerPtResume, 'Trabalhei na aplicação enquanto meus colegas lideraram a atualização.'],
    ['pt', peerPtResume, 'Participei da modernização mantendo os endpoints existentes estáveis.'],
    ['pt', peerPtResume, 'Apoiei o time durante a atualização corrigindo regressões e escrevendo testes.'],
    ['pt', peerPtResume, 'Minha experiência trabalhando na aplicação durante a migração me ensinou a manter a produção estável.'],
    ['pt', peerPtResume, 'Minha experiência com modernização vem da manutenção de sistemas legados.'],
    ['pt', peerPtResume, 'Minha experiência na migração foi apoiando o time com testes de regressão.'],
    ['pt', plainPtResume, 'Ainda não tenho experiência liderando uma migração completa de plataforma.'],
    ['pt', plainPtResume, 'Gostaria de ganhar experiência conduzindo uma iniciativa de modernização.'],
  ]) {
    const out = qualifyContribution(valid, { language, resume: candidateResume, playbook: '' });
    assert.equal(out.changed, false, `false positive on: ${valid}`);
    assert.equal(out.text, valid);
  }

  // 5. Verified first-person execution is preserved (including indirect phrasing and mixed peer/self resume)
  const mixedResume = 'CURRENT: My colleagues led the Java 21 upgrade. I migrated the reporting module to PostgreSQL 16.';
  const verifiedIndirectEn = 'My experience migrating the reporting module to PostgreSQL 16 helps me plan safe rollbacks.';
  assert.equal(qualifyContribution(verifiedIndirectEn, { language: 'en', resume: mixedResume, playbook: '' }).changed, false);
  const unverifiedPeerEn = 'My experience upgrading to Java 21 helps me plan safe rollbacks.';
  assert.equal(qualifyContribution(unverifiedPeerEn, { language: 'en', resume: mixedResume, playbook: '' }).changed, true);

  const verifiedPtResume = 'ATUAL: Eu liderei a migração do módulo de relatórios para PostgreSQL 16.';
  const verifiedIndirectPt = 'Minha experiência liderando a migração do módulo de relatórios para PostgreSQL 16 me ensinou a validar contratos.';
  assert.equal(qualifyContribution(verifiedIndirectPt, { language: 'pt', resume: verifiedPtResume, playbook: '' }).changed, false);

  // 6. Conceptual guard also rejects indirect unverified migration attribution while keeping generic advice safe
  const badConcept = isUnsafeConceptualSentence(
    'My experience upgrading to .NET 10 taught me to isolate modules first.',
    { params: { language: 'en', question: 'How do you modernize a legacy system?', resume: peerEnResume, playbook: '' } }
  );
  assert.equal(badConcept.unsafe, true);
  assert.equal(badConcept.reason, 'unsupported_contribution');

  const safeConcept = isUnsafeConceptualSentence(
    'Upgrading a legacy system safely requires incremental rollouts and regression tests.',
    { params: { language: 'en', question: 'How do you modernize a legacy system?', resume: peerEnResume, playbook: '' } }
  );
  assert.equal(safeConcept.unsafe, false);
});

test('manual rehearsal remediations: leadership focus, closing isolation, spoken prose without code blocks, PT methodology vs experience, and language_switch confidence', async () => {
  const { classifyQuestion, retrieveContext } = await import('../server/context.mjs');
  const { isTechnicalApproach } = await import('../server/technical-intent.mjs');
  const { leadershipQuestion, profileQuestion } = await import('../server/interview-profile.mjs');
  const { validateConceptualAnswer, createConceptualStreamGuard } = await import('../server/factual-validator.mjs');
  const { createApp } = await import('../server/app.mjs');

  // 1. Leadership modernization question strips closing-question playbook bleed (on-call), excludes reliability drift, and prioritizes peer-led boundary
  const synthResume = [
    'CURRENT: Full-stack engineer working on an enterprise scheduling platform with C#, APIs, message consumers, notifications, permissions, and frontend screens for customer workflows. ' +
      'My colleagues led the platform runtime and frontend upgrades while I delivered application features.',
    'LEGACY MODERNIZATION: Contributed to incremental legacy service modernization and regression testing at Northstar Logistics.',
    'CHANGE CONTROL & RELIABILITY: Splits additive and destructive SQL migrations with rollback notes and dual feature flags.',
    'HONEST BOUNDARIES: Hands-on contributor rather than formal migration lead; no confirmed WinForms experience.'
  ].join('\n');
  const synthPlaybook = [
    'Practice closing: My questions for the team cover how work is split between production support and modernization, and whether there is an on-call rotation.',
    'Practice modernization_example: I kept legacy paths behind feature flags while testing incremental changes.'
  ].join('\n');

  const qLead = 'Have you led any application modernization projects?';
  assert.equal(leadershipQuestion(qLead), true);
  assert.equal(profileQuestion(qLead), true);
  const ctxLead = retrieveContext({ question: qLead, resume: synthResume, playbook: synthPlaybook });
  assert.doesNotMatch(ctxLead.playbook, /on-call|Practice closing/i);
  assert.match(ctxLead.playbook, /feature flags/);
  // Closing questions still retain Practice closing entries
  const ctxClosing = retrieveContext({ question: 'Do you have any questions for us about on-call or modernization?', resume: synthResume, playbook: synthPlaybook });
  assert.match(ctxClosing.playbook, /on-call/i);

  const secsLead = profileSections({ question: qLead, resume: synthResume, playbook: synthPlaybook, language: 'en', mode: 'interview' }, ctxLead);
  const payLead = interviewPayload(qLead, 'en', { sections: secsLead, resume: ctxLead.resume, playbook: ctxLead.playbook, profile: true });
  const leadData = JSON.parse(payLead.messages[1].content);
  assert.deepEqual(payLead.cvSections, ['current', 'modernization', 'boundaries']);
  assert.match(leadData.resume, /colleagues led/i);
  assert.doesNotMatch(leadData.resume, /SQL migrations/i);
  assert.doesNotMatch(leadData.playbook, /on-call/i);
  assert.match(payLead.messages[0].content, /Answer leadership questions directly first/);

  // 2. Unrequested fenced code blocks are stripped on non-coding live spoken interview answers/follow-ups, but preserved when code is asked
  const rawLazy = 'You enable lazy loading on a route with loadChildren or loadComponent.\n```ts\n{ path: "admin", loadChildren: () => import("./admin") }\n```\nThat keeps the initial bundle smaller.';
  const guardedLazy = validateConceptualAnswer(rawLazy, { params: { question: 'How do you enable lazy loading in Angular?', language: 'en', mode: 'interview', primaryInterview: true } });
  assert.equal(guardedLazy.guarded, true);
  assert.ok(guardedLazy.reasons.includes('unrequested_code_block'));
  assert.doesNotMatch(guardedLazy.text, /```|loadChildren:\s*\(\)/);
  assert.match(guardedLazy.text, /loadChildren or loadComponent/);
  assert.match(guardedLazy.text, /initial bundle smaller/);

  const streamGuard = createConceptualStreamGuard({ params: { question: 'How does lazy loading work in Angular?', language: 'en', mode: 'interview', primaryInterview: true } });
  const streamedOut = [...streamGuard.push(rawLazy), ...streamGuard.flush().emit].join('');
  assert.doesNotMatch(streamedOut, /```/);
  assert.match(streamedOut, /initial bundle smaller/);

  const explicitCode = validateConceptualAnswer(rawLazy, { params: { question: 'Show me a code example of lazy loading in Angular.', language: 'en', mode: 'interview', primaryInterview: true } });
  assert.equal(explicitCode.guarded, false);
  assert.match(explicitCode.text, /```ts/);

  // 3. PT-BR technical methodology vs professional experience classification (0 CV tokens vs CV loaded)
  const qMethodPt = 'Como você investiga uma consulta lenta no SQL Server?';
  assert.equal(isTechnicalApproach(qMethodPt), true);
  assert.equal(classifyQuestion(qMethodPt), 'concept');
  const ctxMethodPt = retrieveContext({ question: qMethodPt, resume: synthResume, playbook: synthPlaybook });
  const secsMethodPt = profileSections({ question: qMethodPt, resume: synthResume, playbook: synthPlaybook, language: 'pt', mode: 'interview' }, ctxMethodPt);
  const payMethodPt = interviewPayload(qMethodPt, 'pt', { sections: secsMethodPt, resume: ctxMethodPt.resume, playbook: ctxMethodPt.playbook, profile: profileQuestion(qMethodPt) });
  assert.equal(payMethodPt.cvTokens, 0);
  assert.deepEqual(payMethodPt.cvSections, []);
  assert.equal(JSON.parse(payMethodPt.messages[1].content).playbook, '');

  const qExpPt = 'Você já investigou uma consulta lenta no SQL Server?';
  assert.equal(isTechnicalApproach(qExpPt), false);
  assert.equal(classifyQuestion(qExpPt), 'experience');
  const ctxExpPt = retrieveContext({ question: qExpPt, resume: synthResume, playbook: synthPlaybook });
  const secsExpPt = profileSections({ question: qExpPt, resume: synthResume, playbook: synthPlaybook, language: 'pt', mode: 'interview' }, ctxExpPt);
  const payExpPt = interviewPayload(qExpPt, 'pt', { sections: secsExpPt, resume: ctxExpPt.resume, playbook: ctxExpPt.playbook, profile: profileQuestion(qExpPt) });
  assert.ok(payExpPt.cvTokens > 0);

  // 5. language_switch returns numeric confidence=1 & deterministic=true (never NaN%)
  const app = createApp({ answer: async () => 'unused', health: async () => ({ online: true, modelInstalled: true }) });
  const server = await new Promise(resolve => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
  try {
    const res = await fetch(`http://127.0.0.1:${server.address().port}/api/answer`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ question: 'Can we switch to Portuguese?', mode: 'interview', language: 'pt' }),
    });
    const body = await res.json();
    assert.equal(res.status, 200);
    assert.equal(body.intent, 'language_switch');
    assert.equal(body.confidence, 1);
    assert.equal(body.deterministic, true);
    assert.equal(Number.isFinite(body.confidence), true);
  } finally {
    await new Promise(resolve => server.close(resolve));
  }
});
