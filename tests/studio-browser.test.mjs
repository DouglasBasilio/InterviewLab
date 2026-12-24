import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { bootAnswerApp } from './support/answer-harness.mjs';
import { candidateJordan } from './support/synthetic-cv-scenarios.mjs';
import { launchChromium, CHROME_BIN } from './helpers/chromium.mjs';
import { selectConversationBridge } from '../shared/conversation-assist.mjs';

test('local openers respect context, preferences and the preceding turn', () => {
  for (const question of ['How are you?', 'Can you hear me?']) assert.equal(selectConversationBridge(question), null);
  const q = 'How would you design a queue?';
  assert.equal(selectConversationBridge(q, { enabled: false }), null);
  assert.equal(selectConversationBridge(q, { mode: 'meeting' }), null);
  const first = selectConversationBridge(q);
  assert.equal(first.category, 'architecture');
  assert.deepEqual(selectConversationBridge(q), first);
  assert.notEqual(selectConversationBridge(q, { previousPhrase: first.phrase }).phrase, first.phrase);
});

test('Studio navigation, opportunity context, CV and pending answer lifecycle in native PiP', { skip: !CHROME_BIN }, async t => {
  const app = await bootAnswerApp({});
  t.after(app.close);
  const chrome = await launchChromium();
  t.after(() => chrome.close());
  const run = chrome.evaluate;
  const screenshot = async name => {
    const dir = process.env.STUDIO_SCREENSHOT_DIR;
    if (!dir) return;
    mkdirSync(dir, { recursive: true });
    await run('Promise.all(document.getAnimations().map(a => a.finished.catch(() => {})))');
    const { data } = await chrome.send('Page.captureScreenshot', { format: 'png' });
    writeFileSync(path.join(dir, name + '.png'), Buffer.from(data, 'base64'));
  };
  const viewport = (width, height) => chrome.send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: false });
  const navigate = async id => {
    await run(`document.querySelector('[data-module="${id}"]').click()`);
    assert.deepEqual(await run(`[...document.querySelectorAll('.module-view')].filter(n => n.getClientRects().length).map(n => n.id)`), ['view-' + id]);
  };
  await viewport(1440, 940);
  await chrome.send('Page.addScriptToEvaluateOnNewDocument', { source: `
    localStorage.setItem('interviewLab.theme','dark');
    const originalFetch = window.fetch.bind(window);
    window.answerRequests = 0;
    window.fetch = async (url, opts) => {
      if (url === '/api/cv/profile') return Response.json(${JSON.stringify(candidateJordan())});
      if (url === '/api/answer-stream') {
        window.answerRequests++;
        await new Promise(resolve => { window.releaseAnswer = resolve; });
        if (window.failAnswer) return Response.json({error:'Synthetic provider unavailable'}, {status:503});
      }
      return originalFetch(url, opts);
    };` });
  await chrome.goto(app.url);
  await chrome.waitFor("document.getElementById('apiStatus').textContent.includes('IA local')");
  await screenshot('focus-dark');
  await run('layoutWorkspaceBtn.click()');
  await screenshot('workspace-dark');
  for (const id of ['opportunities','profile','playbook','study','cv','settings','history']) {
    await navigate(id);
    if (id === 'opportunities') {
      await run("oppCompany.value='Example Studio'; oppTitle.value='Backend engineer'; oppDescription.value='Develop APIs with automated tests'; saveAndActivateOpportunityBtn.click()");
      assert.match(await run('activeOpportunitySelect.selectedOptions[0].textContent'), /Example Studio/);
    }
    if (id === 'cv') {
      await chrome.waitFor('!generateCv.disabled');
      await run("cvOpportunitySelect.selectedIndex=1; cvOpportunitySelect.dispatchEvent(new Event('change'))");
      assert.equal(await run('jobDescription.value'), 'Develop APIs with automated tests');
      await run('generateCv.click()');
      await chrome.waitFor("!cvPreview.hidden && cvPreview.textContent.includes('Jordan')");
    }
    await screenshot(id);
  }
  await navigate('copilot');
  await run("themeToggleBtn.click()");
  await screenshot('workspace-light');
  await chrome.send('Runtime.evaluate', { expression: 'pipBtn.click()', userGesture: true });
  await chrome.waitFor("documentPictureInPicture.window?.document.documentElement.dataset.pipCssLoaded === 'true'");
  const submit = () => run("question.value='What are the SOLID principles?'; askForm.requestSubmit()");
  await submit();
  await chrome.waitFor("Boolean(documentPictureInPicture.window.document.querySelector('.assist-bridge-phrase'))");
  assert.equal(await run('answerRequests'), 1);
  await screenshot('assist-pending');
  await run('releaseAnswer()');
  await chrome.waitFor("!askBtn.disabled && !documentPictureInPicture.window.document.querySelector('.assist-bridge')");
  assert.match(await run("document.querySelector('.answer-text').textContent"), /single responsibility/i);
  await screenshot('response-prepared');
  await submit();
  await run("resume.dispatchEvent(new Event('input'))");
  assert.equal(await run("!!document.querySelector('.assist-bridge')"), false);
  await run('releaseAnswer()');
  await chrome.waitFor("!askBtn.disabled && document.querySelector('.answer-text').textContent.includes('Interrompida')");
  await submit();
  await run('conversationAssistToggle.click()');
  assert.equal(await run("copilotAssistQuickToggle.checked || !!document.querySelector('.assist-bridge')"), false);
  await run('window.failAnswer=true; releaseAnswer()');
  await chrome.waitFor("document.querySelector('.answer-text').textContent.includes('Synthetic provider unavailable')");
  await screenshot('provider-error');
  await run('documentPictureInPicture.window.close()');
  await run('layoutFocusBtn.click()');
  await viewport(390, 844);
  await screenshot('mobile-focus');
  for (const width of [390, 320]) {
    await viewport(width, 844);
    for (const id of ['copilot','history','opportunities','profile','playbook','study','cv','settings']) {
      await navigate(id);
      if (!await run('document.documentElement.scrollWidth <= innerWidth')) {
        const offenders = await run(`Array.from(document.querySelectorAll('body *'))
          .filter(el => el.getBoundingClientRect().right > innerWidth)
          .map(el => el.id || el.className || el.tagName).slice(0, 20)`);
        assert.fail(id + ' overflows at ' + width + ': ' + offenders.join(', '));
      }
    }
  }
  assert.deepEqual(chrome.consoleErrors, []);
  for (const id of ['cv','study','playbook']) {
    await chrome.goto(app.url + '/' + id + '.html');
    assert.equal(await run(`document.querySelector('.module-view:not([hidden])').id`), 'view-' + id);
  }
});

