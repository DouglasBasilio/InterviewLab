/**
 * Centralized, fail-closed server-side LLM configuration.
 * - Default mode is strictly `local`.
 * - Real cloud activation stays fail-closed (`CLOUD_RELEASE_AUTHORIZED = false`) until
 *   verified security evidence (`V1-RF-026`) and explicit owner release authorization exist.
 *   No environment variable can declare that security scans passed or override the code gate.
 * - Production destination is locked to exact `https://api.groq.com/openai/v1`.
 *   Loopback mock servers are permitted ONLY through an explicit non-env test option.
 * - Budget limits are explicitly session-scoped estimates and fail closed on invalid values.
 * - API keys are never exposed in public snapshots, HTTP responses, logs, or URLs.
 */
import { MODEL as DEFAULT_OLLAMA_MODEL, CODING_MODEL as DEFAULT_OLLAMA_CODING_MODEL } from './ollama.mjs';
import { safeModelId } from './usage.mjs';

export const LLM_MODES = Object.freeze(['local', 'cloud', 'hybrid']);
export const FALLBACK_POLICIES = Object.freeze(['local', 'none']);

/**
 * Code-level production release authorization gates (F-01 / D7).
 * All three remain `false` in delivered code until V1-RF-026 security verification
 * and explicit owner release authorization are completed.
 */
export const CLOUD_RELEASE_AUTHORIZED = false;
export const SECURITY_EVIDENCE_VERIFIED = false;
export const OWNER_RELEASE_AUTHORIZED = false;

export const SYNTHETIC_VALIDATION_MAX_BUDGET_USD = 1.0;
export const SYNTHETIC_VALIDATION_MAX_REQUESTS = 100;

export function buildSecurityGateState({
  syntheticTestOverride = false,
  privateBeta = false,
  syntheticValidationSession = false,
} = {}) {
  const syntheticOverride = syntheticTestOverride === true;
  const controlledSynthetic = syntheticValidationSession === true;
  const productionReleaseAllowed = Boolean(
    CLOUD_RELEASE_AUTHORIZED &&
    SECURITY_EVIDENCE_VERIFIED &&
    OWNER_RELEASE_AUTHORIZED
  );
  const effectiveAllowed = Boolean(productionReleaseAllowed || privateBeta === true || controlledSynthetic || syntheticOverride);
  const activationScope = productionReleaseAllowed
    ? 'production'
    : controlledSynthetic
    ? 'controlled_synthetic_validation'
    : syntheticOverride
    ? 'synthetic_test_harness'
    : privateBeta === true ? 'private_beta' : 'blocked';
  const missingRequirements = [];
  if (!SECURITY_EVIDENCE_VERIFIED) missingRequirements.push('verified_security_evidence');
  if (!OWNER_RELEASE_AUTHORIZED) missingRequirements.push('owner_release_authorization');
  if (!CLOUD_RELEASE_AUTHORIZED) missingRequirements.push('code_release_gate');
  return Object.freeze({
    codeReleaseAuthorized: CLOUD_RELEASE_AUTHORIZED,
    verifiedSecurityEvidence: SECURITY_EVIDENCE_VERIFIED,
    ownerReleaseAuthorized: OWNER_RELEASE_AUTHORIZED,
    productionReleaseAllowed,
    syntheticTestOverride: syntheticOverride,
    syntheticValidationSession: controlledSynthetic,
    privateBeta: activationScope === 'private_beta',
    activationScope,
    effectiveAllowed,
    hostedScansPending: !SECURITY_EVIDENCE_VERIFIED,
    ownerAuthorizationPending: !OWNER_RELEASE_AUTHORIZED,
    missingRequirements: Object.freeze(missingRequirements),
    blockedReason: effectiveAllowed ? null : 'cloud_release_gate_closed',
    trackedIn: 'V1-RF-026',
  });
}

export const DEFAULT_GROQ_BASE_URL = 'https://api.groq.com/openai/v1';
export const DEFAULT_GROQ_MODEL = 'openai/gpt-oss-20b';
export const GROQ_RECOMMENDED_MODELS = Object.freeze([
  Object.freeze({
    id: 'openai/gpt-oss-20b',
    label: 'GPT-OSS 20B (default — lowest latency)',
    tier: 'production',
    reasoningEffort: 'low',
  }),
  Object.freeze({
    id: 'openai/gpt-oss-120b',
    label: 'GPT-OSS 120B (alternative — higher capacity)',
    tier: 'production',
    reasoningEffort: 'low',
  }),
]);
export const SUPPORTED_GROQ_MODELS = Object.freeze(GROQ_RECOMMENDED_MODELS.map(m => m.id));

