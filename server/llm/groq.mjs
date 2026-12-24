/**
 * Optional Groq cloud provider adapter (OpenAI-compatible Chat Completions + SSE streaming).
 *
 * Security & operational invariants:
 * - Zero external SDK dependencies (uses native Node.js 22 fetch + Web Streams).
 * - Enforces fail-closed runtime activation gate (`allowRuntimeCall`, default `CLOUD_RELEASE_AUTHORIZED = false`).
 * - Locks production destination to exact `https://api.groq.com/openai/v1` and disables redirects (`redirect: 'error'`).
 * - Strict request payload allowlist (forbids tools, browser search, code execution, unknown fields).
 * - Excludes reasoning traces (`include_reasoning: false`, drops any wire reasoning deltas).
 * - Enforces bounded incremental non-streaming reads, bounded SSE line/buffer/event limits,
 *   multiline SSE `data:` reassembly, cooperative AbortSignal, and bounded cleanup.
 * - Never exposes raw provider error payloads, Authorization headers, redirect URLs, or API keys.
 */
import {
  LLM_ERROR_CATEGORIES,
  LlmProviderError,
  STREAM_LIMITS,
  closeIteratorBounded,
  createAbortError,
  isAbortError,
  isTimeoutError,
  nextIteratorStep,
  normalizeUsage,
  readResponseTextBounded,
  releaseResponseBodyBounded,
} from './provider.mjs';
import {
  CLOUD_RELEASE_AUTHORIZED,
  DEFAULT_GROQ_BASE_URL,
  DEFAULT_GROQ_MODEL,
  SUPPORTED_GROQ_MODELS,
  isSupportedGroqModel,
  validateGroqBaseUrl,
} from './config.mjs';

const ALLOWED_GROQ_BODY_KEYS = new Set([
  'model',
  'messages',
  'stream',
  'stream_options',
  'temperature',
  'max_completion_tokens',
  'reasoning_effort',
  'include_reasoning',
]);

const REASONING_MODEL_RE = /^openai\/gpt-oss-/i;
const DEFAULT_HEALTH_TIMEOUT_MS = 3_500;
const DEFAULT_MAX_HEALTH_BYTES = 256 * 1024;
const ALLOWED_GROQ_FINISH_REASONS = new Set(['stop', 'end_turn', 'length']);

/**
 * Validates Groq `finish_reason` so blocked, tool-call, or unknown/incomplete completions
 * are never presented as successful complete answers (D5).
 */
export function validateGroqFinishReason(finishReason, {
  provider = 'groq',
  model = DEFAULT_GROQ_MODEL,
  sawToolCalls = false,
} = {}) {
  const normalized = typeof finishReason === 'string' && finishReason.trim()
    ? finishReason.trim().toLowerCase()
    : null;
  if (normalized === 'content_filter') {
    throw new LlmProviderError('A resposta do provedor Groq foi bloqueada por filtro de conteúdo.', {
      provider,
      model,
      category: LLM_ERROR_CATEGORIES.CONTENT_FILTER,
      retryable: false,
    });
  }
  if (normalized === 'tool_calls' || normalized === 'function_call' || (!normalized && sawToolCalls)) {
    throw new LlmProviderError('O provedor Groq retornou chamadas de ferramenta não suportadas.', {
      provider,
      model,
      category: LLM_ERROR_CATEGORIES.MALFORMED_RESPONSE,
      retryable: false,
    });
  }
  if (normalized === null) {
    return 'stop';
  }
  if (!ALLOWED_GROQ_FINISH_REASONS.has(normalized)) {
    throw new LlmProviderError('O provedor Groq encerrou a resposta de forma incompleta ou inesperada.', {
      provider,
      model,
      category: LLM_ERROR_CATEGORIES.INCOMPLETE_STREAM,
      retryable: false,
    });
  }
  return normalized;
}

function parseRetryAfterMs(headers) {
  if (!headers || typeof headers.get !== 'function') return null;
  const retryAfter = headers.get('retry-after');
  if (retryAfter) {
    const secs = Number(retryAfter);
    if (Number.isFinite(secs) && secs >= 0) return Math.min(300_000, Math.round(secs * 1000));
    const date = Date.parse(retryAfter);
    if (Number.isFinite(date) && date > Date.now()) return Math.min(300_000, date - Date.now());
  }
  const resetTokens = headers.get('x-ratelimit-reset-tokens');
  if (resetTokens) {
    const m = String(resetTokens).match(/(?:(\d+(?:\.\d+)?)m(?!s))?(?:(\d+(?:\.\d+)?)s)?(?:(\d+(?:\.\d+)?)ms)?/);
    if (m) {
      const ms = (+m[1] || 0) * 60_000 + (+m[2] || 0) * 1000 + (+m[3] || 0);
      if (ms > 0) return Math.min(300_000, Math.round(ms));
    }
  }
  return null;
}

