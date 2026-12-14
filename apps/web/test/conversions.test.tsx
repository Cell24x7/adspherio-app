import {
  businessSettingsSchema,
  type AdInfo,
  type CampaignDetail,
  type ConversionGoalDto,
  type ConversionHitDto,
  type Me,
  type VideoFunnel,
} from '@adspherio/shared';
import { QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { RouterProvider, createMemoryRouter } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { resetSessionForTests } from '@/lib/auth/session';
import { pixelSnippet, postbackExample, scriptSnippets } from '@/lib/conversions';
import { queryClient } from '@/lib/queryClient';
import { AdEditor } from '@/pages/campaigns/AdEditor';
import { averageWatchedText } from '@/lib/videoFunnel';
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

const GOAL_KEY = 'AbCdEfGhIjKlMnOp12';
const goal = (overrides: Partial<ConversionGoalDto> = {}): ConversionGoalDto => ({
  id: 'aaaaaaaaaaaaaaaaaaaaaaa1',
  name: 'Order placed',
  type: 'purchase',
  counting: 'every',
  defaultValuePaise: 49_900,
  status: 'active',
  key: GOAL_KEY,
  createdAt: '2026-12-01T00:00:00.000Z',
  lastHitAt: null,
  ...overrides,
});
const archivedGoal = goal({
  id: 'aaaaaaaaaaaaaaaaaaaaaaa2',
  name: 'Newsletter',
  type: 'signup',
  counting: 'one_per_click',
  defaultValuePaise: null,
  status: 'archived',
  key: 'ZyXwVuTsRqPoNmLk98',
});

const hit = (overrides: Partial<ConversionHitDto>): ConversionHitDto => ({
  id: 'h1',
  at: '2026-12-11T06:30:00.000Z',
  source: 'script',
  result: 'counted',
  goalId: goal().id,
  goalName: 'Order placed',
  clickIdEnd: 'x9Y8z7',
  valuePaise: 99_900,
  campaignName: 'Diwali Sale',
  ...overrides,
});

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
  ads: { total: 1, approved: 1, pendingReview: 0, rejected: 0, draft: 0 },
  submittedAt: null,
  completedAt: null,
  createdAt: '2026-12-08T00:00:00.000Z',
  updatedAt: '2026-12-08T00:00:00.000Z',
  statusHistory: [],
  ...overrides,
});

const funnel = (overrides: Partial<VideoFunnel> = {}): VideoFunnel => ({
  starts: 1_000,
  q25: 800,
  q50: 600,
  q75: 450,
  completes: 300,
  views: 500,
  skips: 120,
  mutes: 40,
  unmutes: 15,
  viewRate: 0.5,
  completionRate: 0.3,
  averageWatchedShare: 0.62,
  averageWatchSeconds: null,
  ...overrides,
});

interface Call {
  method: string;
  path: string;
  query: URLSearchParams;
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
        query: parsed.searchParams,
        body: typeof init?.body === 'string' ? (JSON.parse(init.body) as unknown) : undefined,
      };
      calls.push(call);
      const answer = extra(call);
      if (answer) return answer;
      if (call.path === '/auth/refresh')
        return json({ accessToken: 't', expiresAt: new Date(Date.now() + 900_000).toISOString() });
      if (call.path === '/me') return json(me(role));
      if (call.path === '/advertiser/conversions/install')
        return json({
          scriptUrl: 'http://localhost:4000/conv.js',
          adServerOrigin: 'http://localhost:4000',
          clickWindowDays: 7,
        });
      if (call.path === '/advertiser/campaigns/estimate')
        return json({
          enoughData: false,
          impressionsPerDay: { low: 0, high: 0 },
          peoplePerDay: { low: 0, high: 0 },
          expected: null,
          notes: [],
        });
      if (call.path === '/categories')
        return json([
          { slug: 'fashion', name: 'Fashion', sensitive: false, active: true, sortOrder: 1 },
        ]);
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
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('install code helpers (CNV-04)', () => {
  it('builds the script, pixel and postback code for a goal', () => {
    const origin = 'https://ads.adspherio.com';
    const script = scriptSnippets(GOAL_KEY, 'https://cdn.adspherio.com/conv.js');
    expect(script.everyPage).toContain(
      '<script async src="https://cdn.adspherio.com/conv.js"></script>',
    );
    expect(script.everyPage).toContain('(adsp.q=adsp.q||[]).push(arguments)');
    expect(script.thankYou).toBe(
      `<script>adsp('convert', { goal: '${GOAL_KEY}', value: 999, orderId: 'ORDER_ID' })</script>`,
    );
    expect(pixelSnippet(GOAL_KEY, origin)).toBe(
      `<img src="https://ads.adspherio.com/ad/v1/conv.gif?g=${GOAL_KEY}&c=CLICK_ID&v=999&o=ORDER_ID" width="1" height="1" alt="">`,
    );
    const example = postbackExample(GOAL_KEY, origin);
    expect(example).toContain("'https://ads.adspherio.com/ad/v1/conv/postback'");
    expect(example).toContain("'X-Adspherio-Signature': signature");
    expect(example).toContain(".update(timestamp + '.' + body)");
  });
});

