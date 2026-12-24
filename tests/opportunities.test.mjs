import test from 'node:test';
import assert from 'node:assert/strict';
import './support/force-generic.mjs';
import {
  STORAGE_KEY,
  SCHEMA_VERSION,
  OPPORTUNITY_LIMITS,
  MANUAL_OVERRIDE_VALUE,
  validateOpportunityUrl,
  validateOpportunityInput,
  createOpportunityRecord,
  updateOpportunityRecord,
  loadOpportunitiesState,
  saveOpportunitiesState,
  filterOpportunities,
  createOpportunityController,
} from '../public/opportunities.mjs';
import { createCvController } from '../public/cv.js';
import { bootAnswerApp } from './support/answer-harness.mjs';
import { RESUME, PLAYBOOK } from './support/synthetic-profile.mjs';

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
    dataset: {},
    style: {},
    children,
    focused: false,
    closed: false,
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
      for (const fn of listeners.get(type) || []) {
        fn({ currentTarget: node, preventDefault() {}, ...event });
      }
    },
    focus() { node.focused = true; },
    close() { node.closed = true; },
  };
  return node;
}

function createOpportunityMockDoc() {
  const ids = [
    'activeOpportunitySelect',
    'opportunityStateBadge',
    'toggleOpportunityPanelBtn',
    'opportunityCount',
    'opportunityConfirmBar',
    'opportunityConfirmMessage',
    'opportunityConfirmAcceptBtn',
    'opportunityConfirmCancelBtn',
    'opportunityPanel',
    'opportunityFeedback',
    'opportunitySearch',
    'showArchivedOpportunities',
    'opportunityEmptyState',
    'opportunityList',
    'opportunityForm',
    'opportunityFormTitle',
    'opportunityFormState',
    'oppCompany',
    'oppTitle',
    'oppSeniority',
    'oppWorkModel',
    'oppLanguage',
    'oppUrl',
    'oppDescription',
    'oppNotes',
    'saveAndActivateOpportunityBtn',
    'saveOpportunityBtn',
    'newOpportunityBtn',
    'settingsOpportunityHint',
    'openOpportunitiesFromSettings',
    'saveJobAsOpportunityBtn',
    'settingsDialog',
    'job',
  ];
  const map = new Map(ids.map(id => [id, makeElement('div', id)]));
  map.get('opportunityPanel').hidden = true;
  map.get('opportunityConfirmBar').hidden = true;
  map.get('opportunityFeedback').hidden = true;

  return {
    getElementById: id => map.get(id) || null,
    createElement: tag => makeElement(tag),
    createTextNode: text => ({ tagName: '#text', textContent: String(text) }),
    elements: map,
  };
}

function createStorage(initial = {}) {
  const data = new Map(Object.entries(initial));
  return {
    data,
    getItem: key => (data.has(key) ? data.get(key) : null),
    setItem: (key, val) => data.set(key, String(val)),
    removeItem: key => data.delete(key),
  };
}

function collectText(node) {
  if (!node) return '';
  const own = typeof node.textContent === 'string' ? node.textContent : '';
  const nested = Array.isArray(node.children) ? node.children.map(collectText).join(' ') : '';
  return `${own} ${nested}`.trim();
}

function findButtonByText(root, label) {
  if (!root) return null;
  if (root.tagName === 'BUTTON' && root.textContent === label) return root;
  for (const child of root.children || []) {
    const found = findButtonByText(child, label);
    if (found) return found;
  }
  return null;
}

test('1. creates two independent opportunities without JSON and keeps generic default empty', () => {
  const doc = createOpportunityMockDoc();
  const storage = createStorage();
  const sessionStore = createStorage();
  const controller = createOpportunityController({ doc, storage, sessionStore });

  // Generic default starts empty
  controller.init();
  assert.equal(controller.state.items.length, 0);
  assert.equal(controller.state.activeOpportunityId, null);
  assert.equal(doc.getElementById('job').value, '');
  assert.equal(doc.getElementById('opportunityEmptyState').hidden, false);

  // Create Opportunity A via form fields
  doc.getElementById('oppCompany').value = 'Northwind Cloud Fictional';
  doc.getElementById('oppTitle').value = 'Senior Backend Engineer';
  doc.getElementById('oppDescription').value = 'Design resilient C# and PostgreSQL invoicing services.';
  doc.getElementById('oppSeniority').value = 'Senior';
  doc.getElementById('oppWorkModel').value = 'Remote';
  doc.getElementById('oppLanguage').value = 'en';
  doc.getElementById('oppUrl').value = 'https://jobs.example.invalid/northwind-backend';
  doc.getElementById('oppNotes').value = 'Technical interview scheduled with platform lead.';

  const savedA = controller.saveOpportunity({ activate: false });
  assert.equal(savedA.ok, true);

  // Start new and create Opportunity B
  assert.equal(controller.startNewOpportunity(), true);
  doc.getElementById('oppCompany').value = 'Contoso Payments Synthetic';
  doc.getElementById('oppTitle').value = 'Staff Distributed Systems Engineer';
  doc.getElementById('oppDescription').value = 'Build event-driven Go and Kafka payment pipelines.';
  doc.getElementById('oppSeniority').value = 'Staff / Principal';
  doc.getElementById('oppWorkModel').value = 'Hybrid';
  doc.getElementById('oppLanguage').value = 'pt';

  const savedB = controller.saveOpportunity({ activate: false });
  assert.equal(savedB.ok, true);

  assert.equal(controller.state.items.length, 2);
  assert.notEqual(savedA.record.id, savedB.record.id);
  assert.equal(doc.getElementById('opportunityCount').textContent, '2');
  assert.equal(doc.getElementById('opportunityEmptyState').hidden, true);
  assert.equal(doc.getElementById('opportunityList').children.length, 2);
});

