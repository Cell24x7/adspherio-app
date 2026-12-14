import type {
  AdInfo,
  CampaignDetail,
  ConversionGoalDto,
  ExperimentDto,
  ExperimentResultsDto,
  Me,
} from '@adspherio/shared';
import { QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { RouterProvider, createMemoryRouter } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { ApiError } from '@/lib/api/client';
import { resetSessionForTests } from '@/lib/auth/session';
import { adPickReason, adStatusKey, startFormErrors, upliftText } from '@/lib/experiments';
import { queryClient } from '@/lib/queryClient';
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
const json = (data: unknown, status = 200) =>
  Promise.resolve(Response.json({ success: true, data }, { status }));
const apiError = (status: number, code: string, message: string, details: unknown[] = []) =>
  Promise.resolve(Response.json({ success: false, error: { code, message, details } }, { status }));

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
  status: 'active',
  wizardStep: 'review',
  adminHold: null,
  ads: { total: 5, approved: 3, pendingReview: 1, rejected: 0, draft: 0 },
  submittedAt: null,
  completedAt: null,
  createdAt: '2026-12-08T00:00:00.000Z',
  updatedAt: '2026-12-08T00:00:00.000Z',
  statusHistory: [],
  ...overrides,
});

const banner = (size: string): AdInfo['banners'][number] => {
  const [width, height] = size.split('x').map(Number) as [number, number];
  return {
    size,
    key: `ads/${size}.png`,
    url: `https://cdn.example/${size}.png`,
    mime: 'image/png',
    width,
    height,
    bytes: 1_000,
  };
};

const ad = (id: string, name: string, overrides: Partial<AdInfo> = {}): AdInfo => ({
  id,
  campaignId: 'c1',
  name,
  format: 'banner',
  status: 'approved',
  altText: null,
  categorySlug: 'fashion',
  appendClickId: true,
  policyAcceptedAt: null,
  review: null,
  pendingChange: null,
  adminHold: null,
  pausedBy: null,
  submittedAt: null,
  createdAt: '2026-12-08T00:00:00.000Z',
  updatedAt: '2026-12-08T00:00:00.000Z',
  banners: [banner('300x250')],
  video: null,
  native: null,
  landingUrl: 'https://shop.example.com/sale',
  landingDomain: 'shop.example.com',
  ...overrides,
});

const [A1, A2, A3, A4, A5] = [1, 2, 3, 4, 5].map(
  (n) => `bbbbbbbbbbbbbbbbbbbbbbb${n.toString()}`,
) as [string, string, string, string, string];

const ADS = [
  ad(A1, 'Red banner'),
  ad(A2, 'Blue banner'),
  ad(A3, 'Wide banner', { banners: [banner('728x90')] }),
  ad(A4, 'New banner', { status: 'pending_review' }),
  ad(A5, 'Old banner', { status: 'paused', pausedBy: 'experiment' }),
];

const live = (overrides: Partial<ExperimentResultsDto> = {}): ExperimentResultsDto => ({
  epoch: 1,
  at: '2026-12-12T06:30:00.000Z',
  minimumReached: true,
  progress: 1,
  alpha: 0.05,
  variants: [
    {
      label: 'A',
      adId: A1,
      impressions: 5_000,
      trials: 5_000,
      successes: 50,
      rate: 0.01,
      upliftVsA: null,
    },
    {
      label: 'B',
      adId: A2,
      impressions: 5_200,
      trials: 5_200,
      successes: 64,
      rate: 0.0123,
      upliftVsA: 0.23,
    },
  ],
  leaderAdId: A2,
  comparisons: [
    {
      label: 'A',
      adId: A1,
      z: 2.2,
      pValue: 0.03,
      uplift: 0.23,
      confidencePercent: 97,
      significant: true,
    },
  ],
  leaderSignificant: true,
  ...overrides,
});

const experiment = (overrides: Partial<ExperimentDto> = {}): ExperimentDto => ({
  id: 'e1',
  campaignId: 'c1',
  name: 'Colour test',
  goal: 'ctr',
  conversionGoalId: null,
  minImpressions: 1_000,
  autoApply: true,
  status: 'running',
  variants: [
    { label: 'A', adId: A1, adName: 'Red banner', adStatus: 'approved', pausedBy: null },
    { label: 'B', adId: A2, adName: 'Blue banner', adStatus: 'approved', pausedBy: null },
  ],
  epoch: 1,
  epochStartedAt: '2026-12-10T06:30:00.000Z',
  startedAt: '2026-12-10T06:30:00.000Z',
  endedAt: null,
  stopReason: null,
  leader: { adId: A2, since: '2026-12-12T04:30:00.000Z' },
  appliedAt: null,
  result: null,
  live: live(),
  createdAt: '2026-12-10T06:30:00.000Z',
  ...overrides,
});

