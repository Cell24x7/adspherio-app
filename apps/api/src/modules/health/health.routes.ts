import { Router } from 'express';

import { liveness, readiness } from './health.controller';

/** Mounted at the root (not under /api/v1): GET /health and GET /ready. */
export const healthRouter: Router = Router();

healthRouter.get('/health', liveness);
healthRouter.get('/ready', readiness);