describe('Conversions page (CNV-04)', () => {
  it('lists goals, shows archived ones and restores a goal', async () => {
    const calls = stubApi('advertiser', ({ method, path }) => {
      if (path === '/advertiser/conversions/goals') return json([goal(), archivedGoal]);
      if (method === 'POST' && path === `/advertiser/conversions/goals/${archivedGoal.id}/restore`)
        return json({ ...archivedGoal, status: 'active' });
      return null;
    });
    const user = userEvent.setup();
    renderAt('/advertiser/conversions');
    expect(await screen.findByRole('heading', { name: 'Conversions', level: 1 })).toBeTruthy();
    expect(await screen.findByText('Order placed')).toBeTruthy();
    expect(screen.getByText('₹499.00')).toBeTruthy();
    expect(screen.queryByText('Newsletter')).toBeNull();

    await user.click(screen.getByRole('button', { name: 'Archived (1)' }));
    expect(screen.getByText('Newsletter')).toBeTruthy();
    await user.click(screen.getByRole('button', { name: 'Row actions' }));
    await user.click(await screen.findByRole('menuitem', { name: 'Restore' }));
    await waitFor(() =>
      expect(
        calls.some(
          (call) =>
            call.method === 'POST' &&
            call.path === `/advertiser/conversions/goals/${archivedGoal.id}/restore`,
        ),
      ).toBe(true),
    );
  });

  it('archives a goal after asking', async () => {
    const calls = stubApi('advertiser', ({ path }) => {
      if (path === '/advertiser/conversions/goals') return json([goal()]);
      if (path.endsWith('/archive')) return json({ ...goal(), status: 'archived' });
      return null;
    });
    const user = userEvent.setup();
    renderAt('/advertiser/conversions');
    await screen.findByText('Order placed');
    await user.click(screen.getByRole('button', { name: 'Row actions' }));
    await user.click(await screen.findByRole('menuitem', { name: 'Archive' }));
    const dialog = await screen.findByRole('dialog', { name: 'Archive Order placed?' });
    await user.click(within(dialog).getByRole('button', { name: 'Archive' }));
    await waitFor(() =>
      expect(
        calls.some(
          (call) =>
            call.method === 'POST' &&
            call.path === `/advertiser/conversions/goals/${goal().id}/archive`,
        ),
      ).toBe(true),
    );
  });

  it('creates a goal (rupees to paise) and opens its install code', async () => {
    let goals: ConversionGoalDto[] = [];
    const created = goal({
      id: 'aaaaaaaaaaaaaaaaaaaaaaa3',
      name: 'Lead form',
      type: 'lead',
      counting: 'one_per_click',
      defaultValuePaise: 25_050,
      key: 'LeadKey0123456789ab',
    });
    const calls = stubApi('advertiser', ({ method, path }) => {
      if (method === 'POST' && path === '/advertiser/conversions/goals') {
        goals = [created];
        return json(created, 201);
      }
      if (path === '/advertiser/conversions/goals') return json(goals);
      return null;
    });
    const user = userEvent.setup();
    renderAt('/advertiser/conversions');
    expect(await screen.findByText('No goals yet')).toBeTruthy();

    await user.click(screen.getAllByRole('button', { name: 'New goal' })[0]!);
    const dialog = await screen.findByRole('dialog', { name: 'New goal' });
    await user.type(within(dialog).getByLabelText('Name'), 'Lead form');
    await user.click(within(dialog).getByRole('radio', { name: /Once per click/ }));
    await user.type(within(dialog).getByLabelText(/Default value/), '250.50');
    await user.click(within(dialog).getByRole('button', { name: 'Create goal' }));

    await waitFor(() =>
      expect(
        calls.find(
          (call) => call.method === 'POST' && call.path === '/advertiser/conversions/goals',
        )?.body,
      ).toEqual({
        name: 'Lead form',
        type: 'purchase',
        counting: 'one_per_click',
        defaultValuePaise: 25_050,
      }),
    );
    // The install tab opens on the new goal.
    expect(await screen.findByText(/adsp\('convert', \{ goal: 'LeadKey0123456789ab'/)).toBeTruthy();
    expect(screen.getByText(/http:\/\/localhost:4000\/conv\.js/)).toBeTruthy();
    expect(screen.getByText('How a conversion is linked to the ad click')).toBeTruthy();
    expect(screen.getByText(/counts only within 7 days after the click/)).toBeTruthy();

    await user.click(screen.getByRole('tab', { name: 'Pixel (no JavaScript)' }));
    expect(
      await screen.findByText(/\/ad\/v1\/conv\.gif\?g=LeadKey0123456789ab&c=CLICK_ID/),
    ).toBeTruthy();
  });

  it('puts API field errors on the goal form', async () => {
    stubApi('advertiser', ({ method, path }) => {
      if (method === 'POST' && path === '/advertiser/conversions/goals')
        return Promise.resolve(
          Response.json(
            {
              success: false,
              error: {
                code: 'VALIDATION_ERROR',
                message: 'Check the form',
                details: [{ path: 'name', message: 'You already have a goal with this name' }],
              },
            },
            { status: 400 },
          ),
        );
      if (path === '/advertiser/conversions/goals') return json([]);
      return null;
    });
    const user = userEvent.setup();
    renderAt('/advertiser/conversions');
    await screen.findByText('No goals yet');
    await user.click(screen.getAllByRole('button', { name: 'New goal' })[0]!);
    const dialog = await screen.findByRole('dialog', { name: 'New goal' });
    await user.type(within(dialog).getByLabelText('Name'), 'Order placed');
    await user.click(within(dialog).getByRole('button', { name: 'Create goal' }));
    expect(await within(dialog).findByText('You already have a goal with this name')).toBeTruthy();
  });

  it('shows a new postback secret once, with a warning', async () => {
    let exists = false;
    stubApi('advertiser', ({ method, path }) => {
      if (path === '/advertiser/conversions/goals') return json([goal()]);
      if (path === '/advertiser/conversions/postback-secret') {
        if (method === 'POST') {
          exists = true;
          return json({ secret: 'adsp_pb_test-secret-value', createdAt: '2026-12-11T06:30:00Z' });
        }
        return json({ exists, createdAt: exists ? '2026-12-11T06:30:00Z' : null });
      }
      return null;
    });
    const user = userEvent.setup();
    renderAt('/advertiser/conversions');
    await screen.findByText('Order placed');
    await user.click(screen.getByRole('tab', { name: 'Install code' }));
    await user.click(await screen.findByRole('tab', { name: 'Server postback' }));
    expect((await screen.findAllByText(/\/ad\/v1\/conv\/postback/)).length).toBeGreaterThan(0);
    expect(screen.getByText('X-Adspherio-Signature')).toBeTruthy();
    expect(await screen.findByText(/No secret yet/)).toBeTruthy();

    await user.click(screen.getByRole('button', { name: 'Create secret' }));
    const dialog = await screen.findByRole('dialog', { name: 'Your postback secret' });
    expect(within(dialog).getByText('adsp_pb_test-secret-value')).toBeTruthy();
    expect(within(dialog).getByText('You will not see this again')).toBeTruthy();
    expect(within(dialog).getByRole('button', { name: 'Copy code' })).toBeTruthy();

    await user.click(within(dialog).getByRole('button', { name: 'I have copied it' }));
    await waitFor(() => expect(screen.queryByText('adsp_pb_test-secret-value')).toBeNull());
    expect(await screen.findByRole('button', { name: 'Rotate secret' })).toBeTruthy();

    // Rotating asks first.
    await user.click(screen.getByRole('button', { name: 'Rotate secret' }));
    expect(await screen.findByRole('dialog', { name: 'Make a new secret?' })).toBeTruthy();
  });

  it('"Test my setup" shows results in plain words and refreshes every 10 seconds', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const calls = stubApi('advertiser', ({ path }) => {
      if (path === '/advertiser/conversions/goals') return json([goal()]);
      if (path === '/advertiser/conversions/hits')
        return json([
          hit({}),
          hit({ id: 'h2', result: 'no_click', clickIdEnd: null, campaignName: null }),
          hit({ id: 'h3', result: 'outside_window', source: 'postback', valuePaise: null }),
          hit({ id: 'h4', valuePaise: 1_00_00_000_00, valueCapped: true }),
          hit({ id: 'h5', result: 'click_limit', valuePaise: null, campaignName: null }),
        ]);
      return null;
    });
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime.bind(vi) });
    renderAt('/advertiser/conversions');
    await screen.findByText('Order placed');
    await user.click(screen.getByRole('tab', { name: 'Test my setup' }));

    expect(await screen.findAllByText('Counted')).toHaveLength(2);
    expect(screen.getByText('No click id')).toBeTruthy();
    expect(screen.getByText('Outside the click window')).toBeTruthy();
    expect(screen.getByText('Server postback')).toBeTruthy();
    expect(screen.getAllByText('…x9Y8z7')).toHaveLength(4);
    expect(screen.getAllByText('₹999.00')).toHaveLength(2);
    // A value above the platform maximum was cut to it: only that row says so.
    expect(screen.getAllByText('Capped at the maximum')).toHaveLength(1);
    const capped = screen.getByText('Capped at the maximum').closest('tr');
    expect(capped && within(capped).getByText(/^₹/)).toBeTruthy();
    expect(screen.getByText('Too many for one click')).toBeTruthy();
    expect(screen.getByText(/To count more, use a server postback/)).toBeTruthy();

    const hitCalls = () =>
      calls.filter((call) => call.path === '/advertiser/conversions/hits').length;
    const before = hitCalls();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(10_500);
    });
    await waitFor(() => expect(hitCalls()).toBeGreaterThan(before));
  });
});

