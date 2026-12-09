/** Plan 09 batch 2: report pages, dashboards and the fraud dashboard. */
import type { Me, ReportMetrics, ReportResult } from '@adspherio/shared';
import { QueryClientProvider } from '@tanstack/react-query';
import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { RouterProvider, createMemoryRouter } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { resetSessionForTests } from '@/lib/auth/session';
import { queryClient } from '@/lib/queryClient';
import { routes } from '@/router';

const user = (role: Me['role']): Me => ({
  id: '1',
  email: `${role}@example.com`,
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

const json = (data: unknown, status = 200) =>
  Promise.resolve(Response.json({ success: true, data }, { status }));

const metrics = (over: Partial<ReportMetrics> = {}): ReportMetrics => ({
  impressions: 1_200,
  viewableImpressions: 1_000,
  clicks: 25,
  videoStarts: 0,
  videoQ25: 0,
  videoQ50: 0,
  videoQ75: 0,
  videoCompletes: 0,
  videoViews: 0,
  invalidImpressions: 40,
  invalidClicks: 3,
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
  invalidRate: 0.032,
  ...over,
});

const report = (over: Partial<ReportResult> = {}): ReportResult => ({
  groupBy: 'campaign',
  from: '2026-12-02',
  to: '2026-12-08',
  rows: [{ key: 'c1', label: 'Winter Sale', ...metrics() }],
  totals: metrics(),
  meta: { page: 1, limit: 25, total: 1, totalPages: 1 },
  lastUpdated: '2026-12-08T05:00:00.000Z',
  ...over,
});

const calls: { url: string; init?: RequestInit }[] = [];
function mockApi(me: Me, extra: (url: string, init?: RequestInit) => Promise<Response> | null) {
  vi.stubGlobal(
    'fetch',
    vi.fn((url: string, init?: RequestInit) => {
      calls.push({ url, ...(init ? { init } : {}) });
      if (url.endsWith('/auth/refresh'))
        return json({ accessToken: 't', expiresAt: new Date(Date.now() + 900_000).toISOString() });
      if (url.endsWith('/me')) return json(me);
      if (url.endsWith('/me/summary')) return json({ wallet: { availablePaise: 0 } });
      if (url.includes('/notifications/unread-count')) return json({ unread: 0 });
      return extra(url, init) ?? json([]);
    }),
  );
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
  calls.length = 0;
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('advertiser reports (RPT-02)', () => {
  it('shows KPIs, the breakdown table, invalid traffic filtered and last updated', async () => {
    mockApi(user('advertiser'), (url) => (url.includes('/reports?') ? json(report()) : null));
    renderAt('/advertiser/reports');
    expect(await screen.findByRole('heading', { name: 'Reports' })).toBeTruthy();
    expect(await screen.findByText('Winter Sale')).toBeTruthy();
    expect(screen.getAllByText('2.5%').length).toBeGreaterThan(0);
    expect(screen.getAllByText('₹23.00').length).toBeGreaterThan(0);
    expect(
      screen.getByText(/invalid impressions and clicks were filtered out and never charged/),
    ).toBeTruthy();
    expect(screen.getByText(/data can be 1–2 minutes behind/)).toBeTruthy();
    const reportCalls = calls.filter((call) => call.url.includes('/reports?'));
    expect(reportCalls.some((call) => call.url.includes('groupBy=campaign'))).toBe(true);
    expect(reportCalls.some((call) => call.url.includes('groupBy=date'))).toBe(true);
  });

  it('switches the breakdown tab', async () => {
    mockApi(user('advertiser'), (url) =>
      url.includes('/reports?') && url.includes('groupBy=device')
        ? json(
            report({ groupBy: 'device', rows: [{ key: 'mobile', label: 'Mobile', ...metrics() }] }),
          )
        : url.includes('/reports?')
          ? json(report())
          : null,
    );
    renderAt('/advertiser/reports');
    await screen.findByText('Winter Sale');
    await userEvent.click(screen.getByRole('tab', { name: 'Device' }));
    expect(await screen.findByText('Mobile')).toBeTruthy();
  });
});

describe('publisher home (PUB-06)', () => {
  it('shows estimated earnings, the balance and alerts', async () => {
    mockApi(user('publisher'), (url) => {
      if (url.endsWith('/publisher/dashboard'))
        return json({
          earnings: {
            todayPaise: 1_610,
            yesterdayPaise: 2_000,
            last7Paise: 9_000,
            monthPaise: 20_000,
          },
          last7: { impressions: 5_000, clicks: 90, ctr: 0.018, ecpmPaise: 1_800, fillRate: 0.62 },
          last30: [],
          topSites: [
            { id: 's1', label: 'technewsdaily.example', earningsPaise: 9_000, impressions: 5_000 },
          ],
          topUnits: [],
          balance: { pendingPaise: 20_000, availablePaise: 0, onHoldPaise: 0, paidPaise: 0 },
          alerts: [
            {
              kind: 'kyc_needed',
              level: 'info',
              text: 'Add your PAN and bank details (KYC) before your first payout.',
              link: '/settings',
            },
          ],
          lastUpdated: '2026-12-08T05:00:00.000Z',
        });
      if (url.endsWith('/publisher/sites')) return json([]);
      return null;
    });
    renderAt('/publisher');
    expect(await screen.findByText('₹16.10')).toBeTruthy();
    expect(screen.getByText('62%')).toBeTruthy();
    expect(screen.getByText('technewsdaily.example')).toBeTruthy();
    expect(screen.getByText(/before your first payout/)).toBeTruthy();
  });
});

describe('fraud dashboard (FRD-06)', () => {
  it('lists open alerts and holds a publisher’s earnings', async () => {
    mockApi(user('admin'), (url, init) => {
      if (url.includes('/admin/fraud/overview'))
        return json({
          days: 7,
          totals: {
            impressions: 120,
            invalidImpressions: 100,
            clicks: 4,
            invalidClicks: 9,
            invalidRate: 0.45,
          },
          trend: [],
          sites: [
            {
              id: 's1',
              label: 'spammy.example',
              publisherId: 'p1',
              status: 'approved',
              impressions: 120,
              invalidImpressions: 100,
              clicks: 4,
              invalidClicks: 9,
              invalidRate: 0.45,
            },
          ],
          publishers: [
            {
              id: 'p1',
              label: 'Spammy Media',
              impressions: 120,
              invalidImpressions: 100,
              clicks: 4,
              invalidClicks: 9,
              invalidRate: 0.45,
              earningsHold: null,
            },
          ],
          suspiciousIps: [
            { ipHash: 'abcdef123456', invalidEvents: 100, reasons: ['datacenter_ip'], sites: 1 },
          ],
          alerts: [
            {
              id: 'a1',
              type: 'ivt_spike',
              severity: 'high',
              siteId: 's1',
              site: 'spammy.example',
              metrics: { invalidPercent: 45 },
              status: 'open',
              createdAt: '2026-12-08T05:00:00.000Z',
            },
          ],
        });
      if (url.includes('/earnings-hold') && init?.method === 'POST')
        return Promise.resolve(new Response(null, { status: 204 }));
      return null;
    });
    renderAt('/admin/fraud');
    expect(await screen.findByText('Invalid traffic spike')).toBeTruthy();
    expect(screen.getAllByText('45%', { exact: false }).length).toBeGreaterThan(0);
    expect(screen.getByText('abcdef123456…')).toBeTruthy();

    const row = screen.getByText('Spammy Media').closest('tr')!;
    await userEvent.click(within(row).getByRole('button', { name: /actions/i }));
    await userEvent.click(await screen.findByRole('menuitem', { name: 'Hold earnings…' }));
    await userEvent.type(
      await screen.findByLabelText('Reason'),
      'Data-centre traffic under review',
    );
    await userEvent.click(screen.getByRole('button', { name: 'Hold earnings' }));
    await waitFor(() =>
      expect(
        calls.some((call) => call.url.includes('/admin/fraud/publishers/p1/earnings-hold')),
      ).toBe(true),
    );
    const sent = calls.find((call) => call.url.includes('/earnings-hold'));
    expect(JSON.parse(typeof sent?.init?.body === 'string' ? sent.init.body : '{}')).toEqual({
      hold: true,
      reason: 'Data-centre traffic under review',
    });
  });
});

describe('downloads (RPT-06)', () => {
  it('asks for a fresh link to a background export', async () => {
    mockApi(user('advertiser'), (url) =>
      url.includes('/reports/exports/') ? json({ url: 'https://storage.example/file.csv' }) : null,
    );
    const assign = vi.fn();
    vi.stubGlobal('location', { ...window.location, assign });
    renderAt('/downloads/123e4567-e89b-12d3-a456-426614174000.csv');
    expect(await screen.findByRole('link', { name: /Download/ })).toBeTruthy();
    await waitFor(() => expect(assign).toHaveBeenCalledWith('https://storage.example/file.csv'));
  });
});