test('2 & 3. edits opportunity A without affecting B, persists to localStorage, and reloads in the same browser profile', () => {
  const doc1 = createOpportunityMockDoc();
  const sharedProfileStorage = createStorage();
  const otherProfileStorage = createStorage();
  const c1 = createOpportunityController({ doc: doc1, storage: sharedProfileStorage });
  c1.init();

  doc1.getElementById('oppCompany').value = 'Alpha Synthetic Labs';
  doc1.getElementById('oppTitle').value = 'Backend Developer';
  doc1.getElementById('oppDescription').value = 'Original Alpha description with Node.js.';
  const resA = c1.saveOpportunity();

  c1.startNewOpportunity();
  doc1.getElementById('oppCompany').value = 'Beta Fictional Systems';
  doc1.getElementById('oppTitle').value = 'Platform Engineer';
  doc1.getElementById('oppDescription').value = 'Original Beta description with Kubernetes.';
  const resB = c1.saveOpportunity();

  // Edit Opportunity A
  assert.equal(c1.startEditOpportunity(resA.record.id), true);
  doc1.getElementById('oppTitle').value = 'Senior Backend Developer';
  doc1.getElementById('oppDescription').value = 'Updated Alpha description with Node.js and GraphQL.';
  const updatedA = c1.saveOpportunity();
  assert.equal(updatedA.ok, true);

  // Select Opportunity A as active before browser restart
  assert.equal(c1.selectActiveOpportunity(resA.record.id), true);

  // Simulate browser restart on the SAME profile
  const doc2 = createOpportunityMockDoc();
  const c2 = createOpportunityController({ doc: doc2, storage: sharedProfileStorage });
  c2.init();

  assert.equal(c2.state.items.length, 2);
  const reloadedA = c2.state.items.find(item => item.id === resA.record.id);
  const reloadedB = c2.state.items.find(item => item.id === resB.record.id);
  assert.equal(reloadedA.title, 'Senior Backend Developer');
  assert.equal(reloadedA.description, 'Updated Alpha description with Node.js and GraphQL.');
  assert.equal(reloadedB.title, 'Platform Engineer');
  assert.equal(reloadedB.description, 'Original Beta description with Kubernetes.');
  assert.equal(c2.state.activeOpportunityId, resA.record.id);
  assert.equal(doc2.getElementById('job').value, 'Updated Alpha description with Node.js and GraphQL.');

  // Separate browser profile remains completely isolated and empty
  const docOther = createOpportunityMockDoc();
  const cOther = createOpportunityController({ doc: docOther, storage: otherProfileStorage });
  cOther.init();
  assert.equal(cOther.state.items.length, 0);
  assert.equal(cOther.state.activeOpportunityId, null);
  assert.equal(docOther.getElementById('job').value, '');
});

test('4, 5 & 6. selects active opportunity, binds to #job and sessionStorage, switches cleanly, and supports manual mode', () => {
  const doc = createOpportunityMockDoc();
  const storage = createStorage();
  const sessionStore = createStorage();
  const contextChanges = [];
  const controller = createOpportunityController({
    doc,
    storage,
    sessionStore,
    onJobContextChange: (desc, record) => contextChanges.push({ desc, id: record?.id || null }),
  });
  controller.init();

  // Create A and B
  doc.getElementById('oppCompany').value = 'Vaga A Corp';
  doc.getElementById('oppTitle').value = 'Engineer A';
  doc.getElementById('oppDescription').value = 'Job context A only: C# and SQL Server.';
  const a = controller.saveOpportunity().record;

  controller.startNewOpportunity();
  doc.getElementById('oppCompany').value = 'Vaga B Corp';
  doc.getElementById('oppTitle').value = 'Engineer B';
  doc.getElementById('oppDescription').value = 'Job context B only: TypeScript and React.';
  const b = controller.saveOpportunity().record;

  // Select A
  assert.equal(controller.selectActiveOpportunity(a.id), true);
  assert.equal(doc.getElementById('job').value, 'Job context A only: C# and SQL Server.');
  assert.equal(sessionStore.getItem('interviewLab.job'), 'Job context A only: C# and SQL Server.');
  assert.equal(doc.getElementById('activeOpportunitySelect').value, a.id);
  assert.equal(doc.getElementById('opportunityStateBadge').textContent, 'Vaga ativa');

  // Switch to B -> no content from A remains
  assert.equal(controller.selectActiveOpportunity(b.id), true);
  assert.equal(doc.getElementById('job').value, 'Job context B only: TypeScript and React.');
  assert.equal(doc.getElementById('job').value.includes('C#'), false);
  assert.equal(sessionStore.getItem('interviewLab.job'), 'Job context B only: TypeScript and React.');
  assert.equal(doc.getElementById('activeOpportunitySelect').value, b.id);

  // Editing active opportunity B updates #job immediately
  controller.startEditOpportunity(b.id);
  doc.getElementById('oppDescription').value = 'Job context B updated: TypeScript, React, and Playwright.';
  controller.saveOpportunity();
  assert.equal(doc.getElementById('job').value, 'Job context B updated: TypeScript, React, and Playwright.');

  // Switch to "No active opportunity" (manual mode)
  assert.equal(controller.selectActiveOpportunity(null), true);
  assert.equal(controller.state.activeOpportunityId, null);
  assert.equal(doc.getElementById('job').value, '');
  assert.equal(sessionStore.getItem('interviewLab.job'), null);
  assert.equal(doc.getElementById('opportunityStateBadge').textContent, 'Sem vaga ativa');

  // Manual entry in #job works and updates state badge without mutating saved opportunities
  doc.getElementById('job').value = 'Manually pasted job description without saving an opportunity.';
  doc.getElementById('job').dispatch('input');
  assert.equal(doc.getElementById('opportunityStateBadge').textContent, 'Modo manual (com vaga)');
  assert.equal(controller.state.items.length, 2);

  // Can prefill a new opportunity from the manual #job text
  controller.createFromCurrentJob();
  assert.equal(doc.getElementById('oppDescription').value, 'Manually pasted job description without saving an opportunity.');
  assert.equal(contextChanges.length >= 4, true);
});

