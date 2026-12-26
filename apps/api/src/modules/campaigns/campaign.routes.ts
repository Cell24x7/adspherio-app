import {
  AD_POLICY_VERSION,
  Role,
  type CampaignLimits,
  InventoryChannelSchema,
  adRequestSchema,
  adminAdListQuerySchema,
  adminCampaignListQuerySchema,
  adminReasonRequestSchema,
  approveAdRequestSchema,
  bulkApproveAdsRequestSchema,
  campaignListQuerySchema,
  createCampaignRequestSchema,
  objectIdSchema,
  paginationQuerySchema,
  reachEstimateRequestSchema,
  rejectAdRequestSchema,
  updateCampaignRequestSchema,
} from '@adspherio/shared';
import { Router, type RequestHandler } from 'express';
import { z } from 'zod';

import { created, ok } from '@/lib/http';
import { requestContext } from '@/lib/requestContext';
import { authOf, authorize } from '@/middleware/auth';
import { valid, validate } from '@/middleware/validate';
import { getSettings } from '@/modules/settings/settings.service';
import * as adminAds from '@/modules/ads/adminAds.service';
import * as ads from '@/modules/ads/ad.service';
import {
  addAdminCampaignExperimentRoutes,
  addCampaignExperimentRoutes,
} from '@/modules/experiments/experiment.routes';
import { addCampaignPlacementRoutes } from '@/modules/placements/placement.routes';

import * as adminCampaigns from './adminCampaigns.service';
import * as campaigns from './campaign.service';
import { listDirectory } from './directory.service';

const h = (fn: RequestHandler) => fn;
const idParams = { params: z.strictObject({ id: objectIdSchema }) };
const done: RequestHandler = (_req, res) => {
  res.status(204).end();
};

// ---------------------------------------------------------------------------------------------
// /api/v1/advertiser/campaigns (CMP-01..04, CRE-03)
// ---------------------------------------------------------------------------------------------

const listSchemas = { query: campaignListQuerySchema };
const createSchemas = { body: createCampaignRequestSchema };
const updateSchemas = { ...idParams, body: updateCampaignRequestSchema };
const adCreateSchemas = { ...idParams, body: adRequestSchema };
const adListSchemas = {
  ...idParams,
  query: z.strictObject({ archived: z.enum(['true', 'false']).optional() }),
};

