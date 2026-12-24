/**
 * Backwards-compatible Ollama facade delegating to the normalized adapter in `server/llm/ollama.mjs`.
 * Interview prompt assembly (`buildMessages`) stays outside `server/llm/` to preserve Clean Architecture boundaries.
 */
import { buildMessages } from './interview.mjs';
import {
  DEFAULT_OLLAMA_BASE_URL,
  DEFAULT_TIMEOUT_MS,
  MODEL,
  CODING_MODEL,
  NUM_CTX,
  buildOllamaChatPayload,
  defaultOllamaProvider,
  parseOllamaStats,
  setOllamaSpeechYield,
} from './llm/ollama.mjs';
import { LLM_ERROR_CATEGORIES, isAbortError, isLlmProviderError, isTimeoutError } from './llm/provider.mjs';
import { ModelUnavailableError } from './errors.mjs';

function toLegacyError(error) {
  if (isLlmProviderError(error)) {
    const wrapped = new ModelUnavailableError(error.message);
    wrapped.category = error.category;
    wrapped.provider = error.provider;
    wrapped.model = error.model;
    wrapped.httpStatus = error.httpStatus;
    wrapped.retryable = error.retryable;
    if (error.cause !== undefined) wrapped.cause = error.cause;
    return wrapped;
  }
  return error;
}

export { MODEL, CODING_MODEL, NUM_CTX, parseOllamaStats };

let speechYieldHook = async () => {};
export const setSpeechYield = fn => {
  speechYieldHook = typeof fn === 'function' ? fn : async () => {};
  setOllamaSpeechYield(speechYieldHook);
};

/** O modelo está instalado no Ollama? (cache de 30 s; Ollama fora do ar conta como "não".) */
export async function ollamaModelInstalled(name) {
  return defaultOllamaProvider.hasModel(name);
}

export async function ollamaHealth() {
  const state = await defaultOllamaProvider.health();
  return { online: state.online, modelInstalled: state.modelInstalled };
}

function toLlmRequest(params) {
  const started = performance.now();
  const messages = params.messages || buildMessages(params);
  if (params.timing) params.timing.promptBuildMs = performance.now() - started;
  return {
    messages,
    model: params.model,
    maxOutputTokens: params.maxOutputTokens ?? params.numPredict ?? (params.mode === 'code' ? 500 : 260),
    temperature: params.temperature,
    format: params.format,
    keepAlive: params.keepAlive,
  };
}

export function buildPayload(params, stream) {
  return buildOllamaChatPayload(toLlmRequest(params), stream);
}

export async function ollamaAnswer(params, { signal, timeoutMs } = {}) {
  try {
    const result = await defaultOllamaProvider.generate(toLlmRequest(params), { signal, timeoutMs });
    return result.text;
  } catch (error) {
    throw toLegacyError(error);
  }
}

/**
 * Legacy raw NDJSON body stream for callers/benchmarks expecting the raw fetch Response body.
 * Application routes use `server/llm/ollama.mjs` (`defaultOllamaProvider.stream()`) for normalized LlmEvents.
 */
export async function ollamaAnswerStream(params, { signal, timeoutMs = DEFAULT_TIMEOUT_MS } = {}) {
  if (signal?.aborted) {
    const err = new Error('The operation was aborted.');
    err.name = 'AbortError';
    err.code = 'ABORT_ERR';
    throw err;
  }
  await speechYieldHook();
  if (signal?.aborted) {
    const err = new Error('The operation was aborted.');
    err.name = 'AbortError';
    err.code = 'ABORT_ERR';
    throw err;
  }
  const resolvedModel = params.model || MODEL;
  const timeout = AbortSignal.timeout(timeoutMs);
  let response;
  try {
    response = await fetch(`${DEFAULT_OLLAMA_BASE_URL}/api/chat`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(buildPayload(params, true)),
      signal: signal ? AbortSignal.any([timeout, signal]) : timeout,
    });
  } catch (error) {
    if (signal?.aborted || isAbortError(error)) throw error;
    if (timeout.aborted || isTimeoutError(error)) {
      throw Object.assign(new ModelUnavailableError('O Ollama demorou mais de 2 minutos. Tente um modelo menor.'), {
        provider: 'ollama', model: resolvedModel, category: LLM_ERROR_CATEGORIES.TIMEOUT, retryable: true, cause: error,
      });
    }
    throw Object.assign(new ModelUnavailableError('O Ollama não está acessível. Abra o Ollama e verifique se está rodando.'), {
      provider: 'ollama', model: resolvedModel, category: LLM_ERROR_CATEGORIES.UNAVAILABLE, retryable: true, cause: error,
    });
  }
  if (!response.ok) {
    await response.body?.cancel?.().catch(() => {});
    if (response.status === 404) {
      throw Object.assign(new ModelUnavailableError(`Modelo ${resolvedModel} não instalado: execute ollama pull ${resolvedModel}.`), {
        provider: 'ollama', model: resolvedModel, category: LLM_ERROR_CATEGORIES.MODEL_NOT_FOUND, httpStatus: 404,
      });
    }
    throw Object.assign(new ModelUnavailableError(`Ollama retornou HTTP ${response.status}.`), {
      provider: 'ollama', model: resolvedModel, category: LLM_ERROR_CATEGORIES.PROVIDER_ERROR,
      httpStatus: response.status, retryable: response.status >= 500 || response.status === 408 || response.status === 429,
    });
  }
  return response.body;
}

/**
 * Carrega o modelo na memória e avalia o prompt de sistema padrão (fica no cache do prefixo),
 * para a primeira pergunta real não pagar o carregamento.
 */
export async function ollamaWarmup(language = 'en') {
  const messages = buildMessages({ question: 'Reply with OK.', resume: '', job: '', playbook: '', style: '', language, mode: 'qa' });
  return defaultOllamaProvider.warmup({ messages });
}