describe('ad editor click id switch (CNV-02)', () => {
  const ad: AdInfo = {
    id: 'ad1',
    campaignId: 'c1',
    name: 'Diwali banner',
    format: 'banner',
    status: 'draft',
    altText: 'Diwali sale',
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
    banners: [
      {
        size: '300x250',
        key: 'ads/a.png',
        url: 'https://cdn.example/a.png',
        width: 300,
        height: 250,
        bytes: 1_000,
      } as AdInfo['banners'][number],
    ],
    video: null,
    native: null,
    landingUrl: 'https://shop.example.com/sale',
    landingDomain: 'shop.example.com',
  };

  it('is on by default and saves appendClickId: false when turned off', async () => {
    const calls = stubApi('advertiser', ({ method, path }) => {
      if (method === 'PUT' && path === '/advertiser/ads/ad1') return json(ad);
      if (path === '/advertiser/campaigns/limits')
        return json({
          floors: {
            bannerCpmPaise: 1_500,
            bannerCpcPaise: 200,
            videoCpmPaise: 4_000,
            cpvPaise: 50,
          },
          minCampaignBudgetPaise: 1_00_000,
          minDailyBudgetPaise: 20_000,
          bannerMaxBytes: 150 * 1024,
          videoMaxBytes: 30 * 1024 * 1024,
          videoMaxDurationSeconds: 60,
          skipAfterSeconds: 5,
          cpvViewSeconds: 10,
          adPolicyVersion: '2026-12-08',
        });
      return null;
    });
    const user = userEvent.setup();
    const router = createMemoryRouter(
      [
        {
          path: '/',
          element: (
            <AdEditor open onOpenChange={() => undefined} campaignId="c1" format="banner" ad={ad} />
          ),
        },
      ],
      { initialEntries: ['/'] },
    );
    render(
      <QueryClientProvider client={queryClient}>
        <RouterProvider router={router} />
      </QueryClientProvider>,
    );
    const toggle = await screen.findByRole('switch', { name: 'Add click id to my link' });
    expect(toggle.getAttribute('aria-checked')).toBe('true');
    expect(screen.getByText(/Turn it off only if your site breaks on extra link/)).toBeTruthy();

    await user.click(toggle);
    expect(toggle.getAttribute('aria-checked')).toBe('false');
    await user.click(screen.getByRole('checkbox', { name: /ad content policy/ }));
    await user.click(screen.getByRole('button', { name: 'Save ad' }));
    await waitFor(() =>
      expect(
        (calls.find((call) => call.method === 'PUT')?.body as { appendClickId?: boolean })
          ?.appendClickId,
      ).toBe(false),
    );
  });
});

