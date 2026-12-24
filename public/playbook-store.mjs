/**
 * PR-10 — Playbook overrides per opportunity (browser-local only).
 *
 * Layer A (reusable base): the existing answer bank served by GET /api/preparation. Read-only here.
 * Layer B (overrides): minimal per-opportunity deltas `{ answer, baseFingerprint, updatedAt }`, keyed by the stable
 * PR-09 opportunity ID and the existing entry ID, stored under a separate versioned localStorage key.
 *
 * Overrides are preparation notes written by the user. They are never sent to the server by this module and are not
 * treated as verified candidate history.
 */
export const OVERRIDES_KEY = 'interviewLab.playbookOverrides.v1';
export const OVERRIDES_VERSION = 1;
export const OVERRIDE_MAX_CHARS = 6000;
export const MAX_OVERRIDES_PER_OPPORTUNITY = 500;

const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
const ENTRY_ID = /^[A-Za-z0-9_.:-]{1,120}$/;
const OPPORTUNITY_ID = /^[A-Za-z0-9_-]{3,80}$/; // Same rule PR-09 applies to stored opportunity IDs.
const FINGERPRINT = /^[0-9a-f]{8}$/;

export const isEntryId = id => typeof id === 'string' && ENTRY_ID.test(id) && !FORBIDDEN_KEYS.has(id);
export const isOpportunityId = id => typeof id === 'string' && OPPORTUNITY_ID.test(id) && !FORBIDDEN_KEYS.has(id);

const plainObject = value => Boolean(value) && typeof value === 'object' && !Array.isArray(value)
  && !Object.getOwnPropertyNames(value).some(key => FORBIDDEN_KEYS.has(key));

export function cleanText(value) {
  if (typeof value !== 'string') return '';
  return value.replace(/\r\n?/g, '\n').replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]+/g, '').trim();
}

