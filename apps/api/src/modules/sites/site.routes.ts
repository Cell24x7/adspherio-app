import {
  Role,
  adUnitRequestSchema,
  adUnitStatusRequestSchema,
  adminSiteListQuerySchema,
  blockSiteRequestSchema,
  changeSiteCategoryRequestSchema,
  createSiteRequestSchema,
  developerDomainRequestSchema,
  objectIdSchema,
  rejectSiteRequestSchema,
  siteCategoryRulesRequestSchema,
  updateSiteRequestSchema,
  verifySiteRequestSchema,
} from '@adspherio/shared';
import { Router, type RequestHandler } from 'express';
import { z } from 'zod';

import { created, ok } from '@/lib/http';
import { requestContext } from '@/lib/requestContext';
import { authOf, authorize } from '@/middleware/auth';
import { valid, validate } from '@/middleware/validate';
import { addAdminAutoAdsRoutes, addPublisherAutoAdsRoutes } from '@/modules/autoAds/autoAds.routes';
import { addSitePlacementRoutes } from '@/modules/placements/placement.routes';

import * as admin from './adminSites.service';
import * as units from './adUnit.service';
import * as sites from './site.service';

const h = (fn: RequestHandler) => fn;
const siteParams = { params: z.strictObject({ siteId: objectIdSchema }) };
const unitParams = { params: z.strictObject({ unitId: objectIdSchema }) };
const idParams = { params: z.strictObject({ id: objectIdSchema }) };
const createSchemas = { body: createSiteRequestSchema };
const updateSchemas = { ...siteParams, body: updateSiteRequestSchema };
const verifySchemas = { ...siteParams, body: verifySiteRequestSchema };
const rulesSchemas = { ...siteParams, body: siteCategoryRulesRequestSchema };
const unitCreateSchemas = { ...siteParams, body: adUnitRequestSchema };
const unitUpdateSchemas = { ...unitParams, body: adUnitRequestSchema };
const unitStatusSchemas = { ...unitParams, body: adUnitStatusRequestSchema };
const unitListSchemas = {
  ...siteParams,
  query: z.strictObject({ archived: z.enum(['true', 'false']).optional() }),
};

/** /api/v1/publisher/sites (PUB-01..05): active publishers, own sites only. */
export const publisherSitesRouter: Router = Router();
publisherSitesRouter.use(authorize({ roles: [Role.Publisher] }));
publisherSitesRouter.get(
  '/',
  h(async (req, res) => ok(res, await sites.listOwnSites(authOf(req).userId))),
);
publisherSitesRouter.post(
  '/',
  validate(createSchemas),
  h(async (req, res) => {
    const { body } = valid(req, createSchemas);
    created(res, await sites.createSite(authOf(req).userId, body, requestContext(req)));
  }),
);
publisherSitesRouter.get(
  '/:siteId',
  validate(siteParams),
  h(async (req, res) => {
    const { params } = valid(req, siteParams);
    ok(res, await sites.toSiteInfo(await sites.ownSite(authOf(req).userId, params.siteId)));
  }),
);
publisherSitesRouter.patch(
  '/:siteId',
  validate(updateSchemas),
  h(async (req, res) => {
    const { params, body } = valid(req, updateSchemas);
    ok(res, await sites.updateSite(authOf(req).userId, params.siteId, body, requestContext(req)));
  }),
);
publisherSitesRouter.post(
  '/:siteId/verify',
  validate(verifySchemas),
  h(async (req, res) => {
    const { params, body } = valid(req, verifySchemas);
    ok(
      res,
      await sites.verifySite(authOf(req).userId, params.siteId, body.method, requestContext(req)),
    );
  }),
);
publisherSitesRouter.post(
  '/:siteId/ads-txt/check',
  validate(siteParams),
  h(async (req, res) => {
    const { params } = valid(req, siteParams);
    ok(res, await sites.checkSiteAdsTxt(authOf(req).userId, params.siteId));
  }),
);
publisherSitesRouter.post(
  '/:siteId/request-review',
  validate(siteParams),
  h(async (req, res) => {
    const { params } = valid(req, siteParams);
    ok(res, await sites.requestReview(authOf(req).userId, params.siteId, requestContext(req)));
  }),
);
publisherSitesRouter.put(
  '/:siteId/category-rules',
  validate(rulesSchemas),
  h(async (req, res) => {
    const { params, body } = valid(req, rulesSchemas);
    ok(
      res,
      await sites.updateCategoryRules(authOf(req).userId, params.siteId, body, requestContext(req)),
    );
  }),
);
publisherSitesRouter.get(
  '/:siteId/units',
  validate(unitListSchemas),
  h(async (req, res) => {
    const { params, query } = valid(req, unitListSchemas);
    ok(res, await units.listUnits(authOf(req).userId, params.siteId, query.archived === 'true'));
  }),
);
publisherSitesRouter.post(
  '/:siteId/units',
  validate(unitCreateSchemas),
  h(async (req, res) => {
    const { params, body } = valid(req, unitCreateSchemas);
    created(
      res,
      await units.createUnit(authOf(req).userId, params.siteId, body, requestContext(req)),
    );
  }),
);
// The ad spaces the site script places by itself (plan 19), read only.
addPublisherAutoAdsRoutes(publisherSitesRouter);

