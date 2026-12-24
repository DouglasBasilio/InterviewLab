import crypto from 'node:crypto';
import multer from 'multer';
import { logError } from './log.mjs';

/** Error whose message is safe and intended for the client. */
export class HttpError extends Error {
  constructor(status, code, message) { super(message); this.name = 'HttpError'; this.status = status; this.code = code; }
}
/** The local model service (Ollama) is missing, offline, slow or lacks the model. The message is a fixed, safe string. */
export class ModelUnavailableError extends HttpError {
  constructor(message) { super(503, 'model_unavailable', message); this.name = 'ModelUnavailableError'; }
}

export function classify(error) {
  if (error instanceof HttpError) return { status: error.status, code: error.code, error: error.message };
  if (error?.isLlmProviderError) {
    if (error.category === 'security_gate_blocked') {
      return { status: 403, code: 'cloud_activation_blocked', error: error.message || 'Ativação em nuvem bloqueada pelo gate de segurança (V1-RF-026).' };
    }
    if (error.category === 'privacy_denied') {
      return { status: 403, code: 'cloud_privacy_denied', error: error.message || 'Envio para provedor em nuvem bloqueado pela política de privacidade.' };
    }
    if (error.category === 'budget_exceeded') {
      return { status: 429, code: 'llm_budget_exceeded', error: error.message || 'Limite de uso ou orçamento da sessão atingido.' };
    }
    return { status: 503, code: 'model_unavailable', error: error.message || 'O provedor de IA está indisponível. Tente novamente.' };
  }
  if (error?.name === 'AbortError' || error?.code === 'ABORT_ERR' || error?.category === 'cancelled') {
    return { status: 409, code: 'request_cancelled', error: 'Requisição em nuvem cancelada.' };
  }
  if (error instanceof multer.MulterError) {
    return error.code === 'LIMIT_FILE_SIZE' ? { status: 413, code: 'file_too_large', error: 'Áudio excede 20 MB.' }
      : { status: 400, code: 'invalid_upload', error: 'Upload inválido.' };
  }
  if (error?.type === 'entity.parse.failed') return { status: 400, code: 'invalid_json', error: 'JSON inválido.' };
  if (error?.type === 'entity.too.large') return { status: 413, code: 'payload_too_large', error: 'Requisição grande demais.' };
  if (error?.type === 'encoding.unsupported' || error?.type === 'charset.unsupported') return { status: 415, code: 'unsupported_media_type', error: 'Codificação não suportada.' };
  const status = Number(error?.status || error?.statusCode);
  if (status >= 400 && status < 500) return { status, code: 'bad_request', error: 'Requisição inválida.' };
  return { status: 500, code: 'internal_error', error: 'Erro interno no processamento local.' };
}

/** Client-safe message for a failure that happens after streaming started. */
export const publicMessage = error => classify(error).error;

export function notFound(_req, res) {
  res.status(404).set('Cache-Control', 'no-store').json({ error: 'Rota não encontrada.', code: 'not_found' });
}

export function errorHandler(error, req, res, _next) {
  const out = classify(error);
  const requestId = crypto.randomBytes(4).toString('hex');
  logError(out.status >= 500 ? 'Error' : 'Rejected', `id=${requestId} ${req.method} ${req.path} status=${out.status} code=${out.code}`, error);
  if (res.headersSent) return res.end();
  res.status(out.status).set('Cache-Control', 'no-store').json({ error: out.error, code: out.code, ...(out.status >= 500 ? { requestId } : {}) });
}
