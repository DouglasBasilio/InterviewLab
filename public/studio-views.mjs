/**
 * Studio Hybrid Adaptive Shell & Dedicated Workspace Controllers
 * Powers Workspace/Focus navigation, Light/Dark themes, Module 2 (Session History),
 * Module 4 (Professional Profile), Overlay Preferences, and Diagnostics without
 * interrupting active capture, ASR streaming, or answer generation.
 *
 * Strict security & CSP compliance:
 * - Zero inline styles (all presentation via CSS classes & root data-* attributes)
 * - Safe DOM construction via createElement / textContent (never innerHTML with data)
 * - Zero permanent storage of sensitive transcripts or answers
 */

import { PIP_SIZE_KEY, PIP_THEME_KEY, clampPipFontSize, getStoredPipPreferences, normalizePipTheme } from './pip.mjs';
import {
  DEFAULT_DARK_THEME,
  LAST_DARK_THEME_KEY,
  THEME_STORAGE_KEY,
  getNextQuickToggleTheme,
  getThemeMeta,
  isDarkTheme,
  normalizeDarkTheme,
  normalizeTheme,
} from '../shared/themes.mjs';

export const MODULE_IDS = Object.freeze([
  'copilot',
  'history',
  'opportunities',
  'profile',
  'playbook',
  'study',
  'cv',
  'settings',
]);

export const MODULE_META = Object.freeze({
  copilot: { label: 'Copiloto', group: 'Sessão ao vivo' },
  history: { label: 'Histórico da sessão', group: 'Sessão ao vivo' },
  opportunities: { label: 'Oportunidades', group: 'Preparação' },
  profile: { label: 'Perfil profissional', group: 'Preparação' },
  playbook: { label: 'Playbook', group: 'Preparação' },
  study: { label: 'Centro de estudos', group: 'Preparação' },
  cv: { label: 'Gerador de CV', group: 'Preparação' },
  settings: { label: 'Ajustes', group: 'Preferências' },
});

const SPOKEN_SIZES = [15, 16, 17, 18, 19, 20, 21, 22, 23, 24, 25, 26, 27, 28, 29, 30, 31, 32];
const SPLIT_STEPS = [35, 36, 38, 40, 42, 44, 45, 46, 48, 50, 52, 54, 55, 56, 58, 60];

function nearestStep(value, steps, fallback) {
  const num = Number(value);
  if (!Number.isFinite(num)) return fallback;
  let best = steps[0];
  let bestDiff = Math.abs(num - best);
  for (const s of steps) {
    const d = Math.abs(num - s);
    if (d < bestDiff) {
      best = s;
      bestDiff = d;
    }
  }
  return best;
}

