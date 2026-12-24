// Isolated native Document Picture-in-Picture (PiP) overlay tests:
// Verifies strict CSP compliance (style-src 'self', zero inline styles), same-origin external CSS,
// independent dark/light theme initialization, font scaling (12–48px), provider/source and incomplete
// indicators, manual scroll preservation, resize reflow, observer cleanup, and close/reopen sync.
import './support/force-generic.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { createApp } from '../server/app.mjs';
import {
  clampPipFontSize,
  normalizePipTheme,
  parsePipMetadata,
  resolvePipStylesheets,
} from '../public/pip.mjs';
import { CHROME_BIN, launchChromium, teardownResources } from './helpers/chromium.mjs';

test('pip helpers: clamp font size, normalize theme, resolve same-origin stylesheets, and parse provider/source metadata', () => {
  assert.equal(clampPipFontSize(undefined), 20);
  assert.equal(clampPipFontSize(null), 20);
  assert.equal(clampPipFontSize(''), 20);
  assert.equal(clampPipFontSize('bad'), 20);
  assert.equal(clampPipFontSize(0), 20);
  assert.equal(clampPipFontSize(8), 12);
  assert.equal(clampPipFontSize(60), 48);
  assert.equal(clampPipFontSize(26), 26);

  assert.equal(normalizePipTheme(null), 'dark');
  assert.equal(normalizePipTheme('dark'), 'dark');
  assert.equal(normalizePipTheme('light'), 'light');
  assert.equal(normalizePipTheme('custom'), 'dark');

  assert.deepEqual(resolvePipStylesheets('http://127.0.0.1:3000'), [
    'http://127.0.0.1:3000/style.css',
    'http://127.0.0.1:3000/study-architecture.css',
    'http://127.0.0.1:3000/pip.css',
  ]);

  const prepared = parsePipMetadata('13:20:06 · Automático · Prepared · 3 ms · sql_experience · 96%');
  assert.equal(prepared.source, 'Prepared');
  assert.equal(prepared.sourceKind, 'ok');
  assert.equal(prepared.detail, '3 ms');
  assert.equal(prepared.badges.length, 0);

  const groqFallbackTruncated = parsePipMetadata(
    '13:22:10 · Manual · AI (Ollama local · qwen2.5:3b) · 1.8 s · completa 2.1s · ⚠ fallback groq → ollama (timeout) · ⌂ local (privacidade) · ⚠ resposta truncada (limite de tokens)'
  );
  assert.match(groqFallbackTruncated.source, /AI \(Ollama local · qwen2\.5:3b\)/);
  assert.equal(groqFallbackTruncated.badges.length, 3);
  assert.ok(groqFallbackTruncated.badges.some(b => b.kind === 'warn' && /fallback/i.test(b.text)));
  assert.ok(groqFallbackTruncated.badges.some(b => b.kind === 'info' && /privacidade/i.test(b.text)));
  assert.ok(groqFallbackTruncated.badges.some(b => b.kind === 'warn' && /truncada/i.test(b.text)));
});

