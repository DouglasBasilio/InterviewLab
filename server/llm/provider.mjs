/**
 * Provider-independent LLM contract, normalized event stream helpers, bounded cancellation,
 * streaming limits, and domain-level failure categories (decoupled from HTTP transport).
 */

/** Canonical provider failure categories shared across adapters, transport, router, and usage telemetry. */
export const LLM_ERROR_CATEGORIES = Object.freeze({
  UNAVAILABLE: 'unavailable',
  TIMEOUT: 'timeout',
  CANCELLED: 'cancelled',
  MODEL_NOT_FOUND: 'model_not_found',
  PROVIDER_ERROR: 'provider_error',
  MALFORMED_RESPONSE: 'malformed_response',
  EMPTY_RESPONSE: 'empty_response',
  INCOMPLETE_STREAM: 'incomplete_stream',
  CONTENT_FILTER: 'content_filter',
  INVALID_SEQUENCE: 'invalid_sequence',
  LIMIT_EXCEEDED: 'limit_exceeded',
  AUTH_ERROR: 'auth_error',
  RATE_LIMITED: 'rate_limited',
  INVALID_REQUEST: 'invalid_request',
  OVERLOADED: 'overloaded',
  PRIVACY_DENIED: 'privacy_denied',
  SECURITY_GATE_BLOCKED: 'security_gate_blocked',
  BUDGET_EXCEEDED: 'budget_exceeded',
  NOT_CONFIGURED: 'not_configured',
  INTERNAL_ERROR: 'internal_error',
});

/** Finite, justified defaults bounding memory, event counts, and wait durations across all providers. */
export const STREAM_LIMITS = Object.freeze({
  maxLineBytes: 64 * 1024,          // 64 KiB per NDJSON/SSE protocol line or event
  maxBufferBytes: 128 * 1024,       // 128 KiB accumulated parser buffer
  maxOutputChars: 32_000,           // 32k chars total response size (~8k tokens)
  maxBufferedPersonalChars: 16_000, // 16k chars max for buffered high-risk personal/meeting answers
  maxConceptualPendingChars: 2_048, // 2k chars max unpunctuated pending buffer in conceptual stream guard
  maxEvents: 4_000,                 // max normalized events per stream
  firstEventTimeoutMs: 30_000,      // max wait for first provider event/text (overridden lower for cloud)
  totalTimeoutMs: 120_000,          // max total provider request duration (overridden lower for cloud)
  cleanupTimeoutMs: 250,            // bounded wait for iterator.return() / body.cancel() on abort/error
  drainTimeoutMs: 10_000,           // max wait for slow downstream HTTP client drain
});

const VALID_EVENT_TYPES = new Set(['text', 'usage', 'done', 'error']);

/**
 * Provider-independent failure object.
 * HTTP status/code mapping happens exclusively at the application boundary (`server/errors.mjs`).
 */
export class LlmProviderError extends Error {
  constructor(message, {
    provider = 'unknown',
    model = null,
    category = LLM_ERROR_CATEGORIES.PROVIDER_ERROR,
    httpStatus = null,
    retryable = false,
    retryAfterMs = null,
    cause,
  } = {}) {
    super(message);
    this.name = 'LlmProviderError';
    this.isLlmProviderError = true;
    this.provider = provider;
    this.model = model;
    this.category = category;
    this.httpStatus = httpStatus;
    this.retryable = Boolean(retryable);
    this.retryAfterMs = Number.isFinite(retryAfterMs) && retryAfterMs >= 0 ? Math.trunc(retryAfterMs) : null;
    if (cause !== undefined) this.cause = cause;
  }
}

export function isLlmProviderError(error) {
  return Boolean(error && (error instanceof LlmProviderError || error.isLlmProviderError === true));
}

export function createAbortError(message = 'The operation was aborted.') {
  const error = new Error(message);
  error.name = 'AbortError';
  error.code = 'ABORT_ERR';
  error.category = LLM_ERROR_CATEGORIES.CANCELLED;
  return error;
}

