/**
 * CSRF guard for the endpoints that read the refresh cookie (decision L3, SEC-01).
 * A cross-site page cannot add custom headers to a form post, and a cross-site fetch with custom
 * headers needs a CORS preflight that our allowlist refuses. Browsers also send `Origin` on POST.
 */
import type { RequestHandler } from 'express';

import { forbidden } from '@/lib/errors';

export const CSRF_HEADER = 'x-requested-with';
export const CSRF_HEADER_VALUE = 'adspherio';

export function requireCsrfHeaders(allowedOrigins: ReadonlySet<string>): RequestHandler {
  return (req, _res, next) => {
    if (req.get(CSRF_HEADER) !== CSRF_HEADER_VALUE) {
      next(forbidden('Missing request header'));
      return;
    }
    const origin = req.get('origin');
    if (origin && !allowedOrigins.has(origin)) {
      next(forbidden('Request from an unknown site'));
      return;
    }
    next();
  };
}
