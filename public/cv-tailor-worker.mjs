import { tailorCv } from '../shared/cv-tailor.mjs';

self.addEventListener('message', event => {
  const { id, profile, options } = event.data || {};
  try {
    const cv = tailorCv(profile, options);
    self.postMessage({ id, ok: true, cv });
  } catch {
    self.postMessage({ id, ok: false });
  }
});
