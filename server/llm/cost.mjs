/**
 * Documented, configurable session-scoped LLM cost estimation and conservative concurrent budget reservation (F-05).
 *
 * - Explicitly session-scoped (in-memory only; resets on server restart).
 * - Clearly distinguishes estimated token cost from actual provider billing invoices.
 * - Never fabricates missing token counts (unavailable usage or pricing stays `null` / `'unknown'`).
 * - Fails CLOSED on invalid budget configuration (`configInvalid`, `<= 0`, non-numeric, fractional request caps).
 * - Uses conservative UTF-8 byte-based input token estimation safe for CJK and multilingual text.
 * - Accounts for reasoning tokens and retains conservative charges/counts on aborted or failed dispatched requests.
 */

export const GROQ_PRICING_SOURCE = 'https://console.groq.com/docs/models';
export const GROQ_PRICING_VERIFIED_DATE = '2026-12-14';

/**
 * Official Groq API list prices (USD per 1M tokens) verified against
 * groq.com/pricing and console.groq.com/docs/models on 2026-12-14.
 * Cached input pricing reflects Groq automatic prompt caching discount.
 */
export const DEFAULT_GROQ_PRICING = Object.freeze({
  'openai/gpt-oss-120b': Object.freeze({
    inputPer1M: 0.33,
    cachedInputPer1M: 0.17,
    outputPer1M: 0.71,
    source: GROQ_PRICING_SOURCE,
    verifiedDate: GROQ_PRICING_VERIFIED_DATE,
  }),
  'openai/gpt-oss-20b': Object.freeze({
    inputPer1M: 0.17,
    cachedInputPer1M: 0.09,
    outputPer1M: 0.36,
    source: GROQ_PRICING_SOURCE,
    verifiedDate: GROQ_PRICING_VERIFIED_DATE,
  }),
});

/**
 * Estimates USD cost for one completed request from normalized token usage.
 * Unavailable usage or unpriced models return `{ estimatedCostUsd: null, costBasis: 'unknown' }`.
 * Handles reasoning tokens conservatively so they are never undercounted.
 */
export function estimateRequestCost({
  provider,
  model,
  usage,
  pricing = DEFAULT_GROQ_PRICING,
} = {}) {
  if (provider === 'ollama' || provider === 'stub-local') {
    return {
      estimatedCostUsd: 0,
      costBasis: 'estimated',
      pricingSource: 'local',
      pricingDate: null,
    };
  }
  const table = pricing || DEFAULT_GROQ_PRICING;
  const price = typeof model === 'string' && Object.hasOwn(table, model) ? table[model] : null;
  if (!price) {
    return { estimatedCostUsd: null, costBasis: 'unknown', pricingSource: null, pricingDate: null };
  }
  const input = usage?.inputTokens;
  const output = usage?.outputTokens;
  if (!Number.isFinite(input) || !Number.isFinite(output) || input < 0 || output < 0) {
    return { estimatedCostUsd: null, costBasis: 'unknown', pricingSource: price.source || null, pricingDate: price.verifiedDate || null };
  }
  const cached = Number.isFinite(usage?.cachedTokens) && usage.cachedTokens > 0
    ? Math.min(usage.cachedTokens, input)
    : 0;
  const reasoning = Number.isFinite(usage?.reasoningTokens) && usage.reasoningTokens > 0
    ? usage.reasoningTokens
    : 0;
  // OpenAI/Groq `completion_tokens` generally includes `reasoning_tokens`; taking max ensures
  // reasoning tokens are never undercounted if a provider reports them separately.
  const effectiveOutput = Math.max(output, reasoning);
  const uncachedInput = Math.max(0, input - cached);
  const usd = (
    (uncachedInput * price.inputPer1M) +
    (cached * (price.cachedInputPer1M ?? price.inputPer1M)) +
    (effectiveOutput * price.outputPer1M)
  ) / 1e6;

  return {
    estimatedCostUsd: Number(usd.toFixed(8)),
    costBasis: 'estimated',
    pricingSource: price.source || GROQ_PRICING_SOURCE,
    pricingDate: price.verifiedDate || GROQ_PRICING_VERIFIED_DATE,
  };
}

/**
 * Conservative worst-case cost upper bound used for pre-flight budget reservation
 * before an external request is dispatched (assumes 0% prompt cache discount, UTF-8 byte-based
 * input token bound safe for CJK/multilingual scripts, and full maxOutputTokens).
 */
export function estimateWorstCaseCostUsd({
  model,
  messages = [],
  maxOutputTokens = 1_500,
  pricing = DEFAULT_GROQ_PRICING,
} = {}) {
  const table = pricing || DEFAULT_GROQ_PRICING;
  const price = typeof model === 'string' && Object.hasOwn(table, model) ? table[model] : null;
  if (!price) return null;
  const msgList = Array.isArray(messages) ? messages : [];
  const totalUtf8Bytes = msgList.reduce((sum, m) => sum + Buffer.byteLength(String(m?.content || ''), 'utf8'), 0);
  // UTF-8 byte count / 2 safely overestimates English (~4 bytes/token -> 2x margin) AND
  // CJK/multilingual (3 bytes/char -> 1.5 tokens/char) instead of underestimating via chars / 3.
  const framingOverhead = msgList.length * 8;
  const estInputTokens = Math.max(32, Math.ceil(totalUtf8Bytes / 2) + framingOverhead);
  const estOutputTokens = Math.max(64, Number.isFinite(maxOutputTokens) && maxOutputTokens > 0 ? Math.trunc(maxOutputTokens) : 1_500);
  const usd = ((estInputTokens * price.inputPer1M) + (estOutputTokens * price.outputPer1M)) / 1e6;
  return Number(usd.toFixed(8));
}

