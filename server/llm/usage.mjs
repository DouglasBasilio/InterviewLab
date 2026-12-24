/**
 * Provider-independent metadata-only LLM usage observability.
 * Strictly allowlists structural metadata fields, controlled enums, locally generated request IDs,
 * strict ISO-8601 timestamps, and identical secret-rejection/redaction guarantees across both
 * console logs and optional `usage.jsonl` files.
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { log, redactText } from '../log.mjs';
import { LLM_ERROR_CATEGORIES } from './provider.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const DEFAULT_MAX_BYTES = Number(process.env.LOG_MAX_BYTES) || 1024 * 1024;
const DEFAULT_KEEP = 3;
const DEFAULT_MAX_AGE_MS = 14 * 24 * 3600 * 1000;

export const ALLOWED_PROVIDERS = new Set(['ollama', 'groq', 'unknown', 'stub', 'stub-local', 'stub-cloud']);
export const ALLOWED_CATEGORIES = new Set(['answer', 'deepen', 'coding', 'coding-repair', 'meeting', 'cv', 'warmup', 'unknown']);
export const ALLOWED_STREAMING_MODES = new Set(['sentence-guarded', 'buffered', 'direct', 'non-streaming']);
export const ALLOWED_STATUSES = new Set(['completed', 'cancelled', 'error']);
export const ALLOWED_MODES = new Set(['local', 'cloud', 'hybrid']);
export const ALLOWED_FINISH_REASONS = new Set([
  'stop', 'length', 'tool_calls', 'content_filter', 'end_turn', 'load', 'unload', 'cancelled', 'error',
]);
export const ALLOWED_ERROR_CATEGORIES = new Set(Object.values(LLM_ERROR_CATEGORIES));
export const ALLOWED_ROUTING_REASONS = new Set([
  'local_mode',
  'cloud_disabled',
  'security_gate_blocked',
  'consent_required',
  'cloud_not_configured',
  'privacy_local_only',
  'non_canonical_topic',
  'privacy_inspection_failed',
  'budget_exceeded',
  'invalid_budget_config',
  'unsupported_cloud_model',
  'circuit_open',
  'cloud_selected',
  'cloud_eligible_local_fallback',
  'cloud_mode_denied',
  'direct_provider',
  'unknown',
]);
export const ALLOWED_FALLBACK_REASONS = new Set([
  'timeout',
  'unavailable',
  'rate_limited',
  'overloaded',
  'provider_error',
  'auth_error',
  'model_not_found',
  'malformed_response',
  'incomplete_stream',
  'content_filter',
  'empty_response',
  'invalid_sequence',
  'limit_exceeded',
  'circuit_open',
  'coding_model_fallback', 'http_408', 'http_429',
  ...Array.from({ length: 100 }, (_, i) => 'http_' + (500 + i)),
]);
export const ALLOWED_COST_BASIS = new Set(['estimated', 'unknown']);

const ISO_UTC_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?Z$/;
const MODEL_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._:/-]{0,63}$/;
const SECRET_PREFIX_RE = /(?:^|[^A-Za-z0-9])(?:gsk_|sk-|sk_|pk_|pk-|gh[pousr]_|github_pat_|xox[baprs]-|AKIA[0-9A-Z]{8}|AIza[0-9A-Za-z_-]{10}|sqp_[0-9a-f]{10})/i;
// Underscore-safe boundaries: catches `db_password=`, `api_key=`, `user_secret`, `auth-token`, etc.
const SECRET_KEYWORD_RE = /(?:^|[^A-Za-z0-9])(?:bearer|basic|authorization|x-api-key|api[-_]?key|groq[-_]?api[-_]?key|secret|password|passwd|pwd|private[-_]?key|access[-_]?key|client[-_]?secret|connection[-_]?string)(?:$|[^A-Za-z0-9])|[_-](?:password|passwd|secret|api[-_]?key|private[-_]?key|access[-_]?key|token)(?:$|[^A-Za-z0-9])/i;
const EMAIL_RE = /[\w.+-]+@[\w-]+\.[\w.-]+/;
const PATH_RE = /(?:[A-Za-z]:[\\/]|\\\\|\/(?:Users|home|etc|var|opt|tmp|root)\/)/;
const OPAQUE_TOKEN_RE = /^[A-Za-z0-9_-]{24,}$/;

/**
 * Defense-in-depth check that rejects secret-like strings, emails, paths, and opaque tokens
 * from ever entering metadata fields.
 */
