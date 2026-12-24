// PR-17B Browser UI tests (real headless Chromium via tests/helpers/chromium.mjs):
// Verifies local-only default, provider mode & consent controls in Ajustes, provider/fallback/privacy badges
// on rendered answer cards, consent revocation, and zero API key persistence in browser storage.
import './support/force-generic.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { createApp } from '../server/app.mjs';
import { LLM_ERROR_CATEGORIES, LlmProviderError } from '../server/llm/provider.mjs';
import { CHROME_BIN, launchChromium, SYNTHETIC_CAPTURE_SCRIPT, teardownResources } from './helpers/chromium.mjs';

function createBarrier() {
  let resolve;
  const promise = new Promise(r => { resolve = r; });
  return { promise, resolve };
}

const SYNTH_KEY = 'gsk_SyntheticBrowserTestKey0123456789abcd';

test('UI browser E2E: provider mode, consent controls, provider/fallback/privacy card badges, and zero browser key leakage', { skip: !CHROME_BIN }, async () => {
  let cloudFailNext = false;
  let cloudTruncateNext = false;
  const localProvider = {
    id: 'ollama',
    kind: 'local',
    model: 'qwen2.5:3b',
    codingModel: 'qwen2.5:3b',
    capabilities: { streaming: true, coding: true, localModelPull: true },
    async health() { return { ok: true, online: true, modelInstalled: true, provider: 'ollama', model: 'qwen2.5:3b' }; },
    async hasModel() { return true; },
    async generate() { return { text: 'Local Ollama response.', provider: 'ollama', model: 'qwen2.5:3b', finishReason: 'stop', usage: { inputTokens: 40, outputTokens: 10 } }; },
    async stream() {
      return (async function* () {
        yield { type: 'text', text: 'Local Ollama response for this question.' };
        yield { type: 'usage', usage: { inputTokens: 40, outputTokens: 10 } };
        yield { type: 'done', finishReason: 'stop' };
      })();
    },
  };

  const cloudProvider = {
    id: 'groq',
    kind: 'cloud',
    model: 'openai/gpt-oss-120b',
    codingModel: 'openai/gpt-oss-120b',
    capabilities: { streaming: true, coding: true, localModelPull: false },
    async health() { return { ok: true, online: true, configured: true, modelInstalled: true, provider: 'groq', model: 'openai/gpt-oss-120b' }; },
    async generate() { return { text: 'Groq cloud response.', provider: 'groq', model: 'openai/gpt-oss-20b', finishReason: 'stop', usage: { inputTokens: 90, outputTokens: 20 } }; },
    async stream(req) {
      if (cloudFailNext) {
        cloudFailNext = false;
        throw new LlmProviderError('Groq timed out', { provider: 'groq', model: req.model, category: LLM_ERROR_CATEGORIES.TIMEOUT, retryable: true });
      }
      if (cloudTruncateNext) {
        cloudTruncateNext = false;
        return (async function* () {
          yield { type: 'text', text: 'Idempotency means repeating the same request produces the same state' };
          yield { type: 'usage', usage: { inputTokens: 80, outputTokens: 64 } };
          yield { type: 'done', finishReason: 'length' };
        })();
      }
      return (async function* () {
        yield { type: 'text', text: 'Groq cloud conceptual explanation of eventual consistency.' };
        yield { type: 'usage', usage: { inputTokens: 90, outputTokens: 20, cachedTokens: 40 } };
        yield { type: 'done', finishReason: 'stop' };
      })();
    },
  };

  const app = createApp({
    llmProvider: localProvider,
    cloudProvider,
    allowSyntheticTestCloud: true,
    llmConfig: {
      mode: 'local',
      cloudEnabled: true,
      cloudConfigured: true,
      groqApiKey: SYNTH_KEY,
      fallbackPolicy: 'local',
      groqModel: 'openai/gpt-oss-120b',
    },
    cloudConsent: false,
    usageLogger: { record() {} },
    match: () => null,
  });

  const server = http.createServer(app);
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const port = server.address().port;
  const chrome = await launchChromium();
  try {
    await chrome.goto(`http://127.0.0.1:${port}/`);
    await chrome.waitFor(`Boolean(document.getElementById('apiStatus')?.textContent?.includes('IA local'))`);

    // 1. Default state is local-only, consent unchecked, zero secrets in DOM or storage
    const initial = await chrome.evaluate(`(() => ({
      apiStatus: document.getElementById('apiStatus').textContent,
      privacyChip: document.getElementById('privacyChip').textContent,
      llmMode: document.getElementById('llmMode').value,
      consent: document.getElementById('llmCloudConsent').checked,
      hasKeyInDom: document.documentElement.innerHTML.includes(${JSON.stringify(SYNTH_KEY)}),
      hasKeyInStorage: JSON.stringify(localStorage).includes(${JSON.stringify(SYNTH_KEY)}),
    }))()`);
    assert.match(initial.apiStatus, /IA local/);
    assert.match(initial.privacyChip, /100% local/);
    assert.equal(initial.llmMode, 'local');
    assert.equal(initial.consent, false);
    assert.equal(initial.hasKeyInDom, false);
    assert.equal(initial.hasKeyInStorage, false);

    // 2. Open Ajustes, switch to hybrid + select 20b + grant consent
    await chrome.evaluate(`(() => {
      document.getElementById('settingsBtn').click();
      document.getElementById('resume').value = 'Acme Fictional Corp - Senior Engineer (2021-2024)\\n- Built C# invoicing API.';
      document.getElementById('playbook').value = 'Outage story: Fixed a blocking query on the Acme Fictional Corp invoicing API.';
      const modeEl = document.getElementById('llmMode');
      modeEl.value = 'hybrid';
      modeEl.dispatchEvent(new Event('change'));
      const modelEl = document.getElementById('llmCloudModel');
      modelEl.value = 'openai/gpt-oss-20b';
      modelEl.dispatchEvent(new Event('change'));
      const consentEl = document.getElementById('llmCloudConsent');
      consentEl.checked = true;
      consentEl.dispatchEvent(new Event('change'));
    })()`);
    await chrome.waitFor(`Boolean(document.getElementById('apiStatus')?.textContent?.includes('Híbrido'))`);

    const activeState = await chrome.evaluate(`(() => ({
      apiStatus: document.getElementById('apiStatus').textContent,
      privacyChip: document.getElementById('privacyChip').textContent,
      badge: document.getElementById('llmProviderStateBadge').textContent,
      feedback: document.getElementById('llmProviderFeedback').textContent,
    }))()`);
    assert.match(activeState.apiStatus, /Híbrido.*openai\/gpt-oss-20b/);
    assert.match(activeState.privacyChip, /Híbrido/);
    assert.match(activeState.badge, /Híbrido ativo/);
    assert.match(activeState.feedback, /Groq/);

    // Close settings dialog cleanly
    await chrome.evaluate(`document.getElementById('closeSettings').click()`);

    // 3. Ask a generic conceptual question -> answered by Groq with provider badge & estimated cost
    await chrome.evaluate(`(() => {
      document.getElementById('question').value = 'What is eventual consistency?';
      document.getElementById('askForm').requestSubmit();
    })()`);
    await chrome.waitFor(`Boolean(document.querySelector('.answer-card .answer-footer span')?.textContent?.includes('Groq'))`);
    const cloudCard = await chrome.evaluate(`(() => ({
      text: document.querySelector('.answer-card .answer-text').textContent,
      meta: document.querySelector('.answer-card .answer-footer span').textContent,
      snap: window.__interviewLabLlm.snapshot(),
    }))()`);
    assert.match(cloudCard.text, /eventual consistency/i);
    assert.match(cloudCard.meta, /Groq · openai\/gpt-oss-20b/);
    assert.match(cloudCard.meta, /est\. \$/);
    assert.equal(cloudCard.snap.lastAnswerMeta.provider, 'groq');

    // 4. Ask a personal experience question -> kept local with privacy indicator!
    await chrome.evaluate(`(() => {
      document.getElementById('question').value = 'Tell me about the outage you fixed at Acme Fictional Corp.';
      document.getElementById('askForm').requestSubmit();
    })()`);
    await chrome.waitFor(`document.querySelectorAll('.answer-card').length >= 2 && Boolean(document.querySelector('.answer-card .answer-footer span')?.textContent?.includes('privacidade'))`);
    const privateCard = await chrome.evaluate(`(() => ({
      meta: document.querySelector('.answer-card .answer-footer span').textContent,
      snap: window.__interviewLabLlm.snapshot(),
    }))()`);
    assert.match(privateCard.meta, /Ollama local/);
    assert.match(privateCard.meta, /local \(privacidade\)/);
    assert.equal(privateCard.snap.lastAnswerMeta.privacyBlockedCloud, true);

    // 5. Trigger Groq timeout -> clean fallback to Ollama with visible fallback badge!
    cloudFailNext = true;
    await chrome.evaluate(`(() => {
      document.getElementById('question').value = 'What is backpressure in streaming systems?';
      document.getElementById('askForm').requestSubmit();
    })()`);
    await chrome.waitFor(`document.querySelectorAll('.answer-card').length >= 3 && Boolean(document.querySelector('.answer-card .answer-footer span')?.textContent?.includes('fallback'))`);
    const fallbackCard = await chrome.evaluate(`document.querySelector('.answer-card .answer-footer span').textContent`);
    assert.match(fallbackCard, /fallback groq → ollama \(timeout\)/);

    // 5b. Truncated Groq response (finish_reason='length') displays truncation indicator and incomplete warning!
    cloudTruncateNext = true;
    await chrome.evaluate(`(() => {
      document.getElementById('question').value = 'Why is idempotency important?';
      document.getElementById('askForm').requestSubmit();
    })()`);
    await chrome.waitFor(`document.querySelectorAll('.answer-card').length >= 4 && Boolean(document.querySelector('.answer-card .answer-footer span')?.textContent?.includes('truncada'))`);
    const truncCard = await chrome.evaluate(`(() => ({
      meta: document.querySelector('.answer-card .answer-footer span').textContent,
      warning: document.querySelector('.answer-card .unverified')?.textContent || '',
      snap: window.__interviewLabLlm.snapshot(),
    }))()`);
    assert.match(truncCard.meta, /resposta truncada/);
    assert.match(truncCard.warning, /Resposta incompleta/);
    assert.equal(truncCard.snap.lastAnswerMeta.truncated, true);
    assert.equal(truncCard.snap.lastAnswerMeta.incomplete, true);
    assert.equal(truncCard.snap.lastAnswerMeta.finishReason, 'length');

    // 6. Revoke consent -> UI immediately returns to local status
    await chrome.evaluate(`(() => {
      const consentEl = document.getElementById('llmCloudConsent');
      consentEl.checked = false;
      consentEl.dispatchEvent(new Event('change'));
    })()`);
    await chrome.waitFor(`Boolean(document.getElementById('privacyChip')?.textContent?.includes('100% local'))`);
    const afterRevoke = await chrome.evaluate(`({
      chip: document.getElementById('privacyChip').textContent,
      storage: JSON.stringify(localStorage),
    })`);
    assert.match(afterRevoke.chip, /100% local/);
    assert.equal(afterRevoke.storage.includes(SYNTH_KEY), false);
    assert.deepEqual(chrome.consoleErrors, [], `unexpected browser console errors: ${chrome.consoleErrors.join('; ')}`);
  } finally {
    await teardownResources(
      () => chrome.close(),
      () => {
        server.closeAllConnections?.();
        return new Promise(resolve => server.close(resolve));
      },
    );
  }
});

