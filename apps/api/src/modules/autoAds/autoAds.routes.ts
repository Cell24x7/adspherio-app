/**
 * Auto ads routes (plan 19), added to the routers they belong to:
 * - GET /admin/sites/:id/auto-ads (any admin), PUT (super admin only)
 * - GET /publisher/sites/:siteId/auto-ads (the publisher's own website, read only)
 */
import { Role, autoAdsRequestSchema, objectIdSchema } from '@adspherio/shared';
import type { RequestHandler, Router } from 'express';
import { z } from 'zod';

import { ok } from '@/lib/http';
import { requestContext } from '@/lib/requestContext';
import { authOf, authorize } from '@/middleware/auth';
import { valid, validate } from '@/middleware/validate';

import * as autoAds from './autoAds.service';

const idParams = { params: z.strictObject({ id: objectIdSchema }) };
const siteParams = { params: z.strictObject({ siteId: objectIdSchema }) };
const saveSchemas = { ...idParams, body: autoAdsRequestSchema };
const superAdmin = authorize({ roles: [Role.Admin], superAdmin: true });
const h = (fn: RequestHandler) => fn;

/** GET and PUT /admin/sites/:id/auto-ads */
export function addAdminAutoAdsRoutes(router: Router): void {
  router.get(
    '/:id/auto-ads',
    validate(idParams),
    h(async (req, res) => {
      ok(res, await autoAds.getAutoAds(valid(req, idParams).params.id));
    }),
  );
  router.put(
    '/:id/auto-ads',
    superAdmin,
    validate(saveSchemas),
    h(async (req, res) => {
      const { params, body } = valid(req, saveSchemas);
      ok(res, await autoAds.saveAutoAds(params.id, body, requestContext(req)));
    }),
  );
}

/** GET /publisher/sites/:siteId/auto-ads */
export function addPublisherAutoAdsRoutes(router: Router): void {
  router.get(
    '/:siteId/auto-ads',
    validate(siteParams),
    h(async (req, res) => {
      const { params } = valid(req, siteParams);
      ok(res, await autoAds.getOwnAutoAds(authOf(req).userId, params.siteId));
    }),
  );
}
