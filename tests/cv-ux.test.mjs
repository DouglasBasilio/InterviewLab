import test from 'node:test';
import assert from 'node:assert/strict';
import { createCvController, createWorkerTailor, extractSafeApiError, isUsableProfile, safeClientErrorMessage } from '../public/cv.js';

function makeElement(tag = 'div', id = '') {
  const listeners = new Map();
  const children = [];
  const classes = new Set();
  const attrs = new Map();
  let classNameValue = '';

  const node = {
    tagName: tag.toUpperCase(),
    id,
    value: '',
    textContent: '',
    hidden: false,
    disabled: false,
    checked: false,
    placeholder: '',
    contentEditable: 'false',
    dataset: {},
    style: {},
    children,
    focused: false,
    clicked: false,
    removed: false,
    customValidity: '',
    validityReported: false,
    classList: {
      add: (...names) => names.forEach(n => classes.add(n)),
      remove: (...names) => names.forEach(n => classes.delete(n)),
      toggle: (name, force) => {
        if (force === undefined ? !classes.has(name) : force) classes.add(name);
        else classes.delete(name);
      },
      contains: name => classes.has(name),
    },
    get className() {
      return classNameValue || [...classes].join(' ');
    },
    set className(val) {
      classNameValue = String(val || '');
      classes.clear();
      for (const token of classNameValue.split(/\s+/).filter(Boolean)) classes.add(token);
    },
    setAttribute(name, val) { attrs.set(name, String(val)); },
    getAttribute(name) { return attrs.get(name) ?? null; },
    removeAttribute(name) { attrs.delete(name); },
    append(...items) {
      for (const item of items) {
        if (typeof item === 'string') children.push({ textContent: item });
        else if (item) children.push(item);
      }
    },
    replaceChildren(...items) {
      children.length = 0;
      node.append(...items);
    },
    addEventListener(type, fn) {
      if (!listeners.has(type)) listeners.set(type, []);
      listeners.get(type).push(fn);
    },
    dispatch(type, event = {}) {
      for (const fn of listeners.get(type) || []) fn(event);
    },
    focus() { node.focused = true; },
    click() { node.clicked = true; },
    remove() { node.removed = true; },
    setCustomValidity(msg) { node.customValidity = msg; },
    reportValidity() { node.validityReported = true; return !node.customValidity; },
    querySelectorAll(selector) {
      const out = [];
      const matches = el => {
        if (!el || !el.tagName) return false;
        if (selector === 'input[type="checkbox"]') return el.tagName === 'INPUT' && el.type === 'checkbox';
        if (selector.startsWith('.')) {
          const parts = selector.split(/\s+/);
          if (parts.length === 1) return el.classList?.contains(parts[0].slice(1));
        }
        if (/^[a-z]+$/i.test(selector)) return el.tagName === selector.toUpperCase();
        return false;
      };
      const walk = cur => {
        for (const ch of cur.children || []) {
          if (matches(ch)) out.push(ch);
          walk(ch);
        }
      };
      if (selector.includes(' ') && !selector.startsWith(':scope')) {
        const [parentSel, childTag] = selector.split(/\s+/);
        const parents = node.querySelectorAll(parentSel);
        for (const p of parents) {
          const walkChild = cur => {
            for (const ch of cur.children || []) {
              if (ch.tagName === childTag.toUpperCase()) out.push(ch);
              walkChild(ch);
            }
          };
          walkChild(p);
        }
        return out;
      }
      walk(node);
      return out;
    },
    querySelector(selector) {
      if (selector === ':scope > strong') {
        return (node.children || []).find(ch => ch.tagName === 'STRONG') || null;
      }
      return node.querySelectorAll(selector)[0] || null;
    },
  };
  return node;
}