export function isAbortError(error) {
  return Boolean(error && (
    error.name === 'AbortError' ||
    error.code === 'ABORT_ERR' ||
    error.category === LLM_ERROR_CATEGORIES.CANCELLED
  ));
}

export function isTimeoutError(error) {
  return Boolean(error && (
    error.name === 'TimeoutError' ||
    error.category === LLM_ERROR_CATEGORIES.TIMEOUT
  ));
}

const optionalCount = value => (Number.isFinite(value) && value >= 0 ? Math.trunc(value) : null);

/**
 * Normalizes token usage counts. Unavailable counts remain `null` (unknown) and are never fabricated.
 */
export function normalizeUsage(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const usage = {
    inputTokens: optionalCount(raw.inputTokens),
    outputTokens: optionalCount(raw.outputTokens),
    cachedTokens: optionalCount(raw.cachedTokens),
    reasoningTokens: optionalCount(raw.reasoningTokens),
  };
  return Object.values(usage).some(v => v !== null) ? usage : null;
}

export function mergeUsage(base, next) {
  const a = normalizeUsage(base);
  const b = normalizeUsage(next);
  if (!a) return b;
  if (!b) return a;
  return {
    inputTokens: b.inputTokens ?? a.inputTokens,
    outputTokens: b.outputTokens ?? a.outputTokens,
    cachedTokens: b.cachedTokens ?? a.cachedTokens,
    reasoningTokens: b.reasoningTokens ?? a.reasoningTokens,
  };
}

/** Classifies any error into a canonical metadata-safe error category for observability. */
export function classifyErrorCategory(error) {
  if (!error) return null;
  if (isLlmProviderError(error) && error.category) return error.category;
  if (isAbortError(error)) return LLM_ERROR_CATEGORIES.CANCELLED;
  if (isTimeoutError(error)) return LLM_ERROR_CATEGORIES.TIMEOUT;
  if (error.name === 'ModelUnavailableError' || error.code === 'model_unavailable') {
    return LLM_ERROR_CATEGORIES.UNAVAILABLE;
  }
  if (error instanceof SyntaxError) return LLM_ERROR_CATEGORIES.MALFORMED_RESPONSE;
  return LLM_ERROR_CATEGORIES.INTERNAL_ERROR;
}

/**
 * Normalizes provider-level failures into LlmProviderError while preserving AbortError semantics.
 * Provider-agnostic: contains no Ollama-specific or HTTP-layer assumptions.
 */
export function normalizeProviderError(error, { provider = 'unknown', model = null } = {}) {
  if (isAbortError(error)) return error;
  if (isLlmProviderError(error)) return error;
  if (isTimeoutError(error)) {
    return new LlmProviderError('O provedor de IA excedeu o tempo limite. Tente novamente.', {
      provider,
      model,
      category: LLM_ERROR_CATEGORIES.TIMEOUT,
      retryable: true,
      cause: error,
    });
  }
  if (error instanceof SyntaxError) {
    return new LlmProviderError('O provedor de IA retornou uma resposta malformada. Tente novamente.', {
      provider,
      model,
      category: LLM_ERROR_CATEGORIES.MALFORMED_RESPONSE,
      retryable: false,
      cause: error,
    });
  }
  if (error?.name === 'ModelUnavailableError' || error?.code === 'model_unavailable') {
    return new LlmProviderError(error.message || 'O provedor de IA está indisponível. Tente novamente.', {
      provider,
      model,
      category: LLM_ERROR_CATEGORIES.UNAVAILABLE,
      retryable: true,
      cause: error,
    });
  }
  return new LlmProviderError('Erro no provedor de IA. Tente novamente.', {
    provider,
    model,
    category: LLM_ERROR_CATEGORIES.PROVIDER_ERROR,
    retryable: false,
    cause: error,
  });
}

/**
 * Validates that an object implements the minimal LLM provider contract.
 */