/** Case-insensitive, accent-insensitive comparison key ("Liderança" ~ "lideranca"). */
export function normalizeSearch(value) {
  return String(value ?? '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/\s+/g, ' ').trim();
}

/** Small, non-cryptographic FNV-1a fingerprint: detects that the base text changed after an override was saved. */
export function fingerprint(text) {
  let hash = 0x811c9dc5;
  const value = String(text ?? '');
  for (let i = 0; i < value.length; i++) {
    hash ^= value.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash.toString(16).padStart(8, '0');
}

/**
 * Turns the existing /api/preparation payload into read-only playbook entries, preserving the source categories and
 * their first-appearance order. The payload is never mutated.
 */
export function buildPlaybookEntries(preparation) {
  if (!plainObject(preparation) || !Array.isArray(preparation.cards)) return { ok: false, entries: [], groups: [], dropped: 0 };
  const entries = [];
  const seen = new Set();
  let dropped = 0;
  for (const card of preparation.cards) {
    const questions = Array.isArray(card?.questions) ? card.questions.filter(q => typeof q === 'string' && q.trim()) : [];
    const answer = typeof card?.answer === 'string' ? card.answer : '';
    if (!plainObject(card) || !isEntryId(card.id) || seen.has(card.id) || !questions.length || !answer.trim()) { dropped++; continue; }
    seen.add(card.id);
    entries.push(Object.freeze({
      id: card.id,
      kind: typeof card.kind === 'string' ? card.kind : '',
      category: typeof card.category === 'string' && card.category.trim() ? card.category.trim() : 'Sem categoria',
      title: questions[0].trim(),
      questions: Object.freeze(questions.map(q => q.trim())),
      answer,
      follow: Object.freeze(Array.isArray(card.follow) ? card.follow.filter(q => typeof q === 'string' && q.trim()) : []),
      provenance: typeof card.provenance === 'string' ? card.provenance : '',
    }));
  }
  const groups = [];
  const byCategory = new Map();
  for (const entry of entries) {
    if (!byCategory.has(entry.category)) { const group = { category: entry.category, entries: [] }; byCategory.set(entry.category, group); groups.push(group); }
    byCategory.get(entry.category).entries.push(entry);
  }
  return { ok: true, entries: Object.freeze(entries), groups, dropped };
}

function sanitizeOverride(raw) {
  if (!plainObject(raw)) return null;
  const answer = cleanText(raw.answer);
  if (!answer || answer.length > OVERRIDE_MAX_CHARS) return null;
  if (raw.baseFingerprint !== undefined && (typeof raw.baseFingerprint !== 'string' || !FINGERPRINT.test(raw.baseFingerprint))) return null;
  const updatedAt = typeof raw.updatedAt === 'string' && raw.updatedAt.length <= 40 ? raw.updatedAt : '';
  return Object.freeze({ answer, baseFingerprint: raw.baseFingerprint || '', updatedAt });
}

function emptyLoad(extra = {}) {
  return { overrides: new Map(), storageAvailable: true, writable: true, corrupt: false, warning: '', ...extra };
}

/**
 * Loads overrides with schema validation. Invalid records are dropped individually; an unknown future version is
 * loaded as empty and marked read-only so this build never overwrites data it does not understand.
 */
export function loadOverrides(storage) {
  if (!storage || typeof storage.getItem !== 'function') {
    return emptyLoad({ storageAvailable: false, writable: false, warning: 'Armazenamento local indisponível: personalizações do playbook não podem ser salvas neste navegador.' });
  }
  let raw;
  try { raw = storage.getItem(OVERRIDES_KEY); } catch {
    return emptyLoad({ storageAvailable: false, writable: false, warning: 'Não foi possível acessar o armazenamento local deste navegador.' });
  }
  if (raw === null || raw === undefined || raw === '') return emptyLoad();
  let parsed;
  try { parsed = JSON.parse(raw); } catch {
    return emptyLoad({ corrupt: true, warning: 'As personalizações salvas do playbook estavam corrompidas e foram ignoradas. A base reutilizável não foi afetada.' });
  }
  if (plainObject(parsed) && typeof parsed.version === 'number' && parsed.version > OVERRIDES_VERSION) {
    return emptyLoad({ writable: false, warning: 'As personalizações foram salvas por uma versão mais nova do Interview Lab. Elas foram preservadas e não serão alteradas por esta versão.' });
  }
  if (!plainObject(parsed) || parsed.version !== OVERRIDES_VERSION || !plainObject(parsed.byOpportunity)) {
    return emptyLoad({ corrupt: true, warning: 'Formato das personalizações do playbook inválido. Um estado seguro foi carregado; a base reutilizável não foi afetada.' });
  }
  const overrides = new Map();
  let dropped = 0;
  for (const [opportunityId, entries] of Object.entries(parsed.byOpportunity)) {
    if (!isOpportunityId(opportunityId) || !plainObject(entries)) { dropped++; continue; }
    const map = new Map();
    for (const [entryId, value] of Object.entries(entries)) {
      const clean = isEntryId(entryId) && map.size < MAX_OVERRIDES_PER_OPPORTUNITY ? sanitizeOverride(value) : null;
      if (clean) map.set(entryId, clean); else dropped++;
    }
    if (map.size) overrides.set(opportunityId, map);
  }
  return emptyLoad({ overrides, corrupt: dropped > 0,
    warning: dropped ? 'Algumas personalizações inválidas do playbook foram ignoradas ao carregar.' : '' });
}

export function serializeOverrides(overrides) {
  const byOpportunity = {};
  for (const [opportunityId, entries] of overrides) {
    if (!isOpportunityId(opportunityId) || !entries?.size) continue;
    byOpportunity[opportunityId] = Object.fromEntries([...entries].filter(([entryId]) => isEntryId(entryId)));
  }
  return JSON.stringify({ version: OVERRIDES_VERSION, byOpportunity });
}

export function saveOverrides(storage, overrides) {
  if (!storage || typeof storage.setItem !== 'function') {
    return { ok: false, error: 'Armazenamento local indisponível. A personalização não foi salva.' };
  }
  try {
    if (!overrides.size) storage.removeItem?.(OVERRIDES_KEY);
    else storage.setItem(OVERRIDES_KEY, serializeOverrides(overrides));
    return { ok: true };
  } catch {
    return { ok: false, error: 'Não foi possível salvar a personalização (espaço insuficiente ou acesso bloqueado). Seu texto continua na tela.' };
  }
}

/** Returns a new Map; the input is never mutated. */
function cloneOverrides(overrides) {
  return new Map([...overrides].map(([id, entries]) => [id, new Map(entries)]));
}

export function overridesFor(overrides, opportunityId) {
  return (opportunityId && overrides.get(opportunityId)) || new Map();
}

/** The version shown to the user: base entry + the selected opportunity's override, if any. */
export function effectiveEntry(entry, override) {
  if (!override) return { ...entry, baseAnswer: entry.answer, customized: false, baseChanged: false, updatedAt: '' };
  return { ...entry, baseAnswer: entry.answer, answer: override.answer, customized: true, updatedAt: override.updatedAt,
    baseChanged: Boolean(override.baseFingerprint) && override.baseFingerprint !== fingerprint(entry.answer) };
}

export function filterEntries(entries, { query = '', category = '', onlyCustomized = false, overrides = new Map() } = {}) {
  const terms = normalizeSearch(query).split(' ').filter(Boolean);
  return entries.filter(entry => {
    if (category && entry.category !== category) return false;
    const override = overrides.get(entry.id);
    if (onlyCustomized && !override) return false;
    if (!terms.length) return true;
    const haystack = normalizeSearch([entry.category, ...entry.questions, override ? override.answer : entry.answer, ...entry.follow].join(' '));
    return terms.every(term => haystack.includes(term));
  });
}

function writableStore(storage) {
  const loaded = loadOverrides(storage);
  if (!loaded.writable) return { ok: false, error: loaded.warning || 'As personalizações não podem ser alteradas neste navegador.', loaded };
  return { ok: true, loaded };
}

/**
 * Read-modify-write save of one override. Re-reads storage first so edits made in another tab to other entries are
 * kept. `expectedPrevious` (null = no override) detects a concurrent change to the same entry and refuses to
 * overwrite it unless `force` is set. Saving text identical to the base removes the override (minimal delta).
 */
export function persistOverride(storage, { opportunityId, entryId, answer, baseAnswer, expectedPrevious = null, force = false, now = new Date().toISOString() }) {
  if (!isOpportunityId(opportunityId) || !isEntryId(entryId)) return { ok: false, error: 'Oportunidade ou entrada inválida.' };
  const text = cleanText(answer);
  if (!text) return { ok: false, field: 'answer', error: 'O texto personalizado não pode ficar vazio. Use “Restaurar original” para voltar à base.' };
  if (text.length > OVERRIDE_MAX_CHARS) return { ok: false, field: 'answer', error: `O texto excede o limite de ${OVERRIDE_MAX_CHARS} caracteres.` };
  const store = writableStore(storage);
  if (!store.ok) return store;
  const current = store.loaded.overrides.get(opportunityId)?.get(entryId)?.answer ?? null;
  if (!force && current !== expectedPrevious) {
    return { ok: false, conflict: true, error: 'Esta entrada foi alterada em outra aba depois que você começou a editar.' };
  }
  const next = cloneOverrides(store.loaded.overrides);
  const entries = next.get(opportunityId) || new Map();
  if (text === cleanText(baseAnswer)) {
    entries.delete(entryId);
  } else {
    if (!entries.has(entryId) && entries.size >= MAX_OVERRIDES_PER_OPPORTUNITY) {
      return { ok: false, error: `Limite de ${MAX_OVERRIDES_PER_OPPORTUNITY} personalizações por oportunidade atingido.` };
    }
    entries.set(entryId, Object.freeze({ answer: text, baseFingerprint: fingerprint(baseAnswer), updatedAt: String(now) }));
  }
  if (entries.size) next.set(opportunityId, entries); else next.delete(opportunityId);
  const saved = saveOverrides(storage, next);
  return saved.ok ? { ok: true, overrides: next, removed: !entries.has(entryId) } : saved;
}

/** Restore original: deletes the override; the base entry is untouched. */
export function removeOverride(storage, { opportunityId, entryId }) {
  const store = writableStore(storage);
  if (!store.ok) return store;
  const next = cloneOverrides(store.loaded.overrides);
  const entries = next.get(opportunityId);
  if (!entries?.has(entryId)) return { ok: true, overrides: store.loaded.overrides, changed: false };
  entries.delete(entryId);
  if (!entries.size) next.delete(opportunityId);
  const saved = saveOverrides(storage, next);
  return saved.ok ? { ok: true, overrides: next, changed: true } : saved;
}

/** PR-09 lifecycle hook: a deleted opportunity takes its overrides with it (archiving keeps them). */
export function removeOpportunityOverrides(storage, opportunityId) {
  const loaded = loadOverrides(storage);
  if (!loaded.overrides.has(opportunityId)) return { ok: true, changed: false };
  if (!loaded.writable) return { ok: false, error: loaded.warning };
  const next = cloneOverrides(loaded.overrides);
  next.delete(opportunityId);
  const saved = saveOverrides(storage, next);
  return saved.ok ? { ok: true, changed: true } : saved;
}

/**
 * Removes overrides whose opportunity no longer exists (e.g. deleted while storage was unavailable). Only call with a
 * cleanly loaded opportunity list: an unreadable or partially corrupt list must never cause overrides to be dropped.
 */
export function pruneOrphanOverrides(storage, existingOpportunityIds) {
  const loaded = loadOverrides(storage);
  const orphans = [...loaded.overrides.keys()].filter(id => !existingOpportunityIds.has(id));
  if (!orphans.length || !loaded.writable || loaded.corrupt) return { ok: true, removed: 0, overrides: loaded.overrides };
  const next = cloneOverrides(loaded.overrides);
  for (const id of orphans) next.delete(id);
  const saved = saveOverrides(storage, next);
  return saved.ok ? { ok: true, removed: orphans.length, overrides: next } : { ...saved, removed: 0, overrides: loaded.overrides };
}
