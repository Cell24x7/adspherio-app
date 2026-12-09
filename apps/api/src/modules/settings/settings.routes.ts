import { Role, SETTING_KEY_LIST, updateSettingsRequestSchema } from '@adspherio/shared';
import { Router, type RequestHandler } from 'express';
import { z } from 'zod';

import { ok } from '@/lib/http';
import { requestContext } from '@/lib/requestContext';
import { authorize } from '@/middleware/auth';
import { valid, validate } from '@/middleware/validate';

import * as service from './settings.service';

const keyParams = {
  params: z.strictObject({ key: z.enum(SETTING_KEY_LIST as [string, ...string[]]) }),
};
const updateSchemas = { ...keyParams, body: updateSettingsRequestSchema };

/** /api/v1/admin/settings (ADM-05): admins with 2FA. */
export const adminSettingsRouter: Router = Router();
adminSettingsRouter.use(authorize({ roles: [Role.Admin] }));
adminSettingsRouter.get('/', (async (_req, res) => {
  ok(res, await Promise.all(SETTING_KEY_LIST.map((key) => service.getSettingsGroup(key))));
}) as RequestHandler);
adminSettingsRouter.get('/:key/history', validate(keyParams), (async (req, res) => {
  const { params } = valid(req, keyParams);
  service.assertSettingKey(params.key);
  ok(res, await service.settingsHistory(params.key));
}) as RequestHandler);
adminSettingsRouter.put('/:key', validate(updateSchemas), (async (req, res) => {
  const { params, body } = valid(req, updateSchemas);
  service.assertSettingKey(params.key);
  ok(res, await service.updateSettings(params.key, body, requestContext(req)));
}) as RequestHandler);

/** /api/v1/public/config: values the web app needs before login. */
export const publicRouter: Router = Router();
publicRouter.get('/config', (async (_req, res) => {
  res.setHeader('Cache-Control', 'public, max-age=300');
  ok(res, await service.publicConfig());
}) as RequestHandler);
