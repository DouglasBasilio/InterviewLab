import {
  LLM_ERROR_CATEGORIES,
  LlmProviderError,
  STREAM_LIMITS,
  assertValidEvent,
  closeIteratorBounded,
  createAbortError,
  isAbortError,
  mergeUsage,
  nextIteratorStep,
  normalizeProviderError,
} from './provider.mjs';

export const NDJSON_HEADERS = Object.freeze({
  'Content-Type': 'application/x-ndjson; charset=utf-8',
  'Cache-Control': 'no-store, no-transform',
  'X-Accel-Buffering': 'no',
});

/** Disables Nagle's algorithm so small NDJSON chunks flush promptly over TCP loopback. */
export function disableNagle(req, res) {
  const socket = req?.socket || res?.socket;
  if (typeof socket?.setNoDelay === 'function') socket.setNoDelay(true);
}

/**
 * Starts an NDJSON streaming HTTP response, disabling TCP Nagle coalescing and
 * flushing headers immediately before writing the initial `meta` frame.
 */
export function beginNdjsonStream(req, res, meta) {
  disableNagle(req, res);
  res.status(200).set(NDJSON_HEADERS);
  if (typeof res.flushHeaders === 'function') res.flushHeaders();
  if (meta !== undefined && !res.destroyed && !res.writableEnded) {
    res.write(`${JSON.stringify({ meta })}\n`);
  }
}

export function writeNdjsonLine(res, frame) {
  if (!res || res.destroyed || res.writableEnded) return false;
  return res.write(`${JSON.stringify(frame)}\n`);
}

function isWritableClosed(res) {
  return Boolean(!res || res.destroyed || res.writableEnded || res.writableFinished);
}

/**
 * Writes one NDJSON frame to a downstream HTTP response with safe backpressure handling.
 * - Never writes after cancellation (`signal.aborted`) or client disconnect (`res.destroyed`/`writableEnded`).
 * - When `res.write()` returns `false`, waits for `drain` while respecting `signal`, `close`, `error`, and timeout.
 */
export async function writeNdjsonWithBackpressure(res, frame, {
  signal,
  drainTimeoutMs = STREAM_LIMITS.drainTimeoutMs,
  deadlineAt = null,
  provider = 'unknown',
  model = null,
} = {}) {
  if (signal?.aborted || isWritableClosed(res)) throw createAbortError();
  const payload = `${JSON.stringify(frame)}\n`;
  let ok;
  try {
    ok = res.write(payload);
  } catch (error) {
    if (signal?.aborted || isWritableClosed(res)) throw createAbortError();
    throw error;
  }
  if (ok !== false) return;
  if (signal?.aborted || isWritableClosed(res)) throw createAbortError();
  if (typeof res.once !== 'function' || typeof res.off !== 'function') return;

  const remainingTotal = deadlineAt === null ? null : deadlineAt - performance.now();
  const effectiveTimeout = remainingTotal === null
    ? drainTimeoutMs
    : (Number.isFinite(drainTimeoutMs) ? Math.min(drainTimeoutMs, remainingTotal) : remainingTotal);
  if (Number.isFinite(effectiveTimeout) && effectiveTimeout <= 0) {
    throw new LlmProviderError('A conexão de streaming excedeu o tempo limite de envio.', {
      provider,
      model,
      category: LLM_ERROR_CATEGORIES.TIMEOUT,
      retryable: false,
    });
  }

  await new Promise((resolve, reject) => {
    let settled = false;
    let timer = null;

    const cleanup = () => {
      if (timer !== null) {
        clearTimeout(timer);
        timer = null;
      }
      res.off('drain', onDrain);
      res.off('close', onClose);
      res.off('error', onError);
      if (signal) signal.removeEventListener('abort', onAbort);
    };

    const finish = (fn, val) => {
      if (settled) return;
      settled = true;
      cleanup();
      fn(val);
    };

    const onDrain = () => finish(resolve);
    const onClose = () => finish(reject, createAbortError('Downstream response closed during backpressure.'));
    const onAbort = () => finish(reject, createAbortError());
    const onError = err => finish(reject, isWritableClosed(res) ? createAbortError() : err);

    res.once('drain', onDrain);
    res.once('close', onClose);
    res.once('error', onError);
    if (signal) {
      if (signal.aborted) {
        onAbort();
        return;
      }
      signal.addEventListener('abort', onAbort, { once: true });
    }
    if (Number.isFinite(effectiveTimeout)) {
      timer = setTimeout(() => {
        finish(reject, new LlmProviderError('A conexão de streaming excedeu o tempo limite de envio.', {
          provider,
          model,
          category: LLM_ERROR_CATEGORIES.TIMEOUT,
          retryable: false,
        }));
      }, Math.max(1, Math.trunc(effectiveTimeout)));
    }
  });
}

