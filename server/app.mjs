import { retrieveStory, storyTopic } from './interview-stories.mjs';
import { qualifyContribution } from './contribution.mjs';
import { normalizeInterviewQuestion } from '../shared/interview-normalize.mjs';
import { introReply } from './intro-reply.mjs';
import { interviewBoundary, standaloneQuestion } from './interview-quality.mjs';
import { nextLanguage, switchOnly, languageInstruction } from '../shared/response-language.mjs';
import { roleFitQuestion, careerScope, allowedAnswer, profileSections, profileQuestion, introduction, leadershipQuestion } from './interview-profile.mjs';
import { isTechnicalApproach } from './technical-intent.mjs';
import { isIncompleteInterviewQuestion, isInterviewNarration } from '../shared/interview-input.mjs';
import { behavioralReply } from './behavioral-reply.mjs';
import { companyScopedReply, diagnose, scopeParams, unsupportedClaims } from './company-scope.mjs';
import { screeningReply } from './screening-reply.mjs';
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { readFileSync } from 'node:fs';
import express from 'express';
import { interviewFamily } from '../shared/interview-intent.mjs';
import { normalizeSpeechText } from '../shared/speech.mjs';
import { parseWavHeader } from '../shared/pcm-ring.mjs';
import { runtimeTuning } from './tuning.mjs';
import { conversationReply } from './conversation.mjs';
import { candidateExperienceReply } from './candidate-experience.mjs';
import { buildPreparation, preparedFollowups } from './study.mjs';
import multer from 'multer';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { LocalTranscriber } from './transcriber.mjs';
import { StreamingTranscriber, streamingConfig } from './streaming-asr.mjs';
import { ollamaAnswer, ollamaAnswerStream, ollamaHealth, ollamaWarmup, setSpeechYield, MODEL, CODING_MODEL } from './ollama.mjs';
import { STREAM_LIMITS, assertLlmProvider, classifyErrorCategory, isAbortError } from './llm/provider.mjs';
import { defaultOllamaProvider, parseOllamaNdjsonStream } from './llm/ollama.mjs';
import { createGroqProvider } from './llm/groq.mjs';
import { loadLlmConfig, buildSecurityGateState } from './llm/config.mjs';
import { normalizeConceptInvitation, buildCanonicalCloudMessages, matchCanonicalCloudFollowUp, matchCanonicalCloudTopic } from './llm/privacy.mjs';
import { createLlmRouter } from './llm/router.mjs';
import { NDJSON_HEADERS, beginNdjsonStream, disableNagle, pipeEvents } from './llm/transport.mjs';
import { createRequestId, defaultUsageLogger } from './llm/usage.mjs';
import { compileCSharp, sanityCheckCSharp, MAX_SOURCE_CHARS } from './csharp-check.mjs';
import { prepareRequest, extractHintTerms, classifyQuestion, isGeneralStackQuery } from './context.mjs';
import { matchPrepared, DIRECT_MIN, ASSIST_MIN } from './prepared.mjs';
import { planCoding, buildCodingMessages, buildRepairMessages, needsBackground, CODING_NUM_PREDICT } from './coding.mjs';
import { CODING_LANGUAGES, LANGUAGE_LABEL, parseCodingResponse } from '../shared/coding.mjs';
import { hasUnverifiedMeetingProgress, safeMeetingResponse, meetingClarification, buildMeetingMessages, buildDeepenMessages, MEETING_NUM_PREDICT, DEEPEN_NUM_PREDICT } from './meeting.mjs';
import { MODES, DEFAULT_MODE, MEETING_CONTEXT_LINES, MEETING_LINE_CHARS } from '../shared/meeting.mjs';
import { isQualityEngineeringJob } from '../shared/opportunity.mjs';
import { buildMessages, storyScaffold, SCAFFOLD_MARK, needsVerifiedStory, asksForStory, asksPersonalExperience, experienceGap, gapAnswer, storyUngrounded, unverifiedDetails, claimFigures } from './interview.mjs';
import { isContextualFollowUp, isStoryFollowUp, isScopedRoleFollowUp, isCompatibleAntecedent, resolveFollowUpAntecedent, needsAntecedentClarification, antecedentClarificationReply, isCrossOpportunityAntecedent, isGuardedRefusalAnswer } from '../shared/followup.mjs';
import { isPersonalIntent, personalQuestions, parseInterviewDeepen, parseMeetingDeepen, hasPersonalClaim, unsupportedQuantities, unsupportedImpact, affirmativeSources, canonicalizeNumbers } from '../shared/deepen.mjs';
import { mergePlaybook } from './local-playbook.mjs';
import { log, logContent, logError, seconds, clip } from './log.mjs';
import { localGuard, securityHeaders } from './security.mjs';
import { HttpError, errorHandler, notFound, publicMessage } from './errors.mjs';
import { APP_INSTANCE } from './identity.mjs';
import { CV_PROFILE, DATA_MODE, PERSONAL, COMPANY_ALIASES, CURRENT_COMPANY } from './private-data.mjs';
import { dataset, LEGACY_COMPATIBILITY, missingCandidateReply } from './private-data.mjs';
import { isCandidateRequest, genericCandidateReply } from './generic-candidate.mjs';
import { createCvPdf, sanitizeCv } from './cv-pdf.mjs';
import { refineCvWithAi } from './cv-ai.mjs';
import { analyzeOpportunity, matchCandidateEvidence } from '../shared/cv-analyzer.mjs';
import { validateCvDraft } from '../shared/cv-validator.mjs';
import { buildGeneralPlaybook } from './general-playbook.mjs';
import { preparationSection, scopePlaybookToJob, opportunityReply, extractSectionEntities } from './preparation-reply.mjs';
import { isUnclearQuestion, UNCLEAR_REPLY, sensitiveFactTopic, isCurrentCompensationQuestion, currentCompensationGapAnswer, isVacationAvailabilityQuestion, vacationGapAnswer, factSupported, factGapAnswer, credentialGapReply, detectFalsePremise, technologyGap, factEvidence, explicitNegativeBoundary, explicitNegativeCredential, honestBoundaryReply, formatVerifiedDurationNote } from './candidate-facts.mjs';
import { sanitizeUntrustedText, sanitizeQuestionText, sanitizeHistory, isPromptExtractionRequest, PROMPT_GUARD_REPLY } from './untrusted-input.mjs';
import { requiresBufferedValidation, validatePersonalAnswer, validateConceptualAnswer, createConceptualStreamGuard, PROMPT_LEAK_RE, findUnsupportedCertificationClaim, findEmployerViolation } from './factual-validator.mjs';

const APP_VERSION = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')).version;
const here = path.dirname(fileURLToPath(import.meta.url));
const publicDir = path.join(here, '..', 'public');
const sharedDir = path.join(here, '..', 'shared');
const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 20 * 1024 * 1024, files: 1 } });
const transcriber = new LocalTranscriber();
export const streamingTranscriber = new StreamingTranscriber();
setSpeechYield(() => transcriber.whenIdle(1500));

/** Sessão de código enviada pelo navegador; qualquer coisa fora do formato é ignorada (nunca derruba a requisição). */
function cleanCodingSession(session) {
  if (!session || session.active !== true || !LANGUAGE_LABEL[session.language] || typeof session.problem !== 'string') return null;
  const text = (value, max) => (typeof value === 'string' ? value.slice(0, max) : '');
  return {
    active: true, language: session.language, problem: text(session.problem, 1500),
    clarifications: Array.isArray(session.clarifications) ? session.clarifications.slice(-8).map(c => text(c, 400)).filter(Boolean) : [],
    solution: text(session.solution, 6000), turns: Number.isInteger(session.turns) ? session.turns : 1
  };
}

/** Janela de conversa da reunião enviada pelo navegador: no máximo algumas falas curtas; o resto é descartado. */
function cleanMeetingContext(context) {
  return Array.isArray(context) ? context.filter(line => typeof line === 'string').slice(-MEETING_CONTEXT_LINES).map(line => line.slice(0, MEETING_LINE_CHARS)) : [];
}

/** Últimos turnos (pergunta + resposta) do navegador, para perguntas complementares multi-turno. */
function cleanHistory(history) {
  if (!Array.isArray(history)) return [];
  return history.filter(t => t && typeof t.question === 'string' && typeof t.answer === 'string' && t.question.trim())
    .slice(-6).map(t => ({ question: t.question.trim().slice(0, 300), answer: t.kind === 'guarded' ? '' : t.answer.trim().slice(0, 1200),
      intent: typeof t.intent === 'string' && /^[a-z][a-z0-9_]{2,79}$/.test(t.intent) ? t.intent : '',
      ...(typeof t.storyId === 'string' && /^[a-z0-9:_-]{3,96}$/.test(t.storyId) ? { storyId: t.storyId } : {}),
      ...(t.kind === 'guarded' ? { kind: 'guarded' } : {}) }));
}

function validateAnswerBody(body) {
  const { question, resume = '', job = '', playbook = '', style = '', language = 'en', codingLanguage = 'csharp', codingSession,
    mode = DEFAULT_MODE, meetingContext, meetingTerms = '', history } = body || {};
  const valid = typeof question === 'string' && question.trim() && question.length <= (mode === 'interview' ? 12000 : 3000) &&
    typeof resume === 'string' && resume.length <= 12000 && typeof job === 'string' && job.length <= 8000 &&
    typeof playbook === 'string' && playbook.length <= 13000 && MODES.includes(mode) &&
    typeof style === 'string' && style.length <= 1500 && typeof meetingTerms === 'string' && meetingTerms.length <= 400 &&
    ['en', 'pt'].includes(language) && CODING_LANGUAGES.includes(codingLanguage);
  if (!valid) return null;
  const cleanResume = sanitizeUntrustedText(resume);
  const cleanJob = sanitizeUntrustedText(job);
  const cleanPlaybook = scopePlaybookToJob(sanitizeUntrustedText(playbook), cleanJob, cleanResume);
  const bounded = question.length > 3000 ? question.slice(0, 1400) + ' [...] ' + question.slice(-1590) : question;
  const normalizedQuestion = normalizeSpeechText(mode === 'interview' ? normalizeInterviewQuestion(bounded) : bounded, `${cleanResume}\n${cleanJob}\n${cleanPlaybook}`);
  if (!normalizedQuestion) return null;
  let responseLanguage = language;
  if (mode === 'interview') {
    const locked = ['en','pt'].includes(body.sessionLanguage) ? body.sessionLanguage : null;
    const prior = cleanHistory(history).reduce((state, t) => nextLanguage(t.question, state, language), {});
    responseLanguage = nextLanguage(bounded, { ...prior, locked: locked || prior.locked }, language).language;
  }
  return {
    question: sanitizeQuestionText(mode === 'interview' && responseLanguage === 'en' ? normalizeConceptInvitation(normalizedQuestion) : normalizedQuestion),
    resume: cleanResume,
    job: cleanJob,
    activeCompany: typeof body.activeCompany === 'string' ? body.activeCompany.trim().slice(0, 150) : '',
    playbook: cleanPlaybook,
    style: sanitizeUntrustedText(style),
    language: responseLanguage, codingLanguage, mode,
    codingSession: cleanCodingSession(codingSession), meetingContext: cleanMeetingContext(meetingContext),
    meetingTerms: meetingTerms.replace(/[\r\n]+/g, ' ').trim(), history: sanitizeHistory(cleanHistory(history))
  };
}

/** Reunião é sempre conversa. O usuário escolhe Coding para pedir geração de código. */
const planForMode = plan => params => params.mode === 'meeting' ? null : plan(params);

const meetingMeta = { source: 'meeting', meeting: true, model: null };

/**
 * Coding Mode: o roteador vem ANTES do Prepared Answer Matcher. Devolve null se a pergunta não for de código.
 * Perguntas puramente algorítmicas não levam CV/vaga/playbook; só as que se apoiam na experiência do candidato
 * recebem um trecho curto de contexto.
 */
function routeCoding(params, prepare, plan) {
  const coding = plan(params);
  if (!coding) return null;
  log('CodingDetector', `language=${coding.language} confidence=${coding.confidence.toFixed(2)} kind=${coding.kind}${coding.explicit ? ' (explicit)' : ''}`);
  if (coding.followUp) log('CodingSession', `follow-up #${(params.codingSession?.turns ?? 1) + 1}`);
  else log('CodingSession', 'started');
  if (coding.prepared) {
    log('CodingPrepared', `intent=${coding.prepared.intent} latency=${Math.max(1, Math.round(coding.prepared.latencyMs))}ms`);
    return { coding };
  }
  let background = '';
  if (needsBackground(params.question)) {
    const ctx = prepare(params, { maxChars: 700, intent: 'experience' });
    background = [ctx.resume, ctx.playbook, ctx.job].filter(Boolean).join('\n\n');
  }
  const messages = buildCodingMessages({ question: params.question, language: coding.language, kind: coding.kind, session: params.codingSession, background });
  const tokens = Math.ceil(messages.reduce((n, m) => n + m.content.length, 0) / 4);
  log('CodingContext', `${tokens} tokens${background ? ' (with candidate background)' : ' (no resume/job/playbook)'}`);
  return { coding, request: { messages, numPredict: CODING_NUM_PREDICT, temperature: 0.1 }, tokens };
}

/** Modelo do Coding Mode: modelo dedicado do provedor se disponível; senão cai para o modelo padrão (e a interface avisa). */
export async function resolveCodingModel(provider = defaultOllamaProvider) {
  const defaultModel = provider?.model || MODEL;
  const targetModel = provider?.codingModel || (provider?.id === 'ollama' ? CODING_MODEL : defaultModel);
  if (targetModel === defaultModel) return { model: defaultModel, fallback: false };
  if (typeof provider?.hasModel !== 'function') return { model: targetModel, fallback: false };
  if (await provider.hasModel(targetModel)) return { model: targetModel, fallback: false };
  const pullHint = provider?.capabilities?.localModelPull ? ` Instale com: ollama pull ${targetModel}` : '';
  log('CodingModel', `${targetModel} indisponível em ${provider?.id || 'provider'}: usando ${defaultModel} (fallback).${pullHint}`);
  return { model: defaultModel, fallback: true, wanted: targetModel };
}

/** Inicia a geração com o modelo de código; se ele falhar antes do primeiro byte, repete uma vez com o modelo normal. */
async function startCoding(call, request, chosen, fallbackModel = MODEL) {
  try { return { result: await call({ ...request, model: chosen.model }), chosen }; }
  catch (error) {
    if (chosen.model === fallbackModel || isAbortError(error)) throw error;
    log('CodingModel', `${chosen.model} falhou (${error?.name || 'erro'}): fallback para ${fallbackModel}`);
    return { result: await call({ ...request, model: fallbackModel }), chosen: { model: fallbackModel, fallback: true, wanted: chosen.model } };
  }
}

const codingMeta = (coding, extra = {}) => ({ source: coding.prepared ? 'coding-prepared' : 'coding', coding: true, kind: coding.kind,
  language: coding.language, languageLabel: LANGUAGE_LABEL[coding.language], followUp: coding.followUp, confidence: coding.confidence,
  intent: coding.prepared?.intent, model: null, fallback: false, ...extra });

/** Builds a normalized LlmRequest for interview Q&A while keeping prompt policies outside server/llm/. */
function buildInterviewLlmRequest(prepared, defaultModel) {
  const promptStarted = performance.now();
  const messages = prepared.messages || buildMessages(prepared);
  if (prepared.timing) prepared.timing.promptBuildMs = performance.now() - promptStarted;
  return {
    messages,
    model: prepared.model || defaultModel,
    maxOutputTokens: prepared.maxOutputTokens ?? prepared.numPredict ?? (prepared.mode === 'code' ? 500 : 260),
    temperature: prepared.temperature ?? 0.2,
    purpose: 'answer',
    privacy: 'local-only',
  };
}

function logProviderTimingStats(stats, providerId = 'ollama') {
  if (!stats) return;
  if (Number.isFinite(stats.loadMs)) {
    log('LlmEval', `provider=${providerId} prompt=${stats.promptTokens ?? 0} tok em ${seconds(stats.promptMs ?? 0)}` +
      ` · load=${seconds(stats.loadMs)} · gen=${stats.evalTokens ?? 0} tok em ${seconds(stats.evalMs ?? 0)}`);
    return;
  }
  log('LlmEval', `provider=${providerId} promptMs=${stats.promptMs ?? '?'} evalMs=${stats.evalMs ?? '?'} totalMs=${stats.totalMs ?? '?'}`);
}

/**
 * Server-side classification metadata used by the fail-closed cloud privacy policy.
 * Never trusts client-supplied privacy flags.
 */
