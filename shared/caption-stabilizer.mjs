/**
 * Splits a live caption into STABLE words (shown normally) and PROVISIONAL words (shown dimmed).
 *
 * Policy = LocalAgreement-2 over normalized words: a word becomes stable once the same normalized word
 * sits at the same position in two consecutive partials. Stability shrinks only if a later partial
 * contradicts an already-promoted word (counted in `revisions` for flicker metrics).
 *
 * Pure and DOM-free. Nothing here ever triggers answer generation: only `final()` returns finalized text.
 */
const normalize = word => word.toLowerCase().replace(/[^\p{L}\p{N}'#+.]/gu, '').replace(/\.+$/, '');

export class CaptionStabilizer {
  #prev = [];
  #stableCount = 0;
  revisions = 0;

  /** Feed the latest partial for the current line. Returns { stable, provisional } strings. */
  push(text) {
    const words = String(text || '').trim().split(/\s+/).filter(Boolean);
    const cur = words.map(normalize);
    let lcp = 0;
    while (lcp < Math.min(this.#prev.length, cur.length) && this.#prev[lcp] === cur[lcp]) lcp++;
    if (this.#stableCount > cur.length || this.#stableCount > lcp) {
      if (this.#stableCount > lcp) this.revisions++;
      this.#stableCount = lcp;
    } else {
      this.#stableCount = Math.max(this.#stableCount, lcp);
    }
    this.#prev = cur;
    return {
      stable: words.slice(0, this.#stableCount).join(' '),
      provisional: words.slice(this.#stableCount).join(' '),
    };
  }

  /** The engine finalized the line: everything becomes stable and state resets for the next line. */
  final(text) {
    this.#prev = [];
    this.#stableCount = 0;
    return { stable: String(text || '').trim(), provisional: '' };
  }

  reset() {
    this.#prev = [];
    this.#stableCount = 0;
    this.revisions = 0;
  }
}