test('5b. search filter and archive/restore lifecycle work cleanly', () => {
  const doc = createOpportunityMockDoc();
  const storage = createStorage();
  const controller = createOpportunityController({ doc, storage });
  controller.init();

  doc.getElementById('oppCompany').value = 'FinTech One';
  doc.getElementById('oppTitle').value = 'DotNet Lead';
  doc.getElementById('oppDescription').value = 'Payments and ledger domain';
  const first = controller.saveOpportunity({ activate: true }).record;

  controller.startNewOpportunity();
  doc.getElementById('oppCompany').value = 'HealthTech Two';
  doc.getElementById('oppTitle').value = 'Frontend Architect';
  doc.getElementById('oppDescription').value = 'Design systems and accessibility';
  const second = controller.saveOpportunity().record;

  // Search filter
  doc.getElementById('opportunitySearch').value = 'ledger';
  doc.getElementById('opportunitySearch').dispatch('input');
  assert.equal(doc.getElementById('opportunityList').children.length, 1);
  assert.equal(doc.getElementById('opportunityList').children[0].dataset.id, first.id);

  doc.getElementById('opportunitySearch').value = '';
  doc.getElementById('opportunitySearch').dispatch('input');
  assert.equal(doc.getElementById('opportunityList').children.length, 2);

  // Archiving the active opportunity deactivates it and hides it from default list and active selector
  assert.equal(controller.setArchivedOpportunity(first.id, true), true);
  assert.equal(controller.state.activeOpportunityId, null);
  assert.equal(doc.getElementById('job').value, '');
  assert.equal(doc.getElementById('opportunityList').children.length, 1);
  assert.equal(doc.getElementById('opportunityCount').textContent, '1');

  // Cannot select an archived opportunity as active
  assert.equal(controller.selectActiveOpportunity(first.id), false);

  // Show archived checkbox reveals archived opportunity
  doc.getElementById('showArchivedOpportunities').checked = true;
  doc.getElementById('showArchivedOpportunities').dispatch('change');
  assert.equal(doc.getElementById('opportunityList').children.length, 2);

  // Restore opportunity
  assert.equal(controller.setArchivedOpportunity(first.id, false), true);
  assert.equal(doc.getElementById('opportunityCount').textContent, '2');
  assert.equal(controller.selectActiveOpportunity(first.id), true);
  assert.equal(controller.state.activeOpportunityId, first.id);
  assert.ok(second.id);
});

test('7. handles corrupt records, prototype pollution, missing storage, and quota failures safely', () => {
  // Malformed JSON and invalid root structures fail closed to an empty safe state
  for (const raw of [
    '{corrupt json',
    'null',
    '[]',
    '{"version":999,"items":[]}',
    '{"version":1,"items":"not-an-array"}',
    '{"__proto__":{"polluted":true},"version":1,"items":[]}',
  ]) {
    const storage = createStorage({ [STORAGE_KEY]: raw });
    const loaded = loadOpportunitiesState(storage);
    assert.equal(loaded.items.length, 0, raw);
    assert.equal(loaded.activeOpportunityId, null, raw);
    assert.equal(loaded.corrupt, true, raw);
    assert.ok(loaded.warning, raw);
  }

  // Partially corrupt items array preserves valid items and drops invalid/unsafe ones
  const validRecord = createOpportunityRecord(
    { company: 'Safe Co', title: 'QA Lead', description: 'Playwright automation' },
    { id: 'opp_valid_1', now: '2026-11-19T10:00:00.000Z' },
  ).record;
  const mixedPayload = JSON.stringify({
    version: SCHEMA_VERSION,
    activeOpportunityId: 'opp_corrupt_id',
    items: [
      validRecord,
      { id: 'opp_corrupt_id', company: '', title: 'Missing Company' },
      { id: 'bad id with spaces', company: 'Bad ID', title: 'Role' },
      { id: 'opp_bad_url', company: 'Evil Co', title: 'Role', url: 'javascript:alert(1)' },
      validRecord, // duplicate ID should also be dropped
    ],
  });
  const partialStorage = createStorage({ [STORAGE_KEY]: mixedPayload });
  const partialLoaded = loadOpportunitiesState(partialStorage);
  assert.equal(partialLoaded.items.length, 1);
  assert.equal(partialLoaded.items[0].id, 'opp_valid_1');
  assert.equal(partialLoaded.activeOpportunityId, null);
  assert.equal(partialLoaded.corrupt, true);

  // Missing / unavailable storage degrades gracefully to in-memory session
  const docNoStorage = createOpportunityMockDoc();
  const cNoStorage = createOpportunityController({ doc: docNoStorage, storage: null });
  cNoStorage.init();
  assert.equal(cNoStorage.state.storageAvailable, false);
  docNoStorage.getElementById('oppCompany').value = 'Memory Only Co';
  docNoStorage.getElementById('oppTitle').value = 'Session Engineer';
  docNoStorage.getElementById('oppDescription').value = 'Works in memory when localStorage is blocked.';
  const memSaved = cNoStorage.saveOpportunity({ activate: true });
  assert.equal(memSaved.ok, true);
  assert.equal(memSaved.memoryOnly, true);
  assert.equal(docNoStorage.getElementById('job').value, 'Works in memory when localStorage is blocked.');

  // QuotaExceededError on save does NOT wipe existing stored data or user form input
  let throwQuota = false;
  const backing = createStorage();
  const quotaStorage = {
    getItem: k => backing.getItem(k),
    setItem: (k, v) => {
      if (throwQuota) {
        const err = new Error('QuotaExceededError');
        err.name = 'QuotaExceededError';
        throw err;
      }
      backing.setItem(k, v);
    },
  };
  const docQuota = createOpportunityMockDoc();
  const cQuota = createOpportunityController({ doc: docQuota, storage: quotaStorage });
  cQuota.init();
  docQuota.getElementById('oppCompany').value = 'Persisted Co';
  docQuota.getElementById('oppTitle').value = 'First Role';
  const firstSave = cQuota.saveOpportunity();
  assert.equal(firstSave.ok, true);

  // Next save hits quota error
  throwQuota = true;
  cQuota.startNewOpportunity();
  docQuota.getElementById('oppCompany').value = 'Unsaved Quota Co';
  docQuota.getElementById('oppTitle').value = 'Second Role';
  docQuota.getElementById('oppDescription').value = 'Important text user typed before quota error';
  const failedSave = cQuota.saveOpportunity();
  assert.equal(failedSave.ok, false);
  // Existing record in storage is intact
  const stillStored = loadOpportunitiesState(backing);
  assert.equal(stillStored.items.length, 1);
  assert.equal(stillStored.items[0].company, 'Persisted Co');
  // And the user's typed text in the form was not erased
  assert.equal(docQuota.getElementById('oppCompany').value, 'Unsaved Quota Co');
  assert.equal(docQuota.getElementById('oppDescription').value, 'Important text user typed before quota error');
});