function createMockDoc() {
  const ids = [
    'profileStatus', 'profileStatusTitle', 'profileStatusMessage', 'retryProfile',
    'targetTitle', 'jobDescription', 'useCurrentJob', 'jobFile', 'generateCv', 'refineCvAi',
    'generationStatus', 'jobFocus', 'alignmentSummary', 'qualityGate', 'requiredEvidence', 'otherEvidence',
    'transferableEvidence', 'declaredEvidence', 'missingEvidence', 'recoveredExperiences', 'profileConflicts',
    'confirmationCandidates', 'editCv', 'printCv', 'exportStatus',
    'emptyPreview', 'emptyPreviewTitle', 'emptyPreviewMessage', 'emptyRetryProfile',
    'cvPreview',
  ];
  const map = new Map(ids.map(id => [id, makeElement(id === 'jobDescription' ? 'textarea' : 'div', id)]));
  map.get('cvPreview').hidden = true;
  map.get('retryProfile').hidden = true;
  map.get('emptyRetryProfile').hidden = true;
  map.get('generateCv').disabled = true;
  map.get('editCv').disabled = true;
  map.get('printCv').disabled = true;

  return {
    title: 'Gerador de CV - Interview Lab',
    body: makeElement('body'),
    getElementById: id => map.get(id) || null,
    createElement: tag => makeElement(tag),
    createTextNode: text => ({ textContent: String(text) }),
    elements: map,
  };
}

function syntheticProfile() {
  return {
    identity: {
      name: 'Pat Example',
      defaultTitle: 'Senior Backend Engineer',
      phones: ['+55 11 99999-0000'],
      email: 'pat@example.com',
      linkedin: 'linkedin.com/in/patexample',
      citizenship: 'Brazilian',
    },
    professionalSummary: 'Synthetic engineer summary.',
    skillGroups: [{ label: 'Backend', skills: ['Node.js', 'C#', 'SQL'] }],
    experiences: [{
      id: 'exp-1',
      role: 'Backend Engineer',
      company: 'Example Co',
      location: 'Remote',
      dates: '2021 - Present',
      intro: 'Built synthetic backend APIs.',
      bullets: [{ text: 'Designed resilient APIs.', tags: ['backend'] }],
      tech: ['Node.js', 'SQL'],
    }],
    education: [{ course: 'BSc Computer Science', institution: 'Example University', dates: '2016 - 2020' }],
    confirmationCandidates: [],
  };
}

function createStorage() {
  const data = new Map();
  return {
    getItem: k => (data.has(k) ? data.get(k) : null),
    setItem: (k, v) => data.set(k, String(v)),
  };
}

test('isUsableProfile distinguishes empty generic profile from populated factual profile', () => {
  assert.equal(isUsableProfile(null), false);
  assert.equal(isUsableProfile({ identity: { name: '' }, experiences: [] }), false);
  assert.equal(isUsableProfile({ identity: { name: 'Pat Example' }, experiences: [] }), false);
  assert.equal(isUsableProfile(syntheticProfile()), true);
});

test('safeClientErrorMessage and extractSafeApiError redact internal paths and stacks', () => {
  assert.equal(
    extractSafeApiError({ error: 'ENOENT: C:\\Users\\secret\\file.json' }, 'Erro seguro.'),
    'Erro seguro.'
  );
  assert.equal(
    extractSafeApiError({ error: 'CV incompleto para exportação.' }, 'Erro seguro.'),
    'CV incompleto para exportação.'
  );
  assert.equal(
    safeClientErrorMessage({ userSafeMessage: 'at Server (/home/user/app.mjs:10:2)' }, 'Fallback'),
    'Fallback'
  );
});

