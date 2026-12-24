import { normalizeInterviewQuestion } from '/shared/interview-normalize.mjs';
import { nextLanguage, explicitSwitch } from '/shared/response-language.mjs';
import { extractQuestion, createQuestionGate, Endpointer, SEGMENT_DEFAULTS } from '/shared/question.mjs';
import { applyCodingTurn, endsCodingSession, LANGUAGE_LABEL } from '/shared/coding.mjs';
import { renderCoding } from '/coding-ui.mjs';
import { DEFAULT_MODE, MODE_LABEL, parseMeetingResponse, meetingWarnings } from '/shared/meeting.mjs';
import { findGlossary } from '/shared/glossary.mjs';
import { normalizeCapturedInterview, normalizeSpeechText, questionWindow, isFreshAudio, configureSpeechCorrections } from '/shared/speech.mjs';
import { configureTurnJoins } from '/shared/turns.mjs';
import { TranscriptionQueue, SegmentCapture } from '/shared/audio-queue.mjs';
import { LiveCaptionView } from '/shared/live-caption.mjs';
import { StreamingAsrClient } from '/shared/streaming-client.mjs';
import { encodeWavPcm16 } from '/shared/pcm-ring.mjs';
import { answerHistory, isGuardedRefusalAnswer } from '/shared/followup.mjs';
import { SpeechRouter, speechPolicy, computeSettleDelayMs, interviewSettleOptions, MEETING_SEGMENT_CONFIG, INTERVIEW_SEGMENT_CONFIG } from '/shared/speech-routing.mjs';
import { MeetingMemory } from '/shared/meeting-memory.mjs';
import { MeetingRequestQueue } from '/shared/meeting-auto.mjs';
import { parseProfilePackage } from '/profile-import.mjs';
import { openPip, pipSupported } from '/pip.mjs';
import { createCleanArchitectureDiagram, createCurrentArchitectureDiagram } from '/architecture-diagram.mjs?v=20261117-generic';
import { profileContextIsEmpty } from '/profile-reminder.mjs?v=20261028-profile-reminder';
import { captureTabAudio } from '/tab-capture.mjs';
import { bindResumeToJob, createResumeWorker } from '/settings-resume.mjs';
import { createOpportunityController } from '/opportunities.mjs';
import { createStudioWorkspaceController } from '/studio-views.mjs';
import { createCvController } from '/cv.js';
import { initStudyWorkspace } from '/study-controller.mjs';
import { createPlaybookController } from '/playbook.mjs';
import { isConversationAssistEnabled, setConversationAssistEnabled, selectConversationBridge } from '/shared/conversation-assist.mjs';
// Optional dataset-provided rules and diagrams; failures leave the generic defaults in place.
// Load asynchronously (no top-level await) so DOM listeners, hooks, and provider health initialize
// synchronously before document.readyState reaches "complete" even if /api/tuning is slow.
let runtimeTuning = {};
void (async () => {
  try {
    const r = await fetch('/api/tuning', { cache: 'no-store' });
    if (r.ok) {
      runtimeTuning = await r.json();
      configureSpeechCorrections(runtimeTuning.speech);
      configureTurnJoins(runtimeTuning.turnJoins);
    }
  } catch {}
})();

// Respostas deterministas que evitam inventar (sem história / sem experiência): não viram histórico nem recebem Aprofundar.
const GUARDED = new Set(['needs-story', 'no-experience', 'needs-context', 'needs-source']);
const $ = (id) => document.getElementById(id);
const emptyTranscript = $('transcript').querySelector('.empty').cloneNode(true);
const emptyAnswers = $('answers').querySelector('.welcome').cloneNode(true);
// gen = geração em andamento ({ abort, automatic }); a captura/transcrição nunca espera por ela.
const state = { session: null, transcript: [], answers: [], gen: null, gate: createQuestionGate(), settleTimer: null,
  coding: null,     // coding: sessão de código ativa (problema, esclarecimentos, solução atual) enviada a cada pedido
  mode: DEFAULT_MODE, routeEpoch: 0, streamingConfig: { enabled: false }, llmConfig: null, lastHealth: null, lastAnswerMeta: null };   // modo de uso: só orienta a próxima resposta; trocar NÃO encerra a sessão de código nem mexe em cards antigos
const studio = createStudioWorkspaceController({
  appState: state,
  onModuleChange: initializeModule,
  onExportSession: exportText,
  onClearSession: () => $('clearBtn').click(),
  onCopyText: async value => {
    try { await navigator.clipboard.writeText(value); message('Resposta copiada.'); }
    catch { message('Copie o texto manualmente.'); }
  },
  onLoadConfiguredProfile: loadConfiguredProfile,
  onTriggerProfileImport: () => $('profileFile').click(),
  getPipInstance: () => pip,
  onTogglePip: () => $('pipBtn').click(),
});
const book = createPlaybookController();
const cv = createCvController({
  profileStatusId: 'cvProfileStatus', profileStatusTitleId: 'cvProfileStatusTitle',
  profileStatusMessageId: 'cvProfileStatusMessage', updateDocumentTitle: false,
});
const initializedModules = new Set();
function initializeModule(id) {
  if (initializedModules.has(id)) return;
  initializedModules.add(id);
  if (id === 'playbook') void book.init();
  if (id === 'cv') void cv.init();
  if (id === 'study') void initStudyWorkspace({ prefix: 'study_' });
}
let assistEnabled = isConversationAssistEnabled();
let lastPhrase = '';
let assistTurn = 0;

function syncAssist() {
  for (const id of ['conversationAssistToggle', 'copilotAssistQuickToggle']) $(id).checked = assistEnabled;
  $('copilotAssistStatusBadge').textContent = assistEnabled ? 'Key Phrases ativo' : 'Key Phrases desativado';
  if (!assistEnabled) state.gen?.entry?.card?.querySelector('.assist-bridge')?.remove();
}

const MEETING_CONTEXT_TURNS = 8;   // falas recentes enviadas no modo Reunião (o servidor ainda limita tamanho e quantidade)
const MODE_PLACEHOLDER = {
  interview: 'Ex.: What are SOLID principles? / Why should we hire you?',
  meeting: 'Ex.: What do you think? / Any blockers on your side?',
  coding: 'Ex.: Implement a rate limiter in C#'
};
let toastTimer;
// A captura usa somente o áudio da aba compartilhada.
const METER_MS = 100;          // intervalo de medição de volume para detectar fim de fala
const METRICS_LIMIT = 50;
// Numeric-only stage timing ring buffer (never stores audio, transcripts, CV, playbook or secrets).
const perfMetrics = [];
if (typeof window !== 'undefined') {
  window.__interviewLabMetrics = perfMetrics;
  window.__interviewLabLlm = {
    snapshot() {
      return {
        config: state.llmConfig ? { ...state.llmConfig } : null,
        lastAnswerMeta: state.lastAnswerMeta ? { ...state.lastAnswerMeta } : null,
        pendingControlUpdates: providerControlPending,
        syncIssue: providerSyncIssue ? { kind: providerSyncIssue.kind, serverKnown: Boolean(providerSyncIssue.serverKnown) } : null,
      };
    },
  };
  window.__interviewLabStreaming = {
    snapshot() {
      const s = state.session;
      return {
        enabled: Boolean(state.streamingConfig?.enabled),
        engine: state.streamingConfig?.engine || null,
        active: Boolean(s?.active),
        asrMode: s?.asrMode || null,
        fallbackReason: s?.fallbackReason || null,
        fallbackRecoverable: s?.fallbackRecoverable ?? null,
        bridging: Boolean(s?.bridgeClient),
        transcriptCount: state.transcript.length,
        domWrites: s?.liveCaption?.domWrites ?? 0,
        revisions: s?.liveCaption?.stabilizer?.revisions ?? 0,
        stats: s?.streaming ? { ...s.streaming.stats } : (s?.lastStreamingStats ? { ...s.lastStreamingStats } : null),
      };
    },
  };
}
function recordMetric(entry) {
  perfMetrics.push(entry);
  if (perfMetrics.length > METRICS_LIMIT) perfMetrics.splice(0, perfMetrics.length - METRICS_LIMIT);
}
function message(text, ms = 5000) {
  clearTimeout(toastTimer);
  $('message').textContent = text;
  $('message').hidden = false;
  toastTimer = setTimeout(() => { $('message').hidden = true; }, ms);
}
function status(text, className = '') {
  $('liveIndicator').textContent = text;
  $('liveIndicator').className = `badge ${className}`;
}
function working(text) { $('working').textContent = text; }
const MAX_TRANSCRIPT_ITEMS = 400;
const MAX_ANSWER_ITEMS = 150;
function pruneTranscript() {
  if (state.transcript.length > MAX_TRANSCRIPT_ITEMS) {
    state.transcript.splice(0, state.transcript.length - MAX_TRANSCRIPT_ITEMS);
  }
  const container = $('transcript');
  if (!container) return;
  const lines = container.querySelectorAll('.line:not(.live-caption)');
  const excess = lines.length - MAX_TRANSCRIPT_ITEMS;
  for (let i = 0; i < excess; i++) lines[i].remove();
}
function pruneAnswers() {
  if (state.answers.length > MAX_ANSWER_ITEMS) {
    const removed = state.answers.splice(0, state.answers.length - MAX_ANSWER_ITEMS);
    for (const old of removed) {
      old.card?.remove();
      old.card = null;
    }
  }
  const container = $('answers');
  if (!container) return;
  const cards = container.querySelectorAll('.answer-card');
  // Cards are prepended (newest first), so prune oldest from the end.
  for (let i = cards.length - 1; i >= MAX_ANSWER_ITEMS; i--) cards[i].remove();
}
function addLine(text, { source = 'interviewer', cutAt = performance.now(), transcriptionMs, traceId, metrics, rawText } = {}) {
  const trimmed = text.trim();
  if (!trimmed) return;
  const renderStarted = performance.now();
  const entry = { at: new Date(Date.now() - (renderStarted - cutAt)).toLocaleTimeString('pt-BR'), text: trimmed, ...(rawText && rawText !== trimmed ? { rawText } : {}), source, cutAt, transcriptionMs, traceId, metrics: metrics ? { ...metrics } : {}, receivedAt: renderStarted };
  state.transcript.push(entry);
  const empty = $('transcript').querySelector('.empty');
  if (empty) empty.remove();
  const line = document.createElement('button');
  line.type = 'button';
  line.className = 'line'; line.title = 'Clique para usar esta fala como pergunta';
  const time = document.createElement('time'); time.textContent = `${entry.at} · ${source === 'candidate' ? 'Meu microfone' : 'Áudio da aba'}`;
  const body = document.createElement('span'); body.textContent = entry.text;
  line.append(time, body);
  line.addEventListener('click', () => { $('question').value = entry.text; $('question').focus(); });
  $('transcript').append(line);
  pruneTranscript();
  if (studio.getActiveModule() === 'history') studio.renderSessionHistory();
  $('transcript').scrollTop = $('transcript').scrollHeight;
  const displayedAt = performance.now();
  entry.receivedAt = displayedAt;
  entry.metrics.transcriptRenderMs = displayedAt - renderStarted;
  entry.metrics.speechToTranscriptMs = Number.isFinite(cutAt) ? displayedAt - cutAt : undefined;
  return entry;
}
async function api(url, options) {
  const res = await fetch(url, options);
  let json;
  try { json = await res.json(); } catch { throw new Error('Servidor retornou dados inesperados.'); }
  if (!res.ok) throw new Error(json.error || `Falha HTTP ${res.status}`);
  return json;
}
/** Valida o C# gerado só por compilação (o servidor nunca executa o código). Roda depois da exibição e não bloqueia nada. */
function showCheck(container, result, prefix = '') {
  const ok = result.status === 'ok', bad = result.status === 'error';
  const badge = document.createElement('span'); badge.className = `code-check ${ok ? 'ok' : bad ? 'bad' : 'skip'}`;
  badge.textContent = prefix + (ok ? '✓ Compiles' : bad ? `⚠ Compile issue: ${result.message}` : result.status === 'timeout' ? `⚠ ${result.message}` : result.message);
  const shown = [badge];
  if (result.warnings?.length) {
    const note = document.createElement('span'); note.className = 'code-check warn'; note.textContent = `⚠ ${result.warnings.join(' · ')}`;
    shown.push(note);
  }
  container.append(...shown);
  return shown;
}
/** Devolve { result, shown } (shown = elementos exibidos, para trocar depois de uma correção) ou null se a checagem falhou. */
async function checkCompilation(container, code, question, complexity, explanation = '') {
  const pending = document.createElement('span'); pending.className = 'code-check pending'; pending.textContent = 'Checking compilation…';
  container.append(pending);
  try {
    const res = await fetch('/api/validate-code', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code, language: 'csharp', question, complexity, explanation }) });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const result = await res.json();
    pending.remove();
    return { result, shown: showCheck(container, result) };
  } catch { pending.className = 'code-check skip'; pending.textContent = 'Compilation not checked'; return null; }
}
function updateCodingBar() {
  const session = state.coding;
  $('codingBar').hidden = !session || state.mode === 'meeting';
  if (session) $('codingBarText').textContent = `💻 Coding session · ${LANGUAGE_LABEL[session.language]} · ${session.turns} turn${session.turns > 1 ? 's' : ''}`;
}
function endCodingSession(reason) {
  if (!state.coding) return;
  state.coding = null; updateCodingBar();
  if (reason) message(reason);
}
const sectionLabel = label => Object.assign(document.createElement('p'), { className: 'sec-label', textContent: label });
function setMode(mode) {
  if (!MODE_PLACEHOLDER[mode]) return;
  clearTimeout(state.settleTimer);
  state.routeEpoch++;
  state.session?.router.reset();
  state.session?.liveCaption?.discardLive();
  state.session?.meetingRequests.clear();
  state.session?.meetingMemory.clear();
  state.session?.meetingGate.clear();
  state.mode = mode;
  updateCodingBar();
  if (mode === 'meeting' && state.gen && state.gen.mode !== 'meeting') state.gen.abort.abort();
  try { localStorage.setItem('interviewLab.mode', mode); } catch {}
  $('startBtn').textContent = `▶ Iniciar captura · ${MODE_LABEL[mode]}`;
  for (const channel of state.session?.channels || []) {
    channel.endpointer.cfg = { ...SEGMENT_DEFAULTS, ...(mode === 'meeting' ? MEETING_SEGMENT_CONFIG : INTERVIEW_SEGMENT_CONFIG) };
    if (channel.recorder?.state === 'recording') state.session.capture.finishSegment(channel.recorder, true, performance.now(), channel);
  }
  document.querySelectorAll('#modeBar button').forEach(b => b.setAttribute('aria-pressed', String(b.dataset.mode === mode)));
  $('question').placeholder = MODE_PLACEHOLDER[mode];
  const label = $('askForm').querySelector('label');
  if (label) label.textContent = mode === 'meeting' ? 'Fala ou pedido da reunião' : 'Pergunta para praticar';
  renderCopilotWelcome();
  if (!state.gen) working(mode === 'meeting' ? 'Aguardando pergunta ou pedido' : 'Aguardando pergunta');
}

