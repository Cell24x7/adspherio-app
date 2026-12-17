/**
 * Instagram, Facebook and Google routes (M15, plan 17):
 * - /api/v1/advertiser/social: status, create a social campaign, its channel fields, channel
 *   stats. 404 unless both switches are on (S2). Status changes, budget, dates and targeting use
 *   the usual /advertiser/campaigns routes.
 * - /api/v1/admin/social: switch status (always), and with SOCIAL_ADS_ENABLED the connection
 *   (OAuth start and callback, refresh, disconnect), health, child accounts, the review of search
 *   text ads, and the fake provider's controls (fake mode outside production only).
 */
import {
  Role,
  createSocialCampaignRequestSchema,
  fakeSimulateRequestSchema,
  oauthCallbackRequestSchema,
  objectIdSchema,
  socialChannelParamsSchema,
  socialStatsQuerySchema,
  socialTextReviewRequestSchema,
  updateSocialSettingsRequestSchema,
} from '@adspherio/shared';
import { Router, type RequestHandler } from 'express';
import { z } from 'zod';

import { env } from '@/config/env';
import { notFound } from '@/lib/errors';
import { created, ok } from '@/lib/http';
import { requestContext } from '@/lib/requestContext';
import { authOf, authorize } from '@/middleware/auth';
import { valid, validate } from '@/middleware/validate';
import { audit } from '@/modules/audit/audit.service';
import { ownCampaign, toCampaignDetail } from '@/modules/campaigns/campaign.service';

import * as connections from './connection.service';
import * as socialCampaigns from './social.campaigns';
import { isSocialCampaign } from './social.info';
import { channelStats } from './social.stats';
import { requireSocialActive, requireSocialEnv } from './social.switch';

const h = (fn: RequestHandler) => fn;
const idParams = { params: z.strictObject({ id: objectIdSchema }) };
const channelParams = { params: socialChannelParamsSchema };

// ---------------------------------------------------------------------------------------------
// /api/v1/advertiser/social
// ---------------------------------------------------------------------------------------------

const createSchemas = { body: createSocialCampaignRequestSchema };
const settingsSchemas = { ...idParams, body: updateSocialSettingsRequestSchema };
const statsSchemas = { query: socialStatsQuerySchema };

export const advertiserSocialRouter: Router = Router();
// Invisible while off (S2): 404 before anything else.
advertiserSocialRouter.use(requireSocialActive);
advertiserSocialRouter.use(authorize({ roles: [Role.Advertiser] }));
advertiserSocialRouter.get(
  '/status',
  h(async (_req, res) => {
    ok(res, await socialCampaigns.socialStatus());
  }),
);
advertiserSocialRouter.post(
  '/campaigns',
  validate(createSchemas),
  h(async (req, res) => {
    const { body } = valid(req, createSchemas);
    created(
      res,
      await socialCampaigns.createSocialCampaign(authOf(req).userId, body, requestContext(req)),
    );
  }),
);
advertiserSocialRouter.get(
  '/campaigns/:id',
  validate(idParams),
  h(async (req, res) => {
    const { params } = valid(req, idParams);
    const campaign = await ownCampaign(authOf(req).userId, params.id);
    if (!isSocialCampaign(campaign)) throw notFound('Campaign not found');
    ok(res, await toCampaignDetail(campaign));
  }),
);
advertiserSocialRouter.put(
  '/campaigns/:id/settings',
  validate(settingsSchemas),
  h(async (req, res) => {
    const { params, body } = valid(req, settingsSchemas);
    ok(
      res,
      await socialCampaigns.updateSocialSettings(
        authOf(req).userId,
        params.id,
        body,
        requestContext(req),
      ),
    );
  }),
);
advertiserSocialRouter.get(
  '/stats',
  validate(statsSchemas),
  h(async (req, res) => {
    const { query } = valid(req, statsSchemas);
    ok(res, await channelStats(authOf(req).userId, query.from, query.to));
  }),
);

// ---------------------------------------------------------------------------------------------
// /api/v1/admin/social
// ---------------------------------------------------------------------------------------------

