/** Shared fixtures of the plan 14 (M12) web tests: a fake API, limits, a campaign, a site, a unit. */
import type {
  AdUnitInfo,
  CampaignDetail,
  CampaignLimits,
  Me,
  PublicConfig,
  ReportMetrics,
  SiteInfo,
} from '@adspherio/shared';
import { QueryClientProvider } from '@tanstack/react-query';
import { render } from '@testing-library/react';
import type { ReactNode } from 'react';
import { MemoryRouter, RouterProvider, createMemoryRouter } from 'react-router';
import { vi } from 'vitest';

import { queryClient } from '@/lib/queryClient';
import { routes } from '@/router';

export const json = (data: unknown, meta?: unknown) =>
  Promise.resolve(Response.json({ success: true, data, ...(meta ? { meta } : {}) }));
export const fail = (status: number, error: unknown) =>
  Promise.resolve(Response.json({ success: false, error }, { status }));

export const me = (role: Me['role']): Me => ({
  id: '1',
  email: 'riya@example.com',
  name: 'Riya Sharma',
  phone: '+919876543210',
  role,
  status: 'active',
  isSuperAdmin: false,
  emailVerified: true,
  pendingEmail: null,
  twoFactorEnabled: true,
  twoFactorSetupRequired: false,
  rejection: null,
  suspension: null,
  createdAt: '2026-12-01T00:00:00.000Z',
});

export const limits = (over: Partial<CampaignLimits> = {}): CampaignLimits => ({
  floors: {
    bannerCpmPaise: 1_500,
    bannerCpcPaise: 200,
    videoCpmPaise: 4_000,
    cpvPaise: 50,
    nativeCpmPaise: 2_000,
    nativeCpcPaise: 250,
  },
  minCampaignBudgetPaise: 1_00_000,
  minDailyBudgetPaise: 20_000,
  bannerMaxBytes: 150 * 1024,
  videoMaxBytes: 30 * 1024 * 1024,
  videoMaxDurationSeconds: 60,
  nativeImageMaxBytes: 300 * 1024,
  nativeAdsEnabled: true,
  instreamVideoEnabled: true,
  interestTargetingEnabled: true,
  skipAfterSeconds: 5,
  cpvViewSeconds: 10,
  adPolicyVersion: '2026-12-08',
  ...over,
});

export const publicConfig = (over: Partial<PublicConfig> = {}): PublicConfig => ({
  supportEmail: 'support@adspherio.com',
  supportPhone: '+91 00000 00000',
  termsVersion: '2026-12-01',
  privacyVersion: '2026-12-01',
  minTopupPaise: 50_000,
  gstRateBps: 1_800,
  nativeAdsEnabled: true,
  instreamVideoEnabled: true,
  appsEnabled: false,
  ...over,
});

export const campaign = (over: Partial<CampaignDetail> = {}): CampaignDetail => ({
  id: 'c1',
  name: 'Diwali Sale',
  format: 'banner',
  pricingModel: 'cpm',
  bidPaise: 2_300,
  totalBudgetPaise: 5_00_000,
  dailyBudgetPaise: 50_000,
  spentPaise: 0,
  pacing: 'even',
  startAt: '2026-12-10T04:30:00.000Z',
  endAt: null,
  placement: {
    type: 'all',
    categorySlugs: [],
    siteIds: [],
    excludedCategorySlugs: [],
    videoPlacements: ['outstream', 'instream'],
    channels: ['web'],
    channelsSet: false,
  },
  targeting: {
    geoInclude: [],
    geoExclude: [],
    devices: [],
    os: [],
    languages: [],
    dayParts: [],
    frequencyCap: null,
    interests: [],
  },
  conversionGoalIds: [],
  status: 'draft',
  wizardStep: 'targeting',
  adminHold: null,
  ads: { total: 1, approved: 0, pendingReview: 0, rejected: 0, draft: 1 },
  submittedAt: null,
  completedAt: null,
  createdAt: '2026-12-08T00:00:00.000Z',
  updatedAt: '2026-12-08T00:00:00.000Z',
  statusHistory: [],
  ...over,
});

export const site = (over: Partial<SiteInfo> = {}): SiteInfo => ({
  id: 's1',
  publicId: 'site1',
  kind: 'web',
  domain: 'news.example.in',
  name: 'News',
  primaryCategory: 'sports',
  secondaryCategory: 'food',
  language: 'en',
  monthlyVisitors: null,
  description: null,
  status: 'approved',
  rejection: null,
  verification: {
    token: 't',
    method: 'meta_tag',
    verifiedAt: '2026-12-01T00:00:00Z',
    lastCheckedAt: null,
    lastCheckOk: true,
    failingSince: null,
    instructions: {
      metaTag: '',
      htmlFileUrl: '',
      htmlFileContent: '',
      dnsTxtName: '',
      dnsTxtValue: '',
    },
  },
  adsTxt: { status: 'unknown', lastCheckedAt: null, line: '' },
  categoryRules: { blocked: [], allowedSensitive: [] },
  blockedAdvertiserDomains: [],
  interests: [],
  lastImpressionAt: null,
  approvedAt: null,
  createdAt: '2026-12-01T00:00:00Z',
  adUnitCount: 1,
  app: null,
  ...over,
});