function renderCopilotWelcome() {
  const welcome = $('answers')?.querySelector('.welcome');
  if (!welcome) return;
  const h2 = welcome.querySelector('h2');
  const p = welcome.querySelector('p');
  if (!h2 || !p) return;
  if (state.mode === 'meeting') {
    h2.textContent = 'Participe da conversa';
    p.textContent = 'Perguntas e pedidos de ação geram sugestões com base nas falas recentes. Os outros trechos ficam como contexto.';
    return;
  }
  const activeOpp = typeof opportunityController !== 'undefined' ? opportunityController.getActiveOpportunity() : null;
  const manualOverride = typeof opportunityController !== 'undefined' ? opportunityController.isManualJobModified() : false;
  if (preparationApplied) {
    h2.textContent = 'Digite uma pergunta para praticar';
    p.textContent = activeOpp && !manualOverride
      ? `Preparação ativa para ${activeOpp.company}. Envie uma pergunta abaixo ou inicie a captura de áudio.`
      : 'Preparação aplicada nesta sessão. Envie uma pergunta abaixo ou inicie a captura de áudio.';
  } else {
    h2.textContent = 'Treine sua próxima resposta';
    p.textContent = 'Configure seu perfil e a vaga em Ajustes para personalizar as sugestões, ou digite uma pergunta abaixo.';
  }
}
document.querySelectorAll('#modeBar button').forEach(b => b.addEventListener('click', () => setMode(b.dataset.mode)));

/** Seção recolhível dentro do card (sem nova área de rolagem): botão no rodapé + bloco logo abaixo da resposta. */
function addSection(after, actions, label) {
  const block = document.createElement('div'); block.className = 'sec-block'; block.hidden = true;
  const title = Object.assign(document.createElement('p'), { className: 'sec-label', textContent: label.toUpperCase() });
  const body = document.createElement('div'); body.className = 'sec-text';
  block.append(title, body); after.after(block);
  const button = document.createElement('button'); button.type = 'button'; button.textContent = label; button.setAttribute('aria-expanded', 'false');
  actions.append(button);
  const toggle = () => { block.hidden = !block.hidden; button.setAttribute('aria-expanded', String(!block.hidden)); return !block.hidden; };
  return { block, body, button, toggle };
}

/**
 * [Aprofundar]: perguntas complementares prováveis, cada uma expansível com a resposta pronta para falar.
 * Gera sob demanda (1 chamada, só quando clicado); só uma resposta fica aberta por vez; cada uma tem seu [Copiar].
 */
function addDeepen({ after, actions, entry, question, mode, onReady }) {
  const deep = addSection(after, actions, 'Aprofundar');
  let loading = false;
  const render = ({ items = [], unavailable = '' }) => {
    if (!items.length) { deep.body.replaceChildren(Object.assign(document.createElement('div'), { className: 'sec-text muted', textContent: unavailable || 'Sem complementos para esta resposta.' })); return; }
    const rows = items.map(({ label, text }) => {
      const row = document.createElement('div'); row.className = 'deep-item';
      const head = document.createElement('button'); head.type = 'button'; head.className = 'deep-q'; head.textContent = label; head.setAttribute('aria-expanded', 'false');
      const answer = document.createElement('div'); answer.className = 'deep-a'; answer.hidden = true;
      const spoken = Object.assign(document.createElement('div'), { className: 'sec-text', textContent: text });
      const copyOne = document.createElement('button'); copyOne.type = 'button'; copyOne.className = 'deep-copy'; copyOne.textContent = 'Copiar resposta';
      copyOne.addEventListener('click', async () => {
        try { await navigator.clipboard.writeText(text); message('Resposta copiada.'); } catch { message('Não foi possível copiar. Selecione o texto manualmente.'); }
      });
      answer.append(spoken, copyOne); row.append(head, answer);
      head.addEventListener('click', () => {
        const open = answer.hidden;
        for (const other of rows) { other.querySelector('.deep-a').hidden = true; other.querySelector('.deep-q').setAttribute('aria-expanded', 'false'); }
        answer.hidden = !open; head.setAttribute('aria-expanded', String(open));
      });
      return row;
    });
    deep.body.replaceChildren(...rows);
  };
  deep.button.addEventListener('click', async () => {
    if (entry.preparation !== preparationRevision) { message('A preparação mudou. Gere uma nova resposta antes de aprofundar.'); return; }
    if (deep.block.hidden && state.gen && !entry.deeper) { message('Aguarde a resposta atual terminar para aprofundar.'); return; }
    if (!deep.toggle() || entry.deeper || loading) return;
    loading = true; deep.body.textContent = 'Gerando…';
    try {
      const deepenHeaders = { 'content-type': 'application/json' };
      const binding = currentProfileBinding();
      if (binding) deepenHeaders['x-interviewlab-profile-binding'] = binding;
      const res = await api('/api/deepen', { method: 'POST', headers: deepenHeaders, body: JSON.stringify({
        question, answer: entry.copyText || entry.answer, mode, intent: entry.intent, verified: entry.verified === true,
        resume: $('resume').value, job: $('job').value, playbook: activePlaybook(), meetingContext: entry.meetingContext }) });
      if (entry.preparation !== preparationRevision) { deep.body.textContent = 'Interrompida: preparação alterada.'; return; }
      entry.deeper = (res.items || []).map(item => `${item.label} ${item.text}`).join('\n');
      render(res); onReady?.();
    } catch (error) { deep.body.textContent = `Falha: ${error.message}`; }
    finally { loading = false; }
  });
  return deep;
}

/** Modo Entrevista: [Aprofundar] + [Glossário] (local, sem modelo; também explica os termos dos complementos). */
function addInterviewExtras({ text, actions, entry, question }) {
  let gloss = null;
  const refreshGlossary = () => {
    const terms = findGlossary(`${entry.answer}
${entry.deeper || ''}`);
    gloss.body.replaceChildren(...(terms.length ? terms.map(({ term, pt }) => {
      const line = document.createElement('button');
  line.type = 'button'; line.className = 'gloss-item';
      line.append(Object.assign(document.createElement('b'), { textContent: term }), ` — ${pt}`);
      return line;
    }) : [Object.assign(document.createElement('div'), { className: 'sec-text muted', textContent: 'Nenhum termo técnico que precise de explicação.' })]));
  };
  const deep = addDeepen({ after: text, actions, entry, question, mode: 'interview', onReady: () => { if (!gloss.block.hidden) refreshGlossary(); } });
  gloss = addSection(deep.block, actions, 'Glossário');
  gloss.button.addEventListener('click', () => { if (gloss.toggle()) refreshGlossary(); });
}

// Dataset-provided design diagrams are matched to a reply by the intent they declare.
function addDesignDiagram({ text, actions }, intent) {
  const spec = Object.values(runtimeTuning.diagrams || {}).find(item => item?.intent && item.intent === intent);
  if (!spec) return;
  const section = addSection(text, actions, 'Desenho');
  const intro = document.createElement('p');
  intro.className = 'design-intro';
  intro.textContent = spec.intro || '';
  section.body.append(intro, createCurrentArchitectureDiagram(spec));
  section.button.addEventListener('click', section.toggle);
  section.toggle();
}

function addCleanArchitecture({ text, actions, current = false }) {
  const section = addSection(text, actions, 'Desenho');
  const intro = document.createElement('p');
  intro.className = 'design-intro';
  intro.textContent = current
    ? 'Comece pelo fluxo principal e seja preciso sobre a autoria: é uma arquitetura existente na qual você implementa mudanças. Explique UI, API, serviços, persistência e processamento assíncrono.'
    : 'Explique primeiro a regra de dependência: Presentation chama Application, Application coordena o Domain e Infrastructure implementa os detalhes externos. O Domain não conhece banco, HTTP ou Angular.';
  section.body.append(intro, current ? createCurrentArchitectureDiagram() : createCleanArchitectureDiagram());
  section.button.addEventListener('click', section.toggle);
  section.toggle();
}

/** Modo Reunião: WHAT TO SAY (já no card) + FOLLOW-UP QUESTION (só se existir) + [Contexto] (ponto-chave curto). */
function createMeetingView({ text, actions, context }) {
  const followBlock = document.createElement('div'); followBlock.className = 'sec-block'; followBlock.hidden = true;
  const followText = document.createElement('div'); followText.className = 'sec-text';
  followBlock.append(Object.assign(document.createElement('p'), { className: 'sec-label', textContent: 'FOLLOW-UP QUESTION' }), followText);
  const warn = document.createElement('div'); warn.className = 'sec-text muted'; warn.hidden = true;
  text.after(followBlock); followBlock.after(warn);
  let key = null;
  return {
    anchor: warn,
    update(raw, { final = false } = {}) {
      const parsed = parseMeetingResponse(raw, { context });
      text.textContent = parsed.say;
      followBlock.hidden = !parsed.followUp; followText.textContent = parsed.followUp;
      if (final) {
        const warnings = meetingWarnings(parsed, context);
        warn.hidden = !warnings.length; warn.textContent = warnings.map(w => `⚠ ${w}`).join(' ');
        if (parsed.keyPoint && !key) { key = addSection(warn, actions, 'Contexto'); key.body.textContent = parsed.keyPoint; }
      }
      return parsed;
    }
  };
}