/**
 * Pipes normalized LlmEvent streams (`text`, `usage`, `done`, `error`) to an NDJSON HTTP response.
 * - `res` provided, `guard` null: direct incremental streaming (`{ text }\n`).
 * - `res` provided, `guard` provided: sentence-guarded streaming (`guard.push()` / `guard.flush()`).
 * - `res` null: silent buffered collection (zero bytes emitted before post-generation validation).
 *
 * Enforces:
 * - Bounded cancellation (even when provider ignores AbortSignal or hangs in iterator.return()).
 * - First-event timeout and total duration timeout.
 * - Output size and event count caps (never silently truncating buffered personal answers).
 * - Downstream `res.write()` backpressure handling.
 * - Strict terminal-state semantics (missing done, duplicate done, text after done, empty response).
 */
export async function pipeEvents(events, {
  res = null,
  started = performance.now(),
  signal,
  guard = null,
  provider = 'unknown',
  model = null,
  maxOutputChars = STREAM_LIMITS.maxOutputChars,
  maxEvents = STREAM_LIMITS.maxEvents,
  firstEventTimeoutMs = STREAM_LIMITS.firstEventTimeoutMs,
  totalTimeoutMs = STREAM_LIMITS.totalTimeoutMs,
  cleanupTimeoutMs = STREAM_LIMITS.cleanupTimeoutMs,
  drainTimeoutMs = STREAM_LIMITS.drainTimeoutMs,
  requireNonEmpty = true,
  acceptPiece = null,
  onFirstVisibleText = null,
  prePeeked = null,
} = {}) {
  if (signal?.aborted || (res && isWritableClosed(res))) throw createAbortError();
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
  let providerFirstTextMs = prePeeked?.providerFirstTextMs ?? null;
  let firstVisibleTextMs = null;
  let usage = prePeeked?.usage ? mergeUsage(null, prePeeked.usage) : null;
  let providerStats = null;
  let finishReason = null;
  let rawText = typeof prePeeked?.rawText === 'string' ? prePeeked.rawText : '';
  let emitted = '';
  let eventCount = Number.isFinite(prePeeked?.eventCount) ? prePeeked.eventCount : 0;
  let textEventCount = 0;
  let completed = false;
  let receivedFirstEvent = Boolean(prePeeked && (prePeeked.eventCount > 0 || prePeeked.emitted?.length > 0));
  let cleanupSettled = true;

  const computeStepTimeout = () => {
    const now = performance.now();
    const totalLeft = deadlineAt === null ? null : deadlineAt - now;
    if (!receivedFirstEvent && Number.isFinite(firstEventTimeoutMs) && firstEventTimeoutMs > 0) {
      return totalLeft === null ? firstEventTimeoutMs : Math.min(firstEventTimeoutMs, totalLeft);
    }
    return totalLeft;
  };

  const emitPiece = async piece => {
    if (!piece) return;
    if (signal?.aborted || (res && isWritableClosed(res))) throw createAbortError();
    if (typeof piece === 'object' && piece.reset) {
      const replacement = String(piece.text || '');
      emitted = replacement;
      if (acceptPiece && replacement && !acceptPiece(replacement)) return;
      if (res) {
        await writeNdjsonWithBackpressure(res, { reset: true }, {
          signal,
          drainTimeoutMs,
          deadlineAt,
          provider,
          model,
        });
        if (replacement) {
          if (firstVisibleTextMs === null) {
            firstVisibleTextMs = performance.now() - started;
            if (typeof onFirstVisibleText === 'function') onFirstVisibleText();
          }
          textEventCount++;
          await writeNdjsonWithBackpressure(res, { text: replacement }, {
            signal,
            drainTimeoutMs,
            deadlineAt,
            provider,
            model,
          });
        }
      }
      return;
    }
    emitted += piece;
    if (acceptPiece && !acceptPiece(piece)) return;
    if (res) {
      if (firstVisibleTextMs === null) {
        firstVisibleTextMs = performance.now() - started;
        if (typeof onFirstVisibleText === 'function') onFirstVisibleText();
      }
      textEventCount++;
      await writeNdjsonWithBackpressure(res, { text: piece }, {
        signal,
        drainTimeoutMs,
        deadlineAt,
        provider,
        model,
      });
    }
  };

  try {
    if (Array.isArray(prePeeked?.emitted) && prePeeked.emitted.length) {
      for (const piece of prePeeked.emitted) await emitPiece(piece);
    }
    while (true) {
      if (signal?.aborted || (res && isWritableClosed(res))) throw createAbortError();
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
      if (signal?.aborted || (res && isWritableClosed(res))) throw createAbortError();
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
        const text = event.text;
        if (!text) continue;
        if (Number.isFinite(maxOutputChars) && maxOutputChars > 0 && rawText.length + text.length > maxOutputChars) {
          throw new LlmProviderError('A resposta do provedor de IA excedeu o tamanho máximo permitido.', {
            provider,
            model,
            category: LLM_ERROR_CATEGORIES.LIMIT_EXCEEDED,
            retryable: false,
          });
        }
        rawText += text;
        if (providerFirstTextMs === null) providerFirstTextMs = performance.now() - started;
        if (guard) {
          for (const piece of guard.push(text)) await emitPiece(piece);
        } else {
          await emitPiece(text);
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

    let guarded = false;
    let reasons = [];
    if (prePeeked?.flushed) {
      guarded = Boolean(prePeeked.flushed.guarded);
      reasons = Array.isArray(prePeeked.flushed.reasons) ? prePeeked.flushed.reasons : [];
    } else if (guard) {
      const flushed = guard.flush();
      for (const piece of flushed.emit) await emitPiece(piece);
      guarded = Boolean(flushed.guarded);
      reasons = Array.isArray(flushed.reasons) ? flushed.reasons : [];
    }

    if (requireNonEmpty && !emitted.trim() && !guarded) {
      throw new LlmProviderError('O modelo não retornou uma resposta. Tente novamente.', {
        provider,
        model,
        category: LLM_ERROR_CATEGORIES.EMPTY_RESPONSE,
        retryable: false,
      });
    }

    return {
      text: emitted,
      rawText,
      firstMs: res ? firstVisibleTextMs : providerFirstTextMs,
      modelFirstMs: providerFirstTextMs,
      providerFirstTextMs,
      firstVisibleTextMs,
      totalMs: performance.now() - started,
      usage,
      stats: providerStats,
      providerStats,
      finishReason,
      eventCount,
      textEventCount,
      guarded,
      reasons,
      cleanupSettled,
    };
  } catch (error) {
    if (signal?.aborted || isAbortError(error) || (res && isWritableClosed(res))) throw createAbortError();
    throw error;
  } finally {
    if (!exhausted) {
      const resCleanup = await closeIteratorBounded(iterator, { cleanupTimeoutMs });
      cleanupSettled = resCleanup.settled;
    }
  }
}