const callbackSchemas = { ...channelParams, body: oauthCallbackRequestSchema };
const reviewSchemas = { ...idParams, body: socialTextReviewRequestSchema };
const accountsSchemas = {
  query: z.strictObject({ channel: socialChannelParamsSchema.shape.channel.optional() }),
};
const simulateSchemas = { body: fakeSimulateRequestSchema };
/** Plan 17 security fixes L1: connecting, refreshing and disconnecting a channel is the super admin's. */
const superAdmin = authorize({ roles: [Role.Admin], superAdmin: true });

export const adminSocialRouter: Router = Router();
adminSocialRouter.use(authorize({ roles: [Role.Admin] }));
/** The switches, always (the admin set-up page shows why social ads are off). */
adminSocialRouter.get(
  '/status',
  h(async (_req, res) => {
    ok(res, await socialCampaigns.socialStatus());
  }),
);
adminSocialRouter.use(requireSocialEnv);
adminSocialRouter.get(
  '/connections',
  h(async (_req, res) => {
    ok(res, await connections.listConnections());
  }),
);
/** S4 health page: token expiry, errors, rate-limit use, last job runs. */
adminSocialRouter.get(
  '/health',
  h(async (_req, res) => {
    ok(res, await connections.listConnections());
  }),
);
adminSocialRouter.post(
  '/connections/:channel/start',
  superAdmin,
  validate(channelParams),
  h(async (req, res) => {
    const { params } = valid(req, channelParams);
    ok(res, await connections.startConnection(params.channel, requestContext(req)));
  }),
);
adminSocialRouter.post(
  '/connections/:channel/callback',
  superAdmin,
  validate(callbackSchemas),
  h(async (req, res) => {
    const { params, body } = valid(req, callbackSchemas);
    ok(res, await connections.finishConnection(params.channel, body, requestContext(req)));
  }),
);
adminSocialRouter.post(
  '/connections/:channel/refresh',
  superAdmin,
  validate(channelParams),
  h(async (req, res) => {
    const { params } = valid(req, channelParams);
    const outcome = await connections.refreshConnection(params.channel, {
      force: true,
      ctx: requestContext(req),
    });
    ok(res, { outcome, connections: await connections.listConnections() });
  }),
);
adminSocialRouter.delete(
  '/connections/:channel',
  superAdmin,
  validate(channelParams),
  h(async (req, res) => {
    const { params } = valid(req, channelParams);
    ok(res, await connections.disconnect(params.channel, requestContext(req)));
  }),
);
adminSocialRouter.get(
  '/accounts',
  validate(accountsSchemas),
  h(async (req, res) => {
    const { query } = valid(req, accountsSchemas);
    ok(res, await connections.listChildAccounts(query.channel));
  }),
);
adminSocialRouter.get(
  '/stats',
  validate(statsSchemas),
  h(async (req, res) => {
    const { query } = valid(req, statsSchemas);
    ok(res, await channelStats(null, query.from, query.to));
  }),
);
adminSocialRouter.post(
  '/campaigns/:id/review',
  validate(reviewSchemas),
  h(async (req, res) => {
    const { params, body } = valid(req, reviewSchemas);
    ok(res, await socialCampaigns.reviewSearchText(params.id, body, requestContext(req)));
  }),
);

/** The fake channel's controls for local use and e2e (S3). Never in production or live mode. */
const fakeControls: RequestHandler = (_req, _res, next) => {
  next(
    env.SOCIAL_PROVIDER_MODE === 'fake' && env.APP_ENV !== 'production' ? undefined : notFound(),
  );
};
adminSocialRouter.post(
  '/fake/simulate',
  fakeControls,
  validate(simulateSchemas),
  h(async (req, res) => {
    const { body } = valid(req, simulateSchemas);
    const fake = await import('./providers/fake');
    let result: unknown = null;
    if (body.action === 'accrue')
      result = await fake.accrue({
        hours: body.hours,
        ...(body.at ? { at: new Date(body.at) } : {}),
      });
    else if (body.action === 'review')
      await fake.review(body.externalCampaignId, body.status, body.reason);
    else if (body.action === 'status')
      await fake.setChannelStatus(body.externalCampaignId, body.status);
    else
      await fake.failNext({
        code: body.error,
        times: body.times,
        ...(body.channel ? { channel: body.channel } : {}),
        ...(body.operation ? { operation: body.operation } : {}),
      });
    await audit(requestContext(req), {
      action: 'social.fake_simulate',
      targetType: 'social_connection',
      after: { action: body.action },
    });
    ok(res, { done: true, result });
  }),
);