// Geração da resposta. Roda em paralelo à captura/transcrição: quem chama NÃO deve dar await em automatic=true.
// Em entrevista, uma pergunta automática nova substitui a anterior. Reunião mantém a geração e um pedido recente em espera.
let interviewLanguage = {};
function answerLanguage(q) {
  return nextLanguage(q, interviewLanguage, $('language').value);
}
async function ask(question, automatic = false, { cutAt = null, turnId = null, contextSnapshot = null, transcriptionMs, groupingMs, traceId = null, stageMetrics = null } = {}) {
  const spoken = normalizeSpeechText(question);
  const q = state.mode === 'interview' ? normalizeInterviewQuestion(spoken) : spoken;
  if (!q) { if (!automatic) message('Digite uma pergunta primeiro.'); return; }
  if (isCloudOperationBlockedBySync()) {
    const blockMsg = 'Revogação ou sincronização de nuvem não confirmada pelo servidor. Reconcilie ou tente novamente nos Ajustes antes de gerar novas respostas.';
    if (!automatic) message(blockMsg, 7500);
    working('Revogação de nuvem não confirmada');
    return;
  }
  if (automatic && state.mode === 'meeting' && state.gen) {
    const session = state.session;
    if (session?.active) {
      session.meetingRequests.offer({ question: q, options: { cutAt, turnId, traceId, transcriptionMs, groupingMs, stageMetrics,
        contextSnapshot: contextSnapshot || session.meetingMemory.context() } }, performance.now());
      working('Sugestão em andamento · próxima fala aguardando');
    }
    return;
  }
  let pendingTurn = state.gen?.entry;
  if (automatic && turnId) {
    const replacement = pendingTurn?.turnId === turnId ? pendingTurn : state.answers.findLast(a => a.turnId === turnId);
    if (replacement) {
      replacement.card?.remove();
      state.answers = state.answers.filter(a => a !== replacement);
      if (pendingTurn === replacement) pendingTurn = null;
    }
  }
  if (state.gen) {
    if (!automatic) { message('Aguarde a resposta atual antes de enviar outra.'); return; }
    state.gen.abort.abort();
  }
  const generation = { abort: new AbortController(), automatic, mode: state.mode };
  state.gen = generation;
  const mode = state.mode;   // fixado no envio: trocar o seletor depois não muda como ESTA resposta é gerada e exibida
  // Continuidade: os dois últimos turnos de perguntas e respostas (não de código) para entender "Give me an example."
  const job = $('job').value;
  const activeCompany = opportunityController.isManualJobModified() ? '' : opportunityController.getActiveOpportunity()?.company || '';
  const preparation = preparationRevision;
  const history = mode === 'meeting' ? [] : answerHistory(
    state.answers.filter(answer => answer.preparation === preparation), pendingTurn?.preparation === preparation ? pendingTurn : null
  );
  const meetingContext = mode === 'meeting' ? (contextSnapshot || state.session?.meetingMemory.context() || state.transcript.slice(-MEETING_CONTEXT_TURNS).map(x => x.text)) : [];
  const meetingTerms = mode === 'meeting' ? $('meetingTerms').value.slice(0, 400) : '';
  $('askBtn').disabled = true;
  if ($('cancelAskBtn')) $('cancelAskBtn').hidden = false;
  working('Gerando resposta...');
  if (mode === 'interview') {
    interviewLanguage = answerLanguage(q);
    if (interviewLanguage.language === 'pt' && state.session?.asrMode === 'streaming')
      activateWhisperFallback(state.session, 'unsupported_language', { recoverable: true });
  }
  const language = mode === 'interview' ? interviewLanguage.language : $('language').value;
  state.gate.accept(q, Date.now(), language); // perguntas manuais também entram na memória de "já respondida"
  if (mode !== 'meeting' && state.coding && endsCodingSession(q)) endCodingSession('Coding session ended (non-technical question).');

  const entry = { automatic, question: q, answer: '', kind: mode === 'interview' ? 'qa' : 'other', turnId, preparation, at: new Date().toLocaleTimeString('pt-BR') };
  generation.entry = entry;
  $('answers').querySelector('.welcome')?.remove();
  const card = document.createElement('article'); entry.card = card; card.className = 'answer-card';
  const title = document.createElement('p'); title.className = 'answer-question'; title.textContent = `${mode === 'meeting' ? 'FALA' : 'PERGUNTA'} · ${q}`;
  const text = document.createElement('div'); text.className = 'answer-text'; text.textContent = 'Pensando...';
  const footer = document.createElement('div'); footer.className = 'answer-footer';
  const actions = document.createElement('div'); actions.className = 'actions';
  const meta = document.createElement('span'); meta.textContent = `${entry.at} · ${automatic ? 'Automático' : 'Manual'}`;
  const copy = document.createElement('button'); copy.type = 'button'; copy.textContent = 'Copiar resposta'; copy.disabled = true;
  copy.addEventListener('click', async () => {
    try { await navigator.clipboard.writeText(entry.copyText ?? entry.answer); message('Resposta copiada.'); }
    catch { message('Não foi possível copiar. Selecione o texto manualmente.'); }
  });
  actions.append(copy); footer.append(meta, actions); card.append(title, text, footer); $('answers').prepend(card);

  const bridge = selectConversationBridge(q, { mode, enabled: assistEnabled && language === 'en', previousPhrase: lastPhrase, turnIndex: assistTurn++ });
  const opener = bridge ? document.createElement('aside') : null;
  if (opener) {
    lastPhrase = bridge.phrase;
    opener.className = 'assist-bridge';
    opener.lang = 'en';
    const label = document.createElement('strong');
    label.className = 'assist-bridge-head';
    label.textContent = bridge.label;
    const phrase = document.createElement('p');
    phrase.className = 'assist-bridge-phrase';
    phrase.textContent = bridge.phrase;
    opener.append(label, phrase);
    title.after(opener);
    generation.abort.signal.addEventListener('abort', () => opener.remove(), { once: true });
  }

  const started = performance.now();
  let firstTokenAt = null;
  let info = null;
  let responseStats;
  let renderMs = 0;
  let unverified = [];
  try {
    if (hasPendingPrivacyDowngrade()) {
      working('Aguardando confirmação da revogação de nuvem...');
      while (hasPendingPrivacyDowngrade()) {
        await providerControlQueue;
        if (generation.abort.signal.aborted || preparation !== preparationRevision) {
          throw new Error('Geração cancelada durante revogação de nuvem.');
        }
      }
      if (isCloudOperationBlockedBySync()) {
        throw new Error('Revogação ou sincronização de nuvem não confirmada pelo servidor. Reconcilie ou tente novamente nos Ajustes antes de gerar novas respostas.');
      }
      working('Gerando resposta...');
    }
    const headers = { 'content-type': 'application/json' };
    if (traceId) headers['x-trace-id'] = traceId;
    const binding = currentProfileBinding();
    if (binding) headers['x-interviewlab-profile-binding'] = binding;
    const res = await fetch('/api/answer-stream', {
      method: 'POST', headers, signal: generation.abort.signal,
      body: JSON.stringify({ question: q, activeCompany, speechAgeMs: cutAt == null ? null : performance.now() - cutAt, resume: $('resume').value, job, playbook: activePlaybook(),
        style: $('style').value, language, sessionLanguage: mode === 'interview' ? interviewLanguage.locked : undefined,
        codingLanguage: $('codingLanguage').value, codingSession: mode === 'meeting' ? null : state.coding, mode, meetingContext, meetingTerms, history,
        ...(traceId ? { traceId } : {}) })
    });
    if (!res.ok) {
      let detail = `Falha HTTP ${res.status}`;
      try { detail = (await res.json()).error || detail; } catch {}
      throw new Error(detail);
    }
    if (!res.body) throw new Error('O navegador não disponibilizou streaming da resposta.');
    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';
    let codingParsed = null;
    let meetingView = null;
    entry.answer = '';
    text.textContent = '';
    while (true) {
      const { value, done } = await reader.read();
      if (generation.abort.signal.aborted || preparation !== preparationRevision) throw new Error('Preparação alterada.');
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      let end;
      while ((end = buffer.indexOf('\n')) >= 0) {
        const line = buffer.slice(0, end).trim(); buffer = buffer.slice(end + 1);
        if (!line) continue;
        const item = JSON.parse(line);
        if (item.error) throw new Error(item.error);
        if (item.reset) { entry.answer = ''; text.textContent = ''; firstTokenAt = null; }
        if (item.done && Array.isArray(item.unverified)) unverified = item.unverified;
        if (item.done && item.guarded && info) info.guarded = true;
        if (item.done && item.truncated && info) info.truncated = true;
        if (item.done && item.incomplete && info) info.incomplete = true;
        if (item.done && item.finishReason && info) info.finishReason = item.finishReason;
        if (item.done) responseStats = item.stats;
        if (item.meta) {
          info = item.meta;
          if (mode === 'interview' && info.normalizedQuestion && !info.followUp) {
            title.textContent = 'PERGUNTA · ' + info.normalizedQuestion;
          }
          if (['prepared', 'coding-prepared'].includes(info.source) || GUARDED.has(info.source)) opener?.remove();
          entry.intent = info.intent;
          entry.storyId = info.storyId || '';
          entry.kind = info.coding || info.meeting ? 'other' : GUARDED.has(info.source) ? 'guarded' : 'qa';
          if (info.coding) {
            generation.coding = true;
            card.classList.add('coding-card');
            title.className = 'coding-head';
            title.replaceChildren(Object.assign(document.createElement('span'), { className: 'tag', textContent: `💻 CODING MODE · ${info.languageLabel}` }),
              Object.assign(document.createElement('span'), { textContent: q }));
            text.className = 'coding-body'; text.textContent = '';
            working(info.source === 'coding-prepared' ? 'Coding · padrão pronto' : `Coding · ${info.languageLabel} · contexto ~${info.contextTokens} tokens`);
          } else if (info.meeting) {
            meetingView = createMeetingView({ text, actions, context: meetingContext });
            text.textContent = 'Preparando e conferindo a sugestão…';
            title.after(sectionLabel('WHAT TO SAY'));
            working('Reunião · gerando sugestão');
          } else {
            if (mode === 'interview') title.after(sectionLabel(GUARDED.has(info.source) && !(info.source === 'no-experience' && info.confirmed) ? 'FALTA CONFIRMAR NO PLAYBOOK' : 'WHAT TO SAY'));
            working(info.source === 'prepared' ? 'Resposta pronta' : `Gerando · contexto ~${item.meta.contextTokens} tokens`);
          }
        }
        if (item.text) {
          if (firstTokenAt === null) { firstTokenAt = performance.now(); opener?.remove(); }
          const renderStarted = performance.now();
          entry.answer += item.text;
          if (info?.coding) codingParsed = renderCoding(text, entry.answer, info.language);
          else if (meetingView) meetingView.update(entry.answer);
          else text.textContent = entry.answer;
          renderMs += performance.now() - renderStarted;
        }
      }
    }
    if (generation.abort.signal.aborted) throw new Error('Geração substituída por um bloco atualizado.');
    entry.answer = entry.answer.trim();
    if (!entry.answer) throw new Error('O modelo não retornou uma resposta.');
    if (info?.verificationNote) text.after(Object.assign(document.createElement('p'), { className: 'unverified', textContent: `⚠ ${info.verificationNote}` }));
    if (unverified.length && !info?.guarded) text.after(Object.assign(document.createElement('p'), { className: 'unverified', textContent: `⚠ Não achei no seu CV/Playbook: ${unverified.join(', ')}. Confirme antes de falar.` }));
    if (info?.truncated || info?.incomplete) text.after(Object.assign(document.createElement('p'), { className: 'unverified', textContent: '⚠ Resposta incompleta (limite de tokens atingido). Peça para continuar ou revise antes de falar.' }));
    const refusalTurn = GUARDED.has(info?.source) || (info?.guarded && isGuardedRefusalAnswer(entry.answer));
    entry.kind = info?.coding || info?.meeting ? 'other' : refusalTurn ? 'guarded' : 'qa';   // respostas válidas viram histórico; recusas/guardas não contaminam follow-ups
    state.answers.push(entry); pruneAnswers(); copy.disabled = false;
    entry.intent = info?.intent; entry.storyId = info?.storyId || entry.storyId || ''; entry.verified = info?.source === 'prepared'; entry.meetingContext = meetingContext;
    if (meetingView) {
      entry.copyText = meetingView.update(entry.answer, { final: true }).say || entry.answer;
      addDeepen({ after: meetingView.anchor, actions, entry, question: q, mode: 'meeting' });
    }
    else if (!info?.coding && mode === 'interview' && !GUARDED.has(info?.source) && info?.allowDeepen !== false) {
      addInterviewExtras({ text, actions, entry, question: q });
      if (info?.intent) addDesignDiagram({ text, actions }, info.intent);
      if (['clean_architecture', 'clean_architecture_layers', 'application_vs_domain_layer', 'domain_driven_design'].includes(info?.intent)) addCleanArchitecture({ text, actions });
      if (['clean_architecture_applied', 'current_architecture', 'current_layered_architecture', 'current_ddd_layers'].includes(info?.intent)) addCleanArchitecture({ text, actions, current: true });
    }
    if (info?.coding) {
      codingParsed = renderCoding(text, entry.answer, info.language, { final: true });
      const copyText = async (value, done) => {
        try { await navigator.clipboard.writeText(value); message(done); } catch { message('Could not copy. Select the text manually.'); }
      };
      copy.textContent = 'Copy code'; copy.disabled = !codingParsed.hasCode;
      copy.onclick = () => copyText(codingParsed.code, 'Code copied.');
      const copyExplanation = document.createElement('button'); copyExplanation.type = 'button'; copyExplanation.textContent = 'Copy explanation';
      copyExplanation.disabled = !codingParsed.explanation;
      copyExplanation.addEventListener('click', () => copyText(codingParsed.explanation, 'Explanation copied.'));
      actions.append(copyExplanation);
      // A sessão passa a valer só quando a resposta chega inteira: pedido novo recomeça, continuação acumula.
      state.coding = applyCodingTurn(state.coding, { question: q, kind: info.kind, language: info.language, parsed: codingParsed });
      updateCodingBar();
      // Gerar → checar → no máximo UMA correção automática. Roda depois da exibição; só troca a resposta se ela melhorar.
      const turns = state.coding.turns;
      // Estados distintos: compilar não prova que a lógica está certa, e "não verificado" não é "sem problemas".
      const verdict = (result, fixed) => {
        const label = result.status === 'error' ? 'Erro de compilação' : result.status === 'ok' ? (result.warnings?.length ? 'Compila · com avisos' : 'Compila · sem avisos')
          : result.warnings?.length ? 'Compilação não verificada · com avisos' : 'Compilação não verificada';
        return `${fixed ? 'Corrigida · ' : ''}${label}`;
      };
      const repair = async checked => {
        const { result } = checked;
        working(verdict(result));
        const problems = [...(result.status === 'error' ? [`Compile error: ${result.message}`] : []), ...(result.warnings || [])];
        if (!problems.length) return;
        working('Revisando o código…');
        let fix = null;
        try {
          const res = await fetch('/api/repair-code', { method: 'POST', headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ question: q, answer: entry.answer, problems, language: 'csharp' }) });
          fix = res.ok ? await res.json() : null;
        } catch {}
        if (fix?.improved && state.coding?.turns === turns) {
          entry.answer = fix.answer.trim();
          codingParsed = renderCoding(text, entry.answer, info.language, { final: true });
          copy.disabled = !codingParsed.hasCode; copyExplanation.disabled = !codingParsed.explanation;
          state.coding = { ...state.coding, solution: codingParsed.code.slice(0, 6000) };
          checked.shown.forEach(el => el.remove());
          showCheck(actions, fix, 'Auto-fixed · ');
          working(verdict(fix, true));
          return;
        }
        const note = document.createElement('span'); note.className = 'code-check skip'; note.textContent = 'Auto-fix tried — no improvement, original kept';
        actions.append(note);
        working(verdict(result));
      };
      if (info.language === 'csharp' && info.source === 'coding' && codingParsed.hasCode && !codingParsed.unchanged)
        checkCompilation(actions, codingParsed.code, q, codingParsed.sections.find(s => s.title === 'COMPLEXITY')?.body || '', codingParsed.explanation)
          .then(checked => checked && !state.gen && repair(checked));
    }
    const seconds = ms => (ms / 1000).toFixed(1);
    // Origem da resposta: "Prepared · 3 ms" (banco local, sem IA), "Prepared + AI · 2.1 s" (adaptada) ou "AI · 3.8 s".
    const prepared = info?.deterministic || info?.source === 'prepared' || info?.source === 'coding-prepared' || GUARDED.has(info?.source);
    const providerLabel = info?.provider === 'groq'
      ? `Groq · ${info.model || 'nuvem'}`
      : info?.provider
      ? `${info.provider === 'ollama' ? 'Ollama local' : info.provider} · ${info.model || ''}`.replace(/\s*·\s*$/, '')
      : '';
    const source = prepared
      ? `${info.deterministic ? 'Sugestão direta · sem IA' : info.coding ? 'Prepared · no AI' : info.source === 'needs-story' ? 'Roteiro · sem IA' : info.source === 'no-experience' ? 'Resposta honesta · sem IA' : info.source === 'needs-context' ? 'Pedir contexto · sem IA' : info.source === 'needs-source' ? 'Fato a confirmar · sem IA' : 'Prepared'} · ${Math.max(1, Math.round(info.latencyMs ?? performance.now() - started))} ms`
      : `${info?.coding ? `Coding AI${info.fallback ? ' fallback' : ''}${providerLabel ? ` (${providerLabel})` : info.model ? ` · ${info.model}` : ''}` : info?.source === 'prepared+ai' ? `Prepared + AI${providerLabel ? ` (${providerLabel})` : ''}` : `AI${providerLabel ? ` (${providerLabel})` : ''}`} · ${seconds((firstTokenAt ?? performance.now()) - started)} s`;
    const strip = document.createElement('div');
    strip.className = 'answer-provider-strip';
    const origin = document.createElement('span');
    origin.className = 'badge ' + (GUARDED.has(info?.source) ? 'error' : prepared ? 'online' : 'accent');
    origin.textContent = source;
    strip.append(origin);
    title.after(strip);
    const parts = [entry.at, automatic ? 'Automático' : 'Manual', source];
    if (cutAt != null) parts.push('fim da fala até conclusão ' + seconds(performance.now() - cutAt) + 's');
    if (!prepared && info?.cvTokens != null) parts.push('CV ~' + info.cvTokens + ' tok' + (info.cvSections?.length ? ' (' + info.cvSections.join(', ') + ')' : ''));
    if (!prepared) parts.push(`completa ${seconds(performance.now() - started)}s`);
    if (!prepared && info?.fallback && typeof info.fallback === 'object' && info.fallback.from) {
      parts.push(`⚠ fallback ${info.fallback.from} → ${info.fallback.to} (${info.fallback.reason})`);
    }
    if (!prepared && info?.privacyBlockedCloud) {
      parts.push('⌂ local (privacidade)');
    } else if (!prepared && info?.llmMode && info.llmMode !== 'local' && info?.routingReason === 'security_gate_blocked') {
      parts.push('🔒 local (gate V1-RF-026)');
    } else if (!prepared && info?.provider === 'groq' && info?.routingReason === 'cloud_selected') {
      parts.push('☁ nuvem elegível');
    }
    if (info?.guarded && mode === 'interview') parts.push('resposta filtrada pela validação local');
    if (info?.fallback?.cause) parts.push('causa: ' + info.fallback.cause);
    if (!prepared && info?.truncated) {
      parts.push('⚠ resposta truncada (limite de tokens)');
    }
    if (!prepared && Number.isFinite(responseStats?.estimatedCostUsd) && responseStats.estimatedCostUsd > 0) {
      parts.push(`est. $${responseStats.estimatedCostUsd.toFixed(5)}`);
    }
    // Latência que você sente: do fim da fala do entrevistador até a primeira palavra (inclui o Whisper).
    if (cutAt !== null && firstTokenAt !== null) parts.push(`desde o fim da fala ${seconds(firstTokenAt - cutAt)}s`);
    if (automatic && Number.isFinite(stageMetrics?.speechToTranscriptMs)) {
      parts.push('transcrição ' + seconds(stageMetrics.speechToTranscriptMs) + 's');
      if (Number.isFinite(groupingMs)) parts.push('agrupamento ' + seconds(groupingMs) + 's');
    }
    if (info?.coding) parts.push(`${info.kind}${info.intent ? ` · ${info.intent}` : ''} · ${info.languageLabel}`);
    else if (info?.meeting) parts.push(`Reunião · ${info.contextLines ?? 0} falas de contexto${info.guarded ? ' · progresso não confirmado removido' : ''}`);
    else if (info?.source === 'needs-story') parts.push('sem história verificada');
    else if (info?.source === 'no-experience') parts.push(info.confirmed ? 'ausência de experiência confirmada' : 'sem essa experiência no CV/Playbook');
    else if (info?.source === 'needs-context') parts.push('continuação sem assunto anterior');
    else if (info?.source === 'needs-source') parts.push('informação ausente do playbook');
    else if (info) {
      if (info.source === 'prepared') {
        const preparedLabel = info.evidenceSections?.length && !info.guideTopic
          ? info.evidenceSections.join(', ')
          : info.guideTopic
            ? `Roteiro de triagem · ${info.guideTopic}`
            : info.intent === 'language_switch'
              ? 'troca de idioma'
              : Number.isFinite(info.confidence)
                ? `${info.intent} · ${Math.round(info.confidence * 100)}%`
                : String(info.intent || 'prepared');
        parts.push(preparedLabel);
      } else if (info.followUp) {
        const histTag = info.followUpTokens > 0 ? `hist ~${info.followUpTokens} tok · ` : '';
        parts.push(`${info.intent} · follow-up · ${histTag}contexto ~${info.contextTokens} tok`);
      } else if (info.source === 'prepared+ai' && info.preparedTokens > 0) {
        parts.push(`${info.intent} · ref ~${info.preparedTokens} tok · contexto ~${info.contextTokens} tok`);
      } else {
        parts.push(`${info.intent} · contexto ~${info.contextTokens} tok`);
      }
    }
    meta.textContent = parts.join(' · ');
    state.lastAnswerMeta = info ? {
      source: info.source,
      provider: info.provider || null,
      model: info.model || null,
      cvTokens: info.cvTokens ?? null, contextTokens: info.contextTokens ?? null,
      llmMode: info.llmMode || null,
      routingReason: info.routingReason || null,
      fallback: info.fallback || null,
      privacyBlockedCloud: Boolean(info.privacyBlockedCloud),
      finishReason: info.finishReason || null,
      truncated: Boolean(info.truncated),
      incomplete: Boolean(info.incomplete || info.truncated),
      estimatedCostUsd: responseStats?.estimatedCostUsd ?? null,
    } : null;
    if (info?.provider === 'groq' || info?.fallback?.from === 'groq') {
      const fetchSeq = providerControlSeq;
      api('/api/llm/config').then(c => {
        if (fetchSeq === providerControlSeq && providerControlPending === 0 && !providerSyncIssue) renderProviderStatus(null, c);
      }).catch(() => {});
    }
    const finishedAt = performance.now();
    const timing = {
      ...(stageMetrics || {}),
      ...(traceId ? { traceId } : {}),
      firstContentMs: firstTokenAt === null ? undefined : firstTokenAt - started,
      speechToContentMs: cutAt === null || firstTokenAt === null ? undefined : firstTokenAt - cutAt,
      speechToFinalMs: cutAt === null ? undefined : finishedAt - cutAt,
      transcriptionMs, groupingMs, ...info?.timing, promptMs: responseStats?.promptMs,
      inferenceMs: responseStats?.evalMs, renderMs, totalMs: finishedAt - started
    };
    Object.assign(entry, { metaText: meta.textContent, source: info?.source, provider: info?.provider,
      incomplete: info?.incomplete, truncated: info?.truncated, firstContentMs: timing.firstContentMs, totalMs: timing.totalMs });
    refreshTurnSummary();
    meta.dataset.timing = JSON.stringify(timing);
    recordMetric({ kind: 'answer', mode, automatic, source: info?.source, ...timing });
    const timingLabels = {
      speechDurationMs: 'Duração da fala (A)', leadingSilenceMs: 'Silêncio inicial no trecho (A)',
      silenceWaitMs: 'Detecção de fim de fala / silêncio (B)', finalizeMs: 'Fechamento do trecho de áudio (C)',
      clientQueueWaitMs: 'Espera na fila local (D)', serverQueueWaitMs: 'Espera na fila do servidor (D)',
      decodeMs: 'Decodificação WebM (E)', inferMs: 'Whisper (E)', transcriptionMs: 'Transcrição total do último trecho (E)',
      transcriptRenderMs: 'Exibição da transcrição (F)', speechToTranscriptMs: 'Fim da fala até transcrição (F)',
      questionRouteMs: 'Classificação/agrupamento local (G)', groupingMs: 'Espera e agrupamento após transcrição (G)',
      intentMs: 'Classificação no servidor (G)', contextMs: 'Seleção de contexto (H)', promptBuildMs: 'Construção do prompt (H)',
      routingMs: 'Roteamento (I)', lookupMs: 'Busca de resposta preparada (I)', promptMs: 'Leitura do prompt (I)',
      inferenceMs: 'Geração no modelo (I)', firstContentMs: 'Primeiro conteúdo recebido (I)',
      renderMs: 'Atualização do texto no cartão (J)', totalMs: 'Tempo até atualizar o cartão (J)',
      speechToContentMs: 'Fim da fala até primeira palavra (A→I)', speechToFinalMs: 'Fim da fala até resposta completa (A→J)'
    };
    meta.title = Object.entries(timingLabels).filter(([key]) => Number.isFinite(timing[key]))
      .map(([key, label]) => `${label} · ${timing[key].toFixed(1)} ms`).join('\n');
    working(info?.source === 'needs-source' ? 'Falta confirmar no playbook' : 'Resposta pronta');
  } catch (error) {
    if (generation.abort.signal.aborted) {
      // Substituída por uma pergunta mais nova, cancelada pelo usuário, ou captura encerrada.
      const reason = generation.userCancelled
        ? 'Cancelada pelo usuário.'
        : preparation !== preparationRevision
        ? 'Interrompida: preparação alterada.'
        : entry.answer
        ? `${entry.answer} …`
        : 'Interrompida: geração cancelada.';
      text.textContent = reason;
      meta.textContent += generation.userCancelled ? ' · cancelada' : ' · interrompida';
      if (generation.userCancelled) working('Geração cancelada');
    } else {
      text.textContent = `Falha: ${error.message}`;
      const retry = document.createElement('button');
      retry.type = 'button';
      retry.className = 'ghost';
      retry.textContent = 'Tentar novamente';
      retry.addEventListener('click', () => {
        if (state.gen) { message('Aguarde a resposta atual terminar.'); return; }
        card.remove();
        void ask(q, false);
      });
      actions.append(retry);
      message(error.message, 7500);
      working('Falha ao gerar');
      void refreshProviderHealth();
    }
  } finally {
    if (state.llmConfig?.securityGate?.privateBeta) void refreshProviderHealth();
    opener?.remove();
    if (state.gen === generation) {
      state.gen = null; $('askBtn').disabled = false;
      if ($('cancelAskBtn')) $('cancelAskBtn').hidden = true;
      if (state.mode === 'meeting' && state.session?.active) {
        const next = state.session.meetingRequests.take(performance.now());
        if (next) void ask(next.question, true, next.options);
      }
    }
  }
}
function captureStatus(session) {
  if (!session.active) return;
  $('copilotTelemetryAsr').textContent = session.asrMode === 'streaming' ? 'Streaming' : 'Whisper';
  const engineBadge = $('asrEngineBadge');
  if (session.asrMode === 'streaming') {
    const engine = session.streaming?.stats?.engine || state.streamingConfig.engine || 'moonshine-small';
    const backlog = session.streaming?.stats?.lastBacklogMs ?? 0;
    if (engineBadge) { engineBadge.textContent = `Streaming · ${engine}`; engineBadge.className = 'badge online mono'; }
    $('captureStats').textContent = `${MODE_LABEL[state.mode]} · Streaming local (${engine}) · Ao vivo${backlog > 250 ? ` · fila ${Math.round(backlog)} ms` : ''}`;
    return;
  }
  if (engineBadge) {
    engineBadge.textContent = session.asrMode === 'whisper-fallback' ? 'Whisper (fallback)' : 'Whisper local';
    engineBadge.className = 'badge mono';
  }
  const fallbackTag = session.asrMode === 'whisper-fallback' && session.fallbackReason
    ? ` · Whisper (fallback: ${session.fallbackReason})`
    : '';
  const last = session.lastTranscribeSeconds == null ? '' : ` · último trecho ${session.lastTranscribeSeconds.toFixed(1)} s`;
  $('captureStats').textContent = `${MODE_LABEL[state.mode]} · ${session.channels.length > 1 ? 'Aba e microfone separados' : 'Somente áudio da aba'}${fallbackTag} · em espera ${session.queue?.pending || 0}${last}${session.dropped ? ` · ${session.dropped} trecho(s) substituído(s) ou vencido(s)` : ''}`;
}
function droppedAudio(session) {
  session.dropped++; captureStatus(session);
  if (performance.now() - session.lastDropNotice > 8000) {
    session.lastDropNotice = performance.now();
    message('O áudio está chegando mais rápido que a transcrição. Priorizando os trechos recentes da aba.', 6500);
  }
}
// Só o áudio da aba dispara sugestões; cada modo decide se a fala é relevante.
function considerQuestion(session, channel, cutAt, capturedMode) {
  if (!$('autoAnswer').checked || channel.source !== 'interviewer' || capturedMode !== state.mode) return;
  const mode = state.mode, epoch = state.routeEpoch, policy = speechPolicy(mode);
  const current = state.transcript.filter(x => x.source === channel.source).at(-1);
  if (!current) return;
  const routeStarted = performance.now();
  const packet = session.router.push(mode, current.text, cutAt, { codingSession: state.coding, codingLanguage: $('codingLanguage').value });
  const questionRouteMs = performance.now() - routeStarted;
  if (!packet) {
    if (mode === 'meeting') {
      if (session.router.meeting.partial) clearTimeout(state.settleTimer);
      if (!state.gen) working(session.router.meeting.reason === 'screen' ? 'Contexto recebido · navegação na tela' : session.router.meeting.partial ? 'Reunindo a instrução completa' : 'Contexto recebido · aguardando pergunta ou pedido');
    }
    return;
  }
  if (mode === 'meeting') session.meetingMemory.remember(packet);
  clearTimeout(state.settleTimer);
  if (mode === 'interview' && packet.waiting) {
    if (!state.gen) working('Reunindo a pergunta completa');
    return;
  }
  const fire = () => {
    if (state.session !== session || !session.active || state.mode !== mode || state.routeEpoch !== epoch) return;
    const now = performance.now();
    if (!isFreshAudio(cutAt, now, policy.maxAgeMs)) {
      // Não some em silêncio: a pergunta vencida fica no campo manual, pronta para Ctrl + Enter.
      if (!state.gen && mode !== 'meeting') { $('question').value = packet.question; message('Pergunta vencida (transcrição atrasada). Deixei no campo: Ctrl + Enter para gerar.', 8000); }
      return;
    }
    const speaking = channel.endpointer.isVoiceActive(now);
    const finalizing = session.capture?.finalizing || 0;
    // O buffer já reúne os complementos. Fala contínua ou trecho finalizando não disparam resposta prematura.
    if (!session.router.ready(mode, { speaking, transcribing: session.queue.busy, pending: session.queue.pending, finalizing })) {
      state.settleTimer = setTimeout(fire, 100); return;
    }
    if (isCloudOperationBlockedBySync()) {
      working('Revogação de nuvem não confirmada');
      return;
    }
    const gate = mode === 'meeting' ? session.meetingGate : state.gate;
    if (mode === 'meeting') session.router.meeting.consume(packet.id);
    if ((mode === 'interview' && explicitSwitch(packet.question)) ||
        gate.accept(packet.question, Date.now(), mode === 'interview' ? answerLanguage(packet.question).language : null)) {
      ask(packet.question, true, {
        cutAt,
        traceId: current.traceId,
        transcriptionMs: current.transcriptionMs,
        groupingMs: now - current.receivedAt,
        stageMetrics: { ...(current.metrics || {}), questionRouteMs },
        turnId: `${session.id}:${epoch}:${mode}:${packet.id}`,
        contextSnapshot: mode === 'meeting' ? session.meetingMemory.context() : null
      });
    }
  };
  // Para perguntas completas, o tempo já decorrido em silêncio (detecção + Whisper) conta na janela de estabilização.
  const delayMs = computeSettleDelayMs(mode, {
    cutAt, now: performance.now(), ...interviewSettleOptions(mode, packet, current)
  });
  state.settleTimer = setTimeout(fire, delayMs);
}

