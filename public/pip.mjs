// Overlay flutuante (Document Picture-in-Picture): espelha só a resposta mais recente, sempre no topo,
// usando folhas externas de mesma origem para respeitar style-src 'self' sem enfraquecer a CSP.
// Só abre por clique do usuário. Fica fora da aba compartilhada, então não aparece na captura.
import {
  DEFAULT_DARK_THEME,
  getNextQuickToggleTheme,
  getThemeMeta,
  isDarkTheme,
  normalizeDarkTheme,
  normalizeTheme,
} from '../shared/themes.mjs';

export const PIP_SIZE_KEY = 'interviewLab.pipFontSize';
export const PIP_THEME_KEY = 'interviewLab.pipTheme';
const PIP_LAST_DARK_KEY = 'interviewLab.pipLastDarkTheme';
const SIZE_KEY = PIP_SIZE_KEY;
const THEME_KEY = PIP_THEME_KEY;
const MIN_SIZE = 12;
const MAX_SIZE = 48;
const DEFAULT_SIZE = 20;

export function pipSupported() { return 'documentPictureInPicture' in window; }

export function clampPipFontSize(value) {
  if (value === null || value === undefined || value === '') return DEFAULT_SIZE;
  const num = Number(value);
  if (!Number.isFinite(num) || num <= 0) return DEFAULT_SIZE;
  return Math.min(MAX_SIZE, Math.max(MIN_SIZE, Math.round(num)));
}

export function normalizePipTheme(value) {
  return normalizeTheme(value, DEFAULT_DARK_THEME);
}

export function resolvePipStylesheets(origin = window.location.origin) {
  const base = String(origin || '').replace(/\/+$/, '');
  return ['/style.css', '/study-architecture.css', '/pip.css'].map(pathname => new URL(pathname, `${base}/`).href);
}

function splitTopLevelDots(raw) {
  const parts = [];
  let depth = 0;
  let current = '';
  for (let i = 0; i < raw.length; i++) {
    const ch = raw[i];
    if (ch === '(') depth++;
    else if (ch === ')' && depth > 0) depth--;
    if (ch === '·' && depth === 0) {
      const trimmed = current.trim();
      if (trimmed) parts.push(trimmed);
      current = '';
      continue;
    }
    current += ch;
  }
  const tail = current.trim();
  if (tail) parts.push(tail);
  return parts;
}

/**
 * Extrai metadados essenciais do rodapé do card (provedor, origem, fallback, privacidade e incompletude)
 * antes de remover controles de ação do clone exibido no overlay.
 */
