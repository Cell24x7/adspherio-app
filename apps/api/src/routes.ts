import { Router } from 'express';

import type { AppEnv } from '@/app';
import { advertiserProfileRouter, publisherProfileRouter } from '@/modules/accounts/profile.routes';
import { adminRouter } from '@/modules/admin/admin.routes';
import { adminAiRouter, advertiserAiRouter } from '@/modules/ai/ai.routes';
import {
  adminAdsRouter,
  adminCampaignsRouter,
  advertiserAdsRouter,
  advertiserCampaignsRouter,
  advertiserDirectoryRouter,
} from '@/modules/campaigns/campaign.routes';
import { adminCategoriesRouter, categoriesRouter } from '@/modules/categories/category.routes';
import { adminContactRouter, publicContactRouter } from '@/modules/contact/contact.routes';
import { advertiserConversionsRouter } from '@/modules/conversions/conversion.routes';
import {
  adminDashboardRouter,
  advertiserDashboardRouter,
  publisherDashboardRouter,
} from '@/modules/dashboard/dashboard.routes';
import { advertiserExperimentsRouter } from '@/modules/experiments/experiment.routes';
import { adminFraudRouter } from '@/modules/fraud/fraud.routes';
import { adminFinanceRouter } from '@/modules/finance/finance.routes';
import { geoRouter } from '@/modules/geo/geo.routes';
import { adminKycRouter, publisherKycRouter } from '@/modules/kyc/kyc.routes';
import { adminPayoutsRouter, publisherPayoutsRouter } from '@/modules/payouts/payout.routes';
import { adminRefundsRouter, advertiserRefundsRouter } from '@/modules/refunds/refund.routes';
import { reportLinksRouter, reportsRouter } from '@/modules/reports/reports.routes';
import { publicSellersRouter } from '@/modules/sellers/sellers.routes';
import { adminSettingsRouter, publicRouter } from '@/modules/settings/settings.routes';
import { adminSocialRouter, advertiserSocialRouter } from '@/modules/social/social.routes';
import { publisherAppsRouter } from '@/modules/sites/app.routes';
import {
  adminSitesRouter,
  publisherSitesRouter,
  publisherUnitsRouter,
} from '@/modules/sites/site.routes';
import { walletRouter } from '@/modules/wallet/wallet.routes';
import { createAuthRouter } from '@/modules/auth/auth.routes';
import { meRouter } from '@/modules/me/me.routes';
import { notificationsRouter } from '@/modules/notifications/notification.routes';
import { createSystemRouter, isSystemMounted } from '@/modules/system/system.routes';
import { createUploadsRouter } from '@/modules/uploads/uploads.routes';

export interface ApiRouterOptions {
  appEnv: AppEnv;
  metricsToken: string | undefined;
  /** Web app origins (CORS allowlist), also used by the CSRF check. */
  allowedOrigins: ReadonlySet<string>;
}

/** All versioned API routes, mounted at /api/v1. */
export function createApiRouter({
  appEnv,
  metricsToken,
  allowedOrigins,
}: ApiRouterOptions): Router {
  const router = Router();
  router.use('/auth', createAuthRouter(allowedOrigins));
  router.use('/me', meRouter);
  router.use('/notifications', notificationsRouter);
  router.use('/advertiser/profile', advertiserProfileRouter);
  router.use('/publisher/profile', publisherProfileRouter);
  router.use('/advertiser/dashboard', advertiserDashboardRouter);
  router.use('/publisher/dashboard', publisherDashboardRouter);
  router.use('/admin/dashboard', adminDashboardRouter);
  router.use('/advertiser/refunds', advertiserRefundsRouter);
  router.use('/publisher/kyc', publisherKycRouter);
  router.use('/publisher/payouts', publisherPayoutsRouter);
  router.use('/admin/refunds', adminRefundsRouter);
  router.use('/admin/kyc', adminKycRouter);
  router.use('/admin/payouts', adminPayoutsRouter);
  router.use('/admin/finance', adminFinanceRouter);
  router.use('/advertiser/wallet', walletRouter);
  router.use('/advertiser/campaigns', advertiserCampaignsRouter);
  router.use('/advertiser/ads', advertiserAdsRouter);
  router.use('/advertiser/directory', advertiserDirectoryRouter);
  router.use('/advertiser/conversions', advertiserConversionsRouter);
  router.use('/advertiser/experiments', advertiserExperimentsRouter);
  router.use('/advertiser/ai', advertiserAiRouter);
  router.use('/advertiser/social', advertiserSocialRouter);
  router.use('/admin/campaigns', adminCampaignsRouter);
  router.use('/admin/ads', adminAdsRouter);
  router.use('/admin/settings', adminSettingsRouter);
  router.use('/admin/ai', adminAiRouter);
  router.use('/admin/social', adminSocialRouter);
  router.use('/admin/sites', adminSitesRouter);
  router.use('/admin/categories', adminCategoriesRouter);
  router.use('/admin/contact-messages', adminContactRouter);
  router.use('/admin/fraud', adminFraudRouter);
  router.use('/publisher/sites', publisherSitesRouter);
  router.use('/publisher/units', publisherUnitsRouter);
  router.use('/publisher/apps', publisherAppsRouter);
  router.use('/categories', categoriesRouter);
  router.use('/geo', geoRouter);
  router.use('/reports', reportsRouter);
  router.use('/admin', adminRouter);
  router.use('/public', publicRouter);
  router.use('/public/report-links', reportLinksRouter);
  // Plan 08: the public website's contact form and sellers.json
  router.use('/public', publicContactRouter);
  router.use('/public', publicSellersRouter);
  if (isSystemMounted(appEnv)) {
    router.use('/system', createSystemRouter(appEnv, metricsToken));
  }
  router.use('/uploads', createUploadsRouter(appEnv));
  return router;
}