async function handleAudio(job, session) {
  if (!session.active || job.epoch !== state.routeEpoch) return;
  const data = new FormData(); data.append('audio', job.blob, job.blob.type === 'audio/wav' ? 'trecho.wav' : 'trecho.webm');
  data.append('language', state.mode === 'interview' && interviewLanguage.language || $('language').value);
  data.append('mode', job.mode || 'interview');
  if (job.traceId) data.append('traceId', job.traceId);
  if (job.mode === 'meeting') data.append('meetingTerms', $('meetingTerms').value.slice(0, 400));
  const hints = job.mode === 'meeting' ? '' : `${$('resume').value}\n${$('job').value}\n${activePlaybook()}`.slice(0, 6000);
  data.append('hints', hints);
  const started = performance.now();
  const headers = job.traceId ? { 'x-trace-id': job.traceId } : undefined;
  const result = await api('/api/transcribe', { method: 'POST', headers, body: data, signal: session.abort.signal });
  if (!session.active || state.session !== session || job.epoch !== state.routeEpoch) return;
  const transcriptionMs = performance.now() - started;
  session.lastTranscribeSeconds = Number(result.seconds ?? transcriptionMs / 1000); captureStatus(session);
  const serverTiming = result.timing || {};
  const metrics = {
    ...(job.stageMetrics || {}),
    clientQueueWaitMs: job.queueWaitMs ?? 0,
    serverQueueWaitMs: serverTiming.serverQueueWaitMs,
    decodeMs: serverTiming.decodeMs,
    inferMs: serverTiming.inferMs,
    serverTotalMs: serverTiming.serverTotalMs,
    audioSeconds: serverTiming.audioSeconds,
    transcriptionMs
  };
  const rawTranscript = String(result.text || '').trim();
  const text = job.mode === 'interview'
    ? normalizeCapturedInterview(result.text, $('job').value, activePlaybook())
    : normalizeSpeechText(result.text);
  if (!text) {
    recordMetric({ kind: 'transcribe', mode: job.mode, traceId: job.traceId, empty: true, ...metrics });
    return;
  }
  const entry = addLine(text, { source: job.source, cutAt: job.cutAt, transcriptionMs, traceId: job.traceId, metrics, rawText: rawTranscript });
  recordMetric({ kind: 'transcribe', mode: job.mode, traceId: job.traceId, ...(entry?.metrics || metrics) });
  if (job.mode === 'meeting' && state.mode === 'meeting') session.meetingMemory.add(text, job.cutAt);
  if (!isFreshAudio(job.cutAt, performance.now(), speechPolicy(job.mode).maxAgeMs)) { droppedAudio(session); return; }
  considerQuestion(session, job.channel, job.cutAt, job.mode);
}
function handleStreamingFinal(session, channel, rawText, event) {
  if (!session.active || state.session !== session || session.asrMode !== 'streaming') return;
  const text = state.mode === 'interview'
    ? normalizeCapturedInterview(rawText, $('job').value, activePlaybook())
    : normalizeSpeechText(rawText);
  if (!text) {
    session.liveCaption?.discardLive();
    return;
  }
  const now = performance.now();
  const hasNewerVoice = channel.endpointer.firstVoiceAt !== null && Number.isFinite(channel.lastSpeechEndAt) && channel.endpointer.firstVoiceAt > channel.lastSpeechEndAt;
  const speechEnd = !hasNewerVoice && Number.isFinite(channel.lastSpeechEndAt) && now - channel.lastSpeechEndAt <= 10_000
    ? channel.lastSpeechEndAt
    : (channel.endpointer.firstVoiceAt !== null && now - channel.endpointer.lastVoiceAt <= 10_000 ? channel.endpointer.lastVoiceAt : now);
  channel.lastSpeechEndAt = null;
  const cutAt = Math.min(now, speechEnd);
  const atLabel = new Date(Date.now() - (now - cutAt)).toLocaleTimeString('pt-BR');
  const renderStarted = performance.now();
  const committed = session.liveCaption?.commitFinal(text, {
    source: channel.source,
    atLabel,
    onClick: () => { $('question').value = text; $('question').focus(); }
  });
  const displayedAt = performance.now();
  const traceId = `str-${++session.streamSeq}`;
  const metrics = {
    engine: session.streaming?.stats?.engine || state.streamingConfig.engine || 'moonshine-small',
    backlogMs: event?.backlogMs ?? session.streaming?.stats?.lastBacklogMs ?? 0,
    firstPartialMs: session.streaming?.stats?.firstPartialMs ?? undefined,
    revisions: session.liveCaption?.stabilizer?.revisions ?? 0,
    resets: session.streaming?.stats?.resets ?? 0,
    transcriptRenderMs: displayedAt - renderStarted,
    speechToTranscriptMs: Number.isFinite(cutAt) ? displayedAt - cutAt : undefined,
  };
  // Exactly one transcript entry per final: addLine() pushes by itself, so only push here when LiveCaptionView rendered it.
  if (committed) {
    committed.element.tabIndex = 0;
    committed.element.setAttribute('role', 'button');
    committed.element.addEventListener('keydown', event => {
      if (event.key !== 'Enter' && event.key !== ' ') return;
      event.preventDefault();
      committed.element.click();
    });
    const rawTranscript = String(rawText || '').trim();
    state.transcript.push({ at: atLabel, text, ...(rawTranscript && rawTranscript !== text ? { rawText: rawTranscript } : {}), source: channel.source, cutAt, traceId, metrics, receivedAt: displayedAt });
    pruneTranscript();
    if (studio.getActiveModule() === 'history') studio.renderSessionHistory();
  } else {
    addLine(text, { source: channel.source, cutAt, traceId, metrics, rawText: String(rawText || '').trim() });
  }
  recordMetric({ kind: 'transcribe', mode: state.mode, traceId, ...metrics });
  if (state.mode === 'meeting') session.meetingMemory.add(text, cutAt);
  captureStatus(session);
  if (!isFreshAudio(cutAt, now, speechPolicy(state.mode).maxAgeMs)) { droppedAudio(session); return; }
  considerQuestion(session, channel, cutAt, state.mode);
}
function startWhisperRecording(session, { warmupWhisper = true } = {}) {
  for (const channel of session.channels) {
    channel.endpointer.reset(performance.now());
    if (!channel.recorder) session.capture.startSegment(channel);
  }
  captureStatus(session);
  if (warmupWhisper) void warmWhisper(session, { fatal: true });
}
/**
 * Loads Whisper on demand (memoized per session, never continuously). `fatal` = the caller depends on Whisper right now
 * (fallback), so a failure stops the capture; early/speculative warm-ups (startup pressure) fail silently.
 */
