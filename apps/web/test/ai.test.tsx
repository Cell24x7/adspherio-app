/** Plan 16 batch 2: the AI assistant screens (write with AI, suggest for me, review note, admin). */
import type {
  AdInfo,
  AiAdTextAnswer,
  AiAgreementWeek,
  AiReviewInfo,
  AiSettingsInfo,
  AiStatus,
  AiTargetingAnswer,
  AiUsageReport,
} from '@adspherio/shared';
import { cleanup, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { centsFromDollarText, spentBps, usdFromCents, usdFromMicros } from '@/lib/ai';
import { resetSessionForTests } from '@/lib/auth/session';
import { queryClient } from '@/lib/queryClient';
import { AdEditor } from '@/pages/campaigns/AdEditor';

import {
  campaign,
  fail,
  json,
  renderAt,
  renderWithProviders as wrap,
  stubApi,
} from './fixtures/m12';

const status = (over: Partial<AiStatus> = {}): AiStatus => ({
  enabled: true,
  testMode: false,
  dailyLimit: 50,
  usedToday: 3,
  ...over,
});

const baseAd = (over: Partial<AdInfo> = {}): AdInfo => ({
  id: 'a1',
  campaignId: 'c1',
  name: 'Diwali ad',
  format: 'native',
  status: 'draft',
  altText: null,
  categorySlug: 'food',
  appendClickId: true,
  policyAcceptedAt: '2026-12-08T00:00:00Z',
  review: null,
  pendingChange: null,
  adminHold: null,
  pausedBy: null,
  submittedAt: null,
  createdAt: '2026-12-08T00:00:00Z',
  updatedAt: '2026-12-08T00:00:00Z',
  banners: [],
  video: null,
  native: {
    headline: 'Old headline',
    body: 'Old text for the ad.',
    brandName: 'Shree Sweets',
    ctaKey: 'learn_more',
    ctaLabel: 'Learn more',
    image: {
      key: 'creatives/images/main.jpg',
      url: 'https://cdn.adspherio.com/main.jpg',
      smallUrl: 'https://cdn.adspherio.com/small-main.jpg',
      mime: 'image/jpeg',
      bytes: 100 * 1024,
      width: 1200,
      height: 628,
    },
    squareImage: null,
    logo: {
      key: 'creatives/images/logo.png',
      url: 'https://cdn.adspherio.com/logo.png',
      smallUrl: 'https://cdn.adspherio.com/small-logo.png',
      mime: 'image/png',
      bytes: 20 * 1024,
      width: 256,
      height: 256,
    },
  },
  landingUrl: 'https://sweets.example.in/diwali',
  landingDomain: 'sweets.example.in',
  ...over,
});

const nativeAnswer = (over: Partial<AiAdTextAnswer> = {}): AiAdTextAnswer => ({
  testMode: false,
  result: 'ok',
  format: 'native',
  language: 'hi',
  options: [
    {
      format: 'native',
      headline: 'दिवाली की मिठाई, घर तक',
      body: 'ताज़ा मिठाई, आज ही ऑर्डर करें।',
      ctaKey: 'order_now',
      ctaLabel: 'Order now',
    },
    {
      format: 'native',
      headline: 'Fresh sweets for Diwali',
      body: 'Made today, delivered in Pune.',
      ctaKey: 'shop_now',
      ctaLabel: 'Shop now',
    },
    {
      format: 'native',
      headline: 'Gift boxes for every family',
      body: 'Choose a box and we deliver it.',
      ctaKey: 'learn_more',
      ctaLabel: 'Learn more',
    },
  ],
  dropped: 1,
  landingPageUsed: true,
  message: null,
  ...over,
});

beforeEach(() => {
  resetSessionForTests();
  queryClient.clear();
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('AI amounts (plan 16 A8)', () => {
  it('shows US dollars from whole micros and cents, and parses dollar text without floats', () => {
    expect(usdFromCents(5_000)).toBe('$50.00');
    expect(usdFromCents(123_456_7)).toBe('$12,345.67');
    expect(usdFromMicros(123_450_000)).toBe('$123.45');
    expect(usdFromMicros(4_000)).toBe('under $0.01');
    expect(usdFromMicros(0)).toBe('$0.00');
    expect(centsFromDollarText('75.5')).toBe(7_550);
    expect(centsFromDollarText('$1,250.75')).toBe(125_075);
    expect(centsFromDollarText('0.1')).toBe(10);
    expect(centsFromDollarText('12.345')).toBeNull();
    expect(centsFromDollarText('ten')).toBeNull();
    expect(spentBps(25_000_000, 5_000)).toBe(5_000);
    expect(spentBps(1, 0)).toBeNull();
  });
});

describe('ad editor: write with AI (AIA-02)', () => {
  it('asks with the ad’s landing page, shows labelled options and fills the native fields', async () => {
    const calls = stubApi('advertiser', ({ method, path }) => {
      if (path === '/advertiser/ai/status') return json(status());
      if (method === 'POST' && path === '/advertiser/ai/ad-text') return json(nativeAnswer());
      if (method === 'PUT' && path === '/advertiser/ads/a1') return json(baseAd());
      return null;
    });
    const user = userEvent.setup();
    wrap(
      <AdEditor
        open
        onOpenChange={() => undefined}
        campaignId="c1"
        format="native"
        ad={baseAd()}
      />,
    );
    await user.click(await screen.findByRole('button', { name: 'Write with AI' }));
    const dialog = await screen.findByRole('dialog', { name: 'Write with AI' });
    expect(within(dialog).getByText(/Check every claim/)).toBeTruthy();
    expect(within(dialog).getByText('47 of 50 suggestions left today')).toBeTruthy();
    // The landing page defaults to the ad's.
    expect(within(dialog).getByLabelText<HTMLInputElement>(/Landing page/).value).toBe(
      'https://sweets.example.in/diwali',
    );
    expect(within(dialog).getByRole('radiogroup', { name: 'Language' })).toBeTruthy();

    // The product is needed; nothing is sent without it.
    await user.click(within(dialog).getByRole('button', { name: 'Write options' }));
    expect(await within(dialog).findByText('Describe the product or service')).toBeTruthy();
    expect(within(dialog).getByLabelText('Product or service').getAttribute('aria-invalid')).toBe(
      'true',
    );
    expect(calls.some((call) => call.path === '/advertiser/ai/ad-text')).toBe(false);

    await user.type(within(dialog).getByLabelText('Product or service'), 'Diwali sweets');
    await user.type(within(dialog).getByLabelText(/Offer/), '20% off till Sunday');
    await user.click(within(dialog).getByRole('radio', { name: 'Hindi' }));
    await user.click(within(dialog).getByRole('button', { name: 'Write options' }));
    await waitFor(() =>
      expect(calls.find((call) => call.path === '/advertiser/ai/ad-text')?.body).toEqual({
        campaignId: 'c1',
        format: 'native',
        language: 'hi',
        product: 'Diwali sweets',
        offer: '20% off till Sunday',
        landingUrl: 'https://sweets.example.in/diwali',
        categorySlug: 'food',
      }),
    );
    const results = within(dialog).getByRole('region', { name: 'Suggestions' });
    expect(results.getAttribute('aria-live')).toBe('polite');
    expect(await within(results).findByText('3 suggestions')).toBeTruthy();
    // Every option is labelled as a suggestion; Hindi text is marked as Hindi.
    expect(within(results).getAllByText('AI suggestion')).toHaveLength(3);
    expect(
      within(results).getByText('दिवाली की मिठाई, घर तक').closest('[lang]')?.getAttribute('lang'),
    ).toBe('hi');
    expect(within(results).getByText(/1 more option was left out/)).toBeTruthy();
    expect(within(results).getByText(/Written with the text of your landing page/)).toBeTruthy();
    expect(within(results).queryByText('Test mode')).toBeNull();

    await user.click(within(results).getByRole('button', { name: 'Use option 2' }));
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Write with AI' })).toBeNull());
    // The editor has the texts; the advertiser can still edit them.
    expect(screen.getByLabelText<HTMLInputElement>('Headline').value).toBe(
      'Fresh sweets for Diwali',
    );
    expect(screen.getByLabelText<HTMLTextAreaElement>('Text').value).toBe(
      'Made today, delivered in Pune.',
    );
    expect(screen.getByRole('combobox', { name: 'Button' }).textContent).toContain('Shop now');
    await user.type(screen.getByLabelText('Headline'), '!');

    await user.click(screen.getByRole('checkbox', { name: /ad content policy/ }));
    await user.click(screen.getByRole('button', { name: 'Save ad' }));
    await waitFor(() =>
      expect(calls.find((call) => call.method === 'PUT')?.body).toMatchObject({
        native: {
          headline: 'Fresh sweets for Diwali!',
          body: 'Made today, delivered in Pune.',
          ctaKey: 'shop_now',
          brandName: 'Shree Sweets',
        },
      }),
    );
    // Nothing was saved by the AI itself.
    expect(calls.filter((call) => call.method === 'PUT')).toHaveLength(1);
  });

  it('fills the video description and button text, and shows test mode', async () => {
    stubApi('advertiser', ({ path }) => {
      if (path === '/advertiser/ai/status') return json(status({ testMode: true }));
      if (path === '/advertiser/ai/ad-text')
        return json({
          ...nativeAnswer(),
          testMode: true,
          format: 'video',
          language: 'en',
          dropped: 0,
          landingPageUsed: false,
          message: 'Test mode: these are fixed sample texts, not written for your product.',
          options: [
            { format: 'video', title: 'See how it is made', ctaText: 'Order now' },
            { format: 'video', title: 'A quick look at our sweets', ctaText: 'See the range' },
            { format: 'video', title: 'Why people come back', ctaText: 'Learn more' },
          ],
        } satisfies AiAdTextAnswer);
      return null;
    });
    const user = userEvent.setup();
    wrap(<AdEditor open onOpenChange={() => undefined} campaignId="c1" format="video" />);
    await user.click(await screen.findByRole('button', { name: 'Write with AI' }));
    const dialog = await screen.findByRole('dialog', { name: 'Write with AI' });
    // A new ad has no landing page yet: the field is empty (the campaign's newest ad is used).
    expect(within(dialog).getByLabelText<HTMLInputElement>(/Landing page/).value).toBe('');
    await user.type(within(dialog).getByLabelText('Product or service'), 'Sweets');
    await user.click(within(dialog).getByRole('button', { name: 'Write options' }));
    expect(await within(dialog).findByText(/fixed sample texts/)).toBeTruthy();
    expect(within(dialog).getAllByText('Test mode').length).toBeGreaterThan(0);
    await user.click(within(dialog).getByRole('button', { name: 'Use option 1' }));
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Write with AI' })).toBeNull());
    expect(screen.getByLabelText<HTMLInputElement>(/^Description/).value).toBe(
      'See how it is made',
    );
    expect(screen.getByLabelText<HTMLInputElement>(/Button text/).value).toBe('Order now');
  });

  it('shows banner options as text for the image with a copy button, never filling a field', async () => {
    stubApi('advertiser', ({ path }) => {
      if (path === '/advertiser/ai/status') return json(status());
      if (path === '/advertiser/ai/ad-text')
        return json({
          ...nativeAnswer(),
          format: 'banner',
          language: 'en',
          dropped: 0,
          options: [
            { format: 'banner', headline: 'Fresh every day', line: 'Order online today' },
            { format: 'banner', headline: 'Diwali boxes', line: 'Gifts for the family' },
            { format: 'banner', headline: 'Made in Pune', line: 'Since 1985' },
          ],
        } satisfies AiAdTextAnswer);
      return null;
    });
    const user = userEvent.setup();
    wrap(<AdEditor open onOpenChange={() => undefined} campaignId="c1" format="banner" />);
    await user.click(await screen.findByRole('button', { name: 'Write with AI' }));
    const dialog = await screen.findByRole('dialog', { name: 'Write with AI' });
    expect(within(dialog).getByText(/You make the image yourself/)).toBeTruthy();
    await user.type(within(dialog).getByLabelText('Product or service'), 'Sweets');
    await user.click(within(dialog).getByRole('button', { name: 'Write options' }));
    expect(
      await within(dialog).findByRole('heading', { name: 'Text for your image' }),
    ).toBeTruthy();
    expect(within(dialog).queryByRole('button', { name: /Use option/ })).toBeNull();
    await user.click(within(dialog).getByRole('button', { name: 'Copy the text of option 2' }));
    expect(await navigator.clipboard.readText()).toBe('Diwali boxes\nGifts for the family');
    expect(
      await within(dialog).findByRole('button', { name: 'Copy the text of option 2: copied' }),
    ).toBeTruthy();
  });

  it('explains the daily limit, the switch, no suggestion and errors in plain words', async () => {
    const answers = [
      () =>
        fail(429, {
          code: 'RATE_LIMITED',
          message: 'You have used today’s 50 AI suggestions. Try again tomorrow.',
        }),
      () => fail(403, { code: 'FORBIDDEN', message: 'AI suggestions are switched off right now.' }),
      () =>
        json(
          nativeAnswer({
            result: 'no_suggestion',
            options: [],
            message: 'No suggestion this time. Try describing the product differently.',
          }),
        ),
      () =>
        fail(500, { code: 'INTERNAL_ERROR', message: 'Something went wrong. Please try again' }),
    ];
    stubApi('advertiser', ({ path }) => {
      if (path === '/advertiser/ai/status') return json(status());
      if (path === '/advertiser/ai/ad-text') return answers.shift()!();
      return null;
    });
    const user = userEvent.setup();
    wrap(<AdEditor open onOpenChange={() => undefined} campaignId="c1" format="native" />);
    await user.click(await screen.findByRole('button', { name: 'Write with AI' }));
    const dialog = await screen.findByRole('dialog', { name: 'Write with AI' });
    await user.type(within(dialog).getByLabelText('Product or service'), 'Sweets');
    const write = async () =>
      user.click(within(dialog).getByRole('button', { name: /Write (new )?options/ }));

    await write();
    expect(await within(dialog).findByText('Limit reached')).toBeTruthy();
    expect(within(dialog).getByText(/used today’s 50 AI suggestions/)).toBeTruthy();
    expect(within(dialog).getByText('You can still write the ad yourself.')).toBeTruthy();

    await write();
    expect(await within(dialog).findByText('AI suggestions are switched off')).toBeTruthy();

    await write();
    expect(await within(dialog).findByText('No suggestion this time')).toBeTruthy();
    expect(within(dialog).getByText(/Try describing the product differently/)).toBeTruthy();

    await write();
    expect(await within(dialog).findByText('No suggestions right now')).toBeTruthy();
    expect(within(dialog).getByText('Something went wrong. Please try again')).toBeTruthy();
  });

  it('puts API field errors on the fields, and stops when today’s suggestions are used', async () => {
    stubApi('advertiser', ({ path }) => {
      if (path === '/advertiser/ai/status') return json(status({ usedToday: 50 }));
      return null;
    });
    const user = userEvent.setup();
    wrap(<AdEditor open onOpenChange={() => undefined} campaignId="c1" format="native" />);
    await user.click(await screen.findByRole('button', { name: 'Write with AI' }));
    const dialog = await screen.findByRole('dialog', { name: 'Write with AI' });
    expect(within(dialog).getByText('Limit reached')).toBeTruthy();
    expect(within(dialog).getByText('0 of 50 suggestions left today')).toBeTruthy();
    expect(
      within(dialog).getByRole<HTMLButtonElement>('button', { name: 'Write options' }).disabled,
    ).toBe(true);
  });

  it('shows field errors from the API on the form', async () => {
    stubApi('advertiser', ({ path }) => {
      if (path === '/advertiser/ai/status') return json(status());
      if (path === '/advertiser/ai/ad-text')
        return fail(400, {
          code: 'VALIDATION_ERROR',
          message: 'Check the landing page',
          details: [{ path: 'landingUrl', message: 'The landing page could not be read' }],
        });
      return null;
    });
    const user = userEvent.setup();
    wrap(<AdEditor open onOpenChange={() => undefined} campaignId="c1" format="native" />);
    await user.click(await screen.findByRole('button', { name: 'Write with AI' }));
    const dialog = await screen.findByRole('dialog', { name: 'Write with AI' });
    await user.type(within(dialog).getByLabelText('Product or service'), 'Sweets');
    await user.type(within(dialog).getByLabelText(/Landing page/), 'https://shop.example.in');
    await user.click(within(dialog).getByRole('button', { name: 'Write options' }));
    expect(await within(dialog).findByText('The landing page could not be read')).toBeTruthy();
    expect(
      within(dialog)
        .getByLabelText(/Landing page/)
        .getAttribute('aria-invalid'),
    ).toBe('true');
    expect(within(dialog).getByText('Check the details')).toBeTruthy();
  });

  it('hides the button while AI suggestions are switched off', async () => {
    stubApi('advertiser', ({ path }) => {
      if (path === '/advertiser/ai/status') return json(status({ enabled: false }));
      return null;
    });
    wrap(<AdEditor open onOpenChange={() => undefined} campaignId="c1" format="native" />);
    expect(await screen.findByRole('heading', { name: 'New native ad' })).toBeTruthy();
    await waitFor(() =>
      expect(queryClient.getQueryData(['advertiser', 'ai', 'status'])).toBeTruthy(),
    );
    expect(screen.queryByRole('button', { name: 'Write with AI' })).toBeNull();
  });
});

// ---------------------------------------------------------------------------------------------

const targetingAnswer = (over: Partial<AiTargetingAnswer> = {}): AiTargetingAnswer => ({
  testMode: false,
  result: 'ok',
  suggestion: {
    geoInclude: [
      {
        level: 'radius',
        center: { lat: 18.52, lng: 73.85 },
        radiusKm: 10,
        label: '10 km around Pune',
      },
    ],
    devicePreset: 'mobile',
    devices: ['mobile'],
    hoursPreset: 'evening',
    dayParts: [{ days: [0, 1, 2, 3, 4, 5, 6], startMinute: 1_080, endMinute: 1_320 }],
    interests: ['food'],
    pricingModel: 'cpm',
    bidPaise: 2_000,
    budgetLevel: 'medium',
    dailyBudgetPaise: 80_000,
    explanation: 'Sweet shops sell most in the evening, close to home, on phones.',
  },
  reach: {
    enoughData: true,
    impressionsPerDay: { low: 12_000, high: 18_000 },
    peoplePerDay: { low: 3_000, high: 4_500 },
    expected: {
      impressionsPerDay: { low: 9_000, high: 11_000 },
      clicksPerDay: { low: 20, high: 35 },
      viewsPerDay: null,
      limitedBy: 'budget',
    },
    notes: [],
  },
  budgetOptions: [
    { level: 'low', dailyBudgetPaise: 40_000 },
    { level: 'medium', dailyBudgetPaise: 80_000 },
    { level: 'high', dailyBudgetPaise: 1_60_000 },
  ],
  message: null,
  ...over,
});

describe('campaign wizard: suggest for me (AIA-03)', () => {
  it('asks with the business, place and goal, explains the picks and fills the step only on Apply', async () => {
    const calls = stubApi('advertiser', ({ method, path }) => {
      if (path === '/advertiser/campaigns/c1' && method === 'GET') return json(campaign());
      if (path === '/advertiser/campaigns/c1' && method === 'PATCH')
        return json(campaign({ wizardStep: 'review' }));
      if (path === '/advertiser/campaigns/c1/ads') return json([]);
      if (path === '/advertiser/ai/status') return json(status());
      if (path === '/advertiser/ai/targeting') return json(targetingAnswer());
      return null;
    });
    const user = userEvent.setup();
    renderAt('/advertiser/campaigns/c1/setup?step=targeting');
    const open = await screen.findByRole('button', { name: 'Suggest for me' });
    await waitFor(() => expect((open as HTMLButtonElement).disabled).toBe(false));
    expect(open.getAttribute('aria-expanded')).toBe('false');
    await user.click(open);
    expect(
      screen.getByRole('button', { name: 'Hide suggestions' }).getAttribute('aria-expanded'),
    ).toBe('true');

    await user.click(screen.getByRole('button', { name: 'Get suggestions' }));
    expect(await screen.findByText('Describe the business')).toBeTruthy();
    expect(screen.getByText('Enter a city or a pincode')).toBeTruthy();
    await user.type(screen.getByLabelText('Type of business'), 'Sweet shop');
    await user.type(screen.getByLabelText('City or pincode'), '4110');
    await user.click(screen.getByRole('button', { name: 'Get suggestions' }));
    expect(await screen.findByText('A pincode has 6 digits')).toBeTruthy();
    await user.type(screen.getByLabelText('City or pincode'), '01');
    expect(screen.getByRole('radiogroup', { name: 'What do you want most?' })).toBeTruthy();
    await user.click(screen.getByRole('radio', { name: /^Sales/ }));
    await user.click(screen.getByRole('button', { name: 'Get suggestions' }));

    await waitFor(() =>
      expect(calls.find((call) => call.path === '/advertiser/ai/targeting')?.body).toEqual({
        businessType: 'Sweet shop',
        pincode: '411001',
        goal: 'sales',
        format: 'banner',
      }),
    );
    const box = (await screen.findByRole('heading', { name: 'Suggested targeting' })).closest(
      'div',
    )!.parentElement!;
    expect(within(box).getByText('AI suggestion')).toBeTruthy();
    expect(within(box).getByText(/Sweet shops sell most in the evening/)).toBeTruthy();
    expect(within(box).getByText('10 km around Pune')).toBeTruthy();
    expect(within(box).getByText('Mobile only')).toBeTruthy();
    expect(within(box).getByText('6 PM to 10 PM')).toBeTruthy();
    expect(within(box).getByText('Food')).toBeTruthy();
    expect(within(box).getByText(/worked out by Adspherio, not by the AI/)).toBeTruthy();
    expect(within(box).getByText('3,000 – 4,500')).toBeTruthy();
    expect(within(box).getByText(/Other levels: low ₹400.00, high ₹1,600.00/)).toBeTruthy();
    // Nothing is applied yet.
    expect(screen.queryByLabelText('Daily budget')).toBeNull();
    expect(screen.queryByRole('button', { name: /Remove 10 km around Pune/ })).toBeNull();

    await user.click(screen.getByRole('button', { name: 'Apply' }));
    const budget = await screen.findByLabelText('Daily budget');
    expect((budget as HTMLInputElement).value).toBe('800');
    // The advertiser can change anything: a lower daily budget.
    await user.clear(budget);
    await user.type(budget, '600');
    await user.click(screen.getByRole('button', { name: 'Save and continue' }));
    await waitFor(() => expect(calls.find((call) => call.method === 'PATCH')).toBeTruthy());
    const body = calls.find((call) => call.method === 'PATCH')?.body as {
      targeting: Record<string, unknown>;
      budget: Record<string, unknown>;
    };
    expect(body.targeting).toMatchObject({
      geoInclude: targetingAnswer().suggestion!.geoInclude,
      devices: ['mobile'],
      dayParts: targetingAnswer().suggestion!.dayParts,
      interests: ['food'],
    });
    expect(body.budget).toMatchObject({ dailyBudgetPaise: 60_000, totalBudgetPaise: 5_00_000 });
  });

  it('keeps the budget when not applied, and shows unknown places and limits in plain words', async () => {
    const answers = [
      () =>
        fail(400, {
          code: 'VALIDATION_ERROR',
          message: 'We could not find this city',
          details: [{ path: 'city', message: 'Check the spelling or enter a pincode' }],
        }),
      () =>
        fail(429, {
          code: 'RATE_LIMITED',
          message:
            'AI suggestions have reached this month’s limit. Everything still works without them.',
        }),
      () =>
        json(
          targetingAnswer({
            result: 'no_suggestion',
            suggestion: null,
            reach: null,
            message: 'No suggestion this time. You can still choose the targeting yourself.',
          }),
        ),
    ];
    const calls = stubApi('advertiser', ({ method, path }) => {
      if (path === '/advertiser/campaigns/c1' && method === 'GET') return json(campaign());
      if (path === '/advertiser/campaigns/c1' && method === 'PATCH') return json(campaign());
      if (path === '/advertiser/campaigns/c1/ads') return json([]);
      if (path === '/advertiser/ai/status') return json(status());
      if (path === '/advertiser/ai/targeting') return answers.shift()!();
      return null;
    });
    const user = userEvent.setup();
    renderAt('/advertiser/campaigns/c1/setup?step=targeting');
    const open = await screen.findByRole('button', { name: 'Suggest for me' });
    await waitFor(() => expect((open as HTMLButtonElement).disabled).toBe(false));
    await user.click(open);
    await user.type(screen.getByLabelText('Type of business'), 'Bakery');
    await user.type(screen.getByLabelText('City or pincode'), 'Puen');
    await user.click(screen.getByRole('button', { name: 'Get suggestions' }));
    expect(await screen.findByText('Check the spelling or enter a pincode')).toBeTruthy();
    expect(screen.getByLabelText('City or pincode').getAttribute('aria-invalid')).toBe('true');
    expect(calls.find((call) => call.path === '/advertiser/ai/targeting')?.body).toMatchObject({
      city: 'Puen',
    });

    await user.click(screen.getByRole('button', { name: 'Get suggestions' }));
    expect(await screen.findByText('Limit reached')).toBeTruthy();
    expect(screen.getByText(/reached this month’s limit/)).toBeTruthy();

    await user.click(screen.getByRole('button', { name: 'Get suggestions' }));
    expect(await screen.findByText('No suggestion this time')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Apply' })).toBeNull();

    await user.click(screen.getByRole('button', { name: 'Save and continue' }));
    await waitFor(() => expect(calls.find((call) => call.method === 'PATCH')).toBeTruthy());
    expect(calls.find((call) => call.method === 'PATCH')?.body).not.toHaveProperty('budget');
  });

  it('says so when AI suggestions are switched off', async () => {
    stubApi('advertiser', ({ path }) => {
      if (path === '/advertiser/campaigns/c1') return json(campaign());
      if (path === '/advertiser/campaigns/c1/ads') return json([]);
      if (path === '/advertiser/ai/status') return json(status({ enabled: false }));
      return null;
    });
    renderAt('/advertiser/campaigns/c1/setup?step=targeting');
    expect(
      await screen.findByText(
        'AI suggestions are not available right now. Choose the targeting below yourself.',
      ),
    ).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Suggest for me' })).toBeNull();
  });
});

// ---------------------------------------------------------------------------------------------

const review = (over: Partial<AiReviewInfo> = {}): AiReviewInfo => ({
  verdict: 'needs_attention',
  flags: [
    {
      category: 'misleading_claim',
      reason: '“Guaranteed results” cannot be promised.',
      source: 'rule',
    },
    { category: 'landing_mismatch', reason: 'The page sells shoes, the ad sweets.', source: 'ai' },
  ],
  summary: 'The claim and the landing page need a look.',
  testMode: false,
  at: '2026-12-14T06:30:00Z',
  current: true,
  ...over,
});

const adminAd = (aiReview: AiReviewInfo | null) => ({
  ...baseAd({ status: 'pending_review' }),
  advertiser: { id: 'u1', name: 'Riya', email: 'r@x.com', businessName: 'Shree' },
  campaign: { id: 'c1', name: 'Diwali', status: 'pending_review' },
  queuedAt: '2026-12-14T06:00:00Z',
  isChange: false,
  aiReview,
});

describe('admin ad review: the AI note (AIA-04)', () => {
  it('shows the verdict, the flags with reasons, and that the reviewer decides', async () => {
    stubApi('admin', ({ path }) => {
      if (path === '/admin/ads/a1')
        return json({
          ad: adminAd(review()),
          category: { name: 'Food', sensitive: false },
          statusHistory: [],
        });
      return null;
    });
    renderAt('/admin/ads/a1');
    expect(await screen.findByRole('heading', { name: 'AI note' })).toBeTruthy();
    expect(screen.getByText('AI suggestion — you decide')).toBeTruthy();
    expect(screen.getByText('Needs attention')).toBeTruthy();
    expect(screen.getByText('The claim and the landing page need a look.')).toBeTruthy();
    // The summary is labelled as AI text from the advertiser's own content.
    expect(
      screen.getByRole('heading', { name: 'AI text, written from the advertiser’s own content' }),
    ).toBeTruthy();
    expect(screen.getByText(/what AdspherioBot saw on the landing page/)).toBeTruthy();
    expect(screen.getByText('Misleading or absolute claim')).toBeTruthy();
    expect(screen.getByText('(found by our rule check)')).toBeTruthy();
    expect(screen.getByText('Landing page does not match the ad')).toBeTruthy();
    expect(screen.getByText('(found by the AI)')).toBeTruthy();
    expect(screen.getByText('The page sells shoes, the ad sweets.')).toBeTruthy();
    expect(screen.queryByText(/earlier version/)).toBeNull();
    // The reviewer still decides.
    expect(screen.getByRole('button', { name: 'Approve' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Reject' })).toBeTruthy();
  });

  it('warns when the note is about an earlier version, and shows test mode', async () => {
    stubApi('admin', ({ path }) => {
      if (path === '/admin/ads/a1')
        return json({
          ad: adminAd(review({ verdict: 'looks_ok', flags: [], current: false, testMode: true })),
          category: { name: 'Food', sensitive: false },
          statusHistory: [],
        });
      return null;
    });
    renderAt('/admin/ads/a1');
    expect(await screen.findByText(/about an earlier version of the ad/)).toBeTruthy();
    expect(screen.getByText('Looks OK')).toBeTruthy();
    expect(screen.getByText('Test mode')).toBeTruthy();
    expect(screen.getByText('No flags.')).toBeTruthy();
  });

  it('shows only "Needs attention" in the queue: no "Looks OK", nothing for an old note', async () => {
    const calls = stubApi('admin', ({ path }) => {
      if (path === '/admin/ads')
        return json(
          [
            adminAd(review()),
            { ...adminAd(review({ verdict: 'looks_ok', flags: [] })), id: 'a2', name: 'Fine ad' },
            { ...adminAd(review({ current: false })), id: 'a3', name: 'Edited ad' },
            { ...adminAd(null), id: 'a4', name: 'Plain ad' },
          ],
          { page: 1, limit: 20, total: 4, totalPages: 1 },
        );
      return null;
    });
    renderAt('/admin/ads');
    const table = await screen.findByRole('table');
    expect(await within(table).findAllByText('Needs attention')).toHaveLength(1);
    expect(within(table).queryByText('Looks OK')).toBeNull();
    expect(within(table).getByRole('columnheader', { name: 'AI note' })).toBeTruthy();
    // The verdict does not sort the queue: the rows stay in the server's order.
    const names = within(table)
      .getAllByRole('row')
      .slice(1)
      .map((row) => row.textContent ?? '');
    expect(
      names.map(
        (text) => ['Fine ad', 'Edited ad', 'Plain ad'].find((n) => text.includes(n)) ?? 'first',
      ),
    ).toEqual(['first', 'Fine ad', 'Edited ad', 'Plain ad']);
    // And it is not sent as a sort or filter.
    const query = calls.find((call) => call.path === '/admin/ads')!.query;
    expect([...query.keys()].some((key) => /ai|verdict/i.test(key))).toBe(false);
  });
});

// ---------------------------------------------------------------------------------------------

const settings = (over: Partial<AiSettingsInfo> = {}): AiSettingsInfo => ({
  aiEnabled: true,
  aiDailyRequestsPerAccount: 50,
  aiMonthlyBudgetUsdCents: 5_000,
  aiAccountMonthlyShareBps: 2_000,
  aiDailyReviewsPerAccount: 20,
  canRaiseBudget: false,
  version: 7,
  testMode: true,
  model: 'claude-opus-5-5',
  ...over,
});

const usage = (over: Partial<AiUsageReport> = {}): AiUsageReport => {
  const row = {
    inputTokens: 1_000,
    outputTokens: 400,
    cacheReadTokens: 2_000,
    cacheWriteTokens: 0,
    invalid: 0,
    error: 0,
  };
  return {
    from: '2026-11-16',
    to: '2026-12-15',
    rows: [
      {
        ...row,
        date: '2026-12-14',
        feature: 'ad_text',
        requests: 10,
        ok: 8,
        refused: 1,
        limited: 1,
        costUsdMicros: 1_200_000,
      },
      {
        ...row,
        date: '2026-12-15',
        feature: 'targeting',
        requests: 10,
        ok: 9,
        refused: 0,
        error: 1,
        limited: 0,
        costUsdMicros: 3_000_000,
      },
    ],
    totals: { requests: 20, costUsdMicros: 4_200_000 },
    month: { month: '2026-12', spentUsdMicros: 41_000_000, budgetUsdCents: 5_000 },
    testMode: true,
    model: 'claude-opus-5-5',
    ...over,
  };
};

const weeks: AiAgreementWeek[] = [
  { weekStart: '2026-11-30', decisions: 0, agreed: 0, agreedBps: null },
  { weekStart: '2026-12-07', decisions: 8, agreed: 6, agreedBps: 7_500 },
  { weekStart: '2026-12-14', decisions: 2, agreed: 2, agreedBps: 10_000 },
];

describe('admin AI page (plan 16 A7, A8, A11)', () => {
  it('is in the admin menu and shows spend, usage, results and agreement', async () => {
    const calls = stubApi('admin', ({ path }) => {
      if (path === '/admin/ai/settings') return json(settings());
      if (path === '/admin/ai/usage') return json(usage());
      if (path === '/admin/ai/agreement') return json(weeks);
      return null;
    });
    renderAt('/admin/ai');
    expect(await screen.findByRole('heading', { name: 'AI assistant', level: 1 })).toBeTruthy();
    expect(screen.getByRole('link', { name: 'AI assistant' }).getAttribute('href')).toBe(
      '/admin/ai',
    );
    expect(await screen.findByText(/No API key is set/)).toBeTruthy();
    expect(screen.getByText('claude-opus-5-5')).toBeTruthy();

    // This month: $41.00 of $50.00 (82%), close to the budget.
    expect(await screen.findByText('$41.00')).toBeTruthy();
    expect(screen.getByText(/of \$50\.00 spent in December 2026 \(82%\)/)).toBeTruthy();
    const bar = screen.getByRole('progressbar', { name: 'Spend against the monthly budget' });
    expect(bar.getAttribute('aria-valuenow')).toBe('82');
    expect(screen.getByText('Close to the budget (80% or more used).')).toBeTruthy();

    // Totals, results and agreement, in words and numbers.
    expect(screen.getByText('$4.20')).toBeTruthy();
    expect(screen.getByText('85%')).toBeTruthy();
    const results = screen
      .getByRole('heading', { name: 'What happened' })
      .closest('div')!.parentElement!;
    expect(within(results).getByText('Declined by the AI')).toBeTruthy();
    expect(within(results).getByText('Stopped by a limit')).toBeTruthy();
    expect(screen.getByText('80%')).toBeTruthy(); // 8 of 10 decisions agreed
    expect(screen.getByText('Last 12 weeks, 10 decisions')).toBeTruthy();
    expect(screen.getByText('No decisions')).toBeTruthy();

    const usageTable = screen
      .getByRole('heading', { name: 'Usage by day and feature' })
      .closest('section')!;
    expect(within(usageTable).getByText('Targeting')).toBeTruthy();
    expect(within(usageTable).getByText('$3.00')).toBeTruthy();
    expect(within(usageTable).getAllByText('3,000 / 400')).toHaveLength(2);

    // The usage query asks for the last 30 India days.
    const asked = calls.find((call) => call.path === '/admin/ai/usage')!;
    expect(asked.query.get('from')).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect(asked.query.get('to')).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect(calls.find((call) => call.path === '/admin/ai/agreement')?.query.get('weeks')).toBe(
      '12',
    );
  });

  it('saves the switch and limits with the version, in whole cents', async () => {
    const calls = stubApi('admin', ({ method, path }) => {
      if (path === '/admin/ai/settings' && method === 'PUT')
        return json(settings({ aiEnabled: false, version: 8 }));
      if (path === '/admin/ai/settings') return json(settings());
      if (path === '/admin/ai/usage') return json(usage());
      if (path === '/admin/ai/agreement') return json(weeks);
      return null;
    });
    const user = userEvent.setup();
    renderAt('/admin/ai');
    const toggle = await screen.findByRole('switch', { name: 'AI suggestions' });
    expect(toggle.getAttribute('aria-checked')).toBe('true');
    expect(toggle.getAttribute('aria-describedby')).toBe('ai-enabled-hint');
    await user.click(toggle);

    const budget = screen.getByLabelText('Monthly budget (US dollars)');
    expect((budget as HTMLInputElement).value).toBe('50.00');
    await user.clear(budget);
    await user.type(budget, 'lots');
    await user.click(screen.getByRole('button', { name: 'Save' }));
    expect(
      await screen.findByText('Enter an amount in dollars, for example 50 or 49.99'),
    ).toBeTruthy();
    expect(budget.getAttribute('aria-invalid')).toBe('true');
    expect(calls.some((call) => call.method === 'PUT')).toBe(false);

    await user.clear(budget);
    await user.type(budget, '75.5');
    const daily = screen.getByLabelText('Requests per advertiser per day');
    await user.clear(daily);
    await user.type(daily, '20');
    // The share per advertiser (per cent → basis points) and the review notes per day.
    const share = screen.getByLabelText('Most one advertiser may use per month (% of the budget)');
    expect((share as HTMLInputElement).value).toBe('20');
    await user.clear(share);
    await user.type(share, '150');
    await user.click(screen.getByRole('button', { name: 'Save' }));
    expect(await screen.findByText('Enter a share from 0 to 100, for example 20')).toBeTruthy();
    expect(calls.some((call) => call.method === 'PUT')).toBe(false);
    await user.clear(share);
    await user.type(share, '12.5');
    const reviews = screen.getByLabelText('AI review notes per advertiser per day');
    expect((reviews as HTMLInputElement).value).toBe('20');
    await user.clear(reviews);
    await user.type(reviews, '15');
    // Only the super admin may raise the budget or the share.
    expect(screen.getByText(/Only the super admin can raise the monthly budget/)).toBeTruthy();
    await user.type(screen.getByLabelText(/Note for the history/), 'Launch week');
    await user.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() =>
      expect(calls.find((call) => call.method === 'PUT')?.body).toEqual({
        version: 7,
        aiEnabled: false,
        aiDailyRequestsPerAccount: 20,
        aiMonthlyBudgetUsdCents: 7_550,
        aiAccountMonthlyShareBps: 1_250,
        aiDailyReviewsPerAccount: 15,
        note: 'Launch week',
      }),
    );
  });

  it('shows the super admin no note about raising the limits', async () => {
    stubApi('admin', ({ path }) => {
      if (path === '/admin/ai/settings') return json(settings({ canRaiseBudget: true }));
      if (path === '/admin/ai/usage') return json(usage());
      if (path === '/admin/ai/agreement') return json(weeks);
      return null;
    });
    renderAt('/admin/ai');
    await screen.findByRole('switch', { name: 'AI suggestions' });
    expect(screen.getByLabelText('AI review notes per advertiser per day')).toBeTruthy();
    expect(screen.queryByText(/Only the super admin can raise the monthly budget/)).toBeNull();
  });

  it('shows when the budget is reached, and reloads after someone else saved', async () => {
    let saved = false;
    stubApi('admin', ({ method, path }) => {
      if (path === '/admin/ai/settings' && method === 'PUT') {
        saved = true;
        return fail(409, {
          code: 'CONFLICT',
          message: 'The settings were changed by someone else. Reload and try again',
        });
      }
      if (path === '/admin/ai/settings')
        return json(settings(saved ? { aiDailyRequestsPerAccount: 30, version: 8 } : {}));
      if (path === '/admin/ai/usage')
        return json(
          usage({ month: { month: '2026-12', spentUsdMicros: 50_000_000, budgetUsdCents: 5_000 } }),
        );
      if (path === '/admin/ai/agreement') return json([]);
      return null;
    });
    const user = userEvent.setup();
    renderAt('/admin/ai');
    expect(
      await screen.findByText(/Budget reached: advertisers’ AI requests are stopped/),
    ).toBeTruthy();
    expect(screen.getByText('No review decisions with an AI note yet.')).toBeTruthy();
    await user.click(await screen.findByRole('button', { name: 'Save' }));
    // The latest values replace the form.
    await waitFor(() =>
      expect(screen.getByLabelText<HTMLInputElement>('Requests per advertiser per day').value).toBe(
        '30',
      ),
    );
  });
});