const SUPPORTED_GROQ_MODEL_SET = new Set(SUPPORTED_GROQ_MODELS);
const PLACEHOLDER_KEY_RE = /^(?:your[_-]|replace[_-]|placeholder|changeme|example|test-key-here|<[^>]+>)/i;
const ALLOWED_EFFORTS = new Set(['low', 'medium', 'high', 'none']);
const LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost', '::1', '[::1]']);
const STRICT_NUMBER_RE = /^[+-]?(?:\d+(?:\.\d+)?|\.\d+)(?:e[+-]?\d+)?$/i;

export function isSupportedGroqModel(value) {
  return typeof value === 'string' && SUPPORTED_GROQ_MODEL_SET.has(value.trim());
}

function parsePositiveInt(raw, fallback, { min = 1, max = Number.MAX_SAFE_INTEGER } = {}) {
  if (raw === undefined || raw === null || String(raw).trim() === '') return fallback;
  const n = Number(raw);
  if (!Number.isFinite(n) || n < min || n > max) return fallback;
  return Math.trunc(n);
}

/**
 * Parses an optional session budget or request cap with fail-closed validation (F-05).
 * When explicitly configured with any invalid value (0, negative, NaN, Infinity, non-numeric,
 * out-of-range, or fractional integer limit), returns `{ valid: false, value: 0 }` so the
 * tracker fails closed instead of silently reverting to unlimited.
 */
export function parseSessionBudgetLimit(raw, { integer = false, max = 10_000 } = {}) {
  if (raw === undefined || raw === null || String(raw).trim() === '') {
    return { provided: false, valid: true, value: null };
  }
  const s = String(raw).trim();
  if (!STRICT_NUMBER_RE.test(s)) {
    return { provided: true, valid: false, value: 0 };
  }
  const n = Number(s);
  if (!Number.isFinite(n) || n <= 0 || n > max) {
    return { provided: true, valid: false, value: 0 };
  }
  if (integer && !Number.isInteger(n)) {
    return { provided: true, valid: false, value: 0 };
  }
  return { provided: true, valid: true, value: n };
}

/**
 * Validates the Groq API base URL (F-06).
 * - Production (`allowLoopbackMockUrl = false`): allows ONLY exact `https://api.groq.com/openai/v1`
 *   (no alternate hosts, no userinfo, no explicit ports, no query/fragment, no HTTP/IP/loopback).
 * - Synthetic tests (`allowLoopbackMockUrl = true`): additionally allows loopback mock URLs
 *   (`http://127.0.0.1:<port>/...`, `http://localhost:<port>/...`, `http://[::1]:<port>/...`)
 *   without userinfo, query, or fragment.
 */
