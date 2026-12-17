/**
 * Plan 17 batch 3 (M15): the Instagram, Facebook and Google screens. The wizard's channel choice
 * and fields, the service fee split, the campaign page's channel card, "All channels" in reports
 * and on the home page, the wallet lines, the admin set-up page with its OAuth callback, the
 * search text review and the finance differences. With the switches off nothing social shows.
 */
import type {
  CampaignDetail,
  ChannelStats,
  ReconciliationItem,
  ReportResult,
  SocialCampaignInfo,
  SocialConnectionInfo,
  SocialStatus,
} from '@adspherio/shared';
import { cleanup, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { resetSessionForTests } from '@/lib/auth/session';
import { queryClient } from '@/lib/queryClient';
import {
  bpsFromPercentText,
  channelChangeNote,
  feeSplit,
  redirectTo,
  socialSizeKeys,
} from '@/lib/social';
import { googleDraftFrom, googleInput, metaDraftFrom, metaInput } from '@/lib/socialForms';
import { AdEditor } from '@/pages/campaigns/AdEditor';

import {
  campaign,
  fail,
  json,
  me,
  metrics,
  renderAt,
  renderWithProviders,
  stubApi,
  type ApiCall,
} from './fixtures/m12';

const status = (over: Partial<SocialStatus> = {}): SocialStatus => ({
  envEnabled: true,
  settingEnabled: true,
  active: true,
  providerMode: 'fake',
  channels: [
    { channel: 'meta', connected: true },
    { channel: 'google', connected: true },
  ],
  feeBps: 1_500,
  ...over,
});

const metaSocial = (over: Partial<SocialCampaignInfo> = {}): SocialCampaignInfo => ({
  channel: 'meta',
  meta: {
    objective: 'traffic',
    placements: ['instagram_feed', 'facebook_feed'],
    ageMin: 18,
    ageMax: 65,
    genders: [],
    primaryText: 'Fresh sweets for Diwali, made today.',
    headline: 'Order today',
    callToAction: 'shop_now',
  },
  google: null,
  feeBps: null,
  channelDailyBudgetPaise: null,
  launched: false,
  channelStatus: 'not_launched',
  review: { status: 'not_submitted', reason: null, at: null },
  lastSyncAt: null,
  syncPending: false,
  textReviewPending: false,
  approvedKeywords: null,
  syncProblem: null,
  ...over,
});

const searchSocial = (over: Partial<SocialCampaignInfo> = {}): SocialCampaignInfo => ({
  ...metaSocial(),
  channel: 'google',
  meta: null,
  google: {
    campaignType: 'search',
    keywords: [{ text: 'diwali sweets', matchType: 'phrase' }],
    headlines: ['Diwali sweets', 'Fresh today', 'Order online'],
    descriptions: ['Made today in Pune.', 'Free delivery over ₹500.'],
    finalUrl: 'https://sweets.example.in/diwali',
    genders: [],
  },
  ...over,
});

const socialCampaign = (over: Partial<CampaignDetail> = {}): CampaignDetail =>
  campaign({ channel: 'meta', social: metaSocial(), bidPaise: null, ...over });

const emptyReport = (over: Partial<ReportResult> = {}): ReportResult => ({
  groupBy: 'channel',
  from: '2026-12-02',
  to: '2026-12-08',
  rows: [],
  totals: metrics({ impressions: 0, clicks: 0, spendPaise: 0, ctr: null }),
  meta: { page: 1, limit: 25, total: 0, totalPages: 0 },
  lastUpdated: null,
  ...over,
});

const channelStats = (): ChannelStats => ({
  from: '2026-12-02',
  to: '2026-12-08',
  channels: [
    {
      channel: 'adspherio',
      label: 'Adspherio',
      impressions: 10_000,
      clicks: 100,
      spendPaise: 50_000,
      conversions: 4,
      ctr: 0.01,
    },
    {
      channel: 'instagram',
      label: 'Instagram',
      impressions: 6_000,
      clicks: 90,
      spendPaise: 23_000,
      conversions: 3,
      ctr: 0.015,
    },
    {
      channel: 'facebook',
      label: 'Facebook',
      impressions: 4_000,
      clicks: 40,
      spendPaise: 11_500,
      conversions: 1,
      ctr: 0.01,
    },
    {
      channel: 'google',
      label: 'Google',
      impressions: 2_000,
      clicks: 70,
      spendPaise: 34_500,
      conversions: 2,
      ctr: 0.035,
    },
  ],
  total: {
    impressions: 22_000,
    clicks: 300,
    spendPaise: 1_19_000,
    conversions: 10,
    ctr: 300 / 22_000,
  },
});

/** Social ads on (advertiser): status, an empty report and no ads. */
const socialOn =
  (
    over: Partial<SocialStatus> = {},
    extra: (call: ApiCall) => Promise<Response> | null = () => null,
  ) =>
  (call: ApiCall) =>
    extra(call) ??
    (call.path === '/advertiser/social/status'
      ? json(status(over))
      : call.path === '/reports'
        ? json(emptyReport())
        : call.path.endsWith('/ads')
          ? json([])
          : call.path === '/advertiser/campaigns'
            ? json([], { page: 1, limit: 100, total: 0, totalPages: 0 })
            : null);

/** Social ads off: the advertiser routes answer 404 (plan 17 S2). */
const socialOff = (call: ApiCall) =>
  call.path.startsWith('/advertiser/social')
    ? fail(404, { code: 'NOT_FOUND', message: 'Not found' })
    : call.path === '/reports'
      ? json(emptyReport())
      : call.path === '/advertiser/campaigns'
        ? json([], { page: 1, limit: 100, total: 0, totalPages: 0 })
        : null;

beforeEach(() => {
  resetSessionForTests();
  queryClient.clear();
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('social helpers (plan 17 S6, S7, S9)', () => {
  it('splits a budget into channel spend and the fee in whole paise', () => {
    expect(feeSplit(50_000, 1_500)).toEqual({ channelPaise: 43_478, feePaise: 6_522 });
    expect(feeSplit(1_00_000, 0)).toEqual({ channelPaise: 1_00_000, feePaise: 0 });
    const { channelPaise, feePaise } = feeSplit(99_999, 1_234);
    expect(channelPaise + feePaise).toBe(99_999);
  });

  it('reads the fee as a percentage without float maths', () => {
    expect(bpsFromPercentText('15')).toBe(1_500);
    expect(bpsFromPercentText('12.5')).toBe(1_250);
    expect(bpsFromPercentText('0.07')).toBe(7);
    expect(bpsFromPercentText('100')).toBe(10_000);
    expect(bpsFromPercentText('101')).toBeNull();
    expect(bpsFromPercentText('abc')).toBeNull();
  });

  it('keeps only the sizes a channel can use', () => {
    const meta = socialSizeKeys('meta');
    expect(meta).toContain('768x1024');
    expect(meta).toContain('300x250');
    expect(meta).not.toContain('728x90');
    const google = socialSizeKeys('google');
    expect(google).toContain('728x90');
    expect(google).not.toContain('320x480');
  });

  it('checks the channel fields and keys the errors by field', () => {
    const meta = metaInput({ ...metaDraftFrom(undefined), placements: [], ageMin: '70' });
    expect(meta.errors['meta.primaryText']).toBe('Enter the text of the ad');
    expect(meta.errors['meta.headline']).toBe('Enter a headline');
    expect(meta.errors['meta.placements']).toBe('Choose at least one placement');
    expect(meta.errors['meta.ageMin']).toBe('Enter an age from 18 to 65');
    const google = googleInput({
      ...googleDraftFrom(undefined),
      keywordsText: 'sweets',
      headlinesText: 'One\nA headline that is much longer than thirty',
      descriptionsText: 'Only one',
      finalUrl: 'http://shop.example.in',
    });
    expect(google.errors['google.headlines']).toBe(
      'Each headline can have up to 30 characters. Line 2 has 42.',
    );
    expect(google.errors['google.descriptions']).toBe('Add at least 2 descriptions');
    expect(google.errors['google.finalUrl']).toBe('Enter a link that starts with https://');
    const display = googleInput({ ...googleDraftFrom(undefined), campaignType: 'display' });
    expect(display.errors).toEqual({});
    expect(display.value.keywords).toEqual([]);
  });

  it('notes when the channel changed the status itself', () => {
    const paused = socialCampaign({
      status: 'paused',
      statusHistory: [
        { status: 'active', at: '2026-12-10T00:00:00Z', reason: null, note: null, byAdmin: false },
        {
          status: 'paused',
          at: '2026-12-11T00:00:00Z',
          reason: 'channel_paused',
          note: null,
          byAdmin: false,
        },
      ],
    });
    expect(channelChangeNote(paused)).toMatch(/paused in Instagram and Facebook/);
    expect(channelChangeNote(campaign())).toBeNull();
  });
});

describe('switched off: nothing social shows (plan 17 S2)', () => {
  it('keeps the wizard as it was, with no channel choice', async () => {
    const calls = stubApi('advertiser', socialOff);
    renderAt('/advertiser/campaigns/new');
    expect(await screen.findByLabelText('Campaign name')).toBeTruthy();
    expect(screen.getByText('Ad format')).toBeTruthy();
    expect(screen.queryByText('Where should the campaign run?')).toBeNull();
    expect(screen.queryByText(/Instagram/)).toBeNull();
    expect(calls.some((call) => call.path === '/advertiser/social/status')).toBe(true);
  });

  it('keeps the reports grouping and the home page without channels', async () => {
    const calls = stubApi('advertiser', socialOff);
    renderAt('/advertiser/reports?groupBy=channel');
    expect(await screen.findByRole('tab', { name: 'Websites / apps' })).toBeTruthy();
    expect(screen.queryByRole('tab', { name: 'All channels' })).toBeNull();
    expect(screen.queryByText('All channels side by side')).toBeNull();
    expect(calls.some((call) => call.path === '/advertiser/social/stats')).toBe(false);
  });

  it('shows no channel cards on the home page while the dashboard has none', async () => {
    stubApi('advertiser', (call) =>
      call.path === '/advertiser/dashboard'
        ? json({
            walletPaise: 0,
            lowBalanceAlertPaise: null,
            today: {
              spendPaise: 0,
              impressions: 0,
              viewableImpressions: 0,
              clicks: 0,
              conversions: 0,
              conversionValuePaise: 0,
            },
            last30: [],
            activeCampaigns: [],
            adsInReview: 0,
            alerts: [],
            channels: null,
            lastUpdated: null,
          })
        : null,
    );
    renderAt('/advertiser');
    expect(await screen.findByText('Wallet balance')).toBeTruthy();
    expect(screen.queryByText('By channel, last 30 days')).toBeNull();
  });
});

describe('wizard: channel choice and fields (plan 17 S6)', () => {
  it('creates an Instagram and Facebook draft with the Meta fields', async () => {
    const user = userEvent.setup();
    const calls = stubApi(
      'advertiser',
      socialOn({}, (call) =>
        call.method === 'POST' && call.path === '/advertiser/social/campaigns'
          ? json(socialCampaign({ id: 's1' }))
          : call.path === '/advertiser/campaigns/s1'
            ? json(socialCampaign({ id: 's1', wizardStep: 'ads' }))
            : null,
      ),
    );
    const router = renderAt('/advertiser/campaigns/new');
    expect(await screen.findByText('Where should the campaign run?')).toBeTruthy();
    await user.click(screen.getByRole('radio', { name: /Instagram and Facebook/ }));
    expect(
      await screen.findByRole('heading', { name: 'Instagram and Facebook campaign' }),
    ).toBeTruthy();
    // No bid and no Adspherio format choice for a social campaign.
    expect(screen.queryByText('Ad format')).toBeNull();

    await user.click(screen.getByRole('button', { name: 'Save and continue' }));
    expect(await screen.findByText('Enter the text of the ad')).toBeTruthy();
    expect(screen.getByText('Enter a headline')).toBeTruthy();
    expect(screen.getByLabelText('Headline').getAttribute('aria-describedby')).toContain(
      'meta-headline-error',
    );
    expect(calls.some((call) => call.path === '/advertiser/social/campaigns')).toBe(false);

    await user.type(screen.getByLabelText('Campaign name'), 'Diwali on Instagram');
    await user.click(screen.getByRole('radio', { name: /Leads/ }));
    await user.click(screen.getByRole('checkbox', { name: 'Instagram reels' }));
    await user.click(screen.getByRole('checkbox', { name: 'Facebook feed' }));
    await user.clear(screen.getByLabelText('Youngest age'));
    await user.type(screen.getByLabelText('Youngest age'), '25');
    await user.click(screen.getByRole('radio', { name: 'Women' }));
    await user.type(
      screen.getByLabelText('Text above the image or video'),
      'Fresh sweets for Diwali.',
    );
    await user.type(screen.getByLabelText('Headline'), 'Order today');
    await user.selectOptions(screen.getByLabelText('Button'), 'shop_now');
    await user.click(screen.getByRole('button', { name: 'Save and continue' }));

    await waitFor(() =>
      expect(router.state.location.pathname).toBe('/advertiser/campaigns/s1/setup'),
    );
    const post = calls.find(
      (call) => call.method === 'POST' && call.path === '/advertiser/social/campaigns',
    );
    expect(post?.body).toEqual({
      channel: 'meta',
      name: 'Diwali on Instagram',
      format: 'banner',
      meta: {
        objective: 'leads',
        placements: ['instagram_feed', 'instagram_reels'],
        ageMin: 25,
        ageMax: 65,
        genders: ['female'],
        primaryText: 'Fresh sweets for Diwali.',
        headline: 'Order today',
        callToAction: 'shop_now',
      },
    });
  });

  it('puts the API’s field errors back on the Google fields', async () => {
    const user = userEvent.setup();
    stubApi(
      'advertiser',
      socialOn({}, (call) =>
        call.method === 'POST' && call.path === '/advertiser/social/campaigns'
          ? fail(400, {
              code: 'VALIDATION_ERROR',
              message: 'Check the highlighted fields',
              details: [
                {
                  path: 'google.keywords.0.text',
                  message: 'Keywords cannot contain special characters',
                },
              ],
            })
          : null,
      ),
    );
    renderAt('/advertiser/campaigns/new');
    await user.click(await screen.findByRole('radio', { name: /^Google/ }));
    await user.type(screen.getByLabelText('Campaign name'), 'Search for sweets');
    await user.type(screen.getByLabelText('Keywords'), 'sweet shop pune');
    await user.type(screen.getByLabelText('Headlines'), 'Diwali sweets{enter}Fresh today');
    await user.type(
      screen.getByLabelText('Descriptions'),
      'Made today in Pune.{enter}Order online now.',
    );
    await user.type(screen.getByLabelText('Landing page'), 'https://sweets.example.in');
    await user.click(screen.getByRole('button', { name: 'Save and continue' }));
    // Checked here first: search ads need 3 headlines.
    expect(await screen.findByText('Add at least 3 headlines')).toBeTruthy();

    await user.type(screen.getByLabelText('Headlines'), '{enter}Order online');
    await user.click(screen.getByRole('button', { name: 'Save and continue' }));
    expect(await screen.findByText('Keywords cannot contain special characters')).toBeTruthy();
    const keywords = screen.getByLabelText('Keywords');
    expect(keywords.getAttribute('aria-invalid')).toBe('true');
    expect(keywords.getAttribute('aria-describedby')).toContain('google-keywords-error');
    expect(screen.getByRole('alert').textContent).toBe('Check the highlighted fields');
  });

  it('offers only connected channels', async () => {
    stubApi(
      'advertiser',
      socialOn({
        channels: [
          { channel: 'meta', connected: true },
          { channel: 'google', connected: false },
        ],
      }),
    );
    renderAt('/advertiser/campaigns/new');
    const google = await screen.findByRole('radio', { name: /^Google/ });
    expect(google.hasAttribute('disabled')).toBe(true);
    expect(screen.getByText('Google is not available yet.')).toBeTruthy();
  });

  it('shows the service fee on the budget step and skips placement', async () => {
    stubApi(
      'advertiser',
      socialOn({}, (call) =>
        call.path === '/advertiser/campaigns/c1'
          ? json(socialCampaign({ wizardStep: 'budget' }))
          : null,
      ),
    );
    renderAt('/advertiser/campaigns/c1/setup?step=budget');
    expect(await screen.findByRole('heading', { name: 'Budget and schedule' })).toBeTruthy();
    const split = await screen.findByText(/goes to/);
    expect(split.textContent).toBe(
      'Of your ₹500.00 a day, ₹434.78 goes to Instagram and Facebook and ₹65.22 is Adspherio’s service fee (15%). Both are taken from your wallet as the ads run.',
    );
    expect(screen.queryByText('Delivery')).toBeNull();
    expect(screen.queryByText('Placement')).toBeNull();
    expect(screen.getByText('Location')).toBeTruthy();
  });

  it('reviews a Google search draft without an ads step', async () => {
    stubApi(
      'advertiser',
      socialOn({}, (call) =>
        call.path === '/advertiser/campaigns/c1'
          ? json(
              campaign({
                channel: 'google',
                social: searchSocial(),
                bidPaise: null,
                wizardStep: 'review',
                ads: { total: 0, approved: 0, pendingReview: 0, rejected: 0, draft: 0 },
              }),
            )
          : null,
      ),
    );
    renderAt('/advertiser/campaigns/c1/setup');
    expect(await screen.findByRole('heading', { name: 'Review and submit' })).toBeTruthy();
    expect(screen.getByText('Google · Search')).toBeTruthy();
    expect(screen.getByText(/1 keyword \(phrase\): diwali sweets/)).toBeTruthy();
    expect(screen.getByText('Two reviews')).toBeTruthy();
    expect(screen.queryByText('Ads')).toBeNull();
    expect(
      await screen.findByText(/₹434.78 a day to Google and ₹65.22 service fee \(15%\)/),
    ).toBeTruthy();
  });
});

describe('campaign page of a social campaign (plan 17 S7, S8)', () => {
  it('shows the channel, its review and sync, and keeps the usual actions', async () => {
    const user = userEvent.setup();
    const live = socialCampaign({
      status: 'paused',
      social: metaSocial({
        launched: true,
        feeBps: 1_500,
        channelDailyBudgetPaise: 43_478,
        channelStatus: 'paused',
        review: {
          status: 'rejected',
          reason: 'Too much text in the image',
          at: '2026-12-11T05:00:00Z',
        },
        lastSyncAt: '2026-12-11T06:30:00Z',
        syncPending: true,
      }),
      statusHistory: [
        { status: 'active', at: '2026-12-10T00:00:00Z', reason: null, note: null, byAdmin: false },
        {
          status: 'paused',
          at: '2026-12-11T06:30:00Z',
          reason: 'channel_paused',
          note: null,
          byAdmin: false,
        },
      ],
    });
    const calls = stubApi(
      'advertiser',
      socialOn({}, (call) =>
        call.path === '/advertiser/campaigns/c1/resume'
          ? json({ ...live, status: 'active' })
          : call.path === '/advertiser/campaigns/c1'
            ? json(live)
            : null,
      ),
    );
    renderAt('/advertiser/campaigns/c1');
    expect(await screen.findByRole('heading', { name: 'On Instagram and Facebook' })).toBeTruthy();
    expect(screen.getAllByText('Instagram and Facebook').length).toBeGreaterThan(0);
    expect(screen.getByText('Instagram and Facebook did not approve the ad')).toBeTruthy();
    expect(screen.getByText(/Too much text in the image/)).toBeTruthy();
    expect(screen.getByText('Waiting to send a change')).toBeTruthy();
    expect(screen.getByText('Changed in Instagram and Facebook')).toBeTruthy();
    expect(screen.getAllByText(/₹434.78 a day to Instagram and Facebook/).length).toBe(2);
    expect(screen.getByText('11 Dec 2026, 12:00 pm')).toBeTruthy();
    expect(screen.queryByRole('tab', { name: 'A/B test' })).toBeNull();
    expect(screen.getByRole('button', { name: /Channel settings/ })).toBeTruthy();
    expect(screen.getByRole('button', { name: /Edit budget and dates/ })).toBeTruthy();
    // Results by placement come from the channel grouping.
    await waitFor(() =>
      expect(
        calls.some((call) => call.path === '/reports' && call.query.get('groupBy') === 'channel'),
      ).toBe(true),
    );

    await user.click(screen.getByRole('button', { name: /Resume/ }));
    await waitFor(() =>
      expect(
        calls.some(
          (call) => call.method === 'POST' && call.path === '/advertiser/campaigns/c1/resume',
        ),
      ).toBe(true),
    );
  });

  it('edits the budget without a bid and the channel fields with the text fixed', async () => {
    const user = userEvent.setup();
    const live = socialCampaign({ status: 'active', social: metaSocial({ launched: true }) });
    const calls = stubApi(
      'advertiser',
      socialOn({}, (call) =>
        call.path === '/advertiser/social/campaigns/c1/settings'
          ? json(live)
          : call.path === '/advertiser/campaigns/c1'
            ? json(live)
            : null,
      ),
    );
    renderAt('/advertiser/campaigns/c1');
    await user.click(await screen.findByRole('button', { name: /Edit budget and dates/ }));
    const budget = await screen.findByRole('dialog');
    expect(within(budget).queryByText(/Your bid/)).toBeNull();
    expect(within(budget).getByText(/goes to Instagram and Facebook/)).toBeTruthy();
    await user.click(within(budget).getByRole('button', { name: 'Save' }));
    await waitFor(() =>
      expect(
        calls.find((call) => call.method === 'PATCH' && call.path === '/advertiser/campaigns/c1')
          ?.body,
      ).toEqual({ budget: expect.objectContaining({ dailyBudgetPaise: 50_000 }) as unknown }),
    );

    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    await user.click(screen.getByRole('button', { name: /Channel settings/ }));
    const settings = await screen.findByRole('dialog');
    expect(within(settings).getByLabelText<HTMLInputElement>('Headline').disabled).toBe(true);
    expect(
      within(settings).getByText(/The goal cannot change once the campaign runs/),
    ).toBeTruthy();
    await user.click(within(settings).getByRole('checkbox', { name: 'Instagram stories' }));
    await user.click(within(settings).getByRole('button', { name: 'Save' }));
    await waitFor(() =>
      expect(
        calls.find(
          (call) =>
            call.method === 'PUT' && call.path === '/advertiser/social/campaigns/c1/settings',
        )?.body,
      ).toEqual({
        meta: expect.objectContaining({
          placements: ['instagram_feed', 'facebook_feed', 'instagram_stories'],
        }) as unknown,
      }),
    );
  });

  it('limits the ad sizes to the channel’s', async () => {
    stubApi('advertiser');
    renderWithProviders(
      <AdEditor
        open
        onOpenChange={() => undefined}
        campaignId="c1"
        format="banner"
        socialChannel="meta"
      />,
    );
    expect(await screen.findByText(/Instagram and Facebook use your largest image/)).toBeTruthy();
    expect(screen.queryByText(/Sizes marked “apps only”/)).toBeNull();
  });
});

describe('All channels (plan 17 S11)', () => {
  it('names the grouping and shows the channels side by side with the total', async () => {
    const calls = stubApi(
      'advertiser',
      socialOn({}, (call) =>
        call.path === '/advertiser/social/stats' ? json(channelStats()) : null,
      ),
    );
    renderAt('/advertiser/reports?groupBy=channel&from=2026-12-02&to=2026-12-08');
    expect(await screen.findByRole('tab', { name: 'All channels' })).toBeTruthy();
    const table = await screen.findByRole('table', { name: /Each channel and the total/ });
    const headers = within(table)
      .getAllByRole('columnheader')
      .map((cell) => cell.textContent);
    expect(headers).toEqual(['Adspherio', 'Instagram', 'Facebook', 'Google', 'Total']);
    const spend = within(table).getByRole('row', { name: /Spend/ });
    expect(spend.textContent).toContain('₹1,190.00');
    expect(spend.textContent).toContain('₹230.00');
    const stats = calls.find((call) => call.path === '/advertiser/social/stats');
    expect(stats?.query.get('from')).toBe('2026-12-02');
    expect(stats?.query.get('to')).toBe('2026-12-08');
  });

  it('says so when the channel totals cannot load', async () => {
    stubApi(
      'advertiser',
      socialOn({}, (call) =>
        call.path === '/advertiser/social/stats'
          ? fail(400, { code: 'BAD_REQUEST', message: 'The end is before the start' })
          : null,
      ),
    );
    renderAt('/advertiser/reports?groupBy=channel');
    expect(await screen.findByText('The channel totals could not load')).toBeTruthy();
    expect(screen.getByText('The end is before the start')).toBeTruthy();
  });

  it('shows one card per channel on the home page', async () => {
    stubApi('advertiser', (call) =>
      call.path === '/advertiser/dashboard'
        ? json({
            walletPaise: 0,
            lowBalanceAlertPaise: null,
            today: {
              spendPaise: 0,
              impressions: 0,
              viewableImpressions: 0,
              clicks: 0,
              conversions: 0,
              conversionValuePaise: 0,
            },
            last30: [],
            activeCampaigns: [],
            adsInReview: 0,
            alerts: [],
            channels: channelStats(),
            lastUpdated: null,
          })
        : null,
    );
    renderAt('/advertiser');
    const section = await screen.findByRole('region', { name: 'By channel, last 30 days' });
    for (const name of ['Adspherio', 'Instagram', 'Facebook', 'Google'])
      expect(within(section).getByRole('heading', { name })).toBeTruthy();
    expect(within(section).getByText(/Total: ₹1,190.00/)).toBeTruthy();
  });
});

describe('wallet lines (plan 17 S9)', () => {
  it('shows channel spend and the service fee as separate lines', async () => {
    stubApi(
      'advertiser',
      socialOn({}, (call) =>
        call.path === '/advertiser/wallet'
          ? json({
              availablePaise: 1_00_000,
              paidPaise: 1_00_000,
              promoPaise: 0,
              heldPaise: 0,
              refundablePaise: 1_00_000,
              reservedTodayPaise: 0,
              lowBalanceAlertPaise: null,
            })
          : call.path === '/advertiser/wallet/transactions'
            ? json(
                [
                  {
                    id: 'l1',
                    type: 'channel_spend_debit',
                    bucket: 'paid',
                    amountPaise: -43_478,
                    balanceAfterPaise: 56_522,
                    description: 'Diwali on Instagram',
                    createdAt: '2026-12-11T06:00:00Z',
                  },
                  {
                    id: 'l2',
                    type: 'service_fee_debit',
                    bucket: 'paid',
                    amountPaise: -6_522,
                    balanceAfterPaise: 50_000,
                    description: 'Diwali on Instagram',
                    createdAt: '2026-12-11T06:00:00Z',
                  },
                ],
                { page: 1, limit: 20, total: 2, totalPages: 1 },
              )
            : null,
      ),
    );
    renderAt('/advertiser/wallet');
    expect(await screen.findByText('Instagram, Facebook or Google ad spend')).toBeTruthy();
    expect(screen.getByText('Service fee')).toBeTruthy();
    expect(screen.getByText('-₹434.78')).toBeTruthy();
    expect(screen.getByText('-₹65.22')).toBeTruthy();
    expect(await screen.findByText(/service fee on it are separate lines/)).toBeTruthy();
  });
});

// ---------------------------------------------------------------------------------------------
// Admin
// ---------------------------------------------------------------------------------------------

const connection = (over: Partial<SocialConnectionInfo> = {}): SocialConnectionInfo => ({
  channel: 'meta',
  status: 'connected',
  managerAccount: { id: 'bm-123', name: 'Adspherio Business' },
  scopes: ['ads_management'],
  tokenExpiresAt: '2027-02-10T00:00:00Z',
  connectedAt: '2026-12-01T04:30:00Z',
  connectedBy: { id: 'a1', name: 'Riya Sharma' },
  childAccounts: 3,
  health: {
    lastRefreshAt: '2026-12-10T04:30:00Z',
    lastErrorAt: '2026-12-11T04:30:00Z',
    lastError: 'readSpend: rate_limited',
    errorsLast24h: 2,
    rateLimit: { usagePercent: 42, hitsLast24h: 1, lastLimitedAt: '2026-12-11T04:30:00Z' },
    lastSyncAt: '2026-12-11T06:30:00Z',
    lastSpendPullAt: '2026-12-11T06:00:00Z',
    heldCharges: 0,
  },
  ...over,
});

const business = (over: Record<string, unknown> = {}) => ({
  key: 'business',
  values: { commissionBps: 3_000, socialAdsEnabled: false, socialServiceFeeBps: 1_500, ...over },
  version: 7,
  updatedAt: null,
  updatedBy: null,
});

const adminSocial =
  (
    over: Partial<SocialStatus> = {},
    extra: (call: ApiCall) => Promise<Response> | null = () => null,
  ) =>
  (call: ApiCall) =>
    extra(call) ??
    (call.path === '/me'
      ? json({ ...me('admin'), isSuperAdmin: true })
      : call.path === '/admin/social/status'
        ? json(status({ settingEnabled: false, active: false, ...over }))
        : call.path === '/admin/settings'
          ? json([business()])
          : call.path === '/admin/social/connections'
            ? json([
                connection(),
                connection({
                  channel: 'google',
                  status: 'not_connected',
                  managerAccount: null,
                  tokenExpiresAt: null,
                  connectedAt: null,
                  connectedBy: null,
                  childAccounts: 0,
                }),
              ])
            : null);

describe('admin social channels (plan 17 S2, S4)', () => {
  it('shows the switches, the fee and each channel’s health', async () => {
    stubApi('admin', adminSocial());
    renderAt('/admin/social');
    expect(await screen.findByRole('heading', { name: 'Social channels' })).toBeTruthy();
    expect(await screen.findByText('Test mode: a pretend channel')).toBeTruthy();
    expect(screen.getByText(/Live mode needs the owner’s approved accounts/)).toBeTruthy();
    expect(await screen.findByText('Server switch (SOCIAL_ADS_ENABLED)')).toBeTruthy();
    expect(screen.getByText(/advertisers see nothing social now/)).toBeTruthy();
    const meta = (
      await screen.findByRole('heading', { name: 'Instagram and Facebook (Meta)' })
    ).closest('[data-slot="card"]') as HTMLElement;
    expect(within(meta).getByText('Connected', { selector: 'span' })).toBeTruthy();
    expect(within(meta).getByText('Adspherio Business · bm-123')).toBeTruthy();
    expect(within(meta).getByText('readSpend: rate_limited')).toBeTruthy();
    expect(within(meta).getByText('42%')).toBeTruthy();
    expect(within(meta).getByText('3')).toBeTruthy();
    expect(within(meta).getByText('10 Feb 2027, 5:30 am')).toBeTruthy();
    const google = screen
      .getByRole('heading', { name: 'Google Ads' })
      .closest('[data-slot="card"]') as HTMLElement;
    expect(within(google).getByText('Not connected')).toBeTruthy();
    expect(within(google).getByRole('button', { name: 'Connect' })).toBeTruthy();
  });

  it('saves the setting switch and the fee into the business settings', async () => {
    const user = userEvent.setup();
    const calls = stubApi(
      'admin',
      adminSocial({}, (call) =>
        call.method === 'PUT' && call.path === '/admin/settings/business'
          ? json(business({ socialAdsEnabled: true, socialServiceFeeBps: 1_250 }))
          : null,
      ),
    );
    renderAt('/admin/social');
    const fee = await screen.findByLabelText('Service fee (%)');
    await user.clear(fee);
    await user.type(fee, 'abc');
    await user.click(screen.getByRole('button', { name: 'Save' }));
    expect(
      await screen.findByText('Enter a share from 0 to 100, for example 15 or 12.5'),
    ).toBeTruthy();
    expect(fee.getAttribute('aria-invalid')).toBe('true');

    await user.click(
      screen.getByRole('switch', { name: 'Instagram, Facebook and Google ads for advertisers' }),
    );
    await user.clear(fee);
    await user.type(fee, '12.5');
    await user.click(screen.getByRole('button', { name: 'Save' }));
    expect(
      await screen.findByText('Write why you are switching social ads on or off'),
    ).toBeTruthy();
    expect(calls.some((call) => call.method === 'PUT')).toBe(false);
    await user.type(screen.getByLabelText(/^Reason/), 'Meta and Google approved');
    await user.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() =>
      expect(
        calls.find((call) => call.method === 'PUT' && call.path === '/admin/settings/business')
          ?.body,
      ).toEqual({
        version: 7,
        values: { commissionBps: 3_000, socialAdsEnabled: true, socialServiceFeeBps: 1_250 },
        note: 'Meta and Google approved',
      }),
    );
  });

  it('leaves the switch and the channel buttons to the super admin (L1)', async () => {
    stubApi(
      'admin',
      adminSocial({}, (call) => (call.path === '/me' ? json(me('admin')) : null)),
    );
    renderAt('/admin/social');
    const meta = (await screen.findByRole('heading', { name: /Meta/ })).closest(
      '[data-slot="card"]',
    ) as HTMLElement;
    expect(
      within(meta).getByText('Only the super admin can connect, renew or disconnect a channel.'),
    ).toBeTruthy();
    expect(within(meta).queryByRole('button', { name: 'Disconnect' })).toBeNull();
    const toggle = await screen.findByRole('switch', {
      name: 'Instagram, Facebook and Google ads for advertisers',
    });
    expect(toggle.hasAttribute('disabled')).toBe(true);
  });

  it('starts the sign-in with the channel and leaves for its page', async () => {
    const user = userEvent.setup();
    const go = vi.spyOn(redirectTo, 'go').mockImplementation(() => undefined);
    const calls = stubApi(
      'admin',
      adminSocial({}, (call) =>
        call.path === '/admin/social/connections/google/start'
          ? json({ authorizeUrl: 'https://accounts.google.com/o/oauth2/v2/auth?state=s' })
          : null,
      ),
    );
    renderAt('/admin/social');
    const google = (await screen.findByRole('heading', { name: 'Google Ads' })).closest(
      '[data-slot="card"]',
    ) as HTMLElement;
    await user.click(within(google).getByRole('button', { name: 'Connect' }));
    await waitFor(() =>
      expect(go).toHaveBeenCalledWith('https://accounts.google.com/o/oauth2/v2/auth?state=s'),
    );
    expect(
      calls.some(
        (call) => call.method === 'POST' && call.path === '/admin/social/connections/google/start',
      ),
    ).toBe(true);
  });

  it('shows the set-up only while the server switch is off', async () => {
    const calls = stubApi('admin', adminSocial({ envEnabled: false }));
    renderAt('/admin/social');
    expect(await screen.findByText('Connections open once the server switch is on')).toBeTruthy();
    expect((await screen.findAllByText('Off')).length).toBeGreaterThan(0);
    expect(calls.some((call) => call.path === '/admin/social/connections')).toBe(false);
  });

  it('finishes the sign-in once and goes back to the page', async () => {
    const calls = stubApi(
      'admin',
      adminSocial({}, (call) =>
        call.path === '/admin/social/connections/meta/callback' ? json(connection()) : null,
      ),
    );
    const router = renderAt(
      '/admin/social/callback/meta?code=fake-code-meta&state=abcdefghijklmnopqrstuvwxyz',
    );
    await waitFor(() => expect(router.state.location.pathname).toBe('/admin/social'));
    const posts = calls.filter((call) => call.path === '/admin/social/connections/meta/callback');
    expect(posts).toHaveLength(1);
    expect(posts[0]?.body).toEqual({
      code: 'fake-code-meta',
      state: 'abcdefghijklmnopqrstuvwxyz',
    });
  });

  it('explains a failed or cancelled sign-in', async () => {
    stubApi(
      'admin',
      adminSocial({}, (call) =>
        call.path === '/admin/social/connections/google/callback'
          ? fail(400, {
              code: 'BAD_REQUEST',
              message: 'This sign-in has expired or is not yours. Start again.',
            })
          : null,
      ),
    );
    renderAt('/admin/social/callback/google?code=x&state=abcdefghijklmnopqrstuvwxyz');
    expect(
      await screen.findByText('This sign-in has expired or is not yours. Start again.'),
    ).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Back to social channels' })).toBeTruthy();
    cleanup();

    const calls = stubApi('admin', adminSocial());
    renderAt('/admin/social/callback/meta?error=access_denied');
    expect(await screen.findByText(/The sign-in was cancelled/)).toBeTruthy();
    expect(calls.some((call) => call.path.endsWith('/callback'))).toBe(false);
  });

  it('reviews a search campaign’s ad text', async () => {
    const user = userEvent.setup();
    const pending = campaign({
      channel: 'google',
      social: searchSocial(),
      status: 'pending_review',
      ads: { total: 0, approved: 0, pendingReview: 0, rejected: 0, draft: 0 },
    });
    const calls = stubApi('admin', (call) =>
      call.path === '/admin/campaigns/c1'
        ? json({
            campaign: {
              ...pending,
              advertiser: { id: 'u1', name: 'Riya', email: 'r@x.com', businessName: 'Shree' },
            },
            ads: [],
          })
        : call.path === '/admin/campaigns/c1/experiments'
          ? json([])
          : call.path === '/admin/social/campaigns/c1/review'
            ? json({ ...pending, status: 'active' })
            : null,
    );
    renderAt('/admin/campaigns/c1');
    expect(await screen.findByRole('heading', { name: 'Search ad text' })).toBeTruthy();
    expect(screen.getByText('Diwali sweets | Fresh today | Order online')).toBeTruthy();
    await user.click(screen.getByRole('button', { name: 'Approve' }));
    await waitFor(() =>
      expect(calls.find((call) => call.path === '/admin/social/campaigns/c1/review')?.body).toEqual(
        { decision: 'approve' },
      ),
    );
  });

  it('reviews keywords changed on a running search campaign (L4)', async () => {
    const user = userEvent.setup();
    const running = campaign({
      channel: 'google',
      social: searchSocial({
        launched: true,
        textReviewPending: true,
        approvedKeywords: [{ text: 'diwali sweets', matchType: 'phrase' }],
        google: {
          ...searchSocial().google!,
          keywords: [{ text: 'kaju katli', matchType: 'exact' }],
        },
      }),
      status: 'active',
      ads: { total: 0, approved: 0, pendingReview: 0, rejected: 0, draft: 0 },
    });
    const calls = stubApi('admin', (call) =>
      call.path === '/admin/campaigns/c1'
        ? json({
            campaign: {
              ...running,
              advertiser: { id: 'u1', name: 'Riya', email: 'r@x.com', businessName: 'Shree' },
            },
            ads: [],
          })
        : call.path === '/admin/campaigns/c1/experiments'
          ? json([])
          : call.path === '/admin/social/campaigns/c1/review'
            ? json(running)
            : null,
    );
    renderAt('/admin/campaigns/c1');
    expect(await screen.findByText('diwali sweets (phrase)')).toBeTruthy();
    expect(screen.getByText('kaju katli (exact)')).toBeTruthy();
    await user.click(screen.getByRole('button', { name: 'Reject' }));
    await user.type(
      screen.getByLabelText('Reason (shown to the advertiser)'),
      'Brand name not yours',
    );
    await user.click(screen.getByRole('button', { name: 'Reject' }));
    await waitFor(() =>
      expect(calls.find((call) => call.path === '/admin/social/campaigns/c1/review')?.body).toEqual(
        { decision: 'reject', reason: 'Brand name not yours' },
      ),
    );
  });

  it('tells the advertiser that new keywords wait for review (L4)', async () => {
    stubApi(
      'advertiser',
      socialOn({}, (call) =>
        call.path === '/advertiser/campaigns/c1'
          ? json(
              campaign({
                channel: 'google',
                status: 'active',
                social: searchSocial({ launched: true, textReviewPending: true }),
              }),
            )
          : null,
      ),
    );
    renderAt('/advertiser/campaigns/c1');
    expect(await screen.findByText('New keywords wait for our review')).toBeTruthy();
  });

  it('lists the social reconciliation differences in finance', async () => {
    const rows: ReconciliationItem[] = [
      {
        date: '2026-12-10',
        ok: false,
        checks: [
          {
            name: 'payments_vs_topup_credits',
            expected: 0,
            actual: 0,
            tolerance: 0,
            unit: 'paise',
            ok: true,
          },
          {
            name: 'social_meta_pulled_vs_channel',
            expected: 1_00_000,
            actual: 99_500,
            tolerance: 100,
            unit: 'paise',
            ok: false,
          },
          {
            name: 'social_google_charged_vs_pulled',
            expected: 5_000,
            actual: 5_000,
            tolerance: 100,
            unit: 'paise',
            ok: true,
          },
        ],
      },
    ];
    stubApi('admin', (call) =>
      call.path === '/admin/finance/reconciliations'
        ? json(rows, { page: 1, limit: 30, total: 1, totalPages: 1 })
        : null,
    );
    renderAt('/admin/finance?tab=reconciliation');
    const card = (
      await screen.findByRole('heading', { name: 'Instagram, Facebook and Google differences' })
    ).closest('[data-slot="card"]') as HTMLElement;
    const table = within(card).getByRole('table');
    expect(within(table).getAllByRole('row')).toHaveLength(2);
    const row = within(table).getAllByRole('row')[1]!;
    expect(row.textContent).toContain('2026-12-10');
    expect(row.textContent).toContain(
      'Instagram and Facebook: billed by the channel = spend we pulled',
    );
    expect(row.textContent).toContain('-₹5.00');
    expect(screen.getByText(/Google: charged to wallets = spend we pulled/)).toBeTruthy();
  });
});