export const advertiserCampaignsRouter: Router = Router();
advertiserCampaignsRouter.use(authorize({ roles: [Role.Advertiser] }));
advertiserCampaignsRouter.get(
  '/',
  validate(listSchemas),
  h(async (req, res) => {
    const { query } = valid(req, listSchemas);
    const { items, meta } = await campaigns.listCampaigns({
      ...query,
      advertiserId: authOf(req).userId,
    });
    ok(res, items, meta);
  }),
);
advertiserCampaignsRouter.get(
  '/limits',
  h(async (_req, res) => {
    const settings = await getSettings('business');
    const limits: CampaignLimits = {
      floors: {
        bannerCpmPaise: settings.floorBannerCpmPaise,
        bannerCpcPaise: settings.floorBannerCpcPaise,
        videoCpmPaise: settings.floorVideoCpmPaise,
        cpvPaise: settings.floorCpvPaise,
        nativeCpmPaise: settings.floorNativeCpmPaise,
        nativeCpcPaise: settings.floorNativeCpcPaise,
      },
      minCampaignBudgetPaise: settings.minCampaignBudgetPaise,
      minDailyBudgetPaise: settings.minDailyBudgetPaise,
      bannerMaxBytes: settings.bannerMaxBytes,
      videoMaxBytes: settings.videoMaxBytes,
      videoMaxDurationSeconds: settings.videoMaxDurationSeconds,
      nativeImageMaxBytes: settings.nativeImageMaxBytes,
      nativeAdsEnabled: settings.nativeAdsEnabled,
      instreamVideoEnabled: settings.instreamVideoEnabled,
      interestTargetingEnabled: settings.interestTargetingEnabled,
      skipAfterSeconds: settings.skipAfterSeconds,
      cpvViewSeconds: settings.cpvViewSeconds,
      adPolicyVersion: AD_POLICY_VERSION,
    };
    ok(res, limits);
  }),
);
/** CMP-05: estimated reach for the wizard's placement and targeting. */
const estimateSchemas = { body: reachEstimateRequestSchema };
advertiserCampaignsRouter.post(
  '/estimate',
  validate(estimateSchemas),
  h(async (req, res) => {
    const { body } = valid(req, estimateSchemas);
    const { estimateReach } = await import('./reach.service');
    ok(res, await estimateReach(body));
  }),
);
advertiserCampaignsRouter.post(
  '/',
  validate(createSchemas),
  h(async (req, res) => {
    const { body } = valid(req, createSchemas);
    created(res, await campaigns.createCampaign(authOf(req).userId, body, requestContext(req)));
  }),
);
advertiserCampaignsRouter.get(
  '/:id',
  validate(idParams),
  h(async (req, res) => {
    const { params } = valid(req, idParams);
    ok(
      res,
      await campaigns.toCampaignDetail(await campaigns.ownCampaign(authOf(req).userId, params.id)),
    );
  }),
);
advertiserCampaignsRouter.get(
  '/:id/delivery',
  validate(idParams),
  h(async (req, res) => {
    const { params } = valid(req, idParams);
    const campaign = await campaigns.ownCampaign(authOf(req).userId, params.id);
    const { campaignDelivery } = await import('@/modules/serving/counters');
    ok(res, await campaignDelivery(campaign._id.toString(), campaign.spentPaise, new Date()));
  }),
);
advertiserCampaignsRouter.patch(
  '/:id',
  validate(updateSchemas),
  h(async (req, res) => {
    const { params, body } = valid(req, updateSchemas);
    ok(
      res,
      await campaigns.updateCampaign(authOf(req).userId, params.id, body, requestContext(req)),
    );
  }),
);
advertiserCampaignsRouter.delete(
  '/:id',
  validate(idParams),
  h(async (req, res, next) => {
    await campaigns.deleteDraft(
      authOf(req).userId,
      valid(req, idParams).params.id,
      requestContext(req),
    );
    done(req, res, next);
  }),
);

const action =
  (
    fn: (
      advertiserId: string,
      id: string,
      ctx: ReturnType<typeof requestContext>,
    ) => Promise<unknown>,
  ): RequestHandler =>
  async (req, res) => {
    const { params } = valid(req, idParams);
    ok(res, await fn(authOf(req).userId, params.id, requestContext(req)));
  };

advertiserCampaignsRouter.post('/:id/submit', validate(idParams), action(campaigns.submitCampaign));
advertiserCampaignsRouter.post('/:id/pause', validate(idParams), action(campaigns.pauseCampaign));
advertiserCampaignsRouter.post('/:id/resume', validate(idParams), action(campaigns.resumeCampaign));
advertiserCampaignsRouter.post('/:id/stop', validate(idParams), action(campaigns.stopCampaign));
advertiserCampaignsRouter.post(
  '/:id/duplicate',
  validate(idParams),
  h(async (req, res) => {
    const { params } = valid(req, idParams);
    created(
      res,
      await campaigns.duplicateCampaign(authOf(req).userId, params.id, requestContext(req)),
    );
  }),
);
advertiserCampaignsRouter.get(
  '/:id/ads',
  validate(adListSchemas),
  h(async (req, res) => {
    const { params, query } = valid(req, adListSchemas);
    ok(res, await ads.listAds(authOf(req).userId, params.id, query.archived === 'true'));
  }),
);
// A/B tests of a campaign (ABT-01).
addCampaignExperimentRoutes(advertiserCampaignsRouter);
advertiserCampaignsRouter.post(
  '/:id/ads',
  validate(adCreateSchemas),
  h(async (req, res) => {
    const { params, body } = valid(req, adCreateSchemas);
    created(res, await ads.createAd(authOf(req).userId, params.id, body, requestContext(req)));
  }),
);

