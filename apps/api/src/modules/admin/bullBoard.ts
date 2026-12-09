import { createBullBoard } from '@bull-board/api';
import { BullMQAdapter } from '@bull-board/api/bullMQAdapter';
import { ExpressAdapter } from '@bull-board/express';
import type { Queue } from 'bullmq';
import { Router } from 'express';
import helmet from 'helmet';

import { basicAuth } from './basicAuth';

export const BULL_BOARD_PATH = '/admin/queues';

export interface BullBoardOptions {
  queues: readonly Queue[];
  user: string;
  password: string;
}

/**
 * Job dashboard at /admin/queues. Never mounted in production (see app.ts).
 * TODO(AUTH-05): replace basic auth with the admin-role check.
 */
export function createBullBoardRouter({ queues, user, password }: BullBoardOptions): Router {
  const serverAdapter = new ExpressAdapter();
  serverAdapter.setBasePath(BULL_BOARD_PATH);
  createBullBoard({
    queues: queues.map((queue) => new BullMQAdapter(queue)),
    serverAdapter,
    options: { uiConfig: { boardTitle: 'Adspherio jobs' } },
  });

  const router = Router();
  router.use(basicAuth(user, password, 'Adspherio jobs'));
  // The dashboard UI uses inline scripts and styles, so it gets a relaxed CSP of its own.
  router.use(helmet({ contentSecurityPolicy: false }));
  router.use(serverAdapter.getRouter() as Router);
  return router;
}
