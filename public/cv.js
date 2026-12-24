import { tailorCv } from '../shared/cv-tailor.mjs';
import { validateCvDraft } from '../shared/cv-validator.mjs';

const INTERNAL_PATH_PATTERN = /(?:[A-Za-z]:\\|\/(?:Users|home|var|tmp|etc|opt|srv)\/|at\s+\S+\s*\()/i;

export function isUsableProfile(profile) {
  return Boolean(
    profile &&
    typeof profile === 'object' &&
    String(profile.identity?.name || '').trim() &&
    Array.isArray(profile.experiences) &&
    profile.experiences.length > 0
  );
}

export function safeClientErrorMessage(error, fallback) {
  const candidate = typeof error?.userSafeMessage === 'string' ? error.userSafeMessage.trim() : '';
  if (!candidate || candidate.length > 220 || INTERNAL_PATH_PATTERN.test(candidate)) return fallback;
  return candidate;
}

export function extractSafeApiError(payload, fallback) {
  const raw = typeof payload?.error === 'string' ? payload.error.trim() : '';
  if (!raw || raw.length > 220 || INTERNAL_PATH_PATTERN.test(raw)) return fallback;
  return raw;
}

export function nextPaint() {
  return new Promise(resolve => {
    if (typeof requestAnimationFrame === 'function') {
      requestAnimationFrame(() => setTimeout(resolve, 0));
    } else {
      setTimeout(resolve, 0);
    }
  });
}

export function createWorkerTailor(workerFactory = () => new Worker(new URL('./cv-tailor-worker.mjs', import.meta.url), { type: 'module' })) {
  let worker = null;
  let seq = 0;
  const pending = new Map();

  function resetWorker(err) {
    if (worker) {
      try { worker.terminate(); } catch {}
      worker = null;
    }
    for (const [, entry] of pending) entry.reject(err);
    pending.clear();
  }

  function ensureWorker() {
    if (worker) return worker;
    worker = workerFactory();
    worker.addEventListener('message', event => {
      const { id, ok, cv } = event.data || {};
      const entry = pending.get(id);
      if (!entry) return;
      pending.delete(id);
      if (ok) entry.resolve(cv);
      else entry.reject(new Error('tailor_worker_failed'));
    });
    worker.addEventListener('error', () => {
      resetWorker(new Error('tailor_worker_error'));
    });
    return worker;
  }

  return (profile, options) => new Promise((resolve, reject) => {
    const id = ++seq;
    pending.set(id, { resolve, reject });
    try {
      ensureWorker().postMessage({ id, profile, options });
    } catch (error) {
      pending.delete(id);
      resetWorker(error);
      reject(error);
    }
  });
}

function splitCompany(value) {
  const parts = value.split('|').map(part => part.trim());
  return { company: parts.shift() || '', location: parts.join(' | ') };
}

export function createCvController({
  doc = typeof document !== 'undefined' ? document : null,
  fetchImpl = typeof fetch === 'function' ? fetch.bind(globalThis) : null,
  storage = typeof sessionStorage !== 'undefined' ? sessionStorage : null,
  localStore = typeof localStorage !== 'undefined' ? localStorage : null,
  urlApi = typeof URL !== 'undefined' ? URL : null,
  schedulePaint = nextPaint,
  tailor = tailorCv,
  tailorAsync = null,
  spinnerDelayMs = 120,
  profileStatusId = 'profileStatus',
  profileStatusTitleId = 'profileStatusTitle',
  profileStatusMessageId = 'profileStatusMessage',
  updateDocumentTitle = true,
} = {}) {
  const $ = id => doc.getElementById(id);
  const workerTailor = !tailorAsync && tailor === tailorCv && typeof Worker === 'function' ? createWorkerTailor() : null;
  const runTailor = tailorAsync || workerTailor || (async (profile, options) => {
    await schedulePaint();
    return tailor(profile, options);
  });
  const state = {
    profile: null,
    profileStatus: 'idle',
    cv: null,
    editing: false,
    generating: false,
    refiningAi: false,
    exportingPdf: false,
    confirmed: new Set(),
    profileSeq: 0,
    generationSeq: 0,
    editRevision: 0,
    exportSeq: 0,
  };

  function el(tag, className = '', text = '') {
    const node = doc.createElement(tag);
    if (className) node.className = className;
    if (text) node.textContent = text;
    return node;
  }

  function sectionTitle(text) {
    return el('h2', 'cv-section-title', text);
  }

  function setEditing(active) {
    state.editing = Boolean(active && state.cv);
    const preview = $('cvPreview');
    const editButton = $('editCv');
    if (preview) {
      preview.contentEditable = state.editing ? 'true' : 'false';
      preview.classList.toggle('editing', state.editing);
    }
    if (editButton) editButton.textContent = state.editing ? 'Concluir edição' : 'Editar texto';
  }

  function syncControls() {
    const busy = state.generating || state.refiningAi || state.exportingPdf;
    const profileReady = state.profileStatus === 'ready';
    const profileLoading = state.profileStatus === 'loading';

    const generateBtn = $('generateCv');
    if (generateBtn) {
      generateBtn.disabled = !profileReady || busy;
      generateBtn.setAttribute('aria-busy', String(state.generating));
    }

    const refineBtn = $('refineCvAi');
    if (refineBtn) {
      refineBtn.disabled = !profileReady || !state.cv || busy;
      refineBtn.setAttribute('aria-busy', String(state.refiningAi));
    }

    const editBtn = $('editCv');
    if (editBtn) editBtn.disabled = !state.cv || busy;

    const printBtn = $('printCv');
    if (printBtn) {
      printBtn.disabled = !state.cv || busy;
      printBtn.setAttribute('aria-busy', String(state.exportingPdf));
    }

    const useJobBtn = $('useCurrentJob');
    if (useJobBtn) useJobBtn.disabled = busy;

    const jobFileInput = $('jobFile');
    if (jobFileInput) jobFileInput.disabled = busy;

    for (const retryId of ['retryProfile', 'emptyRetryProfile']) {
      const retryBtn = $(retryId);
      if (retryBtn) retryBtn.disabled = profileLoading || busy;
    }

    const confirmations = $('confirmationCandidates');
    if (confirmations) {
      for (const input of confirmations.querySelectorAll('input[type="checkbox"]')) {
        input.disabled = !profileReady || busy;
      }
    }
  }

  function renderProfileState() {
    const banner = $(profileStatusId);
    const title = $(profileStatusTitleId);
    const message = $(profileStatusMessageId);
    const retryBtn = $('retryProfile');
    const emptyPreview = $('emptyPreview');
    const emptyTitle = $('emptyPreviewTitle');
    const emptyMessage = $('emptyPreviewMessage');
    const emptyRetry = $('emptyRetryProfile');

    const copy = {
      loading: {
        bannerTitle: 'Carregando perfil factual...',
        bannerMessage: 'Buscando os dados confirmados para habilitar a geração de CV.',
        retryLabel: 'Tentar novamente',
        showRetry: false,
        emptyTitle: 'Carregando perfil factual...',
        emptyMessage: 'Buscando os dados confirmados para montar e alinhar seu CV.',
      },
      ready: {
        bannerTitle: 'Perfil factual pronto',
        bannerMessage: 'Os fatos confirmados do perfil foram carregados. Cole uma vaga abaixo para gerar o CV.',
        retryLabel: 'Tentar novamente',
        showRetry: false,
        emptyTitle: 'Seu CV aparecerá aqui',
        emptyMessage: 'Cole uma vaga e gere uma versão direcionada, sem alterar sua experiência real.',
      },
      empty: {
        bannerTitle: 'Nenhum perfil factual configurado',
        bannerMessage: 'Este ambiente está sem dados factuais de candidato. Importar um perfil de entrevista nos Ajustes não preenche automaticamente o perfil factual usado por esta página de CV.',
        retryLabel: 'Verificar novamente',
        showRetry: true,
        emptyTitle: 'Nenhum perfil factual disponível',
        emptyMessage: 'Este ambiente não possui um perfil factual configurado. Importar um perfil de entrevista nos Ajustes não preenche automaticamente o perfil factual usado por esta página de CV.',
      },
      error: {
        bannerTitle: 'Não foi possível carregar o perfil factual',
        bannerMessage: 'Verifique se o serviço local está ativo e tente novamente.',
        retryLabel: 'Tentar novamente',
        showRetry: true,
        emptyTitle: 'Falha ao carregar o perfil factual',
        emptyMessage: 'Não foi possível carregar o perfil factual. Verifique se o serviço local está ativo e tente novamente.',
      },
    }[state.profileStatus] || null;

    if (!copy) return;

    if (banner) {
      banner.className = `status-banner ${state.profileStatus}`;
      banner.setAttribute('aria-busy', String(state.profileStatus === 'loading'));
    }
    if (title) title.textContent = copy.bannerTitle;
    if (message) message.textContent = copy.bannerMessage;
    if (retryBtn) {
      retryBtn.hidden = !copy.showRetry;
      retryBtn.textContent = copy.retryLabel;
    }

    if (emptyPreview && !state.cv) {
      emptyPreview.setAttribute('aria-busy', String(state.profileStatus === 'loading'));
    }
    if (emptyTitle && !state.cv) emptyTitle.textContent = copy.emptyTitle;
    if (emptyMessage && !state.cv) emptyMessage.textContent = copy.emptyMessage;
    if (emptyRetry) {
      emptyRetry.hidden = Boolean(state.cv) || !copy.showRetry;
      emptyRetry.textContent = copy.retryLabel;
    }
  }

  function renderHeader(page, cv) {
    const header = el('header', 'cv-header');
    const identity = el('div');
    identity.append(el('h1', 'cv-name', cv.identity.name), el('p', 'cv-title', cv.identity.title));
    const contact = el('div', 'cv-contact');
    contact.append(
      el('div', '', cv.identity.phones.join(' | ')),
      el('div', '', cv.identity.email),
      el('div', '', cv.identity.linkedin),
      el('div', '', cv.identity.citizenship)
    );
    header.append(identity, contact);
    page.append(header);
  }

  function renderSkills(container, cv) {
    container.append(sectionTitle('CORE SKILLS'));
    for (const group of cv.skillGroups) {
      const line = el('p', 'skill-line');
      line.dataset.label = group.label;
      line.append(el('strong', '', `${group.label}: `), doc.createTextNode(`${group.skills.join(', ')}.`));
      container.append(line);
    }
  }

  function renderExperience(container, experience) {
    const block = el('section', 'experience');
    block.dataset.id = experience.id || '';
    const head = el('div', 'experience-head');
    head.append(el('span', '', experience.role), el('span', '', experience.dates));
    block.append(head, el('p', 'experience-company', `${experience.company}${experience.location ? ` | ${experience.location}` : ''}`));
    block.append(el('p', 'experience-intro', experience.intro));
    const list = el('ul');
    for (const bullet of experience.bullets) list.append(el('li', '', bullet.text));
    block.append(list);
    const tech = el('p', 'tech');
    tech.append(el('strong', '', 'Tech: '), doc.createTextNode(`${experience.tech.join(', ')}.`));
    block.append(tech);
    container.append(block);
  }

  function renderProjects(container, cv) {
    if (!Array.isArray(cv.projects) || !cv.projects.length) return;
    container.append(sectionTitle('SELECTED PROJECTS'));
    for (const project of cv.projects) {
      const block = el('section', 'project-block');
      block.dataset.id = project.id || '';
      block.dataset.type = project.type || 'personal';
      const head = el('div', 'project-head');
      const label = project.type === 'personal' ? `${project.name} (Personal Project)` : project.name;
      head.append(el('span', '', label), el('span', '', project.dates || ''));
      block.append(head, el('p', 'project-summary', project.summary || ''));
      if (Array.isArray(project.tech) && project.tech.length) {
        const tech = el('p', 'tech');
        tech.append(el('strong', '', 'Tech: '), doc.createTextNode(`${project.tech.join(', ')}.`));
        block.append(tech);
      }
      container.append(block);
    }
  }

  function renderEducation(container, cv) {
    container.append(sectionTitle('EDUCATION'));
    for (const item of cv.education) {
      const row = el('div', 'education-row');
      const left = el('div');
      left.append(el('strong', '', item.course), el('span', '', item.institution));
      row.append(left, el('strong', '', item.dates));
      container.append(row);
      if (item.note) container.append(el('p', 'tech education-note', item.note));
    }
  }

  function newPage(number, total) {
    const page = el('section', 'cv-page');
    const body = el('div', 'cv-body');
    page.append(body, el('footer', 'cv-footer', `Page ${number} / ${total}`));
    return { page, body };
  }

  function renderCv(cv) {
    const preview = $('cvPreview');
    preview.replaceChildren();
    const first = newPage(1, 2);
    renderHeader(first.body, cv);
    const summaryEl = el('p', 'cv-summary', cv.professionalSummary);
    first.body.append(sectionTitle('PROFESSIONAL SUMMARY'), summaryEl);
    renderSkills(first.body, cv);
    first.body.append(sectionTitle('PROFESSIONAL EXPERIENCE'));
    cv.experiences.slice(0, 2).forEach(experience => renderExperience(first.body, experience));
    const second = newPage(2, 2);
    second.page.classList.add('continued');
    second.body.append(sectionTitle('PROFESSIONAL EXPERIENCE - CONTINUED'));
    cv.experiences.slice(2).forEach(experience => renderExperience(second.body, experience));
    renderProjects(second.body, cv);
    renderEducation(second.body, cv);
    preview.append(first.page, second.page);
    preview.hidden = false;
    $('emptyPreview').hidden = true;
    const emptyRetry = $('emptyRetryProfile');
    if (emptyRetry) emptyRetry.hidden = true;
    if (updateDocumentTitle) doc.title = `${cv.identity.name} - ${cv.identity.title}`;
  }

  function renderEvidence(target, items, empty, className = '') {
    const node = $(target);
    if (!node) return;
    node.replaceChildren();
    node.className = 'evidence-list';
    if (!items.length) {
      node.classList.add('muted');
      node.textContent = empty;
      return;
    }
    for (const item of items) {
      const card = el('div', `evidence-item ${item.cardClass || className}`.trim());
      card.append(el('strong', '', item.label || item.role || item.key));
      const detail = [item.context, item.constraintNote, item.gapReason, item.source, item.reason].filter(Boolean).join(' · ');
      if (detail) card.append(el('span', '', detail));
      node.append(card);
    }
  }

  function renderQualityGate(validation) {
    const node = $('qualityGate');
    if (!node) return;
    if (!validation) {
      renderEvidence('qualityGate', [], 'Nenhuma validação executada ainda.');
      return;
    }
    const entries = [
      ...(validation.blocking || []).map(item => ({
        label: `Bloqueio factual: ${item.code}`,
        context: item.message,
        cardClass: 'blocking',
      })),
      ...(validation.warnings || []).map(item => ({
        label: `Aviso importante: ${item.code}`,
        context: item.message,
        cardClass: 'conflict',
      })),
      ...(validation.strategicWarnings || []).map(item => ({
        label: `Aviso estratégico: ${item.code}`,
        context: item.message,
        cardClass: 'partial',
      })),
      ...(validation.suggestions || []).map(item => ({
        label: `Sugestão editorial: ${item.code}`,
        context: item.message,
        cardClass: 'partial',
      })),
    ];
    renderEvidence(
      'qualityGate',
      entries,
      'Validação factual aprovada sem bloqueios ou avisos críticos. Lacunas da vaga não impedem a exportação.',
      'recovered'
    );
  }

  function renderAudit(cv) {
    const items = cv.analysis?.items || [];
    const report = cv.alignmentReport || null;
    $('jobFocus').hidden = !cv.analysis?.qualityFocused;

    if ($('alignmentSummary')) {
      const summaryCards = [];
      if (report) {
        const counts = report.summaryCounts || {};
        summaryCards.push({
          label: `Oportunidade: ${report.targetRole} (${report.roleFamily.replace(/_/g, ' ')})`,
          context: `Senioridade esperada: ${report.expectedSeniority} · Idioma: ${report.language === 'pt' ? 'PT-BR' : 'EN-US'} · Diretos: ${counts.direct ?? 0}, Transferíveis/Parciais: ${(counts.transferable ?? 0) + (counts.partial ?? 0)}, Lacunas: ${counts.unsupported ?? 0}`,
        });
        if (report.promptInjectionDetected) {
          summaryCards.push({
            label: 'Proteção contra prompt injection acionada',
            context: 'Instruções não confiáveis encontradas na descrição da vaga foram ignoradas.',
            cardClass: 'conflict',
          });
        }
        for (const change of report.strategicChanges || []) {
          summaryCards.push({ label: 'Adaptação aplicada', context: change, cardClass: 'recovered' });
        }
      }
      renderEvidence('alignmentSummary', summaryCards, 'Posicionamento estratégico pronto.');
    }

    renderQualityGate(cv.validation);

    const isDirect = item => item.evidenceState
      ? item.evidenceState === 'direct'
      : (item.status === 'professional' && item.constraintStatus !== 'unverified');
    const isTransferableOrPartial = item => item.evidenceState === 'transferable' || item.evidenceState === 'partial';
    const isDeclaredOrStudy = item => item.evidenceState
      ? item.evidenceState === 'needs_confirmation'
      : ['declared', 'knowledge'].includes(item.status);
    const isGap = item => item.evidenceState
      ? item.evidenceState === 'unsupported'
      : (item.status === 'missing' || item.constraintStatus === 'unverified');

    renderEvidence(
      'requiredEvidence',
      items.filter(item => item.priority === 'required' && isDirect(item)),
      'Nenhum requisito obrigatório foi reconhecido com evidência profissional direta.'
    );
    renderEvidence(
      'otherEvidence',
      items.filter(item => item.priority !== 'required' && isDirect(item)),
      'Nenhum outro requisito reconhecido com evidência profissional direta.'
    );
    renderEvidence(
      'transferableEvidence',
      items.filter(isTransferableOrPartial),
      'Nenhuma correspondência transferível ou parcial detectada.',
      'partial'
    );
    renderEvidence(
      'declaredEvidence',
      items.filter(isDeclaredOrStudy),
      'Nenhuma competência apenas declarada ou estudada foi detectada.'
    );
    renderEvidence(
      'missingEvidence',
      items.filter(isGap),
      'Nenhuma lacuna reconhecida.',
      'missing'
    );
    renderEvidence(
      'recoveredExperiences',
      cv.keywords?.recovered || [],
      'Nenhuma experiência histórica precisou ser recuperada.',
      'recovered'
    );
    renderEvidence(
      'profileConflicts',
      (cv.analysis?.conflicts || []).map(item => ({
        label: item.label,
        context: item.values.join(' versus '),
        source: item.resolved ? `Resolvido como ${item.resolved} - ${item.resolutionSource}` : 'Pendente de confirmação',
      })),
      'Nenhuma divergência detectada.',
      'conflict'
    );
  }

  function renderConfirmations() {
    const node = $('confirmationCandidates');
    node.replaceChildren();
    for (const candidate of state.profile?.confirmationCandidates || []) {
      const label = el('label', 'confirmation-option');
      const input = doc.createElement('input');
      input.type = 'checkbox';
      input.checked = state.confirmed.has(candidate.id);
      const copy = el('span', '', candidate.label);
      copy.append(el('small', '', candidate.source));
      input.addEventListener('change', () => {
        if (input.checked) state.confirmed.add(candidate.id);
        else state.confirmed.delete(candidate.id);
        try { storage?.setItem('interviewLab.cvConfirmed', JSON.stringify([...state.confirmed])); } catch {}
        if ($('jobDescription').value.trim()) generate();
      });
      label.append(input, copy);
      node.append(label);
    }
  }

  function cvFromPreview() {
    if (!state.cv) return null;
    const preview = $('cvPreview');
    const skillGroups = [...preview.querySelectorAll('.skill-line')].map(line => {
      const label = line.dataset.label || line.querySelector('strong')?.textContent.replace(/:\s*$/, '') || '';
      const full = line.textContent;
      const value = full.slice(full.indexOf(':') + 1).replace(/\.\s*$/, '');
      return { label, skills: value.split(',').map(item => item.trim()).filter(Boolean) };
    });
    const experiences = [...preview.querySelectorAll('.experience')].map(block => {
      const headings = block.querySelectorAll('.experience-head span');
      const company = splitCompany(block.querySelector('.experience-company')?.textContent || '');
      const techText = block.querySelector('.tech')?.textContent.replace(/^Tech:\s*/i, '').replace(/\.\s*$/, '') || '';
      return {
        id: block.dataset.id,
        role: headings[0]?.textContent.trim() || '',
        dates: headings[1]?.textContent.trim() || '',
        ...company,
        intro: block.querySelector('.experience-intro')?.textContent.trim() || '',
        bullets: [...block.querySelectorAll('li')].map(item => ({ text: item.textContent.trim() })),
        tech: techText.split(',').map(item => item.trim()).filter(Boolean),
      };
    });
    const education = [...preview.querySelectorAll('.education-row')].map(row => ({
      course: row.querySelector('div strong')?.textContent.trim() || '',
      institution: row.querySelector('div span')?.textContent.trim() || '',
      dates: row.querySelector(':scope > strong')?.textContent.trim() || '',
      note: row.nextElementSibling?.classList.contains('education-note') ? row.nextElementSibling.textContent.trim() : '',
    })).filter(item => item.course || item.institution);
    const projects = [...preview.querySelectorAll('.project-block')].map(block => {
      const headings = block.querySelectorAll('.project-head span');
      const rawName = headings[0]?.textContent.trim() || '';
      const techText = block.querySelector('.tech')?.textContent.replace(/^Tech:\s*/i, '').replace(/\.\s*$/, '') || '';
      return {
        id: block.dataset.id || '',
        type: block.dataset.type === 'professional' ? 'professional' : 'personal',
        name: rawName.replace(/\s*\(Personal Project\)\s*$/i, '').trim(),
        dates: headings[1]?.textContent.trim() || '',
        summary: block.querySelector('.project-summary')?.textContent.trim() || '',
        tech: techText.split(',').map(item => item.trim()).filter(Boolean),
      };
    });
    return {
      ...state.cv,
      identity: {
        ...state.cv.identity,
        name: preview.querySelector('.cv-name')?.textContent.trim() || state.cv.identity.name,
        title: preview.querySelector('.cv-title')?.textContent.trim() || state.cv.identity.title,
      },
      professionalSummary: preview.querySelector('.cv-summary')?.textContent.trim() || state.cv.professionalSummary,
      skillGroups,
      experiences,
      projects: projects.length ? projects : (state.cv.projects || []),
      education,
    };
  }

  async function loadProfile({ focusOnFailure = false } = {}) {
    if (state.generating || state.refiningAi || state.exportingPdf) return false;
    const seq = ++state.profileSeq;
    state.profileStatus = 'loading';
    state.profile = null;
    renderProfileState();
    syncControls();

    try {
      const response = await fetchImpl('/api/cv/profile', { cache: 'no-store' });
      if (seq !== state.profileSeq) return false;
      if (!response.ok) throw new Error('Perfil indisponível');
      const data = await response.json();
      if (seq !== state.profileSeq) return false;

      if (!isUsableProfile(data)) {
        state.profile = data;
        state.profileStatus = 'empty';
        const confirmations = $('confirmationCandidates');
        if (confirmations) confirmations.replaceChildren();
        return false;
      }

      state.profile = data;
      state.profileStatus = 'ready';
      try {
        state.confirmed = new Set(JSON.parse(storage?.getItem('interviewLab.cvConfirmed') || '[]'));
      } catch {}
      renderConfirmations();
      return true;
    } catch {
      if (seq !== state.profileSeq) return false;
      state.profile = null;
      state.profileStatus = 'error';
      return false;
    } finally {
      if (seq === state.profileSeq) {
        renderProfileState();
        syncControls();
        if (focusOnFailure && (state.profileStatus === 'error' || state.profileStatus === 'empty')) {
          const retryBtn = $('retryProfile');
          if (retryBtn && !retryBtn.hidden) retryBtn.focus();
        }
      }
    }
  }

  async function generate() {
    if (state.profileStatus !== 'ready' || state.generating || state.refiningAi || state.exportingPdf) return false;

    const jobInput = $('jobDescription');
    const status = $('generationStatus');
    const job = jobInput.value.trim();
    if (!job) {
      jobInput.focus();
      jobInput.setCustomValidity?.('Cole a descrição da vaga para gerar um CV direcionado.');
      jobInput.reportValidity?.();
      if (status) {
        status.className = 'status-message error';
        status.textContent = 'Cole a descrição da vaga para gerar um CV direcionado.';
      }
      return false;
    }
    jobInput.setCustomValidity?.('');

    state.generating = true;
    const seq = ++state.generationSeq;
    const generateBtn = $('generateCv');
    if (generateBtn) generateBtn.textContent = 'Gerando CV...';
    if (status) {
      status.className = 'status-message loading';
      status.textContent = 'Analisando a vaga e montando o CV alinhado...';
    }
    const preview = $('cvPreview');
    const emptyPreview = $('emptyPreview');
    if (preview && !preview.hidden) preview.setAttribute('aria-busy', 'true');
    if (emptyPreview && !emptyPreview.hidden) emptyPreview.setAttribute('aria-busy', 'true');
    syncControls();

    const spinnerTimer = spinnerDelayMs > 0
      ? setTimeout(() => {
        if (state.generating && seq === state.generationSeq && status) status.classList.add('show-spinner');
      }, spinnerDelayMs)
      : null;

    try {
      const nextCv = await runTailor(state.profile, { job, targetTitle: $('targetTitle').value, confirmed: [...state.confirmed] });
      if (seq !== state.generationSeq) return false;
      state.cv = nextCv;
      setEditing(false);
      renderCv(state.cv);
      renderAudit(state.cv);
      const exportStatus = $('exportStatus');
      if (exportStatus) {
        exportStatus.className = 'export-status';
        exportStatus.textContent = '';
      }
      if (status) {
        status.className = 'status-message success';
        status.textContent = 'CV alinhado gerado. Revise a prévia ou baixe o PDF ATS.';
      }
      return true;
    } catch {
      if (status) {
        status.className = 'status-message error';
        status.textContent = 'Não foi possível gerar o CV. Os dados informados e a prévia anterior foram mantidos.';
      }
      return false;
    } finally {
      if (spinnerTimer) clearTimeout(spinnerTimer);
      state.generating = false;
      if (generateBtn) generateBtn.textContent = 'Gerar CV alinhado';
      if (preview) preview.removeAttribute('aria-busy');
      if (emptyPreview) emptyPreview.removeAttribute('aria-busy');
      syncControls();
    }
  }

  async function refineWithAi() {
    if (state.profileStatus !== 'ready' || !state.cv || state.generating || state.refiningAi || state.exportingPdf) return false;
    const jobAtStart = $('jobDescription').value.trim();
    if (!jobAtStart) return false;

    // N04: Lock preview editing during asynchronous AI refinement so in-flight manual edits cannot race.
    if (state.editing) setEditing(false);
    const previewSnapshot = cvFromPreview();
    const profileSeqAtStart = state.profileSeq;
    const editRevisionAtStart = state.editRevision;
    const status = $('generationStatus');
    const refineBtn = $('refineCvAi');
    state.refiningAi = true;
    const seq = ++state.generationSeq;
    if (refineBtn) refineBtn.textContent = 'Refinando com IA local...';
    if (status) {
      status.className = 'status-message loading show-spinner';
      status.textContent = 'Selecionando evidências aprovadas com IA local (edição pausada durante o refinamento)...';
    }
    syncControls();

    try {
      const response = await fetchImpl('/api/cv/align', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          job: jobAtStart,
          targetTitle: $('targetTitle').value,
          confirmed: [...state.confirmed],
          useAi: true,
        }),
      });
      if (
        seq !== state.generationSeq ||
        state.profileSeq !== profileSeqAtStart ||
        state.editRevision !== editRevisionAtStart ||
        $('jobDescription').value.trim() !== jobAtStart
      ) {
        return false;
      }
      if (!response.ok) {
        const payload = await response.json().catch(() => null);
        const err = new Error('cv_ai_refine_failed');
        err.userSafeMessage = extractSafeApiError(payload, 'Não foi possível refinar com IA local. Sua prévia atual foi mantida.');
        throw err;
      }
      const data = await response.json();
      if (
        seq !== state.generationSeq ||
        state.profileSeq !== profileSeqAtStart ||
        state.editRevision !== editRevisionAtStart ||
        $('jobDescription').value.trim() !== jobAtStart
      ) {
        return false;
      }

      const ref = data?.aiRefinement || {};
      const normalizeWs = value => String(value || '').replace(/\s+/g, ' ').trim();
      const hasManualSummaryEdit = Boolean(
        previewSnapshot?.professionalSummary &&
        state.cv?.professionalSummary &&
        normalizeWs(previewSnapshot.professionalSummary) !== normalizeWs(state.cv.professionalSummary)
      );

      if (ref.usedAi && data?.cv && !hasManualSummaryEdit) {
        const base = previewSnapshot?.experiences?.length ? previewSnapshot : state.cv;
        const merged = {
          ...base,
          validation: data.cv.validation || base.validation,
          alignmentReport: data.cv.alignmentReport || base.alignmentReport,
        };
        for (const field of ref.appliedFields || []) {
          if (field === 'professionalSummary' && typeof data.cv.professionalSummary === 'string') {
            merged.professionalSummary = data.cv.professionalSummary;
          }
        }
        state.cv = merged;
        setEditing(false);
        renderCv(state.cv);
        renderAudit(state.cv);
      }

      if (status) {
        if (ref.usedAi && hasManualSummaryEdit) {
          status.className = 'status-message';
          status.textContent = 'Sua edição manual no resumo foi preservada (o refinamento da IA não sobrescreve edições manuais).';
        } else if (ref.usedAi) {
          status.className = 'status-message success';
          status.textContent = 'Resumo composto a partir de evidências aprovadas selecionadas pela IA local.';
        } else if (ref.outcome === 'degraded' || ref.fallbackReason === 'degraded_strategic_coverage' || ref.fallbackReason === 'worsened_quality_warnings') {
          status.className = 'status-message';
          status.textContent = 'Sugestão da IA descartada por reduzir a cobertura estratégica do resumo. Sua prévia atual foi mantida intacta.';
        } else if (ref.status === 'rejected' || ref.rejectedClaims?.length) {
          status.className = 'status-message';
          status.textContent = 'Sugestão da IA rejeitada pelo contrato de validação factual. Sua prévia atual foi mantida intacta.';
        } else if (ref.outcome === 'equivalent' || ref.fallbackReason === 'equivalent_summary') {
          status.className = 'status-message';
          status.textContent = 'A IA não identificou melhoria relevante sobre o resumo atual. Sua prévia determinística foi mantida.';
        } else if (ref.status === 'unavailable') {
          status.className = 'status-message';
          status.textContent = 'IA local indisponível no momento. Sua prévia determinística foi mantida intacta.';
        } else {
          status.className = 'status-message';
          status.textContent = 'Nenhuma alteração adicional aplicada pela IA. Sua prévia atual foi mantida intacta.';
        }
      }
      return Boolean(ref.usedAi && !hasManualSummaryEdit);
    } catch (error) {
      if (seq !== state.generationSeq || state.profileSeq !== profileSeqAtStart || $('jobDescription').value.trim() !== jobAtStart) return false;
      if (status) {
        status.className = 'status-message error';
        status.textContent = safeClientErrorMessage(error, 'Falha ao refinar com IA local. Sua prévia atual foi mantida.');
      }
      return false;
    } finally {
      state.refiningAi = false;
      if (refineBtn) refineBtn.textContent = 'Refinar resumo com IA local (opcional)';
      syncControls();
    }
  }

  async function downloadPdf() {
    if (!state.cv || state.generating || state.refiningAi || state.exportingPdf) return false;
    if (state.editing) setEditing(false);

    const previewCv = cvFromPreview();
    const effectiveValidation = previewCv?.experiences?.length && state.profile && state.cv?.opportunityAnalysis
      ? validateCvDraft(previewCv, state.profile, state.cv.opportunityAnalysis, state.cv.analysis)
      : state.cv?.validation;

    if (effectiveValidation && effectiveValidation.blocking?.length > 0) {
      renderQualityGate(effectiveValidation);
      const status = $('exportStatus');
      if (status) {
        status.className = 'export-status error';
        status.textContent = `Exportação bloqueada por inconsistência factual (${effectiveValidation.blocking[0].message}). Corrija o texto antes de exportar.`;
      }
      return false;
    }

    const button = $('printCv');
    const status = $('exportStatus');
    state.exportingPdf = true;
    const seq = ++state.exportSeq;

    if (button) button.textContent = 'Gerando PDF...';
    if (status) {
      status.className = 'export-status loading';
      status.textContent = 'Gerando PDF com texto pesquisável...';
    }
    syncControls();

    try {
      const response = await fetchImpl('/api/cv/pdf', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ cv: previewCv, job: $('jobDescription')?.value || '' }),
      });
      if (seq !== state.exportSeq) return false;
      if (!response.ok) {
        const payload = await response.json().catch(() => null);
        const err = new Error('pdf_export_failed');
        err.userSafeMessage = extractSafeApiError(payload, 'Falha ao gerar o PDF. Sua prévia foi mantida; tente novamente.');
        throw err;
      }
      const blob = await response.blob();
      if (seq !== state.exportSeq) return false;
      const url = urlApi.createObjectURL(blob);
      const anchor = doc.createElement('a');
      anchor.href = url;
      anchor.download = 'InterviewLab-CV.pdf';
      doc.body.append(anchor);
      anchor.click();
      anchor.remove();
      setTimeout(() => urlApi.revokeObjectURL(url), 1500);
      if (status) {
        status.className = 'export-status success';
        status.textContent = 'PDF ATS gerado com camada textual real.';
      }
      return true;
    } catch (error) {
      if (seq !== state.exportSeq) return false;
      if (status) {
        status.className = 'export-status error';
        status.textContent = safeClientErrorMessage(error, 'Falha ao gerar o PDF. Sua prévia foi mantida; tente novamente.');
      }
      return false;
    } finally {
      state.exportingPdf = false;
      if (button) button.textContent = 'Baixar PDF ATS';
      syncControls();
    }
  }

  function fillSavedJob() {
    if (state.generating || state.refiningAi || state.exportingPdf) return false;
    let job = '';
    try { job = storage?.getItem('interviewLab.job') || ''; } catch {}
    const jobInput = $('jobDescription');
    if (!job.trim()) {
      jobInput.placeholder = 'Os Ajustes desta aba ainda não têm uma vaga. Cole a descrição aqui.';
      jobInput.focus();
      return false;
    }
    jobInput.value = job;
    jobInput.setCustomValidity?.('');
    return true;
  }

  function refreshOpportunitySelector() {
    const oppSelect = $('cvOpportunitySelect');
    if (!oppSelect) return;
    let items = [];
    let activeId = null;
    try {
      const raw = localStore?.getItem?.('interviewLab.opportunities.v1');
      if (raw) {
        const parsed = JSON.parse(raw);
        if (parsed && Array.isArray(parsed.items)) {
          items = parsed.items.filter(x => x && !x.archived && typeof x.id === 'string' && typeof x.company === 'string');
          activeId = typeof parsed.activeOpportunityId === 'string' ? parsed.activeOpportunityId : null;
        }
      }
    } catch {}
    const prev = oppSelect.value || '';
    const defaultOpt = el('option', '', items.length ? 'Selecionar vaga salva...' : 'Nenhuma vaga salva neste perfil');
    defaultOpt.value = '';
    oppSelect.replaceChildren(defaultOpt);
    for (const item of items) {
      const opt = el('option', '', `${item.company} — ${item.title}`);
      opt.value = item.id;
      opt.dataset.title = item.title || '';
      opt.dataset.description = item.description || '';
      oppSelect.append(opt);
    }
    if (prev && items.some(x => x.id === prev)) oppSelect.value = prev;
    else if (activeId && items.some(x => x.id === activeId)) oppSelect.value = activeId;
  }

  function init() {
    refreshOpportunitySelector();
    $('cvOpportunitySelect')?.addEventListener('change', event => {
      if (state.generating || state.refiningAi || state.exportingPdf) return;
      const select = event.currentTarget || $('cvOpportunitySelect');
      const selected = [...(select?.children || [])].find(opt => opt.value === select.value);
      if (!selected || !selected.value) return;
      if (selected.dataset?.title && $('targetTitle') && !$('targetTitle').value.trim()) {
        $('targetTitle').value = selected.dataset.title.slice(0, 100);
      }
      if (selected.dataset?.description !== undefined && $('jobDescription')) {
        $('jobDescription').value = selected.dataset.description.slice(0, 20000);
        $('jobDescription').setCustomValidity?.('');
      }
    });
    $('generateCv').addEventListener('click', generate);
    $('refineCvAi')?.addEventListener('click', refineWithAi);
    $('useCurrentJob').addEventListener('click', fillSavedJob);
    $('jobDescription').addEventListener('input', () => {
      $('jobDescription').setCustomValidity?.('');
    });
    $('jobFile').addEventListener('change', async event => {
      if (state.generating || state.refiningAi || state.exportingPdf) return;
      const file = event.target.files?.[0];
      if (file) {
        $('jobDescription').value = (await file.text()).slice(0, 20000);
        $('jobDescription').setCustomValidity?.('');
      }
    });
    $('cvPreview')?.addEventListener('input', () => {
      state.editRevision++;
    });
    $('editCv').addEventListener('click', () => {
      if (!state.cv || state.generating || state.refiningAi || state.exportingPdf) return;
      setEditing(!state.editing);
    });
    $('printCv').addEventListener('click', downloadPdf);
    $('retryProfile')?.addEventListener('click', () => loadProfile({ focusOnFailure: true }));
    $('emptyRetryProfile')?.addEventListener('click', () => loadProfile({ focusOnFailure: true }));
    return loadProfile();
  }

  return { state, init, loadProfile, generate, refineWithAi, downloadPdf, fillSavedJob, syncControls, refreshOpportunitySelector };
}

if (typeof document !== 'undefined' && document.getElementById('generateCv') && !document.getElementById('studioShell')) {
  const controller = createCvController();
  controller.init();
}
