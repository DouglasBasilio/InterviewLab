import { removeOpportunityOverrides } from './playbook-store.mjs';

export const STORAGE_KEY = 'interviewLab.opportunities.v1';
export const SCHEMA_VERSION = 1;
export const MAX_OPPORTUNITIES = 200;

export const OPPORTUNITY_LIMITS = Object.freeze({
  company: 120,
  title: 120,
  description: 8000,
  url: 500,
  seniority: 60,
  workModel: 60,
  language: 40,
  notes: 2000,
});

const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
export const MANUAL_OVERRIDE_VALUE = '__manual_override__';

function hasForbiddenOwnKeys(obj) {
  if (!obj || typeof obj !== 'object') return false;
  return Object.getOwnPropertyNames(obj).some(key => FORBIDDEN_KEYS.has(key));
}

function cleanSingleLine(value) {
  if (typeof value !== 'string') return '';
  return value
    .replace(/[\u0000-\u001f\u007f]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function cleanMultiLine(value) {
  if (typeof value !== 'string') return '';
  return value
    .replace(/\r\n?/g, '\n')
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]+/g, '')
    .trim();
}

function makeOpportunityId() {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return `opp_${crypto.randomUUID()}`;
  }
  return `opp_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 10)}`;
}

/**
 * Validates an optional opportunity URL.
 * Only http:// and https:// URLs are permitted; URLs are treated strictly as inert metadata and never fetched.
 */
export function validateOpportunityUrl(raw) {
  if (raw === undefined || raw === null) return { ok: true, value: '' };
  if (typeof raw !== 'string') {
    return { ok: false, field: 'url', error: 'A URL da vaga precisa ser texto.' };
  }
  const trimmed = cleanSingleLine(raw);
  if (!trimmed) return { ok: true, value: '' };
  if (trimmed.length > OPPORTUNITY_LIMITS.url) {
    return {
      ok: false,
      field: 'url',
      error: `A URL excede o limite de ${OPPORTUNITY_LIMITS.url} caracteres.`,
    };
  }
  if (/\s/.test(trimmed)) {
    return {
      ok: false,
      field: 'url',
      error: 'Informe uma URL válida começando com http:// ou https:// (sem espaços).',
    };
  }
  let parsed;
  try {
    parsed = new URL(trimmed);
  } catch {
    return {
      ok: false,
      field: 'url',
      error: 'Informe uma URL válida começando com http:// ou https:// (ou deixe em branco).',
    };
  }
  if ((parsed.protocol !== 'http:' && parsed.protocol !== 'https:') || !parsed.hostname) {
    return {
      ok: false,
      field: 'url',
      error: 'Apenas URLs http:// ou https:// são permitidas como referência.',
    };
  }
  return { ok: true, value: trimmed };
}

/**
 * Validates and normalizes user-entered opportunity fields.
 */
export function validateOpportunityInput(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input) || hasForbiddenOwnKeys(input)) {
    return { ok: false, field: 'form', error: 'Dados da oportunidade inválidos.' };
  }

  for (const field of Object.keys(OPPORTUNITY_LIMITS)) {
    if (input[field] !== undefined && input[field] !== null && typeof input[field] !== 'string') {
      return { ok: false, field, error: `O campo ${field} precisa ser texto.` };
    }
  }

  const company = cleanSingleLine(input.company ?? '');
  if (!company) {
    return { ok: false, field: 'company', error: 'Informe o nome da empresa.' };
  }
  if (company.length > OPPORTUNITY_LIMITS.company) {
    return {
      ok: false,
      field: 'company',
      error: `O nome da empresa excede o limite de ${OPPORTUNITY_LIMITS.company} caracteres.`,
    };
  }

  const title = cleanSingleLine(input.title ?? '');
  if (!title) {
    return { ok: false, field: 'title', error: 'Informe o cargo ou título da vaga.' };
  }
  if (title.length > OPPORTUNITY_LIMITS.title) {
    return {
      ok: false,
      field: 'title',
      error: `O cargo excede o limite de ${OPPORTUNITY_LIMITS.title} caracteres.`,
    };
  }

  const description = cleanMultiLine(input.description ?? '');
  if (description.length > OPPORTUNITY_LIMITS.description) {
    return {
      ok: false,
      field: 'description',
      error: `A descrição da vaga excede o limite de ${OPPORTUNITY_LIMITS.description} caracteres.`,
    };
  }

  const urlCheck = validateOpportunityUrl(input.url ?? '');
  if (!urlCheck.ok) return urlCheck;

  const seniority = cleanSingleLine(input.seniority ?? '');
  if (seniority.length > OPPORTUNITY_LIMITS.seniority) {
    return {
      ok: false,
      field: 'seniority',
      error: `A senioridade excede o limite de ${OPPORTUNITY_LIMITS.seniority} caracteres.`,
    };
  }

  const workModel = cleanSingleLine(input.workModel ?? '');
  if (workModel.length > OPPORTUNITY_LIMITS.workModel) {
    return {
      ok: false,
      field: 'workModel',
      error: `A modalidade excede o limite de ${OPPORTUNITY_LIMITS.workModel} caracteres.`,
    };
  }

  const language = cleanSingleLine(input.language ?? '');
  if (language.length > OPPORTUNITY_LIMITS.language) {
    return {
      ok: false,
      field: 'language',
      error: `O idioma excede o limite de ${OPPORTUNITY_LIMITS.language} caracteres.`,
    };
  }

  const notes = cleanMultiLine(input.notes ?? '');
  if (notes.length > OPPORTUNITY_LIMITS.notes) {
    return {
      ok: false,
      field: 'notes',
      error: `As notas excedem o limite de ${OPPORTUNITY_LIMITS.notes} caracteres.`,
    };
  }

  return {
    ok: true,
    value: {
      company,
      title,
      description,
      url: urlCheck.value,
      seniority,
      workModel,
      language,
      notes,
    },
  };
}

