import { forbidden } from '../utils/errors.js';

/**
 * SameSite=Strict HTTP-only cookies plus an origin/custom-header check
 * protects cookie-authenticated state-changing endpoints from CSRF.
 * The frontend Axios instance always sets X-Requested-With: XMLHttpRequest.
 */
export function csrfProtection(req, _res, next) {
  if (['GET', 'HEAD', 'OPTIONS'].includes(req.method)) return next();

  const origin = req.get('origin');
  if (origin) {
    const allowed = (process.env.CLIENT_ORIGIN || 'http://localhost:5173')
      .split(',')
      .map((s) => s.trim());
    if (!allowed.includes(origin)) {
      return next(forbidden('Request origin is not allowed'));
    }
  }

  if (req.get('x-requested-with') !== 'XMLHttpRequest') {
    return next(forbidden('Missing CSRF protection header'));
  }
  return next();
}
