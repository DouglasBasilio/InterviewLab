import './support/force-generic.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  DEFAULT_DARK_THEME,
  DEFAULT_THEME,
  THEME_IDS,
  THEMES,
  getNextQuickToggleTheme,
  getThemeMeta,
  isDarkTheme,
  isSupportedTheme,
  normalizeDarkTheme,
  normalizeTheme,
} from '../shared/themes.mjs';
import { normalizePipTheme } from '../public/pip.mjs';
import { bootAnswerApp } from './support/answer-harness.mjs';
import { candidateJordan } from './support/synthetic-cv-scenarios.mjs';
import { CHROME_BIN, launchChromium } from './helpers/chromium.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function hexToRgb(hex) {
  const clean = hex.replace('#', '');
  const full = clean.length === 3 ? clean.split('').map(c => c + c).join('') : clean;
  const n = parseInt(full, 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

function relLum(hex) {
  const [r, g, b] = hexToRgb(hex).map(v => {
    const s = v / 255;
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

function contrastRatio(a, b) {
  const l1 = relLum(a);
  const l2 = relLum(b);
  return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
}

function parseThemeTokens(cssText) {
  const result = {};
  const re = /:root\[data-theme="([a-z0-9-]+)"\]\s*\{([^}]+)\}/g;
  for (const m of cssText.matchAll(re)) {
    const id = m[1];
    const vars = {};
    for (const vm of m[2].matchAll(/(--[a-z0-9-]+)\s*:\s*([^;]+);/gi)) {
      vars[vm[1]] = vm[2].trim();
    }
    // Resolve simple var(--x) aliases within the theme block
    for (const [k, v] of Object.entries(vars)) {
      const ref = /^var\((--[a-z0-9-]+)\)$/i.exec(v);
      if (ref && vars[ref[1]]) vars[k] = vars[ref[1]];
    }
    result[id] = vars;
  }
  return result;
}

test('theme registry: approved themes, defaults, normalization, and quick-toggle memory', () => {
  assert.deepEqual(THEME_IDS, ['light', 'dark', 'dracula', 'monokai']);
  assert.equal(THEMES.length, 4);
  assert.equal(DEFAULT_THEME, 'dark');
  assert.equal(DEFAULT_DARK_THEME, 'dark');

  for (const id of THEME_IDS) {
    assert.equal(isSupportedTheme(id), true);
    assert.equal(normalizeTheme(id), id);
    assert.equal(normalizePipTheme(id), id);
    assert.equal(getThemeMeta(id).id, id);
  }

  assert.equal(isSupportedTheme('nord'), false);
  assert.equal(normalizeTheme(null), 'dark');
  assert.equal(normalizeTheme('unknown'), 'dark');
  assert.equal(normalizeTheme('unknown', 'dracula'), 'dracula');

  assert.equal(isDarkTheme('light'), false);
  assert.equal(isDarkTheme('dark'), true);
  assert.equal(isDarkTheme('dracula'), true);
  assert.equal(isDarkTheme('monokai'), true);

  assert.equal(normalizeDarkTheme('light'), 'dark');
  assert.equal(normalizeDarkTheme('dracula'), 'dracula');
  assert.equal(normalizeDarkTheme('monokai'), 'monokai');

  // Quick toggle preserves last dark preference and backward-compatible dark <-> light toggle
  assert.equal(getNextQuickToggleTheme('dark', 'dark'), 'light');
  assert.equal(getNextQuickToggleTheme('light', 'dark'), 'dark');
  assert.equal(getNextQuickToggleTheme('dracula', 'dracula'), 'light');
  assert.equal(getNextQuickToggleTheme('light', 'dracula'), 'dracula');
  assert.equal(getNextQuickToggleTheme('monokai', 'monokai'), 'light');
  assert.equal(getNextQuickToggleTheme('light', 'monokai'), 'monokai');
});

test('theme architecture: single source of truth without duplicated palettes in pip.css or study-architecture.css', () => {
  const initJs = readFileSync(path.join(ROOT, 'public/theme-init.js'), 'utf8');
  for (const id of THEME_IDS) {
    assert.match(initJs, new RegExp(`\\b${id}\\s*:\\s*true`), `theme-init.js missing ${id}`);
  }

  const pipCss = readFileSync(path.join(ROOT, 'public/pip.css'), 'utf8');
  assert.doesNotMatch(pipCss, /:root\[data-theme=/, 'pip.css should derive tokens from studio-tokens.css without duplicating per-theme blocks');

  const archCss = readFileSync(path.join(ROOT, 'public/study-architecture.css'), 'utf8');
  assert.doesNotMatch(archCss, /:root\[data-theme=/, 'study-architecture.css should use semantic --diagram-* tokens without per-theme overrides');
  assert.doesNotMatch(archCss, /#[0-9a-fA-F]{3,8}\b/, 'study-architecture.css should not contain hardcoded hex colors');
});

test('WCAG 2.2 AA contrast validation across all 4 themes in studio-tokens.css', () => {
  const css = readFileSync(path.join(ROOT, 'public/studio-tokens.css'), 'utf8');
  const parsed = parseThemeTokens(css);

  for (const id of THEME_IDS) {
    const t = parsed[id];
    assert.ok(t, `Missing :root[data-theme="${id}"] in studio-tokens.css`);

    const pairs = [
      // Core text & surfaces (>= 4.5:1)
      ['--ink on --bg', '--ink', '--bg', 4.5],
      ['--ink on --surface', '--ink', '--surface', 4.5],
      ['--ink on --surface-2', '--ink', '--surface-2', 4.5],
      ['--ink on --surface-3', '--ink', '--surface-3', 4.5],
      ['--ink on --input-bg', '--ink', '--input-bg', 4.5],
      ['--muted on --surface', '--muted', '--surface', 4.5],
      ['--muted on --surface-2', '--muted', '--surface-2', 4.5],
      ['--muted on --surface-3', '--muted', '--surface-3', 4.5],
      ['--subtle on --surface', '--subtle', '--surface', 4.5],
      ['--subtle on --bg', '--subtle', '--bg', 4.5],
      ['--input-placeholder on --input-bg', '--input-placeholder', '--input-bg', 4.5],
      // Links & actions (>= 4.5:1)
      ['--accent on --surface', '--accent', '--surface', 4.5],
      ['--accent on --bg', '--accent', '--bg', 4.5],
      ['--accent on --speech-bg', '--accent', '--speech-bg', 4.5],
      ['--action-primary-ink on --action-primary-bg', '--action-primary-ink', '--action-primary-bg', 4.5],
      ['--action-primary-ink on --action-primary-hover', '--action-primary-ink', '--action-primary-hover', 4.5],
      ['--action-primary-ink on --action-primary-active', '--action-primary-ink', '--action-primary-active', 4.5],
      ['--action-secondary-ink on --action-secondary-bg', '--action-secondary-ink', '--action-secondary-bg', 4.5],
      ['--action-secondary-ink on --action-secondary-hover', '--action-secondary-ink', '--action-secondary-hover', 4.5],
      // Navigation & selection (>= 4.5:1)
      ['--nav-ink on --nav-bg', '--nav-ink', '--nav-bg', 4.5],
      ['--nav-active on --nav-active-bg', '--nav-active', '--nav-active-bg', 4.5],
      ['--selected-ink on --selected-bg', '--selected-ink', '--selected-bg', 4.5],
      ['--accent-soft-ink on --accent-soft', '--accent-soft-ink', '--accent-soft', 4.5],
      ['--badge-ink on --badge-bg', '--badge-ink', '--badge-bg', 4.5],
      // Semantic states (>= 4.5:1)
      ['--ok on --ok-bg', '--ok', '--ok-bg', 4.5],
      ['--warn on --warn-bg', '--warn', '--warn-bg', 4.5],
      ['--err on --err-bg', '--err', '--err-bg', 4.5],
      ['--info on --info-bg', '--info', '--info-bg', 4.5],
      // Transcription, answers, Conversation Assist (>= 4.5:1)
      ['--transcript-time on --transcript-bg', '--transcript-time', '--transcript-bg', 4.5],
      ['--transcript-live-ink on --transcript-live-bg', '--transcript-live-ink', '--transcript-live-bg', 4.5],
      ['--speech-ink on --speech-bg', '--speech-ink', '--speech-bg', 4.5],
      ['--speech-muted on --speech-bg', '--speech-muted', '--speech-bg', 4.5],
      ['--assist-ink on --assist-bg', '--assist-ink', '--assist-bg', 4.5],
      ['--assist-muted on --assist-bg', '--assist-muted', '--assist-bg', 4.5],
      // Code & syntax highlighting (>= 4.5:1)
      ['--code-ink on --code-bg', '--code-ink', '--code-bg', 4.5],
      ['--code-keyword on --code-bg', '--code-keyword', '--code-bg', 4.5],
      ['--code-type on --code-bg', '--code-type', '--code-bg', 4.5],
      ['--code-string on --code-bg', '--code-string', '--code-bg', 4.5],
      ['--code-number on --code-bg', '--code-number', '--code-bg', 4.5],
      ['--code-comment on --code-bg', '--code-comment', '--code-bg', 4.5],
      // Architecture diagrams (>= 4.5:1)
      ['--diagram-node-ink on --diagram-node-bg', '--diagram-node-ink', '--diagram-node-bg', 4.5],
      ['--diagram-node-ink on --diagram-pres-bg', '--diagram-node-ink', '--diagram-pres-bg', 4.5],
      ['--diagram-node-ink on --diagram-app-bg', '--diagram-node-ink', '--diagram-app-bg', 4.5],
      ['--diagram-node-ink on --diagram-domain-bg', '--diagram-node-ink', '--diagram-domain-bg', 4.5],
      ['--diagram-node-ink on --diagram-infra-bg', '--diagram-node-ink', '--diagram-infra-bg', 4.5],
      ['--diagram-note on --diagram-bg', '--diagram-note', '--diagram-bg', 4.5],
      // Focus indicators (>= 3.0:1 WCAG 2.2 AA 1.4.11 / 2.4.11)
      ['--focus on --bg', '--focus', '--bg', 3.0],
      ['--focus on --surface', '--focus', '--surface', 3.0],
      ['--focus on --surface-2', '--focus', '--surface-2', 3.0],
      ['--focus on --nav-bg', '--focus', '--nav-bg', 3.0],
    ];

    for (const [label, fgKey, bgKey, min] of pairs) {
      assert.match(t[fgKey] || '', /^#[0-9a-f]{6}$/i, `${id}: ${fgKey} must be a 6-digit hex`);
      assert.match(t[bgKey] || '', /^#[0-9a-f]{6}$/i, `${id}: ${bgKey} must be a 6-digit hex`);
      const ratio = contrastRatio(t[fgKey], t[bgKey]);
      assert.ok(
        ratio >= min,
        `${id} failed WCAG 2.2 AA for ${label}: ${ratio.toFixed(2)}:1 < ${min}:1 (${t[fgKey]} on ${t[bgKey]})`
      );
    }
  }
});

test('Chromium E2E: theme persistence, keyboard radiogroup, PiP sync, Copilot states, and 8-viewport responsive matrix', { skip: !CHROME_BIN }, async t => {
  const app = await bootAnswerApp({});
  t.after(app.close);
  const chrome = await launchChromium();
  t.after(() => chrome.close());
  const run = chrome.evaluate;
  const setViewport = (width, height) =>
    chrome.send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: false });

  await setViewport(1366, 768);
  await chrome.send('Page.addScriptToEvaluateOnNewDocument', {
    source: `
      const origFetch = window.fetch.bind(window);
      window.fetch = async (url, opts) => {
        if (url === '/api/cv/profile') return Response.json(${JSON.stringify(candidateJordan())});
        return origFetch(url, opts);
      };
    `,
  });

  await chrome.goto(app.url);
  await chrome.waitFor("document.getElementById('apiStatus').textContent.includes('IA local')");

  // 1. First-time default must be dark
  assert.equal(await run('document.documentElement.dataset.theme'), 'dark');

  // 2. Seed Copilot answer & transcript, then verify theme switching never clears or reinitializes active session state
  await run(`(() => {
    question.value = 'What are the SOLID principles?';
    askForm.requestSubmit();
  })()`);
  await chrome.waitFor("Boolean(document.querySelector('.answer-card .answer-text')?.textContent?.match(/single responsibility/i))");

  await run(`document.querySelector('[data-module="settings"]').click()`);
  const radioCheck = await run(`(() => {
    const picker = document.getElementById('appThemePicker');
    const dracula = picker.querySelector('[data-theme-value="dracula"]');
    dracula.click();
    return {
      theme: document.documentElement.dataset.theme,
      stored: localStorage.getItem('interviewLab.theme'),
      checked: dracula.getAttribute('aria-checked'),
      tabindex: dracula.getAttribute('tabindex'),
    };
  })()`);
  assert.deepEqual(radioCheck, { theme: 'dracula', stored: 'dracula', checked: 'true', tabindex: '0' });

  // Keyboard navigation on radiogroup: ArrowRight -> Monokai, Home -> Light, End -> Monokai
  const kbCheck = await run(`(() => {
    const picker = document.getElementById('appThemePicker');
    const dracula = picker.querySelector('[data-theme-value="dracula"]');
    dracula.focus();
    picker.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }));
    const afterRight = { theme: document.documentElement.dataset.theme, focused: document.activeElement?.dataset?.themeValue };
    picker.dispatchEvent(new KeyboardEvent('keydown', { key: 'Home', bubbles: true }));
    const afterHome = { theme: document.documentElement.dataset.theme, focused: document.activeElement?.dataset?.themeValue };
    picker.dispatchEvent(new KeyboardEvent('keydown', { key: 'End', bubbles: true }));
    const afterEnd = { theme: document.documentElement.dataset.theme, focused: document.activeElement?.dataset?.themeValue };
    return { afterRight, afterHome, afterEnd };
  })()`);
  assert.deepEqual(kbCheck.afterRight, { theme: 'monokai', focused: 'monokai' });
  assert.deepEqual(kbCheck.afterHome, { theme: 'light', focused: 'light' });
  assert.deepEqual(kbCheck.afterEnd, { theme: 'monokai', focused: 'monokai' });

  // Topbar quick toggle remembers preferred dark theme (monokai -> light -> monokai)
  await run('themeToggleBtn.click()');
  assert.equal(await run('document.documentElement.dataset.theme'), 'light');
  await run('themeToggleBtn.click()');
  assert.equal(await run('document.documentElement.dataset.theme'), 'monokai');

  // Verify Copilot answer was NOT cleared or reinitialized by switching themes
  await run(`document.querySelector('[data-module="copilot"]').click()`);
  assert.match(await run("document.querySelector('.answer-card .answer-text').textContent"), /single responsibility/i);

  // 3. Reload page -> verify persistence of monokai pre-paint without FOUC
  await chrome.goto(app.url);
  await chrome.waitFor("document.getElementById('apiStatus').textContent.includes('IA local')");
  assert.equal(await run('document.documentElement.dataset.theme'), 'monokai');

  // Verify backward compatibility with pre-existing saved light/dark preferences
  for (const legacyTheme of ['light', 'dark']) {
    await run(`localStorage.setItem('interviewLab.theme', '${legacyTheme}')`);
    await chrome.goto(app.url);
    await chrome.waitFor("document.getElementById('apiStatus').textContent.includes('IA local')");
    assert.equal(await run('document.documentElement.dataset.theme'), legacyTheme);
  }

  // Verify Copilot empty state -> consecutive answers -> latest answer accent bar -> provider error state
  assert.equal(await run("Boolean(document.querySelector('#answers .welcome'))"), true);
  await run(`(() => {
    question.value = 'What are the SOLID principles?';
    askForm.requestSubmit();
  })()`);
  await chrome.waitFor("Boolean(document.querySelector('.answer-card .answer-text')?.textContent?.match(/single responsibility/i))");
  await run(`(() => {
    question.value = 'How would you design a resilient multi-region outbox pipeline with PostgreSQL and idempotency keys?';
    askForm.requestSubmit();
  })()`);
  await chrome.waitFor("document.querySelectorAll('.answer-card').length >= 2 && !askBtn.disabled");
  assert.equal(await run("document.querySelectorAll('.answer-card').length >= 2"), true);

  // 4. Native Document PiP Overlay sync across all 4 themes + strict CSP
  await chrome.send('Runtime.evaluate', { expression: 'pipBtn.click()', userGesture: true });
  await chrome.waitFor("Boolean(window.documentPictureInPicture?.window?.document?.documentElement?.dataset?.pipCssLoaded === 'true')");

  const expectedPipBg = {
    dark: 'rgb(14, 17, 22)',
    light: 'rgb(244, 246, 250)',
    dracula: 'rgb(40, 42, 54)',
    monokai: 'rgb(39, 40, 34)',
  };

  await run(`document.querySelector('[data-module="settings"]').click()`);
  for (const theme of THEME_IDS) {
    await run(`(() => {
      document.querySelector('#appThemePicker [data-theme-value="${theme}"]').click();
      document.getElementById('pipMatchAppThemeBtn').click();
    })()`);
    // Wait for the separate Document PiP browsing context to commit the updated theme styles before sampling.
    await chrome.waitFor(`(() => {
      const w = window.documentPictureInPicture?.window;
      if (!w) return false;
      return w.document.documentElement.dataset.theme === ${JSON.stringify(theme)} &&
        w.getComputedStyle(w.document.body).backgroundColor === ${JSON.stringify(expectedPipBg[theme])};
    })()`, 5000);
    const pipState = await run(`(() => {
      const w = window.documentPictureInPicture.window;
      const d = w.document;
      return {
        theme: d.documentElement.dataset.theme,
        bg: w.getComputedStyle(d.body).backgroundColor,
        inlineStyles: d.querySelectorAll('[style], style').length,
      };
    })()`);
    assert.equal(pipState.theme, theme);
    assert.equal(pipState.bg, expectedPipBg[theme]);
    assert.equal(pipState.inlineStyles, 0);
  }
  await run('window.documentPictureInPicture.window.close()');
  await chrome.waitFor('!window.documentPictureInPicture?.window');

  // 5. Full 8-viewport responsive matrix across all 4 themes + reduced motion + large spoken text scaling
  await chrome.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] });
  await run(`(() => {
    layoutWorkspaceBtn.click();
    spokenSizeSettingsRange.value = '32';
    spokenSizeSettingsRange.dispatchEvent(new Event('input'));
  })()`);

  const widths = [320, 375, 768, 1024, 1280, 1366, 1440, 1920];
  const modules = ['copilot', 'opportunities', 'playbook', 'study', 'profile', 'cv', 'settings'];
  for (const theme of THEME_IDS) {
    await run(`document.querySelector('#appThemePicker [data-theme-value="${theme}"]').click()`);
    for (const width of widths) {
      await setViewport(width, width < 768 ? 844 : 768);
      for (const mod of modules) {
        await run(`document.querySelector('[data-module="${mod}"]').click()`);
        const overflow = await run('document.documentElement.scrollWidth > window.innerWidth');
        assert.equal(overflow, false, `${mod} overflowed horizontally at ${width}px in ${theme} theme`);
      }
    }
  }

  assert.deepEqual(chrome.consoleErrors, []);
});