const goal = (overrides: Partial<ConversionGoalDto> = {}): ConversionGoalDto => ({
  id: 'aaaaaaaaaaaaaaaaaaaaaaa1',
  name: 'Order placed',
  type: 'purchase',
  counting: 'every',
  defaultValuePaise: null,
  status: 'active',
  key: 'AbCdEfGhIjKlMnOp12',
  createdAt: '2026-12-01T00:00:00.000Z',
  lastHitAt: null,
  ...overrides,
});

interface Call {
  method: string;
  path: string;
  body: unknown;
}

/** Fake API: answers by path; records every call. */
function stubApi(role: Me['role'], extra: (call: Call) => Promise<Response> | null): Call[] {
  const calls: Call[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn((url: string, init?: RequestInit) => {
      const parsed = new URL(url, 'http://localhost');
      const call: Call = {
        method: init?.method ?? 'GET',
        path: parsed.pathname.replace('/api/v1', ''),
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
          { slug: 'fashion', name: 'Fashion', sensitive: false, active: true, sortOrder: 1 },
        ]);
      if (call.path === '/reports/video-funnel') return json({ totals: null, rows: [] });
      return json({});
    }),
  );
  return calls;
}

/** The campaign page's API with these tests (and these ads). */
function stubCampaign(
  tests: () => ExperimentDto[],
  extra: (call: Call) => Promise<Response> | null = () => null,
  options: { campaign?: CampaignDetail; ads?: AdInfo[] } = {},
) {
  return stubApi('advertiser', (call) => {
    const answer = extra(call);
    if (answer) return answer;
    if (call.path === '/advertiser/campaigns/c1') return json(options.campaign ?? campaign());
    if (call.path === '/advertiser/campaigns/c1/ads') return json(options.ads ?? ADS);
    if (call.method === 'GET' && call.path === '/advertiser/campaigns/c1/experiments')
      return json(tests());
    return null;
  });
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

async function openTab(user: ReturnType<typeof userEvent.setup>) {
  renderAt('/advertiser/campaigns/c1');
  await user.click(await screen.findByRole('tab', { name: 'A/B test' }));
}

beforeEach(() => {
  resetSessionForTests();
  queryClient.clear();
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('A/B test helpers (ABT-04)', () => {
  it('writes uplift with a sign and labels who paused an ad', () => {
    expect(upliftText(0.234)).toBe('+23%');
    expect(upliftText(-0.05)).toBe('−5%');
    expect(upliftText(null)).toBe('—');
    expect(adStatusKey({ status: 'paused', pausedBy: 'experiment' })).toBe('paused_by_experiment');
    expect(adStatusKey({ status: 'paused', pausedBy: 'admin' })).toBe('paused_by_admin');
    expect(adStatusKey({ status: 'paused', pausedBy: 'advertiser' })).toBe('paused');
    expect(adStatusKey({ status: 'approved', pausedBy: null })).toBe('approved');
  });

  it('explains why an ad cannot be picked', () => {
    expect(adPickReason(ADS[0]!, 'banner', [], ADS, 3)).toBeNull();
    expect(adPickReason(ADS[2]!, 'banner', [A1], ADS, 3)).toMatch(/need the same sizes/);
    expect(adPickReason(ADS[3]!, 'banner', [], ADS, 3)).toBe('Waiting for review.');
    expect(adPickReason(ADS[4]!, 'banner', [], ADS, 3)).toMatch(/earlier A\/B test/);
    expect(adPickReason(ADS[1]!, 'banner', [A1, 'x', 'y'], ADS, 3)).toMatch(/at most 3/);
    expect(
      adPickReason(
        ad('v1', 'Video', {
          format: 'video',
          banners: [],
          video: { processing: 'pending' } as AdInfo['video'],
        }),
        'video',
        [],
        [],
        3,
      ),
    ).toMatch(/still being checked/);
  });

  it('maps API errors to fields with the ad name and the rule', () => {
    const error = new ApiError(400, 'VALIDATION_ERROR', 'The ads must have the same format', [
      { path: 'adIds.1', message: 'A different format' },
    ]);
    expect(startFormErrors(error, (index) => ['Red', 'Blue'][index])).toEqual([
      { field: 'adIds', message: 'The ads must have the same format. Blue: A different format' },
    ]);
    const plain = new ApiError(400, 'VALIDATION_ERROR', 'Some fields are invalid', [
      { path: 'name', message: 'Enter a name for the test' },
    ]);
    expect(startFormErrors(plain, () => undefined)).toEqual([
      { field: 'name', message: 'Enter a name for the test' },
    ]);
    expect(startFormErrors(new Error('x'), () => undefined)).toEqual([]);
  });
});

describe('campaign A/B test tab (ABT-04)', () => {
  it('starts a test with two ads and shows why others cannot be picked', async () => {
    let tests: ExperimentDto[] = [];
    const calls = stubCampaign(
      () => tests,
      ({ method, path }) => {
        if (method === 'POST' && path === '/advertiser/campaigns/c1/experiments') {
          tests = [experiment({ live: live({ minimumReached: false, progress: 0 }) })];
          return json(tests[0], 201);
        }
        return null;
      },
    );
    const user = userEvent.setup();
    await openTab(user);
    expect(await screen.findByRole('heading', { name: 'Start an A/B test' })).toBeTruthy();
    expect(screen.getByLabelText<HTMLInputElement>('Name').value).toBe('A/B test 1');

    // Ads that cannot run in a test are disabled with the reason.
    expect(screen.getByRole('checkbox', { name: 'New banner' }).hasAttribute('disabled')).toBe(
      true,
    );
    expect(screen.getByText(/Waiting for review\./)).toBeTruthy();
    expect(screen.getByText(/Paused by an earlier A\/B test/)).toBeTruthy();
    // View rate is for video campaigns; conversion rate needs a goal on the campaign.
    expect(screen.getByRole('radio', { name: /View rate/ }).hasAttribute('disabled')).toBe(true);
    expect(screen.getByText('Only for video campaigns.')).toBeTruthy();
    expect(screen.getByRole('radio', { name: /Conversion rate/ }).hasAttribute('disabled')).toBe(
      true,
    );

    await user.click(screen.getByRole('checkbox', { name: 'Red banner' }));
    expect(screen.getByText('Ad A')).toBeTruthy();
    // A different size than Ad A cannot join.
    expect(screen.getByRole('checkbox', { name: 'Wide banner' }).hasAttribute('disabled')).toBe(
      true,
    );
    expect(screen.getByText(/Ad A has 300×250/)).toBeTruthy();
    await user.click(screen.getByRole('checkbox', { name: 'Blue banner' }));
    expect(screen.getByText('Ad B')).toBeTruthy();

    await user.click(screen.getByRole('button', { name: 'Start test' }));
    await waitFor(() =>
      expect(
        calls.find(
          (call) => call.path === '/advertiser/campaigns/c1/experiments' && call.method === 'POST',
        )?.body,
      ).toEqual({
        name: 'A/B test 1',
        adIds: [A1, A2],
        goal: 'ctr',
        minImpressions: 1_000,
        autoApply: true,
      }),
    );
    // The running test replaces the form.
    expect(await screen.findByRole('heading', { name: /Colour test/ })).toBeTruthy();
    expect(screen.queryByRole('heading', { name: 'Start an A/B test' })).toBeNull();
  });

  it('checks the form before sending and puts API errors on the fields', async () => {
    const calls = stubCampaign(
      () => [],
      ({ method, path }) =>
        method === 'POST' && path === '/advertiser/campaigns/c1/experiments'
          ? apiError(400, 'VALIDATION_ERROR', 'Every ad in the test must be approved and running', [
              { path: 'adIds.1', message: '"Blue banner" is not running' },
            ])
          : null,
    );
    const user = userEvent.setup();
    await openTab(user);
    await user.click(await screen.findByRole('checkbox', { name: 'Red banner' }));
    const sample = screen.getByLabelText('Minimum impressions per ad');
    await user.clear(sample);
    await user.type(sample, '100');
    await user.click(screen.getByRole('button', { name: 'Start test' }));
    expect(await screen.findByText('Choose 2 or 3 ads')).toBeTruthy();
    expect(screen.getByText('At least 500 impressions')).toBeTruthy();
    await user.clear(sample);
    expect(await screen.findByText('Enter the number of impressions')).toBeTruthy();
    expect(
      calls.some(
        (call) => call.path === '/advertiser/campaigns/c1/experiments' && call.method === 'POST',
      ),
    ).toBe(false);

    await user.type(sample, '2000');
    await user.click(screen.getByRole('checkbox', { name: 'Blue banner' }));
    await user.click(screen.getByRole('button', { name: 'Start test' }));
    expect(
      await screen.findByText(
        'Every ad in the test must be approved and running. "Blue banner" is not running',
      ),
    ).toBeTruthy();
    expect(
      calls.find(
        (call) => call.path === '/advertiser/campaigns/c1/experiments' && call.method === 'POST',
      )?.body,
    ).toMatchObject({
      minImpressions: 2_000,
    });
  });

  it('compares a conversion goal of the campaign', async () => {
    const calls = stubCampaign(
      () => [],
      ({ method, path }) => {
        if (path === '/advertiser/conversions/goals')
          return json([goal(), goal({ id: 'aaaaaaaaaaaaaaaaaaaaaaa2', name: 'Newsletter' })]);
        if (method === 'POST' && path === '/advertiser/campaigns/c1/experiments')
          return apiError(409, 'CONFLICT', 'This campaign already has an A/B test.');
        return null;
      },
      { campaign: campaign({ conversionGoalIds: [goal().id] }) },
    );
    const user = userEvent.setup();
    await openTab(user);
    await user.click(await screen.findByRole('checkbox', { name: 'Red banner' }));
    await user.click(screen.getByRole('checkbox', { name: 'Blue banner' }));
    const conversion = await screen.findByRole('radio', { name: /Conversion rate/ });
    await waitFor(() => expect(conversion.hasAttribute('disabled')).toBe(false));
    await user.click(conversion);
    // The campaign's only goal is picked; goals not on the campaign are not offered.
    expect(screen.getByRole('combobox', { name: 'Conversion goal' }).textContent).toContain(
      'Order placed',
    );
    expect(screen.getByText(/also needs 100 clicks per ad/)).toBeTruthy();
    await user.click(screen.getByRole('switch', { name: /Pause the other ads/ }));
    await user.click(screen.getByRole('button', { name: 'Start test' }));
    await waitFor(() =>
      expect(
        calls.find(
          (call) => call.path === '/advertiser/campaigns/c1/experiments' && call.method === 'POST',
        )?.body,
      ).toEqual({
        name: 'A/B test 1',
        adIds: [A1, A2],
        goal: 'conversion_rate',
        conversionGoalId: goal().id,
        minImpressions: 1_000,
        autoApply: false,
      }),
    );
    // A rule error without fields is shown above the button.
    expect(await screen.findByText('This campaign already has an A/B test.')).toBeTruthy();
  });

  it('says why a draft campaign cannot start a test', async () => {
    stubCampaign(() => [], undefined, { campaign: campaign({ status: 'draft' }) });
    const user = userEvent.setup();
    await openTab(user);
    expect(await screen.findByText(/Submit the campaign and get at least two ads/)).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Start test' })).toBeNull();
  });

  it('shows the live table, the plain sentence and when the numbers were updated', async () => {
    stubCampaign(() => [experiment()]);
    const user = userEvent.setup();
    await openTab(user);
    expect(
      await screen.findByText(
        'Ad B gets 23% more clicks than Ad A. We are 97% sure this is not chance.',
      ),
    ).toBeTruthy();
    expect(screen.getByText('Running')).toBeTruthy();
    expect(screen.getByText(/If Ad B stays ahead until/)).toBeTruthy();
    expect(screen.getByText(/Numbers updated 12 Dec 2026, 12:00 pm/)).toBeTruthy();
    // Minimum reached: no progress bar.
    expect(screen.queryByRole('progressbar')).toBeNull();

    const table = screen.getByRole('table', { name: /Numbers for each ad/ });
    const rows = within(table).getAllByRole('row');
    expect(rows).toHaveLength(3);
    const [, a, b] = rows as [HTMLElement, HTMLElement, HTMLElement];
    expect(within(a).getByText('Red banner')).toBeTruthy();
    expect(within(a).getByText('5,000')).toBeTruthy();
    expect(within(a).getByText('1%')).toBeTruthy();
    expect(within(a).getByText('97%')).toBeTruthy();
    expect(within(b).getByText('1.23%')).toBeTruthy();
    expect(within(b).getByText('+23%')).toBeTruthy();
    expect(within(b).getByText('Leader')).toBeTruthy();
  });

  it('shows the progress bar and "Not enough data yet" before the minimum sample', async () => {
    stubCampaign(() => [
      experiment({ leader: null, live: live({ minimumReached: false, progress: 0.4 }) }),
    ]);
    const user = userEvent.setup();
    await openTab(user);
    const bar = await screen.findByRole('progressbar', { name: 'Progress to the minimum sample' });
    expect(bar.getAttribute('aria-valuenow')).toBe('40');
    expect(bar.getAttribute('aria-valuetext')).toBe('40% of the minimum sample');
    expect(screen.getAllByText('Not enough data yet').length).toBeGreaterThanOrEqual(3);
    expect(screen.queryByText(/We are .* sure/)).toBeNull();
  });

  it('refreshes the numbers every minute while a test is open', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const calls = stubCampaign(() => [experiment()]);
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime.bind(vi) });
    await openTab(user);
    await screen.findByText(/We are 97% sure/);
    const reads = () =>
      calls.filter((call) => call.path === '/advertiser/campaigns/c1/experiments').length;
    const before = reads();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(60_500);
    });
    await waitFor(() => expect(reads()).toBeGreaterThan(before));
  });

  it('pauses, resumes and stops a test', async () => {
    let current = experiment();
    const calls = stubCampaign(
      () => [current],
      ({ method, path }) => {
        if (method !== 'POST' || !path.startsWith('/advertiser/experiments/e1/')) return null;
        const action = path.split('/').pop();
        if (action === 'pause') current = experiment({ status: 'paused' });
        if (action === 'resume') current = experiment();
        if (action === 'stop')
          current = experiment({
            status: 'stopped',
            stopReason: 'advertiser',
            endedAt: '2026-12-12T07:00:00.000Z',
            live: null,
          });
        return json(current);
      },
    );
    const user = userEvent.setup();
    await openTab(user);
    await user.click(await screen.findByRole('button', { name: 'Pause test' }));
    expect(await screen.findByRole('button', { name: 'Resume test' })).toBeTruthy();
    expect(screen.getByText(/these numbers do not grow/)).toBeTruthy();
    await user.click(screen.getByRole('button', { name: 'Resume test' }));
    expect(await screen.findByRole('button', { name: 'Pause test' })).toBeTruthy();

    await user.click(screen.getByRole('button', { name: 'Stop test' }));
    const dialog = await screen.findByRole('dialog', { name: 'Stop this A/B test?' });
    await user.click(within(dialog).getByRole('button', { name: 'Stop test' }));
    expect(await screen.findByRole('heading', { name: 'Past tests' })).toBeTruthy();
    expect(screen.getByText('You stopped it.', { exact: false })).toBeTruthy();
    expect(
      calls
        .filter((call) => call.method === 'POST' && call.path.startsWith('/advertiser/'))
        .map((call) => call.path.replace('/advertiser/experiments/e1/', '')),
    ).toEqual(['pause', 'resume', 'stop']);
  });

  it('turns auto-apply off on a running test', async () => {
    const calls = stubCampaign(
      () => [experiment()],
      ({ method }) => (method === 'PATCH' ? json(experiment({ autoApply: false })) : null),
    );
    const user = userEvent.setup();
    await openTab(user);
    await user.click(await screen.findByRole('switch', { name: /Pause the other ads/ }));
    await waitFor(() =>
      expect(calls.find((call) => call.method === 'PATCH')).toEqual({
        method: 'PATCH',
        path: '/advertiser/experiments/e1',
        body: { autoApply: false },
      }),
    );
  });

  it('shows a finished test with its numbers and applies the winner', async () => {
    const finished = experiment({
      status: 'winner_found',
      autoApply: false,
      endedAt: '2026-12-13T06:30:00.000Z',
      leader: null,
      live: null,
      result: { ...live(), winnerAdId: A2 },
    });
    let current = finished;
    const calls = stubCampaign(
      () => [current],
      ({ method, path }) => {
        if (method === 'POST' && path === '/advertiser/experiments/e1/apply') {
          current = {
            ...finished,
            appliedAt: '2026-12-13T07:00:00.000Z',
            variants: [
              { ...finished.variants[0]!, adStatus: 'paused', pausedBy: 'experiment' },
              finished.variants[1]!,
            ],
          };
          return json(current);
        }
        return null;
      },
    );
    const user = userEvent.setup();
    await openTab(user);
    expect(await screen.findByText('Ad B won')).toBeTruthy();
    expect(
      screen.getByText('Ad B gets 23% more clicks than Ad A. We are 97% sure this is not chance.'),
    ).toBeTruthy();
    expect(screen.getByText(/The numbers used, from/)).toBeTruthy();
    expect(screen.getByText('Winner')).toBeTruthy();
    // No open test: the start form is offered again.
    expect(screen.getByRole('heading', { name: 'Start an A/B test' })).toBeTruthy();

    await user.click(screen.getByRole('button', { name: 'Apply winner' }));
    const dialog = await screen.findByRole('dialog', { name: 'Apply the winner?' });
    expect(within(dialog).getByText(/Ad A will be paused/)).toBeTruthy();
    await user.click(within(dialog).getByRole('button', { name: 'Apply winner' }));
    await waitFor(() =>
      expect(calls.some((call) => call.path === '/advertiser/experiments/e1/apply')).toBe(true),
    );
    expect(await screen.findByText(/Ad A was paused on/)).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Apply winner' })).toBeNull();
    const table = screen.getByRole('table', { name: /Numbers for each ad/ });
    expect(within(table).getByText('Paused by A/B test')).toBeTruthy();
  });

  it('labels ads paused by an A/B test on the Ads tab', async () => {
    stubCampaign(() => []);
    const user = userEvent.setup();
    renderAt('/advertiser/campaigns/c1');
    await user.click(await screen.findByRole('tab', { name: /Ads/ }));
    expect(await screen.findByText('Old banner')).toBeTruthy();
    expect(screen.getByText('Paused by A/B test')).toBeTruthy();
  });
});