test('UI browser E2E (F-01): closed security gate accurately displays blocked state and stays 100% local', { skip: !CHROME_BIN }, async () => {
  let cloudCalled = 0;
  const localProvider = {
    id: 'ollama',
    kind: 'local',
    model: 'qwen2.5:3b',
    codingModel: 'qwen2.5:3b',
    capabilities: { streaming: true, coding: true, localModelPull: true },
    async health() { return { ok: true, online: true, modelInstalled: true, provider: 'ollama', model: 'qwen2.5:3b' }; },
    async hasModel() { return true; },
    async generate() { return { text: 'Local response.', provider: 'ollama', model: 'qwen2.5:3b', finishReason: 'stop' }; },
    async stream() {
      return (async function* () {
        yield { type: 'text', text: 'Local response while gate is closed.' };
        yield { type: 'done', finishReason: 'stop' };
      })();
    },
  };
  const cloudProvider = {
    id: 'groq',
    kind: 'cloud',
    model: 'openai/gpt-oss-120b',
    codingModel: 'openai/gpt-oss-120b',
    async health() { cloudCalled++; return { ok: true, online: true, configured: true, provider: 'groq', model: 'openai/gpt-oss-120b' }; },
    async generate() { cloudCalled++; throw new Error('must not be called'); },
    async stream() { cloudCalled++; throw new Error('must not be called'); },
  };

  // Production default: allowSyntheticTestCloud is FALSE (gate closed).
  const app = createApp({
    llmProvider: localProvider,
    cloudProvider,
    llmConfig: {
      mode: 'hybrid',
      cloudEnabled: true,
      cloudConfigured: true,
      groqApiKey: SYNTH_KEY,
      fallbackPolicy: 'local',
      groqModel: 'openai/gpt-oss-120b',
    },
    cloudConsent: true,
    usageLogger: { record() {} },
    match: () => null,
  });

  const server = http.createServer(app);
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const port = server.address().port;
  const chrome = await launchChromium();
  try {
    await chrome.goto(`http://127.0.0.1:${port}/`);
    await chrome.waitFor(`Boolean(document.getElementById('llmProviderStateBadge')?.textContent?.includes('V1-RF-026'))`);
    const ui = await chrome.evaluate(`(() => ({
      apiStatus: document.getElementById('apiStatus').textContent,
      privacyChip: document.getElementById('privacyChip').textContent,
      badge: document.getElementById('llmProviderStateBadge').textContent,
      summary: document.getElementById('llmProviderSummary').textContent,
    }))()`);
    assert.match(ui.apiStatus, /IA local/);
    assert.match(ui.privacyChip, /100% local/);
    assert.match(ui.badge, /bloqueada.*V1-RF-026/i);
    assert.match(ui.summary, /bloqueado pelo gate/i);
    assert.match(ui.summary, /evidência V1-RF-026 pendente/i);
    assert.match(ui.summary, /aprovação do mantenedor pendente/i);
    assert.equal(cloudCalled, 0, 'closed security gate must make zero cloud health/inference calls');
    assert.deepEqual(chrome.consoleErrors, []);
  } finally {
    await teardownResources(
      () => chrome.close(),
      () => {
        server.closeAllConnections?.();
        return new Promise(resolve => server.close(resolve));
      },
    );
  }
});

test('UI browser E2E: controlled synthetic validation session clearly distinguishes itself from permanent production release', { skip: !CHROME_BIN }, async () => {
  const localProvider = {
    id: 'ollama',
    kind: 'local',
    model: 'qwen2.5:3b',
    codingModel: 'qwen2.5:3b',
    capabilities: { streaming: true, coding: true, localModelPull: true },
    async health() { return { ok: true, online: true, modelInstalled: true, provider: 'ollama', model: 'qwen2.5:3b' }; },
    async hasModel() { return true; },
    async generate() { return { text: 'Local.', provider: 'ollama', model: 'qwen2.5:3b', finishReason: 'stop' }; },
    async stream() {
      return (async function* () {
        yield { type: 'text', text: 'Local response.' };
        yield { type: 'done', finishReason: 'stop' };
      })();
    },
  };
  const cloudProvider = {
    id: 'groq',
    kind: 'cloud',
    model: 'openai/gpt-oss-120b',
    codingModel: 'openai/gpt-oss-120b',
    async health() { return { ok: true, online: true, configured: true, modelInstalled: true, provider: 'groq', model: 'openai/gpt-oss-120b' }; },
    async generate() { return { text: 'Synthetic cloud response.', provider: 'groq', model: 'openai/gpt-oss-120b', finishReason: 'stop' }; },
    async stream() {
      return (async function* () {
        yield { type: 'text', text: 'Synthetic cloud response.' };
        yield { type: 'done', finishReason: 'stop' };
      })();
    },
  };

  const { loadLlmConfig } = await import('../server/llm/config.mjs');
  const synthCfg = loadLlmConfig({
    LLM_CONTROLLED_SYNTHETIC_VALIDATION: '1',
    INTERVIEWLAB_DATA_MODE: 'generic',
    LLM_MODE: 'hybrid',
    LLM_CLOUD_ENABLED: '1',
    GROQ_API_KEY: SYNTH_KEY,
    LLM_CLOUD_SESSION_BUDGET_USD: '0.10',
    LLM_CLOUD_SESSION_MAX_REQUESTS: '30',
  }, { runtimeDataMode: 'generic' });

  const app = createApp({
    llmProvider: localProvider,
    cloudProvider,
    llmConfig: synthCfg,
    cloudConsent: true,
    usageLogger: { record() {} },
    match: () => null,
  });

  const server = http.createServer(app);
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const port = server.address().port;
  const chrome = await launchChromium();
  try {
    await chrome.goto(`http://127.0.0.1:${port}/`);
    await chrome.waitFor(`Boolean(document.getElementById('apiStatus')?.textContent?.includes('Validação sintética'))`);
    const ui = await chrome.evaluate(`(() => ({
      apiStatus: document.getElementById('apiStatus').textContent,
      privacyChip: document.getElementById('privacyChip').textContent,
      badge: document.getElementById('llmProviderStateBadge').textContent,
      summary: document.getElementById('llmProviderSummary').textContent,
    }))()`);
    assert.match(ui.apiStatus, /Validação sintética/);
    assert.match(ui.privacyChip, /Validação sintética/);
    assert.match(ui.badge, /sem liberação de produção/i);
    assert.match(ui.summary, /validação sintética controlada/i);
    assert.match(ui.summary, /liberação permanente de produção pendente/i);
    assert.deepEqual(chrome.consoleErrors, []);
  } finally {
    await teardownResources(
      () => chrome.close(),
      () => {
        server.closeAllConnections?.();
        return new Promise(resolve => server.close(resolve));
      },
    );
  }
});

