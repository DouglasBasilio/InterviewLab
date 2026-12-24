const LIMITS = { resume: 12000, job: 8000, playbook: 13000, style: 1500 };

/** Parse a user-selected local profile package without executing any file content. */
export function parseProfilePackage(text) {
  if (typeof text !== 'string' || text.length > 100_000) throw new Error('O arquivo é grande demais.');
  let data;
  try { data = JSON.parse(text); }
  catch { throw new Error('O arquivo não é um JSON válido.'); }
  if (!data || typeof data !== 'object' || Array.isArray(data)) throw new Error('Formato de perfil inválido.');
  const source = data.profile && typeof data.profile === 'object' && !Array.isArray(data.profile) ? data.profile : data;
  const profile = {};
  for (const [field, limit] of Object.entries(LIMITS)) {
    if (source[field] === undefined) continue;
    if (typeof source[field] !== 'string') throw new Error(`O campo ${field} precisa ser texto.`);
    if (source[field].length > limit) throw new Error(`O campo ${field} excede o limite de ${limit} caracteres.`);
    profile[field] = source[field];
  }
  if (!profile.resume && !profile.job && !profile.playbook) throw new Error('O arquivo não contém currículo, vaga ou playbook.');
  return profile;
}