function warmWhisper(session, { fatal = false } = {}) {
  if (!session.whisperWarm) {
    session.whisperWarm = api('/api/transcriber/warmup', { method: 'POST', signal: session.abort.signal }).then(() => true, error => {
      session.whisperWarm = null;   // allow a later retry
      if (fatal && state.session === session) {
        stopCapture();
        message('Falha ao preparar o Whisper: ' + error.message, 8000);
      }
      return false;
    });
  } else if (fatal) {
    session.whisperWarm.then(ok => { if (!ok && state.session === session && !session.whisperWarm) void warmWhisper(session, { fatal: true }); });
  }
  return session.whisperWarm;
}
/** Wraps recovered PCM (16 kHz mono, from the streaming ring buffer) as Whisper jobs: same queue, same /api/transcribe path. */
function enqueuePcmSegments(session, channel, segments, speechEndAgoMs, origin) {
  if (!segments.length) return 0;
  const now = performance.now(), mode = state.mode, epoch = state.routeEpoch;
  const durations = segments.map(pcm => pcm.length / 16 );   // ms @ 16 kHz
  let after = 0, queued = 0;
  const cuts = new Array(segments.length);
  for (let i = segments.length - 1; i >= 0; i--) { cuts[i] = now - speechEndAgoMs - after; after += durations[i]; }
  segments.forEach((pcm, i) => {
    const ok = session.queue.push({
      blob: new Blob([encodeWavPcm16(pcm)], { type: 'audio/wav' }),
      cutAt: cuts[i], traceId: `${origin}-${++session.streamSeq}`, origin,
      source: channel.source, channel, mode, epoch, enqueuedAt: now,
      stageMetrics: { speechDurationMs: durations[i], origin },
    });
    if (ok !== false) queued++;
  });
  return queued;
}
function completeStreamingBridge(session, channel, { segments, speechEndAgoMs, why, stats }) {
  if (!session.active || state.session !== session) return;
  session.bridgeClient = null;
  const queued = enqueuePcmSegments(session, channel, segments, speechEndAgoMs, 'bridge');
  recordMetric({ kind: 'streaming-bridge', why, segments: segments.length, queued, ...(stats?.bridge || {}) });
  if (!queued) session.liveCaption?.discardLive();   // nothing recoverable to replace the provisional caption
  startWhisperRecording(session, { warmupWhisper: true });
}
function activateWhisperFallback(session, reason, { recoverable = true, notify = true, bridging = false } = {}) {
  if (!session.active || state.session !== session || session.asrMode !== 'streaming') return;
  if (session.streaming) {
    session.lastStreamingStats = { ...session.streaming.stats, fallbackReason: reason };
    // While bridging, the client keeps capturing in-flight speech by itself and hands it to completeStreamingBridge().
    if (bridging) session.bridgeClient = session.streaming;
    else session.streaming.stop({ immediate: true });
    session.streaming = null;
  }
  session.asrMode = 'whisper-fallback';
  session.fallbackReason = reason;
  session.fallbackRecoverable = recoverable;
  if (!recoverable && state.streamingConfig) {
    state.streamingConfig.available = false;
    state.streamingConfig.lastErrorCode = reason;
  }
  recordMetric({ kind: 'streaming-fallback', reason, recoverable, bridging });
  if (bridging) {
    // The provisional caption stays visible (frozen) until the Whisper result for the same audio replaces it.
    void warmWhisper(session, { fatal: true });   // start the cold model load now, while the bridge still records
    captureStatus(session);
  } else {
    session.liveCaption?.discardLive();
    startWhisperRecording(session, { warmupWhisper: true });
  }
  if (notify) message(`Streaming local indisponível (${reason}). Usando Whisper local como fallback.`, 6500);
}
function createMediaRecorderForChannel(channel) {
  const mime = MediaRecorder.isTypeSupported('audio/webm;codecs=opus') ? 'audio/webm;codecs=opus' : 'audio/webm';
  if (!MediaRecorder.isTypeSupported(mime)) throw new Error('Este navegador não suporta WebM/Opus. Use Chrome ou Edge atualizado.');
  return new MediaRecorder(channel.audioStream, { mimeType: mime, audioBitsPerSecond: 64000 });
}
function audioChannel(context, tracks, source) {
  const node = context.createMediaStreamSource(new MediaStream(tracks));
  const destination = context.createMediaStreamDestination();
  const analyser = context.createAnalyser(); analyser.fftSize = 1024;
  // Cada origem tem seu próprio destino e medidor; não há soma da aba com o microfone.
  node.connect(destination); node.connect(analyser);
  return { source, node, analyser, destination, audioStream: destination.stream, lastSpeechEndAt: null,
    samples: new Float32Array(analyser.fftSize), endpointer: new Endpointer(state.mode === 'meeting' ? MEETING_SEGMENT_CONFIG : INTERVIEW_SEGMENT_CONFIG), recorder: null };
}
function requestCapture() {
  const profile = { resume: $('resume').value, job: $('job').value, playbook: activePlaybook() };
  if (profileContextIsEmpty(profile)) {
    $('profileReminderDialog').showModal();
    return;
  }
  void startCapture();
}
async function startCapture() {
  if (state.session || $('startBtn').disabled) return;
  if (!$('consent').checked) { message('Confirme que tem permissão para transcrever a chamada ou simulação.'); return; }
  $('startBtn').disabled = true;
  let screen, context;
  try {
    // O seletor precisa ser acionado no gesto do usuário, antes de qualquer requisição.
    screen = await captureTabAudio();
    const tracks = screen.getAudioTracks();
    context = new AudioContext();
    const channels = [audioChannel(context, tracks, 'interviewer')];
    await context.resume();
    if (screen.getTracks().some(track => track.readyState === 'ended')) {
      throw new Error('O compartilhamento foi encerrado. Inicie a captura novamente.');
    }
    const streamingEnabled = Boolean(state.streamingConfig?.enabled);
    interviewLanguage = {}; state.gate.clear();
    const session = { id: crypto.randomUUID(), router: new SpeechRouter(), meetingMemory: new MeetingMemory(), meetingRequests: new MeetingRequestQueue(), meetingGate: createQuestionGate({ ttlMs: 15000, threshold: 0.9 }), active: true, screen, context, channels, abort: new AbortController(), timer: null,
      dropped: 0, lastDropNotice: -Infinity, lastTranscribeSeconds: null, queue: null, capture: null,
      asrMode: 'whisper', streaming: null, liveCaption: null, fallbackReason: null, fallbackRecoverable: null, lastStreamingStats: null, streamSeq: 0 };
    session.capture = new SegmentCapture({
      createRecorder: channel => createMediaRecorderForChannel(channel),
      getState: () => ({ mode: state.mode, epoch: state.routeEpoch }),
      onSegment: job => session.queue.push(job),
      onFatal: text => { if (state.session === session) { message(text); stopCapture(); } }
    });
    session.queue = new TranscriptionQueue({
      // A bridged job replaces the frozen provisional caption of the same audio once Whisper has answered (or failed).
      process: job => handleAudio(job, session).finally(() => { if (job.origin === 'bridge' && state.session === session) session.liveCaption?.discardLive(); }),
      // Preserva pequenas sequências quando o Whisper fica momentaneamente atrás da fala.
      // A idade maior vale para transcrever e exibir; speechPolicy ainda impede cartão automático antigo.
      maxPendingPerSource: 3,
      maxAgeMs: 30_000,
      onDrop: () => droppedAudio(session),
      onError: error => { if (session.active) message(`Transcrição: ${error.message}`, 7000); },
      retryDelaysMs: [500, 1000, 2000],
      shouldRetry: error => error instanceof TypeError || /fetch|network|connection|indisponível/i.test(String(error?.message || error)),
      onChange: () => captureStatus(session)
    });
    state.session = session;
    studio.updateCaptureChrome();
    screen.getVideoTracks()[0]?.addEventListener('ended', () => stopCapture());
    tracks[0]?.addEventListener('ended', () => stopCapture());
    session.timer = setInterval(() => {
      for (const channel of channels) {
        channel.analyser.getFloatTimeDomainData(channel.samples);
        let sum = 0; for (const v of channel.samples) sum += v * v;
        const now = performance.now(), action = channel.endpointer.update(Math.sqrt(sum / channel.samples.length), now);
        if (session.asrMode === 'streaming') {
          if (action === 'cut') channel.lastSpeechEndAt = channel.endpointer.lastVoiceAt;
          if (action) channel.endpointer.reset(now);
        } else if (action && channel.recorder) {
          session.capture.finishSegment(channel.recorder, action === 'discard', channel.endpointer.lastVoiceAt, channel);
        }
      }
    }, METER_MS);
    $('startBtn').disabled = true; $('stopBtn').disabled = false;
    $('captureTitle').textContent = 'Capturando áudio da aba';
    status('● Capturando', 'recording'); working('Ouvindo...');
    if (streamingEnabled) {
      session.liveCaption = new LiveCaptionView({ container: $('transcript') });
      const lang = $('language').value;
      if (lang === 'en' && state.streamingConfig.available !== false) {
        const wsProto = location.protocol === 'https:' ? 'wss:' : 'ws:';
        const channel = channels[0];
        session.asrMode = 'streaming';
        session.streaming = new StreamingAsrClient({
          wsUrl: `${wsProto}//${location.host}/ws/asr`,
          language: lang,
          onReady: () => { if (state.session === session) captureStatus(session); },
          onPartial: ev => {
            if (!session.active || state.session !== session || session.asrMode !== 'streaming') return;
            session.liveCaption?.updatePartial(ev.text, { source: channel.source });
            captureStatus(session);
          },
          onFinal: ev => handleStreamingFinal(session, channel, ev.text, ev),
          onReset: ev => recordMetric({ kind: 'streaming-reset', gen: ev.gen, resetMs: ev.resetMs, audioMs: ev.audioMs }),
          onFallback: ({ reason, recoverable, bridging }) => activateWhisperFallback(session, reason, { recoverable, bridging }),
          onBridge: ev => completeStreamingBridge(session, channel, ev),
          // Speech that happened while the stream was still starting: transcribed once by Whisper (no burst into the worker).
          onStartupGap: ev => {
            if (!session.active || state.session !== session || session.asrMode !== 'streaming') return;
            void warmWhisper(session);
            const queued = enqueuePcmSegments(session, channel, ev.segments, 0, 'startup-gap');
            recordMetric({ kind: 'streaming-startup-gap', segments: ev.segments.length, queued, voicedMs: ev.voicedMs, truncated: ev.truncated });
          },
          // Early signal (slow start / growing backlog): load Whisper now so a fallback does not pay the cold start later.
          onPressure: ev => {
            if (!session.active || state.session !== session) return;
            recordMetric({ kind: 'streaming-pressure', reason: ev.reason, backlogMs: ev.backlogMs });
            void warmWhisper(session);
          },
        });
        captureStatus(session);
        message('Streaming local ativado para legendas em tempo real (fallback automático para Whisper).');
        void session.streaming.start(new MediaStream(tracks));
      } else {
        const reason = lang !== 'en' ? 'unsupported_language' : (state.streamingConfig.lastErrorCode || 'model_unavailable');
        session.asrMode = 'whisper-fallback';
        session.fallbackReason = reason;
        session.fallbackRecoverable = lang !== 'en';
        recordMetric({ kind: 'streaming-fallback', reason, recoverable: session.fallbackRecoverable });
        startWhisperRecording(session, { warmupWhisper: true });
        message(lang !== 'en'
          ? 'Streaming local disponível apenas para inglês; usando Whisper local.'
          : 'Streaming local indisponível; usando Whisper local como fallback.');
      }
    } else {
      startWhisperRecording(session, { warmupWhisper: true });
      message('Captura ativa somente com o áudio da aba. O compartilhamento visual é solicitado com baixa resolução e frequência para poupar recursos.');
    }
  } catch (error) {
    try {
      if (state.session) stopCapture();
      else {
        try { screen?.getTracks?.().forEach(t => { try { t.stop(); } catch {} }); } catch {}
        if (context) await context.close().catch(() => {});
      }
    } catch {}
    $('startBtn').disabled = false;
    $('stopBtn').disabled = true;
    const detail = error?.name === 'NotAllowedError'
      ? 'Compartilhamento cancelado ou bloqueado.'
      : (error?.message || 'Não foi possível iniciar a captura de áudio. Tente novamente.');
    message(detail, 8000);
  }
}
function stopCapture() {
  const session = state.session;
  state.session = null;
  if (session) {
    session.active = false;
    try { session.streaming?.stop({ immediate: true }); } catch {}
    try { session.bridgeClient?.dispose(); session.bridgeClient = null; } catch {}
    try { session.liveCaption?.discardLive(); } catch {}
    try { session.queue?.close(); } catch {}
    try { session.meetingRequests?.clear(); } catch {}
    try { session.abort?.abort(); } catch {}
    clearInterval(session.timer);
    clearTimeout(state.settleTimer);
    try { state.gen?.abort?.abort(); } catch {}
    try { session.capture?.stopAll(session.channels || []); } catch {}
    for (const channel of session.channels || []) {
      try { channel.audioStream?.getTracks?.().forEach(t => { try { t.stop(); } catch {} }); } catch {}
      try { channel.node?.disconnect?.(); } catch {}
    }
    try { session.screen?.getTracks?.().forEach(t => { try { t.stop(); } catch {} }); } catch {}
    try { session.context?.close?.().catch(() => {}); } catch {}
  }
  $('startBtn').disabled = false; $('stopBtn').disabled = true;
  $('copilotTelemetryAsr').textContent = 'Pronto';
  if ($('asrEngineBadge')) { $('asrEngineBadge').textContent = 'ASR local'; $('asrEngineBadge').className = 'badge mono'; }
  studio.updateCaptureChrome();
  $('captureTitle').textContent = 'Pronto para começar'; $('captureStats').textContent = '';
  status('Parado'); working('Captura encerrada');
}

