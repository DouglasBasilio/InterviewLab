import { setTimeout as wait } from 'node:timers/promises';
import { interviewPayload } from './interview-payload.mjs';
/**
 * Secure, deterministic, provider-independent LLM router with bounded `Groq -> Ollama` fallback.
 *
 * Guarantees:
 * - Default mode is `local` (Ollama only, zero external calls).
 * - F-01: Enforces fail-closed server-side security gate (`securityGate.effectiveAllowed === true`)
 *   before any cloud inference, health check, or model discovery.
 * - F-02: Enforces canonical or explicitly expanded interview scope and
 *   pre-dispatch payload inspection.
 * - F-03: Zero external health/model requests in local mode, without consent, or with closed gate;
 *   caches authorized cloud health; cooperatively cancels in-flight cloud calls on consent revocation
 *   or mode switch to local.
 * - F-05: Session-scoped estimated budget tracker with fail-closed invalid config handling and
 *   conservative charge/request retention on aborted or failed dispatched calls.
 * - Never falls back `Ollama -> Groq`.
 * - Never falls back after user cancellation, consent revocation, security-gate block, privacy denial,
 *   budget denial, or visible partial text.
 * - Never concatenates partial outputs from two providers.
 */
import {
  LLM_ERROR_CATEGORIES,
  LlmProviderError,
  STREAM_LIMITS,
  assertLlmProvider,
  classifyErrorCategory,
  closeIteratorBounded,
  createAbortError,
  isAbortError,
  mergeUsage,
  nextIteratorStep,
  normalizeProviderError,
} from './provider.mjs';
import {
  CLOUD_CONSENT_DISCLOSURE,
  buildCanonicalCloudMessages,
  evaluateCloudPolicy,
  inspectCloudMessages,
} from './privacy.mjs';
import {
  LLM_MODES,
  SUPPORTED_GROQ_MODELS,
  buildSecurityGateState,
  isSupportedGroqModel,
  loadLlmConfig,
  sanitizePublicLlmConfig,
} from './config.mjs';
import { createBudgetTracker, estimateRequestCost } from './cost.mjs';
import { safeModelId } from './usage.mjs';

const CIRCUIT_TRIP_CATEGORIES = new Set([
  LLM_ERROR_CATEGORIES.TIMEOUT,
  LLM_ERROR_CATEGORIES.UNAVAILABLE,
  LLM_ERROR_CATEGORIES.RATE_LIMITED,
  LLM_ERROR_CATEGORIES.OVERLOADED,
  LLM_ERROR_CATEGORIES.PROVIDER_ERROR,
  LLM_ERROR_CATEGORIES.AUTH_ERROR,
]);

const FALLBACK_ELIGIBLE_CATEGORIES = new Set([
  LLM_ERROR_CATEGORIES.TIMEOUT,
  LLM_ERROR_CATEGORIES.UNAVAILABLE,
  LLM_ERROR_CATEGORIES.RATE_LIMITED,
  LLM_ERROR_CATEGORIES.OVERLOADED,
  LLM_ERROR_CATEGORIES.PROVIDER_ERROR,
  LLM_ERROR_CATEGORIES.AUTH_ERROR,
  LLM_ERROR_CATEGORIES.MODEL_NOT_FOUND,
  LLM_ERROR_CATEGORIES.MALFORMED_RESPONSE,
  LLM_ERROR_CATEGORIES.INCOMPLETE_STREAM,
  LLM_ERROR_CATEGORIES.CONTENT_FILTER,
  LLM_ERROR_CATEGORIES.EMPTY_RESPONSE,
  LLM_ERROR_CATEGORIES.NOT_CONFIGURED,
]);

const CLOUD_HEALTH_CACHE_TTL_MS = 60_000;

/**
 * Peeks the stream until the first user-visible text arrives (raw text when no guard is supplied,
 * or first guard-approved visible output when `guard` is supplied), enabling clean pre-visible-output
 * fallback with zero bytes leaked to the downstream response (D4).
 */