describe('campaign conversion goals (CNV-04)', () => {
  it('wizard targeting step saves the chosen goals', async () => {
    const calls = stubApi('advertiser', ({ method, path }) => {
      if (path === '/advertiser/conversions/goals') return json([goal(), archivedGoal]);
      if (path === '/advertiser/campaigns/c1')
        return json(
          method === 'PATCH'
            ? campaign({ status: 'draft', conversionGoalIds: [goal().id] })
            : campaign({ status: 'draft' }),
        );
      if (path === '/advertiser/campaigns/c1/ads') return json([]);
      return null;
    });
    const user = userEvent.setup();
    renderAt('/advertiser/campaigns/c1/setup?step=targeting');
    expect(await screen.findByText('Who sees the ads')).toBeTruthy();
    const picker = await screen.findByRole('combobox', { name: /Conversion goals to report on/ });
    await user.click(picker);
    // Archived goals are not offered.
    expect(screen.queryByRole('option', { name: /Newsletter/ })).toBeNull();
    await user.click(await screen.findByRole('option', { name: 'Order placed' }));
    await user.keyboard('{Escape}');
    await user.click(screen.getByRole('button', { name: 'Save and continue' }));
    await waitFor(() =>
      expect(
        (calls.find((call) => call.method === 'PATCH')?.body as Record<string, unknown>)
          ?.conversionGoalIds,
      ).toEqual([goal().id]),
    );
  });

  it('links to the Conversions page when there are no goals', async () => {
    stubApi('advertiser', ({ path }) => {
      if (path === '/advertiser/conversions/goals') return json([]);
      if (path === '/advertiser/campaigns/c1') return json(campaign({ status: 'draft' }));
      if (path === '/advertiser/campaigns/c1/ads') return json([]);
      return null;
    });
    renderAt('/advertiser/campaigns/c1/setup?step=targeting');
    const link = await screen.findByRole('link', { name: 'Set one up on the Conversions page' });
    expect(link.getAttribute('href')).toBe('/advertiser/conversions');
  });

  it('campaign page edits the goals and shows their names', async () => {
    let saved = false;
    const calls = stubApi('advertiser', ({ method, path }) => {
      if (path === '/advertiser/conversions/goals') return json([goal()]);
      if (path === '/advertiser/campaigns/c1') {
        if (method === 'PATCH') saved = true;
        return json(campaign(saved ? { conversionGoalIds: [goal().id] } : {}));
      }
      if (path === '/advertiser/campaigns/c1/ads') return json([]);
      return null;
    });
    const user = userEvent.setup();
    renderAt('/advertiser/campaigns/c1');
    await user.click(await screen.findByRole('button', { name: 'Conversion goals' }));
    const dialog = await screen.findByRole('dialog', { name: 'Conversion goals' });
    await user.click(within(dialog).getByRole('combobox', { name: /Conversion goals/ }));
    await user.click(await screen.findByRole('option', { name: 'Order placed' }));
    await user.keyboard('{Escape}');
    await user.click(within(dialog).getByRole('button', { name: 'Save' }));
    await waitFor(() =>
      expect(calls.find((call) => call.method === 'PATCH')?.body).toEqual({
        conversionGoalIds: [goal().id],
      }),
    );
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(await screen.findByText('Order placed')).toBeTruthy();
  });
});