function safeReadLocal(key) {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

function safeWriteLocal(key, value) {
  try {
    localStorage.setItem(key, String(value));
  } catch { /* ignore storage restrictions */ }
}

function el(doc, tag, className = '', text = '') {
  const node = doc.createElement(tag);
  if (className) node.className = className;
  if (text !== '' && text !== null && text !== undefined) node.textContent = String(text);
  return node;
}

export function classifyAnswerOrigin(entry) {
  const raw = String(entry?.metaText || '');
  const src = String(entry?.source || '');
  const incomplete = Boolean(entry?.incomplete || entry?.truncated || /truncad|incomplet|interrompid/i.test(raw));
  const guarded = entry?.kind === 'guarded' || /Fato a confirmar|Pedir contexto|Roteiro|Resposta honesta/i.test(raw);
  const fallback = /fallback/i.test(raw);
  const groq = /Groq/i.test(raw) || entry?.provider === 'groq';
  const prepared = src === 'prepared' || src === 'coding-prepared' || /Sugestão direta/i.test(raw);

  if (incomplete) return { category: 'attention', badgeClass: 'danger', label: 'Incompleta / Interrompida' };
  if (guarded) return { category: 'attention', badgeClass: 'error', label: 'Fato a confirmar / Guardada' };
  if (fallback) return { category: 'cloud', badgeClass: 'error', label: 'Fallback local (Ollama)' };
  if (groq) return { category: 'cloud', badgeClass: 'accent', label: 'Groq (conceito canônico)' };
  if (prepared) return { category: 'prepared', badgeClass: 'online', label: 'Prepared · sem IA' };
  return { category: 'local', badgeClass: 'accent', label: 'Ollama local' };
}

export function createStudioWorkspaceController({
  doc = document,
  win = window,
  appState,
  onModuleChange,
  onExportSession,
  onClearSession,
  onCopyText,
  onLoadConfiguredProfile,
  onTriggerProfileImport,
  getPipInstance = () => null,
  onTogglePip,
} = {}) {
  const $ = id => doc.getElementById(id);
  const root = doc.documentElement;

  let activeModule = 'copilot';
  let previousNonSettingsModule = 'copilot';
  let captureStartedAtMs = null;
  let clockInterval = null;
  let profileLoadedOnce = false;
  let profileLoading = false;
  let historyFilter = 'all';
  let showRawTranscriptInHistory = false;

  function resolveModuleFromHash() {
    const raw = String(win.location.hash || '').replace(/^#/, '').trim().toLowerCase();
    if (MODULE_IDS.includes(raw)) return raw;
    if (raw === 'jobs') return 'opportunities';
    if (raw === 'session') return 'history';
    if (raw === 'play') return 'playbook';
    const legacyPage = /^\/(playbook|study|cv)\.html$/.exec(win.location.pathname);
    return legacyPage?.[1] || 'copilot';
  }

  function syncThemeControls() {
    const theme = normalizeTheme(root.dataset.theme);
    const dark = isDarkTheme(theme);
    const lastDark = normalizeDarkTheme(dark ? theme : safeReadLocal(LAST_DARK_THEME_KEY), DEFAULT_DARK_THEME);
    if (dark) safeWriteLocal(LAST_DARK_THEME_KEY, theme);

    const toggleBtn = $('themeToggleBtn');
    if (toggleBtn) {
      const targetMeta = getThemeMeta(dark ? 'light' : lastDark);
      toggleBtn.setAttribute('aria-pressed', String(dark));
      toggleBtn.setAttribute(
        'aria-label',
        dark ? 'Alternar para tema claro' : `Alternar para tema ${targetMeta.label}`
      );
      const label = $('themeToggleLabel');
      if (label) label.textContent = dark ? 'Claro' : targetMeta.shortLabel;
    }

    const prefSelect = $('appThemeSelect');
    if (prefSelect && prefSelect.value !== theme) {
      prefSelect.value = theme;
    }

    const picker = $('appThemePicker');
    if (picker) {
      picker.querySelectorAll('[data-theme-value]').forEach(opt => {
        const selected = opt.dataset.themeValue === theme;
        opt.setAttribute('aria-checked', String(selected));
        opt.setAttribute('tabindex', selected ? '0' : '-1');
      });
    }
  }

  function setTheme(nextTheme) {
    const normalized = normalizeTheme(nextTheme);
    root.dataset.theme = normalized;
    safeWriteLocal(THEME_STORAGE_KEY, normalized);
    if (isDarkTheme(normalized)) {
      safeWriteLocal(LAST_DARK_THEME_KEY, normalized);
    }
    syncThemeControls();
  }

  function syncLayoutControls() {
    const layout = root.dataset.layout === 'focus' ? 'focus' : 'workspace';
    const collapsed = root.dataset.collapsed === 'true';

    $('layoutWorkspaceBtn')?.setAttribute('aria-pressed', String(layout === 'workspace'));
    $('layoutFocusBtn')?.setAttribute('aria-pressed', String(layout === 'focus'));

    const collapseBtn = $('sidebarCollapseBtn');
    if (collapseBtn) {
      collapseBtn.setAttribute('aria-expanded', String(!collapsed));
      collapseBtn.title = collapsed ? 'Expandir barra lateral' : 'Recolher barra lateral';
    }

    const layoutSelect = $('appLayoutSelect');
    if (layoutSelect && layoutSelect.value !== layout) {
      layoutSelect.value = layout;
    }
  }

  function setLayout(nextLayout) {
    const normalized = nextLayout === 'focus' ? 'focus' : 'workspace';
    root.dataset.layout = normalized;
    safeWriteLocal('interviewLab.layout', normalized);
    syncLayoutControls();
  }

  function toggleSidebarCollapsed() {
    const next = root.dataset.collapsed !== 'true';
    root.dataset.collapsed = String(next);
    safeWriteLocal('interviewLab.sidebarCollapsed', String(next));
    syncLayoutControls();
  }

  function setSpokenSize(px) {
    const snapped = nearestStep(px, SPOKEN_SIZES, 18);
    root.dataset.spoken = String(snapped);
    safeWriteLocal('interviewLab.spokenSize', snapped);
    if ($('spokenSizeRange')) $('spokenSizeRange').value = String(snapped);
    if ($('spokenSizeSettingsRange')) $('spokenSizeSettingsRange').value = String(snapped);
    if ($('spokenSizeLabel')) $('spokenSizeLabel').textContent = `${snapped}px`;
    if ($('spokenSizeSettingsLabel')) $('spokenSizeSettingsLabel').textContent = `${snapped}px`;
  }

  function setSplitPct(pct) {
    const snapped = nearestStep(pct, SPLIT_STEPS, 44);
    root.dataset.split = String(snapped);
    safeWriteLocal('interviewLab.splitPct', snapped);
    if ($('splitWidthRange')) $('splitWidthRange').value = String(snapped);
    if ($('splitWidthSettingsRange')) $('splitWidthSettingsRange').value = String(snapped);
    if ($('splitWidthLabel')) $('splitWidthLabel').textContent = `${snapped}% / ${100 - snapped}%`;
    if ($('splitWidthSettingsLabel')) $('splitWidthSettingsLabel').textContent = `${snapped}% / ${100 - snapped}%`;
  }

  function syncNavHighlights() {
    doc.querySelectorAll('[data-module]').forEach(link => {
      const isCurrent = link.dataset.module === activeModule;
      if (isCurrent) link.setAttribute('aria-current', 'page');
      else link.removeAttribute('aria-current');
    });
    const meta = MODULE_META[activeModule] || MODULE_META.copilot;
    const crumb = $('topbarCrumb');
    if (crumb) crumb.textContent = `${meta.group} / ${meta.label}`;
  }

  function navigateTo(moduleId, { focusMain = false, updateHash = true, animate = false, scrollTop = false } = {}) {
    const target = MODULE_IDS.includes(moduleId) ? moduleId : 'copilot';
    if (target !== 'settings') {
      previousNonSettingsModule = target;
    }
    activeModule = target;

    for (const id of MODULE_IDS) {
      const section = $(`view-${id}`);
      if (!section) continue;
      section.hidden = id !== target;
      section.classList.remove('is-entering');
    }

    const activeSection = $(`view-${target}`);
    if (animate && activeSection) {
      const reducedMotion = Boolean(win.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches);
      if (!reducedMotion) {
        void activeSection.offsetWidth;
        activeSection.classList.add('is-entering');
        const cleanup = () => activeSection.classList.remove('is-entering');
        activeSection.addEventListener('animationend', cleanup, { once: true });
        win.setTimeout(cleanup, 240);
      }
    }

    syncNavHighlights();

    if (updateHash) {
      const nextHash = target === 'copilot' ? '#copilot' : `#${target}`;
      if (win.location.hash !== nextHash) {
        try {
          win.history.pushState(null, '', '/' + nextHash);
        } catch { /* ignore history API restrictions */ }
      }
    }

    if (target === 'history') renderSessionHistory();
    if (target === 'profile' && !profileLoadedOnce) void refreshProfileWorkspace();
    if (target === 'settings') renderDiagnosticsPanel();
    onModuleChange?.(target);

    if (focusMain || scrollTop) {
      win.scrollTo?.(0, 0);
    }
    if (focusMain) {
      $('mainContent')?.focus({ preventScroll: true });
    }
  }

  function navigateBackFromSettings({ focusMain = true, animate = false } = {}) {
    navigateTo(previousNonSettingsModule || 'copilot', { focusMain, animate, scrollTop: true });
  }

  // ---------- Live Session Chip & Focus Bar Sync ----------
  function formatElapsed(ms) {
    const totalSec = Math.max(0, Math.floor(ms / 1000));
    const mins = String(Math.floor(totalSec / 60)).padStart(2, '0');
    const secs = String(totalSec % 60).padStart(2, '0');
    return `${mins}:${secs}`;
  }

  function updateCaptureChrome() {
    const active = Boolean(appState?.session?.active);
    if (active && captureStartedAtMs === null) {
      captureStartedAtMs = Date.now();
    } else if (!active) {
      captureStartedAtMs = null;
    }

    const chip = $('sessionLiveChip');
    const chipLabel = $('sessionLiveLabel');
    if (chip && chipLabel) {
      chip.classList.toggle('is-active', active);
      chipLabel.textContent = active
        ? `Sessão ativa · ${formatElapsed(Date.now() - captureStartedAtMs)}`
        : 'Captura parada';
    }

    const focusCapBtn = $('focusCaptureBtn');
    if (focusCapBtn) {
      focusCapBtn.textContent = active ? '■ Parar áudio' : '▶ Capturar';
      focusCapBtn.classList.toggle('danger', active);
      focusCapBtn.classList.toggle('primary', !active);
    }

    const wave = $('captureWaveStrip');
    if (wave) {
      wave.classList.toggle('is-capturing', active);
    }

    const clearHistBtn = $('historyClearBtn');
    if (clearHistBtn) {
      clearHistBtn.disabled = active;
      clearHistBtn.title = active ? 'Pare a captura antes de limpar o histórico da sessão' : 'Limpar histórico desta aba';
    }
    const calloutActive = $('historyActiveCaptureNotice');
    if (calloutActive) {
      calloutActive.hidden = !active;
    }
  }

  // ---------- Module 2: Session History ----------
  function renderSessionHistory() {
    const answers = Array.isArray(appState?.answers) ? appState.answers : [];
    const transcript = Array.isArray(appState?.transcript) ? appState.transcript : [];
    const query = String($('historySearchInput')?.value || '').trim().toLowerCase();

    updateCaptureChrome();

    // KPI summary
    if ($('histKpiTurns')) $('histKpiTurns').textContent = String(answers.length);
    if ($('histKpiLines')) $('histKpiLines').textContent = String(transcript.length);

    let preparedCount = 0;
    let attentionCount = 0;
    const latencies = [];
    for (const ans of answers) {
      const origin = classifyAnswerOrigin(ans);
      if (origin.category === 'prepared') preparedCount++;
      if (origin.category === 'attention') attentionCount++;
      if (Number.isFinite(ans.firstContentMs)) latencies.push(ans.firstContentMs);
      else if (Number.isFinite(ans.totalMs)) latencies.push(ans.totalMs);
    }
    if ($('histKpiPrepared')) $('histKpiPrepared').textContent = String(preparedCount);
    if ($('histKpiAttention')) $('histKpiAttention').textContent = String(attentionCount);
    if ($('histKpiLatency')) {
      if (!latencies.length) {
        $('histKpiLatency').textContent = '—';
      } else {
        const avg = latencies.reduce((a, b) => a + b, 0) / latencies.length;
        $('histKpiLatency').textContent = avg < 1000 ? `${Math.round(avg)} ms` : `${(avg / 1000).toFixed(2)} s`;
      }
    }

    const emptyState = $('historyEmptyState');
    const tableWrap = $('historyTableWrap');
    const tbody = $('historyTableBody');
    if (!tbody || !emptyState || !tableWrap) return;

    const filteredAnswers = answers.filter(ans => {
      const origin = classifyAnswerOrigin(ans);
      if (historyFilter !== 'all' && origin.category !== historyFilter) return false;
      if (!query) return true;
      const hay = `${ans.question || ''} ${ans.answer || ''} ${ans.metaText || ''} ${origin.label}`.toLowerCase();
      return hay.includes(query);
    });

    if (!answers.length && !transcript.length) {
      emptyState.hidden = false;
      emptyState.querySelector('h3').textContent = 'Nenhum turno registrado nesta sessão ainda';
      emptyState.querySelector('p').textContent = 'As perguntas detectadas, respostas sugeridas, provedores e tempos aparecem aqui em ordem cronológica durante a sessão. Nada é gravado permanentemente em disco.';
      tableWrap.hidden = true;
    } else if (!filteredAnswers.length) {
      emptyState.hidden = false;
      emptyState.querySelector('h3').textContent = 'Nenhum turno corresponde ao filtro selecionado';
      emptyState.querySelector('p').textContent = 'Limpe a busca ou selecione "Todos" para visualizar todos os turnos da sessão atual.';
      tableWrap.hidden = true;
    } else {
      emptyState.hidden = true;
      tableWrap.hidden = false;
      tbody.replaceChildren(
        ...filteredAnswers.map((ans, idx) => {
          const tr = el(doc, 'tr');
          const origin = classifyAnswerOrigin(ans);

          const tdTime = el(doc, 'td', 'mono', ans.at || '—');
          const modeBadge = el(doc, 'div', 'subtle', ans.automatic ? 'Automático' : 'Manual');
          tdTime.append(modeBadge);

          const tdQ = el(doc, 'td');
          const qText = el(doc, 'p', 'hist-question', ans.question || '');
          qText.lang = 'en';
          const aText = el(doc, 'p', 'hist-answer', ans.answer || '');
          aText.lang = 'en';
          tdQ.append(qText, aText);
          if (ans.incomplete || ans.truncated) {
            tdQ.append(el(doc, 'span', 'badge danger', '⚠ Resposta incompleta'));
          }

          const tdProv = el(doc, 'td');
          tdProv.append(el(doc, 'span', `badge ${origin.badgeClass}`, origin.label));

          const tdTiming = el(doc, 'td', 'mono');
          const latencyStr = Number.isFinite(ans.firstContentMs)
            ? (ans.firstContentMs < 1000 ? `${Math.max(1, Math.round(ans.firstContentMs))} ms` : `${(ans.firstContentMs / 1000).toFixed(1)} s`)
            : (ans.latencyLabel || '—');
          tdTiming.textContent = latencyStr;

          const tdAct = el(doc, 'td');
          const rowActions = el(doc, 'div', 'hist-row-actions');
          const copyBtn = el(doc, 'button', 'ghost', 'Copiar');
          copyBtn.type = 'button';
          copyBtn.disabled = !ans.answer;
          copyBtn.addEventListener('click', () => onCopyText?.(ans.copyText ?? ans.answer));

          const reuseBtn = el(doc, 'button', 'ghost', 'Reusar no Copiloto');
          reuseBtn.type = 'button';
          reuseBtn.addEventListener('click', () => {
            const qInput = $('question');
            if (qInput) qInput.value = ans.question || '';
            navigateTo('copilot');
            qInput?.focus();
          });
          rowActions.append(copyBtn, reuseBtn);
          tdAct.append(rowActions);

          tr.dataset.turnIndex = String(idx);
          tr.append(tdTime, tdQ, tdProv, tdTiming, tdAct);
          return tr;
        })
      );
    }

    // Transcript chronological log panel
    const transSection = $('historyTranscriptSection');
    const transList = $('historyTranscriptList');
    if (transSection && transList) {
      transSection.hidden = !showRawTranscriptInHistory;
      if (showRawTranscriptInHistory) {
        if (!transcript.length) {
          transList.replaceChildren(el(doc, 'p', 'subtle', 'Nenhuma fala transcrita nesta sessão.'));
        } else {
          transList.replaceChildren(
            ...transcript.map(line => {
              const item = el(doc, 'div', 'hist-transcript-row');
              item.append(
                el(doc, 'span', 'mono subtle', `${line.at} · ${line.source === 'candidate' ? 'Microfone' : 'Áudio da aba'}`),
                el(doc, 'span', '', line.text)
              );
              return item;
            })
          );
        }
      }
    }
  }

  // ---------- Module 4: Professional Profile ----------
  async function refreshProfileWorkspace() {
    if (profileLoading) return;
    profileLoading = true;
    const statusBadge = $('profileDataStateBadge');
    if (statusBadge) {
      statusBadge.textContent = 'Carregando...';
      statusBadge.className = 'badge';
    }

    try {
      const [cvRes, prepRes] = await Promise.all([
        fetch('/api/cv/profile', { cache: 'no-store' }),
        fetch('/api/preparation', { cache: 'no-store' }),
      ]);
      if (!cvRes.ok || !prepRes.ok) throw new Error('Perfil indisponível');
      const cvProfile = await cvRes.json();
      const prepData = await prepRes.json();
      profileLoadedOnce = true;
      renderProfileData(cvProfile, prepData);
    } catch {
      if (statusBadge) {
        statusBadge.textContent = 'Indisponível';
        statusBadge.className = 'badge error';
      }
      $('profileGenericNotice').hidden = true;
    } finally {
      profileLoading = false;
    }
  }

  function renderProfileData(cvProfile, prepData) {
    const hasFactual = Boolean(
      cvProfile &&
      String(cvProfile.identity?.name || '').trim() &&
      Array.isArray(cvProfile.experiences) &&
      cvProfile.experiences.length > 0
    );

    const statusBadge = $('profileDataStateBadge');
    if (statusBadge) {
      statusBadge.textContent = hasFactual ? 'Dataset factual verificado' : 'Modo genérico (sem dados pessoais)';
      statusBadge.className = hasFactual ? 'badge online' : 'badge';
    }

    const emptyBanner = $('profileGenericNotice');
    if (emptyBanner) emptyBanner.hidden = hasFactual;

    // 1. Summary & Identity
    const summaryHost = $('profileSummaryContent');
    if (summaryHost) {
      summaryHost.replaceChildren();
      if (hasFactual) {
        const titleRow = el(doc, 'div', 'profile-identity-head');
        titleRow.append(
          el(doc, 'strong', 'profile-name', cvProfile.identity.name),
          el(doc, 'span', 'badge accent', cvProfile.identity.defaultTitle || '')
        );
        summaryHost.append(titleRow);
        if (cvProfile.professionalSummary) {
          summaryHost.append(el(doc, 'p', 'profile-summary-text', cvProfile.professionalSummary));
        }
        const metaItems = [cvProfile.identity.citizenship, cvProfile.identity.linkedin].filter(Boolean);
        if (metaItems.length) {
          summaryHost.append(el(doc, 'p', 'subtle mono', metaItems.join(' · ')));
        }
      } else {
        summaryHost.append(
          el(doc, 'p', 'subtle', 'Nenhum perfil factual estruturado carregado no servidor. No modo genérico padrão, o InterviewLab opera sem dados pessoais embutidos para preservar total privacidade no repositório.')
        );
      }
    }

    // 2. Experience
    const expHost = $('profileExperienceContent');
    if (expHost) {
      expHost.replaceChildren();
      const exps = cvProfile?.experiences || [];
      if (!exps.length) {
        expHost.append(el(doc, 'p', 'subtle', 'Nenhuma experiência profissional cadastrada no dataset factual atual. Use o rascunho de preparação da sessão ou configure seu dataset privado local.'));
      } else {
        for (const exp of exps) {
          const item = el(doc, 'article', 'profile-exp-card');
          const head = el(doc, 'div', 'profile-exp-head');
          head.append(
            el(doc, 'strong', '', `${exp.role} · ${exp.company}`),
            el(doc, 'span', 'mono subtle', `${exp.dates}${exp.location ? ` · ${exp.location}` : ''}`)
          );
          item.append(head);
          if (exp.intro) item.append(el(doc, 'p', 'subtle', exp.intro));
          if (Array.isArray(exp.bullets) && exp.bullets.length) {
            const ul = el(doc, 'ul', 'profile-bullet-list');
            exp.bullets.slice(0, 4).forEach(b => ul.append(el(doc, 'li', '', b.text)));
            item.append(ul);
          }
          if (Array.isArray(exp.tech) && exp.tech.length) {
            const tags = el(doc, 'div', 'tag-cluster');
            exp.tech.forEach(t => tags.append(el(doc, 'span', 'pill', t)));
            item.append(tags);
          }
          expHost.append(item);
        }
      }
    }

    // 3. Technologies & Skills (Confirmed vs Declared/Studied)
    const skillsHost = $('profileSkillsContent');
    if (skillsHost) {
      skillsHost.replaceChildren();
      const groups = cvProfile?.skillGroups || [];
      const declared = [
        ...(cvProfile?.declaredSkills || []),
        ...(cvProfile?.nonProfessionalExposure || []),
        ...(cvProfile?.knowledge || []),
      ];
      if (!groups.length && !declared.length) {
        skillsHost.append(el(doc, 'p', 'subtle', 'Nenhum grupo de competências carregado no dataset factual.'));
      } else {
        for (const group of groups) {
          const block = el(doc, 'div', 'profile-skill-group');
          const row = el(doc, 'div', 'profile-exp-head');
          row.append(
            el(doc, 'strong', '', group.label),
            el(doc, 'span', 'badge online', 'Confirmada')
          );
          const tags = el(doc, 'div', 'tag-cluster');
          (group.skills || []).forEach(s => tags.append(el(doc, 'span', 'pill', s)));
          block.append(row, tags);
          skillsHost.append(block);
        }
        if (declared.length) {
          const declBlock = el(doc, 'div', 'profile-skill-group');
          const row = el(doc, 'div', 'profile-exp-head');
          row.append(
            el(doc, 'strong', '', 'Exposição declarada / estudo (exige contextualização honesta)'),
            el(doc, 'span', 'badge error', 'Não produção')
          );
          const tags = el(doc, 'div', 'tag-cluster');
          declared.forEach(d => tags.append(el(doc, 'span', 'pill warn', d.label)));
          declBlock.append(row, tags);
          skillsHost.append(declBlock);
        }
      }
    }

    // 4. Projects & Case Studies
    const projHost = $('profileProjectsContent');
    if (projHost) {
      projHost.replaceChildren();
      const projects = cvProfile?.projects || [];
      const fitCases = prepData?.profile?.fit || [];
      if (!projects.length && !fitCases.length) {
        projHost.append(el(doc, 'p', 'subtle', 'Nenhum projeto ou estudo de caso registrado no dataset atual.'));
      } else {
        for (const proj of projects) {
          const card = el(doc, 'div', 'profile-exp-card');
          const head = el(doc, 'div', 'profile-exp-head');
          head.append(
            el(doc, 'strong', '', proj.name),
            el(doc, 'span', 'badge accent', proj.type === 'personal' ? 'Projeto pessoal' : proj.type === 'professional' ? 'Projeto profissional' : 'Projeto')
          );
          card.append(head);
          if (proj.summary) card.append(el(doc, 'p', '', proj.summary));
          if (proj.tech?.length) {
            const tags = el(doc, 'div', 'tag-cluster');
            proj.tech.forEach(t => tags.append(el(doc, 'span', 'pill', t)));
            card.append(tags);
          }
          projHost.append(card);
        }
        for (const fit of fitCases) {
          const card = el(doc, 'div', 'profile-exp-card');
          card.append(
            el(doc, 'strong', '', fit.area),
            el(doc, 'p', '', fit.evidence),
            el(doc, 'p', 'subtle', `Foco de entrevista: ${fit.practice}`)
          );
          projHost.append(card);
        }
      }
    }

    // 5. Education
    const eduHost = $('profileEducationContent');
    if (eduHost) {
      eduHost.replaceChildren();
      const edu = cvProfile?.education || [];
      if (!edu.length) {
        eduHost.append(el(doc, 'p', 'subtle', 'Nenhuma formação acadêmica registrada no dataset atual.'));
      } else {
        for (const item of edu) {
          const row = el(doc, 'div', 'profile-exp-card');
          const head = el(doc, 'div', 'profile-exp-head');
          head.append(el(doc, 'strong', '', item.course), el(doc, 'span', 'mono subtle', item.dates));
          row.append(head, el(doc, 'p', 'subtle', item.institution));
          if (item.note) row.append(el(doc, 'p', 'subtle', item.note));
          eduHost.append(row);
        }
      }
    }

    // 6. AI-Assisted Engineering Experience
    const aiHost = $('profileAiEngineeringContent');
    if (aiHost) {
      aiHost.replaceChildren();
      const aiGroup = (cvProfile?.skillGroups || []).find(g => /ai|ia|llm/i.test(g.label) || g.conditional === 'ai');
      const aiBullets = (cvProfile?.experiences || []).flatMap(e =>
        (e.bullets || []).filter(b => /\bai\b|llm|prompt|copilot|assisted/i.test(b.text)).map(b => ({ company: e.company, text: b.text }))
      );
      const aiProjects = (cvProfile?.projects || []).filter(p => /\bai\b|llm|ollama|prompt/i.test(`${p.name} ${p.summary} ${(p.tech || []).join(' ')}`));

      if (!aiGroup && !aiBullets.length && !aiProjects.length) {
        aiHost.append(
          el(doc, 'p', 'subtle', 'Nenhuma evidência específica de engenharia assistida por IA registrada neste perfil. Quando presente no dataset privado, o sistema destaca fluxos verificados de desenvolvimento assistido por IA, avaliação determinística e revisão humana.')
        );
      } else {
        if (aiGroup) {
          const tags = el(doc, 'div', 'tag-cluster');
          aiGroup.skills.forEach(s => tags.append(el(doc, 'span', 'pill accent', s)));
          aiHost.append(tags);
        }
        for (const b of aiBullets) {
          aiHost.append(el(doc, 'p', '', `${b.company}: ${b.text}`));
        }
        for (const p of aiProjects) {
          aiHost.append(el(doc, 'p', 'subtle', `${p.name}: ${p.summary}`));
        }
      }
    }

    // 7. Availability, Residence & Grounding Boundaries (preserving V1-RF-029 honesty)
    const availHost = $('profileAvailabilityContent');
    if (availHost) {
      availHost.replaceChildren();
      const resHistory = cvProfile?.residenceHistory || [];
      const checks = prepData?.profile?.checks || [];
      if (resHistory.length) {
        for (const r of resHistory) {
          availHost.append(el(doc, 'p', '', `${r.country} — ${r.status}`));
        }
      }
      if (checks.length) {
        const ul = el(doc, 'ul', 'profile-bullet-list');
        checks.forEach(c => ul.append(el(doc, 'li', '', c)));
        availHost.append(ul);
      }
      if (!resHistory.length && !checks.length) {
        availHost.append(
          el(doc, 'p', 'subtle', 'Disponibilidade e contexto pessoal seguem estritamente o texto verificado em Ajustes / Playbook local. Sem evidência explícita, perguntas sobre aviso prévio, férias ou compensação acionam guarda determinística sem invenção.')
        );
      }
    }
  }

  // ---------- Settings: Overlay Preferences & Diagnostics ----------
  function syncOverlayPreferenceControls() {
    const prefs = getStoredPipPreferences();
    if ($('pipThemeSelect')) $('pipThemeSelect').value = prefs.theme;
    if ($('pipFontSizeRange')) $('pipFontSizeRange').value = String(prefs.fontSize);
    if ($('pipFontSizeLabel')) $('pipFontSizeLabel').textContent = `${prefs.fontSize}px`;
    const supBadge = $('pipSupportBadge');
    if (supBadge) {
      const ok = 'documentPictureInPicture' in win;
      supBadge.textContent = ok ? 'Document PiP suportado' : 'Requer Chrome/Edge 116+';
      supBadge.className = ok ? 'badge online' : 'badge error';
    }
  }

  function renderDiagnosticsPanel() {
    syncOverlayPreferenceControls();
    const health = appState?.lastHealth || null;
    const cfg = appState?.llmConfig || health?.llm || null;
    const gate = cfg?.securityGate || {};
    const metrics = Array.isArray(win.__interviewLabMetrics) ? win.__interviewLabMetrics : [];
    const answerMetrics = metrics.filter(m => m.kind === 'answer' && Number.isFinite(m.firstContentMs));
    const avgFirstMs = answerMetrics.length
      ? `${Math.round(answerMetrics.reduce((s, m) => s + m.firstContentMs, 0) / answerMetrics.length)} ms`
      : '—';

    if ($('diagAppVersion')) $('diagAppVersion').textContent = health?.appVersion ? `v${health.appVersion}` : 'v3.7.0-rc.3';
    if ($('diagAsrMode')) {
      const sc = health?.streamingCaptions;
      $('diagAsrMode').textContent = sc?.enabled
        ? `Streaming (${sc.engine || 'moonshine-small'}) + fallback Whisper`
        : 'Whisper local (segmentos)';
    }
    if ($('diagAvgFirstToken')) $('diagAvgFirstToken').textContent = avgFirstMs;
    if ($('diagSessionTurns')) $('diagSessionTurns').textContent = `${appState?.answers?.length || 0} respostas · ${appState?.transcript?.length || 0} falas`;

    // Production Groq release gates transparency (all 3 remain false in this phase)
    if ($('gateCloudRelease')) {
      const open = gate.codeReleaseAuthorized === true;
      $('gateCloudRelease').textContent = open ? 'true' : 'false (fechado)';
      $('gateCloudRelease').className = `badge mono ${open ? 'online' : 'error'}`;
    }
    if ($('gateSecurityEvidence')) {
      const open = gate.verifiedSecurityEvidence === true;
      $('gateSecurityEvidence').textContent = open ? 'true' : 'false (pendente V1-RF-026)';
      $('gateSecurityEvidence').className = `badge mono ${open ? 'online' : 'error'}`;
    }
    if ($('gateOwnerRelease')) {
      const open = gate.ownerReleaseAuthorized === true;
      $('gateOwnerRelease').textContent = open ? 'true' : 'false (aguardando owner)';
      $('gateOwnerRelease').className = `badge mono ${open ? 'online' : 'error'}`;
    }
  }

  function bindEvents() {
    // Intercept module navigation links across Sidebar, Bottom Nav, and quick buttons
    doc.addEventListener('click', event => {
      const trigger = event.target.closest?.('[data-module]');
      if (!trigger) return;
      if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey || (event.button !== undefined && event.button !== 0)) {
        return; // Allow explicit new-tab / modified clicks on real <a href="/playbook.html"> links
      }
      event.preventDefault();
      navigateTo(trigger.dataset.module, { focusMain: true });
    });

    // Keyboard navigation across sidebar / bottom-nav items (ArrowUp/ArrowDown or ArrowLeft/ArrowRight)
    for (const navId of ['workspaceSideNav', 'focusBottomNav']) {
      $(navId)?.addEventListener('keydown', event => {
        const keys = ['ArrowDown', 'ArrowUp', 'ArrowRight', 'ArrowLeft', 'Home', 'End'];
        if (!keys.includes(event.key)) return;
        const items = [...($(navId)?.querySelectorAll('[data-module]') || [])];
        const idx = items.indexOf(doc.activeElement);
        if (idx < 0 || !items.length) return;
        event.preventDefault();
        let nextIdx = idx;
        if (event.key === 'Home') nextIdx = 0;
        else if (event.key === 'End') nextIdx = items.length - 1;
        else if (event.key === 'ArrowDown' || event.key === 'ArrowRight') nextIdx = (idx + 1) % items.length;
        else if (event.key === 'ArrowUp' || event.key === 'ArrowLeft') nextIdx = (idx - 1 + items.length) % items.length;
        items[nextIdx]?.focus();
      });
    }

    $('themeToggleBtn')?.addEventListener('click', () => {
      const current = normalizeTheme(root.dataset.theme);
      const lastDark = normalizeDarkTheme(safeReadLocal(LAST_DARK_THEME_KEY), DEFAULT_DARK_THEME);
      setTheme(getNextQuickToggleTheme(current, lastDark));
    });
    $('appThemeSelect')?.addEventListener('change', e => setTheme(e.currentTarget.value));
    $('appThemePicker')?.addEventListener('click', e => {
      const option = e.target.closest?.('[data-theme-value]');
      if (!option) return;
      setTheme(option.dataset.themeValue);
    });
    $('appThemePicker')?.addEventListener('keydown', e => {
      const keys = ['ArrowRight', 'ArrowDown', 'ArrowLeft', 'ArrowUp', 'Home', 'End'];
      if (!keys.includes(e.key)) return;
      const options = [...($('appThemePicker')?.querySelectorAll('[data-theme-value]') || [])];
      const idx = options.indexOf(doc.activeElement);
      if (idx < 0 || !options.length) return;
      e.preventDefault();
      let nextIdx = idx;
      if (e.key === 'Home') nextIdx = 0;
      else if (e.key === 'End') nextIdx = options.length - 1;
      else if (e.key === 'ArrowRight' || e.key === 'ArrowDown') nextIdx = (idx + 1) % options.length;
      else if (e.key === 'ArrowLeft' || e.key === 'ArrowUp') nextIdx = (idx - 1 + options.length) % options.length;
      const target = options[nextIdx];
      if (target) {
        setTheme(target.dataset.themeValue);
        target.focus();
      }
    });

    $('layoutWorkspaceBtn')?.addEventListener('click', () => setLayout('workspace'));
    $('layoutFocusBtn')?.addEventListener('click', () => setLayout('focus'));
    $('appLayoutSelect')?.addEventListener('change', e => setLayout(e.currentTarget.value));
    $('sidebarCollapseBtn')?.addEventListener('click', toggleSidebarCollapsed);

    $('sessionLiveChip')?.addEventListener('click', () => navigateTo('copilot', { focusMain: true }));

    // Focus bottom bar explicit audio capture & overlay controls
    $('focusCaptureBtn')?.addEventListener('click', () => {
      if (appState?.session?.active) $('stopBtn')?.click();
      else {
        if (activeModule !== 'copilot') navigateTo('copilot');
        $('startBtn')?.click();
      }
    });
    $('focusOverlayBtn')?.addEventListener('click', () => onTogglePip?.());

    // Spoken size & split sliders
    for (const id of ['spokenSizeRange', 'spokenSizeSettingsRange']) {
      $(id)?.addEventListener('input', e => setSpokenSize(e.currentTarget.value));
    }
    $('spokenDecBtn')?.addEventListener('click', () => setSpokenSize((Number(root.dataset.spoken) || 18) - 1));
    $('spokenIncBtn')?.addEventListener('click', () => setSpokenSize((Number(root.dataset.spoken) || 18) + 1));

    for (const id of ['splitWidthRange', 'splitWidthSettingsRange']) {
      $(id)?.addEventListener('input', e => setSplitPct(e.currentTarget.value));
    }

    // Session History controls
    $('historySearchInput')?.addEventListener('input', renderSessionHistory);
    doc.querySelectorAll('[data-history-filter]').forEach(btn => {
      btn.addEventListener('click', () => {
        historyFilter = btn.dataset.historyFilter || 'all';
        doc.querySelectorAll('[data-history-filter]').forEach(b => b.setAttribute('aria-pressed', String(b === btn)));
        renderSessionHistory();
      });
    });
    $('historyToggleTranscriptBtn')?.addEventListener('click', e => {
      showRawTranscriptInHistory = !showRawTranscriptInHistory;
      e.currentTarget.setAttribute('aria-pressed', String(showRawTranscriptInHistory));
      renderSessionHistory();
    });
    $('historyExportBtn')?.addEventListener('click', () => onExportSession?.());
    $('historyClearBtn')?.addEventListener('click', () => {
      onClearSession?.();
      renderSessionHistory();
    });

    // Profile & Opportunity JSON import proxy buttons
    $('profileImportJsonBtn')?.addEventListener('click', () => onTriggerProfileImport?.());
    $('oppImportJsonBtn')?.addEventListener('click', () => onTriggerProfileImport?.());
    $('profileLoadConfiguredBtn')?.addEventListener('click', async () => {
      await onLoadConfiguredProfile?.();
      void refreshProfileWorkspace();
    });
    $('profileRefreshBtn')?.addEventListener('click', () => {
      profileLoadedOnce = false;
      void refreshProfileWorkspace();
    });

    // Overlay preferences in Settings
    $('pipThemeSelect')?.addEventListener('change', e => {
      const next = normalizePipTheme(e.currentTarget.value);
      safeWriteLocal(PIP_THEME_KEY, next);
      getPipInstance()?.syncPreferences?.();
    });
    $('pipMatchAppThemeBtn')?.addEventListener('click', () => {
      const next = normalizePipTheme(root.dataset.theme);
      safeWriteLocal(PIP_THEME_KEY, next);
      if ($('pipThemeSelect')) $('pipThemeSelect').value = next;
      getPipInstance()?.syncPreferences?.();
    });
    $('pipFontSizeRange')?.addEventListener('input', e => {
      const next = clampPipFontSize(e.currentTarget.value);
      safeWriteLocal(PIP_SIZE_KEY, next);
      if ($('pipFontSizeLabel')) $('pipFontSizeLabel').textContent = `${next}px`;
      getPipInstance()?.syncPreferences?.();
    });
    $('pipOpenFromSettingsBtn')?.addEventListener('click', () => onTogglePip?.());

    win.addEventListener('hashchange', () => {
      const fromHash = resolveModuleFromHash();
      if (fromHash !== activeModule) navigateTo(fromHash, { updateHash: false });
    });

    clockInterval = win.setInterval(() => {
      if (appState?.session?.active) updateCaptureChrome();
    }, 1000);
    win.addEventListener('beforeunload', () => {
      if (clockInterval) win.clearInterval(clockInterval);
    });
  }

  function init() {
    syncThemeControls();
    syncLayoutControls();
    setSpokenSize(Number(root.dataset.spoken) || 18);
    setSplitPct(Number(root.dataset.split) || 44);
    syncOverlayPreferenceControls();
    bindEvents();
    const initial = resolveModuleFromHash();
    navigateTo(initial, { updateHash: false });
    updateCaptureChrome();
  }

  return {
    init,
    navigateTo,
    navigateBackFromSettings,
    getActiveModule: () => activeModule,
    setTheme,
    setLayout,
    updateCaptureChrome,
    renderSessionHistory,
    refreshProfileWorkspace,
    renderDiagnosticsPanel,
  };
}