test('slow profile loading, failure, and retry preserve entered job text', async () => {
  const doc = createMockDoc();
  let resolveFetch;
  let attempt = 0;
  const controller = createCvController({
    doc,
    storage: createStorage(),
    fetchImpl: () => {
      attempt++;
      if (attempt === 1) {
        return new Promise(resolve => { resolveFetch = resolve; });
      }
      return Promise.resolve({ ok: true, json: async () => syntheticProfile() });
    },
  });

  const initPromise = controller.init();
  assert.equal(controller.state.profileStatus, 'loading');
  assert.equal(doc.getElementById('generateCv').disabled, true);
  assert.equal(doc.getElementById('profileStatus').getAttribute('aria-busy'), 'true');
  assert.equal(doc.getElementById('emptyPreview').getAttribute('aria-busy'), 'true');

  // User types job description while loading
  doc.getElementById('targetTitle').value = 'Staff Backend Engineer';
  doc.getElementById('jobDescription').value = 'Looking for Node.js and SQL experience.';

  // First attempt fails
  resolveFetch({ ok: false, json: async () => ({}) });
  const firstResult = await initPromise;
  assert.equal(firstResult, false);
  assert.equal(controller.state.profileStatus, 'error');
  assert.equal(doc.getElementById('generateCv').disabled, true);
  assert.equal(doc.getElementById('retryProfile').hidden, false);
  assert.equal(doc.getElementById('emptyRetryProfile').hidden, false);
  assert.equal(doc.getElementById('jobDescription').value, 'Looking for Node.js and SQL experience.');

  // Retry succeeds and preserves entered job text
  const retryResult = await controller.loadProfile({ focusOnFailure: true });
  assert.equal(retryResult, true);
  assert.equal(controller.state.profileStatus, 'ready');
  assert.equal(doc.getElementById('generateCv').disabled, false);
  assert.equal(doc.getElementById('retryProfile').hidden, true);
  assert.equal(doc.getElementById('jobDescription').value, 'Looking for Node.js and SQL experience.');
  assert.equal(doc.getElementById('targetTitle').value, 'Staff Backend Engineer');
});

test('empty factual profile disables generation and explains interview profile import behavior', async () => {
  const doc = createMockDoc();
  const controller = createCvController({
    doc,
    storage: createStorage(),
    fetchImpl: async () => ({
      ok: true,
      json: async () => ({ identity: { name: '' }, experiences: [] }),
    }),
  });

  const ok = await controller.init();
  assert.equal(ok, false);
  assert.equal(controller.state.profileStatus, 'empty');
  assert.equal(doc.getElementById('generateCv').disabled, true);
  assert.equal(doc.getElementById('retryProfile').hidden, false);
  assert.match(doc.getElementById('profileStatusMessage').textContent, /Importar um perfil de entrevista/i);
  assert.match(doc.getElementById('emptyPreviewMessage').textContent, /Importar um perfil de entrevista/i);
});

test('empty job description shows validation feedback and keeps export disabled', async () => {
  const doc = createMockDoc();
  const controller = createCvController({
    doc,
    storage: createStorage(),
    fetchImpl: async () => ({ ok: true, json: async () => syntheticProfile() }),
  });
  await controller.init();

  const generated = await controller.generate();
  assert.equal(generated, false);
  assert.equal(doc.getElementById('jobDescription').focused, true);
  assert.equal(doc.getElementById('jobDescription').validityReported, true);
  assert.equal(doc.getElementById('printCv').disabled, true);
  assert.equal(doc.getElementById('editCv').disabled, true);
  assert.match(doc.getElementById('generationStatus').className, /error/);
});

