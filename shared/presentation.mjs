// Substitution only. Dataset text never executes code or selects object paths.
export function renderPresentation(presentation, key, values = []) {
  const item = presentation?.text?.[key];
  if (typeof item === 'string') return item;
  if (!item || !Array.isArray(item.parts) || item.parts.length !== values.length + 1) return '';
  return item.parts.map((part,index) => part + (index < values.length ? String(values[index]) : '')).join('');
}