export function assertLlmProvider(provider) {
  if (!provider || typeof provider !== 'object') throw new TypeError('LLM provider must be an object.');
  if (typeof provider.id !== 'string' || !provider.id.trim()) throw new TypeError('LLM provider must define a non-empty id.');
  if (!['local', 'cloud'].includes(provider.kind)) throw new TypeError('LLM provider kind must be "local" or "cloud".');
  if (typeof provider.model !== 'string' || !provider.model.trim()) throw new TypeError('LLM provider must define a default model.');
  for (const method of ['stream', 'generate', 'health']) {
    if (typeof provider[method] !== 'function') throw new TypeError(`LLM provider must implement ${method}().`);
  }
  return provider;
}

/**
 * Awaits `iterator.next()` bounded by caller `AbortSignal` and an optional timeout.
 * Guarantees prompt client-facing termination even when a provider ignores `AbortSignal`
 * and suppresses late rejections from abandoned promises to prevent unhandledRejection crashes.
 *
 * Note: In-process JS cannot forcibly kill arbitrary non-cooperative async provider code;
 * cooperative `AbortSignal` support is still required in concrete adapters to release upstream sockets.
 */
export function nextIteratorStep(iterator, {
  signal,
  timeoutMs = null,
  timeoutMessage = 'O provedor de IA excedeu o tempo limite. Tente novamente.',
  provider = 'unknown',
  model = null,
} = {}) {
  if (signal?.aborted) return Promise.reject(createAbortError());
  if (Number.isFinite(timeoutMs) && timeoutMs <= 0) {
    return Promise.reject(new LlmProviderError(timeoutMessage, {
      provider,
      model,
      category: LLM_ERROR_CATEGORIES.TIMEOUT,
      retryable: true,
    }));
  }

  let nextPromise;
  try {
    nextPromise = Promise.resolve(iterator.next());
  } catch (error) {
    return Promise.reject(error);
  }

  if (!signal && !Number.isFinite(timeoutMs)) return nextPromise;

  return new Promise((resolve, reject) => {
    let settled = false;
    let timer = null;

    const cleanup = () => {
      if (timer !== null) {
        clearTimeout(timer);
        timer = null;
      }
      if (signal) signal.removeEventListener('abort', onAbort);
    };

    const finish = (fn, value) => {
      if (settled) return;
      settled = true;
      cleanup();
      fn(value);
    };

    const onAbort = () => {
      nextPromise.catch(() => {});
      finish(reject, createAbortError());
    };

    if (signal) {
      if (signal.aborted) {
        onAbort();
        return;
      }
      signal.addEventListener('abort', onAbort, { once: true });
    }

    if (Number.isFinite(timeoutMs)) {
      timer = setTimeout(() => {
        nextPromise.catch(() => {});
        finish(reject, new LlmProviderError(timeoutMessage, {
          provider,
          model,
          category: LLM_ERROR_CATEGORIES.TIMEOUT,
          retryable: true,
        }));
      }, Math.max(1, Math.trunc(timeoutMs)));
    }

    nextPromise.then(
      step => finish(resolve, step),
      error => finish(reject, error),
    );
  });
}

/**
 * Invokes `iterator.return()` inside a bounded time budget, swallowing sync/async cleanup errors
 * and suppressing late rejections so hung upstream iterators cannot stall request cleanup.
 * Returns `{ settled: boolean }` distinguishing confirmed cleanup from timed-out abandonment.
 */
export async function closeIteratorBounded(iterator, { cleanupTimeoutMs = STREAM_LIMITS.cleanupTimeoutMs } = {}) {
  if (!iterator || typeof iterator.return !== 'function') return { settled: true };
  let returnPromise;
  try {
    returnPromise = Promise.resolve(iterator.return());
  } catch {
    return { settled: true };
  }
  const safeReturn = returnPromise.then(() => ({ settled: true }), () => ({ settled: true }));
  if (!Number.isFinite(cleanupTimeoutMs) || cleanupTimeoutMs <= 0) {
    return safeReturn;
  }
  return new Promise(resolve => {
    let done = false;
    const timer = setTimeout(() => {
      if (done) return;
      done = true;
      resolve({ settled: false });
    }, Math.max(1, Math.trunc(cleanupTimeoutMs)));
    safeReturn.then(res => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      resolve(res);
    });
  });
}