test('UI browser E2E: spaced & rapid provider updates preserve latest user intent across delayed POSTs, model switches, consent withdrawal, and fallback', { skip: !CHROME_BIN }, async () => {
  let cloudCalls = 0;
  let cloudFailNext = false;
  let postDelayMs = 0;
  let postCount = 0;
  const appliedConfigs = [];

  const localProvider = {
    id: 'ollama',
    kind: 'local',
    model: 'qwen2.5:3b',
    codingModel: 'qwen2.5:3b',
    capabilities: { streaming: true, coding: true, localModelPull: true },
    async health() { return { ok: true, online: true, modelInstalled: true, provider: 'ollama', model: 'qwen2.5:3b' }; },
    async hasModel() { return true; },
    async generate() { return { text: 'Local Ollama response.', provider: 'ollama', model: 'qwen2.5:3b', finishReason: 'stop' }; },
    async stream() {
      return (async function* () {
        yield { type: 'text', text: 'Local Ollama fallback or local-only response.' };
        yield { type: 'done', finishReason: 'stop' };
      })();
    },
  };
  const cloudProvider = {
    id: 'groq',
    kind: 'cloud',
    model: 'openai/gpt-oss-20b',
    codingModel: 'openai/gpt-oss-20b',
    async health() { return { ok: true, online: true, configured: true, modelInstalled: true, provider: 'groq', model: 'openai/gpt-oss-20b' }; },
    async generate() { cloudCalls++; return { text: 'Groq cloud response.', provider: 'groq', model: 'openai/gpt-oss-20b', finishReason: 'stop' }; },
    async stream(req) {
      cloudCalls++;
      if (cloudFailNext) {
        cloudFailNext = false;
        throw new LlmProviderError('Groq timed out', { provider: 'groq', model: req.model, category: LLM_ERROR_CATEGORIES.TIMEOUT, retryable: true });
      }
      return (async function* () {
        yield { type: 'text', text: 'Groq cloud conceptual explanation.' };
        yield { type: 'usage', usage: { inputTokens: 80, outputTokens: 16 } };
        yield { type: 'done', finishReason: 'stop' };
      })();
    },
  };

  const app = createApp({
    llmProvider: localProvider,
    cloudProvider,
    allowSyntheticTestCloud: true,
    llmConfig: {
      mode: 'local',
      cloudEnabled: true,
      cloudConfigured: true,
      groqApiKey: SYNTH_KEY,
      fallbackPolicy: 'local',
      groqModel: 'openai/gpt-oss-20b',
    },
    cloudConsent: false,
    usageLogger: { record() {} },
    match: () => null,
  });

  const server = http.createServer((req, res) => {
    if (req.method === 'POST' && req.url === '/api/llm/config') {
      postCount++;
      const chunks = [];
      const origWrite = res.write.bind(res);
      const origEnd = res.end.bind(res);
      res.write = (chunk, ...rest) => {
        if (chunk) chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
        return origWrite(chunk, ...rest);
      };
      res.end = (chunk, ...rest) => {
        if (chunk) chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
        try {
          const parsed = JSON.parse(Buffer.concat(chunks).toString('utf8'));
          appliedConfigs.push({ mode: parsed.mode, cloudConsent: parsed.cloudConsent, model: parsed.cloud?.model });
        } catch {}
        return origEnd(chunk, ...rest);
      };
      if (postDelayMs > 0) {
        const delay = postDelayMs;
        postDelayMs = 0;
        setTimeout(() => app(req, res), delay);
        return;
      }
    }
    app(req, res);
  });

  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const port = server.address().port;
  const chrome = await launchChromium();
  try {
    await chrome.goto(`http://127.0.0.1:${port}/`);
    await chrome.waitFor(`Boolean(document.getElementById('apiStatus')?.textContent?.includes('IA local'))`);

    // 1. Spaced user interactions while POST #1 is delayed 260ms:
    //    t=0ms: mode -> hybrid; t=40ms: consent -> true; t=80ms: model -> openai/gpt-oss-120b
    postDelayMs = 260;
    await chrome.evaluate(`(() => {
      document.getElementById('settingsBtn').click();
      const m = document.getElementById('llmMode');
      m.value = 'hybrid';
      m.dispatchEvent(new Event('change'));
    })()`);
    await new Promise(r => setTimeout(r, 40));
    await chrome.evaluate(`(() => {
      const c = document.getElementById('llmCloudConsent');
      c.checked = true;
      c.dispatchEvent(new Event('change'));
    })()`);
    await new Promise(r => setTimeout(r, 40));
    await chrome.evaluate(`(() => {
      const mod = document.getElementById('llmCloudModel');
      mod.value = 'openai/gpt-oss-120b';
      mod.dispatchEvent(new Event('change'));
    })()`);

    await chrome.waitFor(`Boolean(document.getElementById('apiStatus')?.textContent?.includes('openai/gpt-oss-120b'))`);
    const spacedState = await chrome.evaluate(`({
      mode: document.getElementById('llmMode').value,
      model: document.getElementById('llmCloudModel').value,
      consent: document.getElementById('llmCloudConsent').checked,
      apiStatus: document.getElementById('apiStatus').textContent,
      snap: window.__interviewLabLlm.snapshot().config,
    })`);
    assert.equal(spacedState.mode, 'hybrid');
    assert.equal(spacedState.model, 'openai/gpt-oss-120b');
    assert.equal(spacedState.consent, true);
    assert.equal(spacedState.snap.cloudConsent, true);
    assert.equal(spacedState.snap.cloud.model, 'openai/gpt-oss-120b');
    assert.deepEqual(appliedConfigs.slice(0, 3), [
      { mode: 'hybrid', cloudConsent: false, model: 'openai/gpt-oss-20b' },
      { mode: 'hybrid', cloudConsent: true, model: 'openai/gpt-oss-20b' },
      { mode: 'hybrid', cloudConsent: true, model: 'openai/gpt-oss-120b' },
    ]);

    // 2. Rapid consecutive model changes in the same tick -> converges on openai/gpt-oss-20b
    await chrome.evaluate(`(() => {
      const mod = document.getElementById('llmCloudModel');
      mod.value = 'openai/gpt-oss-20b';
      mod.dispatchEvent(new Event('change'));
      mod.value = 'openai/gpt-oss-120b';
      mod.dispatchEvent(new Event('change'));
      mod.value = 'openai/gpt-oss-20b';
      mod.dispatchEvent(new Event('change'));
    })()`);
    await chrome.waitFor(`Boolean(document.getElementById('apiStatus')?.textContent?.includes('openai/gpt-oss-20b'))`);
    const rapidState = await chrome.evaluate(`({
      model: document.getElementById('llmCloudModel').value,
      snapModel: window.__interviewLabLlm.snapshot().config?.cloud?.model,
    })`);
    assert.equal(rapidState.model, 'openai/gpt-oss-20b');
    assert.equal(rapidState.snapModel, 'openai/gpt-oss-20b');

    // 3. Hybrid fallback when cloud times out -> falls back to local Ollama cleanly
    cloudFailNext = true;
    await chrome.evaluate(`(() => {
      document.getElementById('closeSettings').click();
      document.getElementById('question').value = 'What is CAP theorem?';
      document.getElementById('askForm').requestSubmit();
    })()`);
    await chrome.waitFor(`Boolean(document.querySelector('.answer-card .answer-footer span')?.textContent?.includes('fallback'))`);
    assert.equal(cloudCalls, 1);

    // 4. Consent withdrawal during an in-flight POST activation -> must stay withdrawn and block cloud
    await chrome.evaluate(`document.getElementById('settingsBtn').click()`);
    postDelayMs = 260;
    await chrome.evaluate(`(() => {
      const m = document.getElementById('llmMode');
      m.value = 'local';
      m.dispatchEvent(new Event('change'));
    })()`);
    await new Promise(r => setTimeout(r, 30));
    postDelayMs = 220;
    await chrome.evaluate(`(() => {
      const m = document.getElementById('llmMode');
      m.value = 'hybrid';
      m.dispatchEvent(new Event('change'));
      const c = document.getElementById('llmCloudConsent');
      c.checked = true;
      c.dispatchEvent(new Event('change'));
    })()`);
    await new Promise(r => setTimeout(r, 40));
    await chrome.evaluate(`(() => {
      const c = document.getElementById('llmCloudConsent');
      c.checked = false;
      c.dispatchEvent(new Event('change'));
    })()`);
    await chrome.waitFor(`Boolean(document.getElementById('privacyChip')?.textContent?.includes('100% local') && window.__interviewLabLlm.snapshot().config?.cloudConsent === false)`);
    await new Promise(r => setTimeout(r, 300));

    const withdrawnState = await chrome.evaluate(`({
      consent: document.getElementById('llmCloudConsent').checked,
      chip: document.getElementById('privacyChip').textContent,
      snap: window.__interviewLabLlm.snapshot().config,
    })`);
    assert.equal(withdrawnState.consent, false);
    assert.match(withdrawnState.chip, /100% local/);
    assert.equal(withdrawnState.snap.effectiveCloudActive, false);

    // Conceptual question after consent withdrawal makes zero cloud calls
    const callsBefore = cloudCalls;
    await chrome.evaluate(`(() => {
      document.getElementById('closeSettings').click();
      document.getElementById('question').value = 'What is eventual consistency?';
      document.getElementById('askForm').requestSubmit();
    })()`);
    await chrome.waitFor(`document.querySelectorAll('.answer-card').length >= 2 && Boolean(document.querySelector('.answer-card .answer-footer span')?.textContent?.includes('Ollama local'))`);
    assert.equal(cloudCalls, callsBefore, 'cloud must never be called after consent withdrawal');

    // 5. Switch explicitly to local-only mode and verify server/UI agreement
    await chrome.evaluate(`(() => {
      document.getElementById('settingsBtn').click();
      const m = document.getElementById('llmMode');
      m.value = 'local';
      m.dispatchEvent(new Event('change'));
    })()`);
    await chrome.waitFor(`window.__interviewLabLlm.snapshot().config?.mode === 'local'`);
    const serverCfg = await (await fetch(`http://127.0.0.1:${port}/api/llm/config`)).json();
    assert.equal(serverCfg.mode, 'local');
    assert.equal(serverCfg.cloudConsent, false);
    assert.ok(postCount >= 8);
    assert.deepEqual(chrome.consoleErrors, []);
  } finally {
    await teardownResources(
      () => chrome.close(),
      () => {
        server.closeAllConnections?.();
        return new Promise(resolve => server.close(resolve));
      },
    );
  }
});

