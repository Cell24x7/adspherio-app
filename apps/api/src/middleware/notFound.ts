import type { RequestHandler } from 'express';

import { notFound as notFoundError } from '@/lib/errors';

/** Any route that did not match becomes a NOT_FOUND error. */
export const notFound: RequestHandler = (req, _res, next) => {
  next(notFoundError(`Route ${req.method} ${req.path} not found`));
};