/**
 * Cancels/destroys a Fetch Response body within a bounded time budget.
 */
export function releaseResponseBodyBounded(body, { cleanupTimeoutMs = STREAM_LIMITS.cleanupTimeoutMs } = {}) {
  if (!body) return Promise.resolve();
  let cancelPromise = null;
  if (typeof body.cancel === 'function') {
    try { cancelPromise = Promise.resolve(body.cancel()).catch(() => {}); } catch { cancelPromise = null; }
  } else if (typeof body.destroy === 'function') {
    try { body.destroy(); } catch { /* best effort */ }
  }
  if (!cancelPromise) return Promise.resolve();
  return new Promise(resolve => {
    let settled = false;
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      resolve();
    }, Math.max(1, Math.trunc(cleanupTimeoutMs)));
    cancelPromise.then(() => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve();
    });
  });
}

/**
 * Incrementally reads an untrusted HTTP Response body into UTF-8 text with a strict finite byte cap
 * enforced BEFORE full allocation or JSON parsing (F-04).
 * Handles missing Content-Length, misleading Content-Length, oversized chunks, slow responses,
 * cancellation, timeout, and bounded body cleanup.
 */
export async function readResponseTextBounded(response, {
  maxBytes = STREAM_LIMITS.maxBufferBytes,
  signal,
  timeoutSignal,
  timeoutMs = null,
  cleanupTimeoutMs = STREAM_LIMITS.cleanupTimeoutMs,
  provider = 'unknown',
  model = null,
} = {}) {
  if (signal?.aborted) {
    await releaseResponseBodyBounded(response?.body, { cleanupTimeoutMs });
    throw createAbortError();
  }
  const limit = Number.isFinite(maxBytes) && maxBytes > 0 ? Math.trunc(maxBytes) : STREAM_LIMITS.maxBufferBytes;
  const contentLengthHeader = response?.headers?.get?.('content-length');
  if (contentLengthHeader !== null && contentLengthHeader !== undefined && String(contentLengthHeader).trim() !== '') {
    const declared = Number(contentLengthHeader);
    if (Number.isFinite(declared) && declared > limit) {
      await releaseResponseBodyBounded(response?.body, { cleanupTimeoutMs });
      throw new LlmProviderError('A resposta do provedor excedeu o tamanho máximo permitido.', {
        provider,
        model,
        category: LLM_ERROR_CATEGORIES.LIMIT_EXCEEDED,
        retryable: false,
      });
    }
  }

  const body = response?.body;
  if (!body || typeof body[Symbol.asyncIterator] !== 'function') {
    // Fallback for synthetic Response stubs without a streaming body.
    if (typeof response?.text === 'function') {
      const text = await response.text();
      if (Buffer.byteLength(text, 'utf8') > limit) {
        throw new LlmProviderError('A resposta do provedor excedeu o tamanho máximo permitido.', {
          provider,
          model,
          category: LLM_ERROR_CATEGORIES.LIMIT_EXCEEDED,
          retryable: false,
        });
      }
      return text;
    }
    return '';
  }

  const combinedSignal = signal && timeoutSignal
    ? AbortSignal.any([signal, timeoutSignal])
    : (signal || timeoutSignal || undefined);
  const started = performance.now();
  const deadlineAt = Number.isFinite(timeoutMs) && timeoutMs > 0 ? started + timeoutMs : null;
  const chunks = [];
  let totalBytes = 0;
  let iterator = null;
  let exhausted = false;

  try {
    iterator = body[Symbol.asyncIterator]();
    while (true) {
      if (signal?.aborted) throw createAbortError();
      const remaining = deadlineAt === null ? null : deadlineAt - performance.now();
      const step = await nextIteratorStep(iterator, {
        signal: combinedSignal,
        timeoutMs: remaining,
        provider,
        model,
      });
      if (step.done) {
        exhausted = true;
        break;
      }
      if (signal?.aborted) throw createAbortError();
      const raw = step.value;
      const buf = typeof raw === 'string'
        ? Buffer.from(raw, 'utf8')
        : Buffer.isBuffer(raw)
        ? raw
        : (raw instanceof Uint8Array ? Buffer.from(raw.buffer, raw.byteOffset, raw.byteLength) : Buffer.from(String(raw ?? ''), 'utf8'));
      if (totalBytes + buf.byteLength > limit) {
        throw new LlmProviderError('A resposta do provedor excedeu o tamanho máximo permitido.', {
          provider,
          model,
          category: LLM_ERROR_CATEGORIES.LIMIT_EXCEEDED,
          retryable: false,
        });
      }
      chunks.push(buf);
      totalBytes += buf.byteLength;
    }
    if (signal?.aborted) throw createAbortError();
    if (timeoutSignal?.aborted) {
      throw new LlmProviderError('O provedor de IA excedeu o tempo limite. Tente novamente.', {
        provider,
        model,
        category: LLM_ERROR_CATEGORIES.TIMEOUT,
        retryable: true,
      });
    }
    return Buffer.concat(chunks, totalBytes).toString('utf8');
  } catch (error) {
    if (signal?.aborted || (!timeoutSignal?.aborted && isAbortError(error))) throw createAbortError();
    if (timeoutSignal?.aborted || isTimeoutError(error)) {
      throw new LlmProviderError('O provedor de IA excedeu o tempo limite. Tente novamente.', {
        provider,
        model,
        category: LLM_ERROR_CATEGORIES.TIMEOUT,
        retryable: true,
        cause: error,
      });
    }
    if (isLlmProviderError(error)) throw error;
    throw new LlmProviderError('A conexão com o provedor de IA foi interrompida.', {
      provider,
      model,
      category: LLM_ERROR_CATEGORIES.UNAVAILABLE,
      retryable: true,
      cause: error,
    });
  } finally {
    if (!exhausted) {
      await closeIteratorBounded(iterator, { cleanupTimeoutMs });
      await releaseResponseBodyBounded(body, { cleanupTimeoutMs });
    }
  }
}