test('UI browser E2E (F-03): deterministically held stale GET snapshots (initial config, health, post-answer refresh) never regress newer state', { skip: !CHROME_BIN }, async () => {
  const localProvider = {
    id: 'ollama',
    kind: 'local',
    model: 'qwen2.5:3b',
    codingModel: 'qwen2.5:3b',
    capabilities: { streaming: true, coding: true, localModelPull: true },
    async health() { return { ok: true, online: true, modelInstalled: true, provider: 'ollama', model: 'qwen2.5:3b' }; },
    async hasModel() { return true; },
    async generate() { return { text: 'Local response.', provider: 'ollama', model: 'qwen2.5:3b', finishReason: 'stop' }; },
    async stream() {
      return (async function* () {
        yield { type: 'text', text: 'Local response.' };
        yield { type: 'done', finishReason: 'stop' };
      })();
    },
  };
  const cloudProvider = {
    id: 'groq',
    kind: 'cloud',
    model: 'openai/gpt-oss-20b',
    codingModel: 'openai/gpt-oss-20b',
    async health() { return { ok: true, online: true, configured: true, modelInstalled: true, provider: 'groq', model: 'openai/gpt-oss-20b' }; },
    async generate() { return { text: 'Cloud.', provider: 'groq', model: 'openai/gpt-oss-20b', finishReason: 'stop' }; },
    async stream() {
      return (async function* () {
        yield { type: 'text', text: 'Groq conceptual explanation.' };
        yield { type: 'usage', usage: { inputTokens: 60, outputTokens: 12 } };
        yield { type: 'done', finishReason: 'stop' };
      })();
    },
  };

  const app = createApp({
    llmProvider: localProvider,
    cloudProvider,
    allowSyntheticTestCloud: true,
    llmConfig: {
      mode: 'local',
      cloudEnabled: true,
      cloudConfigured: true,
      groqApiKey: SYNTH_KEY,
      fallbackPolicy: 'local',
      groqModel: 'openai/gpt-oss-20b',
    },
    cloudConsent: false,
    usageLogger: { record() {} },
    match: () => null,
  });

  const holdInitialConfig = createBarrier();
  const initialConfigCaptured = createBarrier();
  const initialConfigDelivered = createBarrier();
  const holdInitialHealth = createBarrier();
  const initialHealthCaptured = createBarrier();
  const initialHealthDelivered = createBarrier();

  const holdPostAnswerGet = createBarrier();
  const postAnswerGetCaptured = createBarrier();
  const postAnswerGetDelivered = createBarrier();

  let initialConfigHeld = false;
  let initialHealthHeld = false;
  let captureNextBudgetGet = false;
  let capturedSnapshots = { initialConfig: null, initialHealthLlm: null, postAnswerConfig: null };

  const captureAndHoldResponse = (res, onCaptured, releaseBarrier, onDelivered) => {
    const chunks = [];
    const origWrite = res.write.bind(res);
    const origEnd = res.end.bind(res);
    res.write = (chunk, ...rest) => {
      if (chunk) chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
      return true;
    };
    res.end = (chunk, ...rest) => {
      if (chunk) chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
      const payload = Buffer.concat(chunks);
      onCaptured(payload.toString('utf8'));
      releaseBarrier.promise.then(() => {
        if (payload.length) origWrite(payload);
        origEnd();
        onDelivered();
      });
      return res;
    };
  };

  const server = http.createServer((req, res) => {
    if (req.method === 'GET' && req.url === '/api/llm/config' && !initialConfigHeld) {
      initialConfigHeld = true;
      captureAndHoldResponse(
        res,
        raw => { capturedSnapshots.initialConfig = JSON.parse(raw); initialConfigCaptured.resolve(); },
        holdInitialConfig,
        () => initialConfigDelivered.resolve(),
      );
      app(req, res);
      return;
    }
    if (req.method === 'GET' && req.url === '/api/health' && !initialHealthHeld) {
      initialHealthHeld = true;
      captureAndHoldResponse(
        res,
        raw => { capturedSnapshots.initialHealthLlm = JSON.parse(raw)?.llm || null; initialHealthCaptured.resolve(); },
        holdInitialHealth,
        () => initialHealthDelivered.resolve(),
      );
      app(req, res);
      return;
    }
    if (req.method === 'GET' && req.url === '/api/llm/config' && captureNextBudgetGet) {
      captureNextBudgetGet = false;
      captureAndHoldResponse(
        res,
        raw => { capturedSnapshots.postAnswerConfig = JSON.parse(raw); postAnswerGetCaptured.resolve(); },
        holdPostAnswerGet,
        () => postAnswerGetDelivered.resolve(),
      );
      app(req, res);
      return;
    }
    app(req, res);
  });

  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const port = server.address().port;
  const chrome = await launchChromium();
  try {
    await chrome.goto(`http://127.0.0.1:${port}/`);
    // 1. Wait until BOTH initial GET /api/llm/config and GET /api/health captured the OLD local snapshot
    await Promise.all([initialConfigCaptured.promise, initialHealthCaptured.promise]);
    assert.equal(capturedSnapshots.initialConfig.mode, 'local');
    assert.equal(capturedSnapshots.initialConfig.cloudConsent, false);
    assert.equal(capturedSnapshots.initialHealthLlm.mode, 'local');
    assert.equal(capturedSnapshots.initialHealthLlm.cloudConsent, false);

    // 2. Apply and confirm a newer configuration (hybrid + consent=true + 120b) while old GETs are held
    await chrome.evaluate(`(() => {
      document.getElementById('settingsBtn').click();
      const m = document.getElementById('llmMode');
      m.value = 'hybrid';
      m.dispatchEvent(new Event('change'));
      const mod = document.getElementById('llmCloudModel');
      mod.value = 'openai/gpt-oss-120b';
      mod.dispatchEvent(new Event('change'));
      const c = document.getElementById('llmCloudConsent');
      c.checked = true;
      c.dispatchEvent(new Event('change'));
    })()`);
    await chrome.waitFor(`window.__interviewLabLlm.snapshot().config?.cloudConsent === true && window.__interviewLabLlm.snapshot().config?.cloud?.model === 'openai/gpt-oss-120b'`);

    // 3. Release BOTH genuinely stale OLD snapshots and verify UI & confirmed state do NOT regress
    holdInitialConfig.resolve();
    holdInitialHealth.resolve();
    await Promise.all([initialConfigDelivered.promise, initialHealthDelivered.promise]);
    await chrome.waitFor(`Boolean(document.getElementById('apiStatus')?.textContent?.includes('Híbrido'))`);

    const afterInitialStale = await chrome.evaluate(`({
      mode: document.getElementById('llmMode').value,
      model: document.getElementById('llmCloudModel').value,
      consent: document.getElementById('llmCloudConsent').checked,
      apiStatus: document.getElementById('apiStatus').textContent,
      chip: document.getElementById('privacyChip').textContent,
      snap: window.__interviewLabLlm.snapshot().config,
    })`);
    assert.equal(afterInitialStale.mode, 'hybrid');
    assert.equal(afterInitialStale.model, 'openai/gpt-oss-120b');
    assert.equal(afterInitialStale.consent, true);
    assert.match(afterInitialStale.apiStatus, /Híbrido.*openai\/gpt-oss-120b/);
    assert.match(afterInitialStale.chip, /Híbrido/);
    assert.equal(afterInitialStale.snap.cloudConsent, true);
    assert.equal(afterInitialStale.snap.mode, 'hybrid');

    // 4. Trigger Groq answer -> capture post-answer budget-refresh GET /api/llm/config (OLD cloudConsent: true)
    captureNextBudgetGet = true;
    await chrome.evaluate(`(() => {
      document.getElementById('closeSettings').click();
      document.getElementById('question').value = 'What is CAP theorem?';
      document.getElementById('askForm').requestSubmit();
    })()`);
    await postAnswerGetCaptured.promise;
    assert.equal(capturedSnapshots.postAnswerConfig.cloudConsent, true);

    // 5. Withdraw consent and confirm BEFORE releasing the stale post-answer GET
    await chrome.evaluate(`(() => {
      document.getElementById('settingsBtn').click();
      const c = document.getElementById('llmCloudConsent');
      c.checked = false;
      c.dispatchEvent(new Event('change'));
    })()`);
    await chrome.waitFor(`window.__interviewLabLlm.snapshot().config?.cloudConsent === false && Boolean(document.getElementById('privacyChip')?.textContent?.includes('100% local'))`);

    // 6. Release stale post-answer GET (cloudConsent: true) -> must NOT regress consent or UI
    holdPostAnswerGet.resolve();
    await postAnswerGetDelivered.promise;
    await chrome.evaluate(`new Promise(r => setTimeout(r, 60))`);
    const afterBudgetStale = await chrome.evaluate(`({
      consent: document.getElementById('llmCloudConsent').checked,
      chip: document.getElementById('privacyChip').textContent,
      snap: window.__interviewLabLlm.snapshot().config,
    })`);
    assert.equal(afterBudgetStale.consent, false);
    assert.match(afterBudgetStale.chip, /100% local/);
    assert.equal(afterBudgetStale.snap.cloudConsent, false);
    assert.deepEqual(chrome.consoleErrors, []);
  } finally {
    holdInitialConfig.resolve();
    holdInitialHealth.resolve();
    holdPostAnswerGet.resolve();
    await teardownResources(
      () => chrome.close(),
      () => {
        server.closeAllConnections?.();
        return new Promise(resolve => server.close(resolve));
      },
    );
  }
});