async function peekUntilFirstVisible(events, {
  guard = null,
  signal,
  started = performance.now(),
  firstEventTimeoutMs,
  totalTimeoutMs,
  maxOutputChars = STREAM_LIMITS.maxOutputChars,
  maxEvents = STREAM_LIMITS.maxEvents,
  cleanupTimeoutMs = STREAM_LIMITS.cleanupTimeoutMs,
  provider,
  model,
} = {}) {
  if (signal?.aborted) throw createAbortError();
  if (!events || typeof events[Symbol.asyncIterator] !== 'function') {
    throw new LlmProviderError('O provedor retornou um fluxo de eventos inválido.', {
      provider,
      model,
      category: LLM_ERROR_CATEGORIES.MALFORMED_RESPONSE,
    });
  }
  const iterator = events[Symbol.asyncIterator]();
  const buffered = [];
  const peekStarted = performance.now();
  const deadlineAt = Number.isFinite(totalTimeoutMs) && totalTimeoutMs > 0 ? started + totalTimeoutMs : null;

  let preRawText = '';
  let preProviderFirstTextMs = null;
  let preUsage = null;
  let preEventCount = 0;

  const computeTimeout = () => {
    const nowTs = performance.now();
    const totalLeft = deadlineAt === null ? null : Math.max(1, deadlineAt - nowTs);
    if (Number.isFinite(firstEventTimeoutMs) && firstEventTimeoutMs > 0) {
      const firstLeft = Math.max(1, firstEventTimeoutMs - (nowTs - peekStarted));
      return totalLeft === null ? firstLeft : Math.min(firstLeft, totalLeft);
    }
    return totalLeft;
  };

  try {
    while (true) {
      if (signal?.aborted) throw createAbortError();
      const step = await nextIteratorStep(iterator, { signal, timeoutMs: computeTimeout(), provider, model });
      if (step.done) {
        throw new LlmProviderError('O streaming do provedor terminou sem retornar texto.', {
          provider,
          model,
          category: buffered.some(e => e?.type === 'done')
            ? LLM_ERROR_CATEGORIES.EMPTY_RESPONSE
            : LLM_ERROR_CATEGORIES.INCOMPLETE_STREAM,
          retryable: true,
        });
      }
      const ev = step.value;
      if (ev?.type === 'error') {
        throw normalizeProviderError(ev.error, { provider, model });
      }

      if (!guard) {
        buffered.push(ev);
        if (ev?.type === 'text' && typeof ev.text === 'string' && ev.text.length > 0) {
          return { iterator, buffered, prePeeked: null };
        }
        if (ev?.type === 'done') {
          throw new LlmProviderError('O provedor concluiu sem retornar texto.', {
            provider,
            model,
            category: LLM_ERROR_CATEGORIES.EMPTY_RESPONSE,
            retryable: false,
          });
        }
        continue;
      }

      preEventCount++;
      if (Number.isFinite(maxEvents) && maxEvents > 0 && preEventCount > maxEvents) {
        throw new LlmProviderError('A resposta do provedor de IA excedeu o limite de eventos permitido.', {
          provider,
          model,
          category: LLM_ERROR_CATEGORIES.LIMIT_EXCEEDED,
          retryable: false,
        });
      }

      if (ev?.type === 'usage' && ev.usage) {
        preUsage = mergeUsage(preUsage, ev.usage);
        continue;
      }

      if (ev?.type === 'text' && typeof ev.text === 'string') {
        if (!ev.text) continue;
        if (Number.isFinite(maxOutputChars) && maxOutputChars > 0 && preRawText.length + ev.text.length > maxOutputChars) {
          throw new LlmProviderError('A resposta do provedor de IA excedeu o tamanho máximo permitido.', {
            provider,
            model,
            category: LLM_ERROR_CATEGORIES.LIMIT_EXCEEDED,
            retryable: false,
          });
        }
        if (preProviderFirstTextMs === null) preProviderFirstTextMs = performance.now() - started;
        preRawText += ev.text;
        const pieces = guard.push(ev.text);
        if (pieces.length > 0) {
          return {
            iterator,
            buffered,
            prePeeked: {
              emitted: pieces,
              rawText: preRawText,
              providerFirstTextMs: preProviderFirstTextMs,
              usage: preUsage,
              eventCount: preEventCount,
              flushed: null,
            },
          };
        }
        continue;
      }

      if (ev?.type === 'done') {
        if (ev.usage) preUsage = mergeUsage(preUsage, ev.usage);
        const flushed = guard.flush();
        if (!flushed.emit.length) {
          throw new LlmProviderError('O provedor concluiu sem retornar texto.', {
            provider,
            model,
            category: LLM_ERROR_CATEGORIES.EMPTY_RESPONSE,
            retryable: false,
          });
        }
        buffered.push(ev);
        return {
          iterator,
          buffered,
          prePeeked: {
            emitted: flushed.emit,
            rawText: preRawText,
            providerFirstTextMs: preProviderFirstTextMs,
            usage: preUsage,
            eventCount: preEventCount - 1,
            flushed,
          },
        };
      }
    }
  } catch (error) {
    await closeIteratorBounded(iterator, { cleanupTimeoutMs });
    if (signal?.aborted || isAbortError(error)) throw createAbortError();
    throw normalizeProviderError(error, { provider, model });
  }
}

function wrapPeekedStream(buffered, iterator, {
  signal,
  initialUsage = null,
  onFinalize,
  cleanupTimeoutMs = STREAM_LIMITS.cleanupTimeoutMs,
} = {}) {
  let finalized = false;
  let usage = initialUsage;
  let exhausted = false;

  const finalize = succeeded => {
    if (finalized) return;
    finalized = true;
    onFinalize?.({ succeeded, usage });
  };

  return (async function* () {
    let completed = false;
    try {
      for (const ev of buffered) {
        if (signal?.aborted) throw createAbortError();
        if (ev?.type === 'usage' && ev.usage) usage = ev.usage;
        if (ev?.type === 'done') {
          completed = true;
          if (ev.usage) usage = ev.usage;
        }
        yield ev;
      }
      while (true) {
        if (signal?.aborted) throw createAbortError();
        const step = await nextIteratorStep(iterator, { signal });
        if (step.done) {
          exhausted = true;
          break;
        }
        if (signal?.aborted) throw createAbortError();
        const ev = step.value;
        if (ev?.type === 'usage' && ev.usage) usage = ev.usage;
        if (ev?.type === 'done') {
          completed = true;
          if (ev.usage) usage = ev.usage;
        }
        yield ev;
      }
      finalize(completed);
    } catch (error) {
      finalize(false);
      throw error;
    } finally {
      if (!exhausted) await closeIteratorBounded(iterator, { cleanupTimeoutMs });
      finalize(completed);
    }
  })();
}

/**
 * Creates a provider router coordinating a required local provider and an optional cloud provider.
 */