function isRedirectError(error) {
  const msg = `${error?.message || ''} ${error?.cause?.message || ''}`.toLowerCase();
  return msg.includes('redirect');
}

/**
 * Extracts normalized token counts from Groq chat completion JSON / SSE chunks.
 * Unavailable counts remain `null` and are never fabricated.
 */
export function normalizeGroqUsage(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const ref = raw.usage || raw.x_groq?.usage || raw;
  if (!ref || typeof ref !== 'object') return null;
  return normalizeUsage({
    inputTokens: ref.prompt_tokens,
    outputTokens: ref.completion_tokens,
    cachedTokens: ref.prompt_tokens_details?.cached_tokens ?? null,
    reasoningTokens: ref.completion_tokens_details?.reasoning_tokens ?? null,
  });
}

export function parseGroqStats(raw) {
  const x = raw?.x_groq?.usage || raw?.usage;
  if (!x || typeof x !== 'object') return null;
  const toMs = sec => (Number.isFinite(sec) && sec >= 0 ? Number((sec * 1000).toFixed(2)) : null);
  const queueMs = toMs(x.queue_time);
  const promptMs = toMs(x.prompt_time);
  const evalMs = toMs(x.completion_time);
  const totalMs = toMs(x.total_time);
  if (queueMs === null && promptMs === null && evalMs === null && totalMs === null) return null;
  return {
    promptTokens: Number.isFinite(x.prompt_tokens) ? x.prompt_tokens : null,
    evalTokens: Number.isFinite(x.completion_tokens) ? x.completion_tokens : null,
    queueMs,
    promptMs,
    evalMs,
    totalMs,
  };
}

/**
 * Builds a strictly allowlisted Groq `/chat/completions` JSON payload.
 * Never includes tools, search, code execution, or unrecognized keys.
 */
export function buildGroqChatPayload(request, stream, {
  model = DEFAULT_GROQ_MODEL,
  reasoningEffort = 'low',
  maxOutputTokens = 1_500,
} = {}) {
  if (!Array.isArray(request?.messages) || !request.messages.length) {
    throw new TypeError('Groq request requires a non-empty messages array.');
  }
  const resolvedModel = typeof (request.model || model) === 'string' ? (request.model || model).trim() : '';
  if (!isSupportedGroqModel(resolvedModel)) {
    throw new LlmProviderError(`Modelo Groq não suportado. Permitidos: ${SUPPORTED_GROQ_MODELS.join(', ')}.`, {
      provider: 'groq',
      model: null,
      category: LLM_ERROR_CATEGORIES.INVALID_REQUEST,
      retryable: false,
    });
  }
  const maxTokens = Math.min(
    maxOutputTokens,
    Number.isFinite(request.maxOutputTokens) && request.maxOutputTokens > 0
      ? Math.trunc(request.maxOutputTokens)
      : maxOutputTokens,
  );
  const body = {
    model: resolvedModel,
    messages: request.messages.map(m => ({ role: m.role, content: String(m.content ?? '') })),
    stream: Boolean(stream),
    temperature: Number.isFinite(request.temperature) ? request.temperature : 0.2,
    max_completion_tokens: maxTokens,
  };
  if (stream) {
    body.stream_options = { include_usage: true };
  }
  if (REASONING_MODEL_RE.test(resolvedModel)) {
    body.include_reasoning = false;
    if (reasoningEffort && reasoningEffort !== 'none') {
      body.reasoning_effort = reasoningEffort;
    }
  }
  for (const key of Object.keys(body)) {
    if (!ALLOWED_GROQ_BODY_KEYS.has(key)) {
      throw new Error(`Disallowed Groq request key: ${key}`);
    }
  }
  return body;
}

/**
 * Maps HTTP status codes from Groq to sanitized, provider-independent LlmProviderError instances.
 * Never includes raw upstream error bodies, headers, or API keys.
 */
