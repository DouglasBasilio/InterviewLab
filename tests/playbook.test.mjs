import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import './support/force-generic.mjs';
import {
  OVERRIDES_KEY,
  OVERRIDES_VERSION,
  OVERRIDE_MAX_CHARS,
  buildPlaybookEntries,
  effectiveEntry,
  filterEntries,
  fingerprint,
  loadOverrides,
  normalizeSearch,
  persistOverride,
  pruneOrphanOverrides,
  removeOpportunityOverrides,
  removeOverride,
  saveOverrides,
} from '../public/playbook-store.mjs';
import { createPlaybookController } from '../public/playbook.mjs';
import {
  STORAGE_KEY as OPPORTUNITIES_KEY,
  createOpportunityController,
  saveOpportunitiesState,
} from '../public/opportunities.mjs';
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
    open: false,
    maxLength: 0,
    lang: '',
    dataset: {},
    children,
    focused: false,
    classList: {
      add: (...names) => names.forEach(n => classes.add(n)),
      remove: (...names) => names.forEach(n => classes.delete(n)),
      contains: name => classes.has(name),
    },
    get className() { return classNameValue || [...classes].join(' '); },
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
    replaceChildren(...items) { children.length = 0; node.append(...items); },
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
  };
  return node;
}

function createPlaybookMockDoc() {
  const ids = [
    'playbookApp', 'playbookStats', 'playbookOpportunitySelect', 'playbookOpportunityState',
    'playbookOpportunityHint', 'playbookStorageWarning', 'playbookConfirmBar', 'playbookConfirmMessage',
    'playbookConfirmAccept', 'playbookConfirmCancel', 'playbookSearch', 'playbookCategory',
    'playbookOnlyCustomized', 'playbookCount', 'playbookList', 'playbookNoResults',
    'playbookUnavailable', 'playbookEmptySource', 'playbookDetailPlaceholder', 'playbookDetailBody',
    'playbookDetailMeta', 'playbookDetailTitle', 'playbookDetailBadge', 'playbookFeedback',
    'playbookCustomBlock', 'playbookCustomLabel', 'playbookCustomAnswer', 'playbookCustomUpdated',
    'playbookBaseChanged', 'playbookBaseWrap', 'playbookBaseSummary', 'playbookBaseAnswer',
    'playbookEditBtn', 'playbookRestoreBtn', 'playbookEditHint', 'playbookEditor',
    'playbookEditorLabel', 'playbookEditorText', 'playbookEditorHelp', 'playbookEditorCount',
    'playbookEditorState', 'playbookSaveBtn', 'playbookCancelBtn', 'playbookQuestionsBlock',
    'playbookDetailQuestions', 'playbookFollowBlock', 'playbookFollow', 'playbookProvenance',
  ];
  const map = new Map(ids.map(id => [id, makeElement('div', id)]));
  for (const hiddenId of [
    'playbookStorageWarning', 'playbookConfirmBar', 'playbookNoResults', 'playbookUnavailable',
    'playbookEmptySource', 'playbookDetailPlaceholder', 'playbookDetailBody', 'playbookFeedback',
    'playbookCustomBlock', 'playbookBaseChanged', 'playbookRestoreBtn', 'playbookEditHint',
    'playbookEditor', 'playbookEditorState', 'playbookQuestionsBlock', 'playbookFollowBlock',
  ]) {
    map.get(hiddenId).hidden = true;
  }
  return {
    getElementById: id => map.get(id) || null,
    createElement: tag => makeElement(tag),
    createTextNode: text => ({ tagName: '#text', textContent: String(text) }),
    elements: map,
  };
}