export function createOpportunityRecord(input, { id = makeOpportunityId(), now = new Date().toISOString() } = {}) {
  const checked = validateOpportunityInput(input);
  if (!checked.ok) return checked;
  return {
    ok: true,
    record: {
      id: String(id),
      ...checked.value,
      archived: Boolean(input.archived),
      createdAt: String(now),
      updatedAt: String(now),
    },
  };
}

export function updateOpportunityRecord(existing, input, { now = new Date().toISOString() } = {}) {
  if (!existing || typeof existing !== 'object' || typeof existing.id !== 'string' || !existing.id.trim()) {
    return { ok: false, field: 'form', error: 'Registro original da oportunidade é inválido.' };
  }
  const checked = validateOpportunityInput(input);
  if (!checked.ok) return checked;
  return {
    ok: true,
    record: {
      id: existing.id,
      ...checked.value,
      archived: input.archived !== undefined ? Boolean(input.archived) : Boolean(existing.archived),
      createdAt: typeof existing.createdAt === 'string' && existing.createdAt ? existing.createdAt : String(now),
      updatedAt: String(now),
    },
  };
}

function sanitizeStoredRecord(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw) || hasForbiddenOwnKeys(raw)) return null;
  if (typeof raw.id !== 'string' || !/^[A-Za-z0-9_-]{3,80}$/.test(raw.id)) return null;
  if (raw.archived !== undefined && typeof raw.archived !== 'boolean') return null;
  const checked = validateOpportunityInput(raw);
  if (!checked.ok) return null;
  const createdAt = typeof raw.createdAt === 'string' && raw.createdAt.length <= 40 ? raw.createdAt : new Date(0).toISOString();
  const updatedAt = typeof raw.updatedAt === 'string' && raw.updatedAt.length <= 40 ? raw.updatedAt : createdAt;
  return {
    id: raw.id,
    ...checked.value,
    archived: Boolean(raw.archived),
    createdAt,
    updatedAt,
  };
}

/**
 * Loads opportunities from storage with schema validation and corrupt-record isolation.
 */
export function loadOpportunitiesState(storage) {
  const empty = {
    version: SCHEMA_VERSION,
    activeOpportunityId: null,
    items: [],
    storageAvailable: Boolean(storage && typeof storage.getItem === 'function'),
    corrupt: false,
    warning: '',
  };
  if (!empty.storageAvailable) {
    return {
      ...empty,
      warning: 'Armazenamento local indisponível neste navegador. As oportunidades valerão apenas nesta sessão.',
    };
  }

  let raw;
  try {
    raw = storage.getItem(STORAGE_KEY);
  } catch {
    return {
      ...empty,
      storageAvailable: false,
      warning: 'Não foi possível acessar o armazenamento local deste navegador.',
    };
  }

  if (raw === null || raw === undefined || raw === '') {
    return empty;
  }

  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return {
      ...empty,
      corrupt: true,
      warning: 'Os dados salvos de oportunidades estavam corrompidos. Um estado limpo e seguro foi iniciado.',
    };
  }

  if (
    !parsed ||
    typeof parsed !== 'object' ||
    Array.isArray(parsed) ||
    hasForbiddenOwnKeys(parsed) ||
    parsed.version !== SCHEMA_VERSION ||
    !Array.isArray(parsed.items)
  ) {
    return {
      ...empty,
      corrupt: true,
      warning: 'Formato de armazenamento de oportunidades incompatível ou inválido. Um estado seguro foi carregado.',
    };
  }

  const items = [];
  const seenIds = new Set();
  let dropped = 0;

  for (const candidate of parsed.items.slice(0, MAX_OPPORTUNITIES)) {
    const clean = sanitizeStoredRecord(candidate);
    if (!clean || seenIds.has(clean.id)) {
      dropped++;
      continue;
    }
    seenIds.add(clean.id);
    items.push(clean);
  }
  if (parsed.items.length > MAX_OPPORTUNITIES) {
    dropped += parsed.items.length - MAX_OPPORTUNITIES;
  }

  const requestedActive = typeof parsed.activeOpportunityId === 'string' && parsed.activeOpportunityId
    ? parsed.activeOpportunityId
    : null;
  const activeRecord = requestedActive ? items.find(item => item.id === requestedActive && !item.archived) : null;

  return {
    version: SCHEMA_VERSION,
    activeOpportunityId: activeRecord ? activeRecord.id : null,
    items,
    storageAvailable: true,
    corrupt: dropped > 0,
    warning: dropped > 0
      ? 'Alguns registros inválidos foram ignorados ao carregar as oportunidades salvas.'
      : '',
  };
}

/**
 * Persists opportunities state to localStorage, handling quota and access errors gracefully.
 */
export function saveOpportunitiesState(storage, { activeOpportunityId = null, items = [] } = {}) {
  if (!storage || typeof storage.setItem !== 'function') {
    return {
      ok: false,
      error: 'Armazenamento local indisponível. Os dados permanecem apenas na memória desta aba.',
    };
  }
  if (items.length > MAX_OPPORTUNITIES) {
    return {
      ok: false,
      error: `Limite máximo de ${MAX_OPPORTUNITIES} oportunidades atingido. Arquive ou exclua vagas antigas.`,
    };
  }
  const activeExists = activeOpportunityId && items.some(item => item.id === activeOpportunityId && !item.archived);
  const payload = JSON.stringify({
    version: SCHEMA_VERSION,
    activeOpportunityId: activeExists ? activeOpportunityId : null,
    items,
  });
  try {
    storage.setItem(STORAGE_KEY, payload);
    return { ok: true };
  } catch {
    return {
      ok: false,
      error: 'Não foi possível salvar no armazenamento local (espaço insuficiente ou acesso bloqueado). Seus dados na tela foram preservados.',
    };
  }
}