test('UI browser E2E (F-01): consent withdrawal blocks manual and automatic transcription cloud calls while pending and aborts active cloud stream immediately', { skip: !CHROME_BIN }, async () => {
  let cloudCalls = 0;
  let holdCloudStream = null;
  let cloudStreamStarted = null;
  let cloudStreamAborted = null;

  const localProvider = {
    id: 'ollama',
    kind: 'local',
    model: 'qwen2.5:3b',
    codingModel: 'qwen2.5:3b',
    capabilities: { streaming: true, coding: true, localModelPull: true },
    async health() { return { ok: true, online: true, modelInstalled: true, provider: 'ollama', model: 'qwen2.5:3b' }; },
    async hasModel() { return true; },
    async generate() { return { text: 'Safe local answer.', provider: 'ollama', model: 'qwen2.5:3b', finishReason: 'stop' }; },
    async stream() {
      return (async function* () {
        yield { type: 'text', text: 'Safe local Ollama response after revocation.' };
        yield { type: 'done', finishReason: 'stop' };
      })();
    },
  };
  const cloudProvider = {
    id: 'groq',
    kind: 'cloud',
    model: 'openai/gpt-oss-20b',
    codingModel: 'openai/gpt-oss-20b',
    async health() { return { ok: true, online: true, configured: true, modelInstalled: true, provider: 'groq', model: 'openai/gpt-oss-20b' }; },
    async generate() { cloudCalls++; return { text: 'Cloud.', provider: 'groq', model: 'openai/gpt-oss-20b', finishReason: 'stop' }; },
    async stream(_req, opts = {}) {
      cloudCalls++;
      if (holdCloudStream) {
        const waitBarrier = holdCloudStream;
        const startedBarrier = cloudStreamStarted;
        const abortedBarrier = cloudStreamAborted;
        const sig = opts?.signal;
        return (async function* () {
          yield { type: 'text', text: 'Initial cloud sentence. ' };
          startedBarrier?.resolve();
          await new Promise(resolve => {
            if (sig?.aborted) { abortedBarrier?.resolve(); return resolve(); }
            sig?.addEventListener('abort', () => { abortedBarrier?.resolve(); resolve(); }, { once: true });
            waitBarrier.promise.then(resolve);
          });
          if (sig?.aborted) {
            const err = new Error('Aborted');
            err.name = 'AbortError';
            throw err;
          }
          yield { type: 'text', text: 'Should never be emitted after withdrawal.' };
          yield { type: 'done', finishReason: 'stop' };
        })();
      }
      return (async function* () {
        yield { type: 'text', text: 'Cloud conceptual response.' };
        yield { type: 'done', finishReason: 'stop' };
      })();
    },
  };

  let holdTranscribe = null;
  let transcribeReceived = null;
  const app = createApp({
    llmProvider: localProvider,
    cloudProvider,
    allowSyntheticTestCloud: true,
    llmConfig: {
      mode: 'local',
      cloudEnabled: true,
      cloudConfigured: true,
      groqApiKey: SYNTH_KEY,
      fallbackPolicy: 'local',
      groqModel: 'openai/gpt-oss-20b',
    },
    cloudConsent: false,
    speech: {
      status: 'pronto',
      queueDepth: 0,
      async warmup() { return { status: 'pronto', loadSeconds: 0.01 }; },
      async transcribe() {
        transcribeReceived?.resolve();
        if (holdTranscribe) await holdTranscribe.promise;
        return {
          text: 'What is CAP theorem?',
          seconds: 0.1,
          timing: { decodeMs: 2, inferMs: 8, serverTotalMs: 10, serverQueueWaitMs: 0 },
        };
      },
    },
    usageLogger: { record() {} },
    match: () => null,
  });

  let holdNextActivationPost = null;
  let activationAppliedBarrier = null;
  let holdNextRevocationPost = null;
  let revocationReceivedBarrier = null;
  let postIndex = 0;

  const server = http.createServer((req, res) => {
    if (req.method === 'POST' && req.url === '/api/llm/config') {
      postIndex++;
      if (holdNextActivationPost && activationAppliedBarrier) {
        const waitBarrier = holdNextActivationPost;
        const appliedBarrier = activationAppliedBarrier;
        // Intercept only when the response body confirms cloudConsent: true
        const chunks = [];
        const origWrite = res.write.bind(res);
        const origEnd = res.end.bind(res);
        res.write = (chunk, ...rest) => {
          if (chunk) chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
          return true;
        };
        res.end = (chunk, ...rest) => {
          if (chunk) chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
          const buf = Buffer.concat(chunks);
          let parsed = null;
          try { parsed = JSON.parse(buf.toString('utf8')); } catch {}
          if (parsed?.cloudConsent === true && holdNextActivationPost === waitBarrier) {
            holdNextActivationPost = null;
            activationAppliedBarrier = null;
            appliedBarrier.resolve();
            waitBarrier.promise.then(() => {
              if (buf.length) origWrite(buf);
              origEnd();
            });
            return res;
          }
          if (buf.length) origWrite(buf);
          return origEnd();
        };
      } else if (holdNextRevocationPost) {
        const waitBarrier = holdNextRevocationPost;
        const recvBarrier = revocationReceivedBarrier;
        holdNextRevocationPost = null;
        revocationReceivedBarrier = null;
        recvBarrier?.resolve();
        waitBarrier.promise.then(() => app(req, res));
        return;
      }
    }
    app(req, res);
  });

  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const port = server.address().port;
  const chrome = await launchChromium();
  try {
    await chrome.goto(`http://127.0.0.1:${port}/`);
    await chrome.waitFor(`Boolean(document.getElementById('apiStatus')?.textContent?.includes('IA local'))`);

    // Scenario A: Pending activation reaches server -> user withdraws consent -> manual question submitted before revocation completes
    holdNextActivationPost = createBarrier();
    activationAppliedBarrier = createBarrier();
    const releaseA = holdNextActivationPost;
    const appliedA = activationAppliedBarrier;

    await chrome.evaluate(`(() => {
      document.getElementById('settingsBtn').click();
      const m = document.getElementById('llmMode');
      m.value = 'hybrid';
      m.dispatchEvent(new Event('change'));
      const c = document.getElementById('llmCloudConsent');
      c.checked = true;
      c.dispatchEvent(new Event('change'));
    })()`);
    await appliedA.promise;

    await chrome.evaluate(`(() => {
      const c = document.getElementById('llmCloudConsent');
      c.checked = false;
      c.dispatchEvent(new Event('change'));
      document.getElementById('closeSettings').click();
      document.getElementById('question').value = 'What is eventual consistency?';
      document.getElementById('askForm').requestSubmit();
    })()`);
    await chrome.waitFor(`Boolean(document.getElementById('working')?.textContent?.includes('Aguardando confirmação da revogação'))`);
    assert.equal(cloudCalls, 0, 'manual question must not dispatch to cloud while revocation is pending');

    releaseA.resolve();
    await chrome.waitFor(`Boolean(document.querySelector('.answer-card .answer-footer span')?.textContent?.includes('Ollama local'))`);
    assert.equal(cloudCalls, 0, 'manual question must execute strictly locally after revocation completes');

    // Scenario B: Pending activation reaches server -> user withdraws consent -> automatic transcription question fires during the same window
    await chrome.evaluate(SYNTHETIC_CAPTURE_SCRIPT);
    holdTranscribe = createBarrier();
    transcribeReceived = createBarrier();
    await chrome.evaluate(`(() => {
      document.getElementById('resume').value = 'Senior Engineer using C# and distributed systems.';
      document.getElementById('consent').checked = true;
      document.getElementById('startBtn').click();
    })()`);
    await chrome.waitFor(`window.__displayMediaCalls === 1`);
    await chrome.waitFor(`window.__interviewLabStreaming.snapshot().active && !document.getElementById('stopBtn').disabled`);
    // Speak a synthetic segment so MediaRecorder sends /api/transcribe and holds at holdTranscribe
    // Match the Whisper browser fixture's 1.5 s utterance. Measure rendered
    // audio time because the Windows audio clock can start late under load.
    await chrome.waitFor(`window.__synthCtx.state === 'running' && window.__synthCtx.currentTime > 0`);
    const speechStart = await chrome.evaluate(`(() => {
      window.__setVoiceActive(true);
      return window.__synthCtx.currentTime;
    })()`);
    try {
      await chrome.waitFor(`window.__synthCtx.currentTime >= ${speechStart + 1.5}`);
    } finally {
      await chrome.evaluate(`window.__setVoiceActive(false)`);
    }
    await Promise.race([transcribeReceived.promise, new Promise((_, reject) => {
      const timer = setTimeout(() => reject(new Error('Synthetic speech did not reach /api/transcribe')), 15_000);
      timer.unref();
    })]);

    holdNextActivationPost = createBarrier();
    activationAppliedBarrier = createBarrier();
    const releaseB = holdNextActivationPost;
    const appliedB = activationAppliedBarrier;

    await chrome.evaluate(`(() => {
      document.getElementById('settingsBtn').click();
      const c = document.getElementById('llmCloudConsent');
      c.checked = true;
      c.dispatchEvent(new Event('change'));
    })()`);
    await appliedB.promise;

    // Withdraw consent, then release transcription so considerQuestion() -> ask(..., true) runs during pending revocation
    await chrome.evaluate(`(() => {
      const c = document.getElementById('llmCloudConsent');
      c.checked = false;
      c.dispatchEvent(new Event('change'));
      document.getElementById('closeSettings').click();
    })()`);
    holdTranscribe.resolve();

    await chrome.waitFor(`Boolean(document.getElementById('working')?.textContent?.includes('Aguardando confirmação da revogação'))`);
    assert.equal(cloudCalls, 0, 'automatic transcription question must not dispatch to cloud while revocation is pending');

    releaseB.resolve();
    await chrome.waitFor(`document.querySelectorAll('.answer-card').length >= 2 && Boolean(document.querySelector('.answer-card .answer-footer span')?.textContent?.includes('Ollama local'))`);
    assert.equal(cloudCalls, 0, 'automatic transcription question must execute locally after revocation');
    await chrome.evaluate(`document.getElementById('stopBtn').click()`);

    // Scenario C: Active streaming cloud request during withdrawal -> browser aborts stream immediately even if revocation POST is delayed
    await chrome.evaluate(`(() => {
      document.getElementById('settingsBtn').click();
      const c = document.getElementById('llmCloudConsent');
      c.checked = true;
      c.dispatchEvent(new Event('change'));
    })()`);
    await chrome.waitFor(`Boolean(document.getElementById('apiStatus')?.textContent?.includes('Híbrido'))`);

    holdCloudStream = createBarrier();
    cloudStreamStarted = createBarrier();
    cloudStreamAborted = createBarrier();
    holdNextRevocationPost = createBarrier();
    revocationReceivedBarrier = createBarrier();
    const releaseRevocationC = holdNextRevocationPost;

    await chrome.evaluate(`(() => {
      document.getElementById('closeSettings').click();
      document.getElementById('question').value = 'What is idempotency?';
      document.getElementById('askForm').requestSubmit();
    })()`);
    await cloudStreamStarted.promise;

    // Withdraw consent while cloud stream is active AND revocation POST is held
    await chrome.evaluate(`(() => {
      document.getElementById('settingsBtn').click();
      const c = document.getElementById('llmCloudConsent');
      c.checked = false;
      c.dispatchEvent(new Event('change'));
    })()`);

    // Cloud stream must abort immediately BEFORE releaseRevocationC is released!
    await cloudStreamAborted.promise;
    await chrome.waitFor(`Boolean(document.querySelector('.answer-card .answer-footer span')?.textContent?.includes('interrompida'))`);
    releaseRevocationC.resolve();
    holdCloudStream.resolve();
    await chrome.waitFor(`window.__interviewLabLlm.snapshot().config?.cloudConsent === false && Boolean(document.getElementById('privacyChip')?.textContent?.includes('100% local'))`);
    assert.equal(cloudCalls, 1, 'only the single pre-withdrawal active stream should have called cloud');
    assert.ok(postIndex >= 4);
    assert.deepEqual(chrome.consoleErrors, []);
  } finally {
    holdNextActivationPost?.resolve();
    holdNextRevocationPost?.resolve();
    holdCloudStream?.resolve();
    holdTranscribe?.resolve();
    await teardownResources(
      () => chrome.close(),
      () => {
        server.closeAllConnections?.();
        return new Promise(resolve => server.close(resolve));
      },
    );
  }
});