describe('admin campaign A/B tests (ABT-04)', () => {
  it('shows the tests read only, and ads paused by a test', async () => {
    const calls = stubApi('admin', ({ path }) => {
      if (path === '/admin/campaigns/c1')
        return json({
          campaign: {
            ...campaign(),
            advertiser: { id: 'u1', name: 'Riya', email: 'r@x.com', businessName: 'Shree' },
          },
          ads: ADS,
        });
      if (path === '/admin/campaigns/c1/experiments')
        return json([
          experiment({ conversionGoalId: null }),
          experiment({
            id: 'e0',
            name: 'Headline test',
            status: 'no_winner',
            endedAt: '2026-12-09T00:00:00.000Z',
            live: null,
            leader: null,
          }),
        ]);
      return null;
    });
    renderAt('/admin/campaigns/c1');
    expect(await screen.findByRole('heading', { name: 'A/B tests' })).toBeTruthy();
    expect(
      await screen.findByText(
        'Ad B gets 23% more clicks than Ad A. We are 97% sure this is not chance.',
      ),
    ).toBeTruthy();
    expect(screen.getByRole('table', { name: /Colour test/ })).toBeTruthy();
    expect(screen.getByText('No clear winner')).toBeTruthy();
    expect(screen.getByText('Paused by A/B test')).toBeTruthy();
    // Read only: no actions, and no advertiser endpoints.
    for (const name of ['Pause test', 'Stop test', 'Apply winner', 'Start test'])
      expect(screen.queryByRole('button', { name })).toBeNull();
    expect(screen.queryByRole('switch')).toBeNull();
    expect(calls.some((call) => call.path.startsWith('/advertiser/'))).toBe(false);
  });
});

describe('A/B test warnings (ABT-04, review follow-ups)', () => {
  it('warns when no ad of the test can be shown, and when traffic was found invalid', async () => {
    stubCampaign(() => [
      experiment({
        noServableSince: '2026-12-12T00:30:00.000Z',
        trafficReversedAt: '2026-12-11T10:00:00.000Z',
      }),
    ]);
    const user = userEvent.setup();
    await openTab(user);
    expect(await screen.findByText('None of the ads in this test can be shown')).toBeTruthy();
    expect(screen.getByText(/Otherwise it stops on 13 Dec 2026, 6:00 am/)).toBeTruthy();
    expect(screen.getByText(/some traffic of this test was found invalid/)).toBeTruthy();
  });

  it('says why auto-apply did not pause the other ads', async () => {
    stubCampaign(() => [
      experiment({
        status: 'winner_found',
        endedAt: '2026-12-13T06:30:00.000Z',
        leader: null,
        live: null,
        applySkipReason: 'winner_not_running',
        result: { ...live(), winnerAdId: A2 },
      }),
    ]);
    const user = userEvent.setup();
    await openTab(user);
    expect(await screen.findByText(/the winning ad was not running then/)).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Apply winner' })).toBeTruthy();
  });
});
