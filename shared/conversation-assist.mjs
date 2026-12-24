/**
 * V1-RF-030 — Conversation Assist (Key Phrases).
 * Pure, deterministic, local-only selector for optional English conversational bridging phrases
 * shown while a substantive response is pending.
 *
 * Guarantees:
 * - Zero LLM calls, zero network I/O, sub-millisecond execution.
 * - Never invents candidate facts, employers, metrics, projects, or years of experience.
 * - Suppresses phrases on trivial audio/social checks where a thinking bridge would sound unnatural.
 * - Deterministically varies selection across consecutive turns to avoid repetitive phrasing.
 */

export const CONVERSATION_ASSIST_STORAGE_KEY = 'interviewLab.conversationAssist';

const TRIVIAL_CHECK_RE = /^(?:can you hear me|do you hear me|can you see my screen|how are you(?: doing| today)?|how(?:'s| is) it going|are you ready|testing one two|hello|hi there)[?.!,\s]*$/i;

const EXAMPLE_BEHAVIORAL_RE = /\b(?:tell me about a time|give (?:me )?an? example|share an? example|walk me through a (?:time|case|situation|project)|describe a (?:situation|challenge|conflict|mistake|problem|time)|when did you have to|proud(?:est)? of|difficult (?:bug|stakeholder|decision|incident)|disagreed|failed|failure|overcame)\b/i;

const TRADEOFF_COMPARE_RE = /\b(?:difference between|compare|versus|\bvs\.?\b|trade-?offs?|when would you (?:use|choose|prefer)|pros and cons|advantages and disadvantages|choose between|monolith or microservices|sql or nosql|rest or grpc)\b/i;

const ARCHITECTURE_SYSTEM_RE = /\b(?:how would you (?:design|architect|prevent|handle|scale|ensure|guarantee|build|structure|migrate)|how do you (?:prevent|handle|optimize|diagnose|troubleshoot|ensure|secure|test|manage)|architecture|idempoten|eventual consistency|distributed|high availability|outbox|backpressure|concurrency|deadlock)\b/i;

const CODING_PROMPT_RE = /\b(?:implement|write a (?:function|method|query|class|program|algorithm)|time complexity|space complexity|big-?o|refactor this|solve this|edge cases)\b/i;

const PHRASE_BANKS = Object.freeze({
  example: Object.freeze([
    'Let me think of a relevant example.',
    "That's a great question — let me recall a concrete situation.",
    'Let me pick a clear example to walk through.',
  ]),
  tradeoff: Object.freeze([
    'It depends on the context and requirements.',
    'There are a few important aspects to consider.',
    'There are a couple of key trade-offs to weigh here.',
  ]),
  architecture: Object.freeze([
    'There are a few important aspects to consider.',
    "That's a great question.",
    'It depends on the context and requirements.',
  ]),
  coding: Object.freeze([
    'Let me think through the approach and edge cases for a second.',
    'There are a few important aspects to consider before coding.',
    'Let me think about that for a second.',
  ]),
  general: Object.freeze([
    "That's a great question.",
    'Let me think about that for a second.',
    'There are a few important aspects to consider.',
  ]),
});

function stableHash(input) {
  const str = String(input || '');
  let hash = 2166136261;
  for (let i = 0; i < str.length; i++) {
    hash ^= str.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return hash >>> 0;
}

export function isConversationAssistEnabled(storage = typeof localStorage !== 'undefined' ? localStorage : null) {
  if (!storage || typeof storage.getItem !== 'function') return true;
  try {
    const raw = storage.getItem(CONVERSATION_ASSIST_STORAGE_KEY);
    if (raw === null || raw === undefined || raw === '') return true;
    return raw !== 'false' && raw !== '0';
  } catch {
    return true;
  }
}

export function setConversationAssistEnabled(enabled, storage = typeof localStorage !== 'undefined' ? localStorage : null) {
  const normalized = Boolean(enabled);
  if (storage && typeof storage.setItem === 'function') {
    try {
      storage.setItem(CONVERSATION_ASSIST_STORAGE_KEY, String(normalized));
    } catch { /* ignore quota/privacy errors */ }
  }
  return normalized;
}

/**
 * Classifies a question into a deterministic Conversation Assist category without any model or network call.
 */
export function classifyBridgeCategory(question, { mode = 'interview' } = {}) {
  const trimmed = String(question || '').trim();
  if (!trimmed || trimmed.length < 4) return null;
  if (mode === 'meeting') return null;
  if (TRIVIAL_CHECK_RE.test(trimmed)) return null;
  if (mode === 'coding' || CODING_PROMPT_RE.test(trimmed)) return 'coding';
  if (EXAMPLE_BEHAVIORAL_RE.test(trimmed)) return 'example';
  if (TRADEOFF_COMPARE_RE.test(trimmed)) return 'tradeoff';
  if (ARCHITECTURE_SYSTEM_RE.test(trimmed)) return 'architecture';
  return 'general';
}

/**
 * Selects a contextually appropriate English bridging phrase.
 * Returns `{ phrase, category, label }` or `null` when disabled or not applicable.
 */
export function selectConversationBridge(question, {
  enabled = true,
  mode = 'interview',
  previousPhrase = '',
  turnIndex = 0,
} = {}) {
  if (!enabled) return null;
  const category = classifyBridgeCategory(question, { mode });
  if (!category) return null;

  const bank = PHRASE_BANKS[category] || PHRASE_BANKS.general;
  const baseIdx = (stableHash(question.toLowerCase()) + Math.max(0, Number(turnIndex) || 0)) % bank.length;
  let phrase = bank[baseIdx];
  if (phrase === previousPhrase && bank.length > 1) {
    phrase = bank[(baseIdx + 1) % bank.length];
  }

  return Object.freeze({
    phrase,
    category,
    label: 'Key phrase · optional opener while response loads',
  });
}
