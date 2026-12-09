import type { RequestHandler } from 'express';

import { created, ok } from '@/lib/http';
import { valid } from '@/middleware/validate';

import { echoSchemas, testJobSchemas } from './system.schemas';
import * as systemService from './system.service';

export const echo: RequestHandler = (req, res) => {
  const { body } = valid(req, echoSchemas);
  ok(res, systemService.echo(body));
};

export const enqueueTestJob: RequestHandler = async (req, res) => {
  const { body } = valid(req, testJobSchemas);
  created(res, await systemService.enqueueTestJob(body));
};

/** Throws on purpose, to test Sentry and the error alerts (local and staging only). */
export const debugError: RequestHandler = () => {
  throw new Error('Debug error from POST /api/v1/system/debug-error (testing Sentry and alerts)');
};
