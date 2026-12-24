/**
 * Fatos verificados sobre o trabalho do candidato, mantidos em arquivos locais (data/local/*.md, nunca enviados a lugar nenhum).
 * São acrescentados ao Playbook de cada pedido; o que o usuário digitar em Ajustes continua valendo e vem primeiro.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { tokenize } from './context.mjs';
import { dataset } from './private-data.mjs';

const dir = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'data', 'local');
export const LOCAL_PLAYBOOK_MAX = 10000;

export function loadLocalPlaybook(folder) {
  if (folder === undefined) return dataset.localPlaybook || '';
  try {
    const text = fs.readdirSync(folder).filter(f => f.endsWith('.md')).sort()
      .map(f => fs.readFileSync(path.join(folder, f), 'utf8'))
      // Linhas de comentário (<!-- ... --> ou //) são avisos do arquivo e não entram no prompt.
      .map(t => t.split(/\r?\n/).filter(line => !/^\s*(?:<!--|\/\/)/.test(line)).join('\n').trim())
      .filter(Boolean).join('\n\n');
    return text.slice(0, LOCAL_PLAYBOOK_MAX);
  } catch { return ''; }
}

/** Playbook do navegador (limitado) + fatos locais. */
export function mergePlaybook(client, local, question = '') {
  if (!local) return client;
  const own = String(client || '').slice(0, 13000);
  const room = Math.max(0, 13000 - own.length - (own ? 2 : 0));
  let extra = String(local).slice(0, room);
  if (question && local.length > room) {
    // Search all local records before applying the transport budget. File order
    // must not hide a relevant project fact near the end of the collection.
    const query = new Set(tokenize(question));
    const blocks = String(local).split(/\n\s*\n/).map((text, index) => ({ text, index,
      score: [...new Set(tokenize(text))].filter(term => query.has(term)).length }));
    const selected = []; let used = 0;
    for (const block of blocks.sort((a, b) => b.score - a.score || a.index - b.index)) {
      if (used + block.text.length + (selected.length ? 2 : 0) > room) continue;
      selected.push(block); used += block.text.length + (selected.length > 1 ? 2 : 0);
    }
    extra = selected.sort((a, b) => a.index - b.index).map(block => block.text).join('\n\n');
  }
  return [own, extra].filter(Boolean).join('\n\n');
}