// ---------------------------------------------------------------------------------------------
// /api/v1/advertiser/ads/:id (CRE-01..03)
// ---------------------------------------------------------------------------------------------

const adUpdateSchemas = { ...idParams, body: adRequestSchema };

export const advertiserAdsRouter: Router = Router();
advertiserAdsRouter.use(authorize({ roles: [Role.Advertiser] }));
advertiserAdsRouter.get(
  '/:id',
  validate(idParams),
  h(async (req, res) => {
    const { params } = valid(req, idParams);
    ok(res, ads.toAdInfo(await ads.ownAd(authOf(req).userId, params.id)));
  }),
);
advertiserAdsRouter.put(
  '/:id',
  validate(adUpdateSchemas),
  h(async (req, res) => {
    const { params, body } = valid(req, adUpdateSchemas);
    ok(res, await ads.updateAd(authOf(req).userId, params.id, body, requestContext(req)));
  }),
);
advertiserAdsRouter.post('/:id/submit', validate(idParams), action(ads.submitAd));
advertiserAdsRouter.post('/:id/pause', validate(idParams), action(ads.pauseAd));
advertiserAdsRouter.post('/:id/resume', validate(idParams), action(ads.resumeAd));
advertiserAdsRouter.post('/:id/archive', validate(idParams), action(ads.archiveAd));

// ---------------------------------------------------------------------------------------------
// /api/v1/advertiser/directory (CMP-07)
// ---------------------------------------------------------------------------------------------

const directorySchemas = {
  query: paginationQuerySchema.extend({
    category: z
      .string()
      .regex(/^[a-z0-9-]{2,60}$/)
      .optional(),
    /** `web`, `app` or both comma-separated (plan 15 R18): the campaign's channels. */
    channels: z
      .string()
      .max(20)
      .transform((value) => value.split(',').filter(Boolean))
      .pipe(z.array(InventoryChannelSchema).max(2))
      .optional(),
    /** Comma-separated site ids, to show the names of chosen sites. */
    ids: z
      .string()
      .max(25 * 100)
      .transform((value) => value.split(',').filter(Boolean))
      .pipe(z.array(objectIdSchema).max(100))
      .optional(),
  }),
};

export const advertiserDirectoryRouter: Router = Router();
advertiserDirectoryRouter.use(authorize({ roles: [Role.Advertiser] }));
advertiserDirectoryRouter.get(
  '/sites',
  validate(directorySchemas),
  h(async (req, res) => {
    const { query } = valid(req, directorySchemas);
    const { items, meta } = await listDirectory(query);
    ok(res, items, meta);
  }),
);

// ---------------------------------------------------------------------------------------------
// /api/v1/admin/campaigns (ADM-04)
// ---------------------------------------------------------------------------------------------

const adminListSchemas = { query: adminCampaignListQuerySchema };
const reasonSchemas = { ...idParams, body: adminReasonRequestSchema };

export const adminCampaignsRouter: Router = Router();
adminCampaignsRouter.use(authorize({ roles: [Role.Admin] }));
adminCampaignsRouter.get(
  '/',
  validate(adminListSchemas),
  h(async (req, res) => {
    const { query } = valid(req, adminListSchemas);
    const { items, meta } = await adminCampaigns.listCampaignsForAdmin(query);
    ok(res, items, meta);
  }),
);
adminCampaignsRouter.get(
  '/:id',
  validate(idParams),
  h(async (req, res) =>
    ok(res, await adminCampaigns.campaignDetailForAdmin(valid(req, idParams).params.id)),
  ),
);
// A/B tests of a campaign, read only (plan 13 D12).
addAdminCampaignExperimentRoutes(adminCampaignsRouter);
// Placement rules (plan 18): read by every admin, changed by the super admin.
addCampaignPlacementRoutes(adminCampaignsRouter);
adminCampaignsRouter.post(
  '/:id/pause',
  validate(reasonSchemas),
  h(async (req, res, next) => {
    const { params, body } = valid(req, reasonSchemas);
    await adminCampaigns.adminPauseCampaign(params.id, body.reason, requestContext(req));
    done(req, res, next);
  }),
);
adminCampaignsRouter.post(
  '/:id/stop',
  validate(reasonSchemas),
  h(async (req, res, next) => {
    const { params, body } = valid(req, reasonSchemas);
    await adminCampaigns.adminStopCampaign(params.id, body.reason, requestContext(req));
    done(req, res, next);
  }),
);
adminCampaignsRouter.post(
  '/:id/release',
  validate(idParams),
  h(async (req, res, next) => {
    await adminCampaigns.adminReleaseCampaign(valid(req, idParams).params.id, requestContext(req));
    done(req, res, next);
  }),
);

