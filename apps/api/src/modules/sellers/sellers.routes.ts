import { Router, type RequestHandler } from 'express';

import { SELLERS_CACHE_SECONDS, getSellersDocument } from './sellers.service';

/**
 * GET /api/v1/public/sellers.json (plan 08): the raw IAB document, not wrapped in
 * `{ success, data }`, because adspherio.com passes it on as /sellers.json. CORS `*` (app.ts).
 */
export const publicSellersRouter: Router = Router();
publicSellersRouter.get('/sellers.json', (async (_req, res) => {
  res.setHeader('Cache-Control', `public, max-age=${SELLERS_CACHE_SECONDS}`);
  res.type('application/json').send(JSON.stringify(await getSellersDocument()));
}) as RequestHandler);