export function mapGroqHttpError(status, { model = null, headers = null } = {}) {
  const retryAfterMs = parseRetryAfterMs(headers);
  if (status >= 300 && status < 400) {
    return new LlmProviderError('O provedor Groq tentou um redirecionamento não permitido.', {
      provider: 'groq',
      model,
      category: LLM_ERROR_CATEGORIES.PROVIDER_ERROR,
      httpStatus: status,
      retryable: false,
    });
  }
  if (status === 401 || status === 403) {
    return new LlmProviderError('Falha de autenticação no provedor Groq. Verifique a chave GROQ_API_KEY no servidor.', {
      provider: 'groq',
      model,
      category: LLM_ERROR_CATEGORIES.AUTH_ERROR,
      httpStatus: status,
      retryable: false,
    });
  }
  if (status === 404) {
    return new LlmProviderError(`Modelo ${model || 'configurado'} não disponível no Groq.`, {
      provider: 'groq',
      model,
      category: LLM_ERROR_CATEGORIES.MODEL_NOT_FOUND,
      httpStatus: 404,
      retryable: false,
    });
  }
  if (status === 413) {
    return new LlmProviderError('A requisição excedeu o limite de tamanho aceito pelo Groq.', {
      provider: 'groq',
      model,
      category: LLM_ERROR_CATEGORIES.LIMIT_EXCEEDED,
      httpStatus: 413,
      retryable: false,
    });
  }
  if (status === 400 || status === 422) {
    return new LlmProviderError('O provedor Groq rejeitou os parâmetros da requisição.', {
      provider: 'groq',
      model,
      category: LLM_ERROR_CATEGORIES.INVALID_REQUEST,
      httpStatus: status,
      retryable: false,
    });
  }
  if (status === 429) {
    const num = name => {
      const v = headers?.get?.(name);
      const n = v == null || v === '' ? null : Number(v);
      return Number.isFinite(n) ? n : null;
    };
    const rateLimit = headers ? {
      limitRequests: num('x-ratelimit-limit-requests'),
      remainingRequests: num('x-ratelimit-remaining-requests'),
      limitTokens: num('x-ratelimit-limit-tokens'),
      remainingTokens: num('x-ratelimit-remaining-tokens'),
      resetRequests: headers.get?.('x-ratelimit-reset-requests') || null,
      resetTokens: headers.get?.('x-ratelimit-reset-tokens') || null,
    } : null;
    const err = new LlmProviderError('Limite de taxa do Groq atingido temporariamente.', {
      provider: 'groq',
      model,
      category: LLM_ERROR_CATEGORIES.RATE_LIMITED,
      httpStatus: 429,
      retryable: true,
      retryAfterMs,
    });
    if (rateLimit) err.rateLimit = rateLimit;
    return err;
  }
  if (status === 498 || status === 503) {
    return new LlmProviderError('O provedor Groq está sobrecarregado no momento.', {
      provider: 'groq',
      model,
      category: LLM_ERROR_CATEGORIES.OVERLOADED,
      httpStatus: status,
      retryable: true,
      retryAfterMs,
    });
  }
  if (status === 408 || status >= 500) {
    return new LlmProviderError('O provedor Groq está temporariamente indisponível.', {
      provider: 'groq',
      model,
      category: LLM_ERROR_CATEGORIES.UNAVAILABLE,
      httpStatus: status,
      retryable: true,
    });
  }
  return new LlmProviderError('Erro ao consultar o provedor Groq. Tente novamente.', {
    provider: 'groq',
    model,
    category: LLM_ERROR_CATEGORIES.PROVIDER_ERROR,
    httpStatus: status,
    retryable: false,
  });
}

/**
 * Parses a Groq Server-Sent Events (SSE) stream into normalized LlmEvent objects (`text`, `usage`, `done`).
 * Handles fragmented chunks, multiline `data:` blocks, CRLF/LF delimiters, UTF-8 boundaries,
 * reasoning suppression, strict byte/buffer/event limits, cooperative cancellation, and bounded cleanup.
 */