describe('video funnel (RPX-05)', () => {
  it('shows the funnel, rates and the average watched for video campaigns', async () => {
    const calls = stubApi('advertiser', ({ path }) => {
      if (path === '/advertiser/campaigns/c1')
        return json(campaign({ format: 'video', pricingModel: 'cpv' }));
      if (path === '/advertiser/campaigns/c1/ads') return json([]);
      if (path === '/reports/video-funnel')
        return json({ from: '2026-11-13', to: '2026-12-12', totals: funnel(), rows: [] });
      return null;
    });
    renderAt('/advertiser/campaigns/c1');
    expect(await screen.findByRole('heading', { name: 'Video funnel' })).toBeTruthy();
    const list = await screen.findByRole('list', { name: 'Video funnel' });
    const steps = within(list).getAllByRole('listitem');
    expect(steps.map((step) => step.textContent)).toEqual([
      'Started1,000(100%)',
      'Watched 25%800(80%)',
      'Watched 50%600(60%)',
      'Watched 75%450(45%)',
      'Watched to the end300(30%)',
    ]);
    expect(screen.getByText('about 62%')).toBeTruthy();
    expect(screen.getByText('30%')).toBeTruthy();
    expect(screen.getByText('40 / 15')).toBeTruthy();
    const call = calls.find((item) => item.path === '/reports/video-funnel')!;
    expect(call.query.get('campaignId')).toBe('c1');
    expect(call.query.get('from')).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect(call.query.get('to')).toMatch(/^\d{4}-\d{2}-\d{2}$/);
  });

  it('does not show the funnel for banner campaigns', async () => {
    const calls = stubApi('advertiser', ({ path }) => {
      if (path === '/advertiser/campaigns/c1') return json(campaign());
      if (path === '/advertiser/campaigns/c1/ads') return json([]);
      return null;
    });
    renderAt('/advertiser/campaigns/c1');
    expect(await screen.findByRole('heading', { name: 'Budget' })).toBeTruthy();
    expect(screen.queryByRole('heading', { name: 'Video funnel' })).toBeNull();
    expect(calls.some((call) => call.path === '/reports/video-funnel')).toBe(false);
  });

  it('writes the average watched time as "about"', () => {
    expect(averageWatchedText(funnel())).toBe('about 62%');
    expect(averageWatchedText(funnel({ averageWatchSeconds: 9.3 }))).toBe('about 62% (about 9 s)');
    expect(averageWatchedText(funnel({ averageWatchedShare: null }))).toBe('—');
  });
});

