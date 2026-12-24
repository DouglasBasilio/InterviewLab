import os from 'node:os';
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

export const DEFAULT_OLLAMA_BASE_URL = 'http://127.0.0.1:11434';
export const MODEL = process.env.OLLAMA_MODEL || 'qwen2.5:3b';
// Mesmo num_ctx no aquecimento e nas perguntas: se mudar, o Ollama recarrega o modelo.
export const NUM_CTX = Number(process.env.OLLAMA_NUM_CTX) || 4096;
export const KEEP_ALIVE = process.env.OLLAMA_KEEP_ALIVE || '30m';
// Escala de 3 a 6 threads deixando ao menos metade dos núcleos livres para ASR (Moonshine/Whisper) e vídeo.
const DETECTED_CPUS = typeof os.availableParallelism === 'function' ? os.availableParallelism() : (os.cpus()?.length || 4);
const DEFAULT_NUM_THREAD = Math.max(3, Math.min(6, Math.floor(DETECTED_CPUS / 2)));
export const NUM_THREAD = Number(process.env.OLLAMA_NUM_THREAD) || DEFAULT_NUM_THREAD;
// Modelo do Coding Mode (ex.: qwen2.5-coder:7b). Vazio = usa o mesmo modelo das respostas faladas.
export const CODING_MODEL = process.env.OLLAMA_CODING_MODEL || MODEL;
export const CODING_KEEP_ALIVE = process.env.OLLAMA_CODING_KEEP_ALIVE || '10m';
export const DEFAULT_TIMEOUT_MS = 120_000;
export const DEFAULT_HEALTH_TIMEOUT_MS = 2_500;
export const DEFAULT_WARMUP_TIMEOUT_MS = 180_000;

const includesModel = (names, name) => names.includes(name) || (!name.includes(':') && names.includes(`${name}:latest`));

/** Converte os contadores (nanossegundos) da última linha do Ollama em milissegundos. */
export function parseOllamaStats(item) {
  const ms = ns => (ns ?? 0) / 1e6;
  return {
    promptTokens: item?.prompt_eval_count ?? 0,
    promptMs: ms(item?.prompt_eval_duration),
    loadMs: ms(item?.load_duration),
    evalTokens: item?.eval_count ?? 0,
    evalMs: ms(item?.eval_duration),
    totalMs: ms(item?.total_duration),
  };
}

/**
 * Extracts normalized token counts from an Ollama response payload.
 * Missing fields remain `null` (unknown) rather than fabricated zeros.
 */
export function normalizeOllamaUsage(item) {
  if (!item || typeof item !== 'object') return null;
  return normalizeUsage({
    inputTokens: item.prompt_eval_count,
    outputTokens: item.eval_count,
    cachedTokens: null,
    reasoningTokens: null,
  });
}

/** Builds an Ollama `/api/chat` payload from a normalized LlmRequest. */
export function buildOllamaChatPayload(request, stream, {
  model = MODEL,
  numCtx = NUM_CTX,
  numThread = NUM_THREAD,
  keepAlive = KEEP_ALIVE,
  codingKeepAlive = CODING_KEEP_ALIVE,
} = {}) {
  if (!Array.isArray(request?.messages) || !request.messages.length) {
    throw new TypeError('Ollama request requires a non-empty messages array.');
  }
  const resolvedModel = request.model || model;
  return {
    model: resolvedModel,
    messages: request.messages,
    stream: Boolean(stream),
    ...(request.format ? { format: request.format } : {}),
    options: {
      temperature: request.temperature ?? 0.2,
      num_predict: request.maxOutputTokens ?? 260,
      num_ctx: numCtx,
      ...(numThread ? { num_thread: numThread } : {}),
    },
    keep_alive: request.keepAlive ?? (resolvedModel !== model ? codingKeepAlive : keepAlive),
  };
}

const DEFAULT_MAX_TAGS_BYTES = 512 * 1024;

/**
 * Parses an Ollama NDJSON stream (Web ReadableStream, Node Readable, or AsyncIterable of chunks)
 * into normalized LlmEvent objects (`text`, `usage`, `done`) with strict byte, buffer, event,
 * sequence, and cancellation bounds.
 */