export async function* parseGroqSseStream(body, {
  provider = 'groq',
  model = DEFAULT_GROQ_MODEL,
  signal,
  timeoutSignal,
  maxLineBytes = STREAM_LIMITS.maxLineBytes,
  maxBufferBytes = STREAM_LIMITS.maxBufferBytes,
  maxEvents = STREAM_LIMITS.maxEvents,
  cleanupTimeoutMs = STREAM_LIMITS.cleanupTimeoutMs,
} = {}) {
  if (!body || typeof body[Symbol.asyncIterator] !== 'function') {
    throw new LlmProviderError('O provedor Groq retornou um fluxo de resposta inválido.', {
      provider,
      model,
      category: LLM_ERROR_CATEGORIES.MALFORMED_RESPONSE,
    });
  }

  const decoder = new TextDecoder();
  let buffer = '';
  let eventDataLines = [];
  let eventDataBytes = 0;
  let completed = false;
  let finishReason = null;
  let sawToolCalls = false;
  let lastUsage = null;
  let lastStats = null;
  let iterator = null;
  let exhausted = false;
  let emittedEvents = 0;

  const checkEventLimit = () => {
    emittedEvents++;
    if (Number.isFinite(maxEvents) && maxEvents > 0 && emittedEvents > maxEvents) {
      throw new LlmProviderError('A resposta do Groq excedeu o limite de eventos permitido.', {
        provider,
        model,
        category: LLM_ERROR_CATEGORIES.LIMIT_EXCEEDED,
      });
    }
  };

  const processPayload = rawPayload => {
    const payload = rawPayload.trim();
    if (!payload) return [];

    if (payload === '[DONE]') {
      if (completed) {
        throw new LlmProviderError('O Groq enviou múltiplos marcadores de conclusão.', {
          provider,
          model,
          category: LLM_ERROR_CATEGORIES.INVALID_SEQUENCE,
        });
      }
      completed = true;
      const validatedFinishReason = validateGroqFinishReason(finishReason, { provider, model, sawToolCalls });
      const out = [];
      if (lastUsage) {
        checkEventLimit();
        out.push({ type: 'usage', usage: lastUsage });
      }
      checkEventLimit();
      out.push({
        type: 'done',
        finishReason: validatedFinishReason,
        usage: lastUsage,
        providerStats: lastStats,
      });
      return out;
    }

    if (completed) {
      throw new LlmProviderError('O Groq enviou dados após o encerramento do fluxo.', {
        provider,
        model,
        category: LLM_ERROR_CATEGORIES.INVALID_SEQUENCE,
      });
    }

    let json;
    try {
      json = JSON.parse(payload);
    } catch (cause) {
      throw new LlmProviderError('O Groq retornou um evento SSE malformado.', {
        provider,
        model,
        category: LLM_ERROR_CATEGORIES.MALFORMED_RESPONSE,
        cause,
      });
    }
    if (!json || typeof json !== 'object' || Array.isArray(json)) {
      throw new LlmProviderError('O Groq retornou um evento SSE malformado.', {
        provider,
        model,
        category: LLM_ERROR_CATEGORIES.MALFORMED_RESPONSE,
      });
    }
    if (json.error) {
      throw new LlmProviderError('O provedor Groq retornou um erro durante o streaming.', {
        provider,
        model,
        category: LLM_ERROR_CATEGORIES.PROVIDER_ERROR,
        retryable: false,
      });
    }

    const usage = normalizeGroqUsage(json);
    if (usage) lastUsage = usage;
    const stats = parseGroqStats(json);
    if (stats) lastStats = stats;

    const choice = Array.isArray(json.choices) ? json.choices[0] : null;
    if (typeof choice?.finish_reason === 'string' && choice.finish_reason.trim()) {
      finishReason = choice.finish_reason.trim();
    }
    const delta = choice?.delta;
    if (Array.isArray(delta?.tool_calls) && delta.tool_calls.length > 0) {
      sawToolCalls = true;
    }
    // Reasoning deltas (`delta.reasoning`, `delta.reasoning_content`) are deliberately ignored.
    const text = typeof delta?.content === 'string' ? delta.content : '';
    if (!text) return [];
    checkEventLimit();
    return [{ type: 'text', text }];
  };

  const flushEventBlock = () => {
    if (!eventDataLines.length) return [];
    const lines = eventDataLines;
    eventDataLines = [];
    eventDataBytes = 0;

    if (lines.length === 1) {
      return processPayload(lines[0]);
    }

    // Standard SSE multiline `data:` event reassembly: join with '\n'.
    const joined = lines.join('\n');
    try {
      return processPayload(joined);
    } catch (joinedErr) {
      // Fallback for compact streams that omit blank lines between separate `data:` JSON frames.
      const canParseIndividually = lines.every(part => {
        const trimmed = part.trim();
        if (!trimmed || trimmed === '[DONE]') return true;
        try {
          const parsed = JSON.parse(trimmed);
          return parsed && typeof parsed === 'object' && !Array.isArray(parsed);
        } catch {
          return false;
        }
      });
      if (!canParseIndividually) throw joinedErr;
      const out = [];
      for (const part of lines) {
        for (const ev of processPayload(part)) out.push(ev);
      }
      return out;
    }
  };

  const processLine = rawLine => {
    if (Number.isFinite(maxLineBytes) && maxLineBytes > 0 && Buffer.byteLength(rawLine, 'utf8') > maxLineBytes) {
      throw new LlmProviderError('Um evento SSE do Groq excedeu o limite de tamanho permitido.', {
        provider,
        model,
        category: LLM_ERROR_CATEGORIES.LIMIT_EXCEEDED,
      });
    }
    const line = rawLine.replace(/\r$/, '');
    if (line === '') {
      return flushEventBlock();
    }
    if (line.startsWith(':')) return [];
    if (!line.startsWith('data:')) return [];

    // Per SSE spec, strip one optional leading space after `data:`.
    const value = line.startsWith('data: ') ? line.slice(6) : line.slice(5);
    const out = [];
    if (value.trim() === '[DONE]' && eventDataLines.length > 0) {
      for (const ev of flushEventBlock()) out.push(ev);
    }
    eventDataBytes += Buffer.byteLength(value, 'utf8') + (eventDataLines.length ? 1 : 0);
    if (Number.isFinite(maxLineBytes) && maxLineBytes > 0 && eventDataBytes > maxLineBytes) {
      throw new LlmProviderError('Um evento SSE do Groq excedeu o limite de tamanho permitido.', {
        provider,
        model,
        category: LLM_ERROR_CATEGORIES.LIMIT_EXCEEDED,
      });
    }
    eventDataLines.push(value);
    return out;
  };

  const combinedStepSignal = signal && timeoutSignal
    ? AbortSignal.any([signal, timeoutSignal])
    : (signal || timeoutSignal || undefined);

  try {
    iterator = body[Symbol.asyncIterator]();
    while (true) {
      if (signal?.aborted) throw createAbortError();
      const step = await nextIteratorStep(iterator, { signal: combinedStepSignal, provider, model });
      if (step.done) {
        exhausted = true;
        break;
      }
      if (signal?.aborted) throw createAbortError();
      const chunk = step.value;
      const decoded = typeof chunk === 'string' ? chunk : decoder.decode(chunk, { stream: true });
      buffer += decoded;
      if (Number.isFinite(maxBufferBytes) && maxBufferBytes > 0 && Buffer.byteLength(buffer, 'utf8') > maxBufferBytes) {
        throw new LlmProviderError('O buffer de leitura do Groq excedeu o limite permitido.', {
          provider,
          model,
          category: LLM_ERROR_CATEGORIES.LIMIT_EXCEEDED,
        });
      }
      let end;
      while ((end = buffer.indexOf('\n')) >= 0) {
        const line = buffer.slice(0, end);
        buffer = buffer.slice(end + 1);
        for (const ev of processLine(line)) yield ev;
      }
    }
    const tail = buffer + decoder.decode();
    if (tail) {
      for (const line of tail.split('\n')) {
        for (const ev of processLine(line)) yield ev;
      }
    }
    for (const ev of flushEventBlock()) yield ev;
    if (!completed) {
      throw new LlmProviderError('O streaming do Groq terminou antes de concluir a resposta.', {
        provider,
        model,
        category: LLM_ERROR_CATEGORIES.INCOMPLETE_STREAM,
        retryable: true,
      });
    }
  } catch (error) {
    if (signal?.aborted || (!timeoutSignal?.aborted && isAbortError(error))) throw createAbortError();
    if (timeoutSignal?.aborted || isTimeoutError(error)) {
      throw new LlmProviderError('O provedor Groq excedeu o tempo limite. Tente novamente.', {
        provider,
        model,
        category: LLM_ERROR_CATEGORIES.TIMEOUT,
        retryable: true,
        cause: error,
      });
    }
    if (error instanceof LlmProviderError) throw error;
    throw new LlmProviderError('A conexão com o Groq foi interrompida durante a geração.', {
      provider,
      model,
      category: LLM_ERROR_CATEGORIES.UNAVAILABLE,
      retryable: true,
      cause: error,
    });
  } finally {
    if (!exhausted) {
      await closeIteratorBounded(iterator, { cleanupTimeoutMs });
      await releaseResponseBodyBounded(body, cleanupTimeoutMs);
    }
  }
}

