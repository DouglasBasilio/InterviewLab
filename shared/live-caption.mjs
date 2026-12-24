import { CaptionStabilizer } from './caption-stabilizer.mjs';

const defaultRaf = fn => (typeof globalThis.requestAnimationFrame === 'function'
  ? globalThis.requestAnimationFrame(fn)
  : globalThis.setTimeout(fn, 16));
const defaultCancelRaf = id => (typeof globalThis.cancelAnimationFrame === 'function'
  ? globalThis.cancelAnimationFrame(id)
  : globalThis.clearTimeout(id));

/**
 * Coalesced DOM renderer for live provisional captions and in-place finalization.
 * - Updates at most once per animation frame.
 * - Keeps stable text separate from revisable provisional text.
 * - Replaces the active provisional node in-place on `final` (zero duplicate lines).
 * - Never appends provisional text to transcript history or triggers answer routing.
 */
export class LiveCaptionView {
  #container;
  #stabilizer;
  #raf;
  #cancelRaf;
  #live = null;
  #pending = null;
  #rafId = 0;
  domWrites = 0;

  constructor({ container, stabilizer = new CaptionStabilizer(), scheduleFrame = defaultRaf, cancelFrame = defaultCancelRaf } = {}) {
    this.#container = container;
    this.#stabilizer = stabilizer;
    this.#raf = scheduleFrame === globalThis.requestAnimationFrame ? defaultRaf : fn => scheduleFrame(fn);
    this.#cancelRaf = cancelFrame === globalThis.cancelAnimationFrame ? defaultCancelRaf : id => cancelFrame(id);
  }

  get stabilizer() { return this.#stabilizer; }
  get hasLive() { return Boolean(this.#live); }

  #removeEmptyPlaceholder() {
    const empty = this.#container?.querySelector?.('.empty');
    if (empty) empty.remove();
  }

  #ensureLive(source, atLabel) {
    if (this.#live) return this.#live;
    this.#removeEmptyPlaceholder();
    const doc = this.#container.ownerDocument || globalThis.document;
    const line = doc.createElement('div');
    line.className = 'line live';
    line.dataset.captionState = 'provisional';
    const time = doc.createElement('time');
    time.textContent = `${atLabel} · ${source === 'candidate' ? 'Meu microfone' : 'Áudio da aba'} · Ao vivo`;
    const body = doc.createElement('span');
    body.className = 'caption-body';
    const stableEl = doc.createElement('span');
    stableEl.className = 'caption-stable';
    const stableNode = doc.createTextNode('');
    stableEl.append(stableNode);
    const provEl = doc.createElement('span');
    provEl.className = 'caption-provisional';
    const provNode = doc.createTextNode('');
    provEl.append(provNode);
    body.append(stableEl, provEl);
    line.append(time, body);
    this.#container.append(line);
    this.#live = { line, time, body, stableNode, provNode, lastStable: '', lastProv: '', source, atLabel };
    return this.#live;
  }

  #paint() {
    this.#rafId = 0;
    const view = this.#pending;
    if (!view || !this.#container) return;
    this.#pending = null;
    const live = this.#ensureLive(view.source, view.atLabel);
    const nextStable = view.stable ? (view.provisional ? `${view.stable} ` : view.stable) : '';
    if (nextStable !== live.lastStable) {
      live.stableNode.nodeValue = nextStable;
      live.lastStable = nextStable;
      this.domWrites++;
    }
    if (view.provisional !== live.lastProv) {
      live.provNode.nodeValue = view.provisional;
      live.lastProv = view.provisional;
      this.domWrites++;
    }
    this.#container.scrollTop = this.#container.scrollHeight;
  }

  /** Schedule a coalesced provisional update (at most once per animation frame). */
  updatePartial(text, { source = 'interviewer', atLabel = new Date().toLocaleTimeString('pt-BR') } = {}) {
    if (!this.#container) return null;
    const trimmed = String(text || '').trim();
    if (!trimmed) return null;
    const view = this.#stabilizer.push(trimmed);
    this.#pending = { ...view, source, atLabel };
    if (!this.#rafId) this.#rafId = this.#raf(() => this.#paint());
    return view;
  }

  /** Replace the live provisional node in-place with the finalized caption (no duplicate line). */
  commitFinal(text, { source = 'interviewer', atLabel = new Date().toLocaleTimeString('pt-BR'), onClick } = {}) {
    if (this.#rafId) {
      try { this.#cancelRaf(this.#rafId); } catch { /* ignore */ }
      this.#rafId = 0;
    }
    this.#pending = null;
    const { stable } = this.#stabilizer.final(text);
    if (!stable || !this.#container) {
      this.discardLive();
      return null;
    }
    const replacedLive = Boolean(this.#live);
    const doc = this.#container.ownerDocument || globalThis.document;
    let line;
    if (this.#live) {
      line = this.#live.line;
      this.#live = null;
      line.className = 'line';
      line.dataset.captionState = 'final';
      line.title = 'Clique para usar esta fala como pergunta';
      line.replaceChildren();
    } else {
      this.#removeEmptyPlaceholder();
      line = doc.createElement('div');
      line.className = 'line';
      line.dataset.captionState = 'final';
      line.title = 'Clique para usar esta fala como pergunta';
      this.#container.append(line);
    }
    const time = doc.createElement('time');
    time.textContent = `${atLabel} · ${source === 'candidate' ? 'Meu microfone' : 'Áudio da aba'}`;
    const body = doc.createElement('span');
    body.textContent = stable;
    line.append(time, body);
    if (typeof onClick === 'function') line.addEventListener('click', onClick);
    this.domWrites++;
    this.#container.scrollTop = this.#container.scrollHeight;
    return { element: line, text: stable, replacedLive, domWrites: this.domWrites };
  }

  /** Remove any unfinalized provisional caption without promoting it to transcript history. */
  discardLive() {
    if (this.#rafId) {
      try { this.#cancelRaf(this.#rafId); } catch { /* ignore */ }
      this.#rafId = 0;
    }
    this.#pending = null;
    if (this.#live) {
      try { this.#live.line.remove(); } catch { /* ignore */ }
      this.#live = null;
    }
    this.#stabilizer.reset();
  }
}