function exportText() {
  const lines = ['INTERVIEW LAB - SESSÃO LOCAL', '', 'TRANSCRIÇÃO',
    ...state.transcript.map(x => `[${x.at}] ${x.source === 'candidate' ? 'Meu microfone' : 'Áudio da aba'}: ${x.text}`), '', 'SUGESTÕES',
    ...state.answers.flatMap(x => [`[${x.at}] ${x.question}`, x.answer, ''])];
  const url = URL.createObjectURL(new Blob([lines.join('\n')], { type: 'text/plain;charset=utf-8' }));
  const link = document.createElement('a'); link.href = url;
  link.download = `interview-lab-${new Date().toISOString().slice(0, 10)}.txt`;
  link.click(); URL.revokeObjectURL(url);
}
$('startBtn').addEventListener('click', requestCapture);
$('profileReminderDialog').addEventListener('submit', event => {
  const choice = event.submitter?.value;
  if (choice === 'continue') {
    event.preventDefault();
    $('profileReminderDialog').close();
    void startCapture();
  } else if (choice === 'settings') {
    event.preventDefault();
    $('profileReminderDialog').close();
    studio.navigateTo('settings', { focusMain: true });
    $('loadConfiguredProfile').focus();
  }
});
$('stopBtn').addEventListener('click', stopCapture);
$('settingsBtn').addEventListener('click', () => studio.navigateTo('settings', { focusMain: true }));
let pip = null;
$('pipBtn').addEventListener('click', async () => {
  if (pip) { pip.close(); return; }
  if (!pipSupported()) { message('Overlay precisa do Chrome ou Edge 116+ (Picture-in-Picture de documento).'); return; }
  try {
    pip = await openPip($('answers'), { onClose: () => { pip = null; $('pipBtn').textContent = '⧉ Overlay'; } });
    $('pipBtn').textContent = '⧉ Fechar overlay';
  } catch (error) { pip = null; message(`Não foi possível abrir o overlay: ${error.message}`); }
});
const preparationFields = ['resume', 'job', 'playbook', 'meetingTerms'];
const settingsStatus = $('settingsStatus');
let playbookJob = null;
let preparationRevision = 0;
let preparationApplied = false;
let applyingSettings = false;

const PACKAGE_ACRONYMS = new Map([
  ['en', 'EN'], ['pt', 'PT'], ['br', 'BR'], ['es', 'ES'],
  ['api', 'API'], ['apis', 'APIs'], ['sql', 'SQL'], ['aws', 'AWS'],
  ['sre', 'SRE'], ['qa', 'QA'], ['ai', 'AI'], ['ia', 'IA'],
  ['ts', 'TS'], ['js', 'JS'], ['cv', 'CV'], ['ui', 'UI'], ['ux', 'UX'],
  ['dotnet', '.NET'], ['csharp', 'C#'], ['fullstack', 'Full Stack'],
  ['devops', 'DevOps'], ['ci', 'CI'], ['cd', 'CD'], ['llm', 'LLM'],
  ['asr', 'ASR'], ['pip', 'PiP'],
]);

function formatProfilePackageName(rawName) {
  const raw = String(rawName || '').trim();
  if (!raw) return 'Pacote sem nome';
  const stripped = raw.replace(/\.interviewlab\.json$/i, '').replace(/\.json$/i, '');
  if (!/[_-]/.test(stripped) && /\s/.test(stripped)) return stripped;
  const parts = stripped.split(/[-_]+/).filter(Boolean);
  if (!parts.length) return raw;
  let trailingLang = '';
  const lastLower = parts.at(-1)?.toLowerCase();
  if (parts.length > 1 && ['en', 'pt', 'es', 'br'].includes(lastLower)) {
    trailingLang = parts.pop().toUpperCase();
  }
  const readable = parts.map(part => {
    const lower = part.toLowerCase();
    if (PACKAGE_ACRONYMS.has(lower)) return PACKAGE_ACRONYMS.get(lower);
    return part.charAt(0).toUpperCase() + part.slice(1);
  }).join(' ');
  return trailingLang ? `${readable} (${trailingLang})` : readable;
}

function setSettingsApplyReady({ ready = false, packageName = '', badgeText = 'Pronto para aplicar', statusText = '' } = {}) {
  const bar = $('settingsApplyBar');
  const badge = $('settingsApplyBadge');
  const pkg = $('settingsPackageName');
  if (bar) bar.classList.toggle('is-ready', ready);
  if (badge) {
    badge.hidden = !ready;
    badge.textContent = badgeText;
    badge.className = ready ? 'badge online' : 'badge';
  }
  if (pkg) {
    pkg.hidden = !packageName;
    pkg.textContent = packageName;
  }
  if (statusText && $('profileStatus')) {
    $('profileStatus').textContent = statusText;
  }
}

function showCopilotApplyFeedback(text) {
  const box = $('copilotApplyFeedback');
  const label = $('copilotApplyFeedbackText');
  if (!box || !label) return;
  if (!text) {
    box.hidden = true;
    label.textContent = '';
    return;
  }
  label.textContent = text;
  box.hidden = false;
}

$('copilotApplyFeedbackDismiss')?.addEventListener('click', () => {
  showCopilotApplyFeedback('');
  $('question')?.focus();
});

function invalidatePreparation() {
  preparationRevision++;
  state.gen?.abort.abort();
  clearTimeout(state.settleTimer);
  state.routeEpoch++;
  state.gate.clear();
  state.session?.router.reset();
  state.session?.liveCaption?.discardLive();
  state.session?.meetingRequests.clear();
  state.session?.meetingMemory.clear();
  state.session?.meetingGate.clear();
  endCodingSession();
  return preparationRevision;
}
function activePlaybook() {
  if ($('reusablePlaybook').checked) return $('playbook').value;
  return playbookJob !== null && playbookJob !== $('job').value.trim() ? '' : $('playbook').value;
}
function updatePlaybookScope() {
  $('playbookScopeStatus').hidden = !$('playbook').value.trim() || Boolean(activePlaybook().trim());
}
function markManualPreparationEdit() {
  if ($('settingsApplyBadge')?.hidden) {
    setSettingsApplyReady({
      ready: true,
      badgeText: 'Pronto para aplicar',
      statusText: 'Alterações prontas. Clique em Aplicar ajustes para atualizar o Copiloto.',
    });
  }
}
$('job').addEventListener('input', () => {
  invalidatePreparation();
  updatePlaybookScope();
  markManualPreparationEdit();
});
$('resume').addEventListener('input', () => {
  invalidatePreparation();
  markManualPreparationEdit();
});
$('meetingTerms').addEventListener('input', () => {
  invalidatePreparation();
  markManualPreparationEdit();
});
$('style').addEventListener('input', markManualPreparationEdit);
$('playbook').addEventListener('input', () => {
  invalidatePreparation();
  playbookJob = $('job').value.trim();
  updatePlaybookScope();
  markManualPreparationEdit();
});
$('reusablePlaybook').addEventListener('change', () => {
  invalidatePreparation();
  playbookJob = $('job').value.trim();
  updatePlaybookScope();
  markManualPreparationEdit();
});
const resumeWorker = createResumeWorker();
const resumeTailoring = bindResumeToJob({
  job: $('job'), resume: $('resume'), status: $('resumeTailoringStatus'), restore: $('restoreResume'),
  readProfile: () => api('/api/cv/profile', { cache: 'no-store' }),
  buildResume: resumeWorker.generate, cancelBuild: resumeWorker.cancel,
  onBusy: busy => {
    $('resumeTailoringStatus').classList.toggle('resume-loading', busy);
    $('resume').setAttribute('aria-busy', String(busy));
  }
});
window.addEventListener('beforeunload', resumeWorker.cancel);
const opportunityController = createOpportunityController({
  embeddedInModule: true,
  onNavigateToOpportunities: () => studio.navigateTo('opportunities', { focusMain: true }),
  onOpportunitiesMutated: () => {
    if (initializedModules.has('playbook')) book.syncFromStorage();
    if (initializedModules.has('cv')) cv.refreshOpportunitySelector();
    renderCopilotWelcome();
  },
  onJobContextChange: () => {
    invalidatePreparation();
    resumeTailoring.reset();
    updatePlaybookScope();
    showCopilotApplyFeedback('');
    renderCopilotWelcome();
  },
  onNotify: text => message(text),
});
function clearPreparation() {
  invalidatePreparation();
  playbookJob = null;
  preparationApplied = false;
  $('reusablePlaybook').checked = false;
  resumeTailoring.reset();
  for (const field of preparationFields) $(field).value = '';
  updatePlaybookScope();
  showCopilotApplyFeedback('');
  try {
    for (const field of preparationFields) sessionStorage.removeItem(`interviewLab.${field}`);
    sessionStorage.removeItem('interviewLab.playbookJob');
    sessionStorage.removeItem('interviewLab.playbookReusable');
    sessionStorage.removeItem('interviewLab.preparationApplied');
  } catch {}
  renderCopilotWelcome();
}
$('clearSettings').addEventListener('click', () => {
  clearPreparation();
  opportunityController.clearActiveSelection({ preserveJobInput: true, silent: true });
  setSettingsApplyReady({
    ready: false,
    packageName: '',
    statusText: 'Escolha ou importe um pacote, revise os campos abaixo e aplique para usar no Copiloto.',
  });
  settingsStatus.textContent = 'Preparação limpa. Cole a nova vaga ou importe um pacote.';
  settingsStatus.hidden = false;
  $('job').focus();
});
$('closeSettings').addEventListener('click', () => studio.navigateBackFromSettings({ focusMain: true, animate: true }));
$('settingsForm').addEventListener('submit', async event => {
  event.preventDefault();
  if (applyingSettings) return;
  settingsStatus.hidden = true;

  const saveBtn = $('saveSettings');
  const hadPendingWork = resumeTailoring.hasPending();
  applyingSettings = true;
  if (hadPendingWork && saveBtn) {
    saveBtn.disabled = true;
    saveBtn.setAttribute('aria-busy', 'true');
    saveBtn.textContent = 'Aplicando…';
  }

  try {
    if (hadPendingWork) {
      await resumeTailoring.flush();
    }
    try {
      if (playbookJob === null && $('playbook').value.trim()) playbookJob = $('job').value.trim();
      for (const field of preparationFields) sessionStorage.setItem(`interviewLab.${field}`, $(field).value);
      if (playbookJob !== null) sessionStorage.setItem('interviewLab.playbookJob', playbookJob);
      else sessionStorage.removeItem('interviewLab.playbookJob');
      sessionStorage.setItem('interviewLab.playbookReusable', String($('reusablePlaybook').checked));
      const hasPrep = !profileContextIsEmpty({
        resume: $('resume').value,
        job: $('job').value,
        playbook: $('playbook').value,
      }) || Boolean(opportunityController.getActiveOpportunity());
      preparationApplied = hasPrep;
      if (hasPrep) sessionStorage.setItem('interviewLab.preparationApplied', 'true');
      else sessionStorage.removeItem('interviewLab.preparationApplied');
    } catch {
      settingsStatus.textContent = 'Não foi possível salvar os ajustes nesta aba.';
      settingsStatus.hidden = false;
      return;
    }

    setSettingsApplyReady({
      ready: false,
      packageName: '',
      statusText: 'Ajustes aplicados nesta sessão. Edite quando precisar atualizar.',
    });
    renderCopilotWelcome();

    const activeOpp = opportunityController.getActiveOpportunity();
    const useActiveCompany = Boolean(activeOpp && !opportunityController.isManualJobModified());
    const confirmation = useActiveCompany
      ? `Ajustes aplicados para ${activeOpp.company}.`
      : 'Ajustes aplicados para esta sessão.';

    studio.navigateTo('copilot', { focusMain: false, animate: true, scrollTop: true });
    showCopilotApplyFeedback(confirmation);
    window.scrollTo?.(0, 0);
    $('copilotApplyFeedback')?.focus?.({ preventScroll: true });
  } finally {
    applyingSettings = false;
    if (saveBtn) {
      saveBtn.textContent = 'Aplicar ajustes';
      saveBtn.removeAttribute('aria-busy');
      saveBtn.disabled = false;
    }
  }
});
$('askForm').addEventListener('submit', e => { e.preventDefault(); showCopilotApplyFeedback(''); ask($('question').value); });
$('question').addEventListener('keydown', e => { if (e.ctrlKey && e.key === 'Enter') { e.preventDefault(); $('askForm').requestSubmit(); } });
$('useRecentBtn').addEventListener('click', () => { $('question').value = state.transcript.slice(-3).map(x => x.text).join(' '); $('question').focus(); });
$('exportBtn').addEventListener('click', exportText);
$('endCodingBtn').addEventListener('click', () => endCodingSession('Coding session ended.'));
$('clearBtn').addEventListener('click', () => {
  if (state.session) { message('Pare a captura antes de limpar.'); return; }
  state.gen?.abort.abort();
  interviewLanguage = {}; state.transcript = []; state.answers = []; refreshTurnSummary(); state.gate.clear(); endCodingSession();
  $('transcript').replaceChildren(emptyTranscript.cloneNode(true));
  $('answers').replaceChildren(emptyAnswers.cloneNode(true));
  $('question').value = '';
  $('historyTableBody').replaceChildren();
  $('historyTranscriptList').replaceChildren();
  setMode(state.mode);
  message('Transcrição e sugestões apagadas desta aba.');
});
window.addEventListener('beforeunload', stopCapture);
// A preparação acompanha a navegação nesta aba, mas um recarregamento inicia outra preparação.
if (performance.getEntriesByType('navigation')[0]?.type === 'reload') clearPreparation();
try {
  localStorage.removeItem('interviewLab.meetingTerms');
  setMode(localStorage.getItem('interviewLab.mode') || DEFAULT_MODE);
} catch { setMode(DEFAULT_MODE); }
try {
  for (const field of preparationFields) {
    const saved = sessionStorage.getItem(`interviewLab.${field}`);
    if (saved !== null) $(field).value = saved;
  }
  const savedPlaybookJob = sessionStorage.getItem('interviewLab.playbookJob');
  playbookJob = savedPlaybookJob !== null ? savedPlaybookJob : ($('playbook').value.trim() ? $('job').value.trim() : null);
  $('reusablePlaybook').checked = sessionStorage.getItem('interviewLab.playbookReusable') === 'true';
  preparationApplied = sessionStorage.getItem('interviewLab.preparationApplied') === 'true'
    || !profileContextIsEmpty({ resume: $('resume').value, job: $('job').value, playbook: $('playbook').value });
  updatePlaybookScope();
} catch {}
opportunityController.init();
renderCopilotWelcome();
$('language').addEventListener('change', () => {
  if (state.session?.active && state.session.asrMode === 'streaming' && $('language').value !== 'en') {
    activateWhisperFallback(state.session, 'unsupported_language', { recoverable: true });
  }
});
function wantsCloudDisabled(cfg) {
  return Boolean(cfg && (cfg.mode === 'local' || cfg.cloudConsent === false));
}