/**
 * Creates a Groq cloud provider adapter implementing the normalized LlmProvider contract.
 *
 * Security gates enforced directly inside the adapter (cannot be bypassed by direct invocation):
 * - F-01: `allowRuntimeCall` defaults to `CLOUD_RELEASE_AUTHORIZED` (`false`).
 * - F-06: `baseUrl` must match `https://api.groq.com/openai/v1` unless `allowLoopbackMockUrl: true`
 *   is explicitly supplied by an isolated test harness, and all fetches use `redirect: 'error'`.
 * - F-04: All non-streaming response bodies (generation and health/models) are read incrementally
 *   with strict byte caps before JSON parsing.
 */
export function createGroqProvider({
  apiKey = null,
  baseUrl = DEFAULT_GROQ_BASE_URL,
  model = DEFAULT_GROQ_MODEL,
  codingModel = model,
  reasoningEffort = 'low',
  firstEventTimeoutMs = 6_000,
  timeoutMs = 20_000,
  maxOutputTokens = 1_500,
  maxResponseBytes = STREAM_LIMITS.maxBufferBytes,
  maxHealthResponseBytes = DEFAULT_MAX_HEALTH_BYTES,
  healthTimeoutMs = DEFAULT_HEALTH_TIMEOUT_MS,
  allowRuntimeCall = CLOUD_RELEASE_AUTHORIZED,
  allowSyntheticTestCloud = false,
  allowLoopbackMockUrl = false,
  budgetConfigInvalid = false,
  fetchImpl,
} = {}) {
  const cleanKey = typeof apiKey === 'string' && apiKey.trim() ? apiKey.trim() : null;
  const runtimeAllowed = Boolean(allowRuntimeCall || allowSyntheticTestCloud);
  const urlCheck = validateGroqBaseUrl(baseUrl, { allowLoopbackMockUrl });
  const cleanBaseUrl = urlCheck.url;
  const destinationValid = urlCheck.valid;
  const budgetInvalid = Boolean(budgetConfigInvalid);
  const doFetch = (...args) => (fetchImpl || globalThis.fetch)(...args);
  let healthEpoch = 0;
  let healthCache = { at: 0, model: null, value: null };

  const combineSignals = (timeoutSig, callerSig) => {
    if (!callerSig) return timeoutSig;
    if (!timeoutSig) return callerSig;
    return AbortSignal.any([timeoutSig, callerSig]);
  };

  function assertRuntimeAndDestination(resolvedModel) {
    if (!runtimeAllowed) {
      throw new LlmProviderError('Ativação do provedor em nuvem bloqueada pelo gate de segurança (V1-RF-026).', {
        provider: 'groq',
        model: isSupportedGroqModel(resolvedModel) ? resolvedModel : null,
        category: LLM_ERROR_CATEGORIES.SECURITY_GATE_BLOCKED,
        retryable: false,
      });
    }
    if (budgetInvalid) {
      throw new LlmProviderError('Configuração de orçamento de sessão inválida (fail-closed).', {
        provider: 'groq',
        model: isSupportedGroqModel(resolvedModel) ? resolvedModel : null,
        category: LLM_ERROR_CATEGORIES.BUDGET_EXCEEDED,
        retryable: false,
      });
    }
    if (!destinationValid) {
      throw new LlmProviderError('Destino configurado para o provedor Groq não é permitido.', {
        provider: 'groq',
        model: isSupportedGroqModel(resolvedModel) ? resolvedModel : null,
        category: LLM_ERROR_CATEGORIES.INVALID_REQUEST,
        retryable: false,
      });
    }
    if (!isSupportedGroqModel(resolvedModel)) {
      throw new LlmProviderError(`Modelo Groq não suportado. Permitidos: ${SUPPORTED_GROQ_MODELS.join(', ')}.`, {
        provider: 'groq',
        model: null,
        category: LLM_ERROR_CATEGORIES.INVALID_REQUEST,
        retryable: false,
      });
    }
  }

  async function requestCompletions(request, stream, { signal, timeoutMs: overrideTimeoutMs } = {}) {
    if (signal?.aborted) throw createAbortError();
    const resolvedModel = request?.model || model;
    assertRuntimeAndDestination(resolvedModel);
    if (!cleanKey) {
      throw new LlmProviderError('Chave GROQ_API_KEY não configurada no servidor.', {
        provider: 'groq',
        model: resolvedModel,
        category: LLM_ERROR_CATEGORIES.NOT_CONFIGURED,
        retryable: false,
      });
    }
    const effectiveTimeout = Number.isFinite(overrideTimeoutMs) && overrideTimeoutMs > 0 ? overrideTimeoutMs : timeoutMs;
    const timeoutSignal = AbortSignal.timeout(effectiveTimeout);
    const payload = buildGroqChatPayload(request, stream, {
      model,
      reasoningEffort,
      maxOutputTokens,
    });

    let response;
    try {
      response = await doFetch(`${cleanBaseUrl}/chat/completions`, {
        method: 'POST',
        redirect: 'error',
        headers: {
          'content-type': 'application/json',
          authorization: `Bearer ${cleanKey}`,
        },
        body: JSON.stringify(payload),
        signal: combineSignals(timeoutSignal, signal),
      });
    } catch (error) {
      if (signal?.aborted || isAbortError(error)) throw createAbortError();
      if (timeoutSignal.aborted || isTimeoutError(error)) {
        throw new LlmProviderError('O provedor Groq excedeu o tempo limite. Tente novamente.', {
          provider: 'groq',
          model: resolvedModel,
          category: LLM_ERROR_CATEGORIES.TIMEOUT,
          retryable: true,
        });
      }
      if (isRedirectError(error)) {
        throw new LlmProviderError('O provedor Groq tentou um redirecionamento não permitido.', {
          provider: 'groq',
          model: resolvedModel,
          category: LLM_ERROR_CATEGORIES.PROVIDER_ERROR,
          retryable: false,
        });
      }
      throw new LlmProviderError('Não foi possível conectar ao provedor Groq.', {
        provider: 'groq',
        model: resolvedModel,
        category: LLM_ERROR_CATEGORIES.UNAVAILABLE,
        retryable: true,
      });
    }

    if (!response.ok) {
      await releaseResponseBodyBounded(response.body);
      throw mapGroqHttpError(response.status, { model: resolvedModel, headers: response.headers });
    }
    return { response, resolvedModel, timeoutSignal };
  }

  return {
    id: 'groq',
    kind: 'cloud',
    model,
    codingModel,
    firstEventTimeoutMs,
    timeoutMs,
    runtimeAllowed,
    destinationValid,
    capabilities: Object.freeze({ streaming: true, coding: false, localModelPull: false }),

    clearHealthCache() {
      healthEpoch++;
      healthCache = { at: 0, model: null, value: null };
    },

    async health({ signal, force = false, model: requestedModel } = {}) {
      const targetModel = typeof (requestedModel || model) === 'string' ? (requestedModel || model).trim() : '';
      if (!runtimeAllowed) {
        return {
          ok: false,
          online: false,
          configured: Boolean(cleanKey && destinationValid),
          blocked: true,
          reason: 'security_gate_blocked',
          modelInstalled: false,
          provider: 'groq',
          model: isSupportedGroqModel(targetModel) ? targetModel : null,
        };
      }
      if (budgetInvalid) {
        return {
          ok: false,
          online: false,
          configured: Boolean(cleanKey && destinationValid),
          blocked: true,
          reason: 'invalid_budget_config',
          modelInstalled: false,
          provider: 'groq',
          model: isSupportedGroqModel(targetModel) ? targetModel : null,
        };
      }
      if (!destinationValid) {
        return {
          ok: false,
          online: false,
          configured: false,
          blocked: true,
          reason: 'disallowed_groq_base_url',
          modelInstalled: false,
          provider: 'groq',
          model: isSupportedGroqModel(targetModel) ? targetModel : null,
        };
      }
      if (!isSupportedGroqModel(targetModel)) {
        return {
          ok: false,
          online: false,
          configured: false,
          blocked: true,
          reason: 'unsupported_groq_model',
          modelInstalled: false,
          provider: 'groq',
          model: null,
        };
      }
      if (!cleanKey) {
        return { ok: false, online: false, configured: false, modelInstalled: false, provider: 'groq', model: targetModel };
      }
      if (signal?.aborted) {
        return { ok: false, online: false, configured: true, modelInstalled: false, aborted: true, provider: 'groq', model: targetModel };
      }
      if (!force && healthCache.value && healthCache.model === targetModel && (Date.now() - healthCache.at) < 60_000) {
        return healthCache.value;
      }
      const reqEpoch = healthEpoch;
      try {
        const timeoutSignal = AbortSignal.timeout(healthTimeoutMs);
        const response = await doFetch(`${cleanBaseUrl}/models`, {
          method: 'GET',
          redirect: 'error',
          headers: { authorization: `Bearer ${cleanKey}` },
          signal: combineSignals(timeoutSignal, signal),
        });
        if (!response.ok) {
          await releaseResponseBodyBounded(response.body);
          const value = { ok: false, online: false, configured: true, modelInstalled: false, provider: 'groq', model: targetModel };
          if (!signal?.aborted && reqEpoch === healthEpoch) {
            healthCache = { at: Date.now(), model: targetModel, value };
          }
          return value;
        }
        const rawText = await readResponseTextBounded(response, {
          maxBytes: maxHealthResponseBytes,
          signal,
          timeoutSignal,
          provider: 'groq',
          model: targetModel,
        });
        if (signal?.aborted) {
          return { ok: false, online: false, configured: true, modelInstalled: false, aborted: true, provider: 'groq', model: targetModel };
        }
        let data = null;
        try {
          data = JSON.parse(rawText);
        } catch {
          data = null;
        }
        if (!data || typeof data !== 'object' || Array.isArray(data)) {
          const value = { ok: false, online: false, configured: true, modelInstalled: false, provider: 'groq', model: targetModel };
          if (!signal?.aborted && reqEpoch === healthEpoch) {
            healthCache = { at: Date.now(), model: targetModel, value };
          }
          return value;
        }
        const ids = Array.isArray(data.data) ? data.data.map(item => item?.id).filter(Boolean) : [];
        const modelAvailable = ids.length ? ids.includes(targetModel) : true;
        const value = { ok: modelAvailable, online: true, configured: true, modelInstalled: modelAvailable, provider: 'groq', model: targetModel };
        if (!signal?.aborted && reqEpoch === healthEpoch) {
          healthCache = { at: Date.now(), model: targetModel, value };
        }
        return value;
      } catch (err) {
        const aborted = Boolean(signal?.aborted || isAbortError(err));
        return { ok: false, online: false, configured: true, modelInstalled: false, ...(aborted ? { aborted: true } : {}), provider: 'groq', model: targetModel };
      }
    },

    async hasModel(name, opts = {}) {
      if (!runtimeAllowed || budgetInvalid || !destinationValid || !cleanKey || !isSupportedGroqModel(name)) return false;
      const state = await this.health({ ...opts, model: name });
      return Boolean(state.online && state.modelInstalled && !state.aborted);
    },

    async generate(request, opts = {}) {
      const started = performance.now();
      const { response, resolvedModel, timeoutSignal } = await requestCompletions(request, false, opts);
      const rawText = await readResponseTextBounded(response, {
        maxBytes: opts.maxResponseBytes ?? maxResponseBytes,
        signal: opts.signal,
        timeoutSignal,
        provider: 'groq',
        model: resolvedModel,
      });
      let data;
      try {
        data = JSON.parse(rawText);
      } catch {
        throw new LlmProviderError('O Groq retornou uma resposta malformada.', {
          provider: 'groq',
          model: resolvedModel,
          category: LLM_ERROR_CATEGORIES.MALFORMED_RESPONSE,
        });
      }
      if (!data || typeof data !== 'object' || Array.isArray(data)) {
        throw new LlmProviderError('O Groq retornou uma resposta malformada.', {
          provider: 'groq',
          model: resolvedModel,
          category: LLM_ERROR_CATEGORIES.MALFORMED_RESPONSE,
        });
      }
      if (data.error) {
        throw new LlmProviderError('O provedor Groq retornou um erro.', {
          provider: 'groq',
          model: resolvedModel,
          category: LLM_ERROR_CATEGORIES.PROVIDER_ERROR,
        });
      }
      const choice = Array.isArray(data.choices) ? data.choices[0] : null;
      const sawToolCalls = Array.isArray(choice?.message?.tool_calls) && choice.message.tool_calls.length > 0;
      const validatedFinishReason = validateGroqFinishReason(choice?.finish_reason ?? null, {
        provider: 'groq',
        model: resolvedModel,
        sawToolCalls,
      });
      const content = typeof choice?.message?.content === 'string' ? choice.message.content.trim() : '';
      if (!content) {
        throw new LlmProviderError('O modelo não retornou uma resposta. Tente novamente.', {
          provider: 'groq',
          model: resolvedModel,
          category: LLM_ERROR_CATEGORIES.EMPTY_RESPONSE,
        });
      }
      return {
        text: content,
        provider: 'groq',
        model: resolvedModel,
        finishReason: validatedFinishReason,
        usage: normalizeGroqUsage(data),
        providerStats: parseGroqStats(data),
        totalMs: performance.now() - started,
      };
    },

    async stream(request, opts = {}) {
      const { response, resolvedModel, timeoutSignal } = await requestCompletions(request, true, opts);
      return parseGroqSseStream(response.body, {
        provider: 'groq',
        model: resolvedModel,
        signal: opts.signal,
        timeoutSignal,
      });
    },
  };
}