test('8. validates required fields, max lengths, and rejects unsafe URLs without fetching', () => {
  // Missing required fields
  assert.equal(validateOpportunityInput({ company: '   ', title: 'Engineer' }).ok, false);
  assert.equal(validateOpportunityInput({ company: 'Acme', title: '' }).ok, false);

  // Oversized fields
  assert.equal(
    validateOpportunityInput({
      company: 'A'.repeat(OPPORTUNITY_LIMITS.company + 1),
      title: 'Engineer',
    }).ok,
    false,
  );
  assert.equal(
    validateOpportunityInput({
      company: 'Acme',
      title: 'B'.repeat(OPPORTUNITY_LIMITS.title + 1),
    }).ok,
    false,
  );
  assert.equal(
    validateOpportunityInput({
      company: 'Acme',
      title: 'Engineer',
      description: 'D'.repeat(OPPORTUNITY_LIMITS.description + 1),
    }).ok,
    false,
  );
  assert.equal(
    validateOpportunityInput({
      company: 'Acme',
      title: 'Engineer',
      notes: 'N'.repeat(OPPORTUNITY_LIMITS.notes + 1),
    }).ok,
    false,
  );

  // Unsafe URLs are rejected
  for (const unsafeUrl of [
    'javascript:alert(document.domain)',
    'JAVASCRIPT:evil()',
    'data:text/html,<script>alert(1)</script>',
    'vbscript:msgbox(1)',
    'file:///C:/Users/secret.txt',
    'ftp://files.example.com/job.txt',
    '://malformed',
    'http://',
    `https://example.com/${'a'.repeat(500)}`,
  ]) {
    const check = validateOpportunityUrl(unsafeUrl);
    assert.equal(check.ok, false, `Expected URL to be rejected: ${unsafeUrl}`);
  }

  // Safe http/https and empty URLs are accepted as inert strings
  assert.deepEqual(validateOpportunityUrl(''), { ok: true, value: '' });
  assert.deepEqual(
    validateOpportunityUrl('https://careers.example.invalid/jobs/42?ref=local'),
    { ok: true, value: 'https://careers.example.invalid/jobs/42?ref=local' },
  );
  assert.equal(
    updateOpportunityRecord(null, { company: 'Acme', title: 'Role' }).ok,
    false,
  );
});

test('9. protects against HTML and script injection (XSS) in all rendered fields', () => {
  const doc = createOpportunityMockDoc();
  const storage = createStorage();
  const controller = createOpportunityController({ doc, storage });
  controller.init();

  const xssCompany = '<img src=x onerror=alert("company")>';
  const xssTitle = '<script>alert("title")</script>';
  const xssDesc = '<svg onload=alert("desc")>Senior Role</svg>';
  const xssNotes = '<iframe src="javascript:alert(1)"></iframe>';

  doc.getElementById('oppCompany').value = xssCompany;
  doc.getElementById('oppTitle').value = xssTitle;
  doc.getElementById('oppDescription').value = xssDesc;
  doc.getElementById('oppNotes').value = xssNotes;
  doc.getElementById('oppUrl').value = 'https://example.invalid/jobs?q=<script>alert(1)</script>';

  const saved = controller.saveOpportunity({ activate: true });
  assert.equal(saved.ok, true);

  // Verify no script/img/svg/iframe DOM elements were created inside #opportunityList or #activeOpportunitySelect
  const listNode = doc.getElementById('opportunityList');
  const forbiddenTags = new Set(['SCRIPT', 'IMG', 'SVG', 'IFRAME']);
  const assertSafeTree = node => {
    assert.equal(forbiddenTags.has(node.tagName), false, `Unsafe tag created: ${node.tagName}`);
    assert.equal('innerHTML' in node, false, 'innerHTML must never be used');
    for (const child of node.children || []) assertSafeTree(child);
  };
  assertSafeTree(listNode);
  assertSafeTree(doc.getElementById('activeOpportunitySelect'));
  assert.match(collectText(listNode), /<script>alert\("title"\)<\/script>/);
});

test('10. prevents silent data loss on unsaved form edits, manual #job edits, and deletion', () => {
  const doc = createOpportunityMockDoc();
  const storage = createStorage();
  const controller = createOpportunityController({ doc, storage });
  controller.init();

  doc.getElementById('oppCompany').value = 'First Saved Co';
  doc.getElementById('oppTitle').value = 'Role 1';
  doc.getElementById('oppDescription').value = 'Saved description 1';
  const first = controller.saveOpportunity({ activate: true }).record;

  controller.startNewOpportunity();
  doc.getElementById('oppCompany').value = 'Second Saved Co';
  doc.getElementById('oppTitle').value = 'Role 2';
  doc.getElementById('oppDescription').value = 'Saved description 2';
  const second = controller.saveOpportunity().record;

  // Start editing First, modify description without saving
  controller.startEditOpportunity(first.id);
  assert.equal(controller.isFormDirty(), false);
  assert.equal(doc.getElementById('opportunityFormState').textContent, 'Salva');

  doc.getElementById('oppDescription').value = 'Unsaved edit to First description';
  doc.getElementById('oppDescription').dispatch('input');
  assert.equal(controller.isFormDirty(), true);
  assert.equal(doc.getElementById('opportunityFormState').textContent, 'Alterações não salvas');

  // Attempt to switch edit form to Second -> blocked by confirmation prompt
  assert.equal(controller.startEditOpportunity(second.id), false);
  assert.equal(doc.getElementById('opportunityConfirmBar').hidden, false);
  assert.equal(doc.getElementById('oppDescription').value, 'Unsaved edit to First description');

  // Cancel confirmation -> stays on First with unsaved edits preserved
  controller.cancelPendingAction();
  assert.equal(doc.getElementById('opportunityConfirmBar').hidden, true);
  assert.equal(controller.state.editingId, first.id);
  assert.equal(doc.getElementById('oppDescription').value, 'Unsaved edit to First description');

  // Attempt to click "Limpar / Nova" -> blocked by confirmation prompt
  assert.equal(controller.startNewOpportunity(), false);
  assert.equal(doc.getElementById('opportunityConfirmBar').hidden, false);
  // Accept confirmation -> resets form to new
  controller.confirmPendingAction();
  assert.equal(controller.state.editingId, null);
  assert.equal(doc.getElementById('oppDescription').value, '');

  // Manual edit in #job while First is active -> flagged and protected from silent overwrite when switching to Second
  doc.getElementById('job').value = 'Manual tweak in Ajustes textarea not yet saved';
  doc.getElementById('job').dispatch('input');
  assert.equal(controller.isManualJobModified(), true);
  assert.equal(doc.getElementById('opportunityStateBadge').textContent, 'Texto editado manualmente');

  assert.equal(controller.selectActiveOpportunity(second.id), false);
  assert.equal(doc.getElementById('opportunityConfirmBar').hidden, false);
  assert.equal(doc.getElementById('job').value, 'Manual tweak in Ajustes textarea not yet saved');

  // Cancel -> keeps manual edit and First selected
  controller.cancelPendingAction();
  assert.equal(controller.state.activeOpportunityId, first.id);
  assert.equal(doc.getElementById('job').value, 'Manual tweak in Ajustes textarea not yet saved');

  // Re-attempt and confirm -> switches to Second
  assert.equal(controller.selectActiveOpportunity(second.id), false);
  controller.confirmPendingAction();
  assert.equal(controller.state.activeOpportunityId, second.id);
  assert.equal(doc.getElementById('job').value, 'Saved description 2');

  // Delete Second requires explicit confirmation
  const cardSecond = doc.getElementById('opportunityList').children.find(c => c.dataset.id === second.id);
  const deleteBtn = findButtonByText(cardSecond, 'Excluir');
  assert.ok(deleteBtn);
  deleteBtn.dispatch('click');
  assert.equal(doc.getElementById('opportunityConfirmBar').hidden, false);
  assert.equal(controller.state.items.length, 2);

  // Cancel delete -> still 2 items
  controller.cancelPendingAction();
  assert.equal(controller.state.items.length, 2);

  // Confirm delete -> removes Second and clears active job
  deleteBtn.dispatch('click');
  controller.confirmPendingAction();
  assert.equal(controller.state.items.length, 1);
  assert.equal(controller.state.activeOpportunityId, null);
  assert.equal(doc.getElementById('job').value, '');
});