test('generation paints pending UI before synchronous tailoring, prevents duplicate clicks, and preserves preview on error', async () => {
  const doc = createMockDoc();
  const order = [];
  let releasePaint;
  let tailorCalls = 0;
  let shouldThrow = false;

  const controller = createCvController({
    doc,
    storage: createStorage(),
    fetchImpl: async () => ({ ok: true, json: async () => syntheticProfile() }),
    schedulePaint: () => {
      order.push('paint');
      return new Promise(resolve => { releasePaint = resolve; });
    },
    tailor: (profile, opts) => {
      order.push('tailor');
      tailorCalls++;
      if (shouldThrow) throw new Error('internal tailor error C:\\secret\\path');
      return {
        ...profile,
        identity: { ...profile.identity, title: opts.targetTitle || profile.identity.defaultTitle },
        analysis: { items: [], conflicts: [], qualityFocused: false },
        keywords: { recovered: [] },
      };
    },
  });

  await controller.init();
  doc.getElementById('jobDescription').value = 'Node.js backend role';

  const firstGen = controller.generate();
  // Pending UI is active immediately before tailor runs
  assert.equal(doc.getElementById('generateCv').disabled, true);
  assert.equal(doc.getElementById('generateCv').getAttribute('aria-busy'), 'true');
  assert.match(doc.getElementById('generationStatus').className, /loading/);
  assert.equal(tailorCalls, 0);

  // Duplicate click while pending is ignored
  const duplicateGen = await controller.generate();
  assert.equal(duplicateGen, false);
  assert.equal(tailorCalls, 0);

  releasePaint();
  const ok = await firstGen;
  assert.equal(ok, true);
  assert.deepEqual(order, ['paint', 'tailor']);
  assert.equal(tailorCalls, 1);
  assert.equal(doc.getElementById('cvPreview').hidden, false);
  assert.equal(doc.getElementById('emptyPreview').hidden, true);
  assert.equal(doc.getElementById('printCv').disabled, false);
  assert.equal(doc.getElementById('editCv').disabled, false);

  // Subsequent failure preserves last successful preview and entered job text
  const previousCv = controller.state.cv;
  shouldThrow = true;
  const secondGen = controller.generate();
  releasePaint();
  const failed = await secondGen;
  assert.equal(failed, false);
  assert.equal(controller.state.cv, previousCv);
  assert.equal(doc.getElementById('cvPreview').hidden, false);
  assert.equal(doc.getElementById('jobDescription').value, 'Node.js backend role');
  assert.match(doc.getElementById('generationStatus').className, /error/);
  assert.equal(doc.getElementById('generationStatus').textContent.includes('C:\\secret'), false);
  assert.equal(doc.getElementById('printCv').disabled, false);
});

test('PDF export prevents duplicate requests, recovers after failure, and succeeds on retry', async () => {
  const doc = createMockDoc();
  let pdfAttempts = 0;
  let resolveFirstPdf;

  const controller = createCvController({
    doc,
    storage: createStorage(),
    urlApi: { createObjectURL: () => 'blob:synthetic', revokeObjectURL: () => {} },
    schedulePaint: async () => {},
    fetchImpl: async url => {
      if (url === '/api/cv/profile') return { ok: true, json: async () => syntheticProfile() };
      pdfAttempts++;
      if (pdfAttempts === 1) {
        return new Promise(resolve => { resolveFirstPdf = resolve; });
      }
      return { ok: true, blob: async () => new Blob(['%PDF-1.4']) };
    },
  });

  await controller.init();
  doc.getElementById('jobDescription').value = 'Backend Engineer Node.js';
  await controller.generate();

  const firstExport = controller.downloadPdf();
  assert.equal(doc.getElementById('printCv').disabled, true);
  assert.equal(doc.getElementById('printCv').getAttribute('aria-busy'), 'true');
  assert.equal(doc.getElementById('generateCv').disabled, true);
  assert.equal(doc.getElementById('editCv').disabled, true);

  // Duplicate export click is ignored
  assert.equal(await controller.downloadPdf(), false);
  assert.equal(pdfAttempts, 1);

  // First export fails with internal-looking message -> sanitized and controls recover
  resolveFirstPdf({
    ok: false,
    json: async () => ({ error: 'Failed at C:\\Users\\dev\\secret.json' }),
  });
  assert.equal(await firstExport, false);
  assert.match(doc.getElementById('exportStatus').className, /error/);
  assert.equal(doc.getElementById('exportStatus').textContent.includes('C:\\Users'), false);
  assert.equal(doc.getElementById('printCv').disabled, false);
  assert.equal(doc.getElementById('generateCv').disabled, false);
  assert.equal(doc.getElementById('editCv').disabled, false);
  assert.equal(doc.getElementById('cvPreview').hidden, false);

  // Retry succeeds
  assert.equal(await controller.downloadPdf(), true);
  assert.match(doc.getElementById('exportStatus').className, /success/);
  assert.equal(doc.getElementById('printCv').disabled, false);
});