export function validateGroqBaseUrl(raw, { allowLoopbackMockUrl = false } = {}) {
  if (raw === undefined || raw === null || String(raw).trim() === '') {
    return { url: DEFAULT_GROQ_BASE_URL, valid: true, isLoopbackMock: false, reason: null };
  }
  if (typeof raw !== 'string') {
    return { url: DEFAULT_GROQ_BASE_URL, valid: false, isLoopbackMock: false, reason: 'disallowed_groq_base_url' };
  }
  const trimmed = raw.trim();
  // Reject userinfo, control chars, whitespace, query, fragment, or backslashes before parsing.
  if (!trimmed || /[\s@?#\\]/.test(trimmed)) {
    return { url: DEFAULT_GROQ_BASE_URL, valid: false, isLoopbackMock: false, reason: 'disallowed_groq_base_url' };
  }
  let parsed;
  try {
    parsed = new URL(trimmed);
  } catch {
    return { url: DEFAULT_GROQ_BASE_URL, valid: false, isLoopbackMock: false, reason: 'disallowed_groq_base_url' };
  }
  if (parsed.username || parsed.password || parsed.search || parsed.hash) {
    return { url: DEFAULT_GROQ_BASE_URL, valid: false, isLoopbackMock: false, reason: 'disallowed_groq_base_url' };
  }

  const cleanPath = parsed.pathname.replace(/\/+$/, '');
  const authority = trimmed.replace(/^https?:\/\//i, '').split('/')[0];

  if (
    parsed.protocol === 'https:' &&
    parsed.hostname.toLowerCase() === 'api.groq.com' &&
    parsed.port === '' &&
    !authority.includes(':') &&
    cleanPath === '/openai/v1'
  ) {
    return { url: DEFAULT_GROQ_BASE_URL, valid: true, isLoopbackMock: false, reason: null };
  }

  if (
    allowLoopbackMockUrl === true &&
    parsed.protocol === 'http:' &&
    LOOPBACK_HOSTS.has(parsed.hostname.toLowerCase()) &&
    parsed.port !== ''
  ) {
    const normalized = `${parsed.protocol}//${parsed.host}${cleanPath}`;
    return { url: normalized, valid: true, isLoopbackMock: true, reason: null };
  }

  return { url: DEFAULT_GROQ_BASE_URL, valid: false, isLoopbackMock: false, reason: 'disallowed_groq_base_url' };
}

function isUsableApiKey(raw) {
  if (typeof raw !== 'string') return false;
  const trimmed = raw.trim();
  if (trimmed.length < 12 || /\s/.test(trimmed)) return false;
  if (PLACEHOLDER_KEY_RE.test(trimmed)) return false;
  return true;
}

/**
 * Loads server-side LLM configuration from environment variables with fail-closed defaults.
 *
 * `allowSyntheticTestCloud`, `allowLoopbackMockUrl`, and `syntheticBaseUrl` are strictly
 * programmatic test-harness options and are NEVER read from `process.env`.
 */
export function approvePrivateBeta(env) {
  return env.INTERVIEWLAB_PRIVATE_BETA === 'approve-dedicated-key' &&
    env.INTERVIEWLAB_ZDR === 'confirmed' && Boolean(env.GROQ_API_KEY);
}

export function loadLlmConfig(env = process.env, {
  allowSyntheticTestCloud = false,
  allowLoopbackMockUrl = false,
  syntheticBaseUrl = null,
  betaApproval = false, primaryInterview = false,
  runtimeDataMode = 'generic',
} = {}) {
  const warnings = [];
  const rawMode = typeof env.LLM_MODE === 'string' ? env.LLM_MODE.trim().toLowerCase() : 'local';
  const mode = LLM_MODES.includes(rawMode) ? rawMode : 'local';
  if (env.LLM_MODE && !LLM_MODES.includes(rawMode)) {
    warnings.push('invalid_llm_mode_defaulted_to_local');
  }

  const cloudEnabled = env.LLM_CLOUD_ENABLED === '1' || String(env.LLM_CLOUD_ENABLED || '').toLowerCase() === 'true';
  const rawApiKey = typeof env.GROQ_API_KEY === 'string' ? env.GROQ_API_KEY.trim() : '';
  const hasValidKey = isUsableApiKey(rawApiKey);

  // Production env `GROQ_BASE_URL` can never authorize a loopback or third-party host.
  // Isolated synthetic test harnesses pass `syntheticBaseUrl` + `allowLoopbackMockUrl: true`.
  const hasExplicitEnvBaseUrl = typeof env.GROQ_BASE_URL === 'string' && env.GROQ_BASE_URL.trim() !== '';
  let baseUrlCheck;
  if (allowLoopbackMockUrl === true && typeof syntheticBaseUrl === 'string' && syntheticBaseUrl.trim()) {
    baseUrlCheck = validateGroqBaseUrl(syntheticBaseUrl, { allowLoopbackMockUrl: true });
    if (hasExplicitEnvBaseUrl) {
      const envCheck = validateGroqBaseUrl(env.GROQ_BASE_URL, { allowLoopbackMockUrl: false });
      if (!envCheck.valid) {
        baseUrlCheck = envCheck;
        warnings.push('invalid_groq_base_url_rejected');
      }
    }
  } else {
    baseUrlCheck = validateGroqBaseUrl(env.GROQ_BASE_URL, { allowLoopbackMockUrl: false });
    if (hasExplicitEnvBaseUrl && !baseUrlCheck.valid) {
      warnings.push('invalid_groq_base_url_rejected');
    }
  }

  const rawGroqModel = typeof env.GROQ_MODEL === 'string' && env.GROQ_MODEL.trim() ? env.GROQ_MODEL.trim() : DEFAULT_GROQ_MODEL;
  const safeGroqModel = safeModelId(rawGroqModel);
  const groqModel = safeGroqModel && isSupportedGroqModel(safeGroqModel) ? safeGroqModel : DEFAULT_GROQ_MODEL;
  if (env.GROQ_MODEL && (!safeGroqModel || !isSupportedGroqModel(safeGroqModel))) {
    warnings.push('unsupported_groq_model_defaulted');
  }

  const rawGroqCodingModel = typeof env.GROQ_CODING_MODEL === 'string' && env.GROQ_CODING_MODEL.trim()
    ? env.GROQ_CODING_MODEL.trim()
    : groqModel;
  const safeGroqCodingModel = safeModelId(rawGroqCodingModel);
  const groqCodingModel = safeGroqCodingModel && isSupportedGroqModel(safeGroqCodingModel) ? safeGroqCodingModel : groqModel;
  if (env.GROQ_CODING_MODEL && (!safeGroqCodingModel || !isSupportedGroqModel(safeGroqCodingModel))) {
    warnings.push('unsupported_groq_coding_model_defaulted');
  }

  const rawEffort = typeof env.GROQ_REASONING_EFFORT === 'string' ? env.GROQ_REASONING_EFFORT.trim().toLowerCase() : 'low';
  const groqReasoningEffort = ALLOWED_EFFORTS.has(rawEffort) ? rawEffort : 'low';

  const rawFallback = typeof env.LLM_FALLBACK_POLICY === 'string' ? env.LLM_FALLBACK_POLICY.trim().toLowerCase() : 'local';
  const fallbackPolicy = FALLBACK_POLICIES.includes(rawFallback) ? rawFallback : 'local';
  if (env.LLM_FALLBACK_POLICY && !FALLBACK_POLICIES.includes(rawFallback)) {
    warnings.push('invalid_fallback_policy_defaulted_to_local');
  }

  const groqFirstEventTimeoutMs = parsePositiveInt(env.GROQ_FIRST_EVENT_TIMEOUT_MS, 6_000, { min: 500, max: 30_000 });
  const groqTimeoutMs = parsePositiveInt(env.GROQ_TIMEOUT_MS, 20_000, { min: 1_000, max: 60_000 });
  const groqMaxOutputTokens = parsePositiveInt(env.GROQ_MAX_OUTPUT_TOKENS, 1_500, { min: 64, max: 4_096 });
  const circuitFailureThreshold = parsePositiveInt(env.LLM_CIRCUIT_FAILURE_THRESHOLD, 3, { min: 1, max: 20 });
  const circuitCooldownMs = parsePositiveInt(env.LLM_CIRCUIT_COOLDOWN_MS, 60_000, { min: 1_000, max: 600_000 });

  // F-05: Explicit session-scoped estimated budget with explicit migration from legacy env names.
  // Only the explicitly authorized primary launcher opts out of inherited caps.
  if (primaryInterview && betaApproval && env.INTERVIEWLAB_UNCAPPED_PRIMARY === '1') {
    env = { ...env };
    for (const key of ['LLM_CLOUD_SESSION_BUDGET_USD', 'LLM_CLOUD_MONTHLY_BUDGET_USD',
      'LLM_BUDGET_USD', 'LLM_CLOUD_SESSION_MAX_REQUESTS', 'LLM_CLOUD_MAX_REQUESTS',
      'INTERVIEWLAB_GROQ_RPM', 'INTERVIEWLAB_GROQ_TPM']) delete env[key];
  }
  let rawUsdBudget = env.LLM_CLOUD_SESSION_BUDGET_USD;
  if (rawUsdBudget === undefined || String(rawUsdBudget).trim() === '') {
    if (env.LLM_CLOUD_MONTHLY_BUDGET_USD !== undefined && String(env.LLM_CLOUD_MONTHLY_BUDGET_USD).trim() !== '') {
      rawUsdBudget = env.LLM_CLOUD_MONTHLY_BUDGET_USD;
      warnings.push('deprecated_monthly_budget_env_migrated_to_session');
    } else if (env.LLM_BUDGET_USD !== undefined && String(env.LLM_BUDGET_USD).trim() !== '') {
      rawUsdBudget = env.LLM_BUDGET_USD;
      warnings.push('deprecated_llm_budget_env_migrated_to_session');
    }
  }
  const usdBudgetCheck = parseSessionBudgetLimit(rawUsdBudget, { integer: false, max: 10_000 });
  if (!usdBudgetCheck.valid) {
    warnings.push('invalid_session_budget_usd_fail_closed');
  }

  let rawMaxReqs = env.LLM_CLOUD_SESSION_MAX_REQUESTS;
  if (rawMaxReqs === undefined || String(rawMaxReqs).trim() === '') {
    if (env.LLM_CLOUD_MAX_REQUESTS !== undefined && String(env.LLM_CLOUD_MAX_REQUESTS).trim() !== '') {
      rawMaxReqs = env.LLM_CLOUD_MAX_REQUESTS;
      warnings.push('deprecated_max_requests_env_migrated_to_session');
    }
  }
  const maxReqCheck = parseSessionBudgetLimit(rawMaxReqs, { integer: true, max: 1_000_000 });
  if (!maxReqCheck.valid) {
    warnings.push('invalid_session_max_requests_fail_closed');
  }

  const rpm = parseSessionBudgetLimit(env.INTERVIEWLAB_GROQ_RPM, { integer: true, max: 1_000_000 });
  const tpm = parseSessionBudgetLimit(env.INTERVIEWLAB_GROQ_TPM, { integer: true, max: Number.MAX_SAFE_INTEGER });
  const budgetConfigInvalid = !usdBudgetCheck.valid || !maxReqCheck.valid || (primaryInterview && (!rpm.valid || !tpm.valid));

  const ollamaModel = safeModelId(env.OLLAMA_MODEL) || DEFAULT_OLLAMA_MODEL;
  const ollamaCodingModel = safeModelId(env.OLLAMA_CODING_MODEL) || DEFAULT_OLLAMA_CODING_MODEL;

  // Narrowly scoped, fail-closed controlled synthetic-validation session mechanism (PR-17C Section 3).
  // Strictly separate from permanent production release authorization (which stays closed via
  // CLOUD_RELEASE_AUTHORIZED = false / OWNER_RELEASE_AUTHORIZED = false).
  // Requires ALL of: explicit generic data mode (no private dataset dir), non-local mode,
  // server cloud enablement, valid API key, valid destination, and explicit bounded session budget + request cap.
  const syntheticValidationRequested = env.LLM_CONTROLLED_SYNTHETIC_VALIDATION === '1';
  const envDataMode = typeof env.INTERVIEWLAB_DATA_MODE === 'string' ? env.INTERVIEWLAB_DATA_MODE.trim().toLowerCase() : '';
  const hasPrivateDataDir = typeof env.INTERVIEWLAB_DATA_DIR === 'string' && env.INTERVIEWLAB_DATA_DIR.trim() !== '';
  const syntheticBudgetWithinCap = Boolean(
    usdBudgetCheck.provided &&
    usdBudgetCheck.valid &&
    usdBudgetCheck.value <= SYNTHETIC_VALIDATION_MAX_BUDGET_USD &&
    maxReqCheck.provided &&
    maxReqCheck.valid &&
    maxReqCheck.value <= SYNTHETIC_VALIDATION_MAX_REQUESTS
  );
  const syntheticValidationSession = Boolean(
    !betaApproval && syntheticValidationRequested &&
    envDataMode === 'generic' &&
    runtimeDataMode === 'generic' &&
    !hasPrivateDataDir &&
    cloudEnabled &&
    mode !== 'local' &&
    hasValidKey &&
    baseUrlCheck.valid &&
    !budgetConfigInvalid &&
    syntheticBudgetWithinCap
  );
  if (syntheticValidationRequested && !syntheticValidationSession) {
    warnings.push('controlled_synthetic_validation_requirements_unmet_fail_closed');
  }

  // F-01 / D7: Runtime authorization gate accurately separating permanent production release,
  // controlled synthetic validation session, synthetic test override, and user consent.
  const securityGate = buildSecurityGateState({
    syntheticTestOverride: allowSyntheticTestCloud === true,
    syntheticValidationSession,
    privateBeta: betaApproval === true && !syntheticValidationRequested && !allowSyntheticTestCloud &&
      !allowLoopbackMockUrl && mode === 'hybrid' && cloudEnabled && hasValidKey &&
      /^gsk_[A-Za-z0-9_-]{32,}$/.test(rawApiKey) && baseUrlCheck.valid &&
      fallbackPolicy === 'local' && !warnings.length && !budgetConfigInvalid &&
      (primaryInterview || (usdBudgetCheck.provided && usdBudgetCheck.value <= 0.05 &&
      maxReqCheck.provided && maxReqCheck.value <= 50)),
  });

  return {
    mode,
    cloudEnabled,
    cloudConfigured: hasValidKey && baseUrlCheck.valid,
    fallbackPolicy,
    ollamaModel,
    ollamaCodingModel,
    groqApiKey: hasValidKey ? rawApiKey : null,
    groqBaseUrl: baseUrlCheck.url,
    groqBaseUrlValid: baseUrlCheck.valid,
    allowLoopbackMockUrl: allowLoopbackMockUrl === true && baseUrlCheck.isLoopbackMock,
    groqModel,
    groqCodingModel,
    groqReasoningEffort,
    interviewRpm: rpm.value, interviewTpm: tpm.value,
    groqFirstEventTimeoutMs: primaryInterview ? parsePositiveInt(env.GROQ_FIRST_EVENT_TIMEOUT_MS, 1600, { min: 500, max: 5000 }) : securityGate.privateBeta ? 1200 : groqFirstEventTimeoutMs,
    groqTimeoutMs: primaryInterview ? parsePositiveInt(env.GROQ_TIMEOUT_MS, 4500, { min: 1000, max: 10000 }) : securityGate.privateBeta ? 3000 : groqTimeoutMs,
    groqMaxOutputTokens: securityGate.privateBeta ? 512 : groqMaxOutputTokens,
    circuitFailureThreshold,
    circuitCooldownMs: primaryInterview ? parsePositiveInt(env.LLM_CIRCUIT_COOLDOWN_MS, 8000, { min: 1000, max: 600000 }) : circuitCooldownMs,
    budgetScope: 'session',
    sessionBudgetUsd: usdBudgetCheck.value,
    sessionMaxRequests: maxReqCheck.value,
    budgetConfigInvalid,
    securityGate,
    warnings,
  };
}

/**
 * Returns a strictly sanitized public configuration snapshot safe for `/api/health` and `/api/llm/config`.
 * Guaranteed never to include API keys, credentials, or file paths.
 */
export function sanitizePublicLlmConfig(config, {
  consent = { active: false, updatedAt: null },
  budget = null,
  circuit = null,
} = {}) {
  const securityGate = config?.securityGate || buildSecurityGateState({ syntheticTestOverride: false });
  const effectiveCloudActive = Boolean(
    securityGate.effectiveAllowed &&
    config?.mode !== 'local' &&
    config?.cloudEnabled &&
    config?.cloudConfigured &&
    consent?.active &&
    !config?.budgetConfigInvalid
  );

  return {
    mode: config?.mode || 'local',
    credentialConfigured: Boolean(config?.groqApiKey),
    supportedModes: securityGate.privateBeta ? ['local', 'hybrid'] : LLM_MODES,
    cloudEnabled: Boolean(config?.cloudEnabled),
    cloudConfigured: Boolean(config?.cloudConfigured),
    cloudConsent: Boolean(consent?.active),
    cloudConsentUpdatedAt: consent?.updatedAt || null,
    effectiveCloudActive,
    securityGate,
    fallbackPolicy: config?.fallbackPolicy || 'local',
    local: {
      provider: 'ollama',
      model: config?.ollamaModel || DEFAULT_OLLAMA_MODEL,
      codingModel: config?.ollamaCodingModel || DEFAULT_OLLAMA_CODING_MODEL,
    },
    cloud: {
      provider: 'groq',
      model: config?.groqModel || DEFAULT_GROQ_MODEL,
      codingModel: config?.groqCodingModel || config?.groqModel || DEFAULT_GROQ_MODEL,
      supportedModels: SUPPORTED_GROQ_MODELS,
      recommendedModels: GROQ_RECOMMENDED_MODELS,
      firstEventTimeoutMs: config?.groqFirstEventTimeoutMs ?? 6_000,
      timeoutMs: config?.groqTimeoutMs ?? 20_000,
      maxOutputTokens: config?.groqMaxOutputTokens ?? 1_500,
    },
    budget: budget || null,
    budgetConfigInvalid: Boolean(config?.budgetConfigInvalid),
    circuit: circuit || null,
    warnings: Array.isArray(config?.warnings) ? [...config.warnings] : [],
  };
}
