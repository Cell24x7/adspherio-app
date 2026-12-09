import 'express';

import type { AuthContext } from '@/middleware/auth';

declare global {
  namespace Express {
    interface Request {
      /** Parsed and validated input, set by the `validate` middleware. */
      valid?: { body?: unknown; query?: unknown; params?: unknown };
      /** The logged-in user, set by `requireAuth` (AUTH-05). */
      auth?: AuthContext;
    }
    interface Locals {
      /** Request ID (from a valid incoming X-Request-Id header, or a new UUID). */
      requestId: string;
    }
  }
}