test('11. PR #8 grounding regressions: active opportunity job description never acts as candidate evidence', async () => {
  const doc = createOpportunityMockDoc();
  const storage = createStorage();
  const sessionStore = createStorage();
  const controller = createOpportunityController({ doc, storage, sessionStore });
  controller.init();

  // Create Opportunity A loaded with requirements the candidate does NOT possess
  doc.getElementById('oppCompany').value = 'CloudBank Synthetic';
  doc.getElementById('oppTitle').value = 'Principal Rust & AWS Architect';
  doc.getElementById('oppDescription').value = [
    'Required qualifications:',
    '- Must hold an active AWS Solutions Architect Professional certification.',
    '- 10 years of production Rust and Kubernetes experience.',
    '- Compensation package: $180K to $220K base salary.',
    '- Track record of saving 40 hours per week through automated settlement.',
  ].join('\n');
  const oppA = controller.saveOpportunity({ activate: true }).record;

  // Create Opportunity B with a completely different domain
  controller.startNewOpportunity();
  doc.getElementById('oppCompany').value = 'RetailGrid Fictional';
  doc.getElementById('oppTitle').value = 'Senior C# Invoicing Engineer';
  doc.getElementById('oppDescription').value = 'Build reliable invoicing APIs in C# and mentor backend engineers.';
  const oppB = controller.saveOpportunity({ activate: false }).record;

  const activeJobA = doc.getElementById('job').value;
  assert.match(activeJobA, /AWS Solutions Architect/);

  const app = await bootAnswerApp({
    legacy: false,
    reply: () => 'I am AWS certified, have 10 years of Rust, target $180K, and saved 40 hours.',
  });

  try {
    // 1. Certification in active opportunity A must NOT authorize claiming AWS certification
    const certReply = await app.ask('Are you AWS certified?', {
      resume: RESUME,
      playbook: PLAYBOOK,
      job: activeJobA,
    });
    assert.equal(certReply.source, 'needs-source');
    assert.equal(certReply.modelCalled, false);

    // 2. Technology in active opportunity A (Rust / Kubernetes) must NOT authorize claiming experience
    const techReply = await app.ask('Tell me about a time you built a system in Kubernetes.', {
      resume: RESUME,
      playbook: PLAYBOOK,
      job: activeJobA,
    });
    assert.equal(techReply.source, 'needs-source');
    assert.equal(techReply.modelCalled, false);

    // 3. Tenure in active opportunity A (10 years of Rust) must NOT authorize claiming Rust years
    const tenureReply = await app.ask('How many years of experience do you have with Rust?', {
      resume: RESUME,
      playbook: PLAYBOOK,
      job: activeJobA,
    });
    assert.equal(tenureReply.source, 'needs-source');
    assert.equal(tenureReply.modelCalled, false);

    // 4. Salary in active opportunity A ($180K) must NOT authorize compensation claims
    const salaryReply = await app.ask('What are your salary expectations?', {
      resume: RESUME,
      playbook: PLAYBOOK,
      job: activeJobA,
    });
    assert.equal(salaryReply.source, 'needs-source');
    assert.equal(salaryReply.modelCalled, false);

    // 5. /api/deepen with active opportunity A must drop unsupported metrics/claims from the job ad
    const deepenReply = await app.deepen('Tell me about a time you had an outage in production.', {
      resume: RESUME,
      playbook: PLAYBOOK,
      job: activeJobA,
      answer: 'A nightly job locked a table and slowed the invoicing API.',
      raw: 'Q: What was the impact?\nA: I saved 40 hours per week after finding the blocking query on the invoicing API.',
    });
    assert.equal(deepenReply.body.items.length, 0);

    // 6. Switch active opportunity from A to B -> B's job context is sent and never includes A's description
    assert.equal(controller.selectActiveOpportunity(oppB.id), true);
    const activeJobB = doc.getElementById('job').value;
    assert.equal(activeJobB, oppB.description);
    assert.equal(activeJobB.includes('AWS'), false);

    const motivationReply = await app.ask('Why do you want this role?', {
      resume: RESUME,
      playbook: `${PLAYBOOK}\n\nWhy this role: I enjoy building reliable invoicing APIs and mentoring engineers.`,
      job: activeJobB,
    });
    assert.equal(motivationReply.source, 'ai');
    assert.match(motivationReply.prompt.job, /invoicing APIs/i);
    assert.doesNotMatch(motivationReply.prompt.job, /Rust|AWS|CloudBank/i);
    assert.ok(oppA.id);
  } finally {
    await app.close();
  }
});