export async function* parseOllamaNdjsonStream(body, {
  provider = 'ollama',
  model = MODEL,
  signal,
  timeoutSignal,
  maxLineBytes = STREAM_LIMITS.maxLineBytes,
  maxBufferBytes = STREAM_LIMITS.maxBufferBytes,
  maxEvents = STREAM_LIMITS.maxEvents,
  cleanupTimeoutMs = STREAM_LIMITS.cleanupTimeoutMs,
} = {}) {
  if (!body || typeof body[Symbol.asyncIterator] !== 'function') {
    throw new LlmProviderError('O Ollama retornou um fluxo de resposta inválido.', {
      provider,
      model,
      category: LLM_ERROR_CATEGORIES.MALFORMED_RESPONSE,
    });
  }

  const decoder = new TextDecoder();
  let buffer = '';
  let completed = false;
  let iterator = null;
  let exhausted = false;
  let emittedEvents = 0;

  const checkEventLimit = () => {
    emittedEvents++;
    if (Number.isFinite(maxEvents) && maxEvents > 0 && emittedEvents > maxEvents) {
      throw new LlmProviderError('A resposta do Ollama excedeu o limite de eventos permitido.', {
        provider,
        model,
        category: LLM_ERROR_CATEGORIES.LIMIT_EXCEEDED,
      });
    }
  };

  const parseLine = rawLine => {
    if (Number.isFinite(maxLineBytes) && maxLineBytes > 0 && Buffer.byteLength(rawLine, 'utf8') > maxLineBytes) {
      throw new LlmProviderError('Uma linha da resposta do Ollama excedeu o limite permitido.', {
        provider,
        model,
        category: LLM_ERROR_CATEGORIES.LIMIT_EXCEEDED,
      });
    }
    const trimmed = rawLine.trim();
    if (!trimmed) return [];
    let item;
    try {
      item = JSON.parse(trimmed);
    } catch (cause) {
      throw new LlmProviderError('O Ollama retornou uma resposta malformada. Tente novamente.', {
        provider,
        model,
        category: LLM_ERROR_CATEGORIES.MALFORMED_RESPONSE,
        cause,
      });
    }
    if (!item || typeof item !== 'object' || Array.isArray(item)) {
      throw new LlmProviderError('O Ollama retornou uma resposta malformada. Tente novamente.', {
        provider,
        model,
        category: LLM_ERROR_CATEGORIES.MALFORMED_RESPONSE,
      });
    }
    if (item.error) {
      throw new LlmProviderError('O Ollama retornou um erro. Verifique o modelo e tente novamente.', {
        provider,
        model,
        category: LLM_ERROR_CATEGORIES.PROVIDER_ERROR,
      });
    }
    if (completed) {
      throw new LlmProviderError('O Ollama enviou dados após a conclusão do fluxo. Tente novamente.', {
        provider,
        model,
        category: LLM_ERROR_CATEGORIES.INVALID_SEQUENCE,
      });
    }
    const out = [];
    const text = typeof item.message?.content === 'string' ? item.message.content : '';
    if (text) {
      checkEventLimit();
      out.push({ type: 'text', text });
    }
    if (item.done === true) {
      completed = true;
      const usage = normalizeOllamaUsage(item);
      const providerStats = parseOllamaStats(item);
      if (usage) {
        checkEventLimit();
        out.push({ type: 'usage', usage });
      }
      checkEventLimit();
      out.push({
        type: 'done',
        finishReason: typeof item.done_reason === 'string' ? item.done_reason : 'stop',
        usage,
        providerStats,
      });
    }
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
        throw new LlmProviderError('O buffer de leitura do Ollama excedeu o limite permitido.', {
          provider,
          model,
          category: LLM_ERROR_CATEGORIES.LIMIT_EXCEEDED,
        });
      }
      let end;
      while ((end = buffer.indexOf('\n')) >= 0) {
        const line = buffer.slice(0, end);
        buffer = buffer.slice(end + 1);
        for (const event of parseLine(line)) yield event;
      }
    }
    const tail = buffer + decoder.decode();
    for (const event of parseLine(tail)) yield event;
    if (!completed) {
      throw new LlmProviderError('O streaming do Ollama terminou antes de concluir a resposta. Tente novamente.', {
        provider,
        model,
        category: LLM_ERROR_CATEGORIES.INCOMPLETE_STREAM,
        retryable: true,
      });
    }
  } catch (error) {
    if (signal?.aborted || (!timeoutSignal?.aborted && isAbortError(error))) throw createAbortError();
    if (timeoutSignal?.aborted || isTimeoutError(error)) {
      throw new LlmProviderError('O Ollama demorou mais de 2 minutos. Tente um modelo menor.', {
        provider,
        model,
        category: LLM_ERROR_CATEGORIES.TIMEOUT,
        retryable: true,
        cause: error,
      });
    }
    if (error instanceof LlmProviderError) throw error;
    throw new LlmProviderError('A conexão com o Ollama foi interrompida durante a geração. Tente novamente.', {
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

// Registrado pelo servidor: segura a geração por até 1,5 s enquanto o Whisper está ocupado (a transcrição tem prioridade).
let defaultSpeechYield = async () => {};
export const setOllamaSpeechYield = fn => { defaultSpeechYield = typeof fn === 'function' ? fn : async () => {}; };

/**
 * Creates an Ollama provider adapter implementing the normalized LlmProvider contract.
 * Keeps all Ollama HTTP payloads, NDJSON parsing, and error mapping isolated inside this module.
 */
export function createOllamaProvider({
  baseUrl = DEFAULT_OLLAMA_BASE_URL,
  model = MODEL,
  codingModel = CODING_MODEL,
  numCtx = NUM_CTX,
  numThread = NUM_THREAD,
  keepAlive = KEEP_ALIVE,
  codingKeepAlive = CODING_KEEP_ALIVE,
  timeoutMs = DEFAULT_TIMEOUT_MS,
  healthTimeoutMs = DEFAULT_HEALTH_TIMEOUT_MS,
  warmupTimeoutMs = DEFAULT_WARMUP_TIMEOUT_MS,
  fetchImpl,
  beforeRequest,
} = {}) {
  const payloadConfig = { model, numCtx, numThread, keepAlive, codingKeepAlive };
  const doFetch = (...args) => (fetchImpl || globalThis.fetch)(...args);
  const runBeforeRequest = () => (beforeRequest ? beforeRequest() : defaultSpeechYield());
  let installedCache = { at: 0, names: null };

  const combineSignals = (timeoutSig, callerSig) => {
    if (!callerSig) return timeoutSig;
    if (!timeoutSig) return callerSig;
    return AbortSignal.any([timeoutSig, callerSig]);
  };

  async function requestChat(request, stream, { signal, timeoutMs: overrideTimeoutMs } = {}) {
    if (signal?.aborted) throw createAbortError();
    await runBeforeRequest();
    if (signal?.aborted) throw createAbortError();
    const resolvedModel = request.model || model;
    const effectiveTimeout = Number.isFinite(overrideTimeoutMs) && overrideTimeoutMs > 0 ? overrideTimeoutMs : timeoutMs;
    const timeoutSignal = AbortSignal.timeout(effectiveTimeout);
    const payload = buildOllamaChatPayload(request, stream, payloadConfig);

    let response;
    try {
      response = await doFetch(`${baseUrl}/api/chat`, {
        method: 'POST',
        redirect: 'error',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(payload),
        signal: combineSignals(timeoutSignal, signal),
      });
    } catch (error) {
      if (signal?.aborted || isAbortError(error)) throw createAbortError();
      if (timeoutSignal.aborted || isTimeoutError(error)) {
        throw new LlmProviderError('O Ollama demorou mais de 2 minutos. Tente um modelo menor.', {
          provider: 'ollama',
          model: resolvedModel,
          category: LLM_ERROR_CATEGORIES.TIMEOUT,
          retryable: true,
          cause: error,
        });
      }
      throw new LlmProviderError('O Ollama não está acessível. Abra o Ollama e verifique se está rodando.', {
        provider: 'ollama',
        model: resolvedModel,
        category: LLM_ERROR_CATEGORIES.UNAVAILABLE,
        retryable: true,
        cause: error,
      });
    }

    if (!response.ok) {
      await releaseResponseBodyBounded(response.body);
      if (response.status === 404) {
        throw new LlmProviderError(`Modelo ${resolvedModel} não instalado: execute ollama pull ${resolvedModel}.`, {
          provider: 'ollama',
          model: resolvedModel,
          category: LLM_ERROR_CATEGORIES.MODEL_NOT_FOUND,
          httpStatus: 404,
          retryable: false,
        });
      }
      throw new LlmProviderError(`Ollama retornou HTTP ${response.status}.`, {
        provider: 'ollama',
        model: resolvedModel,
        category: LLM_ERROR_CATEGORIES.PROVIDER_ERROR,
        httpStatus: response.status,
        retryable: response.status >= 500 || response.status === 408 || response.status === 429,
      });
    }
    return { response, resolvedModel, timeoutSignal };
  }

  return {
    id: 'ollama',
    kind: 'local',
    model,
    codingModel,
    capabilities: Object.freeze({ streaming: true, coding: true, localModelPull: true }),

    async health({ signal } = {}) {
      try {
        const timeoutSignal = AbortSignal.timeout(healthTimeoutMs);
        const response = await doFetch(`${baseUrl}/api/tags`, {
          redirect: 'error',
          signal: combineSignals(timeoutSignal, signal),
        });
        if (!response.ok) {
          await releaseResponseBodyBounded(response.body);
          return { ok: false, online: false, modelInstalled: false, provider: 'ollama', model };
        }
        const rawText = await readResponseTextBounded(response, {
          maxBytes: DEFAULT_MAX_TAGS_BYTES,
          signal,
          timeoutSignal,
          provider: 'ollama',
          model,
        });
        const data = JSON.parse(rawText);
        const names = (data?.models || []).flatMap(m => [m?.name, m?.model]).filter(Boolean);
        const modelInstalled = includesModel(names, model);
        return { ok: modelInstalled, online: true, modelInstalled, provider: 'ollama', model };
      } catch {
        return { ok: false, online: false, modelInstalled: false, provider: 'ollama', model };
      }
    },

    async hasModel(name, { signal } = {}) {
      if (!installedCache.names || Date.now() - installedCache.at > 30_000) {
        try {
          const timeoutSignal = AbortSignal.timeout(healthTimeoutMs);
          const response = await doFetch(`${baseUrl}/api/tags`, {
            redirect: 'error',
            signal: combineSignals(timeoutSignal, signal),
          });
          if (!response.ok) {
            await releaseResponseBodyBounded(response.body);
            return false;
          }
          const rawText = await readResponseTextBounded(response, {
            maxBytes: DEFAULT_MAX_TAGS_BYTES,
            signal,
            timeoutSignal,
            provider: 'ollama',
            model,
          });
          const data = JSON.parse(rawText);
          installedCache = { at: Date.now(), names: (data?.models || []).flatMap(m => [m?.name, m?.model]).filter(Boolean) };
        } catch {
          return false;
        }
      }
      return includesModel(installedCache.names, name);
    },

    async generate(request, opts = {}) {
      const started = performance.now();
      const { response, resolvedModel, timeoutSignal } = await requestChat(request, false, opts);
      const rawText = await readResponseTextBounded(response, {
        maxBytes: opts.maxResponseBytes ?? STREAM_LIMITS.maxBufferBytes,
        signal: opts.signal,
        timeoutSignal,
        provider: 'ollama',
        model: resolvedModel,
      });
      let data;
      try {
        data = JSON.parse(rawText);
      } catch (cause) {
        throw new LlmProviderError('O Ollama retornou uma resposta malformada. Tente novamente.', {
          provider: 'ollama',
          model: resolvedModel,
          category: LLM_ERROR_CATEGORIES.MALFORMED_RESPONSE,
          cause,
        });
      }
      if (!data || typeof data !== 'object' || Array.isArray(data)) {
        throw new LlmProviderError('O Ollama retornou uma resposta malformada. Tente novamente.', {
          provider: 'ollama',
          model: resolvedModel,
          category: LLM_ERROR_CATEGORIES.MALFORMED_RESPONSE,
        });
      }
      if (data.error) {
        throw new LlmProviderError('O Ollama retornou um erro. Verifique o modelo e tente novamente.', {
          provider: 'ollama',
          model: resolvedModel,
          category: LLM_ERROR_CATEGORIES.PROVIDER_ERROR,
        });
      }
      const content = typeof data.message?.content === 'string' ? data.message.content.trim() : '';
      if (!content) {
        throw new LlmProviderError('O modelo não retornou uma resposta. Tente novamente.', {
          provider: 'ollama',
          model: resolvedModel,
          category: LLM_ERROR_CATEGORIES.EMPTY_RESPONSE,
        });
      }
      const usage = normalizeOllamaUsage(data);
      const providerStats = parseOllamaStats(data);
      return {
        text: content,
        provider: 'ollama',
        model: resolvedModel,
        finishReason: typeof data.done_reason === 'string' ? data.done_reason : 'stop',
        usage,
        providerStats,
        totalMs: performance.now() - started,
      };
    },

    async stream(request, opts = {}) {
      const { response, resolvedModel, timeoutSignal } = await requestChat(request, true, opts);
      return parseOllamaNdjsonStream(response.body, {
        provider: 'ollama',
        model: resolvedModel,
        signal: opts.signal,
        timeoutSignal,
      });
    },

    async warmup({ messages, signal, timeoutMs: overrideTimeoutMs } = {}) {
      const started = performance.now();
      const warmupMessages = Array.isArray(messages) && messages.length
        ? messages
        : [{ role: 'user', content: 'Reply with OK.' }];
      const payload = buildOllamaChatPayload({ messages: warmupMessages, maxOutputTokens: 1, model }, false, payloadConfig);
      const effectiveTimeout = Number.isFinite(overrideTimeoutMs) && overrideTimeoutMs > 0 ? overrideTimeoutMs : warmupTimeoutMs;
      const timeoutSignal = AbortSignal.timeout(effectiveTimeout);
      const response = await doFetch(`${baseUrl}/api/chat`, {
        method: 'POST',
        redirect: 'error',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(payload),
        signal: combineSignals(timeoutSignal, signal),
      });
      if (!response.ok) {
        await releaseResponseBodyBounded(response.body);
        throw new Error(`Ollama retornou HTTP ${response.status}`);
      }
      const rawText = await readResponseTextBounded(response, {
        maxBytes: STREAM_LIMITS.maxBufferBytes,
        signal,
        timeoutSignal,
        provider: 'ollama',
        model,
      });
      const stats = parseOllamaStats(JSON.parse(rawText));
      return { seconds: (performance.now() - started) / 1000, ...stats };
    },
  };
}

export const defaultOllamaProvider = createOllamaProvider();