test('UX acceptance: Vagas -> Ajustes -> Copiloto journey (dark/light, 320px, keyboard, edit, write error, switch, pending apply)', { skip: !CHROME_BIN }, async t => {
  const app = await bootAnswerApp({});
  t.after(app.close);
  const chrome = await launchChromium();
  t.after(() => chrome.close());
  const run = chrome.evaluate;

  const eightProfiles = [
    { id: 'exampleworks-staff-backend-en.interviewlab.json', name: 'exampleworks-staff-backend-en.interviewlab.json' },
    { id: 'cloudbank_distributed_platform_en.interviewlab.json', name: 'cloudbank_distributed_platform_en.interviewlab.json' },
    { id: 'northwind-senior-dotnet-api.json', name: 'northwind-senior-dotnet-api.json' },
    { id: 'retailgrid_fullstack_ts_react.interviewlab.json', name: 'retailgrid_fullstack_ts_react.interviewlab.json' },
    { id: 'finledger-principal-sql-perf.json', name: 'finledger-principal-sql-perf.json' },
    { id: 'healthtech-cloud-reliability-sre.json', name: 'healthtech-cloud-reliability-sre.json' },
    { id: 'general-backend-screening-pt.json', name: 'general-backend-screening-pt.json' },
    { id: 'system-design-architecture-prep.json', name: 'system-design-architecture-prep.json' },
  ];

  const threeFieldPkg = {
    resume: 'Jordan Rivera — Staff Engineer (Synthetic). Built resilient .NET 8 and PostgreSQL services with automated testing.',
    playbook: 'Professional introduction: Jordan Rivera, backend engineer focused on reliability and SQL performance.',
    style: 'Natural spoken English, concise and senior-level.',
  };

  const viewport = (width, height) => chrome.send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: false });
  await viewport(1366, 768);

  await chrome.send('Page.addScriptToEvaluateOnNewDocument', { source: `
    localStorage.setItem('interviewLab.theme', 'dark');
    localStorage.setItem('interviewLab.layout', 'workspace');
    const origFetch = window.fetch.bind(window);
    window.delayProfile = false;
    window.fetch = async (url, opts) => {
      if (url === '/api/profiles') return Response.json(${JSON.stringify(eightProfiles)});
      if (url === '/api/cv/profile') {
        if (window.delayProfile) await new Promise(resolve => { window.releaseProfile = resolve; });
        return Response.json(${JSON.stringify(candidateJordan())});
      }
      return origFetch(url, opts);
    };
  ` });

  await chrome.goto(app.url);
  await chrome.waitFor("document.getElementById('apiStatus').textContent.includes('IA local')");

  // 1. Vagas: typography, wider Cargo, save & activate clears form and confirms next to list
  await run("document.querySelector('[data-module=\"opportunities\"]').click()");
  const formLayout = await run(`(() => ({
    companyWeight: getComputedStyle(oppCompany).fontWeight,
    descWeight: getComputedStyle(oppDescription).fontWeight,
    companyWidth: oppCompany.getBoundingClientRect().width,
    titleWidth: oppTitle.getBoundingClientRect().width,
  }))()`);
  assert.equal(formLayout.companyWeight, '400');
  assert.equal(formLayout.descWeight, '400');
  assert.ok(formLayout.titleWidth > formLayout.companyWidth * 1.3, 'Cargo should have wider layout than Empresa');

  await run(`(() => {
    oppCompany.value = 'ExampleWorks';
    oppTitle.value = 'Staff Distributed Systems & Cloud Platform Engineer — High-Throughput Telemetry & Billing Core';
    oppSeniority.value = 'Staff / Principal';
    oppWorkModel.value = 'Remote';
    oppLanguage.value = 'en';
    oppUrl.value = 'https://careers.exampleworks.example.invalid/jobs/staff-core';
    oppDescription.value = 'Lead architecture for multi-region telemetry and billing pipelines.\\nOptimize PostgreSQL p99 latency and establish outbox reliability.';
    oppNotes.value = 'Rodada 2 técnica · Recrutadora: Example Recruiter · USD 150k alvo.';
    saveAndActivateOpportunityBtn.click();
  })()`);

  const afterSave = await run(`(() => ({
    heading: opportunityFormTitle.textContent,
    companyVal: oppCompany.value,
    feedback: opportunityFeedback.textContent,
    activeBadge: document.querySelector('.opportunity-item.active .badge.online')?.textContent,
    hasDetails: Boolean(document.querySelector('.opportunity-item details summary')),
    detailsText: document.querySelector('.opportunity-item details')?.textContent || '',
  }))()`);
  assert.equal(afterSave.heading, 'Nova oportunidade');
  assert.equal(afterSave.companyVal, '');
  assert.equal(afterSave.feedback, 'ExampleWorks salva e ativa.');
  assert.equal(afterSave.activeBadge, 'Ativa');
  assert.equal(afterSave.hasDetails, true);
  assert.match(afterSave.detailsText, /careers\.exampleworks\.example\.invalid/);
  assert.match(afterSave.detailsText, /Example Recruiter/);

  // Regular save of second opportunity preserves ExampleWorks active
  await run(`(() => {
    oppCompany.value = 'CloudLedger';
    oppTitle.value = 'Senior Backend Engineer — Settlement APIs';
    oppDescription.value = 'Build C# and PostgreSQL settlement services.';
    saveOpportunityBtn.click();
  })()`);
  assert.equal(await run('opportunityFeedback.textContent'), 'CloudLedger salva.');
  assert.match(await run('activeOpportunitySelect.selectedOptions[0].textContent'), /ExampleWorks/);

  // Edit existing record and test storage write error preserving draft
  await run(`(() => {
    const cards = [...document.querySelectorAll('.opportunity-item')];
    const cloudCard = cards.find(c => c.textContent.includes('CloudLedger'));
    [...cloudCard.querySelectorAll('button')].find(b => b.textContent === 'Editar').click();
  })()`);
  assert.equal(await run('opportunityFormTitle.textContent'), 'Editar oportunidade');

  await run(`(() => {
    oppTitle.value = 'Principal Backend Engineer — Settlement APIs';
    oppTitle.dispatchEvent(new Event('input'));
    const origSet = Storage.prototype.setItem;
    Storage.prototype.setItem = function () { throw new DOMException('QuotaExceededError', 'QuotaExceededError'); };
    saveOpportunityBtn.click();
    Storage.prototype.setItem = origSet;
  })()`);
  assert.equal(await run('oppTitle.value'), 'Principal Backend Engineer — Settlement APIs');
  assert.match(await run('opportunityFeedback.textContent'), /Não foi possível salvar/);

  // Save edited record cleanly now that storage works
  await run('saveOpportunityBtn.click()');
  assert.equal(await run('opportunityFeedback.textContent'), 'CloudLedger atualizada.');
  assert.equal(await run('opportunityFormTitle.textContent'), 'Nova oportunidade');
  assert.equal(await run('oppCompany.value'), '');

  // 2. Ajustes: compact package selector with 8 readable names, import 3 fields, apply visible on laptop
  await run("document.querySelector('[data-module=\"settings\"]').click()");
  await chrome.waitFor("document.querySelectorAll('#profilePackageSelect option').length === 8");

  const settingsChecks = await run(`(() => ({
    optionCount: profilePackageSelect.options.length,
    firstOptionText: profilePackageSelect.options[0].textContent,
    downloadHref: profileDownloadLink.getAttribute('href'),
    downloadAttr: profileDownloadLink.hasAttribute('download'),
    advancedClosed: !settingsAdvanced.open,
    consentVisible: llmCloudConsent.getBoundingClientRect().height > 0,
    localBadgeVisible: llmProviderStateBadge.getBoundingClientRect().height > 0,
  }))()`);
  assert.equal(settingsChecks.optionCount, 8);
  assert.equal(settingsChecks.firstOptionText, 'Exampleworks Staff Backend (EN)');
  assert.match(settingsChecks.downloadHref, /\/api\/profiles\/exampleworks-staff-backend-en\.interviewlab\.json/);
  assert.equal(settingsChecks.downloadAttr, true);
  assert.equal(settingsChecks.advancedClosed, true);
  assert.equal(settingsChecks.consentVisible, true);
  assert.equal(settingsChecks.localBadgeVisible, true);

  // Import 3-field package and confirm package name, "Pronto para aplicar", and "Aplicar ajustes" are visible on 1366x768 laptop
  await run(`(() => {
    const dt = new DataTransfer();
    const file = new File([${JSON.stringify(JSON.stringify(threeFieldPkg))}], 'exampleworks-staff-backend-en.interviewlab.json', { type: 'application/json' });
    dt.items.add(file);
    profileFile.files = dt.files;
    profileFile.dispatchEvent(new Event('change'));
  })()`);
  await chrome.waitFor("!settingsApplyBadge.hidden");

  const importViewport = await run(`(() => {
    const btn = saveSettings.getBoundingClientRect();
    const badge = settingsApplyBadge.getBoundingClientRect();
    return {
      pkgName: settingsPackageName.textContent,
      badgeText: settingsApplyBadge.textContent,
      btnVisible: btn.top >= 0 && btn.bottom <= window.innerHeight,
      badgeVisible: badge.top >= 0 && badge.bottom <= window.innerHeight,
      verticalGap: Math.abs(Math.round(btn.top - badge.top)),
    };
  })()`);
  assert.equal(importViewport.pkgName, 'Exampleworks Staff Backend (EN)');
  assert.equal(importViewport.badgeText, 'Pronto para aplicar');
  assert.equal(importViewport.btnVisible, true);
  assert.equal(importViewport.badgeVisible, true);
  assert.ok(importViewport.verticalGap < 80);

  // 3. Apply settings -> returns to Copiloto at scrollY=0, focused on confirmation, updated empty state, active company intact
  await run('window.scrollTo(0, 320); saveSettings.click()');
  await chrome.waitFor("document.querySelector('.module-view:not([hidden])')?.id === 'view-copilot'");

  const afterApply = await run(`(() => ({
    scrollY: window.scrollY,
    activeElementId: document.activeElement?.id,
    confirmText: copilotApplyFeedbackText.textContent,
    confirmVisible: !copilotApplyFeedback.hidden,
    welcomeH2: document.querySelector('#answers .welcome h2')?.textContent,
    activeOpp: activeOpportunitySelect.selectedOptions[0]?.textContent,
  }))()`);
  assert.equal(afterApply.scrollY, 0);
  assert.equal(afterApply.activeElementId, 'copilotApplyFeedback');
  assert.equal(afterApply.confirmText, 'Ajustes aplicados para ExampleWorks.');
  assert.equal(afterApply.confirmVisible, true);
  assert.equal(afterApply.welcomeH2, 'Digite uma pergunta para praticar');
  assert.match(afterApply.activeOpp, /ExampleWorks/);

  // 4. Practice question via keyboard (Ctrl+Enter) in Copiloto
  await run("question.focus(); question.value = 'What are the SOLID principles?'; question.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', ctrlKey: true, bubbles: true }))");
  await chrome.waitFor("Boolean(document.querySelector('.answer-card .answer-text')?.textContent?.match(/single responsibility/i))");
  assert.match(await run('activeOpportunitySelect.selectedOptions[0].textContent'), /ExampleWorks/);

  // 5. Pending work shows "Aplicando…" before returning to Copiloto
  await run("document.querySelector('[data-module=\"settings\"]').click()");
  await run("window.delayProfile = true; job.value = job.value + '\\nExtra requirement for pending check.'; job.dispatchEvent(new Event('input'))");
  await run('saveSettings.click()');
  await chrome.waitFor("saveSettings.textContent === 'Aplicando…' && saveSettings.disabled === true");
  await run('window.releaseProfile?.()');
  await chrome.waitFor("document.querySelector('.module-view:not([hidden])')?.id === 'view-copilot'");
  assert.equal(await run('saveSettings.textContent'), 'Aplicar ajustes');

  // 6. Switch active opportunity cleanly and verify Copiloto data updates without leakage
  await run(`(() => {
    const cloudOpt = [...activeOpportunitySelect.options].find(o => o.textContent.includes('CloudLedger'));
    activeOpportunitySelect.value = cloudOpt.value;
    activeOpportunitySelect.dispatchEvent(new Event('change'));
    if (!opportunityConfirmBar.hidden) opportunityConfirmAcceptBtn.click();
  })()`);
  assert.match(await run('activeOpportunitySelect.selectedOptions[0].textContent'), /CloudLedger/);
  assert.match(await run('job.value'), /settlement services/i);
  assert.equal(await run("job.value.includes('telemetry')"), false);

  // 7. Reduced motion respected + multi-viewport regression matrix (320px..1920x1080) in dark and light themes
  await chrome.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] });

  const viewports = [
    [320, 844],
    [375, 812],
    [768, 1024],
    [1024, 768],
    [1366, 768],
    [1920, 1080],
  ];

  for (const theme of ['dark', 'light']) {
    await run(`if (document.documentElement.dataset.theme !== '${theme}') themeToggleBtn.click()`);
    assert.equal(await run('document.documentElement.dataset.theme'), theme);
    for (const [w, h] of viewports) {
      await viewport(w, h);
      for (const id of ['opportunities', 'settings', 'copilot']) {
        await run(`document.querySelector('[data-module="${id}"]').click()`);
        if (id === 'settings') {
          await run('settingsAdvanced.open = true');
          const bounds = await run(`(() => {
            const bar = settingsApplyBar.getBoundingClientRect();
            const actions = document.querySelector('.settings-apply-actions').getBoundingClientRect();
            const save = saveSettings.getBoundingClientRect();
            const consent = llmCloudConsent.getBoundingClientRect();
            const localBadge = llmProviderStateBadge.getBoundingClientRect();
            return {
              scrollW: document.documentElement.scrollWidth,
              innerW: window.innerWidth,
              actionsInsideBar: actions.right <= bar.right + 1,
              saveInsideBar: save.right <= bar.right + 1,
              saveAccessible: save.width > 0 && save.height > 0 && !saveSettings.disabled,
              privacyAccessible: consent.width > 0 && consent.height > 0 && localBadge.width > 0,
            };
          })()`);
          assert.ok(bounds.scrollW <= bounds.innerW, `settings overflowed at ${w}x${h} (${theme}): ${bounds.scrollW} > ${bounds.innerW}`);
          assert.equal(bounds.actionsInsideBar, true, `settings-apply-actions overflowed settingsApplyBar at ${w}x${h} (${theme})`);
          assert.equal(bounds.saveInsideBar, true, `saveSettings overflowed settingsApplyBar at ${w}x${h} (${theme})`);
          assert.equal(bounds.saveAccessible, true, `saveSettings not accessible at ${w}x${h} (${theme})`);
          assert.equal(bounds.privacyAccessible, true, `privacy/consent controls not visible at ${w}x${h} (${theme})`);
        } else {
          assert.ok(await run('document.documentElement.scrollWidth <= innerWidth'), `${id} overflowed at ${w}x${h} (${theme})`);
        }
      }
    }
  }

  // Re-verify 320px under wider fallback font metrics (cross-platform Linux glyph-width guard)
  await viewport(320, 844);
  await run("document.querySelector('[data-module=\"settings\"]').click(); document.documentElement.style.setProperty('--font-sans', 'Verdana, sans-serif')");
  const wideFontCheck = await run(`(() => {
    const bar = settingsApplyBar.getBoundingClientRect();
    const actions = document.querySelector('.settings-apply-actions').getBoundingClientRect();
    const save = saveSettings.getBoundingClientRect();
    return {
      scrollW: document.documentElement.scrollWidth,
      innerW: window.innerWidth,
      actionsInsideBar: actions.right <= bar.right + 1,
      saveInsideBar: save.right <= bar.right + 1,
    };
  })()`);
  assert.ok(wideFontCheck.scrollW <= wideFontCheck.innerW, `settings overflowed at 320px under wider font: ${wideFontCheck.scrollW} > ${wideFontCheck.innerW}`);
  assert.equal(wideFontCheck.actionsInsideBar, true);
  assert.equal(wideFontCheck.saveInsideBar, true);

  assert.deepEqual(chrome.consoleErrors, []);
});