// ---------------------------------------------------------------------------------------------
// /api/v1/admin/ads (REV-01, ADM-04)
// ---------------------------------------------------------------------------------------------

const adminAdListSchemas = { query: adminAdListQuerySchema };
const approveSchemas = { ...idParams, body: approveAdRequestSchema };
const rejectSchemas = { ...idParams, body: rejectAdRequestSchema };
const bulkSchemas = { body: bulkApproveAdsRequestSchema };

export const adminAdsRouter: Router = Router();
adminAdsRouter.use(authorize({ roles: [Role.Admin] }));
adminAdsRouter.get(
  '/',
  validate(adminAdListSchemas),
  h(async (req, res) => {
    const { query } = valid(req, adminAdListSchemas);
    const { items, meta } = await adminAds.listAdsForAdmin(query);
    ok(res, items, meta);
  }),
);
adminAdsRouter.get(
  '/queue-count',
  h(async (_req, res) => ok(res, { count: await adminAds.countReviewQueue() })),
);
adminAdsRouter.post(
  '/bulk-approve',
  validate(bulkSchemas),
  h(async (req, res) => {
    const { body } = valid(req, bulkSchemas);
    ok(res, await adminAds.bulkApproveAds(body.ids, requestContext(req)));
  }),
);
adminAdsRouter.get(
  '/:id',
  validate(idParams),
  h(async (req, res) => ok(res, await adminAds.adDetailForAdmin(valid(req, idParams).params.id))),
);
adminAdsRouter.post(
  '/:id/check-link',
  validate(idParams),
  h(async (req, res) => ok(res, await adminAds.checkLandingLinks(valid(req, idParams).params.id))),
);
adminAdsRouter.post(
  '/:id/approve',
  validate(approveSchemas),
  h(async (req, res, next) => {
    const { params, body } = valid(req, approveSchemas);
    await adminAds.approveAd(params.id, body, requestContext(req));
    done(req, res, next);
  }),
);
adminAdsRouter.post(
  '/:id/reject',
  validate(rejectSchemas),
  h(async (req, res, next) => {
    const { params, body } = valid(req, rejectSchemas);
    await adminAds.rejectAd(params.id, body, requestContext(req));
    done(req, res, next);
  }),
);
adminAdsRouter.post(
  '/:id/pause',
  validate(reasonSchemas),
  h(async (req, res, next) => {
    const { params, body } = valid(req, reasonSchemas);
    await adminAds.holdAd(params.id, 'pause', body.reason, requestContext(req));
    done(req, res, next);
  }),
);
adminAdsRouter.post(
  '/:id/remove',
  validate(reasonSchemas),
  h(async (req, res, next) => {
    const { params, body } = valid(req, reasonSchemas);
    await adminAds.holdAd(params.id, 'archive', body.reason, requestContext(req));
    done(req, res, next);
  }),
);
adminAdsRouter.post(
  '/:id/release',
  validate(idParams),
  h(async (req, res, next) => {
    await adminAds.releaseAd(valid(req, idParams).params.id, requestContext(req));
    done(req, res, next);
  }),
);
