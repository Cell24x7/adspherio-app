import { Role } from '@adspherio/shared';
import { Router, type RequestHandler } from 'express';

import { ok } from '@/lib/http';
import { authOf, authorize } from '@/middleware/auth';

import { adminDashboard, advertiserDashboard, publisherDashboard } from './dashboard.service';

const noCache: RequestHandler = (_req, res, next) => {
  res.setHeader('Cache-Control', 'private, no-cache');
  next();
};

/** GET /api/v1/advertiser/dashboard (RPT-07). */
export const advertiserDashboardRouter: Router = Router();
advertiserDashboardRouter.use(authorize({ roles: [Role.Advertiser] }), noCache);
advertiserDashboardRouter.get('/', (async (req, res) => {
  ok(res, await advertiserDashboard(authOf(req).userId));
}) as RequestHandler);

/** GET /api/v1/publisher/dashboard (PUB-06). */
export const publisherDashboardRouter: Router = Router();
publisherDashboardRouter.use(authorize({ roles: [Role.Publisher] }), noCache);
publisherDashboardRouter.get('/', (async (req, res) => {
  ok(res, await publisherDashboard(authOf(req).userId));
}) as RequestHandler);

/** GET /api/v1/admin/dashboard (ADM-01). */
export const adminDashboardRouter: Router = Router();
adminDashboardRouter.use(authorize({ roles: [Role.Admin] }), noCache);
adminDashboardRouter.get('/', (async (_req, res) => {
  ok(res, await adminDashboard());
}) as RequestHandler);