test('spinner threshold avoids flashing on fast generation and shows spinner on slower async generation', async () => {
  const doc = createMockDoc();
  let mode = 'fast';
  const controller = createCvController({
    doc,
    storage: createStorage(),
    spinnerDelayMs: 25,
    fetchImpl: async () => ({ ok: true, json: async () => syntheticProfile() }),
    tailorAsync: async (profile, opts) => {
      if (mode === 'slow') await new Promise(resolve => setTimeout(resolve, 60));
      return {
        ...profile,
        identity: { ...profile.identity, title: opts.targetTitle || profile.identity.defaultTitle },
        analysis: { items: [], conflicts: [], qualityFocused: false },
        keywords: { recovered: [] },
      };
    },
  });

  await controller.init();
  doc.getElementById('jobDescription').value = 'Node.js backend role';

  // Fast generation completes before threshold without adding show-spinner
  assert.equal(await controller.generate(), true);
  assert.equal(doc.getElementById('generationStatus').classList.contains('show-spinner'), false);

  // Slow generation triggers show-spinner while pending, then clears it
  mode = 'slow';
  const slowPromise = controller.generate();
  await new Promise(resolve => setTimeout(resolve, 35));
  assert.equal(doc.getElementById('generationStatus').classList.contains('show-spinner'), true);
  assert.equal(await slowPromise, true);
  assert.equal(doc.getElementById('generationStatus').classList.contains('show-spinner'), false);
  assert.match(doc.getElementById('generationStatus').className, /success/);
});

test('createWorkerTailor resolves worker responses and resets on worker error', async () => {
  let terminated = 0;
  let workerCount = 0;
  let shouldError = false;
  const tailorWorker = createWorkerTailor(() => {
    workerCount++;
    const listeners = new Map();
    return {
      addEventListener(type, fn) {
        if (!listeners.has(type)) listeners.set(type, []);
        listeners.get(type).push(fn);
      },
      postMessage(payload) {
        queueMicrotask(() => {
          if (shouldError) {
            for (const fn of listeners.get('error') || []) fn(new Error('boom'));
          } else {
            for (const fn of listeners.get('message') || []) fn({ data: { id: payload.id, ok: true, cv: { ok: true } } });
          }
        });
      },
      terminate() { terminated++; },
    };
  });

  const ok = await tailorWorker({ identity: { name: 'Pat Example' } }, { job: 'Node.js' });
  assert.deepEqual(ok, { ok: true });
  assert.equal(workerCount, 1);

  shouldError = true;
  await assert.rejects(() => tailorWorker({ identity: { name: 'Pat Example' } }, { job: 'Node.js' }));
  assert.equal(terminated, 1);

  shouldError = false;
  const recovered = await tailorWorker({ identity: { name: 'Pat Example' } }, { job: 'Node.js' });
  assert.deepEqual(recovered, { ok: true });
  assert.equal(workerCount, 2);
});

test('blocking factual validation errors prevent PDF export while gaps still allow export; optional AI refine handles rejection safely', async () => {
  const doc = createMockDoc();
  let pdfCalled = 0;
  let blockDraft = true;
  const controller = createCvController({
    doc,
    storage: createStorage(),
    urlApi: { createObjectURL: () => 'blob:synthetic', revokeObjectURL: () => {} },
    schedulePaint: async () => {},
    tailor: (profile) => ({
      ...profile,
      identity: { ...profile.identity, title: profile.identity.defaultTitle },
      analysis: { items: [], conflicts: [], qualityFocused: false },
      keywords: { recovered: [] },
      validation: blockDraft
        ? { ok: false, canExport: false, blocking: [{ code: 'fabricated_requirement_claim', message: 'Unsupported tech Sybase found.' }], warnings: [], gaps: [], suggestions: [] }
        : { ok: true, canExport: true, blocking: [], warnings: [], gaps: [{ code: 'unsupported_requirement', label: 'Sybase', blocksExport: false }], suggestions: [] },
    }),
    fetchImpl: async (url) => {
      if (url === '/api/cv/profile') return { ok: true, json: async () => syntheticProfile() };
      if (url === '/api/cv/align') {
        return {
          ok: true,
          json: async () => ({
            cv: {
              ...syntheticProfile(),
              identity: { ...syntheticProfile().identity, title: 'Senior Backend Engineer' },
              analysis: { items: [], conflicts: [], qualityFocused: false },
              keywords: { recovered: [] },
              validation: { ok: true, canExport: true, blocking: [], warnings: [], gaps: [], suggestions: [] },
            },
            aiRefinement: { usedAi: false, appliedFields: [], rejectedClaims: [{ field: 'professionalSummary', reasons: ['Unsupported tech'] }] },
          }),
        };
      }
      pdfCalled++;
      return { ok: true, blob: async () => new Blob(['%PDF-1.4']) };
    },
  });

  await controller.init();
  doc.getElementById('jobDescription').value = 'Backend role requiring Sybase and Node.js';
  await controller.generate();

  // Blocking factual violation prevents export
  assert.equal(await controller.downloadPdf(), false);
  assert.equal(pdfCalled, 0);
  assert.match(doc.getElementById('exportStatus').className, /error/);

  // Optional AI refine runs and reports rejected claims cleanly while updating to verified CV
  assert.equal(await controller.refineWithAi(), false);
  assert.match(doc.getElementById('generationStatus').textContent, /validação factual/i);

  // Truthful CV with non-blocking gaps exports normally
  blockDraft = false;
  await controller.generate();
  assert.equal(await controller.downloadPdf(), true);
  assert.equal(pdfCalled, 1);
});

