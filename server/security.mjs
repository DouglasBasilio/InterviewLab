// Local-only request guard: Host allowlist (DNS rebinding), Origin / Fetch-Metadata checks, content-type checks and
// security headers. Threat model: a single-user app on loopback; a malicious web page in the user's browser is in scope,
// other local processes are not (they can read the same files). No tokens or logins are introduced.
const LOCAL_NAMES = new Set(['127.0.0.1', 'localhost', '[::1]']);
const UNSAFE = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);

const CSP = [
  "default-src 'self'", "script-src 'self'", "style-src 'self'", "img-src 'self' data: blob:", "media-src 'self' blob:",
  "worker-src 'self' blob:", "connect-src 'self'", "object-src 'none'", "base-uri 'none'", "form-action 'self'", "frame-ancestors 'none'"
].join('; ');

export function allowedNames(env = process.env) {
  const extra = String(env.INTERVIEWLAB_ALLOWED_HOSTS || '').split(',').map(s => s.trim().toLowerCase()).filter(Boolean);
  return new Set([...LOCAL_NAMES, ...extra]);
}

/** Parses "name:port" (or "[::1]:port"). Returns null for anything that is not a plain host[:port]. */
export function parseHostHeader(value) {
  const m = /^(\[[0-9a-f:]+\]|[a-z0-9.-]+)(?::(\d{1,5}))?$/i.exec(String(value || '').trim());
  return m ? { name: m[1].toLowerCase(), port: m[2] ? Number(m[2]) : null } : null;
}

export function hostAllowed(value, port, names) {
  const host = parseHostHeader(value);
  return Boolean(host && names.has(host.name) && host.port === port);
}

export function originAllowed(origin, port, names) {
  let url;
  try { url = new URL(origin); } catch { return false; }
  if (url.protocol !== 'http:' || url.username || url.password || url.pathname !== '/') return false;
  return names.has(url.hostname.toLowerCase()) && Number(url.port || 80) === port;
}

const deny = (res, status, code, error) => res.status(status).set('Cache-Control', 'no-store').json({ error, code });

export function securityHeaders() {
  return (_req, res, next) => {
    res.set({
      'Content-Security-Policy': CSP, 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer',
      'X-Frame-Options': 'DENY', 'Cross-Origin-Resource-Policy': 'same-origin', 'Cross-Origin-Opener-Policy': 'same-origin',
      'Permissions-Policy': 'camera=(), geolocation=(), payment=(), usb=(), microphone=(self), display-capture=(self)'
    });
    next();
  };
}

export function localGuard({ env = process.env } = {}) {
  const names = allowedNames(env);
  return (req, res, next) => {
    const port = req.socket?.localPort;
    if (!hostAllowed(req.headers.host, port, names)) return deny(res, 421, 'host_not_allowed', 'Host não permitido. Use http://127.0.0.1 ou http://localhost na porta do servidor.');
    const site = req.headers['sec-fetch-site'];
    if (site && site !== 'same-origin' && site !== 'none') return deny(res, 403, 'cross_site_blocked', 'Requisição entre sites bloqueada.');
    const origin = req.headers.origin;
    if (origin !== undefined && !originAllowed(origin, port, names)) return deny(res, 403, 'origin_not_allowed', 'Origem não permitida.');
    if (UNSAFE.has(req.method)) {
      const type = String(req.headers['content-type'] || '').toLowerCase();
      const hasBody = Number(req.headers['content-length'] || 0) > 0 || req.headers['transfer-encoding'];
      if (hasBody && !/^application\/json\b/.test(type) && !/^multipart\/form-data\b/.test(type))
        return deny(res, 415, 'unsupported_media_type', 'Tipo de conteúdo não suportado.');
    }
    next();
  };
}