export function filterOpportunities(items = [], { query = '', showArchived = false } = {}) {
  const normalizedQuery = cleanSingleLine(query).toLowerCase();
  const terms = normalizedQuery ? normalizedQuery.split(/\s+/).filter(Boolean) : [];
  return items.filter(item => {
    if (!showArchived && item.archived) return false;
    if (!terms.length) return true;
    const haystack = [
      item.company,
      item.title,
      item.description,
      item.seniority,
      item.workModel,
      item.language,
      item.notes,
    ].join(' ').toLowerCase();
    return terms.every(term => haystack.includes(term));
  });
}

function emptyFormValues() {
  return {
    company: '',
    title: '',
    description: '',
    url: '',
    seniority: '',
    workModel: '',
    language: '',
    notes: '',
  };
}

export function createOpportunityController({
  doc = typeof document !== 'undefined' ? document : null,
  storage = typeof localStorage !== 'undefined' ? localStorage : null,
  sessionStore = typeof sessionStorage !== 'undefined' ? sessionStorage : null,
  onJobContextChange = () => {},
  onNotify = () => {},
  onNavigateToOpportunities = null,
  onOpportunitiesMutated = () => {},
  embeddedInModule = false,
  nowFn = () => new Date().toISOString(),
  idFn = makeOpportunityId,
} = {}) {
  const $ = id => doc?.getElementById(id) || null;

  const state = {
    items: [],
    activeOpportunityId: null,
    editingId: null,
    formBaseline: emptyFormValues(),
    panelOpen: false,
    pendingConfirm: null,
    storageAvailable: true,
    lastWarning: '',
  };

  function el(tag, className = '', text = '') {
    const node = doc.createElement(tag);
    if (className) node.className = className;
    if (text) node.textContent = text;
    return node;
  }

  function getActiveOpportunity() {
    if (!state.activeOpportunityId) return null;
    return state.items.find(item => item.id === state.activeOpportunityId && !item.archived) || null;
  }

  function readFormValues() {
    return {
      company: cleanSingleLine($('oppCompany')?.value ?? ''),
      title: cleanSingleLine($('oppTitle')?.value ?? ''),
      description: cleanMultiLine($('oppDescription')?.value ?? ''),
      url: cleanSingleLine($('oppUrl')?.value ?? ''),
      seniority: cleanSingleLine($('oppSeniority')?.value ?? ''),
      workModel: cleanSingleLine($('oppWorkModel')?.value ?? ''),
      language: cleanSingleLine($('oppLanguage')?.value ?? ''),
      notes: cleanMultiLine($('oppNotes')?.value ?? ''),
    };
  }

  function assignField(id, rawValue, { isSelect = false, multiline = false } = {}) {
    const node = $(id);
    if (!node) return;
    const cleaned = multiline ? cleanMultiLine(rawValue) : cleanSingleLine(rawValue);
    if (isSelect) {
      const existingChildren = Array.from(node.children || []);
      if (existingChildren.some(ch => ch?.dataset?.customOption === 'true')) {
        const kept = existingChildren.filter(ch => ch?.dataset?.customOption !== 'true');
        if (typeof node.replaceChildren === 'function') {
          node.replaceChildren(...kept);
        }
      }
      const currentChildren = Array.from(node.children || []);
      const hasOptions = node.tagName === 'SELECT' || currentChildren.some(ch => ch?.tagName === 'OPTION');
      if (cleaned && hasOptions && !currentChildren.some(ch => ch?.value === cleaned)) {
        const customOpt = el('option', '', cleaned);
        customOpt.value = cleaned;
        if (customOpt.dataset) customOpt.dataset.customOption = 'true';
        node.append(customOpt);
      }
    }
    node.value = cleaned;
  }

  function writeFormValues(values) {
    const v = { ...emptyFormValues(), ...values };
    assignField('oppCompany', v.company);
    assignField('oppTitle', v.title);
    assignField('oppDescription', v.description, { multiline: true });
    assignField('oppUrl', v.url);
    assignField('oppSeniority', v.seniority, { isSelect: true });
    assignField('oppWorkModel', v.workModel, { isSelect: true });
    assignField('oppLanguage', v.language, { isSelect: true });
    assignField('oppNotes', v.notes, { multiline: true });
    state.formBaseline = readFormValues();
  }

  function isFormDirty() {
    const current = readFormValues();
    const base = state.formBaseline;
    return Object.keys(base).some(key => current[key] !== base[key]);
  }

  function isManualJobModified() {
    const jobInput = $('job');
    if (!jobInput) return false;
    const currentJob = cleanMultiLine(jobInput.value);
    const active = getActiveOpportunity();
    if (active) {
      return currentJob !== cleanMultiLine(active.description);
    }
    return Boolean(currentJob) && !state.items.some(item => cleanMultiLine(item.description) === currentJob);
  }

  function setFeedback(text, kind = 'info') {
    const node = $('opportunityFeedback');
    if (!node) return;
    if (!text) {
      node.hidden = true;
      node.textContent = '';
      node.className = 'opportunity-feedback';
      return;
    }
    node.hidden = false;
    node.textContent = text;
    node.className = `opportunity-feedback ${kind}`;
  }

  function closeConfirm() {
    state.pendingConfirm = null;
    const bar = $('opportunityConfirmBar');
    if (bar) bar.hidden = true;
    const msg = $('opportunityConfirmMessage');
    if (msg) msg.textContent = '';
  }

  function requestConfirm(messageText, onAccept, onCancel = () => {}) {
    state.pendingConfirm = { message: messageText, onAccept, onCancel };
    const bar = $('opportunityConfirmBar');
    const msg = $('opportunityConfirmMessage');
    if (msg) msg.textContent = messageText;
    if (bar) {
      bar.hidden = false;
      $('opportunityConfirmAcceptBtn')?.focus();
    }
  }

  function confirmPendingAction() {
    const pending = state.pendingConfirm;
    if (!pending) return false;
    closeConfirm();
    pending.onAccept();
    return true;
  }

  function cancelPendingAction() {
    const pending = state.pendingConfirm;
    if (!pending) return false;
    closeConfirm();
    pending.onCancel();
    return true;
  }

  function syncJobToSession() {
    const jobInput = $('job');
    if (!jobInput) return;
    try {
      if (jobInput.value || state.activeOpportunityId) {
        sessionStore?.setItem('interviewLab.job', jobInput.value);
      } else {
        sessionStore?.removeItem('interviewLab.job');
      }
    } catch {}
  }

  function applyJobText(description, activeRecord) {
    const jobInput = $('job');
    if (jobInput) {
      jobInput.value = description;
    }
    try {
      if (description || activeRecord) sessionStore?.setItem('interviewLab.job', description);
      else sessionStore?.removeItem('interviewLab.job');
    } catch {}
    onJobContextChange(description, activeRecord);
  }

  function renderFormState() {
    const heading = $('opportunityFormTitle');
    const badge = $('opportunityFormState');
    const dirty = isFormDirty();
    const editingRecord = state.editingId ? state.items.find(item => item.id === state.editingId) : null;

    if (heading) {
      heading.textContent = editingRecord ? 'Editar oportunidade' : 'Nova oportunidade';
    }

    if (badge) {
      if (dirty) {
        badge.textContent = 'Alterações não salvas';
        badge.className = 'badge error';
      } else if (editingRecord) {
        badge.textContent = 'Salva';
        badge.className = 'badge online';
      } else {
        badge.textContent = 'Nova';
        badge.className = 'badge';
      }
    }

    const descCounter = $('oppDescriptionCounter');
    if (descCounter) {
      descCounter.textContent = `${($('oppDescription')?.value ?? '').length} / ${OPPORTUNITY_LIMITS.description}`;
    }
    const notesCounter = $('oppNotesCounter');
    if (notesCounter) {
      notesCounter.textContent = `${($('oppNotes')?.value ?? '').length} / ${OPPORTUNITY_LIMITS.notes}`;
    }
  }

  function renderActiveBar() {
    const select = $('activeOpportunitySelect');
    const badge = $('opportunityStateBadge');
    const countNode = $('opportunityCount');
    const totalCountNode = $('opportunityTotalBadge');
    const settingsHint = $('settingsOpportunityHint');
    const activeSummaryNode = $('copilotActiveOppSummary');
    const active = getActiveOpportunity();
    const available = state.items.filter(item => !item.archived);
    const manualModified = isManualJobModified();
    const currentJob = cleanMultiLine($('job')?.value ?? '');

    if (countNode) {
      countNode.textContent = String(available.length);
    }
    if (totalCountNode) {
      totalCountNode.textContent = `${available.length} ativa(s) · ${state.items.length} total`;
    }
    if (activeSummaryNode) {
      if (active && !manualModified) {
        const meta = [active.seniority, active.workModel, active.language ? active.language.toUpperCase() : ''].filter(Boolean).join(' · ');
        const stageHint = active.notes ? active.notes.split(/\n/)[0].slice(0, 72) : 'Etapa não informada';
        activeSummaryNode.textContent = `${meta ? `${meta} · ` : ''}${stageHint}`;
      } else if (active && manualModified) {
        activeSummaryNode.textContent = `Descrição editada manualmente (difere de ${active.company})`;
      } else if (currentJob) {
        activeSummaryNode.textContent = 'Descrição colada manualmente nesta sessão';
      } else {
        activeSummaryNode.textContent = 'Selecione uma oportunidade ou use modo manual';
      }
    }

    if (select) {
      select.replaceChildren();
      const noneOption = el('option', '', 'Sem oportunidade ativa (modo manual)');
      noneOption.value = '';
      select.append(noneOption);

      if (active && manualModified) {
        const overrideOpt = el(
          'option',
          '',
          `Texto editado manualmente (divergente de ${active.company} — ${active.title})`,
        );
        overrideOpt.value = MANUAL_OVERRIDE_VALUE;
        select.append(overrideOpt);
      }

      for (const item of available) {
        const meta = [item.seniority, item.workModel].filter(Boolean).join(' · ');
        const label = `${item.company} — ${item.title}${meta ? ` (${meta})` : ''}`;
        const opt = el('option', '', label);
        opt.value = item.id;
        select.append(opt);
      }
      select.value = active ? (manualModified ? MANUAL_OVERRIDE_VALUE : active.id) : '';
    }

    if (badge) {
      if (active && !manualModified) {
        badge.textContent = 'Vaga ativa';
        badge.className = 'badge online';
      } else if (active && manualModified) {
        badge.textContent = 'Texto editado manualmente';
        badge.className = 'badge error';
      } else if (currentJob) {
        badge.textContent = 'Modo manual (com vaga)';
        badge.className = 'badge';
      } else {
        badge.textContent = 'Sem vaga ativa';
        badge.className = 'badge';
      }
    }

    const settingsOppBadge = $('settingsOpportunityBadge');
    if (settingsOppBadge) {
      if (active && !manualModified) {
        settingsOppBadge.textContent = 'Ativa';
        settingsOppBadge.className = 'badge online';
      } else if (active && manualModified) {
        settingsOppBadge.textContent = 'Editada manualmente';
        settingsOppBadge.className = 'badge error';
      } else if (currentJob) {
        settingsOppBadge.textContent = 'Modo manual';
        settingsOppBadge.className = 'badge';
      } else {
        settingsOppBadge.textContent = 'Sem vaga ativa';
        settingsOppBadge.className = 'badge';
      }
    }

    if (settingsHint) {
      if (active && !manualModified) {
        settingsHint.textContent = `${active.company} — ${active.title}`;
      } else if (active && manualModified) {
        settingsHint.textContent = `Descrição editada manualmente (difere de ${active.company} — ${active.title}).`;
      } else if (currentJob) {
        settingsHint.textContent = 'Descrição manual nesta sessão (nenhuma vaga salva vinculada).';
      } else {
        settingsHint.textContent = 'Nenhuma vaga ativa. Selecione uma vaga salva ou cole a descrição abaixo.';
      }
    }
  }

  function renderList() {
    const listNode = $('opportunityList');
    const emptyNode = $('opportunityEmptyState');
    if (!listNode) return;

    const query = $('opportunitySearch')?.value ?? '';
    const showArchived = Boolean($('showArchivedOpportunities')?.checked);
    const visible = filterOpportunities(state.items, { query, showArchived });

    listNode.replaceChildren();

    if (!visible.length) {
      if (emptyNode) {
        emptyNode.hidden = false;
        emptyNode.textContent = state.items.length === 0
          ? 'Nenhuma oportunidade cadastrada neste navegador. Preencha empresa e cargo ao lado para começar.'
          : 'Nenhuma oportunidade encontrada para o filtro informado.';
      }
      return;
    }

    if (emptyNode) emptyNode.hidden = true;

    const manualModified = isManualJobModified();

    for (const item of visible) {
      const isActive = state.activeOpportunityId === item.id && !item.archived;
      const isOverridden = isActive && manualModified;
      const isEffectiveActive = isActive && !manualModified;
      const isEditing = state.editingId === item.id;
      const card = el(
        'div',
        `opportunity-item${isEffectiveActive ? ' active' : ''}${item.archived ? ' archived' : ''}${isEditing ? ' editing' : ''}`,
      );
      card.dataset.id = item.id;
      card.setAttribute('role', 'listitem');

      const head = el('div', 'opportunity-item-head');
      const titleGroup = el('div', 'opportunity-item-title');
      titleGroup.append(
        el('strong', 'opportunity-item-company', item.company),
        el('p', 'opportunity-item-role', item.title),
      );

      const badges = el('div', 'opportunity-item-badges');
      if (isEffectiveActive) badges.append(el('span', 'badge online', 'Ativa'));
      else if (isOverridden) badges.append(el('span', 'badge error', 'Texto editado manualmente'));
      if (item.archived) badges.append(el('span', 'badge', 'Arquivada'));
      if (isEditing) badges.append(el('span', 'badge accent', 'Em edição'));
      head.append(titleGroup, badges);
      card.append(head);

      const metaTags = [
        item.seniority,
        item.workModel === 'Remote' ? 'Remoto' : item.workModel === 'Hybrid' ? 'Híbrido' : item.workModel === 'On-site' ? 'Presencial' : item.workModel,
        item.language ? item.language.toUpperCase() : '',
      ].filter(Boolean);
      if (metaTags.length) {
        const tagRow = el('div', 'opportunity-item-tags');
        for (const tag of metaTags) {
          tagRow.append(el('span', 'opportunity-tag', tag));
        }
        card.append(tagRow);
      }

      const compactDesc = item.description ? cleanSingleLine(item.description) : '';
      const descNeedsDetails = Boolean(item.description && (compactDesc.length > 125 || item.description.includes('\n')));
      if (compactDesc) {
        const previewText = compactDesc.length > 125
          ? `${compactDesc.slice(0, 125).trimEnd()}…`
          : compactDesc;
        card.append(el('p', 'opportunity-item-desc', previewText));
      }

      if (item.url || item.notes || descNeedsDetails) {
        const details = el('details', 'opportunity-item-details');
        const summary = el('summary', '', 'Ver detalhes');
        const body = el('div', 'opportunity-item-details-body');

        if (item.description && descNeedsDetails) {
          const descBlock = el('div', 'opportunity-detail-block');
          descBlock.append(
            el('strong', '', 'Descrição da vaga'),
            el('p', 'opportunity-detail-text', item.description),
          );
          body.append(descBlock);
        }

        if (item.notes) {
          const notesBlock = el('div', 'opportunity-detail-block');
          notesBlock.append(
            el('strong', '', 'Notas da entrevista'),
            el('p', 'opportunity-detail-text', item.notes),
          );
          body.append(notesBlock);
        }

        if (item.url) {
          const urlBlock = el('div', 'opportunity-detail-block');
          urlBlock.append(
            el('strong', '', 'Link da vaga'),
            el('p', 'opportunity-detail-url mono', item.url),
          );
          body.append(urlBlock);
        }

        details.append(summary, body);
        card.append(details);
      }

      const actions = el('div', 'opportunity-item-actions');
      const mainActions = el('div', 'opportunity-item-actions-main');
      const secondaryActions = el('div', 'opportunity-item-actions-secondary');

      if (!item.archived) {
        if (isOverridden) {
          const restoreBtn = el('button', 'primary', 'Usar vaga');
          restoreBtn.type = 'button';
          restoreBtn.addEventListener('click', () => {
            selectActiveOpportunity(item.id);
          });
          mainActions.append(restoreBtn);

          const deactivateBtn = el('button', 'ghost', 'Desativar');
          deactivateBtn.type = 'button';
          deactivateBtn.addEventListener('click', () => {
            selectActiveOpportunity(null);
          });
          mainActions.append(deactivateBtn);

          const editBtn = el('button', 'ghost', 'Editar');
          editBtn.type = 'button';
          editBtn.addEventListener('click', () => {
            startEditOpportunity(item.id);
          });
          mainActions.append(editBtn);
        } else if (isActive) {
          const editBtn = el('button', 'soft', 'Editar');
          editBtn.type = 'button';
          editBtn.addEventListener('click', () => {
            startEditOpportunity(item.id);
          });
          mainActions.append(editBtn);

          const deactivateBtn = el('button', 'ghost', 'Desativar');
          deactivateBtn.type = 'button';
          deactivateBtn.addEventListener('click', () => {
            selectActiveOpportunity(null);
          });
          mainActions.append(deactivateBtn);
        } else {
          const selectBtn = el('button', 'primary', 'Usar vaga');
          selectBtn.type = 'button';
          selectBtn.addEventListener('click', () => {
            selectActiveOpportunity(item.id);
          });
          mainActions.append(selectBtn);

          const editBtn = el('button', 'ghost', 'Editar');
          editBtn.type = 'button';
          editBtn.addEventListener('click', () => {
            startEditOpportunity(item.id);
          });
          mainActions.append(editBtn);
        }

        const archiveBtn = el('button', 'quiet', 'Arquivar');
        archiveBtn.type = 'button';
        archiveBtn.addEventListener('click', () => {
          setArchivedOpportunity(item.id, true);
        });
        secondaryActions.append(archiveBtn);
      } else {
        const restoreBtn = el('button', 'soft', 'Restaurar');
        restoreBtn.type = 'button';
        restoreBtn.addEventListener('click', () => {
          setArchivedOpportunity(item.id, false);
        });
        mainActions.append(restoreBtn);

        const editBtn = el('button', 'ghost', 'Editar');
        editBtn.type = 'button';
        editBtn.addEventListener('click', () => {
          startEditOpportunity(item.id);
        });
        mainActions.append(editBtn);
      }

      const deleteBtn = el('button', 'quiet danger-quiet', 'Excluir');
      deleteBtn.type = 'button';
      deleteBtn.addEventListener('click', () => {
        deleteOpportunity(item.id);
      });
      secondaryActions.append(deleteBtn);

      actions.append(mainActions, secondaryActions);
      card.append(actions);
      listNode.append(card);
    }
  }

  function renderAll() {
    renderActiveBar();
    renderFormState();
    renderList();
  }

  function togglePanel(force) {
    const next = embeddedInModule ? true : (force !== undefined ? Boolean(force) : !state.panelOpen);
    state.panelOpen = next;
    const panel = $('opportunityPanel');
    const btn = $('toggleOpportunityPanelBtn');
    if (panel) panel.hidden = !next;
    if (btn && !embeddedInModule) btn.setAttribute('aria-expanded', String(next));
    return next;
  }

  function startNewOpportunity({ prefillDescription = '', force = false } = {}) {
    if (!force && isFormDirty()) {
      requestConfirm(
        'Existem alterações não salvas no formulário de oportunidade. Deseja descartá-las?',
        () => startNewOpportunity({ prefillDescription, force: true }),
      );
      return false;
    }
    closeConfirm();
    state.editingId = null;
    writeFormValues({
      ...emptyFormValues(),
      description: cleanMultiLine(prefillDescription).slice(0, OPPORTUNITY_LIMITS.description),
    });
    setFeedback('');
    renderAll();
    $('oppCompany')?.focus();
    return true;
  }

  function startEditOpportunity(id, { force = false } = {}) {
    const record = state.items.find(item => item.id === id);
    if (!record) return false;
    if (!force && isFormDirty() && state.editingId !== id) {
      requestConfirm(
        'Existem alterações não salvas no formulário de oportunidade. Deseja descartá-las para editar outra vaga?',
        () => startEditOpportunity(id, { force: true }),
      );
      return false;
    }
    closeConfirm();
    state.editingId = record.id;
    writeFormValues(record);
    setFeedback('');
    togglePanel(true);
    renderAll();
    $('oppCompany')?.focus();
    return true;
  }

  function saveOpportunity({ activate = false } = {}) {
    closeConfirm();
    const raw = readFormValues();
    const now = nowFn();

    let result;
    let isUpdate = false;
    if (state.editingId) {
      const existing = state.items.find(item => item.id === state.editingId);
      if (!existing) {
        setFeedback('A oportunidade em edição não foi encontrada.', 'error');
        return { ok: false };
      }
      result = updateOpportunityRecord(existing, { ...raw, archived: activate ? false : existing.archived }, { now });
      isUpdate = true;
    } else {
      if (state.items.length >= MAX_OPPORTUNITIES) {
        const msg = `Limite máximo de ${MAX_OPPORTUNITIES} oportunidades atingido. Arquive ou exclua vagas antigas.`;
        setFeedback(msg, 'error');
        return { ok: false, error: msg };
      }
      result = createOpportunityRecord(raw, { id: idFn(), now });
    }

    if (!result.ok) {
      setFeedback(result.error, 'error');
      const fieldMap = {
        company: 'oppCompany',
        title: 'oppTitle',
        description: 'oppDescription',
        url: 'oppUrl',
        seniority: 'oppSeniority',
        workModel: 'oppWorkModel',
        language: 'oppLanguage',
        notes: 'oppNotes',
      };
      $(fieldMap[result.field])?.focus();
      return result;
    }

    const record = result.record;
    const nextItems = isUpdate
      ? state.items.map(item => (item.id === record.id ? record : item))
      : [record, ...state.items];
    const nextActiveId = activate
      ? record.id
      : state.activeOpportunityId;

    const persisted = saveOpportunitiesState(storage, {
      activeOpportunityId: nextActiveId,
      items: nextItems,
    });

    if (!persisted.ok && state.storageAvailable) {
      setFeedback(persisted.error, 'error');
      return persisted;
    }

    state.items = nextItems;
    const wasActiveSame = state.activeOpportunityId === record.id;
    const activeChangedOrUpdated = activate || wasActiveSame;
    if (activate) {
      state.activeOpportunityId = record.id;
    }
    if (activeChangedOrUpdated && state.activeOpportunityId === record.id) {
      applyJobText(record.description, record);
    }

    // Clear the form and exit edit mode after a successful save
    state.editingId = null;
    writeFormValues(emptyFormValues());

    if (activate && persisted.ok && !embeddedInModule) {
      togglePanel(false);
    }

    renderAll();
    onOpportunitiesMutated();
    if (!persisted.ok) {
      setFeedback(persisted.error, 'error');
      return { ok: true, record, memoryOnly: true };
    }
    const msg = activate
      ? `${record.company} salva e ativa.`
      : wasActiveSame
        ? `${record.company} atualizada e ativa.`
        : isUpdate
          ? `${record.company} atualizada.`
          : `${record.company} salva.`;
    setFeedback(msg, 'success');
    if (!embeddedInModule) onNotify(msg);
    return { ok: true, record };
  }

  function selectActiveOpportunity(id, { force = false } = {}) {
    if (id === MANUAL_OVERRIDE_VALUE) return false;
    const normalizedId = typeof id === 'string' && id.trim() ? id.trim() : null;
    if (normalizedId !== null) {
      const target = state.items.find(item => item.id === normalizedId && !item.archived);
      if (!target) {
        setFeedback('A oportunidade selecionada não está disponível ou está arquivada.', 'error');
        renderActiveBar();
        return false;
      }
    }

    if (!force && normalizedId && state.editingId === normalizedId && isFormDirty()) {
      const target = state.items.find(item => item.id === normalizedId);
      requestConfirm(
        `Existem alterações não salvas no formulário para "${target.company} — ${target.title}". Deseja ativar a versão salva anterior sem salvar as edições?`,
        () => selectActiveOpportunity(normalizedId, { force: true }),
        () => renderActiveBar(),
      );
      return false;
    }

    if (!force && isManualJobModified()) {
      const target = normalizedId ? state.items.find(item => item.id === normalizedId) : null;
      const promptMsg = target
        ? `O campo Descrição da vaga possui edições manuais não salvas que serão substituídas por "${target.company} — ${target.title}". Deseja continuar?`
        : 'O campo Descrição da vaga possui edições manuais que serão limpas ao desativar a oportunidade. Deseja continuar?';
      requestConfirm(
        promptMsg,
        () => selectActiveOpportunity(normalizedId, { force: true }),
        () => renderActiveBar(),
      );
      return false;
    }

    closeConfirm();
    const previousActiveId = state.activeOpportunityId;
    state.activeOpportunityId = normalizedId;

    const persisted = saveOpportunitiesState(storage, {
      activeOpportunityId: state.activeOpportunityId,
      items: state.items,
    });
    if (!persisted.ok && state.storageAvailable) {
      setFeedback(persisted.error, 'error');
    }

    const active = getActiveOpportunity();
    if (active) {
      applyJobText(active.description, active);
      if (previousActiveId !== active.id) {
        onNotify(`Vaga ativa: ${active.company}`);
      }
    } else {
      applyJobText('', null);
      if (previousActiveId !== null) {
        onNotify('Modo manual ativado (sem oportunidade selecionada).');
      }
    }

    renderAll();
    onOpportunitiesMutated();
    return true;
  }

  function clearActiveSelection({ preserveJobInput = false, silent = false } = {}) {
    closeConfirm();
    state.activeOpportunityId = null;
    saveOpportunitiesState(storage, {
      activeOpportunityId: null,
      items: state.items,
    });
    if (!preserveJobInput) {
      applyJobText('', null);
    } else {
      syncJobToSession();
    }
    renderAll();
    onOpportunitiesMutated();
    if (!silent) {
      onNotify('Modo manual ativado (sem oportunidade selecionada).');
    }
  }

  function setArchivedOpportunity(id, archived, { force = false } = {}) {
    const target = state.items.find(item => item.id === id);
    if (!target) return false;

    if (!force && state.editingId === id && isFormDirty()) {
      requestConfirm(
        `Existem alterações não salvas em "${target.company} — ${target.title}". Deseja descartá-las e ${archived ? 'arquivar' : 'restaurar'} a oportunidade?`,
        () => setArchivedOpportunity(id, archived, { force: true }),
      );
      return false;
    }

    closeConfirm();
    const updated = { ...target, archived: Boolean(archived), updatedAt: nowFn() };
    const nextItems = state.items.map(item => (item.id === id ? updated : item));
    const wasActive = state.activeOpportunityId === id && archived;
    const nextActiveId = wasActive ? null : state.activeOpportunityId;

    const persisted = saveOpportunitiesState(storage, {
      activeOpportunityId: nextActiveId,
      items: nextItems,
    });
    if (!persisted.ok && state.storageAvailable) {
      setFeedback(persisted.error, 'error');
      return false;
    }

    state.items = nextItems;
    state.activeOpportunityId = nextActiveId;
    if (state.editingId === id) {
      writeFormValues(updated);
    }
    if (wasActive) {
      applyJobText('', null);
    }

    renderAll();
    onOpportunitiesMutated();
    const msg = archived
      ? `${target.company} arquivada.`
      : `${target.company} restaurada.`;
    setFeedback(persisted.ok ? msg : persisted.error, persisted.ok ? 'info' : 'error');
    if (!embeddedInModule) onNotify(msg);
    return true;
  }

  function deleteOpportunity(id, { force = false } = {}) {
    const target = state.items.find(item => item.id === id);
    if (!target) return false;

    if (!force) {
      requestConfirm(
        `Excluir definitivamente a oportunidade "${target.company} — ${target.title}" e suas personalizações de playbook? Esta ação não pode ser desfeita.`,
        () => deleteOpportunity(id, { force: true }),
      );
      return false;
    }

    closeConfirm();
    const nextItems = state.items.filter(item => item.id !== id);
    const wasActive = state.activeOpportunityId === id;
    const nextActiveId = wasActive ? null : state.activeOpportunityId;

    const persisted = saveOpportunitiesState(storage, {
      activeOpportunityId: nextActiveId,
      items: nextItems,
    });
    if (!persisted.ok && state.storageAvailable) {
      setFeedback(persisted.error, 'error');
      return false;
    }

    if (persisted.ok) {
      removeOpportunityOverrides(storage, id);
    }

    state.items = nextItems;
    state.activeOpportunityId = nextActiveId;
    if (state.editingId === id) {
      state.editingId = null;
      writeFormValues(emptyFormValues());
    }
    if (wasActive) {
      applyJobText('', null);
    }

    renderAll();
    onOpportunitiesMutated();
    const msg = `${target.company} excluída.`;
    setFeedback(persisted.ok ? msg : persisted.error, persisted.ok ? 'info' : 'error');
    if (!embeddedInModule) onNotify(msg);
    return true;
  }

  function createFromCurrentJob() {
    const jobText = cleanMultiLine($('job')?.value ?? '');
    togglePanel(true);
    return startNewOpportunity({ prefillDescription: jobText });
  }

  function init() {
    const loaded = loadOpportunitiesState(storage);
    state.items = loaded.items;
    state.activeOpportunityId = loaded.activeOpportunityId;
    state.storageAvailable = loaded.storageAvailable;
    state.lastWarning = loaded.warning;
    togglePanel(false);
    writeFormValues(emptyFormValues());

    if (loaded.warning) {
      setFeedback(loaded.warning, 'error');
    } else {
      setFeedback('');
    }

    let sessionJob = null;
    try {
      sessionJob = sessionStore?.getItem('interviewLab.job') ?? null;
    } catch {}
    const active = getActiveOpportunity();
    if (sessionJob !== null) {
      if ($('job') && $('job').value !== sessionJob) {
        $('job').value = sessionJob;
      }
    } else if (active) {
      applyJobText(active.description, active);
    }

    $('toggleOpportunityPanelBtn')?.addEventListener('click', () => {
      if (typeof onNavigateToOpportunities === 'function') {
        onNavigateToOpportunities();
        return;
      }
      togglePanel();
    });

    $('activeOpportunitySelect')?.addEventListener('change', event => {
      const value = event.currentTarget?.value ?? $('activeOpportunitySelect')?.value ?? '';
      selectActiveOpportunity(value || null);
    });

    $('opportunityForm')?.addEventListener('submit', event => {
      event.preventDefault();
      saveOpportunity({ activate: false });
    });

    $('saveAndActivateOpportunityBtn')?.addEventListener('click', () => {
      saveOpportunity({ activate: true });
    });

    $('newOpportunityBtn')?.addEventListener('click', () => {
      startNewOpportunity();
    });

    for (const inputId of [
      'oppCompany', 'oppTitle', 'oppDescription', 'oppUrl',
      'oppSeniority', 'oppWorkModel', 'oppLanguage', 'oppNotes',
    ]) {
      $(inputId)?.addEventListener('input', renderFormState);
      $(inputId)?.addEventListener('change', renderFormState);
    }

    $('opportunitySearch')?.addEventListener('input', renderList);
    $('showArchivedOpportunities')?.addEventListener('change', renderList);

    $('opportunityConfirmAcceptBtn')?.addEventListener('click', confirmPendingAction);
    $('opportunityConfirmCancelBtn')?.addEventListener('click', cancelPendingAction);

    $('job')?.addEventListener('input', () => {
      syncJobToSession();
      renderAll();
    });

    $('openOpportunitiesFromSettings')?.addEventListener('click', () => {
      $('settingsDialog')?.close?.();
      if (typeof onNavigateToOpportunities === 'function') onNavigateToOpportunities();
      togglePanel(true);
      $('oppCompany')?.focus();
    });

    $('saveJobAsOpportunityBtn')?.addEventListener('click', () => {
      $('settingsDialog')?.close?.();
      if (typeof onNavigateToOpportunities === 'function') onNavigateToOpportunities();
      createFromCurrentJob();
    });

    renderAll();
    return state;
  }

  return {
    state,
    init,
    togglePanel,
    startNewOpportunity,
    startEditOpportunity,
    saveOpportunity,
    selectActiveOpportunity,
    clearActiveSelection,
    setArchivedOpportunity,
    deleteOpportunity,
    createFromCurrentJob,
    confirmPendingAction,
    cancelPendingAction,
    isFormDirty,
    isManualJobModified,
    getActiveOpportunity,
    renderAll,
  };
}