test('12. preserves existing CV generator integration via sessionStorage interviewLab.job', () => {
  const oppDoc = createOpportunityMockDoc();
  const storage = createStorage();
  const sharedSession = createStorage();
  const oppController = createOpportunityController({
    doc: oppDoc,
    storage,
    sessionStore: sharedSession,
  });
  oppController.init();

  oppDoc.getElementById('oppCompany').value = 'Synthetic CV Target Co';
  oppDoc.getElementById('oppTitle').value = 'Senior .NET Engineer';
  oppDoc.getElementById('oppDescription').value = 'C#, .NET 8, ASP.NET Core, and SQL performance tuning.';
  oppController.saveOpportunity({ activate: true });

  // CV controller reads the active opportunity description from sessionStorage via fillSavedJob()
  const cvIds = [
    'profileStatus', 'profileStatusTitle', 'profileStatusMessage', 'retryProfile',
    'targetTitle', 'jobDescription', 'useCurrentJob', 'jobFile', 'generateCv',
    'generationStatus', 'jobFocus', 'requiredEvidence', 'otherEvidence',
    'declaredEvidence', 'missingEvidence', 'recoveredExperiences', 'profileConflicts',
    'confirmationCandidates', 'editCv', 'printCv', 'exportStatus',
    'emptyPreview', 'emptyPreviewTitle', 'emptyPreviewMessage', 'emptyRetryProfile',
    'cvPreview',
  ];
  const cvMap = new Map(cvIds.map(id => [id, makeElement('div', id)]));
  const cvDoc = {
    title: 'CV',
    body: makeElement('body'),
    getElementById: id => cvMap.get(id) || null,
    createElement: tag => makeElement(tag),
    createTextNode: text => ({ textContent: String(text) }),
  };

  const cvController = createCvController({
    doc: cvDoc,
    storage: sharedSession,
    fetchImpl: async () => ({ ok: true, json: async () => ({ identity: { name: '' }, experiences: [] }) }),
  });

  assert.equal(cvController.fillSavedJob(), true);
  assert.equal(cvDoc.getElementById('jobDescription').value, 'C#, .NET 8, ASP.NET Core, and SQL performance tuning.');
});

test('13. M-01 regression: preserves manual #job overrides across intra-tab navigation while keeping active metadata consistent and restoring saved state on reload/restart', () => {
  const storage = createStorage();
  const sessionStore = createStorage();
  const doc1 = createOpportunityMockDoc();
  const c1 = createOpportunityController({ doc: doc1, storage, sessionStore });
  c1.init();

  doc1.getElementById('oppCompany').value = 'Northwind Fictional';
  doc1.getElementById('oppTitle').value = 'Senior Backend Engineer';
  doc1.getElementById('oppDescription').value = 'Authoritative saved description A';
  const oppA = c1.saveOpportunity({ activate: true }).record;

  assert.equal(doc1.getElementById('job').value, 'Authoritative saved description A');
  assert.equal(sessionStore.getItem('interviewLab.job'), 'Authoritative saved description A');
  assert.equal(doc1.getElementById('activeOpportunitySelect').value, oppA.id);
  assert.equal(doc1.getElementById('opportunityStateBadge').textContent, 'Vaga ativa');

  // User manually edits #job in Ajustes
  doc1.getElementById('job').value = 'Manual override during session';
  doc1.getElementById('job').dispatch('input');

  assert.equal(sessionStore.getItem('interviewLab.job'), 'Manual override during session');
  assert.equal(doc1.getElementById('opportunityStateBadge').textContent, 'Texto editado manualmente');
  // Selector reflects manual override so active metadata never contradicts the effective #job text
  assert.equal(doc1.getElementById('activeOpportunitySelect').value, MANUAL_OVERRIDE_VALUE);
  const card1 = doc1.getElementById('opportunityList').children[0];
  assert.equal(card1.classList.contains('active'), false);
  assert.match(collectText(card1), /Texto editado manualmente/);
  assert.ok(findButtonByText(card1, 'Usar vaga'), 'card offers Usar vaga to restore saved description');

  // Simulate intra-tab navigation (Copilot -> /cv.html or /study.html -> Copilot) where sessionStorage is retained
  const docNav = createOpportunityMockDoc();
  docNav.getElementById('job').value = sessionStore.getItem('interviewLab.job');
  const cNav = createOpportunityController({ doc: docNav, storage, sessionStore });
  cNav.init();

  assert.equal(docNav.getElementById('job').value, 'Manual override during session');
  assert.equal(cNav.isManualJobModified(), true);
  assert.equal(docNav.getElementById('opportunityStateBadge').textContent, 'Texto editado manualmente');
  assert.equal(docNav.getElementById('activeOpportunitySelect').value, MANUAL_OVERRIDE_VALUE);

  // Even an intentional manual clearing of #job to empty string is preserved across intra-tab navigation
  docNav.getElementById('job').value = '';
  docNav.getElementById('job').dispatch('input');
  assert.equal(sessionStore.getItem('interviewLab.job'), '');

  const docNavEmpty = createOpportunityMockDoc();
  const cNavEmpty = createOpportunityController({ doc: docNavEmpty, storage, sessionStore });
  cNavEmpty.init();
  assert.equal(docNavEmpty.getElementById('job').value, '');
  assert.equal(cNavEmpty.isManualJobModified(), true);
  assert.equal(docNavEmpty.getElementById('activeOpportunitySelect').value, MANUAL_OVERRIDE_VALUE);

  // User can return to the saved opportunity (oppA.id) directly from manual override state
  docNavEmpty.getElementById('job').value = 'Non-empty manual edit';
  docNavEmpty.getElementById('job').dispatch('input');
  assert.equal(cNavEmpty.selectActiveOpportunity(oppA.id), false);
  assert.equal(docNavEmpty.getElementById('opportunityConfirmBar').hidden, false);
  cNavEmpty.confirmPendingAction();
  assert.equal(docNavEmpty.getElementById('job').value, 'Authoritative saved description A');
  assert.equal(docNavEmpty.getElementById('activeOpportunitySelect').value, oppA.id);
  assert.equal(docNavEmpty.getElementById('opportunityStateBadge').textContent, 'Vaga ativa');

  // Simulate page reload / browser restart (sessionStorage cleared) -> restores authoritative saved description from localStorage
  docNavEmpty.getElementById('job').value = 'Ephemeral tweak before reload';
  docNavEmpty.getElementById('job').dispatch('input');
  sessionStore.removeItem('interviewLab.job');
  const docReload = createOpportunityMockDoc();
  const cReload = createOpportunityController({ doc: docReload, storage, sessionStore });
  cReload.init();
  assert.equal(docReload.getElementById('job').value, 'Authoritative saved description A');
  assert.equal(docReload.getElementById('activeOpportunitySelect').value, oppA.id);
  assert.equal(docReload.getElementById('opportunityStateBadge').textContent, 'Vaga ativa');
});