test('F04 & F08 in UI controller: editing employer blocks export, fallback AI preserves manual edits, and stale job-change responses are discarded', async () => {
  const doc = createMockDoc();
  let pdfCalled = 0;
  let alignMode = 'fallback';
  let releaseAlign;

  const controller = createCvController({
    doc,
    storage: createStorage(),
    urlApi: { createObjectURL: () => 'blob:synthetic', revokeObjectURL: () => {} },
    schedulePaint: async () => {},
    fetchImpl: async (url) => {
      if (url === '/api/cv/profile') return { ok: true, json: async () => syntheticProfile() };
      if (url === '/api/cv/align') {
        if (alignMode === 'delayed') {
          return new Promise(resolve => { releaseAlign = resolve; });
        }
        return {
          ok: true,
          json: async () => ({
            cv: {
              ...syntheticProfile(),
              professionalSummary: 'Recalculated server summary that must not overwrite manual edit on fallback.',
              validation: { ok: true, canExport: true, blocking: [], warnings: [], gaps: [], suggestions: [] },
            },
            aiRefinement: { usedAi: false, appliedFields: [], rejectedClaims: [{ field: 'professionalSummary', reasons: ['Rejected'] }] },
          }),
        };
      }
      pdfCalled++;
      return { ok: true, blob: async () => new Blob(['%PDF-1.4']) };
    },
  });

  await controller.init();
  doc.getElementById('jobDescription').value = 'Backend Engineer\nRequirements\n- Node.js and SQL';
  await controller.generate();

  // F08: User edits summary manually, then triggers refineWithAi which falls back -> manual sentinel MUST stay intact
  const summaryEl = doc.getElementById('cvPreview').querySelector('.cv-summary');
  assert.ok(summaryEl);
  summaryEl.textContent = 'Manual sentinel edit preserved by user.';
  assert.equal(await controller.refineWithAi(), false);
  assert.equal(doc.getElementById('cvPreview').querySelector('.cv-summary').textContent, 'Manual sentinel edit preserved by user.');

  // Allowed manual summary edit still exports normally
  assert.equal(await controller.downloadPdf(), true);
  assert.equal(pdfCalled, 1);

  // F04: Tampering employer name on the same rendered experience item blocks export via live validation
  const companyEl = doc.getElementById('cvPreview').querySelector('.experience-company');
  assert.ok(companyEl);
  companyEl.textContent = 'Other Labs Tampered | Remote';
  assert.equal(await controller.downloadPdf(), false);
  assert.equal(pdfCalled, 1);
  assert.match(doc.getElementById('exportStatus').className, /error/);

  // Restore valid employer and verify stale response is ignored if job changes mid-flight (F08)
  companyEl.textContent = 'Example Co | Remote';
  alignMode = 'delayed';
  const pendingRefine = controller.refineWithAi();
  doc.getElementById('jobDescription').value = 'Completely different role description';
  releaseAlign({
    ok: true,
    json: async () => ({
      cv: {
        ...syntheticProfile(),
        professionalSummary: 'Stale AI summary from previous job.',
      },
      aiRefinement: { status: 'applied', usedAi: true, appliedFields: ['professionalSummary'], rejectedClaims: [] },
    }),
  });
  assert.equal(await pendingRefine, false);
  assert.equal(doc.getElementById('cvPreview').querySelector('.cv-summary').textContent, 'Manual sentinel edit preserved by user.');
});