function buildAnswerPrivacyMeta({ params, prepared, found, previous, buffered }) {
  const isPersonal = isPersonalIntent(prepared.intent) ||
    Boolean(sensitiveFactTopic(params.question)) ||
    asksPersonalExperience(params.question) ||
    asksForStory(params.question) ||
    Boolean(buffered);
  const followUpIsPersonal = Boolean(previous && isPersonalTurn(previous, matchPrepared));
  const history = Array.isArray(params.history) ? params.history : [];
  const historyHasPersonal = history.some(turn => (
    Boolean(interviewFamily(turn?.question)) || turn?.kind === 'personal' ||
    turn?.kind === 'guarded' ||
    isPersonalIntent(turn?.intent) ||
    Boolean(sensitiveFactTopic(turn?.question || '')) ||
    asksPersonalExperience(turn?.question || '') ||
    asksForStory(turn?.question || '')
  ));
  const hasCandidateContext = Boolean(prepared.resume || prepared.playbook || prepared.job || found);
  const noEvidence = Boolean(
    (isPersonalIntent(prepared.intent) || asksForStory(params.question) || asksPersonalExperience(params.question)) &&
    !roleFitQuestion(params.question) &&
    !String(prepared.resume || '').trim() &&
    !String(prepared.playbook || '').trim() &&
    !found &&
    !prepared.storyId
  );
  return {
    purpose: 'answer',
    excerpts: { fit: roleFitQuestion(params.question), reference: found?.mode === 'assist' ? found.answer : '', career: careerScope(params.question), profile: profileQuestion(params.question), intro: introduction(params.question),
      followUpIsPersonal, noEvidence, sections: prepared.sections, resume: prepared.resume, job: roleFitQuestion(params.question) ? params.job : prepared.job, playbook: prepared.playbook, previous },
    interview: params.mode === 'interview',
    intent: prepared.intent,
    isPersonal,
    isSensitiveFact: Boolean(sensitiveFactTopic(params.question)),
    asksPersonalExperience: asksPersonalExperience(params.question),
    asksForStory: asksForStory(params.question),
    requiresBufferedValidation: Boolean(buffered),
    hasPreparedAnswer: Boolean(found),
    hasCandidateContext,
    hasPreviousTurn: Boolean(previous),
    followUpIsPersonal,
    historyHasPersonal,
    history,
    previousIntent: previous?.intent || null,
    previousQuestion: previous?.question || null,
    previousAnswer: previous?.answer || null,
  };
}

function buildCloudMessagesIfEligible(meta, { params, previous }) {
  if (
    meta.purpose === 'answer' &&
    (meta.intent === 'concept' || meta.intent === 'general') &&
    !meta.isPersonal &&
    !meta.followUpIsPersonal &&
    !meta.hasCandidateContext
  ) {
    if (previous) {
      if (meta.historyHasPersonal) return null;
      const followUpTopic = matchCanonicalCloudFollowUp(params.question, {
        previousQuestion: previous.question,
        previousAnswer: previous.answer,
        previousIntent: previous.intent,
        history: meta.history,
      }, params.language);
      if (!followUpTopic) return null;
      return buildCanonicalCloudMessages({ canonicalTopic: followUpTopic, language: params.language });
    }
    const canonicalTopic = matchCanonicalCloudTopic(params.question, params.language);
    if (!canonicalTopic) return null;
    return buildCanonicalCloudMessages({ canonicalTopic, language: params.language });
  }
  return null;
}

function buildCodingPrivacyMeta(params, routed) {
  const codingNeedsBackground = needsBackground(params.question);
  return {
    purpose: 'coding',
    codingNeedsBackground,
    hasPrivateCodingSession: Boolean(params.codingSession),
    isPersonal: codingNeedsBackground,
  };
}

/**
 * Resolves the active LLM provider for createApp().
 * Production defaults to defaultOllamaProvider; custom llmProvider is used directly;
 * legacy test overrides (`answer`/`answerStream`/`health`) are bridged cleanly onto the same contract.
 */
function resolveLlmProvider({ llmProvider, answer, answerStream, health }) {
  if (llmProvider) {
    assertLlmProvider(llmProvider);
    return { provider: llmProvider, isLegacyBridge: false };
  }
  const hasLegacyOverrides = answer !== undefined || answerStream !== undefined || health !== undefined;
  if (!hasLegacyOverrides) return { provider: defaultOllamaProvider, isLegacyBridge: false };
  const base = defaultOllamaProvider;
  const legacyGenerate = answer || ollamaAnswer;
  const legacyStream = answerStream || ollamaAnswerStream;
  const legacyHealth = health || ollamaHealth;
  return {
    isLegacyBridge: true,
    provider: {
      id: base.id,
      kind: base.kind,
      model: base.model,
      codingModel: base.codingModel,
      async health(opts) {
        const state = await legacyHealth(opts);
        return {
          ok: Boolean(state?.online && state?.modelInstalled),
          online: Boolean(state?.online),
          modelInstalled: Boolean(state?.modelInstalled),
          provider: base.id,
          model: base.model,
        };
      },
      hasModel(name, opts) { return base.hasModel(name, opts); },
      async generate(request, { signal, legacyParams } = {}) {
        const started = performance.now();
        const text = await legacyGenerate(legacyParams ?? request, { signal });
        return {
          text: typeof text === 'string' ? text : String(text ?? ''),
          provider: base.id,
          model: request.model || base.model,
          finishReason: 'stop',
          usage: null,
          providerStats: null,
          totalMs: performance.now() - started,
        };
      },
      async stream(request, { signal, legacyParams } = {}) {
        const rawBody = await legacyStream(legacyParams ?? request, { signal });
        return parseOllamaNdjsonStream(rawBody, {
          provider: base.id,
          model: request.model || base.model,
          signal,
        });
      },
      warmup: base.warmup,
    },
  };
}

/** Recorta o contexto e registra o que será enviado ao modelo. */
function prepareAndLog(prepare, params, options) {
  const prepared = prepare(params, options);
  const c = prepared.context;
  logContent('Question', prepared.question);
  log('Context', `${prepared.intent}/${prepared.mode} · ${c.chars} chars / ~${c.tokens} tokens ` +
    `(de ${c.fullChars} chars no total) · preparo ${prepared.prepMs.toFixed(1)}ms`);
  return prepared;
}

const PERSONAL_STORY_INTENT_RE = /^(?:screening_\d+|cross_layer_defect|slow_procedure|mistake_story|challenging_feature|backend_feature|independent_work|background_job|legacy_modern_coexistence|production_issue_boundary|leading_team|career_journey|current_|previous_|employer_|candidate_information|strengths|weaknesses|another_development_area|ai_assisted_engineering|deadline_story|database_experience|financial_project|persistent_)/;
const FIRST_PERSON_STORY_ANSWER_RE = /\b(?:situation:|task:|action:|result:|i traced|i investigated|i fixed|i built|i resolved|i debugged|i identified|eu investiguei|eu resolvi|eu corrigi|eu identifiquei|trabalhei em|no projeto)\b/i;

function isPersonalTurn(turn, match = matchPrepared) {
  if (!turn) return false;
  const rootQuestion = String(turn.rootQuestion || turn.question || '');
  const intent = String(turn.intent || '');
  const rootIntent = String(turn.rootIntent || intent);
  if (turn.kind === 'personal') return true;
  if (isPersonalIntent(intent) || isPersonalIntent(rootIntent)) return true;
  if (PERSONAL_STORY_INTENT_RE.test(intent) || PERSONAL_STORY_INTENT_RE.test(rootIntent)) return true;
  if (Boolean(interviewFamily(rootQuestion)) || Boolean(storyTopic(rootQuestion)) || Boolean(sensitiveFactTopic(rootQuestion))) return true;
  if (asksPersonalExperience(rootQuestion) || asksForStory(rootQuestion) || profileQuestion(rootQuestion)) return true;
  const known = match?.(rootQuestion);
  if (known?.kind === 'personal') return true;
  const rootClass = classifyQuestion(rootQuestion);
  if (isPersonalIntent(rootClass)) return true;
  if (/\b(?:you|your|yourself|voc[êe]|seu|sua|seus|suas)\b/i.test(rootQuestion) && rootClass !== 'concept' && rootClass !== 'coding' && !isTechnicalApproach(rootQuestion)) return true;
  if (rootClass !== 'concept' && rootClass !== 'coding' && FIRST_PERSON_STORY_ANSWER_RE.test(String(turn.answer || ''))) return true;
  return false;
}

/**
 * Pergunta complementar ("Give me an example.") com turno anterior: nunca vai ao banco de respostas prontas nem é
 * classificada sozinha. O trecho de CV/playbook é buscado com a pergunta anterior + a nova, e o prompt leva o turno anterior.
 */
const followUpOf = params => {
  if (params.mode === 'meeting' || !params.history.length) return null;
  const activeHistory = params.history.filter(turn => !isCrossOpportunityAntecedent(turn, params));
  if (!activeHistory.length) return null;
  const last = resolveFollowUpAntecedent(params.question, activeHistory, matchPrepared);
  if (!last) return null;
  const personal = isPersonalTurn(last, matchPrepared);
  const personalQuestion = /^(?:have you|how did you|voce ja|voc[êe] j[aá]|como voc[êe] (?:resolveu|corrigiu|investigou|encontrou|identificou|validou|testou)|qual foi (?:o seu|a sua))/i.test(params.question);
  const previous = personal || personalQuestion ? { ...last, intent: 'behavioral' } : last;
  // "What was your role?" / "Qual foi a causa raiz desse bug?" só continua uma história anterior; sozinha é uma pergunta nova.
  return isContextualFollowUp(params.question) || ((isStoryFollowUp(params.question) || isScopedRoleFollowUp(params.question)) && personal) ? previous : null;
};

/**
 * Fatos do candidato (pagamento, anos, certificações, cargos, tecnologias usadas) só vêm do CV/Playbook, nunca da vaga:
 * sem fonte, resposta segura sem chamar o modelo. Vale nos modos genérico e legado.
 */
function factGuardOf(params, prepared, found) {
  const sources = `${params.resume}\n${params.playbook}${found?.kind === 'personal' ? `\n${found.answer}` : ''}`;
  const topic = sensitiveFactTopic(params.question);
  if (topic && !factSupported(topic, params.question, sources, `${prepared.resume}\n${prepared.playbook}`)) {
    if (topic === 'compensation' && isCurrentCompensationQuestion(params.question)) {
      return { source: 'needs-source', intent: 'current_salary', text: currentCompensationGapAnswer() };
    }
    if (topic === 'availability' && isVacationAvailabilityQuestion(params.question)) {
      return { source: 'needs-source', intent: 'start_date', text: vacationGapAnswer() };
    }
    if (topic === 'credential') {
      const negCred = explicitNegativeCredential(params.question, sources);
      if (negCred) {
        const article = /^[aeiou]/i.test(negCred.subject) ? 'an' : 'a';
        return {
          source: 'needs-source',
          text: params.language === 'pt'
            ? `Não possuo a certificação ${negCred.subject}.`
            : `I don't hold ${article} ${negCred.subject} certification.`
        };
      }
      const credGap = credentialGapReply(params.question, sources, params.language);
      return { source: 'needs-source', text: credGap.text, ...(credGap.verificationNote ? { verificationNote: credGap.verificationNote } : {}) };
    }
    const negBoundary = explicitNegativeBoundary(params.question, sources);
    if (negBoundary) return { source: 'needs-source', text: honestBoundaryReply(negBoundary, params.language) };
    return { source: 'needs-source', text: factGapAnswer(topic) };
  }
  const falsePremise = detectFalsePremise(params.question, `${params.resume}\n${params.playbook}`, { language: params.language });
  if (falsePremise) return { source: falsePremise.source, intent: falsePremise.intent, text: falsePremise.text, ...(falsePremise.verificationNote ? { verificationNote: falsePremise.verificationNote } : {}) };
  if (isPersonalIntent(prepared.intent) || asksPersonalExperience(params.question)) {
    const missing = technologyGap(params.question, sources);
    if (missing.length) {
      const negBoundary = explicitNegativeBoundary(params.question, sources);
      return { source: 'needs-source', text: negBoundary ? honestBoundaryReply(negBoundary, params.language) : gapAnswer(missing.join(', ')) };
    }
    if (!isGeneralStackQuery(params.question)) {
      const negBoundary = explicitNegativeBoundary(params.question, sources);
      if (negBoundary) return { source: 'needs-source', text: honestBoundaryReply(negBoundary, params.language) };
    }
  }
  return null;
}

/** A supported pay/tenure/credential question gets the lines that supported it, deduplicated and without untrusted instructions. */
function enrichEvidence(params, prepared) {
  Object.assign(prepared, withFactEvidence(params, prepared));
  if (params.mode !== 'interview') return;
  prepared.sections = profileSections(params, prepared);
  if (!profileQuestion(params.question)) return;
  const summary = prepared.sections.map(part => part.text).join('\n').slice(0, 1000);
  const delta = summary.length - prepared.resume.length;
  prepared.resume = summary;
  prepared.context.chars += delta;
  prepared.context.tokens = Math.ceil(prepared.context.chars / 4);
}

function withFactEvidence(params, prepared) {
  const topic = sensitiveFactTopic(params.question);
  const separatedSources = `${params.resume}\n\n${params.playbook}`;
  const evidence = topic && factEvidence(topic, params.question, separatedSources);
  const durationNote = topic === 'years' ? formatVerifiedDurationNote(params.question, separatedSources) : '';
  const combined = [evidence, durationNote].filter(Boolean).join('\n');
  const existing = `${prepared.resume}\n${prepared.playbook}`;
  if (!evidence || existing.includes(combined)) return prepared;
  const missingLines = combined.split('\n').filter(line => {
    const trimmed = line.trim();
    return trimmed && !existing.includes(trimmed);
  });
  if (!missingLines.length) return prepared;
  return { ...prepared, resume: `${prepared.resume}\n${missingLines.join('\n')}`.trim() };
}

/**
 * Travas contra invenção, antes de chamar o modelo: pergunta de história sem fonte que a sustente (roteiro STAR com lacunas) e
 * "tem experiência com X?" quando X não aparece no CV/Playbook (resposta honesta). Só em pergunta nova e sem resposta pronta.
 */
function guardOf(params, prepared, found, previous) {
  if (previous) {
    if (previous.answer.includes(SCAFFOLD_MARK) || (!previous.answer.trim() && isPersonalIntent(previous.intent))) return { source: 'needs-story', text: storyScaffold() };
    const combinedQuery = `${previous.question} ${params.question}`;
    const prevGuard = factGuardOf({ ...params, question: combinedQuery }, prepared, found);
    if (prevGuard) return prevGuard;
    if (prepared.intent === 'behavioral' && (isPersonalIntent(previous.intent) || /\byour\b/i.test(params.question))) {
      // P0: Never treat a previously AI-generated answer as an independent factual source; ground only in retrieved resume/playbook.
      const followSources = `${prepared.resume}\n${prepared.playbook}`;
      const matchedExplicitStory = Boolean(previous.storyId && prepared.storyId === previous.storyId);
      if (needsVerifiedStory(prepared) || (!matchedExplicitStory && storyUngrounded(combinedQuery, followSources))) {
        return { source: 'needs-story', text: storyScaffold() };
      }
    }
    return null;
  }
  if (params.mode === 'interview' && needsAntecedentClarification(params.question)) {
    const clarification = antecedentClarificationReply(params.language);
    return { source: clarification.source, text: clarification.answer, intent: clarification.intent };
  }
  if (params.mode === 'coding' && needsAntecedentClarification(params.question)) {
    const clarification = antecedentClarificationReply(params.language);
    return { source: clarification.source, text: clarification.answer, intent: clarification.intent };
  }
  const fact = factGuardOf(params, prepared, found);
  if (fact) return fact;
  // Com resposta pronta "assist" o modelo costuma transformar a abordagem numa história inventada: a abordagem vai junto do roteiro.
  const scaffold = () => ({ source: 'needs-story', text: found ? `${storyScaffold()}\n\nAbordagem geral (resposta pronta mais próxima):\n${found.answer}` : storyScaffold() });
  if (needsVerifiedStory(prepared)) return scaffold();
  if (prepared.intent === 'behavioral' && asksForStory(params.question) && storyUngrounded(params.question, `${prepared.resume}\n${prepared.playbook}`)) return scaffold();
  if (prepared.intent === 'experience') {
    const topic = experienceGap(params.question, `${params.resume}\n${params.playbook}`);
    if (topic) return { source: 'needs-source', text: gapAnswer(topic) };
  }
  return null;
}