test('14. L-01 regression: dirty-form baseline uses post-assignment DOM values and preserves non-standard stored select values', () => {
  const doc = createOpportunityMockDoc();

  // Turn #oppSeniority and #oppWorkModel into strict <select> mocks that only accept values present in their <option> children
  function makeStrictSelect(id, optionValues, allowDynamicOptions = true) {
    const base = makeElement('select', id);
    for (const val of optionValues) {
      const opt = makeElement('option');
      opt.value = val;
      opt.textContent = val;
      base.children.push(opt);
    }
    let currentVal = '';
    Object.defineProperty(base, 'value', {
      get() { return currentVal; },
      set(v) {
        const str = String(v ?? '');
        if (base.children.some(ch => ch.tagName === 'OPTION' && ch.value === str)) {
          currentVal = str;
        } else {
          currentVal = '';
        }
      },
    });
    if (!allowDynamicOptions) {
      base.append = () => {};
      base.replaceChildren = () => {};
    }
    return base;
  }

  doc.elements.set('oppSeniority', makeStrictSelect('oppSeniority', ['', 'Junior', 'Mid / Pleno', 'Senior', 'Staff / Principal', 'Lead / Manager'], true));
  doc.elements.set('oppWorkModel', makeStrictSelect('oppWorkModel', ['', 'Remote', 'Hybrid', 'On-site'], true));
  doc.elements.set('oppLanguage', makeStrictSelect('oppLanguage', ['', 'en', 'pt', 'es'], false));

  const customRecord = createOpportunityRecord(
    {
      company: 'Custom Enum Co',
      title: 'Principal Systems Architect',
      description: 'Distributed systems architecture.',
      seniority: 'Principal Architect',
      workModel: 'Flexible Remote',
      language: 'de',
    },
    { id: 'opp_custom_enum', now: '2026-11-19T12:00:00.000Z' },
  ).record;

  const storage = createStorage({
    [STORAGE_KEY]: JSON.stringify({
      version: SCHEMA_VERSION,
      activeOpportunityId: null,
      items: [customRecord],
    }),
  });

  const controller = createOpportunityController({ doc, storage });
  controller.init();

  // Edit record with non-standard seniority/workModel/language
  assert.equal(controller.startEditOpportunity('opp_custom_enum'), true);
  // Dirty check must be false right after loading into the form (even when #oppLanguage rejected dynamic option and fell back to '')
  assert.equal(controller.isFormDirty(), false);
  assert.equal(doc.getElementById('opportunityFormState').textContent, 'Salva');

  // Dynamic options preserved the valid stored seniority and workModel values
  assert.equal(doc.getElementById('oppSeniority').value, 'Principal Architect');
  assert.equal(doc.getElementById('oppWorkModel').value, 'Flexible Remote');

  // Saving an update to notes preserves the custom seniority and workModel
  doc.getElementById('oppNotes').value = 'Added interview note';
  doc.getElementById('oppNotes').dispatch('input');
  assert.equal(controller.isFormDirty(), true);
  const updated = controller.saveOpportunity();
  assert.equal(updated.ok, true);
  assert.equal(updated.record.seniority, 'Principal Architect');
  assert.equal(updated.record.workModel, 'Flexible Remote');
  assert.equal(controller.isFormDirty(), false);

  // Starting a new opportunity cleans up custom select options and keeps form clean
  assert.equal(controller.startNewOpportunity(), true);
  assert.equal(controller.isFormDirty(), false);
  assert.equal(
    doc.getElementById('oppSeniority').children.some(ch => ch?.dataset?.customOption === 'true'),
    false,
  );
});