test('N04: refineWithAi locks preview editing immediately, discards stale responses on editRevision/profileSeq changes, blocks duplicate calls, and renders explicit AI statuses and strategic warnings', async () => {
  const doc = createMockDoc();
  let alignCalls = 0;
  let releaseAlign;
  let nextMode = 'delayed_applied';

  const controller = createCvController({
    doc,
    storage: createStorage(),
    urlApi: { createObjectURL: () => 'blob:synthetic', revokeObjectURL: () => {} },
    schedulePaint: async () => {},
    fetchImpl: async (url) => {
      if (url === '/api/cv/profile') return { ok: true, json: async () => syntheticProfile() };
      if (url === '/api/cv/align') {
        alignCalls++;
        if (nextMode === 'delayed_applied') {
          return new Promise(resolve => { releaseAlign = resolve; });
        }
        if (nextMode === 'unavailable') {
          return {
            ok: true,
            json: async () => ({
              cv: syntheticProfile(),
              aiRefinement: { status: 'unavailable', usedAi: false, appliedFields: [], rejectedClaims: [] },
            }),
          };
        }
        return {
          ok: true,
          json: async () => ({
            cv: {
              ...syntheticProfile(),
              professionalSummary: 'Approved evidence-constrained summary.',
              validation: {
                ok: true,
                canExport: true,
                blocking: [],
                warnings: [],
                strategicWarnings: [{ code: 'underdeveloped_strategic_summary', message: 'Resumo pode destacar mais evidências.' }],
                gaps: [],
                suggestions: [],
              },
            },
            aiRefinement: { status: 'applied', usedAi: true, appliedFields: ['professionalSummary'], rejectedClaims: [] },
          }),
        };
      }
      return { ok: true, blob: async () => new Blob(['%PDF-1.4']) };
    },
  });

  await controller.init();
  doc.getElementById('jobDescription').value = 'Senior Backend Engineer\nRequirements\n- Node.js and SQL';
  await controller.generate();

  // Enable manual editing before starting refineWithAi -> MUST lock editing immediately!
  doc.getElementById('editCv').dispatch('click');
  assert.equal(controller.state.editing, true);
  assert.equal(doc.getElementById('cvPreview').contentEditable, 'true');

  const firstRefine = controller.refineWithAi();
  assert.equal(controller.state.editing, false, 'Editing must be locked during async AI refinement');
  assert.equal(doc.getElementById('cvPreview').contentEditable, 'false');
  assert.equal(doc.getElementById('editCv').disabled, true);
  assert.equal(doc.getElementById('refineCvAi').disabled, true);
  assert.equal(alignCalls, 1);

  // Duplicate concurrent call is ignored
  assert.equal(await controller.refineWithAi(), false);
  assert.equal(alignCalls, 1);

  // Simulate mid-flight input mutation (editRevision changes) -> stale AI response MUST be discarded
  const summaryBefore = doc.getElementById('cvPreview').querySelector('.cv-summary').textContent;
  doc.getElementById('cvPreview').dispatch('input');
  releaseAlign({
    ok: true,
    json: async () => ({
      cv: { ...syntheticProfile(), professionalSummary: 'Late AI response after editRevision bump.' },
      aiRefinement: { status: 'applied', usedAi: true, appliedFields: ['professionalSummary'], rejectedClaims: [] },
    }),
  });
  assert.equal(await firstRefine, false);
  assert.equal(doc.getElementById('cvPreview').querySelector('.cv-summary').textContent, summaryBefore);

  // Unavailable status renders explicit message and preserves preview
  nextMode = 'unavailable';
  assert.equal(await controller.refineWithAi(), false);
  assert.match(doc.getElementById('generationStatus').textContent, /IA local indisponível/i);
  assert.equal(doc.getElementById('cvPreview').querySelector('.cv-summary').textContent, summaryBefore);

  // Applied status updates summary cleanly and displays non-blocking strategic warnings in qualityGate
  nextMode = 'applied_with_warning';
  assert.equal(await controller.refineWithAi(), true);
  assert.match(doc.getElementById('generationStatus').textContent, /evidências aprovadas/i);
  assert.equal(doc.getElementById('cvPreview').querySelector('.cv-summary').textContent, 'Approved evidence-constrained summary.');
  const gateText = JSON.stringify(doc.getElementById('qualityGate').children);
  assert.match(gateText, /Aviso estratégico: underdeveloped_strategic_summary/);
});

