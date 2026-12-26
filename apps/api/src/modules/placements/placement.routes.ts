/**
 * Placement rules routes (plan 18), added to the admin routers they belong to:
 * - /admin/placements (admin router)
 * - /admin/campaigns/:id/placement (admin campaigns router)
 * - /admin/sites/:id/placements (admin sites router)
 * Every admin can read; only the super admin changes.
 */
import {
  Role,
  objectIdSchema,
  placementListQuerySchema,
  placementRequestSchema,
} from '@adspherio/shared';
import type { RequestHandler, Router } from 'express';
import { z } from 'zod';

import { ok } from '@/lib/http';
import { requestContext } from '@/lib/requestContext';
import { authorize } from '@/middleware/auth';
import { valid, validate } from '@/middleware/validate';

import * as placements from './placement.service';

const idParams = { params: z.strictObject({ id: objectIdSchema }) };
const listSchemas = { query: placementListQuerySchema };
const saveSchemas = { ...idParams, body: placementRequestSchema };
const superAdmin = authorize({ roles: [Role.Admin], superAdmin: true });
const h = (fn: RequestHandler) => fn;

/** GET /admin/placements?siteId= */
export function addPlacementListRoutes(router: Router): void {
  router.get(
    '/placements',
    validate(listSchemas),
    h(async (req, res) => {
      ok(res, await placements.listPlacements(valid(req, listSchemas).query));
    }),
  );
}

/** GET, PUT and DELETE /admin/campaigns/:id/placement */
export function addCampaignPlacementRoutes(router: Router): void {
  router.get(
    '/:id/placement',
    validate(idParams),
    h(async (req, res) => {
      ok(res, await placements.getPlacement(valid(req, idParams).params.id));
    }),
  );
  router.put(
    '/:id/placement',
    superAdmin,
    validate(saveSchemas),
    h(async (req, res) => {
      const { params, body } = valid(req, saveSchemas);
      ok(res, await placements.savePlacement(params.id, body, requestContext(req)));
    }),
  );
  router.delete(
    '/:id/placement',
    superAdmin,
    validate(idParams),
    h(async (req, res) => {
      await placements.removePlacement(valid(req, idParams).params.id, requestContext(req));
      res.status(204).end();
    }),
  );
}

/** GET /admin/sites/:id/placements */
export function addSitePlacementRoutes(router: Router): void {
  router.get(
    '/:id/placements',
    validate(idParams),
    h(async (req, res) => {
      ok(res, await placements.sitePlacements(valid(req, idParams).params.id));
    }),
  );
}
