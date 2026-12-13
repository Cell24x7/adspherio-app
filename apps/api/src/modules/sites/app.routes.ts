/**
 * /api/v1/publisher/apps (APP-01, plan 15 P10): active publishers, own apps only. Units, category
 * rules and blocked advertiser domains of apps use the site routes (`/publisher/sites/:id/...`),
 * which check the kind; admins use `/admin/sites` (`?kind=app`).
 */
import {
  Role,
  appLookupRequestSchema,
  createAppRequestSchema,
  objectIdSchema,
  updateAppRequestSchema,
} from '@adspherio/shared';
import { Router, type RequestHandler } from 'express';
import { z } from 'zod';

import { created, ok } from '@/lib/http';
import { requestContext } from '@/lib/requestContext';
import { authOf, authorize } from '@/middleware/auth';
import { valid, validate } from '@/middleware/validate';

import * as apps from './app.service';

const h = (fn: RequestHandler) => fn;
const appParams = { params: z.strictObject({ appId: objectIdSchema }) };
const keyParams = {
  params: z.strictObject({
    appId: objectIdSchema,
    keyId: z.string().regex(/^[A-Za-z0-9_-]{6,24}$/),
  }),
};
const lookupSchemas = { body: appLookupRequestSchema };
const createSchemas = { body: createAppRequestSchema };
const updateSchemas = { ...appParams, body: updateAppRequestSchema };

export const publisherAppsRouter: Router = Router();
publisherAppsRouter.use(authorize({ roles: [Role.Publisher] }));

publisherAppsRouter.get(
  '/',
  h(async (req, res) => ok(res, await apps.listOwnApps(authOf(req).userId))),
);
publisherAppsRouter.post(
  '/lookup',
  validate(lookupSchemas),
  h(async (req, res) => {
    const { body } = valid(req, lookupSchemas);
    ok(res, await apps.lookupApp(authOf(req).userId, body.store));
  }),
);
publisherAppsRouter.post(
  '/',
  validate(createSchemas),
  h(async (req, res) => {
    const { body } = valid(req, createSchemas);
    created(res, await apps.createApp(authOf(req).userId, body, requestContext(req)));
  }),
);
publisherAppsRouter.get(
  '/:appId',
  validate(appParams),
  h(async (req, res) => {
    const { params } = valid(req, appParams);
    ok(res, await apps.getOwnApp(authOf(req).userId, params.appId));
  }),
);
publisherAppsRouter.patch(
  '/:appId',
  validate(updateSchemas),
  h(async (req, res) => {
    const { params, body } = valid(req, updateSchemas);
    ok(res, await apps.updateApp(authOf(req).userId, params.appId, body, requestContext(req)));
  }),
);
publisherAppsRouter.post(
  '/:appId/verify',
  validate(appParams),
  h(async (req, res) => {
    const { params } = valid(req, appParams);
    ok(res, await apps.verifyApp(authOf(req).userId, params.appId, requestContext(req)));
  }),
);
publisherAppsRouter.post(
  '/:appId/refresh-store',
  validate(appParams),
  h(async (req, res) => {
    const { params } = valid(req, appParams);
    ok(res, await apps.refreshAppStore(authOf(req).userId, params.appId, requestContext(req)));
  }),
);
publisherAppsRouter.post(
  '/:appId/keys',
  validate(appParams),
  h(async (req, res) => {
    const { params } = valid(req, appParams);
    created(res, await apps.createAppKey(authOf(req).userId, params.appId, requestContext(req)));
  }),
);
publisherAppsRouter.delete(
  '/:appId/keys/:keyId',
  validate(keyParams),
  h(async (req, res) => {
    const { params } = valid(req, keyParams);
    ok(
      res,
      await apps.revokeAppKey(authOf(req).userId, params.appId, params.keyId, requestContext(req)),
    );
  }),
);
publisherAppsRouter.get(
  '/:appId/sdk-versions',
  validate(appParams),
  h(async (req, res) => {
    const { params } = valid(req, appParams);
    ok(res, await apps.appSdkVersions(authOf(req).userId, params.appId));
  }),
);