test('Non-destructive AI outcomes in UI: degraded, equivalent, and manual summary edits are preserved safely', async () => {
  const doc = createMockDoc();
  let mode = 'degraded';
  const controller = createCvController({
    doc,
    storage: createStorage(),
    urlApi: { createObjectURL: () => 'blob:synthetic', revokeObjectURL: () => {} },
    schedulePaint: async () => {},
    fetchImpl: async (url) => {
      if (url === '/api/cv/profile') return { ok: true, json: async () => syntheticProfile() };
      if (url === '/api/cv/align') {
        if (mode === 'degraded') {
          return {
            ok: true,
            json: async () => ({
              cv: syntheticProfile(),
              aiRefinement: { status: 'rejected', outcome: 'degraded', usedAi: false, fallbackReason: 'degraded_strategic_coverage', rejectedClaims: [{ field: 'professionalSummary', reasons: ['Reduced coverage'] }] },
            }),
          };
        }
        if (mode === 'equivalent') {
          return {
            ok: true,
            json: async () => ({
              cv: syntheticProfile(),
              aiRefinement: { status: 'fallback', outcome: 'equivalent', usedAi: false, fallbackReason: 'equivalent_summary', rejectedClaims: [] },
            }),
          };
        }
        return {
          ok: true,
          json: async () => ({
            cv: { ...syntheticProfile(), professionalSummary: 'Server improved summary.' },
            aiRefinement: { status: 'applied', outcome: 'improved', usedAi: true, appliedFields: ['professionalSummary'], rejectedClaims: [] },
          }),
        };
      }
      return { ok: true, blob: async () => new Blob(['%PDF-1.4']) };
    },
  });

  await controller.init();
  doc.getElementById('jobDescription').value = 'Senior Backend Engineer\nRequirements\n- Node.js and SQL';
  await controller.generate();

  // User edits summary manually
  const summaryEl = doc.getElementById('cvPreview').querySelector('.cv-summary');
  summaryEl.textContent = 'Custom user-crafted manual summary.';

  // 1. Degraded refinement rejected -> manual edit preserved + explicit degraded message
  mode = 'degraded';
  assert.equal(await controller.refineWithAi(), false);
  assert.equal(doc.getElementById('cvPreview').querySelector('.cv-summary').textContent, 'Custom user-crafted manual summary.');
  assert.match(doc.getElementById('generationStatus').textContent, /cobertura estratégica/i);

  // 2. Equivalent refinement -> manual edit preserved + explicit equivalent message
  mode = 'equivalent';
  assert.equal(await controller.refineWithAi(), false);
  assert.equal(doc.getElementById('cvPreview').querySelector('.cv-summary').textContent, 'Custom user-crafted manual summary.');
  assert.match(doc.getElementById('generationStatus').textContent, /não identificou melhoria relevante/i);

  // 3. Even when server returns applied improvement against deterministic baseline, manual summary edit is NOT silently overwritten
  mode = 'applied';
  assert.equal(await controller.refineWithAi(), false);
  assert.equal(doc.getElementById('cvPreview').querySelector('.cv-summary').textContent, 'Custom user-crafted manual summary.');
  assert.match(doc.getElementById('generationStatus').textContent, /edição manual no resumo foi preservada/i);
});