export const unit = (over: Partial<AdUnitInfo> = {}): AdUnitInfo => ({
  id: 'u1',
  siteId: 's1',
  publicId: 'unit1',
  name: 'Sidebar',
  format: 'banner',
  sizes: ['300x250'],
  placement: 'sidebar',
  noFill: { behavior: 'collapse', fallbackHtml: null },
  status: 'active',
  interests: [],
  native: null,
  video: null,
  interstitial: null,
  lastImpressionAt: null,
  createdAt: '2026-12-01T00:00:00Z',
  code: { kind: 'web', siteScript: 's', unitDiv: 'd', testUrl: 't', vastUrl: null },
  ...over,
});

export const metrics = (over: Partial<ReportMetrics> = {}): ReportMetrics => ({
  impressions: 1_200,
  viewableImpressions: 1_000,
  clicks: 25,
  videoStarts: 0,
  videoQ25: 0,
  videoQ50: 0,
  videoQ75: 0,
  videoCompletes: 0,
  videoViews: 0,
  videoSkips: 0,
  invalidImpressions: 0,
  invalidClicks: 0,
  spendPaise: 2_300,
  publisherRevenuePaise: 1_610,
  platformRevenuePaise: 0,
  requests: null,
  filled: null,
  ctr: 0.025,
  avgCpmPaise: 2_300,
  avgCpcPaise: 92,
  viewRate: null,
  ecpmPaise: 1_341.67,
  fillRate: null,
  invalidRate: 0,
  conversions: null,
  conversionValuePaise: null,
  conversionRate: null,
  costPerConversionPaise: null,
  roas: null,
  ...over,
});

export interface ApiCall {
  method: string;
  path: string;
  query: URLSearchParams;
  body: unknown;
}

/** Fake API: answers by path (the `extra` answer first); records every call. */
export function stubApi(
  role: Me['role'],
  extra: (call: ApiCall) => Promise<Response> | null = () => null,
  options: { limits?: CampaignLimits; publicConfig?: PublicConfig } = {},
) {
  const calls: ApiCall[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn((url: string, init?: RequestInit) => {
      const parsed = new URL(url, 'http://localhost');
      const call = {
        method: init?.method ?? 'GET',
        path: parsed.pathname.replace('/api/v1', ''),
        query: parsed.searchParams,
        body: typeof init?.body === 'string' ? (JSON.parse(init.body) as unknown) : undefined,
      };
      calls.push(call);
      const answer = extra(call);
      if (answer) return answer;
      if (call.path === '/auth/refresh')
        return json({ accessToken: 't', expiresAt: new Date(Date.now() + 900_000).toISOString() });
      if (call.path === '/me') return json(me(role));
      if (call.path === '/categories')
        return json([
          { slug: 'sports', name: 'Sports', sensitive: false, active: true, sortOrder: 1 },
          { slug: 'food', name: 'Food', sensitive: false, active: true, sortOrder: 2 },
          { slug: 'fashion', name: 'Fashion', sensitive: false, active: true, sortOrder: 3 },
        ]);
      if (call.path === '/advertiser/campaigns/limits') return json(options.limits ?? limits());
      if (call.path === '/public/config') return json(options.publicConfig ?? publicConfig());
      if (call.path === '/advertiser/conversions/goals') return json([]);
      // Placement rules (plan 18): none, unless a test answers these itself.
      const sitePlacements = /^\/admin\/sites\/([^/]+)\/placements$/.exec(call.path);
      if (sitePlacements) return json({ siteId: sitePlacements[1], shares: [], freePercent: 100 });
      // Auto ads (plan 19): no spaces, unless a test answers these itself.
      const autoAds = /^\/(?:admin|publisher)\/sites\/([^/]+)\/auto-ads$/.exec(call.path);
      if (autoAds && call.method === 'GET')
        return json({
          siteId: autoAds[1],
          enabled: true,
          slots: [],
          siteScript: `<script async src="https://ads.adspherio.com/tag.js" data-site="SITE${autoAds[1] ?? ''}"></script>`,
        });
      const campaignPlacement = /^\/admin\/campaigns\/([^/]+)\/placement$/.exec(call.path);
      if (campaignPlacement && call.method === 'GET')
        return json({
          campaignId: campaignPlacement[1],
          campaignName: 'Campaign',
          advertiserId: 'a1',
          advertiserName: 'Advertiser',
          campaignStatus: 'active',
          sites: { mode: 'all', siteIds: [], siteRefs: [] },
          shares: [],
          caps: [],
          note: null,
          hasRules: false,
          updatedAt: null,
        });
      if (call.path === '/advertiser/campaigns/estimate')
        return json({
          enoughData: false,
          impressionsPerDay: { low: 0, high: 0 },
          peoplePerDay: { low: 0, high: 0 },
          expected: null,
          notes: [],
        });
      return json({});
    }),
  );
  return calls;
}

/** The whole app at a path. */
export function renderAt(path: string) {
  const router = createMemoryRouter(routes, { initialEntries: [path] });
  render(
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
  return router;
}

/** One component with the query client and a router. */
export function renderWithProviders(children: ReactNode) {
  return render(
    <QueryClientProvider client={queryClient}>
      <MemoryRouter>{children}</MemoryRouter>
    </QueryClientProvider>,
  );
}

/** Text inside the shadow roots of the native previews. */
export const previewText = (container: ParentNode = document) =>
  [...container.querySelectorAll('[data-native-preview]')]
    .map((host) => host.shadowRoot?.textContent ?? '')
    .join(' | ');