export function containsSecretLikeValue(value) {
  if (typeof value !== 'string' || !value) return false;
  if (SECRET_PREFIX_RE.test(value)) return true;
  if (SECRET_KEYWORD_RE.test(value)) return true;
  if (EMAIL_RE.test(value)) return true;
  if (PATH_RE.test(value)) return true;
  if (redactText(value) !== value) return true;
  // Reject opaque high-entropy token-like single segments without standard model delimiters.
  if (OPAQUE_TOKEN_RE.test(value) && /[A-Z]/.test(value) && /[a-z]/.test(value) && /\d/.test(value)) return true;
  return false;
}

export function safeIsoTimestamp(value) {
  if (typeof value === 'string' && value.length <= 24 && ISO_UTC_RE.test(value)) {
    const parsed = Date.parse(value);
    if (!Number.isNaN(parsed)) return value;
  }
  return new Date().toISOString();
}

export function safeModelId(value) {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  if (!trimmed || trimmed.length > 64) return null;
  if (!MODEL_ID_RE.test(trimmed)) return null;
  if (containsSecretLikeValue(trimmed)) return null;
  return trimmed;
}

const safeMs = value => (Number.isFinite(value) && value >= 0 && value <= 86_400_000 ? Number(value.toFixed(2)) : null);
const safeCount = value => (Number.isFinite(value) && value >= 0 && value <= 10_000_000 ? Math.trunc(value) : null);
const safeCostUsd = value => (Number.isFinite(value) && value >= 0 && value <= 10_000 ? Number(value.toFixed(8)) : null);

/**
 * Generates a strictly local opaque request identifier.
 * External/provider-supplied identifiers are never persisted to avoid covert metadata leakage.
 */
export function createRequestId() {
  return crypto.randomBytes(4).toString('hex');
}

/**
 * Builds a strictly allowlisted metadata-only usage record.
 * Unknown token counts and unavailable costs remain `null` and are never fabricated.
 */
