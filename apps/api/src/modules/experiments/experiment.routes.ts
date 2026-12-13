/**
 * A/B test routes (ABT-01, plan 13 Batch 1 step 3):
 * - GET/POST /api/v1/advertiser/campaigns/:id/experiments (mounted on the campaigns router)
 * - GET/PATCH /api/v1/advertiser/experiments/:id, POST …/:id/{pause,resume,stop,apply}
 * - GET /api/v1/admin/campaigns/:id/experiments (read only)
 * Every change is rate limited per user (`LIMITS.experimentActionsPerUser`).
 */
import {
  Role,
  createExperimentRequestSchema,
  objectIdSchema,
  updateExperimentRequestSchema,
} from '@adspherio/shared';
import { Router, type RequestHandler } from 'express';
import { z } from 'zod';

import { created, ok } from '@/lib/http';
import { LIMITS, rateLimit } from '@/lib/rateLimit';
import { requestContext } from '@/lib/requestContext';
import { authOf, authorize } from '@/middleware/auth';
import { valid, validate } from '@/middleware/validate';

import * as experiments from './experiment.service';

const h = (fn: RequestHandler) => fn;
const idParams = { params: z.strictObject({ id: objectIdSchema }) };
const createSchemas = { ...idParams, body: createExperimentRequestSchema };
const updateSchemas = { ...idParams, body: updateExperimentRequestSchema };
const actionLimit = rateLimit(LIMITS.experimentActionsPerUser, (req) => authOf(req).userId);

/** Adds the campaign's experiment routes to the advertiser campaigns router (role checked there). */
export function addCampaignExperimentRoutes(router: Router): void {
  router.get(
    '/:id/experiments',
    validate(idParams),
    h(async (req, res) => {
      const { params } = valid(req, idParams);
      ok(res, await experiments.listExperiments(authOf(req).userId, params.id));
    }),
  );
  router.post(
    '/:id/experiments',
    actionLimit,
    validate(createSchemas),
    h(async (req, res) => {
      const { params, body } = valid(req, createSchemas);
      created(
        res,
        await experiments.startExperiment(authOf(req).userId, params.id, body, requestContext(req)),
      );
    }),
  );
}

/** Adds the read-only list to the admin campaigns router (role checked there). */
export function addAdminCampaignExperimentRoutes(router: Router): void {
  router.get(
    '/:id/experiments',
    validate(idParams),
    h(async (req, res) =>
      ok(res, await experiments.listExperimentsForAdmin(valid(req, idParams).params.id)),
    ),
  );
}

export const advertiserExperimentsRouter: Router = Router();
advertiserExperimentsRouter.use(authorize({ roles: [Role.Advertiser] }));
advertiserExperimentsRouter.get(
  '/:id',
  validate(idParams),
  h(async (req, res) => {
    const { params } = valid(req, idParams);
    ok(res, await experiments.getExperiment(authOf(req).userId, params.id));
  }),
);
advertiserExperimentsRouter.patch(
  '/:id',
  actionLimit,
  validate(updateSchemas),
  h(async (req, res) => {
    const { params, body } = valid(req, updateSchemas);
    ok(
      res,
      await experiments.updateExperiment(authOf(req).userId, params.id, body, requestContext(req)),
    );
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

advertiserExperimentsRouter.post(
  '/:id/pause',
  actionLimit,
  validate(idParams),
  action(experiments.pauseExperiment),
);
advertiserExperimentsRouter.post(
  '/:id/resume',
  actionLimit,
  validate(idParams),
  action(experiments.resumeExperiment),
);
advertiserExperimentsRouter.post(
  '/:id/stop',
  actionLimit,
  validate(idParams),
  action(experiments.stopExperimentByAdvertiser),
);
advertiserExperimentsRouter.post(
  '/:id/apply',
  actionLimit,
  validate(idParams),
  action(experiments.applyWinner),
);
