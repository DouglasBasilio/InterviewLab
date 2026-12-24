/**
 * PR-10 — Playbook page controller. Renders the existing answer bank (GET /api/preparation) as a searchable playbook
 * and lets the user keep opportunity-specific overrides in localStorage. All text is rendered with textContent.
 */
import { loadOpportunitiesState, STORAGE_KEY as OPPORTUNITIES_KEY } from './opportunities.mjs';
import {
  OVERRIDES_KEY, OVERRIDE_MAX_CHARS, buildPlaybookEntries, cleanText, effectiveEntry, filterEntries, loadOverrides,
  overridesFor, persistOverride, pruneOrphanOverrides, removeOverride,
} from './playbook-store.mjs';

export async function fetchPreparation() {
  const response = await fetch('/api/preparation', { cache: 'no-store' });
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  return response.json();
}

const label = item => `${item.company} — ${item.title}`;

export function createPlaybookController({
  doc = typeof document !== 'undefined' ? document : null,
  win = typeof window !== 'undefined' ? window : null,
  storage = typeof localStorage !== 'undefined' ? localStorage : null,
  loadPreparation = fetchPreparation,
  nowFn = () => new Date().toISOString(),
} = {}) {
  const $ = id => doc?.getElementById(id) || null;
  const state = {
    status: 'loading', // loading | ready | empty | unavailable
    entries: [], groups: [],
    overrides: new Map(), storageWritable: true, storageWarning: '',
    opportunities: [], opportunitiesWarning: '',
    selectedOpportunityId: null, selectedEntryId: null,
    editing: null, // { entryId, opportunityId, baseline, initial }
    pendingConfirm: null,
  };

  function el(tag, className = '', text = '') {
    const node = doc.createElement(tag);
    if (className) node.className = className;
    if (text) node.textContent = text;
    return node;
  }
  const show = (id, visible) => { const node = $(id); if (node) node.hidden = !visible; };
  const setText = (id, text) => { const node = $(id); if (node) node.textContent = text; };

  const available = () => state.opportunities.filter(item => !item.archived);
  const selectedOpportunity = () => available().find(item => item.id === state.selectedOpportunityId) || null;
  const currentOverrides = () => overridesFor(state.overrides, selectedOpportunity()?.id);
  const selectedEntry = () => state.entries.find(entry => entry.id === state.selectedEntryId) || null;

  function isDirty() {
    if (!state.editing) return false;
    return cleanText($('playbookEditorText')?.value ?? '') !== cleanText(state.editing.initial);
  }

  function setFeedback(text, kind = 'info') {
    const node = $('playbookFeedback');
    if (!node) return;
    node.hidden = !text;
    node.textContent = text || '';
    node.className = text ? `playbook-feedback ${kind}` : 'playbook-feedback';
  }

  // ---------- Inline confirmation (same pattern as the PR-09 opportunity manager) ----------
  function closeConfirm() {
    state.pendingConfirm = null;
    show('playbookConfirmBar', false);
    setText('playbookConfirmMessage', '');
  }
  function requestConfirm(message, onAccept, onCancel = () => {}, acceptLabel = 'Confirmar') {
    state.pendingConfirm = { message, onAccept, onCancel };
    setText('playbookConfirmMessage', message);
    setText('playbookConfirmAccept', acceptLabel);
    show('playbookConfirmBar', true);
    $('playbookConfirmAccept')?.focus();
  }
  function confirmPending() {
    const pending = state.pendingConfirm;
    if (!pending) return false;
    closeConfirm();
    pending.onAccept();
    return true;
  }
  function cancelPending() {
    const pending = state.pendingConfirm;
    if (!pending) return false;
    closeConfirm();
    pending.onCancel();
    return true;
  }

  // ---------- Storage ----------
  function refreshOpportunities() {
    const loaded = loadOpportunitiesState(storage);
    state.opportunities = loaded.items;
    state.opportunitiesWarning = loaded.warning;
    return loaded;
  }
  function refreshOverrides() {
    const loaded = loadOverrides(storage);
    state.overrides = loaded.overrides;
    state.storageWritable = loaded.writable;
    state.storageWarning = loaded.warning;
    return loaded;
  }

  // ---------- Rendering ----------
  function renderOpportunityBar() {
    const select = $('playbookOpportunitySelect');
    const list = available();
    const active = selectedOpportunity();
    const unavailable = Boolean(state.selectedOpportunityId) && !active;
    if (select) {
      select.replaceChildren();
      const none = el('option', '', 'Sem oportunidade (base reutilizável)');
      none.value = '';
      select.append(none);
      if (unavailable) {
        const gone = el('option', '', 'Seleção atual indisponível');
        gone.value = state.selectedOpportunityId;
        select.append(gone);
      }
      for (const item of list) {
        const option = el('option', '', label(item));
        option.value = item.id;
        select.append(option);
      }
      select.value = state.selectedOpportunityId || '';
      select.disabled = state.status !== 'ready';
    }
    const badge = $('playbookOpportunityState');
    if (badge) {
      badge.textContent = active ? 'Ajustes desta vaga' : unavailable ? 'Seleção indisponível' : 'Base reutilizável';
      badge.className = `badge ${active ? 'online' : unavailable ? 'error' : ''}`.trim();
    }
    let hint;
    if (active) hint = `Ajustes salvos apenas para ${label(active)}. A base reutilizável e as outras vagas não mudam.`;
    else if (unavailable) hint = 'A oportunidade selecionada foi arquivada ou excluída. Escolha outra vaga ou volte à base reutilizável.';
    else if (list.length) hint = 'Exibindo a base reutilizável. Selecione uma oportunidade para criar ajustes específicos sem alterar a base.';
    else hint = 'Nenhuma oportunidade salva. Cadastre uma em “Gerenciar vagas”, na tela principal, para personalizar entradas por vaga.';
    setText('playbookOpportunityHint', hint);
  }

  function renderWarnings() {
    const warnings = [state.storageWarning, state.opportunitiesWarning].filter(Boolean);
    setText('playbookStorageWarning', warnings.join(' '));
    show('playbookStorageWarning', warnings.length > 0);
  }

  function renderStats() {
    const node = $('playbookStats');
    if (!node) return;
    if (state.status === 'loading') { node.textContent = 'Carregando playbook local…'; return; }
    if (state.status === 'unavailable') { node.textContent = 'Playbook indisponível'; return; }
    const customized = currentOverrides().size;
    const items = [[state.entries.length, 'entradas'], [state.groups.length, 'categorias']];
    if (selectedOpportunity()) items.push([customized, 'personalizadas nesta vaga']);
    node.replaceChildren(...items.map(([count, text]) => {
      const stat = el('span', 'stat');
      stat.append(el('strong', '', String(count)), doc.createTextNode(` ${text}`));
      return stat;
    }));
  }

  function renderCategories() {
    const select = $('playbookCategory');
    if (!select) return;
    const current = select.value || '';
    select.replaceChildren();
    const all = el('option', '', 'Todas as categorias');
    all.value = '';
    select.append(all);
    for (const group of state.groups) {
      const option = el('option', '', `${group.category} (${group.entries.length})`);
      option.value = group.category;
      select.append(option);
    }
    select.value = state.groups.some(group => group.category === current) ? current : '';
  }

  function visibleEntries() {
    const base = filterEntries(state.entries, {
      query: $('playbookSearch')?.value ?? '',
      category: $('playbookCategory')?.value ?? '',
      onlyCustomized: Boolean($('playbookOnlyCustomized')?.checked),
      overrides: currentOverrides(),
    });
    const kindFilter = $('playbookKindFilter')?.value ?? '';
    if (!kindFilter) return base;
    if (kindFilter === 'personal') return base.filter(e => e.kind === 'personal');
    if (kindFilter === 'technical') return base.filter(e => e.kind !== 'personal');
    if (kindFilter === 'behavioral') {
      return base.filter(e => e.kind === 'personal' || /carreira|lideran|comportament/i.test(e.category));
    }
    return base;
  }

  function renderList() {
    const list = $('playbookList');
    if (!list) return;
    list.replaceChildren();
    const ready = state.status === 'ready';
    for (const id of ['playbookSearch', 'playbookCategory', 'playbookKindFilter', 'playbookOnlyCustomized']) { const node = $(id); if (node) node.disabled = !ready; }
    show('playbookEmptySource', state.status === 'empty');
    show('playbookUnavailable', state.status === 'unavailable');
    if (!ready) { show('playbookNoResults', false); setText('playbookCount', ''); return; }
    const visible = visibleEntries();
    const overrides = currentOverrides();
    show('playbookNoResults', visible.length === 0);
    setText('playbookCount', `${visible.length} de ${state.entries.length} entradas${overrides.size ? ` · ${overrides.size} personalizadas nesta vaga` : ''}`);
    const visibleIds = new Set(visible.map(entry => entry.id));
    for (const group of state.groups) {
      const entries = group.entries.filter(entry => visibleIds.has(entry.id));
      if (!entries.length) continue;
      const section = el('section', 'playbook-group');
      section.append(el('h3', '', `${group.category} · ${entries.length}`));
      const ul = el('ul');
      for (const entry of entries) {
        const li = el('li');
        const button = el('button', `playbook-item${entry.id === state.selectedEntryId ? ' selected' : ''}`);
        button.type = 'button';
        button.dataset.entryId = entry.id;
        if (entry.id === state.selectedEntryId) button.setAttribute('aria-current', 'true');
        button.append(el('span', 'playbook-item-title', entry.title));
        if (overrides.has(entry.id)) button.append(el('span', 'badge online', 'Personalizada'));
        button.addEventListener('click', () => selectEntry(entry.id));
        li.append(button);
        ul.append(li);
      }
      section.append(ul);
      list.append(section);
    }
  }

  function fillList(id, items) {
    const node = $(id);
    if (!node) return;
    node.replaceChildren(...items.map(text => { const li = el('li', '', text); li.lang = 'en'; return li; }));
  }

  function renderDetail() {
    const entry = selectedEntry();
    show('playbookDetailPlaceholder', !entry && state.status === 'ready');
    show('playbookDetailBody', Boolean(entry));
    if (!entry) return;
    const opportunity = selectedOpportunity();
    const override = opportunity ? currentOverrides().get(entry.id) : null;
    const effective = effectiveEntry(entry, override);
    const editing = state.editing && state.editing.entryId === entry.id;

    setText('playbookDetailMeta', `${entry.category} · ${entry.kind === 'personal' ? 'Resposta pessoal' : 'Tema técnico'}`);
    setText('playbookDetailTitle', entry.title);
    const badge = $('playbookDetailBadge');
    if (badge) {
      badge.textContent = effective.customized ? `Personalizada para ${label(opportunity)}` : 'Conteúdo original';
      badge.className = `badge ${effective.customized ? 'online' : ''}`.trim();
    }
    fillList('playbookDetailQuestions', entry.questions);
    show('playbookQuestionsBlock', entry.questions.length > 1);

    // Customized version first (when present); the original stays visible but collapsed, so the distinction is explicit.
    show('playbookCustomBlock', effective.customized);
    if (effective.customized) {
      setText('playbookCustomLabel', `Versão para ${label(opportunity)} · nota de preparação (não é fato confirmado)`);
      setText('playbookCustomAnswer', effective.answer);
      setText('playbookCustomUpdated', effective.updatedAt ? `Salva em ${effective.updatedAt.slice(0, 16).replace('T', ' ')}` : '');
    }
    show('playbookBaseChanged', effective.baseChanged);
    const baseWrap = $('playbookBaseWrap');
    if (baseWrap) baseWrap.open = !effective.customized;
    setText('playbookBaseSummary', effective.customized ? 'Ver conteúdo original (base reutilizável)' : 'Conteúdo original (base reutilizável)');
    setText('playbookBaseAnswer', entry.answer);

    fillList('playbookFollow', entry.follow);
    show('playbookFollowBlock', entry.follow.length > 0);
    setText('playbookProvenance', entry.provenance);

    const canEdit = Boolean(opportunity) && state.storageWritable;
    const editBtn = $('playbookEditBtn');
    if (editBtn) {
      editBtn.hidden = Boolean(editing);
      editBtn.disabled = !canEdit;
      editBtn.textContent = effective.customized ? 'Editar personalização' : 'Personalizar para esta vaga';
    }
    const restoreBtn = $('playbookRestoreBtn');
    if (restoreBtn) restoreBtn.hidden = Boolean(editing) || !effective.customized;
    setText('playbookEditHint', canEdit ? '' : !opportunity
      ? 'Selecione uma oportunidade acima para personalizar esta entrada. A base reutilizável é somente leitura.'
      : 'As personalizações não podem ser salvas neste navegador.');
    show('playbookEditHint', !canEdit && !editing);

    show('playbookEditor', Boolean(editing));
    if (editing) {
      const editingFor = state.opportunities.find(item => item.id === state.editing.opportunityId);
      setText('playbookEditorLabel', `Texto personalizado para ${editingFor ? label(editingFor) : 'a vaga selecionada'}`);
      renderEditorCount();
    }
  }

  function renderEditorCount() {
    const length = ($('playbookEditorText')?.value ?? '').length;
    const dirty = isDirty();
    setText('playbookEditorCount', `${length} / ${OVERRIDE_MAX_CHARS} caracteres${dirty ? ' · alterações não salvas' : ''}`);
    show('playbookEditorState', dirty);
  }

  function render() {
    renderWarnings();
    renderOpportunityBar();
    renderStats();
    renderList();
    renderDetail();
  }

  // ---------- Actions ----------
  function guardDirty(message, proceed, onCancel = () => render()) {
    if (!isDirty()) { proceed(); return false; }
    requestConfirm(message, () => { state.editing = null; proceed(); }, onCancel, 'Descartar alterações');
    return false;
  }

  function selectOpportunity(id, { force = false } = {}) {
    const next = typeof id === 'string' && id ? id : null;
    if (next === state.selectedOpportunityId) { render(); return true; }
    if (next && !available().some(item => item.id === next)) {
      setFeedback('A oportunidade selecionada não está disponível ou está arquivada.', 'error');
      render();
      return false;
    }
    const apply = () => {
      closeConfirm();
      state.editing = null;
      state.selectedOpportunityId = next;
      setFeedback('');
      render();
    };
    if (!force && isDirty()) {
      return guardDirty('Existem alterações não salvas nesta entrada. Trocar de oportunidade descarta essas alterações.', apply);
    }
    apply();
    return true;
  }

  function selectEntry(id, { force = false } = {}) {
    if (!state.entries.some(entry => entry.id === id)) return false;
    const apply = () => {
      closeConfirm();
      if (state.editing && state.editing.entryId !== id) state.editing = null;
      state.selectedEntryId = id;
      setFeedback('');
      render();
      $('playbookDetailTitle')?.focus();
    };
    if (!force && isDirty() && state.editing.entryId !== id) {
      return guardDirty('Existem alterações não salvas nesta entrada. Abrir outra entrada descarta essas alterações.', apply);
    }
    apply();
    return true;
  }

  function startEdit() {
    const entry = selectedEntry();
    const opportunity = selectedOpportunity();
    if (!entry || !opportunity || !state.storageWritable) return false;
    const override = currentOverrides().get(entry.id) || null;
    const initial = override ? override.answer : entry.answer;
    state.editing = { entryId: entry.id, opportunityId: opportunity.id, baseline: override ? override.answer : null, initial };
    const editor = $('playbookEditorText');
    if (editor) { editor.value = initial; editor.maxLength = OVERRIDE_MAX_CHARS; }
    setFeedback('');
    render();
    editor?.focus();
    return true;
  }

  function cancelEdit({ force = false } = {}) {
    if (!state.editing) return false;
    const apply = () => {
      closeConfirm();
      state.editing = null;
      setFeedback('Edição cancelada. Nenhuma alteração foi salva.');
      render();
      $('playbookEditBtn')?.focus();
    };
    if (!force && isDirty()) {
      requestConfirm('Descartar as alterações não salvas desta personalização?', apply, () => $('playbookEditorText')?.focus(), 'Descartar alterações');
      return false;
    }
    apply();
    return true;
  }

  function saveEdit({ force = false } = {}) {
    const editing = state.editing;
    if (!editing) return { ok: false };
    closeConfirm();
    const entry = state.entries.find(item => item.id === editing.entryId);
    refreshOpportunities();
    const opportunity = available().find(item => item.id === editing.opportunityId);
    if (!entry || !opportunity) {
      const error = 'A oportunidade desta edição não está mais disponível (arquivada ou excluída). Seu texto continua na tela; copie-o se precisar.';
      setFeedback(error, 'error');
      renderOpportunityBar();
      return { ok: false, error };
    }
    const result = persistOverride(storage, {
      opportunityId: opportunity.id, entryId: entry.id, answer: $('playbookEditorText')?.value ?? '',
      baseAnswer: entry.answer, expectedPrevious: editing.baseline, force, now: nowFn(),
    });
    if (result.conflict) {
      requestConfirm(`${result.error} Deseja sobrescrever com o seu texto?`, () => saveEdit({ force: true }),
        () => setFeedback('Nada foi sobrescrito. Seu texto continua na tela.', 'error'), 'Sobrescrever');
      return result;
    }
    if (!result.ok) {
      setFeedback(result.error, 'error');
      if (result.field === 'answer') $('playbookEditorText')?.focus();
      return result;
    }
    state.overrides = result.overrides;
    state.editing = null;
    setFeedback(result.removed
      ? 'O texto é igual ao original: nenhuma personalização foi mantida para esta vaga.'
      : `Personalização salva neste navegador para ${label(opportunity)}.`, 'success');
    render();
    $('playbookEditBtn')?.focus();
    return result;
  }

  function restoreOriginal({ force = false } = {}) {
    const entry = selectedEntry();
    const opportunity = selectedOpportunity();
    if (!entry || !opportunity || !currentOverrides().has(entry.id)) return false;
    if (!force) {
      requestConfirm(`Restaurar o conteúdo original desta entrada para ${label(opportunity)}? A personalização desta vaga será removida; a base reutilizável e as outras vagas não mudam.`,
        () => restoreOriginal({ force: true }), () => $('playbookRestoreBtn')?.focus(), 'Restaurar original');
      return false;
    }
    closeConfirm();
    const result = removeOverride(storage, { opportunityId: opportunity.id, entryId: entry.id });
    if (!result.ok) { setFeedback(result.error, 'error'); return false; }
    state.overrides = result.overrides;
    state.editing = null;
    setFeedback('Conteúdo original restaurado para esta vaga.', 'success');
    render();
    $('playbookEditBtn')?.focus();
    return true;
  }

  /** Another tab changed opportunities or overrides: reload them without touching an open editor draft. */
  function syncFromStorage() {
    refreshOpportunities();
    refreshOverrides();
    if (state.selectedOpportunityId && !selectedOpportunity() && !state.editing) {
      state.selectedOpportunityId = null;
      setFeedback('A oportunidade selecionada foi arquivada ou excluída. Exibindo a base reutilizável.', 'error');
    }
    render();
  }

  async function init() {
    const loadedOpportunities = refreshOpportunities();
    // Only a cleanly read opportunity list may drop overrides of opportunities that no longer exist.
    if (loadedOpportunities.storageAvailable && !loadedOpportunities.corrupt) {
      pruneOrphanOverrides(storage, new Set(loadedOpportunities.items.map(item => item.id)));
    }
    refreshOverrides();
    state.selectedOpportunityId = selectedOpportunityFrom(loadedOpportunities);
    bindEvents();
    render();
    try {
      const built = buildPlaybookEntries(await loadPreparation());
      if (!built.ok) throw new Error('formato inesperado');
      state.entries = built.entries;
      state.groups = built.groups;
      state.status = built.entries.length ? 'ready' : 'empty';
    } catch (error) {
      state.status = 'unavailable';
      setText('playbookUnavailable', `Playbook indisponível: não foi possível carregar o material local (${String(error?.message || 'erro').slice(0, 80)}). Verifique se o Interview Lab está em execução e recarregue a página.`);
    }
    renderCategories();
    render();
    return state;
  }

  function selectedOpportunityFrom(loaded) {
    const id = loaded.activeOpportunityId;
    return id && loaded.items.some(item => item.id === id && !item.archived) ? id : null;
  }

  function bindEvents() {
    $('playbookOpportunitySelect')?.addEventListener('change', event => selectOpportunity(event.currentTarget?.value ?? ''));
    $('playbookSearch')?.addEventListener('input', renderList);
    $('playbookCategory')?.addEventListener('change', renderList);
    $('playbookKindFilter')?.addEventListener('change', renderList);
    $('playbookOnlyCustomized')?.addEventListener('change', renderList);
    $('playbookEditBtn')?.addEventListener('click', () => startEdit());
    $('playbookRestoreBtn')?.addEventListener('click', () => restoreOriginal());
    $('playbookCancelBtn')?.addEventListener('click', () => cancelEdit());
    $('playbookEditor')?.addEventListener('submit', event => { event.preventDefault(); saveEdit(); });
    $('playbookEditorText')?.addEventListener('input', renderEditorCount);
    $('playbookEditorText')?.addEventListener('keydown', event => {
      if (event.key === 'Escape') { event.preventDefault?.(); cancelEdit(); }
      else if (event.key === 'Enter' && event.ctrlKey) { event.preventDefault?.(); saveEdit(); }
    });
    $('playbookConfirmAccept')?.addEventListener('click', confirmPending);
    $('playbookConfirmCancel')?.addEventListener('click', cancelPending);
    win?.addEventListener?.('beforeunload', event => {
      if (!isDirty()) return;
      event.preventDefault?.();
      event.returnValue = '';
    });
    win?.addEventListener?.('storage', event => {
      if (event?.key === null || event?.key === OVERRIDES_KEY || event?.key === OPPORTUNITIES_KEY) syncFromStorage();
    });
  }

  return {
    state, init, render, selectOpportunity, selectEntry, startEdit, cancelEdit, saveEdit, restoreOriginal,
    confirmPending, cancelPending, isDirty, syncFromStorage, visibleEntries,
  };
}

if (typeof document !== 'undefined' && document.getElementById('playbookApp') && !document.getElementById('studioShell')) {
  createPlaybookController().init();
}