export function buildUsageRecord(input = {}) {
  const provider = typeof input.provider === 'string' && ALLOWED_PROVIDERS.has(input.provider.trim())
    ? input.provider.trim()
    : 'unknown';
  const model = safeModelId(input.model);
  const category = ALLOWED_CATEGORIES.has(input.category) ? input.category : 'unknown';
  const streamingMode = ALLOWED_STREAMING_MODES.has(input.streamingMode) ? input.streamingMode : 'non-streaming';
  const status = ALLOWED_STATUSES.has(input.status) ? input.status : 'completed';
  const mode = ALLOWED_MODES.has(input.mode) ? input.mode : null;
  const finishReason = typeof input.finishReason === 'string' && ALLOWED_FINISH_REASONS.has(input.finishReason.trim())
    ? input.finishReason.trim()
    : null;
  const errorCategory = status === 'completed'
    ? null
    : (typeof input.errorCategory === 'string' && ALLOWED_ERROR_CATEGORIES.has(input.errorCategory.trim())
      ? input.errorCategory.trim()
      : (status === 'cancelled' ? LLM_ERROR_CATEGORIES.CANCELLED : LLM_ERROR_CATEGORIES.INTERNAL_ERROR));
  const routingReason = typeof input.routingReason === 'string' && ALLOWED_ROUTING_REASONS.has(input.routingReason.trim())
    ? input.routingReason.trim()
    : null;
  const fallbackReason = typeof input.fallbackReason === 'string' && ALLOWED_FALLBACK_REASONS.has(input.fallbackReason.trim())
    ? input.fallbackReason.trim()
    : null;

  const providerFirstTextMs = safeMs(input.providerFirstTextMs);
  const firstVisibleTextMs = safeMs(input.firstVisibleTextMs);
  const providerTotalMs = safeMs(input.providerTotalMs);
  const totalMs = safeMs(input.totalMs);
  const validationMs = safeMs(input.validationMs);
  const appPreMs = safeMs(input.appPreMs);
  const transportOverheadMs = safeMs(
    input.transportOverheadMs ?? (
      totalMs !== null && providerTotalMs !== null && totalMs >= providerTotalMs
        ? totalMs - providerTotalMs
        : null
    )
  );

  const tokens = input.tokens || input.usage || {};
  const estimatedCostUsd = safeCostUsd(input.estimatedCostUsd);
  const costBasis = estimatedCostUsd !== null
    ? 'estimated'
    : (ALLOWED_COST_BASIS.has(input.costBasis) ? input.costBasis : null);

  return {
    schemaVersion: 1,
    ts: safeIsoTimestamp(input.ts),
    requestId: createRequestId(),
    provider,
    model,
    mode,
    category,
    streamingMode,
    status,
    finishReason,
    errorCategory,
    routingReason,
    fallbackReason,
    guarded: Boolean(input.guarded),
    ...(Array.isArray(input.cvSections) ? { cvSections: input.cvSections.filter(s =>
      ['summary','profile','current','skills','experience','matched','modernization','reliability','history','collaboration','boundaries'].includes(s)).slice(0, 12) } : {}),
    ...(input.contextTokens != null ? { cvTokens: safeCount(input.cvTokens), contextTokens: safeCount(input.contextTokens), speechToFinalMs: safeMs(input.speechToFinalMs) } : {}),
    latencyMs: {
      appPreMs,
      providerFirstTextMs,
      firstVisibleTextMs,
      validationMs,
      providerTotalMs,
      transportOverheadMs,
      totalMs,
    },
    tokens: {
      input: safeCount(tokens.input ?? tokens.inputTokens),
      output: safeCount(tokens.output ?? tokens.outputTokens),
      cached: safeCount(tokens.cached ?? tokens.cachedTokens),
      reasoning: safeCount(tokens.reasoning ?? tokens.reasoningTokens),
    },
    estimatedCostUsd,
    costBasis,
    eventCount: safeCount(input.eventCount),
  };
}

/**
 * Serializes a strictly allowlisted usage record and runs defense-in-depth redaction so
 * persistent `usage.jsonl` entries have identical privacy protection to console logs.
 */
export function serializeSafeUsageLine(record) {
  const safe = buildUsageRecord(record);
  const raw = JSON.stringify(safe);
  const redacted = redactText(raw);
  if (redacted !== raw) {
    // Defense-in-depth fallback: strip model field if anything somehow tripped redactText
    return `${JSON.stringify({ ...safe, model: null })}\n`;
  }
  return `${raw}\n`;
}

/**
 * Resolves the opt-in `usage.jsonl` file path with explicit configuration precedence:
 * 1. Disabled when `NODE_TEST_CONTEXT`, `LOG_FILE=0`, or `LLM_USAGE_LOG=0`.
 * 2. Otherwise, if `INTERVIEWLAB_USAGE_LOG_FILE` is non-empty -> `path.resolve(INTERVIEWLAB_USAGE_LOG_FILE)`.
 * 3. Otherwise, if `LLM_USAGE_LOG=1` -> `<INTERVIEWLAB_LOG_DIR || logs>/usage.jsonl`.
 * 4. Otherwise, disabled (`null`).
 */
export function defaultUsageLogPath(env = process.env) {
  if (!env || env.NODE_TEST_CONTEXT || env.LOG_FILE === '0' || env.LLM_USAGE_LOG === '0') return null;
  if (typeof env.INTERVIEWLAB_USAGE_LOG_FILE === 'string' && env.INTERVIEWLAB_USAGE_LOG_FILE.trim()) {
    return path.resolve(env.INTERVIEWLAB_USAGE_LOG_FILE.trim());
  }
  if (env.LLM_USAGE_LOG === '1') {
    const dir = path.resolve(env.INTERVIEWLAB_LOG_DIR || path.join(root, 'logs'));
    return path.join(dir, 'usage.jsonl');
  }
  return null;
}

/**
 * Creates a metadata-only usage logger writing rotated JSONL files (optional) and
 * concise operational summary lines via `log()`.
 */
