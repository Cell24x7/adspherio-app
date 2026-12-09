import { Router } from 'express';

import type { AppEnv } from '@/app';
import { requireBearerToken } from '@/middleware/bearerToken';
import { validate } from '@/middleware/validate';

import * as controller from './system.controller';
import { echoSchemas, testJobSchemas } from './system.schemas';

/** Which system routes exist in which environment. Never anything in production. */
export const SYSTEM_ROUTE_ENVS = {
  devTools: ['local', 'test'], // echo, test job
  debugError: ['local', 'staging'], // Sentry and alert testing
} as const satisfies Record<string, readonly AppEnv[]>;

export const isSystemMounted = (appEnv: AppEnv) =>
  Object.values(SYSTEM_ROUTE_ENVS).some((envs) => (envs as readonly AppEnv[]).includes(appEnv));

export function createSystemRouter(appEnv: AppEnv, metricsToken: string | undefined): Router {
  const router = Router();
  if ((SYSTEM_ROUTE_ENVS.devTools as readonly AppEnv[]).includes(appEnv)) {
    router.post('/echo', validate(echoSchemas), controller.echo);
    router.post('/jobs/test', validate(testJobSchemas), controller.enqueueTestJob);
  }
  if ((SYSTEM_ROUTE_ENVS.debugError as readonly AppEnv[]).includes(appEnv)) {
    router.post('/debug-error', requireBearerToken(metricsToken), controller.debugError);
  }
  return router;
}