describe('admin conversion settings', () => {
  it('shows the click window and the largest value, and saves them', async () => {
    const values = businessSettingsSchema.parse({});
    const calls = stubApi('admin', ({ method, path }) => {
      if (path === '/admin/settings' && method === 'GET')
        return json([{ key: 'business', values, version: 3, updatedAt: null, updatedBy: null }]);
      if (method === 'PUT' && path === '/admin/settings/business')
        return json({ key: 'business', values, version: 4, updatedAt: null, updatedBy: null });
      return null;
    });
    const user = userEvent.setup();
    renderAt('/admin/settings');
    const days = await screen.findByLabelText(/Click window/);
    expect((days as HTMLInputElement).value).toBe('7');
    const largest = screen.getByLabelText<HTMLInputElement>(/Largest conversion value/);
    expect(largest.value).toBe('1000000');

    await user.clear(days);
    await user.type(days, '14');
    await user.clear(largest);
    await user.type(largest, '50000');
    await user.click(screen.getByRole('button', { name: 'Save changes' }));
    await waitFor(() => {
      const body = calls.find((call) => call.method === 'PUT')?.body as {
        values: Record<string, unknown>;
      };
      expect(body.values.conversionClickWindowDays).toBe(14);
      expect(body.values.conversionMaxValuePaise).toBe(50_000_00);
    });
  });
});