export function createUsageLogger({
  filePath,
  env = process.env,
  enabled = true,
  logToConsole = true,
  maxBytes = DEFAULT_MAX_BYTES,
  keep = DEFAULT_KEEP,
  maxAgeMs = DEFAULT_MAX_AGE_MS,
  onRecord,
} = {}) {
  const targetFile = !enabled ? null : (filePath !== undefined ? filePath : defaultUsageLogPath(env));
  const dir = targetFile ? path.dirname(targetFile) : null;
  const baseName = targetFile ? path.basename(targetFile) : null;
  let size = 0;
  let initialized = false;
  let writeChain = Promise.resolve();

  function prune() {
    if (!dir || !baseName) return;
    try {
      const escaped = baseName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      const rotatedRe = new RegExp(`^${escaped}\\.\\d+$`);
      const now = Date.now();
      for (const name of fs.readdirSync(dir)) {
        if (!rotatedRe.test(name)) continue;
        const full = path.join(dir, name);
        if (now - fs.statSync(full).mtimeMs > maxAgeMs) fs.rmSync(full, { force: true });
      }
    } catch { /* best effort retention */ }
  }

  function ensureDir() {
    if (initialized || !targetFile || !dir) return;
    initialized = true;
    try {
      fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
      size = fs.existsSync(targetFile) ? fs.statSync(targetFile).size : 0;
      prune();
    } catch { /* best effort */ }
  }

  function rotate() {
    if (!targetFile) return;
    try {
      fs.rmSync(`${targetFile}.${keep}`, { force: true });
      for (let i = keep - 1; i >= 1; i--) {
        if (fs.existsSync(`${targetFile}.${i}`)) fs.renameSync(`${targetFile}.${i}`, `${targetFile}.${i + 1}`);
      }
      if (fs.existsSync(targetFile)) fs.renameSync(targetFile, `${targetFile}.1`);
      size = 0;
    } catch { /* keep appending to current file */ }
  }

  return {
    filePath: targetFile,
    flush() {
      return writeChain;
    },
    record(entry) {
      const rec = buildUsageRecord(entry);
      if (typeof onRecord === 'function') {
        try { onRecord(rec); } catch { /* observers must never break responses */ }
      }
      if (logToConsole) {
        const tokIn = rec.tokens.input ?? '?';
        const tokOut = rec.tokens.output ?? '?';
        const first = rec.latencyMs.firstVisibleTextMs ?? rec.latencyMs.providerFirstTextMs;
        const summary = redactText(
          `id=${rec.requestId} provider=${rec.provider} model=${rec.model || 'unknown'} ` +
          `${rec.mode ? `llmMode=${rec.mode} ` : ''}cat=${rec.category} mode=${rec.streamingMode} ` +
          `status=${rec.status}${rec.errorCategory ? ` err=${rec.errorCategory}` : ''}` +
          `${rec.routingReason ? ` route=${rec.routingReason}` : ''}` +
          `${rec.fallbackReason ? ` fallback=${rec.fallbackReason}` : ''} ` +
          (rec.contextTokens != null ? 'cvTok=' + rec.cvTokens + ' contextTok=' + rec.contextTokens + ' speechToFinalMs=' + (rec.speechToFinalMs ?? '-') + ' ' : '') +
          `firstMs=${first ?? '?'} totalMs=${rec.latencyMs.totalMs ?? '?'} tokens=${tokIn}/${tokOut}` +
          `${rec.estimatedCostUsd !== null ? ` estUsd=${rec.estimatedCostUsd.toFixed(6)}` : ''}`
        );
        log('LlmUsage', summary);
      }
      if (!targetFile) return rec;
      const line = serializeSafeUsageLine(rec);
      writeChain = writeChain.then(async () => {
        ensureDir();
        if (size > maxBytes) rotate();
        size += Buffer.byteLength(line, 'utf8');
        await fs.promises.appendFile(targetFile, line, { encoding: 'utf8', mode: 0o600 });
      }).catch(() => { /* usage persistence is best-effort and never breaks inference */ });
      return rec;
    },
  };
}

export const defaultUsageLogger = createUsageLogger();