export function parsePipMetadata(metaText = '') {
  const raw = String(metaText || '').trim();
  if (!raw) return { source: '', badges: [], detail: '' };
  const parts = splitTopLevelDots(raw);
  const badges = [];
  const seenBadgeNorms = new Set();
  const pushBadge = (kind, text) => {
    const key = `${kind}:${String(text).toLowerCase()}`;
    if (seenBadgeNorms.has(key)) return;
    seenBadgeNorms.add(key);
    badges.push({ kind, text });
  };
  let source = '';
  const detailParts = [];

  for (let i = 0; i < parts.length; i++) {
    const part = parts[i];
    if (i === 0 && /^\d{2}:\d{2}(?::\d{2})?$/.test(part)) continue;
    if (i <= 1 && /^(Automático|Manual)$/i.test(part)) continue;

    if (!source && /^(Prepared|Sugestão direta|Roteiro|Resposta honesta|Pedir contexto|Fato a confirmar|AI\b|Coding AI|Prepared \+ AI)/i.test(part)) {
      source = part;
      const next = parts[i + 1];
      if (next && /^\d+(?:\.\d+)?\s*(?:ms|s)$/i.test(next)) {
        detailParts.push(next);
        i++;
      }
      continue;
    }

    if (/fallback/i.test(part)) {
      pushBadge('warn', part);
    } else if (/truncad|incomplet|interrompid/i.test(part)) {
      pushBadge('warn', part);
    } else if (/privacidade|local\s*\(/i.test(part)) {
      pushBadge('info', part);
    } else if (/^\d+(?:\.\d+)?\s*(?:ms|s)$/i.test(part) || /^completa\s/i.test(part)) {
      detailParts.push(part);
    } else if (/sem\s|ausência|informação ausente|continuação/i.test(part)) {
      pushBadge('warn', part);
    }
  }

  if (!source && parts.length) {
    const candidate = parts.find(p => !/^\d{2}:\d{2}/.test(p) && !/^(Automático|Manual)$/i.test(p)) || '';
    if (candidate && !/truncad|incomplet|interrompid/i.test(candidate)) {
      source = candidate;
    }
  }

  let sourceKind = 'info';
  if (/^Prepared\b|^Sugestão direta/i.test(source)) sourceKind = 'ok';
  else if (/Fato a confirmar|Pedir contexto|Roteiro/i.test(source)) sourceKind = 'warn';
  else if (/Groq/i.test(source)) sourceKind = 'info';

  return {
    source,
    sourceKind,
    badges,
    detail: detailParts.slice(0, 2).join(' · '),
  };
}

function readStorage(key) {
  try { return localStorage.getItem(key); } catch { return null; }
}

function writeStorage(key, value) {
  try { localStorage.setItem(key, String(value)); } catch { /* ignore storage quota/privacy mode */ }
}

export function getStoredPipPreferences() {
  return {
    fontSize: clampPipFontSize(readStorage(SIZE_KEY)),
    theme: normalizePipTheme(readStorage(THEME_KEY)),
  };
}

function buildMetaStrip(doc, metaInfo) {
  if (!metaInfo.source && !metaInfo.badges.length && !metaInfo.detail) return null;
  const strip = doc.createElement('div');
  strip.className = 'pip-meta';
  strip.setAttribute('aria-label', 'Origem e provedor da resposta');

  if (metaInfo.source) {
    const badge = doc.createElement('span');
    badge.className = `pip-badge pip-badge-${metaInfo.sourceKind}`;
    badge.textContent = metaInfo.source;
    strip.append(badge);
  }
  for (const item of metaInfo.badges) {
    const badge = doc.createElement('span');
    badge.className = `pip-badge pip-badge-${item.kind}`;
    badge.textContent = item.text;
    strip.append(badge);
  }
  if (metaInfo.detail) {
    const detail = doc.createElement('span');
    detail.className = 'pip-meta-detail';
    detail.textContent = metaInfo.detail;
    strip.append(detail);
  }
  return strip;
}

/** Abre o overlay e o mantém sincronizado com o card mais recente de `answersEl`. Devolve { close, syncPreferences }. */
export async function openPip(answersEl, { onClose } = {}) {
  const win = await window.documentPictureInPicture.requestWindow({ width: 520, height: 300 });
  const doc = win.document;
  doc.title = 'InterviewLab · Overlay';
  doc.documentElement.lang = document.documentElement.lang || 'pt-BR';

  // Inicialização independente de tema e escala de fonte via atributos (zero estilos inline).
  let size = clampPipFontSize(readStorage(SIZE_KEY));
  let theme = normalizePipTheme(readStorage(THEME_KEY));
  let lastDarkTheme = normalizeDarkTheme(isDarkTheme(theme) ? theme : readStorage(PIP_LAST_DARK_KEY));
  doc.documentElement.dataset.theme = theme;
  doc.documentElement.dataset.fs = String(size);

  const charset = doc.createElement('meta');
  charset.setAttribute('charset', 'utf-8');
  doc.head.append(charset);

  const stylesheetUrls = resolvePipStylesheets(window.location.origin);
  let remainingStylesheets = stylesheetUrls.length;
  let pipCssOk = false;
  let domMounted = false;
  let closed = false;
  let readyMarked = false;
  const markPipReadyIfSettled = () => {
    if (readyMarked || !domMounted || !pipCssOk || remainingStylesheets > 0 || closed) return;
    readyMarked = true;
    let finished = false;
    const finish = () => {
      if (finished || closed) return;
      finished = true;
      void doc.documentElement.offsetHeight;
      doc.documentElement.dataset.pipCssLoaded = 'true';
    };
    const fallbackTimer = setTimeout(finish, 50);
    if (typeof win.requestAnimationFrame === 'function') {
      win.requestAnimationFrame(() => {
        clearTimeout(fallbackTimer);
        finish();
      });
    } else {
      clearTimeout(fallbackTimer);
      finish();
    }
  };
  for (const href of stylesheetUrls) {
    const link = doc.createElement('link');
    link.rel = 'stylesheet';
    link.href = href;
    const isPipCss = href.endsWith('/pip.css');
    let settled = false;
    const onSettled = ok => {
      if (settled) return;
      settled = true;
      remainingStylesheets = Math.max(0, remainingStylesheets - 1);
      if (isPipCss) {
        if (ok) pipCssOk = true;
        else doc.documentElement.dataset.pipCssError = 'true';
      }
      markPipReadyIfSettled();
    };
    link.addEventListener('load', () => onSettled(true), { once: true });
    link.addEventListener('error', () => onSettled(false), { once: true });
    doc.head.append(link);
  }

  const bar = doc.createElement('header');
  bar.className = 'bar';
  const brand = doc.createElement('span');
  brand.className = 'bar-brand';
  const dot = doc.createElement('span');
  dot.className = 'bar-dot';
  dot.setAttribute('aria-hidden', 'true');
  brand.append(dot, doc.createTextNode('InterviewLab · Overlay'));

  const controls = doc.createElement('div');
  controls.className = 'bar-controls';
  const sizeLabel = doc.createElement('span');
  sizeLabel.className = 'bar-size';
  sizeLabel.setAttribute('aria-live', 'polite');

  const smallerBtn = doc.createElement('button');
  smallerBtn.type = 'button';
  smallerBtn.textContent = 'A−';
  smallerBtn.setAttribute('aria-label', 'Diminuir fonte');

  const biggerBtn = doc.createElement('button');
  biggerBtn.type = 'button';
  biggerBtn.textContent = 'A+';
  biggerBtn.setAttribute('aria-label', 'Aumentar fonte');

  const themeBtn = doc.createElement('button');
  themeBtn.type = 'button';
  themeBtn.setAttribute('data-pip-theme-toggle', 'true');

  const applyScale = () => {
    doc.documentElement.dataset.fs = String(size);
    sizeLabel.textContent = `${size}px`;
    smallerBtn.disabled = size <= MIN_SIZE;
    biggerBtn.disabled = size >= MAX_SIZE;
  };

  const applyTheme = () => {
    doc.documentElement.dataset.theme = theme;
    const dark = isDarkTheme(theme);
    if (dark) {
      lastDarkTheme = theme;
      writeStorage(PIP_LAST_DARK_KEY, theme);
    }
    const nextMeta = getThemeMeta(dark ? 'light' : lastDarkTheme);
    themeBtn.textContent = dark ? 'Claro' : nextMeta.shortLabel;
    themeBtn.setAttribute('aria-pressed', String(!dark));
    themeBtn.setAttribute(
      'aria-label',
      dark ? 'Alternar overlay para tema claro' : `Alternar overlay para tema ${nextMeta.label}`
    );
  };

  smallerBtn.addEventListener('click', () => {
    size = clampPipFontSize(size - 2);
    writeStorage(SIZE_KEY, size);
    applyScale();
  });

  biggerBtn.addEventListener('click', () => {
    size = clampPipFontSize(size + 2);
    writeStorage(SIZE_KEY, size);
    applyScale();
  });

  themeBtn.addEventListener('click', () => {
    theme = getNextQuickToggleTheme(theme, lastDarkTheme);
    writeStorage(THEME_KEY, theme);
    applyTheme();
  });

  controls.append(smallerBtn, sizeLabel, biggerBtn, themeBtn);
  bar.append(brand, controls);

  const view = doc.createElement('main');
  view.id = 'view';
  view.setAttribute('aria-label', 'Resposta atual');
  doc.body.replaceChildren(bar, view);
  applyScale();
  applyTheme();

  let frame = 0;
  let lastKey = null;
  let lastCard = null;
  domMounted = true;
  markPipReadyIfSettled();

  const render = () => {
    frame = 0;
    if (closed) return;
    const card = answersEl.querySelector('.answer-card');
    if (!card) {
      if (lastKey !== '') {
        lastKey = '';
        lastCard = null;
        const empty = doc.createElement('p');
        empty.className = 'empty';
        empty.textContent = 'A resposta aparece aqui.';
        view.replaceChildren(empty);
      }
      return;
    }

    const metaText = card.querySelector('.answer-footer > span')?.textContent?.trim() || '';
    const copy = card.cloneNode(true);
    copy.querySelectorAll('.answer-footer, .answer-provider-strip, button, [hidden]').forEach(el => el.remove());

    const key = `${metaText}\u0000${copy.innerHTML}`;
    if (key === lastKey) return;

    const isSameCard = card === lastCard;
    const prevScrollTop = view.scrollTop;
    const hadOverflow = view.scrollHeight > view.clientHeight + 4;
    const atBottom = !hadOverflow || (view.scrollHeight - view.scrollTop - view.clientHeight < 40);

    lastKey = key;
    lastCard = card;

    const imported = doc.importNode(copy, true);
    const metaInfo = parsePipMetadata(metaText);
    const metaStrip = buildMetaStrip(doc, metaInfo);
    if (metaStrip) {
      const qEl = imported.querySelector('.answer-question, .coding-head');
      if (qEl) qEl.after(metaStrip);
      else imported.prepend(metaStrip);
    }
    const isIncomplete = metaInfo.badges.some(b => /truncad|incomplet|interrompid/i.test(b.text));
    const alreadyHasIncompleteNotice = [...imported.querySelectorAll('.unverified')].some(
      node => /incompleta|truncada|interrompida/i.test(node.textContent || '')
    );
    if (isIncomplete && !alreadyHasIncompleteNotice) {
      const notice = doc.createElement('p');
      notice.className = 'unverified';
      notice.dataset.pipIncomplete = 'true';
      notice.textContent = '⚠ Resposta incompleta (limite de tokens ou geração interrompida). Revise antes de falar.';
      imported.append(notice);
    }

    view.replaceChildren(imported);

    if (!isSameCard) {
      view.scrollTop = 0;
    } else if (atBottom && view.scrollHeight > view.clientHeight) {
      view.scrollTop = view.scrollHeight;
    } else {
      view.scrollTop = prevScrollTop;
    }
  };

  const schedule = () => {
    if (!closed && !frame) frame = win.requestAnimationFrame(render);
  };
  const observer = new MutationObserver(schedule);
  observer.observe(answersEl, { childList: true, subtree: true, characterData: true, attributes: true, attributeFilter: ['hidden', 'class'] });
  render();

  const cleanup = () => {
    if (closed) return;
    closed = true;
    lastCard = null;
    lastKey = null;
    observer.disconnect();
    if (frame) {
      try { win.cancelAnimationFrame(frame); } catch { /* ignore */ }
      frame = 0;
    }
    onClose?.();
  };

  win.addEventListener('pagehide', cleanup);
  return {
    close: () => {
      try { win.close(); } catch { /* ignore */ }
    },
    syncPreferences: () => {
      if (closed) return;
      size = clampPipFontSize(readStorage(SIZE_KEY));
      theme = normalizePipTheme(readStorage(THEME_KEY));
      applyScale();
      applyTheme();
    },
  };
}