function createMockWindow() {
  const listeners = new Map();
  return {
    addEventListener(type, fn) {
      if (!listeners.has(type)) listeners.set(type, []);
      listeners.get(type).push(fn);
    },
    dispatch(type, event = {}) {
      for (const fn of listeners.get(type) || []) fn(event);
    },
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

function samplePreparation() {
  return {
    profile: { name: 'Fictional Candidate', role: 'Engineer', requisition: '', sources: [], checks: [], fit: [], plan: [] },
    cards: [
      {
        id: 'tell_me_about_yourself',
        kind: 'personal',
        category: 'Carreira e liderança',
        questions: ['Tell me about yourself.', 'Walk me through your background.'],
        answer: 'FICTIONAL BASE: I build resilient backend services and mentor engineers.',
        follow: ['What kind of team do you prefer?'],
        provenance: 'Modelo pessoal do banco existente; confira os fatos antes de falar.',
      },
      {
        id: 'async_await',
        kind: 'concept',
        category: 'Concorrência',
        questions: ['How does async/await work in C#?'],
        answer: 'FICTIONAL BASE: Async/await frees the thread during I/O operations.',
        follow: ['When would you use ValueTask?'],
        provenance: 'Explicação conceitual; exemplos são hipotéticos.',
      },
      {
        id: 'solid_principles',
        kind: 'concept',
        category: 'Arquitetura e SOLID',
        questions: ['What are the SOLID principles?'],
        answer: 'FICTIONAL BASE: Five design principles for maintainable object-oriented code.',
        follow: [],
        provenance: 'Explicação conceitual; exemplos são hipotéticos.',
      },
    ],
    references: [],
    counts: { total: 3, technical: 2, personal: 1, lessons: 0 },
  };
}

function seedOpportunities(storage, activeId = null) {
  const oppA = {
    id: 'opp_alpha_1',
    company: 'Northwind Cloud Fictional',
    title: 'Full-Stack .NET Engineer',
    description: 'Build C# APIs and React dashboards.',
    url: '', seniority: 'Senior', workModel: 'Remote', language: 'en', notes: '',
    archived: false, createdAt: '2026-11-19T10:00:00.000Z', updatedAt: '2026-11-19T10:00:00.000Z',
  };
  const oppB = {
    id: 'opp_beta_2',
    company: 'Contoso Payments Synthetic',
    title: 'Backend Developer',
    description: 'Design distributed payment queues.',
    url: '', seniority: 'Senior', workModel: 'Hybrid', language: 'en', notes: '',
    archived: false, createdAt: '2026-11-19T11:00:00.000Z', updatedAt: '2026-11-19T11:00:00.000Z',
  };
  saveOpportunitiesState(storage, { activeOpportunityId: activeId, items: [oppA, oppB] });
  return { oppA, oppB };
}

test('1. displays existing entries with preserved grouping and does not mutate source payload', async () => {
  const rawPrep = samplePreparation();
  const snapshot = JSON.stringify(rawPrep);
  const doc = createPlaybookMockDoc();
  const storage = createStorage();

  const controller = createPlaybookController({
    doc,
    win: createMockWindow(),
    storage,
    loadPreparation: async () => rawPrep,
  });
  await controller.init();

  assert.equal(controller.state.status, 'ready');
  assert.equal(controller.state.entries.length, 3);
  assert.deepEqual(controller.state.groups.map(g => g.category), [
    'Carreira e liderança',
    'Concorrência',
    'Arquitetura e SOLID',
  ]);
  assert.equal(doc.getElementById('playbookDetailPlaceholder').hidden, false);
  assert.equal(doc.getElementById('playbookDetailBody').hidden, true);
  assert.equal(doc.getElementById('playbookEmptySource').hidden, true);
  assert.equal(doc.getElementById('playbookUnavailable').hidden, true);

  // Select entry and inspect full content
  assert.equal(controller.selectEntry('tell_me_about_yourself'), true);
  assert.equal(doc.getElementById('playbookDetailBody').hidden, false);
  assert.equal(doc.getElementById('playbookDetailTitle').textContent, 'Tell me about yourself.');
  assert.equal(doc.getElementById('playbookBaseAnswer').textContent, rawPrep.cards[0].answer);
  assert.equal(doc.getElementById('playbookDetailBadge').textContent, 'Conteúdo original');
  assert.equal(doc.getElementById('playbookEditBtn').disabled, true);
  assert.equal(doc.getElementById('playbookEditHint').hidden, false);

  // Source object was never mutated
  assert.equal(JSON.stringify(rawPrep), snapshot);
  assert.equal(Object.isFrozen(controller.state.entries), true);
  assert.equal(Object.isFrozen(controller.state.entries[0]), true);
});

test('2. search is case-insensitive, accent-insensitive, supports category/customized filters and empty feedback', async () => {
  const doc = createPlaybookMockDoc();
  const storage = createStorage();
  const { oppA } = seedOpportunities(storage, 'opp_alpha_1');

  const controller = createPlaybookController({
    doc,
    win: createMockWindow(),
    storage,
    loadPreparation: async () => samplePreparation(),
  });
  await controller.init();

  // Accent-insensitive search ("lideranca" matches "Carreira e liderança")
  doc.getElementById('playbookSearch').value = 'lideranca';
  doc.getElementById('playbookSearch').dispatch('input');
  assert.deepEqual(controller.visibleEntries().map(e => e.id), ['tell_me_about_yourself']);
  assert.equal(doc.getElementById('playbookNoResults').hidden, true);

  // Case-insensitive search ("CONCORRENCIA async")
  doc.getElementById('playbookSearch').value = 'CONCORRENCIA async';
  doc.getElementById('playbookSearch').dispatch('input');
  assert.deepEqual(controller.visibleEntries().map(e => e.id), ['async_await']);

  // No results state
  doc.getElementById('playbookSearch').value = 'nonexistent-keyword-xyz';
  doc.getElementById('playbookSearch').dispatch('input');
  assert.equal(controller.visibleEntries().length, 0);
  assert.equal(doc.getElementById('playbookNoResults').hidden, false);

  // Reset search, test category filter
  doc.getElementById('playbookSearch').value = '';
  doc.getElementById('playbookCategory').value = 'Arquitetura e SOLID';
  doc.getElementById('playbookCategory').dispatch('change');
  assert.deepEqual(controller.visibleEntries().map(e => e.id), ['solid_principles']);

  // Reset category, customize one entry for A, verify search matches customized text & onlyCustomized filter works
  doc.getElementById('playbookCategory').value = '';
  controller.selectEntry('tell_me_about_yourself');
  controller.startEdit();
  doc.getElementById('playbookEditorText').value = 'FICTIONAL FOR ALPHA: Highlighting GraphQL federation experience.';
  assert.equal(controller.saveEdit().ok, true);

  doc.getElementById('playbookSearch').value = 'graphql';
  doc.getElementById('playbookSearch').dispatch('input');
  assert.deepEqual(controller.visibleEntries().map(e => e.id), ['tell_me_about_yourself']);

  doc.getElementById('playbookSearch').value = '';
  doc.getElementById('playbookOnlyCustomized').checked = true;
  doc.getElementById('playbookOnlyCustomized').dispatch('change');
  assert.deepEqual(controller.visibleEntries().map(e => e.id), ['tell_me_about_yourself']);
  assert.equal(controller.state.selectedOpportunityId, oppA.id);
});

test('3. handles empty source (generic mode) and unavailable source cleanly without private data', async () => {
  const emptyDoc = createPlaybookMockDoc();
  const emptyController = createPlaybookController({
    doc: emptyDoc,
    win: createMockWindow(),
    storage: createStorage(),
    loadPreparation: async () => ({ cards: [], profile: {}, references: [], counts: { total: 0, technical: 0, personal: 0, lessons: 0 } }),
  });
  await emptyController.init();
  assert.equal(emptyController.state.status, 'empty');
  assert.equal(emptyDoc.getElementById('playbookEmptySource').hidden, false);
  assert.equal(emptyDoc.getElementById('playbookUnavailable').hidden, true);
  assert.equal(emptyDoc.getElementById('playbookSearch').disabled, true);

  const errDoc = createPlaybookMockDoc();
  const errController = createPlaybookController({
    doc: errDoc,
    win: createMockWindow(),
    storage: createStorage(),
    loadPreparation: async () => { throw new Error('HTTP 503'); },
  });
  await errController.init();
  assert.equal(errController.state.status, 'unavailable');
  assert.equal(errDoc.getElementById('playbookUnavailable').hidden, false);
  assert.match(errDoc.getElementById('playbookUnavailable').textContent, /HTTP 503/);
  assert.equal(errDoc.getElementById('playbookEmptySource').hidden, true);
});

test('4. opportunity isolation: A customized, B untouched, A & B independent, A->B->A->none switching, refresh persistence, restore-original', async () => {
  const storage = createStorage();
  const { oppA, oppB } = seedOpportunities(storage, 'opp_alpha_1');
  const prep = samplePreparation();
  const baseAnswer = prep.cards[0].answer;
  const doc = createPlaybookMockDoc();

  const controller = createPlaybookController({
    doc,
    win: createMockWindow(),
    storage,
    loadPreparation: async () => prep,
    nowFn: () => '2026-11-19T15:30:00.000Z',
  });
  await controller.init();
  assert.equal(controller.state.selectedOpportunityId, oppA.id);

  // Customize entry for Opportunity A
  controller.selectEntry('tell_me_about_yourself');
  assert.equal(controller.startEdit(), true);
  doc.getElementById('playbookEditorText').value = 'FICTIONAL ALPHA: Focus on .NET APIs and React.';
  assert.equal(controller.saveEdit().ok, true);

  assert.equal(doc.getElementById('playbookCustomBlock').hidden, false);
  assert.equal(doc.getElementById('playbookCustomAnswer').textContent, 'FICTIONAL ALPHA: Focus on .NET APIs and React.');
  assert.equal(doc.getElementById('playbookBaseAnswer').textContent, baseAnswer);
  assert.equal(doc.getElementById('playbookBaseWrap').open, false);

  // Switch to Opportunity B -> untouched, shows base
  assert.equal(controller.selectOpportunity(oppB.id), true);
  assert.equal(doc.getElementById('playbookCustomBlock').hidden, true);
  assert.equal(doc.getElementById('playbookBaseAnswer').textContent, baseAnswer);
  assert.equal(doc.getElementById('playbookBaseWrap').open, true);

  // Customize entry for Opportunity B independently
  assert.equal(controller.startEdit(), true);
  doc.getElementById('playbookEditorText').value = 'FICTIONAL BETA: Focus on distributed payment queues.';
  assert.equal(controller.saveEdit().ok, true);
  assert.equal(doc.getElementById('playbookCustomAnswer').textContent, 'FICTIONAL BETA: Focus on distributed payment queues.');

  // Switch back to A -> restores A's customization
  assert.equal(controller.selectOpportunity(oppA.id), true);
  assert.equal(doc.getElementById('playbookCustomAnswer').textContent, 'FICTIONAL ALPHA: Focus on .NET APIs and React.');

  // Switch to no opportunity (base) -> displays base only, editing disabled
  assert.equal(controller.selectOpportunity(null), true);
  assert.equal(doc.getElementById('playbookCustomBlock').hidden, true);
  assert.equal(doc.getElementById('playbookBaseAnswer').textContent, baseAnswer);
  assert.equal(doc.getElementById('playbookEditBtn').disabled, true);

  // Minimal delta check: only the 2 customized entries are stored, not the whole playbook
  const storedRaw = JSON.parse(storage.getItem(OVERRIDES_KEY));
  assert.equal(storedRaw.version, OVERRIDES_VERSION);
  assert.deepEqual(Object.keys(storedRaw.byOpportunity[oppA.id]), ['tell_me_about_yourself']);
  assert.deepEqual(Object.keys(storedRaw.byOpportunity[oppB.id]), ['tell_me_about_yourself']);
  assert.equal(storedRaw.byOpportunity[oppA.id].tell_me_about_yourself.baseFingerprint, fingerprint(baseAnswer));

  // Refresh / reload simulation: new controller instance on same storage
  const doc2 = createPlaybookMockDoc();
  const reloaded = createPlaybookController({
    doc: doc2,
    win: createMockWindow(),
    storage,
    loadPreparation: async () => prep,
  });
  await reloaded.init();
  assert.equal(reloaded.state.selectedOpportunityId, oppA.id);
  reloaded.selectEntry('tell_me_about_yourself');
  assert.equal(doc2.getElementById('playbookCustomAnswer').textContent, 'FICTIONAL ALPHA: Focus on .NET APIs and React.');

  // Restore original for A requires confirmation
  assert.equal(reloaded.restoreOriginal(), false);
  assert.equal(doc2.getElementById('playbookConfirmBar').hidden, false);
  // Cancel keeps override
  reloaded.cancelPending();
  assert.equal(doc2.getElementById('playbookCustomAnswer').textContent, 'FICTIONAL ALPHA: Focus on .NET APIs and React.');

  // Confirm restore -> removes A's override, leaves base & B intact
  reloaded.restoreOriginal();
  assert.equal(reloaded.confirmPending(), true);
  assert.equal(doc2.getElementById('playbookCustomBlock').hidden, true);
  assert.equal(doc2.getElementById('playbookBaseAnswer').textContent, baseAnswer);

  reloaded.selectOpportunity(oppB.id);
  assert.equal(doc2.getElementById('playbookCustomAnswer').textContent, 'FICTIONAL BETA: Focus on distributed payment queues.');

  // Saving text identical to base removes B's override and cleans storage key when empty
  reloaded.startEdit();
  doc2.getElementById('playbookEditorText').value = baseAnswer;
  const sameResult = reloaded.saveEdit();
  assert.equal(sameResult.ok, true);
  assert.equal(sameResult.removed, true);
  assert.equal(storage.getItem(OVERRIDES_KEY), null);
});

test('5. editing safety: unsaved changes guard, cancel confirmation, beforeunload, and concurrent overwrite protection', async () => {
  const storage = createStorage();
  const { oppA, oppB } = seedOpportunities(storage, 'opp_alpha_1');
  const doc = createPlaybookMockDoc();
  const win = createMockWindow();
  const controller = createPlaybookController({
    doc, win, storage, loadPreparation: async () => samplePreparation(),
  });
  await controller.init();

  controller.selectEntry('tell_me_about_yourself');
  controller.startEdit();
  assert.equal(controller.isDirty(), false);

  // Dirty the editor
  doc.getElementById('playbookEditorText').value = 'Unsaved draft for Northwind';
  doc.getElementById('playbookEditorText').dispatch('input');
  assert.equal(controller.isDirty(), true);
  assert.equal(doc.getElementById('playbookEditorState').hidden, false);

  // Switching opportunity is blocked until confirmed
  assert.equal(controller.selectOpportunity(oppB.id), false);
  assert.equal(doc.getElementById('playbookConfirmBar').hidden, false);
  controller.cancelPending();
  assert.equal(controller.state.selectedOpportunityId, oppA.id);
  assert.equal(doc.getElementById('playbookEditorText').value, 'Unsaved draft for Northwind');

  // Switching entry is blocked until confirmed
  assert.equal(controller.selectEntry('async_await'), false);
  assert.equal(doc.getElementById('playbookConfirmBar').hidden, false);
  controller.cancelPending();
  assert.equal(controller.state.selectedEntryId, 'tell_me_about_yourself');

  // beforeunload sets returnValue when dirty
  const unloadEvt = { prevented: false, returnValue: undefined, preventDefault() { this.prevented = true; } };
  win.dispatch('beforeunload', unloadEvt);
  assert.equal(unloadEvt.prevented, true);
  assert.equal(unloadEvt.returnValue, '');

  // Concurrent edit in another tab triggers conflict confirmation instead of silent overwrite
  persistOverride(storage, {
    opportunityId: oppA.id,
    entryId: 'tell_me_about_yourself',
    answer: 'Saved from another tab first.',
    baseAnswer: samplePreparation().cards[0].answer,
  });
  const conflict = controller.saveEdit();
  assert.equal(conflict.ok, false);
  assert.equal(conflict.conflict, true);
  assert.equal(doc.getElementById('playbookConfirmBar').hidden, false);
  // Cancel preserves the other tab's saved value and keeps our draft on screen
  controller.cancelPending();
  assert.equal(loadOverrides(storage).overrides.get(oppA.id).get('tell_me_about_yourself').answer, 'Saved from another tab first.');
  assert.equal(doc.getElementById('playbookEditorText').value, 'Unsaved draft for Northwind');

  // Cancel edit with unsaved changes requires confirmation
  assert.equal(controller.cancelEdit(), false);
  assert.equal(doc.getElementById('playbookConfirmBar').hidden, false);
  controller.confirmPending();
  assert.equal(controller.state.editing, null);
});

test('6. PR-09 lifecycle: renaming preserves overrides, archiving hides but keeps overrides, deleting removes overrides', async () => {
  const storage = createStorage();
  const sessionStore = createStorage();
  const oppIds = [
    'activeOpportunitySelect', 'opportunityStateBadge', 'toggleOpportunityPanelBtn', 'opportunityCount',
    'opportunityConfirmBar', 'opportunityConfirmMessage', 'opportunityConfirmAcceptBtn', 'opportunityConfirmCancelBtn',
    'opportunityPanel', 'opportunityFeedback', 'opportunitySearch', 'showArchivedOpportunities',
    'opportunityEmptyState', 'opportunityList', 'opportunityForm', 'opportunityFormTitle', 'opportunityFormState',
    'oppCompany', 'oppTitle', 'oppSeniority', 'oppWorkModel', 'oppLanguage', 'oppUrl', 'oppDescription', 'oppNotes',
    'saveAndActivateOpportunityBtn', 'saveOpportunityBtn', 'newOpportunityBtn', 'settingsOpportunityHint',
    'openOpportunitiesFromSettings', 'saveJobAsOpportunityBtn', 'settingsDialog', 'job',
  ];
  const oppMap = new Map(oppIds.map(id => [id, makeElement('div', id)]));
  const oppDoc = {
    getElementById: id => oppMap.get(id) || null,
    createElement: tag => makeElement(tag),
    createTextNode: text => ({ tagName: '#text', textContent: String(text) }),
  };

  const oppCtrl = createOpportunityController({ doc: oppDoc, storage, sessionStore });
  oppCtrl.init();
  oppDoc.getElementById('oppCompany').value = 'Original Co';
  oppDoc.getElementById('oppTitle').value = 'Backend Dev';
  oppDoc.getElementById('oppDescription').value = 'Build APIs.';
  const { record: oppA } = oppCtrl.saveOpportunity({ activate: true });

  // Save a playbook override for oppA
  const pbDoc = createPlaybookMockDoc();
  const pbCtrl = createPlaybookController({ doc: pbDoc, win: createMockWindow(), storage, loadPreparation: async () => samplePreparation() });
  await pbCtrl.init();
  pbCtrl.selectEntry('tell_me_about_yourself');
  pbCtrl.startEdit();
  pbDoc.getElementById('playbookEditorText').value = 'Custom note for Original Co';
  assert.equal(pbCtrl.saveEdit().ok, true);

  // Rename oppA in PR-09 -> override remains attached by stable ID
  oppCtrl.startEditOpportunity(oppA.id);
  oppDoc.getElementById('oppCompany').value = 'Renamed Enterprise';
  oppDoc.getElementById('oppTitle').value = 'Staff Backend Dev';
  assert.equal(oppCtrl.saveOpportunity({ activate: true }).ok, true);
  pbCtrl.syncFromStorage();
  assert.equal(pbCtrl.state.selectedOpportunityId, oppA.id);
  assert.match(pbDoc.getElementById('playbookDetailBadge').textContent, /Renamed Enterprise/);
  assert.equal(pbDoc.getElementById('playbookCustomAnswer').textContent, 'Custom note for Original Co');

  // Archive oppA -> unavailable in playbook, but override preserved in storage
  assert.equal(oppCtrl.setArchivedOpportunity(oppA.id, true), true);
  pbCtrl.syncFromStorage();
  assert.equal(pbCtrl.state.selectedOpportunityId, null);
  assert.equal(loadOverrides(storage).overrides.get(oppA.id)?.get('tell_me_about_yourself')?.answer, 'Custom note for Original Co');

  // Unarchive oppA -> override restored when reselected
  assert.equal(oppCtrl.setArchivedOpportunity(oppA.id, false), true);
  pbCtrl.syncFromStorage();
  assert.equal(pbCtrl.selectOpportunity(oppA.id), true);
  assert.equal(pbDoc.getElementById('playbookCustomAnswer').textContent, 'Custom note for Original Co');

  // Delete oppA -> overrides cleaned up immediately by PR-09 delete hook
  oppCtrl.deleteOpportunity(oppA.id);
  oppCtrl.confirmPendingAction();
  assert.equal(loadOverrides(storage).overrides.has(oppA.id), false);
  assert.equal(storage.getItem(OVERRIDES_KEY), null);
});

test('7. reliability and security: corrupt storage, future version read-only, quota errors, prototype pollution, and XSS safety', async () => {
  // Invalid JSON
  const badJson = createStorage({ [OVERRIDES_KEY]: '{broken' });
  const loadedBad = loadOverrides(badJson);
  assert.equal(loadedBad.corrupt, true);
  assert.equal(loadedBad.overrides.size, 0);

  // Prototype pollution attempt at top-level byOpportunity fails closed
  const protoTopStore = createStorage({
    [OVERRIDES_KEY]: '{"version":1,"byOpportunity":{"__proto__":{"polluted":{"answer":"x"}},"opp_valid_1":{"ok_entry":{"answer":"Safe note"}}}}',
  });
  const loadedProtoTop = loadOverrides(protoTopStore);
  assert.equal(({}).polluted, undefined);
  assert.equal(loadedProtoTop.corrupt, true);
  assert.equal(loadedProtoTop.overrides.size, 0);

  // Prototype pollution attempt inside one opportunity drops only that opportunity and keeps valid siblings
  const protoNestedStore = createStorage({
    [OVERRIDES_KEY]: '{"version":1,"byOpportunity":{"opp_bad_1":{"__proto__":{"answer":"y"}},"opp_valid_1":{"ok_entry":{"answer":"Safe note"}}}}',
  });
  const loadedProtoNested = loadOverrides(protoNestedStore);
  assert.equal(({}).polluted, undefined);
  assert.equal(loadedProtoNested.corrupt, true);
  assert.equal(loadedProtoNested.overrides.size, 1);
  assert.equal(loadedProtoNested.overrides.get('opp_valid_1').get('ok_entry').answer, 'Safe note');

  // Future schema version is preserved read-only and never overwritten
  const futureRaw = JSON.stringify({ version: 99, byOpportunity: { opp_future: { a: { answer: 'future' } } } });
  const futureStore = createStorage({ [OVERRIDES_KEY]: futureRaw });
  const loadedFuture = loadOverrides(futureStore);
  assert.equal(loadedFuture.writable, false);
  const blockedWrite = persistOverride(futureStore, {
    opportunityId: 'opp_alpha_1', entryId: 'tell_me_about_yourself', answer: 'New', baseAnswer: 'Base',
  });
  assert.equal(blockedWrite.ok, false);
  assert.equal(futureStore.getItem(OVERRIDES_KEY), futureRaw);

  // Over-length override rejected
  const normalStore = createStorage();
  const tooLong = persistOverride(normalStore, {
    opportunityId: 'opp_alpha_1', entryId: 'tell_me_about_yourself', answer: 'x'.repeat(OVERRIDE_MAX_CHARS + 1), baseAnswer: 'Base',
  });
  assert.equal(tooLong.ok, false);

  // Storage quota failure preserves editor text and returns error cleanly
  const quotaStore = {
    getItem: key => (key === OPPORTUNITIES_KEY ? JSON.stringify({
      version: 1, activeOpportunityId: 'opp_alpha_1',
      items: [{ id: 'opp_alpha_1', company: 'Acme', title: 'Dev', description: '', url: '', seniority: '', workModel: '', language: '', notes: '', archived: false, createdAt: '2026-01-01', updatedAt: '2026-01-01' }],
    }) : null),
    setItem: () => { throw new DOMException('QuotaExceededError'); },
    removeItem: () => {},
  };
  const qDoc = createPlaybookMockDoc();
  const qCtrl = createPlaybookController({ doc: qDoc, win: createMockWindow(), storage: quotaStore, loadPreparation: async () => samplePreparation() });
  await qCtrl.init();
  qCtrl.selectEntry('tell_me_about_yourself');
  qCtrl.startEdit();
  qDoc.getElementById('playbookEditorText').value = 'Important draft kept on quota failure';
  const qSaved = qCtrl.saveEdit();
  assert.equal(qSaved.ok, false);
  assert.equal(qDoc.getElementById('playbookEditorText').value, 'Important draft kept on quota failure');
  assert.equal(qDoc.getElementById('playbookFeedback').hidden, false);

  // pruneOrphanOverrides removes orphans cleanly, and skips if storage is corrupt
  const orphanStore = createStorage();
  persistOverride(orphanStore, { opportunityId: 'opp_keep_1', entryId: 'e1', answer: 'Keep', baseAnswer: 'B' });
  persistOverride(orphanStore, { opportunityId: 'opp_gone_2', entryId: 'e1', answer: 'Drop', baseAnswer: 'B' });
  const pruned = pruneOrphanOverrides(orphanStore, new Set(['opp_keep_1']));
  assert.equal(pruned.removed, 1);
  assert.equal(loadOverrides(orphanStore).overrides.has('opp_gone_2'), false);
  assert.equal(loadOverrides(orphanStore).overrides.has('opp_keep_1'), true);

  // XSS safety: script tags in entry & override are stored/rendered via textContent only
  const xssStore = createStorage();
  seedOpportunities(xssStore, 'opp_alpha_1');
  const xssDoc = createPlaybookMockDoc();
  const xssPayload = '<script>window.__xss=1</script><img src=x onerror=alert(1)>';
  const xssCtrl = createPlaybookController({ doc: xssDoc, win: createMockWindow(), storage: xssStore, loadPreparation: async () => samplePreparation() });
  await xssCtrl.init();
  xssCtrl.selectEntry('tell_me_about_yourself');
  xssCtrl.startEdit();
  xssDoc.getElementById('playbookEditorText').value = xssPayload;
  assert.equal(xssCtrl.saveEdit().ok, true);
  assert.equal(xssDoc.getElementById('playbookCustomAnswer').textContent, xssPayload);
  assert.equal('innerHTML' in xssDoc.getElementById('playbookCustomAnswer'), false);
});

test('8. navigation, static assets, CSP, /api/preparation integration, PR-08 grounding guards, and audio controls remain intact', async () => {
  // Static navigation links and audio capture controls exist in HTML
  const indexHtml = readFileSync(new URL('../public/index.html', import.meta.url), 'utf8');
  const studyHtml = readFileSync(new URL('../public/study.html', import.meta.url), 'utf8');
  const cvHtml = readFileSync(new URL('../public/cv.html', import.meta.url), 'utf8');
  const playbookHtml = readFileSync(new URL('../public/playbook.html', import.meta.url), 'utf8');

  assert.match(indexHtml, /href="\/playbook\.html"/);
  assert.match(studyHtml, /href="\/playbook\.html"/);
  assert.match(cvHtml, /href="\/playbook\.html"/);
  assert.match(playbookHtml, /src="\/playbook\.mjs/);
  // Audio capture controls remain untouched in index.html
  for (const id of ['id="consent"', 'id="startBtn"', 'id="stopBtn"', 'id="transcript"', 'id="liveIndicator"']) {
    assert.ok(indexHtml.includes(id), `Expected audio capture control ${id} in index.html`);
  }

  // Real Express server with synthetic private dataset
  const app = await bootAnswerApp({ legacy: false });
  try {
    const page = await fetch(`${app.url}/playbook.html`);
    assert.equal(page.status, 200);
    assert.match(page.headers.get('content-security-policy') || '', /script-src 'self'/);

    const prepRes = await fetch(`${app.url}/api/preparation`);
    assert.equal(prepRes.status, 200);
    assert.equal(prepRes.headers.get('cache-control'), 'no-store');
    const prep = await prepRes.json();
    assert.ok(prep.cards.length >= 4);

    // Controller consumes the real /api/preparation payload
    const doc = createPlaybookMockDoc();
    const ctrl = createPlaybookController({
      doc, win: createMockWindow(), storage: createStorage(), loadPreparation: async () => prep,
    });
    await ctrl.init();
    assert.equal(ctrl.state.status, 'ready');
    assert.equal(ctrl.state.entries.length, prep.cards.length);

    // PR-08 grounding guard still blocks unsupported personal claims
    const certReply = await app.ask('Do you have an AWS Solutions Architect certification?', {
      resume: RESUME, playbook: PLAYBOOK, job: 'Requires AWS Solutions Architect certification.',
    });
    assert.equal(certReply.source, 'needs-source');
    assert.equal(certReply.modelCalled, false);
  } finally {
    await app.close();
  }
});

test('9. pure helper sanity: normalizeSearch, buildPlaybookEntries, effectiveEntry, filterEntries, removeOpportunityOverrides', () => {
  assert.equal(normalizeSearch('  Liderança & Arquitetura  '), 'lideranca & arquitetura');
  assert.equal(buildPlaybookEntries(null).ok, false);
  const built = buildPlaybookEntries({
    cards: [
      { id: 'bad id!', questions: ['Q'], answer: 'A' },
      { id: 'valid_1', kind: 'concept', category: 'SQL', questions: ['What is an index?'], answer: 'Speeds up reads.' },
    ],
  });
  assert.equal(built.ok, true);
  assert.equal(built.dropped, 1);
  assert.equal(built.entries.length, 1);

  const eff = effectiveEntry(built.entries[0], { answer: 'Custom SQL answer', baseFingerprint: '00000000', updatedAt: '2026-11-19' });
  assert.equal(eff.customized, true);
  assert.equal(eff.baseChanged, true);
  assert.equal(eff.baseAnswer, 'Speeds up reads.');

  const storage = createStorage();
  persistOverride(storage, { opportunityId: 'opp_del_1', entryId: 'valid_1', answer: 'Temp', baseAnswer: 'Speeds up reads.' });
  assert.equal(removeOpportunityOverrides(storage, 'opp_del_1').changed, true);
  assert.equal(removeOpportunityOverrides(storage, 'opp_del_1').changed, false);
  assert.equal(saveOverrides(null, new Map()).ok, false);
  assert.equal(removeOverride(storage, { opportunityId: 'opp_del_1', entryId: 'valid_1' }).changed, false);
  assert.equal(filterEntries(built.entries, { query: 'index' }).length, 1);
});
