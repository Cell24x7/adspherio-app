import type { RequestHandler } from 'express';

import { unauthorized } from '@/lib/errors';
import { safeEqual } from '@/lib/safeEqual';

const LOOPBACK = new Set(['127.0.0.1', '::1', '::ffff:127.0.0.1']);

/**
 * Requires `Authorization: Bearer <token>` (compared in constant time).
 * When no token is configured (local only; env.ts requires one in staging and production),
 * only requests from this machine are allowed. Uses the socket address, never X-Forwarded-For.
 */
export function requireBearerToken(token: string | undefined): RequestHandler {
  return (req, _res, next) => {
    if (!token) {
      next(
        LOOPBACK.has(req.socket.remoteAddress ?? '') ? undefined : unauthorized('Token required'),
      );
      return;
    }
    const header = req.headers.authorization ?? '';
    const given = header.startsWith('Bearer ') ? header.slice('Bearer '.length) : '';
    next(safeEqual(given, token) ? undefined : unauthorized('Invalid or missing token'));
  };
}
