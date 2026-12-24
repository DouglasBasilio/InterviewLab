// Renderização do Coding Mode: seções (APPROACH/CODE/...) e código monoespaçado com realce leve.
// Todo texto vindo do modelo entra via textContent (nunca innerHTML) e o código nunca é executado.
import { parseCodingResponse, tokenizeCode } from '/shared/coding.mjs';

function codeBlock(code, language) {
  const pre = document.createElement('pre'); pre.className = 'coding-code';
  const el = document.createElement('code');
  for (const token of tokenizeCode(code, language)) {
    if (token.type === 'plain') { el.append(token.text); continue; }
    const span = document.createElement('span'); span.className = `tok-${token.type}`; span.textContent = token.text;
    el.append(span);
  }
  pre.append(el);
  return pre;
}

/** Redesenha o corpo do cartão a partir do texto (parcial ou completo). Devolve o resultado do parser. */
export function renderCoding(container, raw, language, { final = false } = {}) {
  const parsed = parseCodingResponse(raw, { final });
  const nodes = parsed.sections.map(section => {
    const wrap = document.createElement('div'); wrap.className = 'coding-section';
    const title = document.createElement('h4'); title.className = 'coding-title'; title.textContent = section.title;
    wrap.append(title);
    if (section.kind === 'code' && parsed.unchanged) {
      const note = document.createElement('div'); note.className = 'coding-note'; note.textContent = 'Code unchanged — the current solution still applies.';
      wrap.append(note);
    } else if (section.kind === 'code') wrap.append(codeBlock(section.body, language));
    else { const body = document.createElement('div'); body.className = 'coding-text'; body.textContent = section.body; wrap.append(body); }
    return wrap;
  });
  container.replaceChildren(...nodes);
  return parsed;
}