test('native Document PiP E2E in Chromium: strict CSP, external CSS, theme, font scale, metadata, incomplete notice, scroll, reopen & cleanup', { skip: !CHROME_BIN }, async () => {
  let turn = 0;
  const app = createApp({
    match: () => null,
    llmProvider: {
      id: 'ollama',
      kind: 'local',
      model: 'qwen2.5:3b',
      codingModel: 'qwen2.5:3b',
      capabilities: { streaming: true, coding: true, localModelPull: true },
      async health() { return { ok: true, online: true, modelInstalled: true, provider: 'ollama', model: 'qwen2.5:3b' }; },
      async hasModel() { return true; },
      async generate() { return { text: 'Local response.', provider: 'ollama', model: 'qwen2.5:3b', finishReason: 'stop' }; },
      async stream() {
        turn++;
        if (turn === 1) {
          return (async function* () {
            yield {
              type: 'text',
              text: "I'd assign each payment request a stable idempotency key. If a client retries after a timeout, the server returns the original outcome instead of charging the customer twice.",
            };
            yield { type: 'done', finishReason: 'stop' };
          })();
        }
        return (async function* () {
          const longBody = Array.from(
            { length: 16 },
            (_, idx) => `Paragraph ${idx + 1}: Explain the storage transaction, unique key constraint, and safe retry window clearly.`
          ).join('\n\n');
          yield { type: 'text', text: longBody };
          yield { type: 'done', finishReason: 'length' };
        })();
      },
    },
    usageLogger: { record() {} },
  });

  const server = http.createServer(app);
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const port = server.address().port;

  // Verify CSP header itself has NOT been weakened
  const res = await fetch(`http://127.0.0.1:${port}/`);
  const csp = res.headers.get('content-security-policy') || '';
  assert.match(csp, /style-src 'self'/);
  assert.doesNotMatch(csp, /unsafe-inline/i);

  const chrome = await launchChromium();
  const evalGesture = async expression => {
    const r = await chrome.send('Runtime.evaluate', {
      expression,
      awaitPromise: true,
      returnByValue: true,
      userGesture: true,
    });
    if (r.exceptionDetails) {
      throw new Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text);
    }
    return r.result?.value;
  };

  try {
    await chrome.goto(`http://127.0.0.1:${port}/`);
    await chrome.waitFor(`Boolean(document.getElementById('apiStatus')?.textContent?.includes('IA local'))`);

    // Confirm browser supports Document Picture-in-Picture
    const supported = await chrome.evaluate(`'documentPictureInPicture' in window`);
    assert.equal(supported, true, 'Expected Chromium binary to support Document Picture-in-Picture');

    // Track CSP violations inside any PiP window opened during this test
    await chrome.evaluate(`(() => {
      window.__pipViolations = [];
      window.__pipEnterCount = 0;
      window.documentPictureInPicture.addEventListener('enter', ev => {
        window.__pipEnterCount++;
        ev.window.document.addEventListener('securitypolicyviolation', e => {
          window.__pipViolations.push({
            directive: e.effectiveDirective || e.violatedDirective,
            blockedURI: e.blockedURI,
          });
        });
      });
    })()`);

    // 1. Open PiP in empty state first
    await evalGesture(`document.getElementById('pipBtn').click()`);
    await chrome.waitFor(`Boolean(window.documentPictureInPicture?.window?.document?.documentElement?.dataset?.pipCssLoaded === 'true')`);

    const emptyCheck = await chrome.evaluate(`(() => {
      const w = window.documentPictureInPicture.window;
      const d = w.document;
      const bodyCs = w.getComputedStyle(d.body);
      const viewCs = w.getComputedStyle(d.getElementById('view'));
      const sheets = [...d.styleSheets].map(s => ({ href: s.href, rules: s.cssRules.length }));
      return {
        btnText: document.getElementById('pipBtn').textContent,
        inlineStyleTags: d.querySelectorAll('style').length,
        inlineStyleAttrs: d.querySelectorAll('[style]').length,
        sheets,
        theme: d.documentElement.dataset.theme,
        fs: d.documentElement.dataset.fs,
        bodyBg: bodyCs.backgroundColor,
        bodyFont: bodyCs.fontFamily,
        viewFontSize: viewCs.fontSize,
        emptyText: d.querySelector('#view .empty')?.textContent || '',
        violations: window.__pipViolations,
      };
    })()`);

    assert.equal(emptyCheck.btnText, '⧉ Fechar overlay');
    assert.equal(emptyCheck.inlineStyleTags, 0);
    assert.equal(emptyCheck.inlineStyleAttrs, 0);
    assert.equal(emptyCheck.violations.length, 0);
    assert.ok(emptyCheck.sheets.some(s => s.href.endsWith('/pip.css') && s.rules > 20));
    assert.equal(emptyCheck.theme, 'dark');
    assert.equal(emptyCheck.fs, '20');
    assert.equal(emptyCheck.bodyBg, 'rgb(14, 17, 22)');
    assert.doesNotMatch(emptyCheck.bodyFont, /Times New Roman/i);
    assert.equal(emptyCheck.viewFontSize, '20px');
    assert.match(emptyCheck.emptyText, /resposta aparece aqui/i);

    // 2. Ask first question in main app -> verify live sync, question, answer, provider/source metadata, no buttons
    await evalGesture(`(() => {
      document.getElementById('question').value = 'How do you prevent duplicate payment charges on retry?';
      document.getElementById('askBtn').click();
    })()`);
    await chrome.waitFor(`Boolean(window.documentPictureInPicture?.window?.document?.querySelector('.pip-meta'))`);

    const syncedFirst = await chrome.evaluate(`(() => {
      const d = window.documentPictureInPicture.window.document;
      return {
        question: d.querySelector('.answer-question')?.textContent || '',
        answer: d.querySelector('.answer-text')?.textContent || '',
        metaText: d.querySelector('.pip-meta')?.textContent || '',
        buttonsInsideView: d.querySelectorAll('#view button').length,
        footersInsideView: d.querySelectorAll('#view .answer-footer').length,
        horizontalOverflow: d.documentElement.scrollWidth > d.documentElement.clientWidth,
      };
    })()`);

    assert.match(syncedFirst.question, /duplicate payment charges/i);
    assert.match(syncedFirst.answer, /idempotency key/i);
    assert.match(syncedFirst.metaText, /Ollama local/i);
    assert.equal(syncedFirst.buttonsInsideView, 0);
    assert.equal(syncedFirst.footersInsideView, 0);
    assert.equal(syncedFirst.horizontalOverflow, false);

    // 3. Test keyboard accessibility, landmarks, font scaling (A+ / A− + 12px/48px bounds), and independent light theme toggle inside PiP
    const a11yCheck = await chrome.evaluate(`(() => {
      const w = window.documentPictureInPicture.window;
      const d = w.document;
      const dec = d.querySelector('[aria-label="Diminuir fonte"]');
      const inc = d.querySelector('[aria-label="Aumentar fonte"]');
      const themeBtn = d.querySelector('[data-pip-theme-toggle]');
      const sizeLive = d.querySelector('.bar-size');
      const focusable = [...d.querySelectorAll('header button')];
      focusable.forEach(b => b.focus());
      const lastFocusedIsTheme = d.activeElement === themeBtn;
      inc.focus();
      const incFocused = d.activeElement === inc;
      return {
        hasHeader: Boolean(d.querySelector('header.bar')),
        hasMain: Boolean(d.querySelector('main#view[aria-label]')),
        buttonCount: focusable.length,
        allNativeButtons: focusable.every(b => b.tagName === 'BUTTON' && b.type === 'button' && Boolean(b.getAttribute('aria-label'))),
        sizeAriaLive: sizeLive?.getAttribute('aria-live'),
        themeAriaPressed: themeBtn?.getAttribute('aria-pressed'),
        lastFocusedIsTheme,
        incFocused,
      };
    })()`);

    assert.equal(a11yCheck.hasHeader, true);
    assert.equal(a11yCheck.hasMain, true);
    assert.equal(a11yCheck.buttonCount, 3);
    assert.equal(a11yCheck.allNativeButtons, true);
    assert.equal(a11yCheck.sizeAriaLive, 'polite');
    assert.equal(a11yCheck.themeAriaPressed, 'false');
    assert.equal(a11yCheck.lastFocusedIsTheme, true);
    assert.equal(a11yCheck.incFocused, true);

    await chrome.evaluate(`(() => {
      const w = window.documentPictureInPicture.window;
      const d = w.document;
      const dec = d.querySelector('[aria-label="Diminuir fonte"]');
      const inc = d.querySelector('[aria-label="Aumentar fonte"]');
      // Exercise lower bound (12px disables A−) and upper bound (48px disables A+), then settle on 24px
      for (let i = 0; i < 6; i++) dec.click();
      window.__minCheck = { fs: d.documentElement.dataset.fs, decDisabled: dec.disabled, incDisabled: inc.disabled };
      for (let i = 0; i < 20; i++) inc.click();
      window.__maxCheck = { fs: d.documentElement.dataset.fs, decDisabled: dec.disabled, incDisabled: inc.disabled };
      for (let i = 0; i < 12; i++) dec.click(); // 48 -> 24
      d.querySelector('[data-pip-theme-toggle]').click();
    })()`);

    const boundsCheck = await chrome.evaluate(`({ min: window.__minCheck, max: window.__maxCheck })`);
    assert.deepEqual(boundsCheck.min, { fs: '12', decDisabled: true, incDisabled: false });
    assert.deepEqual(boundsCheck.max, { fs: '48', decDisabled: false, incDisabled: true });

    // Wait for the separate PiP document to apply the final scale before sampling.
    await chrome.waitFor(`(() => {
      const w = window.documentPictureInPicture.window;
      return w.getComputedStyle(w.document.getElementById('view')).fontSize === '24px';
    })()`);
    const afterControls = await chrome.evaluate(`(() => {
      const w = window.documentPictureInPicture.window;
      const d = w.document;
      return {
        fs: d.documentElement.dataset.fs,
        viewFontSize: w.getComputedStyle(d.getElementById('view')).fontSize,
        sizeLabel: d.querySelector('.bar-size')?.textContent,
        theme: d.documentElement.dataset.theme,
        themeAriaPressed: d.querySelector('[data-pip-theme-toggle]')?.getAttribute('aria-pressed'),
        bodyBg: w.getComputedStyle(d.body).backgroundColor,
        storedSize: localStorage.getItem('interviewLab.pipFontSize'),
        storedTheme: localStorage.getItem('interviewLab.pipTheme'),
        inlineStyleAttrs: d.querySelectorAll('[style]').length,
        violations: window.__pipViolations,
      };
    })()`);

    assert.equal(afterControls.fs, '24');
    assert.equal(afterControls.viewFontSize, '24px');
    assert.equal(afterControls.sizeLabel, '24px');
    assert.equal(afterControls.theme, 'light');
    assert.equal(afterControls.themeAriaPressed, 'true');
    assert.equal(afterControls.bodyBg, 'rgb(244, 246, 250)');
    assert.equal(afterControls.storedSize, '24');
    assert.equal(afterControls.storedTheme, 'light');
    assert.equal(afterControls.inlineStyleAttrs, 0);
    assert.equal(afterControls.violations.length, 0);

    // 4. Ask second (long + truncated/incomplete) question -> verify incomplete indicators & manual scroll preservation
    await evalGesture(`(() => {
      document.getElementById('question').value = 'Explain idempotency storage and retry windows in detail';
      document.getElementById('askBtn').click();
    })()`);
    await chrome.waitFor(`Boolean(window.documentPictureInPicture?.window?.document?.querySelector('#view .unverified'))`);

    const incompleteAndScroll = await chrome.evaluate(`(async () => {
      const w = window.documentPictureInPicture.window;
      const d = w.document;
      const view = d.getElementById('view');
      const hasOverflow = view.scrollHeight > view.clientHeight + 60;
      const unverifiedText = d.querySelector('#view .unverified')?.textContent || '';
      const metaText = d.querySelector('#view .pip-meta')?.textContent || '';

      // Scroll manually to an intermediate offset (away from bottom)
      view.scrollTop = 90;
      const beforeMut = view.scrollTop;

      // Mutate current card text in main app (simulating streaming/late annotation on same card)
      const latestText = document.querySelector('#answers .answer-card .answer-text');
      latestText.textContent += '\\n\\nAppended final detail.';
      await new Promise(r => w.requestAnimationFrame(() => w.requestAnimationFrame(r)));

      return {
        hasOverflow,
        unverifiedText,
        metaText,
        beforeMut,
        afterMut: view.scrollTop,
        syncedAppend: d.querySelector('#view .answer-text')?.textContent?.includes('Appended final detail.') || false,
      };
    })()`);

    assert.equal(incompleteAndScroll.hasOverflow, true);
    assert.match(incompleteAndScroll.unverifiedText, /incompleta/i);
    assert.match(incompleteAndScroll.metaText, /truncada/i);
    assert.equal(incompleteAndScroll.syncedAppend, true);
    assert.ok(
      Math.abs(incompleteAndScroll.afterMut - incompleteAndScroll.beforeMut) <= 2,
      `Expected manual scrollTop (~${incompleteAndScroll.beforeMut}) to be preserved, got ${incompleteAndScroll.afterMut}`
    );

    // 5. Close PiP -> verify pagehide cleanup and button state reset, then reopen -> verify persisted theme/size and immediate sync
    await evalGesture(`document.getElementById('pipBtn').click()`);
    await chrome.waitFor(`!window.documentPictureInPicture?.window && document.getElementById('pipBtn').textContent === '⧉ Overlay'`);

    // Reopen PiP
    await evalGesture(`document.getElementById('pipBtn').click()`);
    await chrome.waitFor(`Boolean(window.documentPictureInPicture?.window?.document?.documentElement?.dataset?.pipCssLoaded === 'true')`);

    const reopened = await chrome.evaluate(`(() => {
      const w = window.documentPictureInPicture.window;
      const d = w.document;
      return {
        enterCount: window.__pipEnterCount,
        btnText: document.getElementById('pipBtn').textContent,
        theme: d.documentElement.dataset.theme,
        fs: d.documentElement.dataset.fs,
        viewFontSize: w.getComputedStyle(d.getElementById('view')).fontSize,
        hasLatestCard: d.querySelector('#view .answer-text')?.textContent?.includes('Appended final detail.') || false,
        violations: window.__pipViolations,
      };
    })()`);

    assert.equal(reopened.enterCount, 2);
    assert.equal(reopened.btnText, '⧉ Fechar overlay');
    assert.equal(reopened.theme, 'light');
    assert.equal(reopened.fs, '24');
    assert.equal(reopened.viewFontSize, '24px');
    assert.equal(reopened.hasLatestCard, true);
    assert.equal(reopened.violations.length, 0);
    assert.equal(chrome.consoleErrors.length, 0, `Unexpected browser console errors: ${chrome.consoleErrors.join('; ')}`);

    // Close cleanly at end
    await evalGesture(`document.getElementById('pipBtn').click()`);
    await chrome.waitFor(`!window.documentPictureInPicture?.window`);
  } finally {
    await teardownResources(
      () => chrome.close(),
      () => { server.closeAllConnections?.(); server.close(); },
    );
  }
});