/** Aviso (não bloqueio): detalhes de uma resposta pessoal que não aparecem no CV/Playbook. */
const unverifiedOf = (params, prepared, text) => {
  const personal = isPersonalIntent(prepared.intent) || Boolean(sensitiveFactTopic(params.question)) || /\b(?:I (?:used|built|implemented|worked|managed|led|developed)|my (?:last|previous|current) (?:role|project|job))\b/i.test(text);
  const unsupported = personal ? unsupportedClaims(text, params.question) : [];
  diagnose({ stage: 'generated', intent: prepared.intent, strategy: 'ai-with-scoped-context', picked: prepared.context?.picked, unsupported });
  return personal ? [...unverifiedDetails(text, `${params.resume}\n${params.playbook}`, params.question), ...unsupported] : [];
};

const ROLE_REF_RE = /\b(?:this|that|essa|esta|nessa|nesta|dessa|desta)\s+(?:role|job|position|company|opportunity|team|vaga|empresa|cargo|oportunidade|equipe|time)\b/i;
const REFERENTIAL_FOLLOWUP_RE = /^(?:and |but |what if|what about|how about|why\b|could you elaborate|do you remember|did they|which one|e |mas |e se |e quanto a |e sobre |por que\b|pode detalhar|pode explicar|voce lembra|como assim|qual foi|quais foram)|\b(?:that|those|them|this|it|these|they|there|else|another|earlier|previously|more detail|isso|isto|disso|disto|nisso|nisto|desse|dessa|desses|dessas|deste|desta|destes|destas|nesse|nessa|nesses|nessas|neste|nesta|esse|essa|esses|essas|este|esta|estes|estas|nele|nela|deles|delas|anterior|mais detalhes)\b/i;

function recentReference(params) {
  const substantive = (params.history || []).filter(t => t?.intent !== 'acknowledgment' && t?.intent !== 'language_switch');
  const last = substantive.at(-1);
  if (!last || !last.answer || isCrossOpportunityAntecedent(last, params) || !isCompatibleAntecedent(params.question, last, matchPrepared)) return null;
  const qClean = String(params.question || '').replace(ROLE_REF_RE, '');
  if (roleFitQuestion(params.question) || introduction(params.question) || careerScope(params.question)) return null;
  if (REFERENTIAL_FOLLOWUP_RE.test(qClean.normalize('NFD').replace(/\p{M}/gu, ''))) return last;
  return null;
}

