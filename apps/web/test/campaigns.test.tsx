import type { CampaignDetail, DayPart, Me } from '@adspherio/shared';
import { QueryClientProvider } from '@tanstack/react-query';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { RouterProvider, createMemoryRouter } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { resetSessionForTests } from '@/lib/auth/session';
import { queryClient } from '@/lib/queryClient';
import { DayPartEditor } from '@/pages/campaigns/TargetingEditor';
import { routes } from '@/router';

const me = (role: Me['role']): Me => ({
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
const json = (data: unknown, meta?: unknown) =>
  Promise.resolve(Response.json({ success: true, data, ...(meta ? { meta } : {}) }));

const limits = {
  floors: { bannerCpmPaise: 1_500, bannerCpcPaise: 200, videoCpmPaise: 4_000, cpvPaise: 50 },
  minCampaignBudgetPaise: 1_00_000,
  minDailyBudgetPaise: 20_000,
  bannerMaxBytes: 150 * 1024,
  videoMaxBytes: 30 * 1024 * 1024,
  videoMaxDurationSeconds: 60,
  skipAfterSeconds: 5,
  cpvViewSeconds: 10,
  adPolicyVersion: '2026-12-08',
};

const campaign = (overrides: Partial<CampaignDetail> = {}): CampaignDetail => ({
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
    excludedCategorySlugs: ['games'],
    videoPlacements: ['outstream', 'instream'],
    channels: ['web'],
    channelsSet: false,
  },
  targeting: {
    geoInclude: [{ level: 'country', code: 'IN', label: 'India' }],
    geoExclude: [{ level: 'state', code: 'IN-JK', label: 'Jammu and Kashmir' }],
    devices: ['mobile'],
    os: [],
    languages: [],
    dayParts: [{ days: [1, 2, 3, 4, 5], startMinute: 540, endMinute: 1_080 }],
    frequencyCap: { count: 3, periodHours: 24 },
    interests: [],
  },
  conversionGoalIds: [],
  status: 'draft',
  wizardStep: 'review',
  adminHold: null,
  ads: { total: 1, approved: 0, pendingReview: 0, rejected: 0, draft: 1 },
  submittedAt: null,
  completedAt: null,
  createdAt: '2026-12-08T00:00:00.000Z',
  updatedAt: '2026-12-08T00:00:00.000Z',
  statusHistory: [
    { status: 'draft', at: '2026-12-08T00:00:00.000Z', reason: null, note: null, byAdmin: false },
  ],
  ...overrides,
});

/** Fake API: answers by path; records every call. */
function stubApi(
  role: Me['role'],
  extra: (method: string, path: string, body: unknown) => Promise<Response> | null,
) {
  const calls: { method: string; path: string; body: unknown }[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn((url: string, init?: RequestInit) => {
      const method = init?.method ?? 'GET';
      const path = new URL(url, 'http://localhost').pathname.replace('/api/v1', '');
      const body = typeof init?.body === 'string' ? (JSON.parse(init.body) as unknown) : undefined;
      calls.push({ method, path, body });
      const answer = extra(method, path, body);
      if (answer) return answer;
      if (path === '/auth/refresh')
        return json({ accessToken: 't', expiresAt: new Date(Date.now() + 900_000).toISOString() });
      if (path === '/me') return json(me(role));
      if (path === '/categories')
        return json([
          { slug: 'fashion', name: 'Fashion', sensitive: false, active: true, sortOrder: 1 },
          { slug: 'games', name: 'Games', sensitive: false, active: true, sortOrder: 2 },
        ]);
      if (path === '/advertiser/campaigns/limits') return json(limits);
      if (path === '/advertiser/conversions/goals') return json([]);
      return json({});
    }),
  );
  return calls;
}

function renderAt(path: string) {
  const router = createMemoryRouter(routes, { initialEntries: [path] });
  render(
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
  return router;
}

beforeEach(() => {
  resetSessionForTests();
  queryClient.clear();
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('create campaign wizard (CMP-02)', () => {
  it('step 1 shows the floor, uses the suggested bid and creates the draft', async () => {
    const calls = stubApi('advertiser', (method, path) => {
      if (method === 'POST' && path === '/advertiser/campaigns')
        return json(
          campaign({
            wizardStep: 'ads',
            ads: { total: 0, approved: 0, pendingReview: 0, rejected: 0, draft: 0 },
          }),
        );
      if (path === '/advertiser/campaigns/c1')
        return json(
          campaign({
            wizardStep: 'ads',
            ads: { total: 0, approved: 0, pendingReview: 0, rejected: 0, draft: 0 },
          }),
        );
      if (path === '/advertiser/campaigns/c1/ads') return json([]);
      return null;
    });
    const user = userEvent.setup();
    const router = renderAt('/advertiser/campaigns/new');
    expect(await screen.findByRole('heading', { name: 'New campaign' })).toBeTruthy();
    expect(await screen.findByText(/Minimum ₹15.00\. Suggested ₹23.00/)).toBeTruthy();

    await user.type(screen.getByLabelText('Campaign name'), 'Diwali Sale');
    await user.click(screen.getByRole('button', { name: 'Use suggested' }));
    await user.click(screen.getByRole('button', { name: 'Save and continue' }));

    await waitFor(() =>
      expect(router.state.location.pathname).toBe('/advertiser/campaigns/c1/setup'),
    );
    expect(
      calls.find((call) => call.method === 'POST' && call.path === '/advertiser/campaigns')?.body,
    ).toEqual({
      name: 'Diwali Sale',
      format: 'banner',
      pricingModel: 'cpm',
      bidPaise: 2_300,
    });
    expect(await screen.findByText('No ads yet.')).toBeTruthy();
    expect(
      screen.getByRole<HTMLButtonElement>('button', { name: 'Save and continue' }).disabled,
    ).toBe(true);
  });

  it('review step: summary, low wallet warning, submit', async () => {
    let submitted = false;
    const calls = stubApi('advertiser', (method, path) => {
      if (path === '/advertiser/campaigns/c1')
        return json(campaign(submitted ? { status: 'pending_review' } : {}));
      if (path === '/advertiser/campaigns/c1/ads') return json([]);
      if (path === '/advertiser/wallet')
        return json({
          availablePaise: 10_000,
          paidPaise: 10_000,
          promoPaise: 0,
          heldPaise: 0,
          refundablePaise: 10_000,
          reservedTodayPaise: 0,
          lowBalanceAlertPaise: null,
        });
      if (method === 'POST' && path === '/advertiser/campaigns/c1/submit') {
        submitted = true;
        return json(campaign({ status: 'pending_review' }));
      }
      return null;
    });
    const user = userEvent.setup();
    const router = renderAt('/advertiser/campaigns/c1/setup');
    expect(await screen.findByText('Review and submit')).toBeTruthy();
    expect(screen.getByText('India, except Jammu and Kashmir')).toBeTruthy();
    expect(screen.getByText('Mon–Fri 9 AM–6 PM')).toBeTruthy();
    expect(screen.getByText('3 per person per day')).toBeTruthy();
    expect(await screen.findByText('Your wallet is low')).toBeTruthy();

    await user.click(screen.getByRole('button', { name: 'Submit for review' }));
    await waitFor(() => expect(router.state.location.pathname).toBe('/advertiser/campaigns/c1'));
    expect(
      calls.some(
        (call) => call.method === 'POST' && call.path === '/advertiser/campaigns/c1/submit',
      ),
    ).toBe(true);
    expect(await screen.findByText('In review', { selector: 'p' })).toBeTruthy();
  });
});

describe('days and hours grid (TGT-03)', () => {
  it('applies a preset and toggles single hours', async () => {
    const user = userEvent.setup();
    const changes: DayPart[][] = [];
    render(<DayPartEditor value={[]} onChange={(value) => changes.push(value)} />);
    await user.click(screen.getByRole('button', { name: 'Weekdays only' }));
    expect(changes.at(-1)).toEqual([{ days: [1, 2, 3, 4, 5], startMinute: 0, endMinute: 1_440 }]);
    expect(screen.getByText('Mon–Fri all day (India time)')).toBeTruthy();
    await user.click(screen.getByRole('button', { name: 'Mon 0:00' }));
    expect(changes.at(-1)).toEqual([
      { days: [1], startMinute: 60, endMinute: 1_440 },
      { days: [2, 3, 4, 5], startMinute: 0, endMinute: 1_440 },
    ]);
  });
});

describe('admin ad review (REV-01)', () => {
  it('lists the queue oldest first and approves several at once', async () => {
    const ad = (id: string, name: string) => ({
      id,
      campaignId: 'c1',
      name,
      format: 'banner',
      status: 'pending_review',
      banners: [],
      video: null,
      landingUrl: 'https://shop.example',
      landingDomain: 'shop.example',
      altText: 'x',
      categorySlug: 'fashion',
      policyAcceptedAt: '2026-12-08T00:00:00Z',
      review: null,
      pendingChange: null,
      adminHold: null,
      pausedBy: null,
      submittedAt: '2026-12-08T00:00:00Z',
      createdAt: '2026-12-08T00:00:00Z',
      updatedAt: '2026-12-08T00:00:00Z',
      advertiser: { id: 'u1', name: 'Riya', email: 'r@x.com', businessName: 'Shree Fashion' },
      campaign: { id: 'c1', name: 'Diwali', status: 'pending_review' },
      queuedAt: '2026-12-08T00:00:00Z',
      isChange: false,
    });
    const calls = stubApi('admin', (method, path) => {
      if (method === 'GET' && path === '/admin/ads')
        return json([ad('a1', 'First ad'), ad('a2', 'Second ad')], {
          page: 1,
          limit: 20,
          total: 2,
          totalPages: 1,
        });
      if (path === '/admin/ads/bulk-approve') return json({ approved: ['a1', 'a2'], failed: [] });
      return null;
    });
    const user = userEvent.setup();
    renderAt('/admin/ads');
    expect(await screen.findByText('First ad')).toBeTruthy();
    expect(screen.getAllByText('Shree Fashion')).toHaveLength(2);
    await user.click(screen.getByRole('checkbox', { name: 'Select all' }));
    await user.click(screen.getByRole('button', { name: /Approve 2/ }));
    await user.click(await screen.findByRole('button', { name: 'Approve' }));
    await waitFor(() =>
      expect(calls.find((call) => call.path === '/admin/ads/bulk-approve')?.body).toEqual({
        ids: ['a1', 'a2'],
      }),
    );
  });
});