test('15. L-02 regression: "Salvar e usar como ativa" auto-collapses panel on success and stays open on validation or storage failure', () => {
  let throwQuota = false;
  const backing = createStorage();
  const storage = {
    getItem: k => backing.getItem(k),
    setItem: (k, v) => {
      if (throwQuota) throw new Error('QuotaExceededError');
      backing.setItem(k, v);
    },
  };
  const doc = createOpportunityMockDoc();
  const controller = createOpportunityController({ doc, storage });
  controller.init();

  // Panel starts collapsed with aria-expanded="false"
  assert.equal(doc.getElementById('opportunityPanel').hidden, true);
  assert.equal(doc.getElementById('toggleOpportunityPanelBtn').getAttribute('aria-expanded'), 'false');

  // Expand panel
  controller.togglePanel(true);
  assert.equal(doc.getElementById('opportunityPanel').hidden, false);
  assert.equal(doc.getElementById('toggleOpportunityPanelBtn').getAttribute('aria-expanded'), 'true');

  // 1. Validation failure on "Salvar e usar como ativa" must NOT collapse panel
  doc.getElementById('oppCompany').value = '';
  doc.getElementById('oppTitle').value = 'Senior Engineer';
  const invalidSave = controller.saveOpportunity({ activate: true });
  assert.equal(invalidSave.ok, false);
  assert.equal(doc.getElementById('opportunityPanel').hidden, false);
  assert.equal(doc.getElementById('toggleOpportunityPanelBtn').getAttribute('aria-expanded'), 'true');

  // 2. Storage persistence failure on "Salvar e usar como ativa" must NOT collapse panel
  doc.getElementById('oppCompany').value = 'Panel Test Fictional Co';
  doc.getElementById('oppDescription').value = 'Synthetic job description for panel collapse verification.';
  throwQuota = true;
  const quotaFailedSave = controller.saveOpportunity({ activate: true });
  assert.equal(quotaFailedSave.ok, false);
  assert.equal(doc.getElementById('opportunityPanel').hidden, false);
  assert.equal(doc.getElementById('toggleOpportunityPanelBtn').getAttribute('aria-expanded'), 'true');
  assert.equal(doc.getElementById('oppCompany').value, 'Panel Test Fictional Co');

  // 3. Successful "Salvar e usar como ativa" automatically collapses panel, clears form, and updates aria-expanded
  throwQuota = false;
  const okActivateSave = controller.saveOpportunity({ activate: true });
  assert.equal(okActivateSave.ok, true);
  assert.equal(controller.state.panelOpen, false);
  assert.equal(controller.state.editingId, null);
  assert.equal(doc.getElementById('oppCompany').value, '');
  assert.equal(doc.getElementById('opportunityFormTitle').textContent, 'Nova oportunidade');
  assert.equal(doc.getElementById('opportunityFeedback').textContent, 'Panel Test Fictional Co salva e ativa.');
  assert.equal(doc.getElementById('opportunityPanel').hidden, true);
  assert.equal(doc.getElementById('toggleOpportunityPanelBtn').getAttribute('aria-expanded'), 'false');
  assert.equal(doc.getElementById('job').value, 'Synthetic job description for panel collapse verification.');

  // 4. Regular "Salvar oportunidade" (activate: false) keeps panel open while saving an edit
  controller.togglePanel(true);
  assert.equal(controller.startEditOpportunity(okActivateSave.record.id), true);
  assert.equal(doc.getElementById('opportunityFormTitle').textContent, 'Editar oportunidade');
  doc.getElementById('oppNotes').value = 'Follow-up notes';
  const regularSave = controller.saveOpportunity({ activate: false });
  assert.equal(regularSave.ok, true);
  assert.equal(controller.state.editingId, null);
  assert.equal(doc.getElementById('oppCompany').value, '');
  assert.equal(doc.getElementById('opportunityFormTitle').textContent, 'Nova oportunidade');
  assert.equal(doc.getElementById('opportunityPanel').hidden, false);
  assert.equal(doc.getElementById('toggleOpportunityPanelBtn').getAttribute('aria-expanded'), 'true');
});

test('16. UX form feedback: save clears form, preserves active selection on regular save, activates on save-and-use, keeps details accessible, and preserves draft on error', () => {
  let failWrite = false;
  const backing = createStorage();
  const storage = {
    getItem: k => backing.getItem(k),
    setItem: (k, v) => {
      if (failWrite) throw new Error('QuotaExceededError');
      backing.setItem(k, v);
    },
  };
  const doc = createOpportunityMockDoc();
  const controller = createOpportunityController({ doc, storage, embeddedInModule: true });
  controller.init();

  // Save and activate ExampleWorks
  doc.getElementById('oppCompany').value = 'ExampleWorks';
  doc.getElementById('oppTitle').value = 'Staff Distributed Systems & Cloud Platform Engineer — Telemetry Core';
  doc.getElementById('oppUrl').value = 'https://careers.exampleworks.example.invalid/jobs/staff-core';
  doc.getElementById('oppDescription').value = 'Line one of extensive job description.\nLine two with architectural requirements and reliability standards across regions.';
  doc.getElementById('oppNotes').value = 'Rodada 2 técnica com liderança de arquitetura.';

  const savedActive = controller.saveOpportunity({ activate: true });
  assert.equal(savedActive.ok, true);
  assert.equal(controller.state.activeOpportunityId, savedActive.record.id);
  assert.equal(controller.state.editingId, null);
  assert.equal(doc.getElementById('oppCompany').value, '');
  assert.equal(doc.getElementById('oppTitle').value, '');
  assert.equal(doc.getElementById('opportunityFormTitle').textContent, 'Nova oportunidade');
  assert.equal(doc.getElementById('opportunityFeedback').textContent, 'ExampleWorks salva e ativa.');

  // List card exposes URL and full notes inside <details>
  const card = doc.getElementById('opportunityList').children[0];
  const findTag = (node, tag) => {
    if (!node) return null;
    if (node.tagName === tag) return node;
    for (const ch of node.children || []) {
      const hit = findTag(ch, tag);
      if (hit) return hit;
    }
    return null;
  };
  const detailsNode = findTag(card, 'DETAILS');
  assert.ok(detailsNode, 'card should provide <details> for full URL, notes, and full description');
  assert.match(collectText(detailsNode), /careers\.exampleworks\.example\.invalid/);
  assert.match(collectText(detailsNode), /Rodada 2 técnica/);

  // Regular save of second opportunity preserves ExampleWorks as active
  doc.getElementById('oppCompany').value = 'CloudLedger';
  doc.getElementById('oppTitle').value = 'Senior Backend Engineer';
  doc.getElementById('oppDescription').value = 'Settlement APIs in C# and PostgreSQL.';
  const savedSecond = controller.saveOpportunity({ activate: false });
  assert.equal(savedSecond.ok, true);
  assert.equal(controller.state.activeOpportunityId, savedActive.record.id);
  assert.equal(doc.getElementById('opportunityFeedback').textContent, 'CloudLedger salva.');
  assert.equal(doc.getElementById('oppCompany').value, '');

  // Edit existing opportunity -> title is "Editar oportunidade"; write error preserves draft
  assert.equal(controller.startEditOpportunity(savedSecond.record.id), true);
  assert.equal(doc.getElementById('opportunityFormTitle').textContent, 'Editar oportunidade');
  doc.getElementById('oppTitle').value = 'Principal Backend Engineer';
  failWrite = true;
  const failedUpdate = controller.saveOpportunity({ activate: false });
  assert.equal(failedUpdate.ok, false);
  assert.equal(controller.state.editingId, savedSecond.record.id);
  assert.equal(doc.getElementById('oppTitle').value, 'Principal Backend Engineer');
  assert.equal(doc.getElementById('opportunityFormTitle').textContent, 'Editar oportunidade');
  assert.match(doc.getElementById('opportunityFeedback').textContent, /Não foi possível salvar/);
});