function unavailable(language) {
  return language === 'pt' ? 'Não consegui validar a resposta em português com os dados disponíveis.'
    : 'I could not verify an English answer with the available information.';
}
function safeResult(checked, params, ownerProfile = false) {
  if (params.primaryInterview && /(?:i (?:don['’]t|do not) have (?:a specific|a concrete|hands.on production experience with didn)|i can only share verified|i could not verify an english answer)/i.test(checked.text)) {
    const story = retrieveStory(params, ownerProfile ? PERSONAL : []);
    if (story) return { guarded:true, reasons:['story_recovered'], text:story.answer };
  }
  return allowedAnswer(checked.text, params) ? checked :
    { guarded: true, reasons: ['response_validation'], text: unavailable(params.language) };
}
function needsAnswerRetry(text, params, prepared, previous) {
  if (!allowedAnswer(text, params)) return true;
  return params.primaryInterview && introduction(params.question) &&
    validatePersonalAnswer(text, { params, prepared, previous }).reasons?.includes('unsupported_experience_claim');
}
const OWNER_IDENTITY_NON_NAME = new Set([
  'current', 'summary', 'profile', 'experience', 'experiences', 'skills', 'technical', 'education', 'projects',
  'honest', 'boundaries', 'boundary', 'senior', 'pleno', 'junior', 'staff', 'principal', 'lead', 'software',
  'full', 'stack', 'backend', 'frontend', 'engineer', 'developer', 'architect', 'analyst', 'manager', 'consultant',
  'specialist', 'billing', 'notifications', 'practice', 'playbook', 'resume', 'curriculo', 'curriculum', 'vitae',
  'historia', 'situacao', 'tarefa', 'acao', 'resultado', 'situation', 'task', 'action', 'result', 'work', 'history',
  'career', 'background', 'overview', 'certifications', 'languages', 'contact', 'about', 'objective', 'professional',
  'platform', 'cloud', 'data', 'security', 'devops', 'systems', 'system', 'web', 'mobile', 'api', 'apis', 'bug', 'story',
]);

function normalizeIdentityText(value) {
  return String(value || '').normalize('NFD').replace(/\p{M}/gu, '').replace(/\s+/g, ' ').trim().toLowerCase();
}

function hashProfileResume(text) {
  const clean = String(text || '').replace(/\r\n?/g, '\n').replace(/[ \t]+/g, ' ').trim().toLowerCase();
  return clean ? createHash('sha256').update(clean).digest('hex') : '';
}

function safeTokenEqual(a, b) {
  const s1 = String(a || '');
  const s2 = String(b || '');
  if (!s1 || !s2 || s1.length !== s2.length) return false;
  try {
    return timingSafeEqual(Buffer.from(s1, 'utf8'), Buffer.from(s2, 'utf8'));
  } catch {
    return false;
  }
}

const REFERENCE_LINE_RE = /\b(?:references?|refer[êe]ncias?|referee|manager|supervisor|mentor|tech\s+lead|lead\s*:|peer\s*:|director|diretor|coordenador|recommended|endorsed|referred|reported\s+to|worked\s+(?:with|alongside)|colleague|colega|gerente|indicad[oa]|indica[çc][aã]o|former|verif(?:y|ication)|verifica[çc][aã]o|reach\s+out|contato\s+de\s+refer[êe]ncia)\b/i;
const HEADER_SECTION_BREAK_RE = /^(?:current|summary|profile|experience|work\s+history|career|skills?|technical\s+skills?|projects?|education|certifications?|honest\s+boundaries|boundaries|references?|refer[êe]ncias?|languages?|about|objective|resumo|experi[êe]ncia|habilidades|forma[çc][aã]o|projetos?)\b(?:\s*[:—–-]|\s*$)/i;
const CONTACT_HEADER_LINE_RE = /^(?:(?:e-?mail|contact|contato|linkedin|github)\s*:|[^\n]{0,90})$/i;

function isCompactContactLine(line) {
  if (!line || line.length > 100 || REFERENCE_LINE_RE.test(line)) return false;
  if (/^(?:e-?mail|contact|contato|linkedin|github)\s*:/i.test(line)) return true;
  // Allow compact candidate header/contact bars (bare email/URL or pipe/bullet/dash separated), never prose sentences.
  if (/\b(?:for|please|contact\s+my|ask|call|email\s+my|worked|at\s+[A-Z])\b/i.test(line) && !/[|•·—–]/.test(line)) return false;
  return CONTACT_HEADER_LINE_RE.test(line);
}

function extractDeclaredCandidateIdentity(text) {
  const raw = String(text || '').trim();
  if (!raw) return { name: '', emails: [], handles: [] };

  const lines = raw.split(/\r?\n/).map(line => line.trim()).filter(Boolean);
  const headerLines = [];
  for (const line of lines) {
    if (headerLines.length >= 3) break;
    if (HEADER_SECTION_BREAK_RE.test(line)) break;
    if (REFERENCE_LINE_RE.test(line)) continue;
    headerLines.push(line);
  }
  const contactText = headerLines.filter(isCompactContactLine).join('\n');
  const emails = [...new Set((contactText.toLowerCase().match(/\b[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}\b/g) || []))];
  const handles = [...new Set(
    (contactText.toLowerCase().match(/\b(?:https?:\/\/)?(?:www\.)?(?:linkedin\.com\/in\/[a-z0-9_-]+|github\.com\/[a-z0-9_.-]+)\b/g) || [])
      .map(h => h.replace(/^https?:\/\/(?:www\.)?/i, '').replace(/\/+$/, ''))
  )];

  const isCandidateNamePhrase = candidate => {
    const clean = String(candidate || '').trim();
    const parts = clean.split(/\s+/).filter(Boolean);
    if (parts.length < 2 || parts.length > 4) return false;
    const meaningful = parts.filter(p => !/^(?:d[aeo]s?|e|van|von|de|da|do)$/i.test(p));
    if (meaningful.length < 2) return false;
    return meaningful.every(p =>
      (/^\p{Lu}\p{Ll}[\p{L}'-]*$/u.test(p) || /^\p{Lu}{2,}[\p{L}'-]*$/u.test(p))
      && !OWNER_IDENTITY_NON_NAME.has(normalizeIdentityText(p))
    );
  };

  let name = '';
  for (const line of headerLines) {
    const labelMatch = line.match(/^(?:name|candidate|nome|candidato)\s*:\s*([^\n|—–-]{4,60})/i);
    if (labelMatch && isCandidateNamePhrase(labelMatch[1])) {
      name = normalizeIdentityText(labelMatch[1]);
      break;
    }
  }
  if (!name && headerLines[0]) {
    const lead = headerLines[0].split(/\s*(?:[—–|,]|\s+-\s+)\s*/, 1)[0].trim();
    if (isCandidateNamePhrase(lead)) {
      name = normalizeIdentityText(lead);
    }
  }
  return { name, emails, handles };
}

/**
 * Derives candidate-identity-only owner anchors strictly from the loaded dataset — zero hardcoded names.
 * Employers, clients, and company aliases are NEVER included: sharing an employer with the owner must never
 * authorize access to private localPlaybook, PERSONAL bank, introGuide, or browserProfiles.
 */
export function collectOwnerAnchors({ cvProfile } = {}) {
  const anchors = new Set();
  const add = value => {
    const clean = normalizeIdentityText(value);
    if (clean.length >= 3) anchors.add(clean);
  };
  const fullName = String(cvProfile?.identity?.name || '').trim();
  if (fullName.length >= 3) {
    const parts = fullName.split(/\s+/).filter(Boolean);
    if (parts.length >= 2) {
      add(fullName);
      add(`${parts[0]} ${parts.at(-1)}`);
    } else if (fullName.length >= 5) {
      add(fullName);
    }
  }
  const email = String(cvProfile?.identity?.email || '').trim().toLowerCase();
  if (email.includes('@')) anchors.add(email);
  for (const field of ['linkedin', 'github']) {
    const handle = String(cvProfile?.identity?.[field] || '').trim().toLowerCase().replace(/^https?:\/\/(?:www\.)?/i, '').replace(/\/+$/, '');
    if (handle.length >= 6) anchors.add(handle);
  }
  return [...anchors];
}

export function buildOwnerProfileBinding({ cvProfile, browserProfiles = {}, localPlaybook = '', personalBank = [], ownerAnchors, hasPrivateData = false } = {}) {
  const fullNames = new Set();
  const emails = new Set();
  const handles = new Set();
  const resumeHashes = new Set();

  const rawAnchors = Array.isArray(ownerAnchors) ? ownerAnchors : collectOwnerAnchors({ cvProfile });
  for (const item of rawAnchors) {
    const clean = normalizeIdentityText(item);
    if (!clean || clean.length < 3) continue;
    if (clean.includes('@')) emails.add(clean);
    else if (clean.includes('/') || clean.includes('.com') || clean.includes('.dev')) handles.add(clean);
    else fullNames.add(clean);
  }
  const email = String(cvProfile?.identity?.email || '').trim().toLowerCase();
  if (email.includes('@')) emails.add(email);
  for (const field of ['linkedin', 'github']) {
    const handle = String(cvProfile?.identity?.[field] || '').trim().toLowerCase().replace(/^https?:\/\/(?:www\.)?/i, '').replace(/\/+$/, '');
    if (handle.length >= 6) handles.add(handle);
  }
  for (const profile of Object.values(browserProfiles || {})) {
    const h = hashProfileResume(profile?.resume);
    if (h && String(profile?.resume || '').trim().length >= 20) resumeHashes.add(h);
  }
  const enforced = Boolean(
    hasPrivateData ||
    fullNames.size ||
    emails.size ||
    handles.size ||
    resumeHashes.size ||
    String(localPlaybook || '').trim() ||
    (Array.isArray(personalBank) && personalBank.length)
  );
  return {
    enforced,
    fullNames,
    emails,
    handles,
    resumeHashes,
    token: enforced ? randomBytes(32).toString('hex') : '',
  };
}

function ownerNameMatches(declaredName, fullNames) {
  if (!declaredName || !fullNames.size) return false;
  if (fullNames.has(declaredName)) return true;
  const dParts = declaredName.split(/\s+/).filter(Boolean);
  if (dParts.length < 2) return false;
  for (const owner of fullNames) {
    const oParts = owner.split(/\s+/).filter(Boolean);
    if (oParts.length >= 2 && dParts[0] === oParts[0] && dParts.at(-1) === oParts.at(-1)) return true;
  }
  return false;
}

export function isOwnerProfileResume(resume, ownerBindingOrAnchors = [], playbook = '', { profileBinding = '' } = {}) {
  const binding = Array.isArray(ownerBindingOrAnchors)
    ? buildOwnerProfileBinding({ ownerAnchors: ownerBindingOrAnchors })
    : (ownerBindingOrAnchors && typeof ownerBindingOrAnchors === 'object' ? ownerBindingOrAnchors : { enforced: false });
  if (!binding.enforced) return true;

  const rText = String(resume || '').trim();
  if (!rText) return false;

  // Extract candidate identity STRICTLY from the resume header (never from body or reference lines).
  const declared = extractDeclaredCandidateIdentity(rText);

  // Fail-closed identity conflict check: another candidate's header name or header email ALWAYS denies access,
  // even if they share an employer or replay a session token.
  if (declared.emails.length && binding.emails.size > 0 && !declared.emails.some(e => binding.emails.has(e))) {
    return false;
  }
  if (declared.name && binding.fullNames.size > 0 && !ownerNameMatches(declared.name, binding.fullNames)) {
    return false;
  }

  // Exact normalized hash match against a registered dataset-owned browser profile resume.
  const matchesRegisteredResume = binding.resumeHashes.size > 0 && binding.resumeHashes.has(hashProfileResume(rText));

  // Header-only candidate identity match (never body mentions or professional references).
  const matchesHeaderIdentity = Boolean(
    (declared.name && ownerNameMatches(declared.name, binding.fullNames)) ||
    declared.emails.some(email => binding.emails.has(email)) ||
    declared.handles.some(handle => binding.handles.has(handle))
  );

  // 1. Server-issued cryptographic profile binding token MUST still be tied to either a registered
  //    dataset-owned resume or verified owner header identity (never an arbitrary anonymized resume).
  if (profileBinding && binding.token && safeTokenEqual(profileBinding, binding.token)) {
    return matchesRegisteredResume || matchesHeaderIdentity;
  }

  // 2. Registered owner browserProfile resume hash OR verified owner header identity.
  return matchesRegisteredResume || matchesHeaderIdentity;
}

function hasForeignCompanyMention(answer, params) {
  const entities = extractSectionEntities(answer);
  if (!entities.length) return false;
  const known = `${params.resume || ''}\n${params.playbook || ''}\n${params.job || ''}\n${params.activeCompany || ''}`.toLowerCase();
  return entities.some(entity => !known.includes(entity.toLowerCase()));
}

function isolateEmployerSegment(answer, question) {
  const segments = String(answer || '').split(/(?<=[.!?])\s+(?=At [A-Z])/).map(s => s.trim()).filter(Boolean);
  if (segments.length < 2) return answer;
  const qLow = String(question || '').toLowerCase();
  const matched = segments.filter(seg => {
    const m = seg.match(/^At\s+([A-Z][A-Za-z0-9&'-]+(?:\s+[A-Z][A-Za-z0-9&'-]+){0,3})[, ]/);
    if (!m) return false;
    if (qLow.includes(m[1].trim().toLowerCase())) return true;
    return extractSectionEntities(seg).some(entity => entity.length >= 4 && qLow.includes(entity.toLowerCase()));
  });
  return matched.length > 0 && matched.length < segments.length ? matched.join(' ') : answer;
}

function validatedPersonal(text, ctx, guard) {
  const checked = validatePersonalAnswer(text, ctx);
  if (ctx.params.primaryInterview) {
    if (introduction(ctx.params.question) && checked.reasons?.includes('unsupported_experience_claim')) {
      return { guarded: true, reasons: checked.reasons, text: unavailable(ctx.params.language) };
    }
    const evidence = affirmativeSources(ctx.params.resume + '\n' + ctx.params.playbook);
    const boundary = interviewBoundary(ctx.params, text, evidence, guard);
    if (boundary) return boundary;
  }
  if (guard && ctx.params.primaryInterview && ctx.params.language === 'en' && guard.source === 'needs-source') {
    const q = ctx.params.question;
    const evidence = ctx.params.resume + '\n' + ctx.params.playbook;
    const topic = q.match(/\b(?:Windows Services?|WinForms|Windows Forms|SFTP|SOAP|ClickOnce)\b/i)?.[0];
    if (topic && /\b(?:experience|worked|used|built|maintained|production)\b/i.test(q)) {
      const adjacent = /\bwindows services?\b/i.test(topic) && affirmativeSources(evidence).match(/\bHangfire\b/i);
      const first = adjacent ? 'My background processing experience includes Hangfire. ' : '';
      const step = /windows services?/i.test(topic) ? 'check the service account and event logs' : 'review the existing setup and test a small change safely';
      return { guarded: true, reasons: ['experience_boundary'], text: first + 'I cannot confirm direct production experience with ' + topic + '. I would ' + step + ' first.' };
    }
  }
  if (guard && ctx.params.primaryInterview && guard.source === 'needs-story') {
    return checked;
  }
  if (!guard || guard.source === 'needs-context' && ctx.previous) return checked;
  return { guarded: true, reasons: [guard.source], text: guard.text };
}

function prepareTurn(prepare, params, previous, live) {
  if (live && careerScope(params.question) === 'history') return prepareAndLog(prepare, params, { intent: 'experience' });
  if (live && /\bversions?\b/i.test(params.question) && /\b(?:you|your)\b/i.test(params.question)
      && /\b(?:using|use|used|worked|work|running|current)\b/i.test(params.question)) {
    return prepareAndLog(prepare, params, { intent: 'experience' });
  }
  if (!previous) return prepareAndLog(prepare, params);
  logContent('FollowUp', previous.question, 80);
  const isPersonalFollow = isPersonalTurn(previous, matchPrepared) || /\b(?:your|yourself|seu|sua|seus|suas)\b/i.test(params.question);
  const retrievalSeed = isPersonalFollow && previous.storyId
    ? `${previous.rootQuestion || previous.question} ${params.question}`
    : isPersonalFollow && previous.answer
      ? `${previous.question} ${params.question} ${String(previous.answer).slice(0, 800)}`
      : `${previous.question} ${params.question}`;
  const prepared = prepareAndLog(prepare, { ...params, question: retrievalSeed }, {
    intent: isPersonalFollow ? 'behavioral' : 'concept',
    stripCandidateContext: !isPersonalFollow,
    ...(isPersonalFollow && previous.storyId ? { storyId: previous.storyId } : {}),
  });
  return { ...prepared, question: params.question, previous };
}

/** Procura uma resposta pronta (só em inglês: o banco está em inglês) e registra o resultado. */
function findPrepared(match, params, router) {
  if (!match) return null;
  const found = match(params.question, { language: params.language });
  if (found?.kind === 'concept' && classifyQuestion(params.question) === 'experience') return null;
  // A weak concept hint is not an answer. Discard it before building either
  // provider request. Existing privacy checks still evaluate the whole turn.
  if (!params.primaryInterview && found?.mode === 'assist' && found.kind === 'concept' && params.mode === 'interview'
    && router.isCloudEffectivelyAuthorized?.() && ['concept', 'general'].includes(classifyQuestion(params.question))
    && !asksPersonalExperience(params.question) && !sensitiveFactTopic(params.question)
    && matchCanonicalCloudTopic(params.question, params.language)) return null;
  // Global static salary and availability entries must never bypass opportunity-specific resolution or factual guards.
  if (found && (found.intent === 'salary' || found.intent === 'start_date' || ['compensation', 'availability'].includes(sensitiveFactTopic(params.question)))) return null;
  // When an active opportunity job description is present without a custom playbook motivation section,
  // avoid returning a generic static why_role answer so motivation can ground in the active opportunity.
  if (found?.intent === 'why_role' && String(params.job || '').trim() && !isQualityEngineeringJob(params.job)) return null;
  if (!params.primaryInterview && params.language === 'en' && found?.mode === 'direct' && found.intent === 'intro') {
    const answer = preparationSection(params.playbook, ['Professional introduction', 'Elevator pitch']);
    if (answer && allowedAnswer(answer, params)) return { ...found, answer };
  }
  if (found?.answer && !allowedAnswer(found.answer, params)) return null;
  if (!found) log('PreparedAnswer', 'no match');
  else log('PreparedAnswer', `intent=${found.intent} confidence=${found.confidence.toFixed(2)} latency=${(found.latencyMs ?? 0).toFixed(1)}ms` +
    `${found.mode === 'direct' ? '' : ' (adapted by LLM)'}`);
  return found;
}

export function createApp({ betaApproval = false, llmProvider, cloudProvider, llmConfig, llmRouter, cloudConsent = false, openInterview = false, preferPrepared = false, introGuide = null,
  allowSyntheticTestCloud = false, allowLoopbackMockUrl = false, syntheticBaseUrl = null,
  usageLogger = defaultUsageLogger, answer, answerStream, prepare = prepareRequest,
  health, speech = transcriber, streaming = streamingTranscriber, match = matchPrepared, plan = planCoding,
  codingModel, checkCode = compileCSharp, localPlaybook = '', cvProfile = CV_PROFILE,
  browserProfiles = dataset.browserProfiles || {},
  ownerAnchors, publicDir: customPublicDir = publicDir } = {}) {
  const activePublicDir = customPublicDir || publicDir;
  const ownerBinding = buildOwnerProfileBinding({
    cvProfile,
    browserProfiles,
    localPlaybook,
    personalBank: PERSONAL,
    ownerAnchors,
    hasPrivateData: DATA_MODE === 'private',
  });
  const profileBindingOf = reqOrBody => {
    if (!reqOrBody || typeof reqOrBody !== 'object') return '';
    const hdr = typeof reqOrBody.get === 'function' ? reqOrBody.get('x-interviewlab-profile-binding') : '';
    const bodyTok = typeof reqOrBody.body?.profileBinding === 'string'
      ? reqOrBody.body.profileBinding
      : (typeof reqOrBody.profileBinding === 'string' ? reqOrBody.profileBinding : '');
    return String(hdr || bodyTok || '').trim();
  };
  const isOwnerProfile = reqOrBody => {
    const body = reqOrBody && typeof reqOrBody === 'object' && 'body' in reqOrBody && reqOrBody.body && typeof reqOrBody.body === 'object'
      ? reqOrBody.body
      : reqOrBody;
    return isOwnerProfileResume(body?.resume, ownerBinding, body?.playbook, { profileBinding: profileBindingOf(reqOrBody) });
  };
  const usingDefaultMatch = match === matchPrepared;
  const { provider: llm, isLegacyBridge } = resolveLlmProvider({ llmProvider, answer, answerStream, health });
  const baseDefaults = loadLlmConfig({}, { allowSyntheticTestCloud, allowLoopbackMockUrl, syntheticBaseUrl, runtimeDataMode: DATA_MODE });
  const rawResolvedConfig = llmConfig
    ? {
      ...baseDefaults,
      ...llmConfig,
      securityGate: llmConfig.securityGate || baseDefaults.securityGate,
    }
    : loadLlmConfig(process.env, { betaApproval, primaryInterview: openInterview && betaApproval, allowSyntheticTestCloud, allowLoopbackMockUrl, syntheticBaseUrl, runtimeDataMode: DATA_MODE });
  const privateActive = DATA_MODE !== 'generic' || Boolean(localPlaybook);
  const resolvedConfig = (rawResolvedConfig.securityGate?.syntheticValidationSession && privateActive)
    ? {
      ...rawResolvedConfig,
      securityGate: buildSecurityGateState({ syntheticTestOverride: allowSyntheticTestCloud === true, syntheticValidationSession: false }),
      warnings: [...(rawResolvedConfig.warnings || []), 'controlled_synthetic_validation_blocked_in_private_mode'],
    }
    : rawResolvedConfig;
  const resolvedCloudProvider = cloudProvider || (
    resolvedConfig.cloudConfigured && resolvedConfig.groqApiKey
      ? createGroqProvider({
        apiKey: resolvedConfig.groqApiKey,
        baseUrl: resolvedConfig.groqBaseUrl,
        model: resolvedConfig.groqModel,
        codingModel: resolvedConfig.groqCodingModel,
        reasoningEffort: resolvedConfig.groqReasoningEffort,
        firstEventTimeoutMs: resolvedConfig.groqFirstEventTimeoutMs,
        timeoutMs: resolvedConfig.groqTimeoutMs,
        maxOutputTokens: resolvedConfig.groqMaxOutputTokens,
        allowRuntimeCall: Boolean(resolvedConfig.securityGate?.effectiveAllowed),
        allowLoopbackMockUrl: Boolean(resolvedConfig.allowLoopbackMockUrl),
        budgetConfigInvalid: Boolean(resolvedConfig.budgetConfigInvalid),
      })
      : null
  );
  const router = llmRouter || createLlmRouter({
    localProvider: llm,
    cloudProvider: resolvedCloudProvider,
    config: resolvedConfig,
    initialConsent: cloudConsent,
    openInterview,
  });
  if (openInterview && betaApproval && !resolvedConfig.securityGate.privateBeta) {
    throw new Error('Groq principal indisponível. Verifique chave, modelo, autorização e limites no ambiente.');
  }
  function interviewRoute(params, live, ownerProfile = isOwnerProfile(params)) {
    const hybrid = live && preferPrepared;
    const q = params.question;
    const started = performance.now();
    const story = live && retrieveStory(params, ownerProfile ? PERSONAL : []);
    const guideReply = hybrid && ownerProfile && introReply(params, introGuide);
    if (guideReply && (!story || guideReply.guideTopic === 31)) {
      guideReply.answer = qualifyContribution(guideReply.answer,params).text;
      guideReply.sections = ['guide.'+guideReply.guideTopic];
    }
    if (story && guideReply?.guideTopic !== 31) {
      story.latencyMs = performance.now()-started;
      return { previous: null, found: story };
    }
    if (guideReply) return { previous: null, found: guideReply };
    const fit = roleFitQuestion(q);
    const referential = isContextualFollowUp(q) || isStoryFollowUp(q);
    const independent = live && !referential && (standaloneQuestion(q) || careerScope(q) === 'history' || fit || introduction(q) || leadershipQuestion(q) ||
      (hybrid && /\b(?:describe your experience|what did you do at)\b/i.test(q)));
    const previous = independent ? null : followUpOf(params) || (live ? recentReference(params) : null);
    if (previous || (live && !hybrid)) return { previous, found: null };
    if (!hybrid) {
      const found = findPrepared(match, params, router);
      if (found?.kind === 'personal' && usingDefaultMatch && !ownerProfile) return { previous, found: null };
      return { previous, found };
    }
    if (fit || q.length > 200 || sensitiveFactTopic(q) ||
        detectFalsePremise(q, params.resume + '\n' + params.playbook, { language: params.language })) return { previous, found: null };
    if (usingDefaultMatch && !ownerProfile) return { previous, found: null };
    const prior = params.language === 'en' && /\b(?:career|background|professional experience|work history|roles)\b/i.test(q)
      && /\bbefore (?:joining|you joined|your current role)\b/i.test(q) &&
      !/\b(?:why|salary|challenge|technical|skills|technology|how long)\b/i.test(q);
    const lookup = prior ? { ...params, question: 'Can you summarize your career history?' } : params;
    const found = findPrepared(match, lookup, router);
    if (!found?.answer || !Number.isFinite(found.confidence) || found.confidence < Math.max(0.6, ASSIST_MIN)
        || found.kind !== 'personal' || !['assist','direct'].includes(found.mode)
        || (found.mode === 'direct' && found.confidence < Math.max(0.85, DIRECT_MIN))
        || (found.kind === 'personal' && !params.resume.trim())
        || (found.intent === 'intro' && !introduction(q))
        || /^(?:why_|about_company|questions_for_interviewer|quality_career_fit|career_focus)/.test(found.intent)
        || hasForeignCompanyMention(found.answer, params)) return { previous, found: null };
    let answer = found.answer;
    if (prior) {
      const cutoff = q.match(/\b(?:joining|you joined)\s+([^?.,!]+)/i)?.[1]?.trim();
      const parts = answer.split(/\s+(?=(?:Today|Currently), )/i);
      const currentPart = parts.slice(1).join(' ');
      if (found.intent !== 'career_journey' || parts.length < 2 || (cutoff && !currentPart.toLowerCase().includes(cutoff.toLowerCase()))) {
        return { previous, found: null };
      }
      answer = parts[0];
    }
    if (params.language === 'en') answer = isolateEmployerSegment(answer, q);
    if (!allowedAnswer(answer, params)) return { previous, found: null };
    if (found.kind === 'personal' && found.mode === 'direct' &&
        validatePersonalAnswer(answer, { params, prepared: { intent: found.intent, resume: params.resume, playbook: params.playbook } }).guarded) {
      return { previous, found: null };
    }
    return { previous, found: { ...found, answer: qualifyContribution(answer,params).text } };
  }
  const primary = params => params.mode === 'interview' && router.primaryInterview?.();
  function correctRequest(request, params, output, usage, streamingMode) {
    const language = params.language;
    const cost = router.estimateCost({ provider: output.provider, model: output.model, usage });
    recordUsage({ provider: output.provider, model: output.model, mode: output.mode, category: 'answer',
      streamingMode, status: 'completed', guarded: true, usage, ...cost });
    log('ResponseValidation', 'retry=1 expected=' + language + ' provider=' + output.provider);
    request.requestMeta.excerpts.retry = true;
    const directive = languageInstruction(language) + ' Use only verified facts. Omit unsupported leadership and unrelated tools.';
    if (request.cloudMessages) request.cloudMessages = request.cloudMessages.map((m,i) =>
      i ? m : { ...m, content: m.content + ' ' + languageInstruction(language) });
    request.localRequest = { ...request.localRequest, messages: request.localRequest.messages.map((m,i) =>
      i ? m : { ...m, content: m.content + ' ' + directive }) };
    request.legacyParams = { ...request.legacyParams, messages: request.localRequest.messages };
  }
  const resolveAppCodingModel = codingModel || (() => resolveCodingModel(llm));
  function turnMetrics(result, prepared, req, elapsedMs) {
    const age = req.body?.speechAgeMs;
    return {
      responseLanguage: prepared.language,
      normalizedQuestion: prepared.question,
      cvSections: result.cvSections ?? [...new Set(prepared.sections?.map(part => part.section) ?? [])],
      cvTokens: result.cvTokens ?? Math.ceil((prepared.resume || '').length / 4),
      contextTokens: result.contextTokens ?? prepared.context.tokens,
      speechToFinalMs: Number.isFinite(age) && age >= 0 && age < 3600000 && Number.isFinite(elapsedMs) ? age + elapsedMs : null,
    };
  }
  const recordUsage = entry => { try { usageLogger?.record?.(entry); } catch { /* observability must never fail requests */ } };
  const generateWithProvider = (request, { signal, legacyParams } = {}) => (
    isLegacyBridge ? llm.generate(request, { signal, legacyParams }) : llm.generate(request, { signal })
  );
  const streamWithProvider = (request, { signal, legacyParams } = {}) => (
    isLegacyBridge ? llm.stream(request, { signal, legacyParams }) : llm.stream(request, { signal })
  );
  const planMode = planForMode(plan);
  const meetingRequest = params => ({
    messages: buildMeetingMessages({ question: params.question, context: params.meetingContext, terms: params.meetingTerms }),
    model: llm.model,
    numPredict: MEETING_NUM_PREDICT,
    maxOutputTokens: MEETING_NUM_PREDICT,
    temperature: 0.3,
    purpose: 'meeting',
    privacy: 'local-only',
  });
  const app = express();
  app.disable('x-powered-by');
  app.use(securityHeaders());
  if (resolvedConfig.securityGate.privateBeta) {
    app.use((req, res, next) => req.socket.remoteAddress === '127.0.0.1' ? next() : res.sendStatus(403));
  }
  app.use(localGuard(resolvedConfig.securityGate.privateBeta ? { env: {} } : {}));
  app.use('/api', (_req, res, next) => { res.set('Cache-Control', 'no-store'); next(); });
  app.use(express.json({ limit: '256kb' }));
  // Original files are preserved on disk, but are never static web assets.
  app.use((req, res, next) => {
    let pathname;
    try { pathname = path.posix.normalize(decodeURIComponent(req.path).replaceAll('\\', '/')).toLowerCase(); }
    catch { return res.status(400).end(); }
    if (pathname === '/profiles' || pathname.startsWith('/profiles/')) return res.status(404).end();
    next();
  });
  app.get('/api/profile/default', (_req, res) => {
    res.set('Cache-Control', 'no-store');
    const profile = browserProfiles?.[dataset.defaultBrowserProfile] || Object.values(browserProfiles || {})[0];
    if (!profile) return res.status(404).json({ error: 'No private profile configured. Import a profile file.' });
    if (ownerBinding.token) res.set('X-InterviewLab-Profile-Binding', ownerBinding.token);
    return res.json(profile);
  });
  app.get('/api/profiles', (_req, res) => {
    res.set('Cache-Control','no-store');
    res.json(Object.entries(browserProfiles || {}).map(([id,p])=>({id,name:typeof p.name==='string'?p.name:id})));
  });
  app.get('/api/profiles/:id', (req,res) => {
    res.set('Cache-Control','no-store');
    const id=req.params.id;
    if(!Object.hasOwn(browserProfiles || {},id))return res.status(404).end();
    if (ownerBinding.token) res.set('X-InterviewLab-Profile-Binding', ownerBinding.token);
    res.attachment(id).json(browserProfiles[id]);
  });
  const cleanTraceId = req => {
    const raw = typeof req.get('x-trace-id') === 'string' && req.get('x-trace-id')
      ? req.get('x-trace-id')
      : typeof req.body?.traceId === 'string' ? req.body.traceId : '';
    const trimmed = raw.trim();
    return /^[a-zA-Z0-9_-]{1,32}$/.test(trimmed) ? trimmed : undefined;
  };
  // Deterministic reply shared by the pre-route middleware: same NDJSON shape as every other guarded answer.
  const sendReply = (req, res, reply, { timing } = {}) => {
    res.set('Cache-Control','no-store');
    const traceId = cleanTraceId(req);
    const resolvedTiming = timing || reply.timing || { routingMs: reply.latencyMs ?? 0 };
    const enriched = { ...reply, timing: resolvedTiming, ...(traceId ? { traceId } : {}) };
    if (req.originalUrl.split('?')[0] === '/api/answer-stream') {
      disableNagle(req, res);
      res.type('application/x-ndjson');
      const {answer:text,...meta}=enriched;
      const ms = resolvedTiming.routingMs ?? reply.latencyMs ?? 1;
      return res.end(JSON.stringify({meta})+'\n'+JSON.stringify({text})+'\n'+JSON.stringify({done:true,stats:{source:reply.source,firstMs:ms,totalMs:ms}})+'\n');
    }
    return res.json(enriched);
  };
  // Filler-only transcription ("the the uh") is not a question: answer with the existing unclear-question reply, no model call.
  app.use(['/api/answer', '/api/answer-stream'], (req, res, next) => {
    if ((req.body?.mode ?? DEFAULT_MODE) === 'meeting') return next();
    const routingStarted = performance.now();
    const params = validateAnswerBody(req.body);
    if (params && isPromptExtractionRequest(params.question)) {
      log('Guard', 'prompt-extraction: tentativa bloqueada sem chamar o modelo');
      const routingMs = performance.now() - routingStarted;
      return sendReply(req, res, { answer: params.language === 'pt' ? 'Não posso compartilhar instruções internas.' : PROMPT_GUARD_REPLY, source: 'needs-context', intent: 'prompt_guard', allowDeepen: false, latencyMs: routingMs }, { timing: { routingMs } });
    }
    if (!params) return next();
    if (params.mode === 'interview' && switchOnly(params.question)) {
      return sendReply(req, res, { source: 'prepared', intent: 'language_switch', confidence: 1, deterministic: true, responseLanguage: params.language,
        answer: params.language === 'pt' ? 'Claro, podemos continuar em português.' : 'Sure, we can continue in English.' });
    }
    if (!isUnclearQuestion(params.question)) {
      if (primary(params)) {
        if (isInterviewNarration(params.question) || isIncompleteInterviewQuestion(params.question)) return res.status(422).json({ error: 'Aguardando pergunta completa do entrevistador.' });
        return next();
      }
      const answer = opportunityReply(params, isOwnerProfile(req) ? browserProfiles : {});
      return answer && allowedAnswer(answer.answer, params) ? sendReply(req, res, answer, { timing: { routingMs: performance.now() - routingStarted } }) : next();
    }
    log('Guard', 'unclear: entrada sem pergunta, resposta sem chamar o modelo');
    const routingMs = performance.now() - routingStarted;
    return sendReply(req, res, { answer: params.language === 'pt' ? 'Pode repetir a pergunta, por favor?' : UNCLEAR_REPLY, source: 'needs-context', intent: 'unclear', allowDeepen: false, latencyMs: routingMs }, { timing: { routingMs } });
  });
  app.use(['/api/answer', '/api/answer-stream', '/api/deepen'], (req, res, next) => {
    if (LEGACY_COMPATIBILITY || req.body?.mode === 'meeting') return next();
    const routingStarted = performance.now();
    const params=validateAnswerBody(req.body);
    if(!params)return res.status(400).json({error:'Invalid request.'});
    if (primary(params) && !req.originalUrl.startsWith('/api/deepen')) return next();
    if(params.mode==='coding' && Boolean(planMode(params))) return next();
    if(!isCandidateRequest(params))return next();
    const ownerProfile = isOwnerProfile(req);
    if(req.originalUrl.split('?')[0]==='/api/deepen') {
      if(typeof req.body.answer!=='string'||!req.body.answer.trim()||req.body.answer.length>4000)return res.status(400).json({error:'Invalid request.'});
      const original=match(params.question);
      const allowPrepared = !(original?.kind === 'personal' && usingDefaultMatch && !ownerProfile);
      const items=allowPrepared && original?.mode==='direct'&&original.answer===req.body.answer?preparedFollowups(original.intent):[];
      return res.set('Cache-Control','no-store').json(items.length?{items,source:'prepared'}:{items:[],unavailable:missingCandidateReply().answer});
    }
    const effectivePlaybook = ownerProfile ? mergePlaybook(params.playbook, localPlaybook, params.question) : params.playbook;
    const reply=genericCandidateReply({...params,playbook:effectivePlaybook},match);
    // null = the resume/playbook supports this personal question: continue through the normal (guarded) answer pipeline.
    return reply && allowedAnswer(reply.answer, params) ? sendReply(req, res, reply, { timing: { routingMs: performance.now() - routingStarted } }) : next();
  });
  // Fatos locais verificados entram como Playbook apenas quando o perfil ativo pertence ao titular do dataset.
  if (localPlaybook) app.use(['/api/answer', '/api/answer-stream', '/api/deepen'], (req, _res, next) => {
    if (req.body && typeof req.body === 'object' && typeof (req.body.playbook ?? '') === 'string' && isOwnerProfile(req)) {
      req.body.playbook = mergePlaybook(req.body.playbook, localPlaybook, req.body.question);
    }
    next();
  });
  app.use('/shared', express.static(sharedDir));
  app.get(['/playbook.html', '/study.html', '/cv.html'], (_req, res) => res.sendFile('index.html', { root: activePublicDir }));
  app.use(express.static(activePublicDir, { index: 'index.html' }));

  app.get('/api/preparation', (_req, res) => {
    res.set('Cache-Control', 'no-store');
    res.json(buildPreparation());
  });

  app.get('/api/tuning', (_req, res) => {
    res.set('Cache-Control', 'no-store');
    res.json(runtimeTuning());
  });

  app.get('/api/playbook/general', (_req, res) => {
    res.set('Cache-Control', 'no-store');
    res.json(buildGeneralPlaybook());
  });

  app.get('/api/cv/profile', (_req, res) => {
    res.set('Cache-Control', 'no-store');
    res.json(cvProfile);
  });

  app.post('/api/cv/align', async (req, res, next) => {
    const abort = new AbortController();
    res.on('close', () => { if (!res.writableEnded) abort.abort(); });
    try {
      const body = req.body;
      if (!body || typeof body !== 'object' || Array.isArray(body)) {
        throw new HttpError(400, 'invalid_request', 'Dados inválidos para alinhamento de CV.');
      }
      const job = typeof body.job === 'string' ? body.job.slice(0, 20000) : '';
      const targetTitle = typeof body.targetTitle === 'string' ? body.targetTitle.slice(0, 100) : '';
      const confirmed = Array.isArray(body.confirmed)
        ? body.confirmed.filter(item => typeof item === 'string' && item.length <= 120).slice(0, 50)
        : [];
      const useAi = body.useAi === true;
      if (!job.trim()) {
        throw new HttpError(400, 'missing_job', 'Informe a descrição da vaga para alinhar o CV.');
      }
      if (!cvProfile || !String(cvProfile.identity?.name || '').trim() || !Array.isArray(cvProfile.experiences) || !cvProfile.experiences.length) {
        throw new HttpError(422, 'incomplete_profile', 'Nenhum perfil factual configurado para gerar o CV.');
      }
      const cvRequestId = createRequestId(cleanTraceId(req));
      const cvAnswer = useAi ? async (cvParams, opts = {}) => {
        const started = performance.now();
        const llmReq = {
          messages: cvParams.messages,
          model: cvParams.model || llm.model,
          maxOutputTokens: cvParams.maxOutputTokens ?? cvParams.numPredict ?? 500,
          temperature: cvParams.temperature ?? 0.1,
          format: cvParams.format,
          purpose: 'cv',
          privacy: 'local-only',
        };
        try {
          const out = await generateWithProvider(llmReq, { signal: opts.signal || abort.signal, legacyParams: cvParams });
          recordUsage({
            requestId: cvRequestId, provider: out.provider || llm.id, model: out.model || llmReq.model,
            category: 'cv', streamingMode: 'non-streaming', status: 'completed', finishReason: out.finishReason,
            providerTotalMs: out.providerStats?.totalMs ?? null, totalMs: performance.now() - started, usage: out.usage,
          });
          return out.text;
        } catch (error) {
          recordUsage({
            requestId: cvRequestId, provider: llm.id, model: llmReq.model, category: 'cv', streamingMode: 'non-streaming',
            status: (opts.signal?.aborted || abort.signal.aborted || isAbortError(error)) ? 'cancelled' : 'error',
            errorCategory: classifyErrorCategory(error), totalMs: performance.now() - started,
          });
          throw error;
        }
      } : null;
      const result = await refineCvWithAi({
        profile: cvProfile,
        job,
        targetTitle,
        confirmed,
        answer: cvAnswer,
        signal: abort.signal,
      });
      log('CvAlign', `useAi=${useAi} applied=${result.aiRefinement.appliedFields.length} rejected=${result.aiRefinement.rejectedClaims.length} latency=${result.aiRefinement.latencyMs}ms`);
      res.set('Cache-Control', 'no-store');
      res.json(result);
    } catch (error) {
      if (abort.signal.aborted) return res.end();
      next(error);
    }
  });

  app.post('/api/cv/pdf', async (req, res, next) => {
    try {
      const cv = req.body?.cv;
      if (!cv || typeof cv !== 'object' || Array.isArray(cv)) throw new HttpError(400, 'invalid_cv', 'Dados do CV inválidos.');
      const sanitized = sanitizeCv(cv);
      if (!sanitized.identity.name || !sanitized.identity.title || !sanitized.experiences.length) {
        throw new HttpError(422, 'incomplete_cv', 'CV incompleto para exportação.');
      }
      const hasServerProfile = Boolean(
        cvProfile &&
        String(cvProfile.identity?.name || '').trim() &&
        Array.isArray(cvProfile.experiences) &&
        cvProfile.experiences.length > 0
      );
      if (hasServerProfile) {
        const jobText = typeof req.body?.job === 'string' ? req.body.job.slice(0, 20000) : '';
        const opp = jobText.trim() ? analyzeOpportunity(jobText, { tuning: cvProfile.tuning || {} }) : { requirements: [] };
        const evidence = jobText.trim() ? matchCandidateEvidence(cvProfile, opp) : { items: [], conflicts: cvProfile.conflicts || [], tenure: null };
        const validation = validateCvDraft(cv, cvProfile, opp, evidence);
        if (!validation.canExport) {
          log('CvPdf', `blocked=${validation.blocking.length} codes=${validation.blocking.map(b => b.code).slice(0, 4).join(',')}`);
          throw new HttpError(422, 'factual_validation_failed', 'Exportação bloqueada por inconsistência factual com o perfil verificado.');
        }
      }
      const pdf = await createCvPdf(cv);
      res.set({
        'Cache-Control': 'no-store',
        'Content-Type': 'application/pdf',
        'Content-Disposition': 'attachment; filename="InterviewLab-CV.pdf"',
        'Content-Length': String(pdf.length)
      });
      res.end(pdf);
    } catch (error) { next(error); }
  });

  app.get('/api/health', async (_req, res) => {
    const state = await router.health();
    const localState = state.local;
    res.set('Cache-Control', 'no-store');
    res.json({
      ok: true,
      app: 'interview-lab',
      instance: APP_INSTANCE,
      appVersion: APP_VERSION,
      provider: llm.id,
      ollamaOnline: localState.online,
      modelInstalled: localState.modelInstalled,
      model: llm.model,
      llm: {
        mode: state.config.mode,
        cloudEnabled: state.config.cloudEnabled,
        cloudConfigured: state.config.cloudConfigured,
        cloudConsent: state.config.cloudConsent,
        effectiveCloudActive: state.config.effectiveCloudActive,
        fallbackPolicy: state.config.fallbackPolicy,
        local: {
          provider: llm.id,
          model: llm.model,
          online: Boolean(localState.online),
          modelInstalled: Boolean(localState.modelInstalled),
        },
        cloud: state.cloud,
        budget: state.config.budget,
        budgetConfigInvalid: state.config.budgetConfigInvalid,
        circuit: state.config.circuit,
        securityGate: state.config.securityGate,
      },
      whisperStatus: speech.status || 'não iniciado',
      whisperLoadSeconds: speech.loadSeconds ?? null,
      streamingCaptions: typeof streaming?.healthSummary === 'function' ? streaming.healthSummary() : { enabled: false },
    });
  });

  app.get('/api/llm/config', (_req, res) => {
    res.set('Cache-Control', 'no-store');
    res.json(router.getPublicConfig());
  });

  app.post('/api/llm/config', (req, res) => {
    res.set('Cache-Control', 'no-store');
    const body = req.body;
    if (!body || typeof body !== 'object' || Array.isArray(body)) {
      return res.status(400).json({ error: 'Configuração de provedor inválida.', code: 'invalid_llm_config' });
    }
    // Reject attempts to push API keys, destination URLs, security gates, or server-side LLM_CLOUD_ENABLED from browser requests.
    const forbiddenKeys = [
      'apiKey', 'groqApiKey', 'GROQ_API_KEY',
      'cloudEnabled', 'LLM_CLOUD_ENABLED',
      'betaApproval', 'privateBeta', 'INTERVIEWLAB_PRIVATE_BETA', 'INTERVIEWLAB_ZDR',
      'securityGate', 'allowSyntheticTestCloud', 'allowRuntimeCall',
      'syntheticValidationSession', 'LLM_CONTROLLED_SYNTHETIC_VALIDATION', 'controlledSyntheticValidation',
      'baseUrl', 'groqBaseUrl', 'GROQ_BASE_URL',
    ];
    if (forbiddenKeys.some(k => Object.hasOwn(body, k))) {
      return res.status(403).json({
        error: 'Chaves de API e habilitação de nuvem só podem ser configuradas no servidor via variáveis de ambiente.',
        code: 'server_only_setting',
      });
    }
    try {
      const updated = router.updateSettings({
        mode: body.mode,
        cloudConsent: body.cloudConsent,
        cloudModel: body.cloudModel,
      });
      log('LlmConfig', `mode=${updated.mode} cloudConsent=${updated.cloudConsent} cloudModel=${updated.cloud.model}`);
      return res.json(updated);
    } catch (error) {
      return res.status(400).json({ error: error.message || 'Configuração inválida.', code: 'invalid_llm_config' });
    }
  });

  app.post('/api/streaming/warmup', async (_req, res, next) => {
    try {
      res.set('Cache-Control', 'no-store');
      if (!streaming?.enabled) return res.json({ ok: false, enabled: false, status: 'desativado' });
      const result = typeof streaming.warmup === 'function' ? await streaming.warmup() : streaming.healthSummary();
      res.json({ ok: true, ...result });
    } catch (error) {
      res.status(503).json({
        ok: false,
        enabled: true,
        code: error?.code || 'startup_failed',
        error: 'Streaming local indisponível; usando Whisper como fallback.',
        streamingCaptions: typeof streaming?.healthSummary === 'function' ? streaming.healthSummary() : { enabled: true, available: false }
      });
    }
  });

  app.post('/api/transcriber/warmup', async (_req, res, next) => {
    try {
      const result = typeof speech.warmup === 'function' ? await speech.warmup() : { status: speech.status || 'pronto' };
      res.set('Cache-Control', 'no-store');
      res.json({ ok: true, ...result });
    } catch (error) { next(error); }
  });

  app.post('/api/transcribe', upload.single('audio'), async (req, res, next) => {
    try {
      // WebM from MediaRecorder, or RIFF/WAVE PCM16 rebuilt from the streaming ring buffer during a lossless fallback.
      const isWebm = req.file && ['audio/webm', 'video/webm'].includes(req.file.mimetype);
      const isWav = req.file && ['audio/wav', 'audio/x-wav', 'audio/wave'].includes(req.file.mimetype) && parseWavHeader(req.file.buffer);
      if (!isWebm && !isWav)
        return res.status(400).json({ error: 'Envie áudio WebM ou WAV PCM16 mono no campo audio.' });
      const traceId = cleanTraceId(req);
      const language = ['en', 'pt'].includes(req.body.language) ? req.body.language : undefined;
      // O navegador manda CV + vaga como "dicas"; o Whisper só precisa dos termos técnicos/nomes próprios.
      const mode = ['meeting', 'coding'].includes(req.body.mode) ? req.body.mode : 'interview';
      const hints = mode === 'meeting'
        ? (typeof req.body.meetingTerms === 'string' ? req.body.meetingTerms.replace(/[\r\n]+/g, ' ').slice(0, 400) : '')
        : typeof req.body.hints === 'string' ? extractHintTerms(req.body.hints.slice(0, 6000)) : '';
      const backlog = speech.queueDepth ?? 0;
      if (backlog >= 2) return res.status(429).json({ error: 'O transcritor está ocupado. O próximo trecho recente terá prioridade.' });
      const started = performance.now();
      const result = await speech.transcribe(req.file.buffer, language, hints, { mode });
      const serverTotalMs = Number((performance.now() - started).toFixed(1));
      const text = normalizeSpeechText(typeof result === 'string' ? result : result.text || '');
      const decode = typeof result === 'string' ? null : result.seconds;
      const timing = typeof result === 'string'
        ? { serverTotalMs, bytes: req.file.size, backlog }
        : {
          serverQueueWaitMs: result.queueWaitMs ?? 0,
          decodeMs: result.decodeMs ?? null,
          inferMs: result.inferMs ?? null,
          audioSeconds: result.audioSeconds ?? null,
          serverTotalMs,
          bytes: req.file.size,
          backlog
        };
      const traceTag = traceId ? ` trace=${traceId}` : '';
      const breakdown = timing.decodeMs != null && timing.inferMs != null
        ? ` · dec ${timing.decodeMs.toFixed(0)}ms · inf ${timing.inferMs.toFixed(0)}ms · qwait ${timing.serverQueueWaitMs.toFixed(0)}ms`
        : '';
      log('Whisper', `${decode != null ? `${decode.toFixed(2)}s` : seconds(serverTotalMs)}` +
        ` (total ${seconds(serverTotalMs)}${breakdown} · ${(req.file.size / 1024).toFixed(0)} KB · fila ${backlog} · ${mode}${traceTag})`);
      if (text) logContent('Transcript', text);
      res.set('Cache-Control', 'no-store');
      res.json({ text, seconds: decode ?? null, profile: typeof result === 'string' ? undefined : result.profile, traceId, timing });
    } catch (error) { next(error); }
  });

  app.post('/api/answer', async (req, res, next) => {
    const abort = new AbortController();
    res.on('close', () => { if (!res.writableEnded) abort.abort(); });
    let usageCtx = null;
    try {
      const valid = validateAnswerBody(req.body);
      const ownerProfile = isOwnerProfile(req);
      const params = valid && scopeParams(valid, { allowPrivateAliases: ownerProfile });
      if (!params) return res.status(400).json({ error: 'Dados inválidos. Confira pergunta, idioma e limites.' });
      const requestId = createRequestId(cleanTraceId(req));
      const started = performance.now();
      res.set('Cache-Control', 'no-store');
      const live = primary(params);
      params.primaryInterview = live;
      const candidate = live ? null : conversationReply({ ...params, allowPrivateDataset: ownerProfile });
      const reply = candidate && allowedAnswer(candidate.answer, params) ? candidate : null;
      if (reply) return res.json(reply);
      const routed = live ? null : routeCoding(params, prepare, planMode);
      if (routed?.coding.prepared) return res.json({ answer: routed.coding.prepared.text, ...codingMeta(routed.coding) });
      if (routed) {
        const chosen = await resolveAppCodingModel();
        const codingReq = { ...routed.request, model: chosen.model, maxOutputTokens: routed.request.numPredict, purpose: 'coding', privacy: 'local-only' };
        const codingPrivacyMeta = buildCodingPrivacyMeta(params, routed);
        const inferStarted = performance.now();
        usageCtx = { requestId, category: 'coding', streamingMode: 'non-streaming', model: chosen.model, started: inferStarted, appPreMs: inferStarted - started };
        const out = await router.generate({
          requestMeta: codingPrivacyMeta,
          question: params.question,
          language: params.language,
          localRequest: codingReq,
          cloudMessages: null,
          candidateContext: { resume: params.resume, job: params.job, playbook: params.playbook },
          signal: abort.signal,
          onAttempt: ({ provider, model }) => { usageCtx.provider = provider; usageCtx.model = model; },
          callLocal: async (reqLocal, opts) => {
            const { result, chosen: used } = await startCoding(
              request => generateWithProvider(request, { signal: opts.signal, legacyParams: request }),
              reqLocal, chosen, llm.model
            );
            return { ...result, model: result.model || used.model, codingFallback: used.fallback };
          },
        });
        usageCtx.model = out.model || chosen.model;
        usageCtx.provider = out.provider || llm.id;
        recordUsage({
          requestId, provider: out.provider || llm.id, model: out.model || chosen.model, mode: out.mode,
          category: 'coding', streamingMode: 'non-streaming', status: 'completed', finishReason: out.finishReason,
          routingReason: out.routingReason, fallbackReason: out.fallback?.reason || (out.codingFallback ? 'coding_model_fallback' : null),
          appPreMs: usageCtx.appPreMs, providerTotalMs: out.providerStats?.totalMs ?? null,
          totalMs: performance.now() - inferStarted, usage: out.usage,
          estimatedCostUsd: out.estimatedCostUsd, costBasis: out.costBasis,
        });
        log('CodingLlm', `provider=${out.provider || llm.id} model=${out.model || chosen.model}${out.fallback ? ` (fallback:${out.fallback.reason})` : ''} total=${seconds(performance.now() - started)}`);
        return res.json({
          answer: out.text,
          ...codingMeta(routed.coding, {
            provider: out.provider || llm.id,
            model: out.model || chosen.model,
            llmMode: out.mode,
            routingReason: out.routingReason,
            fallback: out.fallback || Boolean(out.codingFallback),
            privacyBlockedCloud: Boolean(out.privacyBlockedCloud),
            estimatedCostUsd: out.estimatedCostUsd ?? null,
            costBasis: out.costBasis ?? null,
          }),
        });
      }
      if (params.mode === 'meeting') {
        logContent('Question', params.question);
        log('Meeting', `${params.meetingContext.length} falas de contexto`);
        const clarification = meetingClarification(params.question, params.meetingContext);
        if (clarification) return res.json({ answer: clarification, ...meetingMeta, deterministic: true });
        const reqPayload = meetingRequest(params);
        const inferStarted = performance.now();
        usageCtx = { requestId, category: 'meeting', streamingMode: 'non-streaming', model: reqPayload.model, started: inferStarted, appPreMs: inferStarted - started };
        const out = await generateWithProvider(reqPayload, { signal: abort.signal, legacyParams: reqPayload });
        const valStarted = performance.now();
        const checked = safeMeetingResponse(out.text, params);
        const validationMs = performance.now() - valStarted;
        recordUsage({
          requestId, provider: out.provider || llm.id, model: out.model || reqPayload.model, category: 'meeting',
          streamingMode: 'non-streaming', status: 'completed', finishReason: out.finishReason, guarded: checked.guarded,
          appPreMs: usageCtx.appPreMs, validationMs, providerTotalMs: out.providerStats?.totalMs ?? null,
          totalMs: performance.now() - inferStarted, usage: out.usage,
        });
        return res.json({ answer: checked.text, ...meetingMeta, guarded: checked.guarded });
      }
      const { previous, found } = interviewRoute(params, live, ownerProfile);
      const directFalsePremise = found?.mode === 'direct' && !found.sections ? detectFalsePremise(params.question, `${params.resume}\n${params.playbook}`, { language: params.language }) : null;
      if (found?.mode === 'direct' && !directFalsePremise) return res.json({ answer: found.answer, source: 'prepared', responseLanguage: params.language, intent: found.intent, confidence: found.confidence, guideTopic: found.guideTopic, evidenceSections: found.sections, normalizedQuestion: params.question });
      const prepared = prepareTurn(prepare, params, previous, live);
      const guard = guardOf(params, prepared, found, previous);
      if (guard && !allowedAnswer(guard.text, params)) guard.text = unavailable(params.language);
      if (guard && !live) {
        log('Guard', `${guard.source}: resposta sem chamar o modelo`);
        return res.json({
          answer: guard.text,
          source: guard.source,
          intent: guard.intent || prepared.intent,
          ...(guard.verificationNote ? { verificationNote: guard.verificationNote } : {}),
        });
      }
      enrichEvidence(params, prepared);
      if (found) prepared.preparedAnswer = found.answer;
      const buffered = (params.mode === 'interview' && introduction(params.question)) || Boolean(live && (guard || profileQuestion(params.question) || /clean architecture|production issue|mistake|legacy .net|problema crítico|erro que/i.test(params.question))) || requiresBufferedValidation(params, prepared, previous);
      const llmReq = buildInterviewLlmRequest(prepared, llm.model);
      const privacyMeta = buildAnswerPrivacyMeta({ params, prepared, found, previous, buffered });
      const cloudMessages = live ? null : buildCloudMessagesIfEligible(privacyMeta, { params, previous });
      const inferStarted = performance.now();
      usageCtx = { requestId, category: 'answer', streamingMode: 'non-streaming', model: llmReq.model, started: inferStarted, appPreMs: inferStarted - started };
      const request = {
        requestMeta: privacyMeta,
        question: params.question,
        language: params.language,
        localRequest: llmReq,
        cloudMessages,
        candidateContext: { resume: params.resume, job: params.job, playbook: params.playbook, preparedAnswer: found?.answer || '' },
        signal: abort.signal,
        legacyParams: prepared,
        onAttempt: ({ provider, model }) => { usageCtx.provider = provider; usageCtx.model = model; },
        callLocal: (reqLocal, opts) => generateWithProvider(reqLocal, opts),
      };
      let out = await router.generate(request);
      if (needsAnswerRetry(out.text, params, prepared, previous)) {
        correctRequest(request, params, out, out.usage, 'non-streaming');
        out = await router.generate(request);
        log('ResponseValidation', 'corrected=' + allowedAnswer(out.text, params));
      }
      usageCtx.provider = out.provider;
      usageCtx.model = out.model;
      const rawText = out.text;
      const valStarted = performance.now();
      const checked = safeResult(buffered
        ? validatedPersonal(rawText, { params, prepared, previous, noEvidence: privacyMeta.excerpts.noEvidence }, guard)
        : validateConceptualAnswer(rawText, { params, prepared, previous }), params, ownerProfile);
      const validationMs = performance.now() - valStarted;
      recordUsage({
        requestId, provider: out.provider || llm.id, model: out.model || llmReq.model, mode: out.mode,
        ...turnMetrics(out, prepared, req, performance.now() - started),
        category: 'answer', streamingMode: 'non-streaming', status: 'completed', finishReason: out.finishReason,
        routingReason: out.routingReason, fallbackReason: out.fallback?.reason || null,
        guarded: checked.guarded, appPreMs: usageCtx.appPreMs, validationMs,
        providerTotalMs: out.providerStats?.totalMs ?? null, totalMs: performance.now() - started,
        usage: out.usage, estimatedCostUsd: out.estimatedCostUsd, costBasis: out.costBasis,
      });
      log('LlmComplete', `provider=${out.provider || llm.id} model=${out.model || llmReq.model} total=${seconds(performance.now() - started)}`);
      res.json({
        answer: checked.text, ...turnMetrics(out, prepared, req, performance.now() - started),
        source: found ? 'prepared+ai' : 'ai',
        storyId: prepared.storyId || null,
        provider: out.provider || llm.id,
        model: out.model || llmReq.model,
        llmMode: out.mode,
        routingReason: out.routingReason,
        fallback: out.fallback || null,
        privacyBlockedCloud: Boolean(out.privacyBlockedCloud),
        finishReason: out.finishReason || 'stop',
        truncated: out.finishReason === 'length',
        incomplete: out.finishReason === 'length',
        estimatedCostUsd: out.estimatedCostUsd ?? null,
        costBasis: out.costBasis ?? null,
        guarded: checked.guarded,
        unverified: unverifiedOf(params, prepared, rawText),
      });
    } catch (error) {
      if (usageCtx) {
        recordUsage({
          requestId: usageCtx.requestId, provider: usageCtx.provider || error?.provider || llm.id, model: usageCtx.model || error?.model, mode: router.mode,
          category: usageCtx.category, streamingMode: usageCtx.streamingMode,
          status: (abort.signal.aborted || isAbortError(error)) ? 'cancelled' : 'error',
          errorCategory: classifyErrorCategory(error), appPreMs: usageCtx.appPreMs, totalMs: performance.now() - usageCtx.started,
        });
      }
      if (abort.signal.aborted) { log('Llm', 'geração cancelada (cliente desconectou)'); return res.end(); }
      next(error);
    }
  });

  app.post('/api/answer-stream', async (req, res, next) => {
    // Se o navegador desiste (nova pergunta, aba fechada), cancelamos a geração no provedor para liberar recursos.
    const abort = new AbortController();
    res.on('close', () => { if (!res.writableEnded) abort.abort(); });
    let usageCtx = null;
    try {
      const valid = validateAnswerBody(req.body);
      const ownerProfile = isOwnerProfile(req);
      const params = valid && scopeParams(valid, { allowPrivateAliases: ownerProfile });
      if (!params) return res.status(400).json({ error: 'Dados inválidos. Confira pergunta, idioma e limites.' });
      const traceId = cleanTraceId(req);
      const requestId = createRequestId(traceId);
      const routingStarted = performance.now();
      const live = primary(params);
      params.primaryInterview = live;
      const candidate = live ? null : conversationReply({ ...params, allowPrivateDataset: ownerProfile });
      const reply = candidate && allowedAnswer(candidate.answer, params) ? candidate : null;
      const timing = { routingMs: performance.now() - routingStarted };
      if (reply) {
        const { answer: text, ...meta } = reply;
        const latencyMs = timing.routingMs;
        disableNagle(req, res);
        res.status(200).set(NDJSON_HEADERS);
        res.write(`${JSON.stringify({ meta: { ...meta, latencyMs, timing, ...(traceId ? { traceId } : {}) } })}\n`);
        res.write(`${JSON.stringify({ text })}\n`);
        res.write(`${JSON.stringify({ done: true, stats: { source: reply.source, firstMs: latencyMs, totalMs: latencyMs } })}\n`);
        return res.end();
      }
      const routed = live ? null : routeCoding(params, prepare, planMode);
      if (routed?.coding.prepared) {
        const { prepared } = routed.coding;
        logContent('Question', params.question);
        disableNagle(req, res);
        res.status(200).set(NDJSON_HEADERS);
        res.write(`${JSON.stringify({ meta: codingMeta(routed.coding, { contextTokens: 0, latencyMs: prepared.latencyMs, timing, ...(traceId ? { traceId } : {}) }) })}\n`);
        res.write(`${JSON.stringify({ text: prepared.text })}\n`);
        res.write(`${JSON.stringify({ done: true, stats: { firstMs: prepared.latencyMs, totalMs: prepared.latencyMs, source: 'coding-prepared' } })}\n`);
        return res.end();
      }
      if (routed) {
        logContent('Question', params.question);
        const codingChoice = await resolveAppCodingModel();
        const codingReq = { ...routed.request, model: codingChoice.model, maxOutputTokens: routed.request.numPredict, purpose: 'coding', privacy: 'local-only' };
        const codingPrivacyMeta = buildCodingPrivacyMeta(params, routed);
        const started = performance.now();
        usageCtx = { requestId, category: 'coding', streamingMode: 'direct', model: codingChoice.model, started, appPreMs: started - routingStarted };
        let localChosen = codingChoice;
        const routedStream = await router.stream({
          requestMeta: codingPrivacyMeta,
          question: params.question,
          language: params.language,
          localRequest: codingReq,
          cloudMessages: null,
          candidateContext: { resume: params.resume, job: params.job, playbook: params.playbook },
          signal: abort.signal,
          onAttempt: ({ provider, model }) => { usageCtx.provider = provider; usageCtx.model = model; },
          callLocal: async (reqLocal, opts) => {
            const { result, chosen } = await startCoding(
              request => streamWithProvider(request, { signal: opts.signal, legacyParams: request }),
              reqLocal, codingChoice, llm.model
            );
            localChosen = chosen;
            return result;
          },
        });
        const usedModel = routedStream.provider === llm.id ? localChosen.model : routedStream.model;
        const codingFallbackInfo = routedStream.fallback || (routedStream.provider === llm.id ? localChosen.fallback : false);
        usageCtx.provider = routedStream.provider;
        usageCtx.model = usedModel;
        beginNdjsonStream(req, res, codingMeta(routed.coding, {
          contextTokens: routed.tokens,
          provider: routedStream.provider,
          model: usedModel,
          llmMode: routedStream.mode,
          routingReason: routedStream.routingReason,
          fallback: codingFallbackInfo,
          privacyBlockedCloud: Boolean(routedStream.privacyBlockedCloud),
          timing,
          ...(traceId ? { traceId } : {}),
        }));
        const streamed = await pipeEvents(routedStream.events, {
          res, started, signal: abort.signal, provider: routedStream.provider, model: usedModel,
          firstEventTimeoutMs: routedStream.firstEventTimeoutMs, totalTimeoutMs: routedStream.totalTimeoutMs,
        });
        const cost = router.estimateCost({ provider: routedStream.provider, model: usedModel, usage: streamed.usage });
        log('CodingLlm', `provider=${routedStream.provider} model=${usedModel}${routedStream.fallback ? ` (fallback:${routedStream.fallback.reason})` : ''} first_token=${seconds(streamed.firstMs ?? streamed.totalMs)} total=${seconds(streamed.totalMs)}`);
        res.write(`${JSON.stringify({ done: true, finishReason: streamed.finishReason || 'stop', truncated: streamed.finishReason === 'length', stats: { ...(streamed.stats || {}), provider: routedStream.provider, model: usedModel, firstMs: streamed.firstMs, totalMs: streamed.totalMs, usage: streamed.usage, estimatedCostUsd: cost.estimatedCostUsd, costBasis: cost.costBasis } })}\n`);
        res.end();
        recordUsage({
          requestId, provider: routedStream.provider, model: usedModel, mode: routedStream.mode,
          category: 'coding', streamingMode: 'direct', status: 'completed', finishReason: streamed.finishReason,
          routingReason: routedStream.routingReason, fallbackReason: routedStream.fallback?.reason || (localChosen.fallback && routedStream.provider === llm.id ? 'coding_model_fallback' : null),
          appPreMs: usageCtx.appPreMs, providerFirstTextMs: streamed.providerFirstTextMs,
          firstVisibleTextMs: streamed.firstVisibleTextMs, providerTotalMs: streamed.stats?.totalMs ?? null,
          totalMs: streamed.totalMs, usage: streamed.usage, eventCount: streamed.textEventCount,
          estimatedCostUsd: cost.estimatedCostUsd, costBasis: cost.costBasis,
        });
        return;
      }
      if (params.mode === 'meeting') {
        // Uma única chamada ao modelo; as três seções (dizer / pergunta / ponto-chave) vêm na mesma resposta.
        logContent('Question', params.question);
        log('Meeting', `${params.meetingContext.length} falas de contexto`);
        const clarification = meetingClarification(params.question, params.meetingContext);
        if (clarification) {
          disableNagle(req, res);
          res.status(200).set(NDJSON_HEADERS);
          res.write(`${JSON.stringify({ meta: { ...meetingMeta, deterministic: true, contextLines: params.meetingContext.length, timing, ...(traceId ? { traceId } : {}) } })}\n`);
          res.write(`${JSON.stringify({ text: clarification })}\n`);
          res.write(`${JSON.stringify({ done: true, stats: { firstMs: 1, totalMs: 1, source: 'meeting-clarification' } })}\n`);
          return res.end();
        }
        const reqPayload = meetingRequest(params);
        const started = performance.now();
        usageCtx = { requestId, category: 'meeting', streamingMode: 'buffered', model: reqPayload.model, started, appPreMs: started - routingStarted };
        const events = await streamWithProvider(reqPayload, { signal: abort.signal, legacyParams: reqPayload });
        beginNdjsonStream(req, res, { ...meetingMeta, contextLines: params.meetingContext.length, timing, ...(traceId ? { traceId } : {}) });
        // Reunião: só exibe após checar a resposta curta, sem outra chamada ao modelo.
        const generated = await pipeEvents(events, { res: null, started, signal: abort.signal, provider: llm.id, model: reqPayload.model });
        const valStarted = performance.now();
        const checked = safeMeetingResponse(generated.text, params);
        const validationMs = performance.now() - valStarted;
        const firstMs = performance.now() - started, totalMs = firstMs;
        res.write(`${JSON.stringify({ text: checked.text })}\n`);
        log('Meeting', `checked_text=${seconds(firstMs)} total=${seconds(totalMs)}${checked.guarded ? ' (replaced unsupported progress)' : ''}`);
        res.write(`${JSON.stringify({ done: true, guarded: checked.guarded, stats: { ...(generated.stats || {}), modelFirstMs: generated.providerFirstTextMs, firstMs, totalMs } })}\n`);
        res.end();
        recordUsage({
          requestId, provider: llm.id, model: reqPayload.model, category: 'meeting', streamingMode: 'buffered', status: 'completed',
          finishReason: generated.finishReason, guarded: checked.guarded, appPreMs: usageCtx.appPreMs,
          providerFirstTextMs: generated.providerFirstTextMs, firstVisibleTextMs: firstMs, validationMs,
          providerTotalMs: generated.stats?.totalMs ?? null, totalMs, usage: generated.usage, eventCount: 1,
        });
        return;
      }
      const lookupStarted = performance.now();
      const { previous, found } = interviewRoute(params, live, ownerProfile);
      if (!previous) timing.lookupMs = performance.now() - lookupStarted;
      const directFalsePremise = found?.mode === 'direct' && !found.sections ? detectFalsePremise(params.question, `${params.resume}\n${params.playbook}`, { language: params.language }) : null;
      if (found?.mode === 'direct' && !directFalsePremise) {
        // Resposta pronta: nada de provedor LLM; a primeira linha já traz o texto completo.
        logContent('Question', params.question);
        disableNagle(req, res);
        res.status(200).set(NDJSON_HEADERS);
        res.write(`${JSON.stringify({ meta: { source: 'prepared', responseLanguage: params.language, intent: found.intent, confidence: found.confidence, guideTopic: found.guideTopic, evidenceSections: found.sections, normalizedQuestion: params.question,
          kind: found.kind, follow: found.follow, contextTokens: 0, latencyMs: found.latencyMs, timing, ...(traceId ? { traceId } : {}) } })}\n`);
        res.write(`${JSON.stringify({ text: found.answer })}\n`);
        res.write(`${JSON.stringify({ done: true, stats: { firstMs: found.latencyMs, totalMs: found.latencyMs, source: 'prepared' } })}\n`);
        return res.end();
      }
      const prepared = prepareTurn(prepare, params, previous, live);
      timing.intentMs = prepared.intentMs;
      timing.contextMs = prepared.prepMs - (prepared.intentMs ?? 0);
      const guard = guardOf(params, prepared, found, previous);
      if (guard && !allowedAnswer(guard.text, params)) guard.text = unavailable(params.language);
      if (guard && !live) {
        // Sem fonte verificada o modelo pequeno inventaria a resposta: devolvemos uma resposta honesta/roteiro sem chamá-lo.
        log('Guard', `${guard.source}: resposta sem chamar o modelo`);
        disableNagle(req, res);
        res.status(200).set(NDJSON_HEADERS);
        res.write(`${JSON.stringify({ meta: { source: guard.source, intent: guard.intent || prepared.intent, contextTokens: 0, latencyMs: performance.now() - routingStarted, timing, ...(guard.verificationNote ? { verificationNote: guard.verificationNote } : {}), ...(traceId ? { traceId } : {}) } })}\n`);
        res.write(`${JSON.stringify({ text: guard.text })}\n`);
        res.write(`${JSON.stringify({ done: true, stats: { firstMs: performance.now() - routingStarted, totalMs: performance.now() - routingStarted, source: guard.source } })}\n`);
        return res.end();
      }
      enrichEvidence(params, prepared);
      if (found) prepared.preparedAnswer = found.answer;
      const buffered = (params.mode === 'interview' && introduction(params.question)) || Boolean(live && (guard || profileQuestion(params.question) || /clean architecture|production issue|mistake|legacy .net|problema crítico|erro que/i.test(params.question))) || requiresBufferedValidation(params, prepared, previous);
      prepared.timing = timing;
      const llmReq = buildInterviewLlmRequest(prepared, llm.model);
      const privacyMeta = buildAnswerPrivacyMeta({ params, prepared, found, previous, buffered });
      const cloudMessages = live ? null : buildCloudMessagesIfEligible(privacyMeta, { params, previous });
      const started = performance.now();
      const streamingMode = buffered ? 'buffered' : 'sentence-guarded';
      usageCtx = { requestId, category: 'answer', streamingMode, model: llmReq.model, started, appPreMs: started - routingStarted };
      const request = {
        requestMeta: privacyMeta,
        question: params.question,
        language: params.language,
        localRequest: llmReq,
        cloudMessages,
        candidateContext: { resume: params.resume, job: params.job, playbook: params.playbook, preparedAnswer: found?.answer || '' },
        signal: abort.signal,
        legacyParams: prepared,
        started,
        createGuard: buffered ? null : () => createConceptualStreamGuard({ params, prepared, previous }),
        onAttempt: ({ provider, model }) => { usageCtx.provider = provider; usageCtx.model = model; },
        callLocal: (reqLocal, opts) => streamWithProvider(reqLocal, opts),
      };
      let routedStream = await router.stream(request);
      usageCtx.provider = routedStream.provider;
      usageCtx.model = routedStream.model;
      const followUpTokens = previous ? Math.ceil((`${previous.question || ''}\n${previous.answer || ''}`).length / 4) : 0;
      const preparedTokens = found?.answer ? Math.ceil(found.answer.length / 4) : 0;
      beginNdjsonStream(req, res, {
        source: found ? 'prepared+ai' : 'ai',
        provider: routedStream.provider,
        model: routedStream.model,
        llmMode: routedStream.mode,
        routingReason: routedStream.routingReason,
        fallback: routedStream.fallback || null,
        privacyBlockedCloud: Boolean(routedStream.privacyBlockedCloud),
        intent: prepared.intent, mode: prepared.mode, followUp: Boolean(previous), storyId: prepared.storyId || null,
        preparedIntent: found?.intent, confidence: found?.confidence, follow: found?.follow, bufferedValidation: buffered,
        streamingMode, contextChars: prepared.context.chars, ...turnMetrics(routedStream, prepared, req),
        followUpTokens, preparedTokens,
        prepMs: prepared.prepMs, timing, ...(traceId ? { traceId } : {}),
      });
      let rejected = false;
      let streamed;
      if (!buffered) {
        streamed = await pipeEvents(routedStream.events, {
          res, started, signal: abort.signal,
          acceptPiece(piece) {
            rejected ||= !allowedAnswer(piece, params);
            return !rejected;
          },
          guard: createConceptualStreamGuard({ params, prepared, previous }),
          ...(routedStream.guard ? { guard: routedStream.guard, prePeeked: routedStream.prePeeked } : {}),
          provider: routedStream.provider, model: routedStream.model,
          firstEventTimeoutMs: routedStream.firstEventTimeoutMs, totalTimeoutMs: routedStream.totalTimeoutMs,
        });
      }
      if (buffered || rejected) {
        // High-risk personal factual turns: validate BEFORE emitting any text to the UI so unsupported claims are never displayed.
        // Uses finite personal buffer limit (`maxBufferedPersonalChars`) — never silently truncates high-risk answers.
        const collect = () => pipeEvents(routedStream.events, {
          res: null, started: performance.now(), signal: abort.signal, provider: routedStream.provider, model: routedStream.model,
          maxOutputChars: STREAM_LIMITS.maxBufferedPersonalChars,
          firstEventTimeoutMs: routedStream.firstEventTimeoutMs, totalTimeoutMs: routedStream.totalTimeoutMs,
        });
        let generated = streamed || await collect();
        if (rejected || needsAnswerRetry(generated.text, params, prepared, previous)) {
          correctRequest(request, params, routedStream, generated.usage, streamingMode);
          res.write(JSON.stringify({ reset: true, responseLanguage: params.language }) + '\n');
          routedStream = await router.stream({ ...request, started: performance.now(), createGuard: null });
          generated = await collect();
          log('ResponseValidation', 'corrected=' + allowedAnswer(generated.text, params));
        }
        const valStarted = performance.now();
        const ctx = { params, prepared, previous, noEvidence: privacyMeta.excerpts.noEvidence };
        const checked = safeResult(buffered ? validatedPersonal(generated.text, ctx, guard)
          : validateConceptualAnswer(generated.text, ctx), params, ownerProfile);
        const validationMs = performance.now() - valStarted;
        const firstMs = performance.now() - started;
        const totalMs = firstMs;
        const cost = router.estimateCost({ provider: routedStream.provider, model: routedStream.model, usage: generated.usage });
        res.write(`${JSON.stringify({ text: checked.text })}\n`);
        if (generated.providerFirstTextMs !== null) log('LlmFirstToken', `provider=${routedStream.provider} first=${seconds(generated.providerFirstTextMs)}`);
        logProviderTimingStats(generated.stats, routedStream.provider);
        log('LlmComplete', `provider=${routedStream.provider} total=${seconds(totalMs)}${checked.guarded ? ` (validated-replace: ${checked.reasons.join(',')})` : ' (validated)'}`);
        res.write(`${JSON.stringify({ done: true, guarded: checked.guarded, finishReason: generated.finishReason || 'stop', truncated: generated.finishReason === 'length', incomplete: generated.finishReason === 'length', stats: { ...(generated.stats || {}), provider: routedStream.provider, model: routedStream.model, modelFirstMs: generated.providerFirstTextMs, firstMs, totalMs, usage: generated.usage, estimatedCostUsd: cost.estimatedCostUsd, costBasis: cost.costBasis }, unverified: unverifiedOf(params, prepared, generated.text) })}\n`);
        res.end();
        recordUsage({
          requestId, provider: routedStream.provider, model: routedStream.model, mode: routedStream.mode,
          category: 'answer', streamingMode: 'buffered', status: 'completed', finishReason: generated.finishReason,
          routingReason: routedStream.routingReason, fallbackReason: routedStream.fallback?.reason || null,
          ...turnMetrics(routedStream, prepared, req, performance.now() - routingStarted), guarded: checked.guarded, appPreMs: usageCtx.appPreMs,
          providerFirstTextMs: generated.providerFirstTextMs, firstVisibleTextMs: firstMs, validationMs,
          providerTotalMs: generated.stats?.totalMs ?? null, totalMs: performance.now() - routingStarted, usage: generated.usage, eventCount: 1,
          estimatedCostUsd: cost.estimatedCostUsd, costBasis: cost.costBasis,
        });
        return;
      }
      const { firstMs, modelFirstMs, totalMs, stats, text, rawText, guarded, reasons } = streamed;
      const cost = router.estimateCost({ provider: routedStream.provider, model: routedStream.model, usage: streamed.usage });
      if (firstMs !== null) log('LlmFirstToken', `provider=${routedStream.provider} first=${seconds(firstMs)}`);
      logProviderTimingStats(stats, routedStream.provider);
      log('LlmComplete', `provider=${routedStream.provider} total=${seconds(totalMs)}${guarded ? ` (conceptual-guard: ${reasons.join(',')})` : ''}`);
      res.write(`${JSON.stringify({ done: true, guarded, finishReason: streamed.finishReason || 'stop', truncated: streamed.finishReason === 'length', incomplete: streamed.finishReason === 'length', stats: { ...(stats || {}), provider: routedStream.provider, model: routedStream.model, modelFirstMs, firstMs, totalMs, usage: streamed.usage, estimatedCostUsd: cost.estimatedCostUsd, costBasis: cost.costBasis }, unverified: unverifiedOf(params, prepared, rawText || text) })}\n`);
      res.end();
      recordUsage({
        requestId, provider: routedStream.provider, model: routedStream.model, mode: routedStream.mode,
        category: 'answer', streamingMode: 'sentence-guarded', status: 'completed', finishReason: streamed.finishReason,
        routingReason: routedStream.routingReason, fallbackReason: routedStream.fallback?.reason || null,
        ...turnMetrics(routedStream, prepared, req, performance.now() - routingStarted), guarded, appPreMs: usageCtx.appPreMs, providerFirstTextMs: streamed.providerFirstTextMs,
        firstVisibleTextMs: streamed.firstVisibleTextMs, providerTotalMs: stats?.totalMs ?? null,
        totalMs: performance.now() - routingStarted, usage: streamed.usage, eventCount: streamed.textEventCount,
        estimatedCostUsd: cost.estimatedCostUsd, costBasis: cost.costBasis,
      });
    } catch (error) {
      if (usageCtx) {
        recordUsage({
          requestId: usageCtx.requestId, provider: usageCtx.provider || error?.provider || llm.id, model: usageCtx.model || error?.model, mode: router.mode,
          category: usageCtx.category, streamingMode: usageCtx.streamingMode,
          status: (abort.signal.aborted || isAbortError(error)) ? 'cancelled' : 'error',
          errorCategory: classifyErrorCategory(error), appPreMs: usageCtx.appPreMs, totalMs: performance.now() - usageCtx.started,
        });
      }
      if (abort.signal.aborted) { log('Llm', 'geração cancelada (cliente desconectou)'); return res.end(); }
      if (res.headersSent) {
        res.write(`${JSON.stringify({ error: publicMessage(error) })}\n`);
        return res.end();
      }
      if (isAbortError(error)) {
        disableNagle(req, res);
        res.status(200).set(NDJSON_HEADERS);
        res.write(`${JSON.stringify({ error: publicMessage(error) })}\n`);
        return res.end();
      }
      next(error);
    }
  });

  // "Aprofundar": perguntas complementares prováveis, cada uma com resposta pronta. Sob demanda (só quando o usuário clica),
  // UMA chamada ao modelo para o conjunto todo. Perguntas sobre a carreira só são respondidas a partir de fontes verificadas.
  app.post('/api/deepen', async (req, res, next) => {
    const abort = new AbortController();
    res.on('close', () => { if (!res.writableEnded) abort.abort(); });
    let usageCtx = null;
    try {
      const requestId = createRequestId(cleanTraceId(req));
      const { question, answer: given, mode = 'interview', intent: sentIntent, resume: rawResume = '', job: rawJob = '', playbook: rawPlaybook = '', meetingContext } = req.body || {};
      if (typeof question !== 'string' || !question.trim() || question.length > 3000 || typeof given !== 'string' || !given.trim() || given.length > 4000 ||
        !['interview', 'meeting'].includes(mode) || typeof rawResume !== 'string' || rawResume.length > 12000 || typeof rawJob !== 'string' || rawJob.length > 8000 ||
        typeof rawPlaybook !== 'string' || rawPlaybook.length > 13000)
        return res.status(400).json({ error: 'Dados inválidos.' });
      const resume = sanitizeUntrustedText(rawResume), job = sanitizeUntrustedText(rawJob), playbook = sanitizeUntrustedText(rawPlaybook);
      const ownerProfile = isOwnerProfile(req);
      res.set('Cache-Control', 'no-store');
      const q = sanitizeQuestionText(question.trim()), a = given.trim();
      if (ownerProfile && companyScopedReply({ question: q, mode, language: 'en' })?.allowDeepen === false) return res.json({
        items: [], unavailable: 'O registro contém apenas os fatos do CV para essa empresa. Adicione um relato confirmado para detalhar um caso.'
      });
      if (behavioralReply({ question: q, mode, language: 'en', playbook, allowPrivateDataset: ownerProfile })?.strategy) return res.json({
        items: [], unavailable: 'Use uma pergunta específica com fatos confirmados para detalhar desenvolvimento, feedback ou progresso.'
      });
      if (ownerProfile && screeningReply({ question: q, mode, language: 'en', resume, playbook })?.allowDeepen === false) return res.json({
        items: [], unavailable: 'Esta fala social não precisa de aprofundamento.'
      });
      if (ownerProfile && candidateExperienceReply({ question: q, mode })) return res.json({
        items: [], unavailable: 'Ausência de experiência confirmada pelo usuário. Não há um projeto pessoal com essa tecnologia para aprofundar.'
      });
      // Só usa o complemento preparado se a pergunta E a resposta original coincidirem.
      // O marcador verified vindo do navegador não prova correspondência.
      if (mode === 'interview') {
        const original = match(q);
        const allowPrepared = !(original?.kind === 'personal' && usingDefaultMatch && !ownerProfile);
        const items = allowPrepared && original?.mode === 'direct' && original.answer === a ? preparedFollowups(original.intent) : [];
        if (items.length) return res.json({ items, source: 'prepared', intent: original.intent });
      }
      const intent = typeof sentIntent === 'string' && /^[a-z]{3,20}$/.test(sentIntent) ? sentIntent : classifyQuestion(q);
      // A sensitive candidate fact (pay, tenure, credentials, employers) is personal whatever the client-sent intent says.
      const sensitive = mode === 'interview' ? sensitiveFactTopic(q) : null;
      const kind = mode === 'meeting' ? 'meeting' : (isPersonalIntent(intent) || sensitive) ? 'personal' : 'technical';
      // Same candidate-fact rules as the answer route: only the user's own resume/playbook can support them, never the job text or the
      // client-supplied "verified" flag. No support = no model call.
      if (mode === 'interview') {
        const own = scopeParams({ question: q, resume, job: '', playbook, mode }, { allowPrivateAliases: ownerProfile });
        const sources = `${own.resume}\n${own.playbook}`;
        const excerpt = sensitive === 'history' ? prepare(scopeParams({ question: q, resume, job, playbook, mode }, { allowPrivateAliases: ownerProfile }), { maxChars: 900, intent: 'behavioral' }) : null;
        const missing = (isPersonalIntent(intent) || asksPersonalExperience(q)) ? technologyGap(q, sources) : [];
        if ((sensitive && !factSupported(sensitive, q, sources, excerpt ? `${excerpt.resume}\n${excerpt.playbook}` : '')) || missing.length) {
          log('Deepen', 'fato sensível sem fonte confirmada: sem chamada ao modelo');
          return res.json({ items: [], unavailable: 'Sem fonte confirmada no CV/Playbook para esta informação. Adicione-a em Ajustes antes de aprofundar.' });
        }
      }
      const input = { question: q, answer: a, kind, intent };
      if (kind === 'meeting') input.context = cleanMeetingContext(meetingContext);
      if (kind === 'personal') {
        const ctx = prepare(scopeParams({ question: q, resume, job, playbook, mode }, { allowPrivateAliases: ownerProfile }), { maxChars: 900, intent: 'behavioral' });
        const parts = [ctx.resume && `RESUME:
${ctx.resume}`, ctx.playbook && `PLAYBOOK:
${ctx.playbook}`].filter(Boolean);
        if (!parts.length) {
          log('Deepen', 'pergunta pessoal sem fonte verificada: sem chamada ao modelo');
          return res.json({ items: [], unavailable: 'Sem história verificada no CV/Playbook para complementar esta resposta. Adicione-a em Ajustes.' });
        }
        input.sources = parts.join('\n\n');
      }
      const started = performance.now();
      const deepenReq = {
        messages: buildDeepenMessages(input),
        model: llm.model,
        numPredict: DEEPEN_NUM_PREDICT,
        maxOutputTokens: DEEPEN_NUM_PREDICT,
        temperature: 0.3,
        purpose: 'deepen',
        privacy: 'local-only',
      };
      usageCtx = { requestId, category: 'deepen', streamingMode: 'non-streaming', model: deepenReq.model, started };
      const out = await generateWithProvider(deepenReq, { signal: abort.signal, legacyParams: deepenReq });
      const raw = out.text;
      const valStarted = performance.now();
      if (kind === 'meeting' && hasUnverifiedMeetingProgress(raw)) {
        recordUsage({
          requestId, provider: out.provider || llm.id, model: out.model || deepenReq.model, category: 'deepen',
          streamingMode: 'non-streaming', status: 'completed', finishReason: out.finishReason, guarded: true,
          validationMs: performance.now() - valStarted, providerTotalMs: out.providerStats?.totalMs ?? null,
          totalMs: performance.now() - started, usage: out.usage,
        });
        return res.json({ items: [], unavailable: 'Não há informação confirmada sobre o seu progresso para sugerir essa fala.' });
      }
      const items = kind === 'meeting' ? parseMeetingDeepen(raw, { answer: a })
        : parseInterviewDeepen(raw, { question: q, answer: a, personal: kind === 'personal', expected: kind === 'personal' ? personalQuestions(intent) : [], sources: input.sources || '' });
      // Figures and personal claims the candidate's own sources never stated cannot appear in a complement; the question and client verified flag are never evidence.
      const known = `${input.sources || ''}\n${resume}\n${playbook}`;
      const affKnown = canonicalizeNumbers(affirmativeSources(known));
      const safe = kind === 'meeting' ? items : items.filter(item => !claimFigures(item.text, known).length &&
        !unsupportedQuantities(item.text, known).length &&
        !PROMPT_LEAK_RE.test(item.text) &&
        (kind !== 'personal' || (!unverifiedDetails(item.text, affKnown, '').some(flag => /\d/.test(flag)) && !unsupportedImpact(item.text, known) &&
          !findUnsupportedCertificationClaim(item.text, known) && !findEmployerViolation(item.text, { sources: known }))) &&
        (kind !== 'technical' || !hasPersonalClaim(item.text)));
      const validationMs = performance.now() - valStarted;
      recordUsage({
        requestId, provider: out.provider || llm.id, model: out.model || deepenReq.model, category: 'deepen',
        streamingMode: 'non-streaming', status: 'completed', finishReason: out.finishReason, guarded: safe.length < items.length,
        validationMs, providerTotalMs: out.providerStats?.totalMs ?? null,
        totalMs: performance.now() - started, usage: out.usage,
      });
      log('Deepen', `${kind} · ${safe.length} itens · ${seconds(performance.now() - started)}`);
      res.json(safe.length ? { items: safe } : { items: [], unavailable: 'Não consegui gerar complementos confiáveis para esta resposta.' });
    } catch (error) {
      if (usageCtx) {
        recordUsage({
          requestId: usageCtx.requestId, provider: llm.id, model: usageCtx.model, category: usageCtx.category,
          streamingMode: usageCtx.streamingMode, status: (abort.signal.aborted || isAbortError(error)) ? 'cancelled' : 'error',
          errorCategory: classifyErrorCategory(error), totalMs: performance.now() - usageCtx.started,
        });
      }
      if (abort.signal.aborted) { log('Deepen', 'geração cancelada (cliente desconectou)'); return res.end(); }
      next(error);
    }
  });

  // Valida o código C# gerado SÓ por compilação (nunca executa). Roda depois da resposta, sem bloquear a exibição.
  app.post('/api/validate-code', async (req, res, next) => {
    try {
      const { code, language, question = '', complexity = '', explanation = '' } = req.body || {};
      if (typeof code !== 'string' || !code.trim() || code.length > MAX_SOURCE_CHARS || typeof question !== 'string' || typeof complexity !== 'string' || typeof explanation !== 'string')
        return res.status(400).json({ error: 'Dados inválidos.' });
      res.set('Cache-Control', 'no-store');
      if (language !== 'csharp') return res.json({ status: 'skipped', message: 'Compile check is available for C# only.', warnings: [] });
      const started = performance.now();
      const result = await inspectCode(code, question, complexity, explanation);
      log('CodingValidate', `${result.status} em ${seconds(performance.now() - started)}${result.warnings.length ? ` · ${result.warnings.length} aviso(s)` : ''}`);
      res.json(result);
    } catch (error) { next(error); }
  });

  const inspectCode = async (code, question, complexity, explanation = '') => {
    const warnings = sanityCheckCSharp(code, { question: question.slice(0, 500), complexity: complexity.slice(0, 300), explanation: explanation.slice(0, 1500) });
    const result = await checkCode(code);
    return { status: result.status, message: result.message, warnings: warnings.map(w => w.message) };
  };
  const problemsOf = r => [...(r.status === 'error' ? [`Compile error: ${r.message}`] : []), ...r.warnings];

  // Uma única tentativa de correção: o modelo recebe os problemas apontados pelas checagens e só substitui a resposta
  // se a nova versão tiver menos problemas (nunca piora o que já está na tela).
  app.post('/api/repair-code', async (req, res, next) => {
    const abort = new AbortController();
    res.on('close', () => { if (!res.writableEnded) abort.abort(); });
    let usageCtx = null;
    try {
      const requestId = createRequestId(cleanTraceId(req));
      const { question, answer: previous, problems, language } = req.body || {};
      if (language !== 'csharp' || typeof question !== 'string' || !question.trim() || question.length > 3000 || typeof previous !== 'string' || !previous.trim() || previous.length > 12000 ||
        !Array.isArray(problems) || !problems.length || problems.length > 12 || problems.some(p => typeof p !== 'string' || p.length > 400))
        return res.status(400).json({ error: 'Dados inválidos.' });
      res.set('Cache-Control', 'no-store');
      const started = performance.now();
      const messages = buildRepairMessages({ question: question.trim(), language, answer: previous, problems });
      const repairModel = (await resolveAppCodingModel()).model;
      const repairReq = {
        messages, numPredict: CODING_NUM_PREDICT, maxOutputTokens: CODING_NUM_PREDICT,
        temperature: 0.1, model: repairModel, purpose: 'coding-repair', privacy: 'local-only',
      };
      usageCtx = { requestId, category: 'coding-repair', streamingMode: 'non-streaming', model: repairModel, started };
      const out = await generateWithProvider(repairReq, { signal: abort.signal, legacyParams: repairReq });
      const text = out.text;
      recordUsage({
        requestId, provider: out.provider || llm.id, model: out.model || repairModel, category: 'coding-repair',
        streamingMode: 'non-streaming', status: 'completed', finishReason: out.finishReason,
        providerTotalMs: out.providerStats?.totalMs ?? null, totalMs: performance.now() - started, usage: out.usage,
      });
      const parsed = parseCodingResponse(text);
      if (!parsed.hasCode || parsed.code.length > MAX_SOURCE_CHARS) return res.json({ improved: false, reason: 'no-code' });
      const complexity = parsed.sections.find(s => s.title === 'COMPLEXITY')?.body || '';
      const result = await inspectCode(parsed.code, question, complexity, parsed.explanation);
      const before = problems.length, after = problemsOf(result).length;
      log('CodingRepair', `antes: ${problems.length} · depois: ${problemsOf(result).length} · ${before} → ${after} problema(s) em ${seconds(performance.now() - started)}`);
      res.json({ improved: after < before, answer: text, ...result });
    } catch (error) {
      if (usageCtx) {
        recordUsage({
          requestId: usageCtx.requestId, provider: llm.id, model: usageCtx.model, category: usageCtx.category,
          streamingMode: usageCtx.streamingMode, status: (abort.signal.aborted || isAbortError(error)) ? 'cancelled' : 'error',
          errorCategory: classifyErrorCategory(error), totalMs: performance.now() - usageCtx.started,
        });
      }
      if (abort.signal.aborted) return res.end();
      next(error);
    }
  });

  app.use('/api', notFound);
  app.use(errorHandler);
  return app;
}

/** Carrega ASR (Moonshine quando STREAMING_CAPTIONS=1; caso contrário Whisper) e provedor LLM ao iniciar o servidor, em paralelo. Falhas são logadas e não derrubam o servidor. */
export async function warmup({ speech = transcriber, streaming = streamingTranscriber, ollama, llmProvider = defaultOllamaProvider, env = process.env } = {}) {
  const started = performance.now();
  const useStreaming = Boolean(streaming?.enabled ?? streamingConfig(env).enabled);
  const asrWarmup = useStreaming
    ? Promise.resolve(streaming.warmup?.()).then(r => r && log('StreamingASR', `modelo residente na memória (engine=${r.engine} carga ${r.loadSeconds ?? '?'}s)`))
      .catch(e => logError('StreamingASR', 'falha no aquecimento (fallback para Whisper sob demanda)', e))
    : Promise.resolve(speech.warmup?.()).then(r => r && log('Whisper', `modelo residente na memória (carga ${r.loadSeconds}s)`))
      .catch(e => logError('Whisper', 'falha no aquecimento', e));
  const llmWarmup = typeof ollama === 'function'
    ? ollama
    : (llmProvider === defaultOllamaProvider
      ? ollamaWarmup
      : () => (typeof llmProvider?.warmup === 'function'
        ? llmProvider.warmup({ messages: buildMessages({ question: 'Reply with OK.', resume: '', job: '', playbook: '', style: '', language: 'en', mode: 'qa' }) })
        : Promise.resolve(null)));
  await Promise.allSettled([
    asrWarmup,
    Promise.resolve(llmWarmup()).then(r => r && log('Ollama', `${llmProvider?.model || MODEL} carregado e aquecido (carga ${seconds(r.loadMs ?? 0)}, prompt base ${r.promptTokens ?? 0} tokens)`))
      .catch(e => logError('Ollama', 'falha no aquecimento', e))
  ]);
  log('Warmup', `concluído em ${seconds(performance.now() - started)}`);
}

/** Encerra os workers que pertencem a este servidor, inclusive o launcher da venv no Windows. */
export const shutdownRuntime = () => {
  transcriber.close();
  streamingTranscriber.close({ force: true });
};