export function createLlmRouter({
  localProvider,
  cloudProvider = null,
  config = loadLlmConfig(),
  initialConsent = false, openInterview = false,
  budgetTracker = null,
  now = () => Date.now(),
} = {}) {
  assertLlmProvider(localProvider);
  if (cloudProvider) assertLlmProvider(cloudProvider);

  const normalizedConfig = config || loadLlmConfig({});
  const securityGate = normalizedConfig.securityGate || buildSecurityGateState({ syntheticTestOverride: false });

  const state = {
    mode: LLM_MODES.includes(normalizedConfig.mode) ? normalizedConfig.mode : 'local',
    cloudEnabled: Boolean(normalizedConfig.cloudEnabled),
    cloudConfigured: Boolean(cloudProvider && normalizedConfig.cloudConfigured),
    fallbackPolicy: normalizedConfig.fallbackPolicy === 'none' ? 'none' : 'local',
    cloudModel: normalizedConfig.groqModel || cloudProvider?.model || SUPPORTED_GROQ_MODELS[0],
    cloudCodingModel: normalizedConfig.groqCodingModel || cloudProvider?.codingModel || cloudProvider?.model || SUPPORTED_GROQ_MODELS[0],
    securityGate,
    consent: {
      active: Boolean(initialConsent),
      updatedAt: initialConsent ? new Date().toISOString() : null,
    },
    circuit: {
      consecutiveFailures: 0,
      openUntil: 0,
      lastFailureCategory: null,
    },
  };

  const budget = budgetTracker || createBudgetTracker({
    maxUsd: normalizedConfig.sessionBudgetUsd ?? null,
    maxRequests: normalizedConfig.sessionMaxRequests ?? null,
    configInvalid: Boolean(normalizedConfig.budgetConfigInvalid),
  });

  const circuitThreshold = Math.max(1, normalizedConfig.circuitFailureThreshold ?? 3);
  const circuitCooldownMs = Math.max(1_000, normalizedConfig.circuitCooldownMs ?? 60_000);
  const activeCloudControllers = new Set();
  let cloudHealthEpoch = 0;
  let cloudHealthCache = { at: 0, epoch: -1, model: null, value: null };

  const beta = securityGate.privateBeta;
  const expanded = Boolean(beta && initialConsent && openInterview === true);
  const disclosure = expanded ? {
    summary: 'Entrevista ampliada. Autorizo enviar ao Groq a pergunta transcrita, o turno anterior relevante e trechos do CV, da vaga, do roteiro e da resposta preparada. Posso revogar a autorização a qualquer momento.',
    transmitted: ['Pergunta, contexto recente e evidências selecionadas.'],
    neverTransmitted: ['Áudio e arquivos originais.'],
    limitations: 'O filtro pode deixar passar informações privadas ditas na pergunta. A revogação não desfaz envios anteriores.',
  } : CLOUD_CONSENT_DISCLOSURE;
  let lastFallback = null;
  let availability = 'unknown';
  let windowRequests = [];
  let deniedTokens = 0;
  let budgetDenied = false;
  const rpm = expanded ? normalizedConfig.interviewRpm : 6;
  const tpm = expanded ? normalizedConfig.interviewTpm : 8000;
  const betaLimit = (tokens = deniedTokens) => {
    if (!beta) return null;
    windowRequests = windowRequests.filter(r => r.at > now() - 60_000);
    if (rpm != null && windowRequests.length >= rpm) return 'rpm_limit';
    if (tpm != null && windowRequests.reduce((sum, r) => sum + r.tokens, tokens) > tpm) return 'tpm_limit';
    const b = budget.snapshot();
    if (budgetDenied || (b.maxRequests != null && b.completedRequests + b.inFlightRequests >= b.maxRequests) ||
        (b.maxUsd != null && b.spentUsd + b.reservedUsd >= b.maxUsd)) return 'budget_exceeded';
    return null;
  };

  const isCircuitOpen = () => state.circuit.openUntil > now();

  const isBudgetConfigInvalid = () => Boolean(
    normalizedConfig.budgetConfigInvalid ||
    budget?.snapshot?.()?.configInvalid
  );

  const isCloudModelSupported = () => (
    cloudProvider?.id !== 'groq' || isSupportedGroqModel(state.cloudModel || cloudProvider?.model)
  );

  const isCloudEffectivelyAuthorized = () => Boolean(
    cloudProvider &&
    state.securityGate?.effectiveAllowed === true &&
    state.mode !== 'local' &&
    state.cloudEnabled === true &&
    state.cloudConfigured === true &&
    state.consent.active === true &&
    !isBudgetConfigInvalid() &&
    isCloudModelSupported()
  );

  const cancelInFlightCloud = reason => {
    cloudHealthEpoch++;
    cloudHealthCache = { at: 0, epoch: -1, model: null, value: null };
    try { cloudProvider?.clearHealthCache?.(); } catch { /* best effort */ }
    for (const ctrl of [...activeCloudControllers]) {
      try { ctrl.abort(createAbortError(reason)); } catch { /* best effort */ }
    }
  };

  const linkCloudAbort = callerSignal => {
    const ctrl = new AbortController();
    activeCloudControllers.add(ctrl);
    const onCallerAbort = () => {
      try { ctrl.abort(createAbortError()); } catch { /* best effort */ }
    };
    if (callerSignal) {
      if (callerSignal.aborted) {
        onCallerAbort();
      } else {
        callerSignal.addEventListener('abort', onCallerAbort, { once: true });
      }
    }
    return {
      signal: ctrl.signal,
      cleanup() {
        activeCloudControllers.delete(ctrl);
        if (callerSignal) {
          try { callerSignal.removeEventListener('abort', onCallerAbort); } catch { /* best effort */ }
        }
      },
    };
  };

  const recordCloudSuccess = () => {
    if (beta && isCircuitOpen()) return;
    availability = 'online';
    state.circuit.consecutiveFailures = 0;
    state.circuit.openUntil = 0;
    state.circuit.lastFailureCategory = null;
  };

  const recordCloudFailure = error => {
    const category = classifyErrorCategory(error);
    lastFallback = category;
    availability = category;
    if (!CIRCUIT_TRIP_CATEGORIES.has(category)) return;
    state.circuit.consecutiveFailures++;
    state.circuit.lastFailureCategory = category;
    if (category === LLM_ERROR_CATEGORIES.RATE_LIMITED) {
      const waitMs = Number.isFinite(error?.retryAfterMs) && error.retryAfterMs > 0
        ? Math.min(beta ? 300_000 : circuitCooldownMs, Math.max(2_000, error.retryAfterMs))
        : Math.min(circuitCooldownMs, 15_000);
      state.circuit.openUntil = Math.max(state.circuit.openUntil, now() + waitMs);
      return;
    }
    if (state.circuit.consecutiveFailures >= circuitThreshold) {
      state.circuit.openUntil = now() + circuitCooldownMs;
    }
  };

  const getCircuitSnapshot = () => {
    const open = isCircuitOpen();
    return {
      state: open ? 'open' : 'closed',
      consecutiveFailures: state.circuit.consecutiveFailures,
      retryAfterMs: open ? Math.max(0, state.circuit.openUntil - now()) : 0,
      lastFailureCategory: state.circuit.lastFailureCategory,
    };
  };

  const currentPolicyConfig = () => ({
    openInterview: expanded,
    mode: state.mode,
    cloudEnabled: state.cloudEnabled,
    cloudConfigured: Boolean(cloudProvider && state.cloudConfigured),
    securityGate: state.securityGate,
  });

  /**
   * Determines target provider and enforces all security-gate, privacy, canonicalization,
   * consent, inspection, circuit, and session-budget gates.
   */
  function planRoute({
    requestMeta,
    question = '',
    language = 'en',
    cloudMessages = null,
    candidateContext = {},
    maxOutputTokens = 1_500,
    purpose = requestMeta?.purpose || 'answer',
  } = {}) {
    const policy = evaluateCloudPolicy({
      config: currentPolicyConfig(),
      consent: state.consent,
      requestMeta,
      question,
      language,
    });

    if (!policy.allowed) {
      const privacyBlockedCloud = state.mode !== 'local' &&
        (policy.reason === 'privacy_local_only' || policy.reason === 'non_canonical_topic');

      if (state.mode === 'cloud' && state.fallbackPolicy === 'none' && !privacyBlockedCloud) {
        const category = policy.reason === 'security_gate_blocked'
          ? LLM_ERROR_CATEGORIES.SECURITY_GATE_BLOCKED
          : policy.reason === 'cloud_not_configured'
          ? LLM_ERROR_CATEGORIES.NOT_CONFIGURED
          : LLM_ERROR_CATEGORIES.PRIVACY_DENIED;
        const msg = policy.reason === 'security_gate_blocked'
          ? 'Ativação do provedor em nuvem bloqueada pelo gate de segurança (V1-RF-026).'
          : policy.reason === 'consent_required'
          ? 'Consentimento explícito é obrigatório antes de usar o provedor em nuvem.'
          : policy.reason === 'cloud_disabled'
          ? 'O provedor em nuvem está desabilitado na configuração do servidor (LLM_CLOUD_ENABLED=0).'
          : 'O provedor em nuvem Groq não está configurado no servidor (GROQ_API_KEY ausente).';
        throw new LlmProviderError(msg, { provider: 'groq', model: state.cloudModel, category, retryable: false });
      }
      return {
        target: 'local',
        provider: localProvider,
        routingReason: policy.reason,
        privacyBlockedCloud,
        fallback: null,
        reservation: null,
        cloudMessages: null,
        canonicalTopic: null,
      };
    }

    // Circuit breaker check (no per-request network health checks)
    if (isCircuitOpen()) {
      if (state.fallbackPolicy === 'local') {
        return {
          target: 'local',
          provider: localProvider,
          routingReason: 'circuit_open',
          privacyBlockedCloud: false,
          fallback: { from: cloudProvider.id, to: localProvider.id, reason: 'circuit_open', cause: state.circuit.lastFailureCategory },
          reservation: null,
          cloudMessages: null,
          canonicalTopic: null,
        };
      }
      throw new LlmProviderError('O provedor Groq está temporariamente em pausa por falhas recentes.', {
        provider: cloudProvider.id,
        model: state.cloudModel,
        category: LLM_ERROR_CATEGORIES.UNAVAILABLE,
        retryable: true,
      });
    }

    // Only the current question and bounded, filtered evidence can enter the expanded payload.
    const open = policy.classification === 'open-interview';
    const payload = open && interviewPayload(question, language, requestMeta.excerpts);
    if (payload && (requestMeta.excerpts?.intro || requestMeta.excerpts?.career) && !payload.cvTokens) {
      throw new LlmProviderError('Resposta pessoal pausada. Nenhum trecho utilizável do CV chegou ao modelo. Confira o Perfil da vaga ativa e tente novamente.', {
        provider: 'groq', category: LLM_ERROR_CATEGORIES.INVALID_REQUEST,
      });
    }
    const effectiveCloudMessages = open
      ? payload?.messages
      : cloudMessages || buildCanonicalCloudMessages({
          canonicalTopic: policy.canonicalTopic,
          language,
        });

    // Mandatory pre-dispatch message inspection on the EXACT outbound payload (fail closed!).
    const inspection = open ? { safe: Boolean(effectiveCloudMessages) } : inspectCloudMessages(effectiveCloudMessages, candidateContext);
    if (!inspection.safe) {
      if (open) throw new LlmProviderError('Pergunta bloqueada por possível credencial ou dado privado. Remova o trecho sensível.', { provider: 'groq', category: LLM_ERROR_CATEGORIES.PRIVACY_DENIED });
      if (state.mode === 'cloud' && state.fallbackPolicy === 'none') {
        throw new LlmProviderError('Envio para nuvem bloqueado pela inspeção de privacidade.', {
          provider: cloudProvider.id,
          model: state.cloudModel,
          category: LLM_ERROR_CATEGORIES.PRIVACY_DENIED,
          retryable: false,
        });
      }
      return {
        target: 'local',
        provider: localProvider,
        routingReason: 'privacy_inspection_failed',
        privacyBlockedCloud: true,
        fallback: null,
        reservation: null,
        cloudMessages: null,
        canonicalTopic: null,
      };
    }

    // Enforce supported model allowlist at router boundary (D6)
    const targetCloudModel = state.cloudModel || cloudProvider.model;
    if (cloudProvider?.id === 'groq' && !isSupportedGroqModel(targetCloudModel)) {
      if (state.mode === 'cloud' && state.fallbackPolicy === 'none') {
        throw new LlmProviderError(`Modelo Groq não suportado. Permitidos: ${SUPPORTED_GROQ_MODELS.join(', ')}.`, {
          provider: cloudProvider.id,
          model: null,
          category: LLM_ERROR_CATEGORIES.INVALID_REQUEST,
          retryable: false,
        });
      }
      return {
        target: 'local',
        provider: localProvider,
        routingReason: 'unsupported_cloud_model',
        privacyBlockedCloud: false,
        fallback: null,
        reservation: null,
        cloudMessages: null,
        canonicalTopic: null,
      };
    }

    // Live interview estimates are replaced by actual usage at stream completion.
    const tokens = open ? Math.ceil(JSON.stringify(effectiveCloudMessages).length / 4) + 16 + maxOutputTokens : beta ? Buffer.byteLength(JSON.stringify(effectiveCloudMessages)) + 128 + maxOutputTokens : 0;
    const limit = betaLimit(tokens);
    if (limit) {
      if (open) throw limitError(limit);
      if (limit === 'tpm_limit') deniedTokens = tokens;
      lastFallback = limit;
      return { target: 'local', provider: localProvider, routingReason: limit, privacyBlockedCloud: false,
        fallback: { from: 'groq', to: localProvider.id, reason: limit } };
    }
    // Session budget reservation (atomic across concurrent requests; fails closed on invalid config)
    const reservation = budget.reserve({
      provider: cloudProvider.id,
      model: targetCloudModel,
      messages: effectiveCloudMessages,
      maxOutputTokens,
    });
    if (!reservation.allowed) {
      if (open) throw limitError(reservation.detail || 'budget_exceeded');
      const routingReason = reservation.detail === 'invalid_budget_config' ? 'invalid_budget_config' : 'budget_exceeded';
      if (beta) {
        lastFallback = routingReason;
        budgetDenied = budget.snapshot().inFlightRequests === 0;
      }
      if (state.mode === 'hybrid' && state.fallbackPolicy === 'local') {
        return {
          target: 'local',
          provider: localProvider,
          routingReason,
          privacyBlockedCloud: false,
          fallback: null,
          reservation: null,
          cloudMessages: null,
          canonicalTopic: null,
        };
      }
      throw new LlmProviderError('Limite local de sessão para uso ou orçamento estimado de nuvem atingido.', {
        provider: cloudProvider.id,
        model: targetCloudModel,
        category: LLM_ERROR_CATEGORIES.BUDGET_EXCEEDED,
        retryable: false,
      });
    }

    if (beta) {
      deniedTokens = 0;
      const entry = { at: now(), tokens };
      windowRequests.push(entry);
      if (open) {
        const release = reservation.release;
        reservation.release = outcome => {
          const u = outcome.usage;
          if (Number.isFinite(u?.inputTokens) && Number.isFinite(u?.outputTokens)) entry.tokens = u.inputTokens + u.outputTokens;
          release(outcome);
        };
      }
    }
    return {
      target: 'cloud',
      estimate: tokens,
      metrics: open ? { cvSections: payload.cvSections, cvTokens: payload.cvTokens, contextTokens: payload.contextTokens } : {},
      provider: cloudProvider,
      model: targetCloudModel,
      routingReason: 'cloud_selected',
      privacyBlockedCloud: false,
      fallback: null,
      reservation,
      cloudMessages: effectiveCloudMessages,
      canonicalTopic: policy.canonicalTopic,
    };
  }

  function limitError(reason) {
    return new LlmProviderError('Limite configurado para a Groq atingido (' + reason + ').', { provider: 'groq', category: LLM_ERROR_CATEGORIES.BUDGET_EXCEEDED });
  }

  // A retry re-enters planRoute, including consent, inspection, reservation and circuit checks.
  async function resolveFailure(error, linked, plan, retried, attemptStart) {
    try {
      if (linked.signal.aborted || isAbortError(error)) {
        throw Object.assign(createAbortError(), { provider: cloudProvider.id, model: plan.model });
      }
      const eligible = canFallbackToLocal(error, linked.signal);
      if (expanded && !eligible) throw error;
      const category = classifyErrorCategory(error);
      if (expanded && !retried && category === 'rate_limited') {
        const pause = Math.max(120, error.retryAfterMs || 0);
        const elapsed = performance.now() - attemptStart;
        if (pause <= 350 && elapsed + pause + 600 < normalizedConfig.groqTimeoutMs && !betaLimit(plan.estimate)) {
          await wait(pause, undefined, { signal: linked.signal });
          if (linked.signal.aborted || !isCloudEffectivelyAuthorized()) throw createAbortError();
          return null;
        }
      }
      recordCloudFailure(error);
      if (!eligible) throw error;
      return expanded && error.httpStatus ? 'http_' + error.httpStatus : category;
    } finally {
      linked.cleanup();
    }
  }

  function canFallbackToLocal(error, signal) {
    if (state.fallbackPolicy !== 'local') return false;
    if (signal?.aborted || isAbortError(error)) return false;
    const cat = classifyErrorCategory(error);
    if (
      cat === LLM_ERROR_CATEGORIES.PRIVACY_DENIED ||
      cat === LLM_ERROR_CATEGORIES.BUDGET_EXCEEDED ||
      cat === LLM_ERROR_CATEGORIES.SECURITY_GATE_BLOCKED
    ) {
      return false;
    }
    if (expanded) return ['timeout', 'unavailable', 'rate_limited'].includes(cat) || (error.httpStatus >= 500 && error.httpStatus < 600);
    return FALLBACK_ELIGIBLE_CATEGORIES.has(cat);
  }

  return {
    localProvider,
    cloudProvider,
    budget,

    get mode() { return state.mode; },

    isCloudEffectivelyAuthorized,
    primaryInterview: () => expanded && isCloudEffectivelyAuthorized(),

    getPublicConfig() {
      return {
        ...sanitizePublicLlmConfig(
          {
            ...normalizedConfig,
            mode: state.mode,
            cloudEnabled: state.cloudEnabled,
            cloudConfigured: Boolean(cloudProvider && state.cloudConfigured),
            fallbackPolicy: state.fallbackPolicy,
            groqModel: state.cloudModel || normalizedConfig.groqModel,
            groqCodingModel: state.cloudCodingModel || normalizedConfig.groqCodingModel,
            securityGate: state.securityGate,
          },
          {
            consent: state.consent,
            budget: budget.snapshot(),
            circuit: getCircuitSnapshot(),
          },
        ),
        ...(beta ? {
          effectiveCloudActive: isCloudEffectivelyAuthorized() && !isCircuitOpen() && !betaLimit(),
          availability, lastFallback, limit: betaLimit(),
        } : {}),
        ...(expanded ? { openInterview: true, interviewRpm: rpm ?? null, interviewTpm: tpm ?? null } : {}), disclosure,
      };
    },

    /**
     * Updates user-controllable session settings (mode, revocable cloudConsent, cloudModel).
     * Never allows enabling `LLM_CLOUD_ENABLED`, overriding `securityGate`, or supplying API keys.
     * Cooperatively cancels in-flight cloud calls when consent is revoked or mode switches to `local`.
     */
    updateSettings(patch = {}) {
      if (!patch || typeof patch !== 'object') {
        throw new TypeError('Invalid LLM settings payload.');
      }
      if (beta && ((patch.mode !== undefined && !['hybrid', 'local'].includes(patch.mode)) ||
          (patch.cloudModel !== undefined && !isSupportedGroqModel(patch.cloudModel)))) {
        throw new RangeError('Beta privada: use Local ou Híbrido e um modelo permitido.');
      }
      let shouldCancelCloud = false;
      let shouldInvalidateHealth = false;
      if (patch.mode !== undefined) {
        const nextMode = String(patch.mode).trim().toLowerCase();
        if (!LLM_MODES.includes(nextMode)) {
          throw new RangeError('Modo de provedor inválido. Use local, hybrid ou cloud.');
        }
        if (nextMode === 'local' && state.mode !== 'local') shouldCancelCloud = true;
        if (nextMode !== state.mode) shouldInvalidateHealth = true;
        state.mode = nextMode;
      }
      if (patch.cloudConsent !== undefined) {
        if (typeof patch.cloudConsent !== 'boolean') {
          throw new TypeError('cloudConsent deve ser booleano.');
        }
        if (patch.cloudConsent === false) shouldCancelCloud = true;
        if (patch.cloudConsent !== state.consent.active) shouldInvalidateHealth = true;
        state.consent = {
          active: patch.cloudConsent,
          updatedAt: new Date().toISOString(),
        };
      }
      if (patch.cloudModel !== undefined && patch.cloudModel !== null && patch.cloudModel !== '') {
        const safe = safeModelId(String(patch.cloudModel));
        if (!safe || !isSupportedGroqModel(safe)) {
          throw new RangeError(`Modelo Groq não suportado. Permitidos: ${SUPPORTED_GROQ_MODELS.join(', ')}.`);
        }
        if (safe !== state.cloudModel) {
          shouldInvalidateHealth = true;
        }
        state.cloudModel = safe;
        state.cloudCodingModel = safe;
      }
      if (shouldCancelCloud) {
        cancelInFlightCloud('Cloud consent revoked or switched to local mode.');
      } else if (shouldInvalidateHealth) {
        cloudHealthEpoch++;
        cloudHealthCache = { at: 0, epoch: -1, model: null, value: null };
        try { cloudProvider?.clearHealthCache?.(); } catch { /* best effort */ }
      }
      return this.getPublicConfig();
    },

    /**
     * Reports local health and cached/authorized cloud health (F-03).
     * Makes ZERO external network calls unless cloud is effectively authorized
     * (security gate open + non-local mode + server enabled + configured + active consent).
     */
    async health(opts = {}) {
      const localState = await localProvider.health(opts);
      const authorized = isCloudEffectivelyAuthorized();
      let cloudState = {
        ok: false,
        online: false,
        configured: Boolean(cloudProvider && state.cloudConfigured),
        enabled: state.cloudEnabled,
        consent: state.consent.active,
        gateAllowed: Boolean(state.securityGate?.effectiveAllowed),
        budgetConfigInvalid: isBudgetConfigInvalid(),
        checked: false,
        provider: 'groq',
        model: state.cloudModel,
      };
      if (!beta && authorized && opts.checkCloud !== false) {
        const reqEpoch = cloudHealthEpoch;
        const reqModel = state.cloudModel;
        const fresh = !opts.force &&
          cloudHealthCache.value &&
          cloudHealthCache.epoch === reqEpoch &&
          cloudHealthCache.model === reqModel &&
          (now() - cloudHealthCache.at) < CLOUD_HEALTH_CACHE_TTL_MS;
        if (fresh) {
          cloudState = { ...cloudState, ...cloudHealthCache.value, checked: true, cached: true };
        } else {
          const linked = linkCloudAbort(opts.signal);
          let rawCloud = null;
          try {
            if (!linked.signal.aborted) {
              rawCloud = await cloudProvider.health({ ...opts, signal: linked.signal, model: reqModel });
            }
          } catch {
            rawCloud = null;
          } finally {
            linked.cleanup();
          }
          if (
            !linked.signal.aborted &&
            reqEpoch === cloudHealthEpoch &&
            isCloudEffectivelyAuthorized() &&
            rawCloud &&
            !rawCloud.aborted
          ) {
            const result = {
              ok: Boolean(rawCloud.ok),
              online: Boolean(rawCloud.online),
              modelInstalled: Boolean(rawCloud.modelInstalled),
            };
            cloudHealthCache = { at: now(), epoch: reqEpoch, model: reqModel, value: result };
            cloudState = { ...cloudState, ...result, checked: true, cached: false };
          } else {
            cloudState = {
              ...cloudState,
              consent: state.consent.active,
              model: state.cloudModel,
              budgetConfigInvalid: isBudgetConfigInvalid(),
              checked: false,
              ok: false,
              online: false,
            };
          }
        }
      }
      return {
        local: localState,
        cloud: cloudState,
        config: this.getPublicConfig(),
      };
    },

    estimateCost({ provider, model, usage }) {
      return estimateRequestCost({ provider, model, usage });
    },

    planRoute,

    /**
     * Executes a non-streaming completion through the security/routing/fallback pipeline.
     * Cloud failure before completion cleanly discards incomplete data and falls back to local Ollama
     * only when eligible (never after cancellation, consent revocation, gate block, privacy denial, or budget denial).
     */
    async generate({
      requestMeta,
      question,
      language = 'en',
      localRequest,
      cloudMessages = null,
      candidateContext = {},
      signal,
      legacyParams,
      retried = false, attemptStart = performance.now(),
      onAttempt,
      callLocal = (req, opts) => localProvider.generate(req, opts),
    }) {
      const plan = planRoute({
        requestMeta,
        question,
        language,
        cloudMessages,
        candidateContext,
        maxOutputTokens: Math.min(normalizedConfig.groqMaxOutputTokens ?? 1_500, localRequest?.maxOutputTokens ?? 1_500),
        purpose: requestMeta?.purpose,
      });

      if (plan.target === 'local') {
        onAttempt?.({ provider: localProvider.id, model: localRequest.model || localProvider.model });
        const out = await callLocal(localRequest, { signal, legacyParams });
        const cost = estimateRequestCost({ provider: out.provider || localProvider.id, model: out.model || localRequest.model, usage: out.usage });
        return {
          ...out,
          provider: out.provider || localProvider.id,
          model: out.model || localRequest.model,
          mode: state.mode,
          ...plan.metrics,
          routingReason: plan.routingReason,
          fallback: plan.fallback,
          privacyBlockedCloud: plan.privacyBlockedCloud,
          ...cost,
        };
      }

      const cloudReq = {
        messages: plan.cloudMessages,
        model: plan.model,
        maxOutputTokens: Math.min(normalizedConfig.groqMaxOutputTokens ?? 1_500, localRequest?.maxOutputTokens ?? 1_500),
        temperature: localRequest?.temperature ?? 0.2,
        purpose: requestMeta?.purpose || 'answer',
      };

      const linked = linkCloudAbort(signal);
      let providerAttempted = false;
      try {
        onAttempt?.({ provider: cloudProvider.id, model: plan.model });
        if (linked.signal.aborted) throw createAbortError();
        providerAttempted = true;
        const out = await cloudProvider.generate(cloudReq, { signal: linked.signal, timeoutMs: retried ? Math.max(1, Math.floor(normalizedConfig.groqTimeoutMs - (performance.now() - attemptStart))) : normalizedConfig.groqTimeoutMs });
        recordCloudSuccess();
        plan.reservation.release({ usage: out.usage, succeeded: true, providerAttempted: true });
        const cost = estimateRequestCost({ provider: cloudProvider.id, model: out.model || plan.model, usage: out.usage });
        return {
          ...out,
          provider: cloudProvider.id,
          model: out.model || plan.model,
          mode: state.mode,
          ...plan.metrics,
          routingReason: plan.routingReason,
          fallback: null,
          privacyBlockedCloud: false,
          ...cost,
        };
      } catch (cloudError) {
        plan.reservation.release({ succeeded: false, providerAttempted });
        const reason = await resolveFailure(cloudError, linked, plan, retried, attemptStart);
        if (!reason) return this.generate({ ...arguments[0], retried: true, attemptStart });
        onAttempt?.({ provider: localProvider.id, model: localRequest.model || localProvider.model });
        const out = await callLocal(localRequest, { signal, legacyParams });
        const cost = estimateRequestCost({ provider: out.provider || localProvider.id, model: out.model || localRequest.model, usage: out.usage });
        return {
          ...out,
          provider: out.provider || localProvider.id,
          model: out.model || localRequest.model,
          mode: state.mode,
          routingReason: 'cloud_eligible_local_fallback',
          fallback: { from: cloudProvider.id, to: localProvider.id, reason },
          privacyBlockedCloud: false,
          ...cost,
        };
      } finally {
        linked.cleanup();
      }
    },

    /**
     * Starts a streaming generation. When cloud is selected, waits for the first visible text chunk
     * before returning so any pre-first-token cloud failure falls back cleanly to local Ollama
     * before HTTP headers or partial bytes are sent to the browser.
     */
    async stream({
      requestMeta,
      question,
      language = 'en',
      localRequest,
      cloudMessages = null,
      candidateContext = {},
      signal,
      legacyParams,
      retried = false, attemptStart = performance.now(),
      onAttempt,
      createGuard = null,
      started = performance.now(),
      callLocal = (req, opts) => localProvider.stream(req, opts),
    }) {
      const plan = planRoute({
        requestMeta,
        question,
        language,
        cloudMessages,
        candidateContext,
        maxOutputTokens: Math.min(normalizedConfig.groqMaxOutputTokens ?? 1_500, localRequest?.maxOutputTokens ?? 1_500),
        purpose: requestMeta?.purpose,
      });

      if (plan.target === 'local') {
        onAttempt?.({ provider: localProvider.id, model: localRequest.model || localProvider.model });
        const events = await callLocal(localRequest, { signal, legacyParams });
        return {
          events,
          provider: localProvider.id,
          model: localRequest.model || localProvider.model,
          mode: state.mode,
          ...plan.metrics,
          routingReason: plan.routingReason,
          fallback: plan.fallback,
          privacyBlockedCloud: plan.privacyBlockedCloud,
          firstEventTimeoutMs: STREAM_LIMITS.firstEventTimeoutMs,
          totalTimeoutMs: STREAM_LIMITS.totalTimeoutMs,
          guard: null,
          prePeeked: null,
        };
      }

      const cloudReq = {
        messages: plan.cloudMessages,
        model: plan.model,
        maxOutputTokens: Math.min(normalizedConfig.groqMaxOutputTokens ?? 1_500, localRequest?.maxOutputTokens ?? 1_500),
        temperature: localRequest?.temperature ?? 0.2,
        purpose: requestMeta?.purpose || 'answer',
      };

      const linked = linkCloudAbort(signal);
      let providerAttempted = false;
      const cloudGuard = typeof createGuard === 'function' ? createGuard() : null;
      try {
        onAttempt?.({ provider: cloudProvider.id, model: plan.model });
        if (linked.signal.aborted) throw createAbortError();
        providerAttempted = true;
        const rawEvents = await cloudProvider.stream(cloudReq, { signal: linked.signal, timeoutMs: retried ? Math.max(1, Math.floor(normalizedConfig.groqTimeoutMs - (performance.now() - attemptStart))) : normalizedConfig.groqTimeoutMs });
        const { iterator, buffered, prePeeked } = await peekUntilFirstVisible(rawEvents, {
          guard: cloudGuard,
          signal: linked.signal,
          started,
          firstEventTimeoutMs: normalizedConfig.groqFirstEventTimeoutMs ?? 6_000,
          totalTimeoutMs: normalizedConfig.groqTimeoutMs ?? 20_000,
          provider: cloudProvider.id,
          model: plan.model,
        });
        const events = wrapPeekedStream(buffered, iterator, {
          signal: linked.signal,
          initialUsage: prePeeked?.usage || null,
          onFinalize({ succeeded, usage }) {
            linked.cleanup();
            plan.reservation.release({ usage, succeeded, providerAttempted: true });
            if (succeeded) recordCloudSuccess();
          },
        });
        return {
          events,
          provider: cloudProvider.id,
          model: plan.model,
          mode: state.mode,
          ...plan.metrics,
          routingReason: plan.routingReason,
          fallback: null,
          privacyBlockedCloud: false,
          firstEventTimeoutMs: normalizedConfig.groqFirstEventTimeoutMs ?? 6_000,
          totalTimeoutMs: normalizedConfig.groqTimeoutMs ?? 20_000,
          guard: cloudGuard,
          prePeeked,
        };
      } catch (cloudError) {
        plan.reservation.release({ succeeded: false, providerAttempted });
        const reason = await resolveFailure(cloudError, linked, plan, retried, attemptStart);
        if (!reason) return this.stream({ ...arguments[0], retried: true, attemptStart });
        onAttempt?.({ provider: localProvider.id, model: localRequest.model || localProvider.model });
        const events = await callLocal(localRequest, { signal, legacyParams });
        return {
          events,
          provider: localProvider.id,
          model: localRequest.model || localProvider.model,
          mode: state.mode,
          routingReason: 'cloud_eligible_local_fallback',
          fallback: { from: cloudProvider.id, to: localProvider.id, reason },
          privacyBlockedCloud: false,
          firstEventTimeoutMs: STREAM_LIMITS.firstEventTimeoutMs,
          totalTimeoutMs: STREAM_LIMITS.totalTimeoutMs,
          guard: null,
          prePeeked: null,
        };
      }
    },
  };
}