test('UI browser E2E (F-02): failed privacy downgrade (consent withdrawal or local mode) never reauthorizes consent, blocks new cloud-bound ops, and supports retry', { skip: !CHROME_BIN }, async () => {
  let cloudCalls = 0;
  let failNextPost = false;

  const localProvider = {
    id: 'ollama',
    kind: 'local',
    model: 'qwen2.5:3b',
    codingModel: 'qwen2.5:3b',
    capabilities: { streaming: true, coding: true, localModelPull: true },
    async health() { return { ok: true, online: true, modelInstalled: true, provider: 'ollama', model: 'qwen2.5:3b' }; },
    async hasModel() { return true; },
    async generate() { return { text: 'Local response.', provider: 'ollama', model: 'qwen2.5:3b', finishReason: 'stop' }; },
    async stream() {
      return (async function* () {
        yield { type: 'text', text: 'Local Ollama response after confirmed retry.' };
        yield { type: 'done', finishReason: 'stop' };
      })();
    },
  };
  const cloudProvider = {
    id: 'groq',
    kind: 'cloud',
    model: 'openai/gpt-oss-20b',
    codingModel: 'openai/gpt-oss-20b',
    async health() { return { ok: true, online: true, configured: true, modelInstalled: true, provider: 'groq', model: 'openai/gpt-oss-20b' }; },
    async generate() { cloudCalls++; return { text: 'Cloud.', provider: 'groq', model: 'openai/gpt-oss-20b', finishReason: 'stop' }; },
    async stream() {
      cloudCalls++;
      return (async function* () {
        yield { type: 'text', text: 'Unauthorized cloud call.' };
        yield { type: 'done', finishReason: 'stop' };
      })();
    },
  };

  const app = createApp({
    llmProvider: localProvider,
    cloudProvider,
    allowSyntheticTestCloud: true,
    llmConfig: {
      mode: 'hybrid',
      cloudEnabled: true,
      cloudConfigured: true,
      groqApiKey: SYNTH_KEY,
      fallbackPolicy: 'local',
      groqModel: 'openai/gpt-oss-20b',
    },
    cloudConsent: true,
    usageLogger: { record() {} },
    match: () => null,
  });

  const server = http.createServer((req, res) => {
    if (req.method === 'POST' && req.url === '/api/llm/config' && failNextPost) {
      failNextPost = false;
      res.statusCode = 500;
      res.setHeader('content-type', 'application/json');
      res.end(JSON.stringify({ error: 'Falha simulada 500 no provedor.' }));
      return;
    }
    app(req, res);
  });

  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const port = server.address().port;
  const chrome = await launchChromium();
  try {
    await chrome.goto(`http://127.0.0.1:${port}/`);
    await chrome.waitFor(`Boolean(document.getElementById('apiStatus')?.textContent?.includes('Híbrido'))`);

    // 1. Ordinary config failure (switching cloud model 20b -> 120b fails) safely reverts model select to confirmed 20b
    failNextPost = true;
    await chrome.evaluate(`(() => {
      document.getElementById('settingsBtn').click();
      const mod = document.getElementById('llmCloudModel');
      mod.value = 'openai/gpt-oss-120b';
      mod.dispatchEvent(new Event('change'));
    })()`);
    await chrome.waitFor(`Boolean(document.getElementById('llmProviderFeedback')?.textContent?.includes('Falha simulada 500'))`);
    const afterOrdinaryFail = await chrome.evaluate(`({
      model: document.getElementById('llmCloudModel').value,
      syncIssue: window.__interviewLabLlm.snapshot().syncIssue,
    })`);
    assert.equal(afterOrdinaryFail.model, 'openai/gpt-oss-20b');
    assert.equal(afterOrdinaryFail.syncIssue, null);

    // 2. Failed consent withdrawal: MUST NOT re-check consent, MUST NOT claim 100% local, MUST block new ask()
    failNextPost = true;
    await chrome.evaluate(`(() => {
      const c = document.getElementById('llmCloudConsent');
      c.checked = false;
      c.dispatchEvent(new Event('change'));
    })()`);
    await chrome.waitFor(`Boolean(document.getElementById('llmProviderRetryBtn'))`);
    const afterConsentFail = await chrome.evaluate(`({
      checked: document.getElementById('llmCloudConsent').checked,
      apiStatus: document.getElementById('apiStatus').textContent,
      chip: document.getElementById('privacyChip').textContent,
      badge: document.getElementById('llmProviderStateBadge').textContent,
      summary: document.getElementById('llmProviderSummary').textContent,
      snap: window.__interviewLabLlm.snapshot(),
    })`);
    assert.equal(afterConsentFail.checked, false, 'withdrawn consent must never be silently re-checked');
    assert.match(afterConsentFail.apiStatus, /Revogação não confirmada/i);
    assert.doesNotMatch(afterConsentFail.chip, /100% local/i);
    assert.match(afterConsentFail.badge, /Revogação não confirmada/i);
    assert.match(afterConsentFail.summary, /servidor ainda reporta.*consentimento ativo/i);
    assert.equal(afterConsentFail.snap.syncIssue?.kind, 'unconfirmed_revocation');

    // Attempt manual question while revocation is unconfirmed -> blocked, zero cloud calls, zero cards
    await chrome.evaluate(`(() => {
      document.getElementById('closeSettings').click();
      document.getElementById('question').value = 'What is CAP theorem?';
      document.getElementById('askForm').requestSubmit();
    })()`);
    await chrome.waitFor(`Boolean(document.getElementById('working')?.textContent?.includes('Revogação de nuvem não confirmada'))`);
    assert.equal(cloudCalls, 0);
    assert.equal(await chrome.evaluate(`document.querySelectorAll('.answer-card').length`), 0);

    // Click Retry -> revocation succeeds -> normal local operation restored
    await chrome.evaluate(`(() => {
      document.getElementById('settingsBtn').click();
      document.getElementById('llmProviderRetryBtn').click();
    })()`);
    await chrome.waitFor(`window.__interviewLabLlm.snapshot().syncIssue === null && Boolean(document.getElementById('privacyChip')?.textContent?.includes('100% local'))`);
    assert.equal(await chrome.evaluate(`document.getElementById('llmCloudConsent').checked`), false);

    // 3. Re-enable hybrid + consent, then test failed local-mode switch -> stays 'local' in DOM, blocks ops, retry confirms
    await chrome.evaluate(`(() => {
      const c = document.getElementById('llmCloudConsent');
      c.checked = true;
      c.dispatchEvent(new Event('change'));
    })()`);
    await chrome.waitFor(`Boolean(document.getElementById('apiStatus')?.textContent?.includes('Híbrido'))`);

    failNextPost = true;
    await chrome.evaluate(`(() => {
      const m = document.getElementById('llmMode');
      m.value = 'local';
      m.dispatchEvent(new Event('change'));
    })()`);
    await chrome.waitFor(`Boolean(document.getElementById('llmProviderRetryBtn'))`);
    const afterLocalFail = await chrome.evaluate(`({
      mode: document.getElementById('llmMode').value,
      chip: document.getElementById('privacyChip').textContent,
      syncIssue: window.__interviewLabLlm.snapshot().syncIssue,
    })`);
    assert.equal(afterLocalFail.mode, 'local', 'local mode selection must not revert silently to hybrid');
    assert.doesNotMatch(afterLocalFail.chip, /100% local/i);
    assert.equal(afterLocalFail.syncIssue?.kind, 'unconfirmed_revocation');

    // Retry local-mode downgrade -> succeeds and allows local-only answer with 0 cloud calls
    await chrome.evaluate(`document.getElementById('llmProviderRetryBtn').click()`);
    await chrome.waitFor(`window.__interviewLabLlm.snapshot().syncIssue === null && window.__interviewLabLlm.snapshot().config?.mode === 'local'`);
    await chrome.evaluate(`(() => {
      document.getElementById('closeSettings').click();
      document.getElementById('question').value = 'What is CAP theorem?';
      document.getElementById('askForm').requestSubmit();
    })()`);
    await chrome.waitFor(`Boolean(document.querySelector('.answer-card .answer-footer span')?.textContent?.includes('Ollama local'))`);
    assert.equal(cloudCalls, 0);

    const unexpectedErrors = chrome.consoleErrors.filter(e => !/500 \(Internal Server Error\).*\/api\/llm\/config/.test(e));
    assert.deepEqual(unexpectedErrors, []);
  } finally {
    await teardownResources(
      () => chrome.close(),
      () => {
        server.closeAllConnections?.();
        return new Promise(resolve => server.close(resolve));
      },
    );
  }
});