/**
 * In-memory session-scoped estimated budget & request tracker with atomic concurrent reservation.
 * Resets on server restart; fails closed on invalid or zero limits; retains conservative charges
 * for dispatched cloud calls that abort, fail, or omit usage metadata.
 */
export function createBudgetTracker({
  maxUsd = null,
  maxRequests = null,
  configInvalid = false,
  pricing = DEFAULT_GROQ_PRICING,
} = {}) {
  const usdExplicit = maxUsd !== null && maxUsd !== undefined;
  const reqExplicit = maxRequests !== null && maxRequests !== undefined;

  const usdValid = !usdExplicit || (typeof maxUsd === 'number' && Number.isFinite(maxUsd) && maxUsd > 0 && maxUsd <= 10_000);
  const reqValid = !reqExplicit || (typeof maxRequests === 'number' && Number.isFinite(maxRequests) && Number.isInteger(maxRequests) && maxRequests > 0 && maxRequests <= 1_000_000);

  const failClosed = Boolean(configInvalid || !usdValid || !reqValid);
  const failClosedDetail = configInvalid
    ? 'invalid_budget_config'
    : (!usdValid ? 'invalid_session_budget_usd' : (!reqValid ? 'invalid_session_max_requests' : null));

  const usdCap = !failClosed && usdExplicit ? maxUsd : (failClosed && usdExplicit ? 0 : null);
  const reqCap = !failClosed && reqExplicit ? maxRequests : (failClosed && reqExplicit ? 0 : null);

  let spentUsd = 0;
  let reservedUsd = 0;
  let conservativeRetainedUsd = 0;
  let completedRequests = 0;
  let failedOrAbortedRequests = 0;
  let inFlightRequests = 0;
  let unknownCostRequests = 0;

  return {
    /**
     * Attempts to reserve session budget for one cloud request before external dispatch.
     * Returns `{ allowed: true, release(outcome) }` or `{ allowed: false, reason, detail }`.
     */
    reserve({ provider, model, messages = [], maxOutputTokens = 1_500 } = {}) {
      if (provider !== 'groq' && provider !== 'stub-cloud') {
        return { allowed: true, reservedAmountUsd: 0, release() {} };
      }
      if (failClosed) {
        return { allowed: false, reason: 'budget_exceeded', detail: failClosedDetail || 'invalid_budget_config' };
      }
      if (reqCap !== null && (completedRequests + inFlightRequests) >= reqCap) {
        return { allowed: false, reason: 'budget_exceeded', detail: 'max_requests_reached' };
      }

      const worstCase = estimateWorstCaseCostUsd({ model, messages, maxOutputTokens, pricing });
      let reserveAmount = 0;
      if (usdCap !== null) {
        if (worstCase === null) {
          // Conservative fail-closed: cannot evaluate configured USD limit for unpriced model.
          return { allowed: false, reason: 'budget_exceeded', detail: 'unknown_model_pricing' };
        }
        if ((spentUsd + reservedUsd + worstCase) > usdCap) {
          return { allowed: false, reason: 'budget_exceeded', detail: 'usd_budget_limit_reached' };
        }
        reserveAmount = worstCase;
      } else if (worstCase !== null) {
        // Track conservative reservation estimate for visibility/retention even when only request cap is set.
        reserveAmount = worstCase;
      }

      reservedUsd = Number((reservedUsd + reserveAmount).toFixed(8));
      inFlightRequests++;
      let released = false;

      return {
        allowed: true,
        reservedAmountUsd: reserveAmount,
        release({ usage = null, succeeded = false, providerAttempted = false } = {}) {
          if (released) return;
          released = true;
          inFlightRequests = Math.max(0, inFlightRequests - 1);
          reservedUsd = Number(Math.max(0, reservedUsd - reserveAmount).toFixed(8));

          if (!succeeded && !providerAttempted) {
            // Cancelled before any external request was dispatched: release cleanly.
            return;
          }

          // Any dispatched request (completed, failed, or aborted mid-stream) counts against
          // the session request cap and retains actual or conservative estimated spend.
          completedRequests++;
          if (!succeeded) failedOrAbortedRequests++;

          const est = succeeded ? estimateRequestCost({ provider, model, usage, pricing }) : { estimatedCostUsd: null };
          if (est.estimatedCostUsd !== null) {
            spentUsd = Number((spentUsd + est.estimatedCostUsd).toFixed(8));
          } else {
            unknownCostRequests++;
            if (reserveAmount > 0) {
              spentUsd = Number((spentUsd + reserveAmount).toFixed(8));
              conservativeRetainedUsd = Number((conservativeRetainedUsd + reserveAmount).toFixed(8));
            }
          }
        },
      };
    },

    snapshot() {
      return {
        scope: 'session',
        resetsOnRestart: true,
        basis: 'estimated',
        configInvalid: failClosed,
        disclaimer: 'Session-scoped estimate from provider list prices and reported/conservative tokens; resets on server restart and is not an actual billed invoice.',
        pricingSource: GROQ_PRICING_SOURCE,
        pricingDate: GROQ_PRICING_VERIFIED_DATE,
        spentUsd: Number(spentUsd.toFixed(6)),
        reservedUsd: Number(reservedUsd.toFixed(6)),
        conservativeRetainedUsd: Number(conservativeRetainedUsd.toFixed(6)),
        maxUsd: usdCap,
        completedRequests,
        failedOrAbortedRequests,
        inFlightRequests,
        maxRequests: reqCap,
        unknownCostRequests,
      };
    },
  };
}