/** /api/v1/publisher/units/:unitId */
export const publisherUnitsRouter: Router = Router();
publisherUnitsRouter.use(authorize({ roles: [Role.Publisher] }));
publisherUnitsRouter.put(
  '/:unitId',
  validate(unitUpdateSchemas),
  h(async (req, res) => {
    const { params, body } = valid(req, unitUpdateSchemas);
    ok(res, await units.updateUnit(authOf(req).userId, params.unitId, body, requestContext(req)));
  }),
);
publisherUnitsRouter.post(
  '/:unitId/status',
  validate(unitStatusSchemas),
  h(async (req, res) => {
    const { params, body } = valid(req, unitStatusSchemas);
    ok(
      res,
      await units.setUnitStatus(
        authOf(req).userId,
        params.unitId,
        body.status,
        requestContext(req),
      ),
    );
  }),
);

const listSchemas = { query: adminSiteListQuerySchema };
const rejectSchemas = { ...idParams, body: rejectSiteRequestSchema };
const blockSchemas = { ...idParams, body: blockSiteRequestSchema };
const categorySchemas = { ...idParams, body: changeSiteCategoryRequestSchema };
const developerDomainSchemas = { ...idParams, body: developerDomainRequestSchema };
const done: RequestHandler = (_req, res) => {
  res.status(204).end();
};

/** /api/v1/admin/sites (PUB-03, ADM-03). */
export const adminSitesRouter: Router = Router();
adminSitesRouter.use(authorize({ roles: [Role.Admin] }));
adminSitesRouter.get(
  '/',
  validate(listSchemas),
  h(async (req, res) => {
    const { query } = valid(req, listSchemas);
    const { items, meta } = await admin.listSites(query);
    ok(res, items, meta);
  }),
);
adminSitesRouter.get(
  '/:id',
  validate(idParams),
  h(async (req, res) => ok(res, await admin.siteDetail(valid(req, idParams).params.id))),
);
adminSitesRouter.post(
  '/:id/approve',
  validate(idParams),
  h(async (req, res, next) => {
    await admin.approveSite(valid(req, idParams).params.id, requestContext(req));
    done(req, res, next);
  }),
);
adminSitesRouter.post(
  '/:id/reject',
  validate(rejectSchemas),
  h(async (req, res, next) => {
    const { params, body } = valid(req, rejectSchemas);
    await admin.rejectSite(params.id, body, requestContext(req));
    done(req, res, next);
  }),
);
adminSitesRouter.post(
  '/:id/block',
  validate(blockSchemas),
  h(async (req, res, next) => {
    const { params, body } = valid(req, blockSchemas);
    await admin.blockSite(params.id, body.reason, requestContext(req));
    done(req, res, next);
  }),
);
adminSitesRouter.post(
  '/:id/unblock',
  validate(idParams),
  h(async (req, res, next) => {
    await admin.unblockSite(valid(req, idParams).params.id, requestContext(req));
    done(req, res, next);
  }),
);
/** Apps (plan 15 P9): the developer domain, set by hand when the store page cannot be read. */
adminSitesRouter.put(
  '/:id/developer-domain',
  validate(developerDomainSchemas),
  h(async (req, res, next) => {
    const { params, body } = valid(req, developerDomainSchemas);
    await admin.setDeveloperDomain(params.id, body, requestContext(req));
    done(req, res, next);
  }),
);
adminSitesRouter.put(
  '/:id/category',
  validate(categorySchemas),
  h(async (req, res, next) => {
    const { params, body } = valid(req, categorySchemas);
    await admin.changeSiteCategory(params.id, body, requestContext(req));
    done(req, res, next);
  }),
);
// The fixed shares on a site (plan 18).
addSitePlacementRoutes(adminSitesRouter);
// Auto ads (plan 19): which spaces the site script places.
addAdminAutoAdsRoutes(adminSitesRouter);