test('UI browser E2E (F-04): ambiguous POST failure (applied on server, response lost) reconciles browser with server and fails closed when reconciliation fails', { skip: !CHROME_BIN }, async () => {
  let cloudCalls = 0;
  let corruptPostAfterApply = false;
  let failConfigGet = false;

  const localProvider = {
    id: 'ollama',
    kind: 'local',
    model: 'qwen2.5:3b',
    codingModel: 'qwen2.5:3b',
    capabilities: { streaming: true, coding: true, localModelPull: true },
    async health() { return { ok: true, online: true, modelInstalled: true, provider: 'ollama', model: 'qwen2.5:3b' }; },
    async hasModel() { return true; },
    async generate() { return { text: 'Local response.', provider: 'ollama', model: 'qwen2.5:3b', finishReason: 'stop' }; },
    async stream() {
      return (async function* () {
        yield { type: 'text', text: 'Local Ollama response.' };
        yield { type: 'done', finishReason: 'stop' };
      })();
    },
  };
  const cloudProvider = {
    id: 'groq',
    kind: 'cloud',
    model: 'openai/gpt-oss-20b',
    codingModel: 'openai/gpt-oss-20b',
    async health() { return { ok: true, online: true, configured: true, modelInstalled: true, provider: 'groq', model: 'openai/gpt-oss-20b' }; },
    async generate() { cloudCalls++; return { text: 'Cloud.', provider: 'groq', model: 'openai/gpt-oss-20b', finishReason: 'stop' }; },
    async stream() {
      cloudCalls++;
      return (async function* () {
        yield { type: 'text', text: 'Cloud response.' };
        yield { type: 'done', finishReason: 'stop' };
      })();
    },
  };

  const app = createApp({
    llmProvider: localProvider,
    cloudProvider,
    allowSyntheticTestCloud: true,
    llmConfig: {
      mode: 'local',
      cloudEnabled: true,
      cloudConfigured: true,
      groqApiKey: SYNTH_KEY,
      fallbackPolicy: 'local',
      groqModel: 'openai/gpt-oss-20b',
    },
    cloudConsent: false,
    usageLogger: { record() {} },
    match: () => null,
  });

  const server = http.createServer((req, res) => {
    if (req.method === 'GET' && req.url === '/api/llm/config' && failConfigGet) {
      res.statusCode = 503;
      res.setHeader('content-type', 'application/json');
      res.end(JSON.stringify({ error: 'Servidor indisponível para reconciliar.' }));
      return;
    }
    if (req.method === 'POST' && req.url === '/api/llm/config' && corruptPostAfterApply) {
      corruptPostAfterApply = false;
      const origEnd = res.end.bind(res);
      res.write = () => true;
      res.end = () => {
        res.statusCode = 502;
        res.removeHeader('content-length');
        res.setHeader('content-type', 'text/plain');
        return origEnd('Bad Gateway after apply');
      };
    }
    app(req, res);
  });

  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const port = server.address().port;
  const chrome = await launchChromium();
  try {
    await chrome.goto(`http://127.0.0.1:${port}/`);
    await chrome.waitFor(`Boolean(document.getElementById('apiStatus')?.textContent?.includes('IA local'))`);

    // 1. Set hybrid first, then activate consent where POST applies on server but response fails (502) ->
    //    reconciliation GET detects server actually activated hybrid+consent and updates UI truthfully (zero divergence)
    await chrome.evaluate(`(() => {
      document.getElementById('settingsBtn').click();
      const m = document.getElementById('llmMode');
      m.value = 'hybrid';
      m.dispatchEvent(new Event('change'));
    })()`);
    await chrome.waitFor(`window.__interviewLabLlm.snapshot().config?.mode === 'hybrid'`);

    corruptPostAfterApply = true;
    await chrome.evaluate(`(() => {
      const c = document.getElementById('llmCloudConsent');
      c.checked = true;
      c.dispatchEvent(new Event('change'));
    })()`);
    await chrome.waitFor(`Boolean(document.getElementById('llmProviderFeedback')?.textContent?.includes('reconciliação confirmou'))`);
    const afterReconciledActivation = await chrome.evaluate(`({
      mode: document.getElementById('llmMode').value,
      checked: document.getElementById('llmCloudConsent').checked,
      apiStatus: document.getElementById('apiStatus').textContent,
      chip: document.getElementById('privacyChip').textContent,
      snap: window.__interviewLabLlm.snapshot(),
    })`);
    assert.equal(afterReconciledActivation.mode, 'hybrid');
    assert.equal(afterReconciledActivation.checked, true);
    assert.match(afterReconciledActivation.apiStatus, /Híbrido/);
    assert.doesNotMatch(afterReconciledActivation.chip, /100% local/i);
    assert.equal(afterReconciledActivation.snap.config.cloudConsent, true);
    assert.equal(afterReconciledActivation.snap.syncIssue, null);

    // 2. Withdraw consent where POST applies on server but response fails (502) ->
    //    reconciliation GET confirms server disabled cloud and UI converges cleanly to 100% local
    corruptPostAfterApply = true;
    await chrome.evaluate(`(() => {
      const c = document.getElementById('llmCloudConsent');
      c.checked = false;
      c.dispatchEvent(new Event('change'));
    })()`);
    await chrome.waitFor(`window.__interviewLabLlm.snapshot().config?.cloudConsent === false && Boolean(document.getElementById('privacyChip')?.textContent?.includes('100% local'))`);
    assert.equal(await chrome.evaluate(`document.getElementById('llmCloudConsent').checked`), false);

    // 3. Activation POST applies on server, response fails (502), AND reconciliation GET also fails (503) ->
    //    fail-closed ambiguous_sync blocks ask() and never falsely claims 100% local; clicking Reconciliar recovers truthfully
    corruptPostAfterApply = true;
    failConfigGet = true;
    await chrome.evaluate(`(() => {
      const c = document.getElementById('llmCloudConsent');
      c.checked = true;
      c.dispatchEvent(new Event('change'));
    })()`);
    await chrome.waitFor(`Boolean(document.getElementById('llmProviderRetryBtn'))`);
    const ambiguousState = await chrome.evaluate(`({
      apiStatus: document.getElementById('apiStatus').textContent,
      chip: document.getElementById('privacyChip').textContent,
      snap: window.__interviewLabLlm.snapshot(),
    })`);
    assert.match(ambiguousState.apiStatus, /Estado da nuvem não confirmado/i);
    assert.doesNotMatch(ambiguousState.chip, /100% local/i);
    assert.equal(ambiguousState.snap.syncIssue?.kind, 'ambiguous_sync');

    // Submit question while ambiguous -> blocked, zero cloud calls
    await chrome.evaluate(`(() => {
      document.getElementById('closeSettings').click();
      document.getElementById('question').value = 'What is eventual consistency?';
      document.getElementById('askForm').requestSubmit();
    })()`);
    await chrome.waitFor(`Boolean(document.getElementById('working')?.textContent?.includes('Revogação de nuvem não confirmada'))`);
    assert.equal(cloudCalls, 0);

    // Server GET recovers -> clicking Reconciliar resolves truthful server state (hybrid + consent=true)
    failConfigGet = false;
    await chrome.evaluate(`(() => {
      document.getElementById('settingsBtn').click();
      document.getElementById('llmProviderRetryBtn').click();
    })()`);
    await chrome.waitFor(`window.__interviewLabLlm.snapshot().syncIssue === null && Boolean(document.getElementById('apiStatus')?.textContent?.includes('Híbrido'))`);
    assert.equal(await chrome.evaluate(`document.getElementById('llmCloudConsent').checked`), true);

    const unexpectedErrors = chrome.consoleErrors.filter(e => !/(?:502|503).*\/api\/llm\/config/.test(e));
    assert.deepEqual(unexpectedErrors, []);
  } finally {
    await teardownResources(
      () => chrome.close(),
      () => {
        server.closeAllConnections?.();
        return new Promise(resolve => server.close(resolve));
      },
    );
  }
});