function isServerCloudPossiblyActive(cfg) {
  if (!cfg) return false;
  return Boolean(cfg.effectiveCloudActive || (cfg.mode !== 'local' && cfg.cloudConsent));
}

function hasPendingPrivacyDowngrade() {
  return Boolean(providerControlPending > 0 && wantsCloudDisabled(desiredProviderControls));
}

function isCloudOperationBlockedBySync() {
  return Boolean(providerSyncIssue);
}

function renderProviderStatus(healthData, llmCfg, { syncControls = true } = {}) {
  if (healthData) state.lastHealth = healthData;
  if (llmCfg) state.llmConfig = llmCfg;
  if (studio.getActiveModule() === 'settings') studio.renderDiagnosticsPanel();
  const data = state.lastHealth;
  const cfg = state.llmConfig || data?.llm || null;
  const mode = cfg?.mode || 'local';
  const gate = cfg?.securityGate || {};
  const gateAllowed = cfg?.securityGate ? cfg.securityGate.effectiveAllowed === true : false;
  const syntheticValidationOnly = Boolean(gate.syntheticValidationSession === true && gate.productionReleaseAllowed !== true);
  const budgetBlocked = Boolean(cfg?.budgetConfigInvalid || cfg?.budget?.configInvalid);
  const cloudActive = Boolean(
    cfg?.effectiveCloudActive ??
    (gateAllowed && !budgetBlocked && mode !== 'local' && cfg?.cloudEnabled && cfg?.cloudConfigured && cfg?.cloudConsent)
  );
  const downgradePending = hasPendingPrivacyDowngrade();

  if (data) {
    state.streamingConfig = data.streamingCaptions || { enabled: false };
    const localOk = Boolean(data.ollamaOnline && data.modelInstalled);
    const ver = data.appVersion ? ` · v${data.appVersion}` : '';
    if (providerSyncIssue) {
      $('apiStatus').textContent = providerSyncIssue.kind === 'unconfirmed_revocation'
        ? `⚠ Revogação não confirmada · envios bloqueados${ver}`
        : `⚠ Estado da nuvem não confirmado · envios bloqueados${ver}`;
      $('apiStatus').className = 'badge error';
    } else if (downgradePending) {
      $('apiStatus').textContent = `⏳ Confirmando revogação de nuvem...${ver}`;
      $('apiStatus').className = 'badge';
    } else if (cloudActive) {
      const cloudModel = cfg.cloud?.model || 'groq';
      $('apiStatus').textContent = syntheticValidationOnly
        ? (mode === 'hybrid'
          ? `● Validação sintética · Groq (${cloudModel}) + local${ver}`
          : `● Validação sintética · Groq (${cloudModel})${ver}`)
        : mode === 'hybrid'
        ? `● Híbrido · Groq (${cloudModel}) + local${ver}`
        : `● Nuvem · Groq (${cloudModel})${ver}`;
      $('apiStatus').className = 'badge online';
    } else if (!data.ollamaOnline) {
      $('apiStatus').textContent = '⚠ Ollama desligado';
      $('apiStatus').className = 'badge error';
    } else if (!data.modelInstalled) {
      $('apiStatus').textContent = `⚠ Instale ${data.model}`;
      $('apiStatus').className = 'badge error';
    } else {
      $('apiStatus').textContent = `● IA local · ${data.model}${ver}`;
      $('apiStatus').className = `badge ${localOk ? 'online' : 'error'}`;
    }
  } else if (providerSyncIssue) {
    $('apiStatus').textContent = providerSyncIssue.kind === 'unconfirmed_revocation'
      ? '⚠ Revogação não confirmada · envios bloqueados'
      : '⚠ Estado da nuvem não confirmado · envios bloqueados';
    $('apiStatus').className = 'badge error';
  }

  const chip = $('privacyChip');
  if (chip) {
    chip.textContent = providerSyncIssue
      ? (providerSyncIssue.kind === 'unconfirmed_revocation'
        ? '⚠ Revogação pendente · nuvem não confirmada'
        : '⚠ Sincronização de nuvem pendente · bloqueado')
      : downgradePending
      ? '⏳ Revogando nuvem · novos envios aguardando'
      : gate.privateBeta && cloudActive ? (cfg.openInterview ? 'Preparadas + Groq · Ollama em reserva' : 'Beta privada ativa · Groq + Ollama')
      : gate.privateBeta && cfg.cloudConsent && mode === 'hybrid' ? 'Beta privada · fallback local'
      : cloudActive
      ? (syntheticValidationOnly
        ? '☁ Validação sintética · conceitos genéricos no Groq'
        : mode === 'hybrid' ? '☁ Híbrido · conceitos genéricos no Groq' : '☁ Nuvem · conceitos genéricos no Groq')
      : '⌂ IA 100% local';
  }

  if (!cfg) return;
  const canSyncControls = syncControls && providerControlPending === 0 && !providerSyncIssue;
  const scope = $('llmConsentScope');
  if (scope && cfg?.disclosure) scope.textContent = cfg.disclosure.summary + ' ' + cfg.disclosure.limitations;
  const cloudModelSelect = $('llmCloudModel');
  const selectedCloudModel = cfg.cloud?.model || 'openai/gpt-oss-20b';
  if (cloudModelSelect && ![...cloudModelSelect.options].some(o => o.value === selectedCloudModel)) {
    const opt = document.createElement('option');
    opt.value = selectedCloudModel;
    opt.textContent = selectedCloudModel;
    cloudModelSelect.append(opt);
  }
  if (canSyncControls) {
    const cloudOption = $('llmMode')?.querySelector('option[value="cloud"]');
    if (cloudOption) cloudOption.disabled = Boolean(gate.privateBeta);
    if ($('llmMode') && $('llmMode').value !== mode) $('llmMode').value = mode;
    if (cloudModelSelect) cloudModelSelect.value = selectedCloudModel;
    if ($('llmCloudConsent')) $('llmCloudConsent').checked = Boolean(cfg.cloudConsent);
  }

  const badge = $('llmProviderStateBadge');
  if (badge) {
    badge.textContent = providerSyncIssue
      ? (providerSyncIssue.kind === 'unconfirmed_revocation'
        ? 'Revogação não confirmada no servidor'
        : 'Estado do servidor não confirmado')
      : downgradePending
      ? 'Revogando acesso em nuvem...'
      : gate.privateBeta && cloudActive ? 'Beta privada ativa · Groq + Ollama'
      : gate.privateBeta && cfg.cloudConsent && mode === 'hybrid' ? 'Beta privada · fallback local'
      : cloudActive
      ? (syntheticValidationOnly
        ? 'Validação sintética ativa (sem liberação de produção)'
        : mode === 'hybrid' ? 'Híbrido ativo (Groq + local)' : 'Nuvem ativa (conceitos genéricos)')
      : mode === 'local'
      ? 'Somente local'
      : !gateAllowed
      ? 'Nuvem bloqueada (gate V1-RF-026)'
      : budgetBlocked
      ? 'Nuvem bloqueada (orçamento inválido)'
      : 'Nuvem aguardando autorização';
    badge.className = `badge ${providerSyncIssue ? 'error' : downgradePending ? '' : cloudActive ? 'online' : (!gateAllowed && mode !== 'local' ? 'error' : '')}`;
  }

  const summary = $('llmProviderSummary');
  if (summary) {
    const localLabel = `Local: ${cfg.local?.model || data?.model || 'ollama'} (${data?.ollamaOnline ? 'online' : 'offline'})`;
    const pendingGateItems = [];
    if (gate.verifiedSecurityEvidence !== true) pendingGateItems.push('evidência V1-RF-026 pendente');
    if (gate.ownerReleaseAuthorized !== true) pendingGateItems.push('aprovação do mantenedor pendente');
    if (gate.codeReleaseAuthorized !== true) pendingGateItems.push('gate de release fechado');
    const gateLabel = gate.privateBeta ? 'beta privada habilitada, produção bloqueada' : gate.productionReleaseAllowed === true
      ? 'liberação de produção autorizada (V1-RF-026 verificado)'
      : syntheticValidationOnly
      ? `validação sintética controlada (modo generic; liberação permanente de produção pendente: ${pendingGateItems.join(', ')})`
      : (gateAllowed && gate.syntheticTestOverride === true)
      ? `modo de teste sintético (${pendingGateItems.join(', ') || 'sem liberação de produção'})`
      : `bloqueado pelo gate de segurança (V1-RF-026: ${pendingGateItems.join(', ')})`;
    const serverCloud = cfg.cloudEnabled
      ? (cfg.cloudConfigured ? 'habilitado e chave configurada no servidor' : 'habilitado, mas sem GROQ_API_KEY válida no servidor')
      : 'desabilitado no servidor (LLM_CLOUD_ENABLED=0)';
    const consentLabel = providerSyncIssue
      ? (providerSyncIssue.serverKnown
        ? `revogação pendente (servidor ainda reporta ${cfg.mode}/${cfg.cloudConsent ? 'consentimento ativo' : 'sem consentimento'})`
        : 'estado do servidor não confirmado (sem resposta)')
      : (cfg.cloudConsent ? 'consentimento ativo' : 'sem consentimento');
    const circuitText = cfg.circuit?.state === 'open'
      ? ` · Circuito Groq aberto (${Math.max(1, Math.ceil((cfg.circuit.retryAfterMs || 0) / 1000))}s${cfg.circuit.lastFailureCategory ? ` · ${cfg.circuit.lastFailureCategory}` : ''})`
      : '';
    const budget = cfg.budget;
    const pricingDateTag = budget?.pricingDate ? `, tabela ${budget.pricingDate}` : '';
    const costText = budget && budget.configInvalid
      ? ' · Orçamento de sessão inválido (fail-closed: 0 req)'
      : budget && (budget.completedRequests > 0 || budget.maxUsd || budget.maxRequests)
      ? ` · Sessão nuvem (estimado${pricingDateTag}, zera ao reiniciar): ${budget.completedRequests}${budget.maxRequests ? `/${budget.maxRequests}` : ''} req · $${Number(budget.spentUsd || 0).toFixed(5)}${budget.maxUsd ? ` de $${budget.maxUsd}` : ''}`
      : '';
    const effective = cloudActive ? mode : 'local';
    const route = cloudActive ? `Groq ${cfg.cloud?.model} + Ollama` : 'Ollama';
    const status = `Desejado: ${mode} · Efetivo: ${effective} (${route}) · Beta privada: ${gate.privateBeta ? 'habilitada' : 'desativada'} · Chave: ${cfg.credentialConfigured ? 'configurada' : 'ausente ou inválida'}`;
    const recent = gate.privateBeta ? ` · Groq (última tentativa): ${cfg.availability === 'unknown' ? 'sem teste' : cfg.availability} · Último fallback: ${cfg.lastFallback || 'nenhum'}` : '';
    summary.textContent = `${status}${recent} · ${localLabel} · Groq: ${gateLabel} · ${serverCloud} · ${consentLabel}${circuitText}${costText}.`;
  }
}

async function refreshProviderHealth() {
  const initSeq = providerControlSeq;
  try {
    const [healthData, llmCfg] = await Promise.all([
      api('/api/health'),
      api('/api/llm/config').catch(() => null),
    ]);
    const canApplyInitialCfg = providerControlSeq === initSeq && providerControlPending === 0 && !providerSyncIssue;
    renderProviderStatus(healthData, canApplyInitialCfg ? llmCfg : null, { syncControls: canApplyInitialCfg });
  } catch {
    if (!providerSyncIssue) {
      $('apiStatus').textContent = '⚠ Servidor indisponível';
      $('apiStatus').className = 'badge error';
    }
  }
}

let providerControlSeq = 0;
let providerControlPending = 0;
let cloudActivationPendingCount = 0;
let desiredProviderControls = null;
let providerSyncIssue = null;
let providerControlQueue = Promise.resolve();

function readProviderControls() {
  return {
    mode: $('llmMode')?.value || 'local',
    cloudConsent: Boolean($('llmCloudConsent')?.checked),
    cloudModel: $('llmCloudModel')?.value || 'openai/gpt-oss-20b',
  };
}

function renderProviderFeedback(updated, { prefix = '' } = {}) {
  const feedback = $('llmProviderFeedback');
  if (!feedback) return;
  const gate = updated.securityGate || {};
  const gateAllowed = gate.effectiveAllowed === true;
  const budgetBlocked = Boolean(updated.budgetConfigInvalid || updated.budget?.configInvalid);
  const ready = Boolean(updated.effectiveCloudActive);
  const body = updated.mode === 'local'
    ? 'Modo local ativo: todas as respostas permanecem 100% locais no Ollama.'
    : !gateAllowed
    ? 'Ativação em nuvem bloqueada pelo gate de segurança (V1-RF-026 — aguardando evidência de segurança verificada e autorização do mantenedor). Operando 100% em modo local.'
    : budgetBlocked
    ? 'Configuração de orçamento de sessão inválida (fail-closed). Operando em modo local.'
    : gate.privateBeta && updated.cloudConsent && !ready
    ? `Beta privada em modo local: ${updated.limit || updated.circuit?.lastFailureCategory || 'provedor indisponível'}.`
    : ready
    ? `Modo ${updated.mode} ativo com consentimento${gate.syntheticValidationSession && !gate.productionReleaseAllowed ? ' (validação sintética controlada — sem liberação permanente de produção)' : gate.syntheticTestOverride && !gate.productionReleaseAllowed ? ' (teste sintético)' : ''}: apenas conceitos genéricos reconhecidos usam prompt padronizado no Groq (${updated.cloud.model}); dados pessoais, código e perguntas ambíguas permanecem locais.`
    : !updated.cloudEnabled
    ? 'Nuvem segue desativada no servidor (defina LLM_CLOUD_ENABLED=1 e GROQ_API_KEY no servidor). Operando em modo local.'
    : !updated.cloudConfigured
    ? 'GROQ_API_KEY válida não está configurada no servidor. Operando em modo local.'
    : 'Marque o consentimento acima para autorizar o envio de conceitos genéricos ao Groq. Operando em modo local.';
  feedback.replaceChildren(document.createTextNode(`${prefix}${body}`));
  feedback.hidden = false;
}

function renderProviderSyncError(issue) {
  const feedback = $('llmProviderFeedback');
  if (!feedback) return;
  const detail = issue.kind === 'unconfirmed_revocation'
    ? `${issue.error} O servidor ainda não confirmou a desativação da nuvem; novas respostas estão bloqueadas para impedir envios indevidos. `
    : `${issue.error} Não foi possível confirmar o estado atual da nuvem no servidor; novas respostas estão bloqueadas até reconciliar. `;
  const retryBtn = document.createElement('button');
  retryBtn.type = 'button';
  retryBtn.id = 'llmProviderRetryBtn';
  retryBtn.className = 'ghost';
  retryBtn.textContent = issue.kind === 'unconfirmed_revocation' ? 'Tentar revogar novamente' : 'Reconciliar com servidor';
  retryBtn.addEventListener('click', () => { void reconcileProviderStatus(); });
  feedback.replaceChildren(document.createTextNode(detail), retryBtn);
  feedback.hidden = false;
}

