import { ErrorCode } from '@adspherio/shared';
import type { RequestHandler } from 'express';

import { runReadinessChecks } from './health.service';

/** Liveness: the process is running. Never touches dependencies. */
export const liveness: RequestHandler = (_req, res) => {
  res.status(200).json({ ok: true });
};

/** Readiness: every dependency answers. 503 with the failing checks otherwise. */
export const readiness: RequestHandler = async (_req, res) => {
  const result = await runReadinessChecks();
  if (result.ok) {
    res.status(200).json({ ok: true, checks: result.checks });
    return;
  }
  res.status(503).json({
    success: false,
    error: {
      code: ErrorCode.ServiceUnavailable,
      message: 'Some dependencies are not ready',
      details: Object.entries(result.checks)
        .filter(([, value]) => value === 'down')
        .map(([name]) => ({ path: name, message: 'down' })),
      requestId: res.locals.requestId,
    },
  });
};
