import type { RequestHandler } from 'express';

import { safeEqual } from '@/lib/safeEqual';

export { safeEqual };

/** HTTP basic auth with a single user. Both fields are always compared, in constant time. */
export function basicAuth(user: string, password: string, realm: string): RequestHandler {
  return (req, res, next) => {
    const header = req.headers.authorization ?? '';
    const [scheme, encoded] = header.split(' ');
    if (scheme?.toLowerCase() === 'basic' && encoded) {
      const decoded = Buffer.from(encoded, 'base64').toString('utf8');
      const separator = decoded.indexOf(':');
      const givenUser = separator === -1 ? decoded : decoded.slice(0, separator);
      const givenPassword = separator === -1 ? '' : decoded.slice(separator + 1);
      const userOk = safeEqual(givenUser, user);
      const passwordOk = safeEqual(givenPassword, password);
      if (userOk && passwordOk) {
        next();
        return;
      }
    }
    res.set('WWW-Authenticate', `Basic realm="${realm}", charset="UTF-8"`);
    res.status(401).type('text/plain').send('Authentication required');
  };
}