function reconcileProviderStatus() {
  if (!providerSyncIssue) return Promise.resolve();
  if (providerSyncIssue.kind === 'unconfirmed_revocation') {
    return applyProviderControls(providerSyncIssue.desired);
  }
  const seq = ++providerControlSeq;
  providerControlPending++;
  providerControlQueue = providerControlQueue.catch(() => {}).then(async () => {
    try {
      const reconciled = await api('/api/llm/config');
      providerControlPending = Math.max(0, providerControlPending - 1);
      state.llmConfig = reconciled;
      if (seq === providerControlSeq) {
        providerSyncIssue = null;
        renderProviderStatus(null, reconciled, { syncControls: true });
        renderProviderFeedback(reconciled, { prefix: 'Estado reconciliado com o servidor: ' });
      }
    } catch (error) {
      providerControlPending = Math.max(0, providerControlPending - 1);
      if (seq === providerControlSeq) {
        providerSyncIssue = {
          kind: 'ambiguous_sync',
          desired: desiredProviderControls,
          serverKnown: false,
          error: error.message || 'Não foi possível reconciliar com o servidor.',
        };
        renderProviderStatus(null, null, { syncControls: false });
        renderProviderSyncError(providerSyncIssue);
      }
    }
  });
  return providerControlQueue;
}

function applyProviderControls(overridePayload = null) {
  const seq = ++providerControlSeq;
  const payload = overridePayload ? { ...overridePayload } : readProviderControls();
  desiredProviderControls = payload;
  const isDowngradeIntent = wantsCloudDisabled(payload);
  const isActivationIntent = !isDowngradeIntent;
  const hadCloudOrActivation = isServerCloudPossiblyActive(state.llmConfig) || cloudActivationPendingCount > 0 || Boolean(providerSyncIssue);

  providerControlPending++;
  if (isActivationIntent) cloudActivationPendingCount++;

  if (isDowngradeIntent && hadCloudOrActivation) {
    if (state.gen) state.gen.abort.abort();
    renderProviderStatus(null, null, { syncControls: false });
  }

  providerControlQueue = providerControlQueue.catch(() => {}).then(async () => {
    let settled = false;
    const settleCounters = () => {
      if (settled) return;
      settled = true;
      providerControlPending = Math.max(0, providerControlPending - 1);
      if (isActivationIntent) cloudActivationPendingCount = Math.max(0, cloudActivationPendingCount - 1);
    };

    // Never dispatch an older queued cloud activation if a newer privacy downgrade already superseded it.
    if (isActivationIntent && seq < providerControlSeq && wantsCloudDisabled(desiredProviderControls)) {
      settleCounters();
      return;
    }

    const isPrivacyDowngrade = isDowngradeIntent && (
      isServerCloudPossiblyActive(state.llmConfig) ||
      hadCloudOrActivation ||
      Boolean(providerSyncIssue)
    );

    try {
      const updated = await api('/api/llm/config', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(payload),
      });
      settleCounters();
      state.llmConfig = updated;
      if (seq === providerControlSeq) {
        providerSyncIssue = null;
        renderProviderStatus(null, updated, { syncControls: true });
        renderProviderFeedback(updated);
      }
    } catch (error) {
      let reconciled = null;
      let reconcileFailed = false;
      try {
        reconciled = await api('/api/llm/config');
      } catch {
        reconcileFailed = true;
      }
      settleCounters();
      if (reconciled) state.llmConfig = reconciled;
      if (seq !== providerControlSeq) return;

      if (isPrivacyDowngrade) {
        const downgradeConfirmed = Boolean(
          reconciled &&
          (payload.mode === 'local' ? reconciled.mode === 'local' : !reconciled.cloudConsent) &&
          !reconciled.effectiveCloudActive
        );
        if (downgradeConfirmed) {
          providerSyncIssue = null;
          renderProviderStatus(null, reconciled, { syncControls: true });
          renderProviderFeedback(reconciled);
          return;
        }
        providerSyncIssue = {
          kind: 'unconfirmed_revocation',
          desired: payload,
          serverKnown: !reconcileFailed,
          error: error.message || 'Não foi possível confirmar a revogação de nuvem no servidor.',
        };
        renderProviderStatus(null, reconciled, { syncControls: false });
        renderProviderSyncError(providerSyncIssue);
        return;
      }

      if (!reconcileFailed && reconciled) {
        const appliedDespiteError =
          reconciled.mode === payload.mode &&
          Boolean(reconciled.cloudConsent) === Boolean(payload.cloudConsent) &&
          (reconciled.cloud?.model || '') === payload.cloudModel;
        providerSyncIssue = null;
        renderProviderStatus(null, reconciled, { syncControls: true });
        if (appliedDespiteError) {
          renderProviderFeedback(reconciled, {
            prefix: 'Resposta perdida durante a atualização, mas a reconciliação confirmou o estado atual no servidor: ',
          });
        } else {
          const feedback = $('llmProviderFeedback');
          if (feedback) {
            feedback.replaceChildren(document.createTextNode(error.message || 'Não foi possível atualizar a configuração de provedor.'));
            feedback.hidden = false;
          }
        }
        return;
      }

      providerSyncIssue = {
        kind: 'ambiguous_sync',
        desired: payload,
        serverKnown: false,
        error: error.message || 'Não foi possível confirmar o estado do provedor no servidor.',
      };
      renderProviderStatus(null, null, { syncControls: false });
      renderProviderSyncError(providerSyncIssue);
    }
  });
  return providerControlQueue;
}

for (const id of ['llmMode', 'llmCloudModel', 'llmCloudConsent']) {
  $(id)?.addEventListener('change', () => { void applyProviderControls(); });
}

$('cancelAskBtn')?.addEventListener('click', () => {
  if (!state.gen) return;
  state.gen.userCancelled = true;
  state.gen.abort.abort();
  message('Geração cancelada.');
});

let lastHealthCheckAt = 0;
function scheduleLocalHealthRefresh({ minIntervalMs = 15_000 } = {}) {
  if (document.hidden || providerControlPending > 0) return;
  const now = Date.now();
  if (now - lastHealthCheckAt < minIntervalMs) return;
  lastHealthCheckAt = now;
  void refreshProviderHealth();
}
document.addEventListener('visibilitychange', () => {
  if (!document.hidden) scheduleLocalHealthRefresh({ minIntervalMs: 15_000 });
});
setInterval(() => scheduleLocalHealthRefresh({ minIntervalMs: 25_000 }), 30_000);

lastHealthCheckAt = Date.now();
refreshProviderHealth();

// O Whisper só é carregado ao iniciar uma captura; abrir a página não inicia trabalho de IA.

// Perfil só é aplicado por ação explícita e não sobrescreve edição da aba.
$('loadGeneralPlaybook').addEventListener('click', async () => {
  const status = $('playbookLibraryStatus');
  if ($('playbook').value.trim()) {
    status.textContent = 'O campo já contém um roteiro. Limpe-o primeiro para carregar a base geral.';
    return;
  }
  const button = $('loadGeneralPlaybook');
  const revision = invalidatePreparation();
  button.disabled = true;
  status.textContent = 'Carregando respostas gerais...';
  try {
    const library = await api('/api/playbook/general');
    if (revision !== preparationRevision || $('playbook').value.trim()) return;
    $('playbook').value = library.text;
    $('reusablePlaybook').checked = true;
    playbookJob = null;
    state.gate.clear();
    updatePlaybookScope();
    markManualPreparationEdit();
    status.textContent = 'Base geral carregada. Revise os exemplos e complemente somente com fatos confirmados.';
  } catch (error) {
    if (revision === preparationRevision) status.textContent = error.message;
  } finally {
    button.disabled = false;
  }
});
async function loadConfiguredProfile() {
  const button = $('loadConfiguredProfile'); button.disabled = true;
  const revision = invalidatePreparation();
  try {
    const { profile } = await api('/api/preparation');
    if (revision !== preparationRevision) return;
    state.gate.clear();
    resumeTailoring.reset();
    let count = 0;
    for (const field of ['resume', 'job', 'playbook']) {
      if (!$(field).value.trim()) {
        $(field).value = profile[field];
        if (field === 'playbook') {
          playbookJob = profile.job.trim();
          $('reusablePlaybook').checked = false;
        }
        count++;
      }
    }
    updatePlaybookScope();
    opportunityController.renderAll();
    setSettingsApplyReady({
      ready: count > 0,
      packageName: count > 0 ? 'Perfil configurado' : '',
      badgeText: 'Pronto para aplicar',
      statusText: count > 0
        ? `${count} campos preenchidos. Campos já preenchidos foram preservados. Revise e clique em Aplicar ajustes.`
        : 'Nenhum campo vazio para preencher. Revise os dados abaixo e clique em Aplicar ajustes.',
    });
  } catch (error) {
    setSettingsApplyReady({ ready: false, packageName: '', statusText: error.message });
  }
  finally { button.disabled = false; }
}
$('loadConfiguredProfile').addEventListener('click', loadConfiguredProfile);

let activeProfileBinding = '';
let activeProfileResumeSnapshot = '';
const currentProfileBinding = () => (
  activeProfileBinding && String($('resume')?.value || '').trim() === activeProfileResumeSnapshot
    ? activeProfileBinding
    : ''
);

function applyImportedProfile(profile, name, binding = '') {
  state.gate.clear();
  resumeTailoring.reset();
  const fields = ['resume', 'job', 'playbook', 'style'].filter(field => profile[field] !== undefined);
  const activeBefore = opportunityController.getActiveOpportunity();
  for (const field of fields) $(field).value = profile[field];
  activeProfileBinding = binding || '';
  activeProfileResumeSnapshot = activeProfileBinding ? String($('resume').value || '').trim() : '';
  if (profile.job !== undefined) {
    const matchesActive = activeBefore && String(profile.job).trim() === String(activeBefore.description || '').trim();
    if (!matchesActive) {
      opportunityController.clearActiveSelection({ preserveJobInput: true, silent: true });
    } else {
      opportunityController.renderAll();
    }
  } else {
    opportunityController.renderAll();
  }
  if (profile.playbook !== undefined) {
    playbookJob = $('job').value.trim();
    $('reusablePlaybook').checked = false;
  }
  updatePlaybookScope();
  const readableName = formatProfilePackageName(name);
  setSettingsApplyReady({
    ready: true,
    packageName: readableName,
    badgeText: 'Pronto para aplicar',
    statusText: `${fields.length} ${fields.length === 1 ? 'campo importado' : 'campos importados'}. Revise abaixo e clique em Aplicar ajustes.`,
  });
  if (studio.getActiveModule() !== 'settings') {
    studio.navigateTo('settings', { focusMain: false, scrollTop: true });
  }
}

$('loadFullstackProfile').addEventListener('click', async () => {
  const button = $('loadFullstackProfile'); button.disabled = true;
  const revision = invalidatePreparation();
  try {
    const response = await fetch('/api/profile/default', { cache: 'no-store' });
    if (!response.ok) throw new Error('Não foi possível carregar o perfil privado padrão.');
    const binding = response.headers.get('x-interviewlab-profile-binding') || '';
    const profile = parseProfilePackage(await response.text());
    if (revision === preparationRevision) applyImportedProfile(profile, 'Perfil privado padrão', binding);
  } catch (error) {
    if (revision === preparationRevision) setSettingsApplyReady({ ready: false, packageName: '', statusText: error.message });
  } finally { button.disabled = false; }
});

$('profileFile').addEventListener('change', async event => {
  const input = event.currentTarget;
  const file = input.files?.[0];
  if (!file) return;
  const revision = invalidatePreparation();
  try {
    const profile = parseProfilePackage(await file.text());
    if (revision !== preparationRevision) return;
    applyImportedProfile(profile, file.name);
  } catch (error) {
    setSettingsApplyReady({ ready: false, packageName: '', statusText: error.message });
  } finally { input.value = ''; }
});

function syncProfileDownloadControl() {
  const select = $('profilePackageSelect');
  const link = $('profileDownloadLink');
  if (!select || !link) return;
  const selectedId = select.value;
  if (!selectedId) {
    link.href = '#';
    link.setAttribute('aria-disabled', 'true');
    link.removeAttribute('download');
    return;
  }
  link.href = '/api/profiles/' + encodeURIComponent(selectedId);
  link.setAttribute('download', selectedId);
  link.setAttribute('aria-disabled', 'false');
}

$('profilePackageSelect')?.addEventListener('change', syncProfileDownloadControl);

fetch('/api/profiles', { cache: 'no-store' }).then(r => r.ok ? r.json() : []).then(profiles => {
  const select = $('profilePackageSelect');
  if (!select || !Array.isArray(profiles)) return;
  select.replaceChildren();
  if (!profiles.length) {
    const emptyOpt = document.createElement('option');
    emptyOpt.value = '';
    emptyOpt.textContent = 'Nenhum pacote disponível';
    select.append(emptyOpt);
    select.disabled = true;
    syncProfileDownloadControl();
    return;
  }
  select.disabled = false;
  for (const profile of profiles) {
    const opt = document.createElement('option');
    opt.value = profile.id;
    opt.textContent = formatProfilePackageName(profile.name || profile.id);
    select.append(opt);
  }
  syncProfileDownloadControl();
}).catch(() => {
  syncProfileDownloadControl();
});

function refreshTurnSummary() {
  const count = state.answers.length;
  $('turnCounterBadge').textContent = count + (count === 1 ? ' turno' : ' turnos');
  $('copilotTelemetryTurns').textContent = count + (count === 1 ? ' resposta' : ' respostas');
  const latency = state.answers.at(-1)?.firstContentMs;
  $('copilotTelemetryLatency').textContent = Number.isFinite(latency) ? Math.round(latency) + ' ms' : '—';
  if (studio.getActiveModule() === 'history') studio.renderSessionHistory();
}
for (const id of ['conversationAssistToggle', 'copilotAssistQuickToggle']) {
  $(id).addEventListener('change', event => {
    assistEnabled = setConversationAssistEnabled(event.currentTarget.checked);
    syncAssist();
  });
}
$('editQuestionBtn').addEventListener('click', () => {
  $('question').value = state.transcript.at(-1)?.text ?? $('question').value;
  $('question').focus();
});
syncAssist();
const answerPanel = $('answers').closest('.copilot-right-col');
$('expandAnswerBtn').hidden = !document.fullscreenEnabled;
$('expandAnswerBtn').addEventListener('click', async () => {
  try {
    if (document.fullscreenElement === answerPanel) await document.exitFullscreen();
    else await answerPanel.requestFullscreen();
  } catch { message('O navegador não permitiu expandir o painel.'); }
});
document.addEventListener('fullscreenchange', () => {
  const expanded = document.fullscreenElement === answerPanel;
  $('expandAnswerBtn').setAttribute('aria-pressed', String(expanded));
  $('expandAnswerBtn').setAttribute('aria-label', expanded ? 'Sair da tela cheia' : 'Expandir painel de respostas');
});
studio.init();