/**
 * Validates that an event emitted by an adapter conforms to the normalized LlmEvent contract.
 */
export function assertValidEvent(event, { provider = 'unknown', model = null } = {}) {
  if (!event || typeof event !== 'object' || Array.isArray(event) || !VALID_EVENT_TYPES.has(event.type)) {
    throw new LlmProviderError('O provedor de IA retornou um evento de streaming inválido. Tente novamente.', {
      provider,
      model,
      category: LLM_ERROR_CATEGORIES.MALFORMED_RESPONSE,
      retryable: false,
    });
  }
  if (event.type === 'text' && typeof event.text !== 'string') {
    throw new LlmProviderError('O provedor de IA retornou um bloco de texto inválido. Tente novamente.', {
      provider,
      model,
      category: LLM_ERROR_CATEGORIES.MALFORMED_RESPONSE,
      retryable: false,
    });
  }
  return event;
}

/**
 * Drains a normalized LlmEvent stream into a non-streaming completion result with bounded
 * cancellation, timeouts, output/event limits, and strict terminal-state validation.
 */
export async function collectEvents(events, {
  provider = 'unknown',
  model = null,
  signal,
  started = performance.now(),
  maxOutputChars = STREAM_LIMITS.maxOutputChars,
  maxEvents = STREAM_LIMITS.maxEvents,
  firstEventTimeoutMs = STREAM_LIMITS.firstEventTimeoutMs,
  totalTimeoutMs = STREAM_LIMITS.totalTimeoutMs,
  cleanupTimeoutMs = STREAM_LIMITS.cleanupTimeoutMs,
} = {}) {
  if (signal?.aborted) throw createAbortError();
  if (!events || typeof events[Symbol.asyncIterator] !== 'function') {
    throw new LlmProviderError('O provedor de IA retornou um fluxo de eventos inválido.', {
      provider,
      model,
      category: LLM_ERROR_CATEGORIES.MALFORMED_RESPONSE,
    });
  }
  const iterator = events[Symbol.asyncIterator]();
  const deadlineAt = Number.isFinite(totalTimeoutMs) && totalTimeoutMs > 0 ? started + totalTimeoutMs : null;
  let exhausted = false;
  let text = '';
  let usage = null;
  let providerStats = null;
  let finishReason = null;
  let providerFirstTextMs = null;
  let eventCount = 0;
  let completed = false;
  let receivedFirstEvent = false;

  const computeStepTimeout = () => {
    const now = performance.now();
    const totalLeft = deadlineAt === null ? null : deadlineAt - now;
    if (!receivedFirstEvent && Number.isFinite(firstEventTimeoutMs) && firstEventTimeoutMs > 0) {
      return totalLeft === null ? firstEventTimeoutMs : Math.min(firstEventTimeoutMs, totalLeft);
    }
    return totalLeft;
  };

  try {
    while (true) {
      if (signal?.aborted) throw createAbortError();
      const step = await nextIteratorStep(iterator, {
        signal,
        timeoutMs: computeStepTimeout(),
        provider,
        model,
      });
      if (step.done) {
        exhausted = true;
        break;
      }
      if (signal?.aborted) throw createAbortError();
      receivedFirstEvent = true;
      const event = assertValidEvent(step.value, { provider, model });
      eventCount++;
      if (Number.isFinite(maxEvents) && maxEvents > 0 && eventCount > maxEvents) {
        throw new LlmProviderError('A resposta do provedor de IA excedeu o limite de eventos permitido.', {
          provider,
          model,
          category: LLM_ERROR_CATEGORIES.LIMIT_EXCEEDED,
          retryable: false,
        });
      }

      if (completed) {
        throw new LlmProviderError('O provedor de IA enviou eventos inválidos após a conclusão do fluxo.', {
          provider,
          model,
          category: LLM_ERROR_CATEGORIES.INVALID_SEQUENCE,
          retryable: false,
        });
      }

      if (event.type === 'text') {
        if (event.text) {
          if (Number.isFinite(maxOutputChars) && maxOutputChars > 0 && text.length + event.text.length > maxOutputChars) {
            throw new LlmProviderError('A resposta do provedor de IA excedeu o tamanho máximo permitido.', {
              provider,
              model,
              category: LLM_ERROR_CATEGORIES.LIMIT_EXCEEDED,
              retryable: false,
            });
          }
          if (providerFirstTextMs === null) providerFirstTextMs = performance.now() - started;
          text += event.text;
        }
      } else if (event.type === 'usage') {
        usage = mergeUsage(usage, event.usage);
      } else if (event.type === 'error') {
        throw normalizeProviderError(event.error, { provider, model });
      } else if (event.type === 'done') {
        completed = true;
        finishReason = typeof event.finishReason === 'string' && event.finishReason.trim() ? event.finishReason.trim() : 'stop';
        if (event.usage) usage = mergeUsage(usage, event.usage);
        if (event.providerStats) providerStats = event.providerStats;
      }
    }
    if (!completed) {
      throw new LlmProviderError('O streaming do modelo terminou antes de concluir a resposta. Tente novamente.', {
        provider,
        model,
        category: LLM_ERROR_CATEGORIES.INCOMPLETE_STREAM,
        retryable: true,
      });
    }
    const trimmed = text.trim();
    if (!trimmed) {
      throw new LlmProviderError('O modelo não retornou uma resposta. Tente novamente.', {
        provider,
        model,
        category: LLM_ERROR_CATEGORIES.EMPTY_RESPONSE,
        retryable: false,
      });
    }
    return {
      text: trimmed,
      provider,
      model,
      finishReason,
      usage,
      providerStats,
      providerFirstTextMs,
      totalMs: performance.now() - started,
      eventCount,
    };
  } catch (error) {
    if (signal?.aborted || isAbortError(error)) throw createAbortError();
    throw error;
  } finally {
    if (!exhausted) await closeIteratorBounded(iterator, { cleanupTimeoutMs });
  }
}
