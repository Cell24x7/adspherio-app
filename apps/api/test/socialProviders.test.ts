/**
 * Contract tests of the live Meta and Google adapters (M15 Batch 2, plan 17 S3, S13): no network
 * and no database. Every request each method builds is checked (method, URL, parameters or body,
 * headers) and the answers come from hand-written fixtures shaped as the official docs show them
 * (test/fixtures/social). Tokens and secrets here are fake.
 */
import { createHmac } from 'node:crypto';
import { readFileSync } from 'node:fs';

import { describe, expect, it, vi, type Mock } from 'vitest';

import {
  PASS_THROUGH_RESOLVER,
  codedRulesOf,
  toGoogleCriteria,
  toMetaTargeting,
  type TargetingInput,
} from '@/modules/social/mapping';
import {
  createGoogleAdsProvider,
  googleDateTime,
  parseGoogleDateTime,
  type GoogleConfig,
} from '@/modules/social/providers/google';
import {
  channelRequest,
  decimalToMicros,
  isAllowedChannelUrl,
  type FetchLike,
  type LiveDeps,
} from '@/modules/social/providers/http';
import { createMetaAdsProvider, metaUsage, type MetaConfig } from '@/modules/social/providers/meta';
import {
  ChannelError,
  type CallContext,
  type ChannelCampaignSpec,
} from '@/modules/social/providers/types';

// ---------------------------------------------------------------------------------------------
// Replay harness
// ---------------------------------------------------------------------------------------------

interface Fixture {
  status: number;
  headers?: Record<string, string>;
  body?: unknown;
}

const load = (name: string) =>
  JSON.parse(
    readFileSync(new URL(`./fixtures/social/${name}.json`, import.meta.url), 'utf8'),
  ) as Record<string, Fixture>;
const META = load('meta');
const GOOGLE = load('google');

interface Sent {
  method: string;
  url: URL;
  headers: Record<string, string>;
  /** GET query or form body (Meta, Google OAuth). */
  form: Record<string, string>;
  /** JSON body (Google Ads API). */
  json: unknown;
  redirect: RequestInit['redirect'];
}

/** A `fetch` that answers with the given fixtures in order and records what was sent. */
function replay(...answers: (Fixture | Error)[]) {
  const queue = [...answers];
  const sent: Sent[] = [];
  const fetch: FetchLike = (url, init) => {
    const parsed = new URL(url);
    const headers = { ...((init.headers ?? {}) as Record<string, string>) };
    const body = typeof init.body === 'string' ? init.body : undefined;
    let json: unknown = null;
    let form: Record<string, string> = Object.fromEntries(parsed.searchParams);
    if (body !== undefined) {
      if (headers['content-type'] === 'application/json') json = JSON.parse(body) as unknown;
      else form = Object.fromEntries(new URLSearchParams(body));
    }
    sent.push({
      method: init.method ?? 'GET',
      url: parsed,
      headers,
      form,
      json,
      redirect: init.redirect,
    });
    const answer = queue.shift();
    if (!answer) return Promise.reject(new Error(`unexpected request to ${parsed.pathname}`));
    if (answer instanceof Error) return Promise.reject(answer);
    return Promise.resolve(
      new Response(answer.body === undefined ? '' : JSON.stringify(answer.body), {
        status: answer.status,
        headers: answer.headers ?? {},
      }),
    );
  };
  return { fetch, sent, left: () => queue.length };
}

const media = Buffer.from('fake-image-bytes');
const deps = (fetch: FetchLike): LiveDeps & { loadMedia: ReturnType<typeof vi.fn> } => ({
  fetch,
  loadMedia: vi.fn(() => Promise.resolve(media)),
});

async function failure(promise: Promise<unknown>): Promise<ChannelError> {
  try {
    await promise;
  } catch (error) {
    if (error instanceof ChannelError) return error;
    throw error;
  }
  throw new Error('expected a ChannelError');
}

const targeting = (over: Partial<TargetingInput> = {}): TargetingInput => ({
  geoInclude: [],
  geoExclude: [],
  devices: [],
  os: [],
  languages: [],
  dayParts: [],
  frequencyCap: null,
  interests: [],
  ...over,
});

// ---------------------------------------------------------------------------------------------
// Shared HTTP layer (S13)
// ---------------------------------------------------------------------------------------------

describe('S13: outbound calls only to the official API hosts', () => {
  it('allows https on the listed hosts only', () => {
    expect(isAllowedChannelUrl('meta', 'https://graph.facebook.com/v27.0/me')).toBe(true);
    expect(isAllowedChannelUrl('meta', 'https://www.facebook.com/v27.0/dialog/oauth')).toBe(true);
    expect(isAllowedChannelUrl('google', 'https://googleads.googleapis.com/v26/x')).toBe(true);
    expect(isAllowedChannelUrl('google', 'https://oauth2.googleapis.com/token')).toBe(true);
    expect(isAllowedChannelUrl('google', 'https://accounts.google.com/o/oauth2/v2/auth')).toBe(
      true,
    );
    for (const url of [
      'http://graph.facebook.com/v27.0/me',
      'https://graph.facebook.com:8443/v27.0/me',
      'https://user:pass@graph.facebook.com/v27.0/me',
      'https://graph.facebook.com.evil.example/v27.0/me',
      'https://googleads.googleapis.com/v26/x',
      'not a url',
    ])
      expect(isAllowedChannelUrl('meta', url)).toBe(false);
    expect(isAllowedChannelUrl('google', 'https://graph.facebook.com/v27.0/me')).toBe(false);
  });

  it('refuses other hosts before any request, never follows redirects, maps network errors', async () => {
    const blocked = replay();
    const refused = await failure(
      channelRequest('meta', blocked.fetch, 'https://example.com/steal', { method: 'GET' }),
    );
    expect(refused.code).toBe('invalid');
    expect(blocked.sent).toHaveLength(0);

    const redirect = replay({ status: 302, headers: { location: 'https://example.com/' } });
    const moved = await failure(
      channelRequest('meta', redirect.fetch, 'https://graph.facebook.com/v27.0/me', {
        method: 'GET',
      }),
    );
    expect(moved.code).toBe('unavailable');
    expect(redirect.sent[0]!.redirect).toBe('manual');

    const down = replay(new TypeError('fetch failed'));
    const unreachable = await failure(
      channelRequest('google', down.fetch, 'https://oauth2.googleapis.com/token', {
        method: 'POST',
      }),
    );
    expect(unreachable).toMatchObject({ code: 'unavailable', message: 'channel unreachable' });
    expect(unreachable.retryable).toBe(true);
  });

  it('converts decimal money to micros without floats', () => {
    expect(decimalToMicros('5339.5')).toBe(5_339_500_000);
    expect(decimalToMicros('120.07')).toBe(120_070_000);
    expect(decimalToMicros('0.01')).toBe(10_000);
    expect(decimalToMicros('0.1234567')).toBe(123_456);
    expect(decimalToMicros('12')).toBe(12_000_000);
    expect(decimalToMicros(0.3)).toBe(300_000);
    expect(decimalToMicros('abc')).toBe(0);
  });
});

// ---------------------------------------------------------------------------------------------
// Meta
// ---------------------------------------------------------------------------------------------

const META_CONFIG: MetaConfig = {
  apiVersion: 'v27.0',
  appId: '100000000001',
  appSecret: 'test-app-secret-value', // gitleaks:allow
  businessId: '200000000002',
  pageId: '400000000004',
  instagramUserId: '600000000006',
};
const META_TOKEN = 'test-long-token'; // gitleaks:allow
const proof = (token: string) =>
  createHmac('sha256', META_CONFIG.appSecret).update(token).digest('hex');
const GRAPH = 'https://graph.facebook.com/v27.0';

function metaCtx(): CallContext & { reportUsage: Mock<(percent: number) => void> } {
  return {
    accessToken: META_TOKEN,
    managerAccountId: '200000000002',
    reportUsage: vi.fn<(percent: number) => void>(),
  };
}

function metaProvider(...answers: (Fixture | Error)[]) {
  const http = replay(...answers);
  const dependencies = deps(http.fetch);
  return {
    provider: createMetaAdsProvider(META_CONFIG, dependencies),
    ...http,
    loadMedia: dependencies.loadMedia,
  };
}

/** The signed token parameters every Graph API call carries. */
const signed = { access_token: META_TOKEN, appsecret_proof: proof(META_TOKEN) };
/** GET calls send the token in the Authorization header, never in the URL (security fixes L2). */
const signedGet = { appsecret_proof: proof(META_TOKEN) };

const META_SPEC: ChannelCampaignSpec = {
  name: 'Diwali sale',
  reference: 'adsp-000000000000000000000001',
  status: 'paused',
  dailyBudgetMicros: 850_000_000,
  startAt: null,
  endAt: new Date('2027-01-31T18:29:59.000Z'),
  creatives: [
    {
      externalId: 'image:0a1b2c3d4e5f60718293a4b5c6d7e8f9',
      landingUrl: 'https://shop.example.in/diwali',
      name: 'Diwali banner',
    },
  ],
  meta: {
    objective: 'traffic',
    targeting: {
      geo_locations: { regions: [{ key: '1734' }] },
      age_min: 18,
      age_max: 45,
      publisher_platforms: ['instagram', 'facebook'],
      instagram_positions: ['stream', 'reels'],
      facebook_positions: ['feed'],
      locales: ['46'],
    },
    primaryText: 'Up to 50% off this Diwali',
    headline: 'Diwali sale',
    callToAction: 'shop_now',
  },
};

describe('Meta adapter: login and tokens (S4)', () => {
  it('builds the login dialog URL: classic scopes, or Facebook Login for Business', () => {
    const { provider } = metaProvider();
    const classic = new URL(
      provider.authorizeUrl({ state: 'st4te', redirectUri: 'https://app.example/cb/meta' }),
    );
    expect(`${classic.origin}${classic.pathname}`).toBe(
      'https://www.facebook.com/v27.0/dialog/oauth',
    );
    expect(Object.fromEntries(classic.searchParams)).toEqual({
      client_id: '100000000001',
      redirect_uri: 'https://app.example/cb/meta',
      state: 'st4te',
      response_type: 'code',
      scope: 'ads_management,ads_read,business_management',
    });
    const business = createMetaAdsProvider(
      { ...META_CONFIG, loginConfigId: '700000000007' },
      deps(replay().fetch),
    );
    const params = new URL(
      business.authorizeUrl({ state: 's', redirectUri: 'https://app.example/cb/meta' }),
    ).searchParams;
    expect(params.get('config_id')).toBe('700000000007');
    expect(params.get('override_default_response_type')).toBe('true');
    expect(params.get('response_type')).toBe('code');
    expect(params.has('scope')).toBe(false);
  });

  it('exchanges the code, swaps it for a long-lived token, inspects it and names the business', async () => {
    const { provider, sent } = metaProvider(
      META.oauthCode!,
      META.oauthLongLived!,
      META.debugToken!,
      META.business!,
    );
    const tokens = await provider.exchangeCode({
      code: 'the-code',
      redirectUri: 'https://app.example/cb/meta',
    });
    expect(sent.map((item) => `${item.method} ${item.url.origin}${item.url.pathname}`)).toEqual([
      `GET ${GRAPH}/oauth/access_token`,
      `GET ${GRAPH}/oauth/access_token`,
      `GET ${GRAPH}/debug_token`,
      `GET ${GRAPH}/200000000002`,
    ]);
    expect(sent[0]!.form).toEqual({
      client_id: '100000000001',
      client_secret: 'test-app-secret-value',
      redirect_uri: 'https://app.example/cb/meta',
      code: 'the-code',
    });
    expect(sent[1]!.form).toEqual({
      grant_type: 'fb_exchange_token',
      client_id: '100000000001',
      client_secret: 'test-app-secret-value',
      fb_exchange_token: 'test-short-token',
    });
    expect(sent[2]!.form).toEqual({
      input_token: 'test-long-token',
      access_token: '100000000001|test-app-secret-value',
    });
    expect(sent[3]!.form).toEqual({ fields: 'id,name', ...signedGet });
    expect(sent[3]!.headers.authorization).toBe(`Bearer ${META_TOKEN}`);
    expect(sent[3]!.url.search).not.toContain('access_token');
    expect(tokens).toEqual({
      accessToken: 'test-long-token',
      scopes: ['ads_management', 'ads_read', 'business_management'],
      expiresAt: new Date(1_786_000_000 * 1000),
      managerAccount: { id: '200000000002', name: 'Adspherio Media' },
    });
  });

  it('keeps a business integration system user token as it is (it does not expire)', async () => {
    const { provider, sent } = metaProvider(
      META.oauthSystemUser!,
      META.debugTokenNeverExpires!,
      META.business!,
    );
    const tokens = await provider.exchangeCode({
      code: 'c',
      redirectUri: 'https://app.example/cb',
    });
    expect(sent).toHaveLength(3);
    expect(tokens.accessToken).toBe('test-system-user-token');
    expect(tokens.expiresAt).toBeUndefined();
  });

  it('refuses a token made for another app', async () => {
    const { provider } = metaProvider(META.oauthSystemUser!, META.debugTokenOtherApp!);
    const error = await failure(
      provider.exchangeCode({ code: 'c', redirectUri: 'https://x.example/' }),
    );
    expect(error.code).toBe('auth');
  });

  it('renews the long-lived token', async () => {
    const { provider, sent } = metaProvider(META.oauthLongLived!, META.debugToken!);
    const renewed = await provider.refreshToken({ accessToken: META_TOKEN, scopes: ['ads_read'] });
    expect(sent[0]!.form.grant_type).toBe('fb_exchange_token');
    expect(sent[0]!.form.fb_exchange_token).toBe(META_TOKEN);
    expect(renewed.accessToken).toBe('test-long-token');
    expect(renewed.expiresAt).toEqual(new Date(1_786_000_000 * 1000));
  });
});

describe('Meta adapter: accounts, creatives and campaigns (S5–S8)', () => {
  it('creates the child ad account under the business, in INR and Asia/Kolkata', async () => {
    const { provider, sent } = metaProvider(META.adAccountCreated!, META.me!, META.success!);
    const ctx = metaCtx();
    const { externalId } = await provider.createChildAccount(ctx, {
      name: 'Sharma Sweets',
      currency: 'INR',
      timeZone: 'Asia/Kolkata',
      reference: 'adv1',
    });
    expect(externalId).toBe('act_300000000003');
    expect(sent[0]).toMatchObject({ method: 'POST' });
    expect(sent[0]!.url.href).toBe(`${GRAPH}/200000000002/adaccount`);
    expect(sent[0]!.headers['content-type']).toBe('application/x-www-form-urlencoded');
    expect(sent[0]!.form).toEqual({
      name: 'Sharma Sweets',
      currency: 'INR',
      timezone_id: '71',
      end_advertiser: 'NONE',
      media_agency: '400000000004',
      partner: 'NONE',
      ...signed,
    });
    expect(sent[2]!.url.href).toBe(`${GRAPH}/act_300000000003/assigned_users`);
    expect(sent[2]!.form).toMatchObject({
      user: '100000000099',
      tasks: '["MANAGE","ADVERTISE","ANALYZE"]',
    });
  });

  it('keeps the new account when assigning tasks fails', async () => {
    const { provider } = metaProvider(META.adAccountCreated!, META.me!, META.errorPermission!);
    const { externalId } = await provider.createChildAccount(metaCtx(), {
      name: 'A',
      currency: 'INR',
      timeZone: 'Asia/Kolkata',
      reference: 'r',
    });
    expect(externalId).toBe('act_300000000003');
  });

  it('uploads images as base64 bytes from our storage and videos by file_url', async () => {
    const { provider, sent, loadMedia } = metaProvider(META.imageUploaded!, META.videoUploaded!);
    const image = await provider.uploadCreative(metaCtx(), 'act_300000000003', {
      kind: 'image',
      url: 'https://cdn.example/ads/1.jpg',
      name: 'Banner',
    });
    expect(loadMedia).toHaveBeenCalledWith('https://cdn.example/ads/1.jpg');
    expect(sent[0]!.url.href).toBe(`${GRAPH}/act_300000000003/adimages`);
    expect(sent[0]!.form).toEqual({ bytes: media.toString('base64'), ...signed });
    expect(image.externalId).toBe('image:0a1b2c3d4e5f60718293a4b5c6d7e8f9');

    const video = await provider.uploadCreative(metaCtx(), 'act_300000000003', {
      kind: 'video',
      url: 'https://cdn.example/ads/1.mp4',
      name: 'Clip',
    });
    expect(sent[1]!.url.href).toBe(`${GRAPH}/act_300000000003/advideos`);
    expect(sent[1]!.form).toEqual({
      file_url: 'https://cdn.example/ads/1.mp4',
      name: 'Clip',
      ...signed,
    });
    expect(video.externalId).toBe('video:500000000005');
  });

  it('creates campaign → ad set → creative → ad with objective, placements, budget and schedule', async () => {
    const { provider, sent } = metaProvider(
      META.campaignCreated!,
      META.adSetCreated!,
      META.creativeCreated!,
      META.adCreated!,
    );
    const ids = await provider.createCampaign(metaCtx(), 'act_300000000003', META_SPEC);
    expect(ids).toEqual({
      campaignId: '120200000000001',
      adSetId: '120200000000002',
      adIds: ['120200000000004'],
    });
    expect(sent.map((item) => item.url.pathname)).toEqual([
      '/v27.0/act_300000000003/campaigns',
      '/v27.0/act_300000000003/adsets',
      '/v27.0/act_300000000003/adcreatives',
      '/v27.0/act_300000000003/ads',
    ]);
    expect(sent[0]!.form).toEqual({
      name: 'Diwali sale',
      objective: 'OUTCOME_TRAFFIC',
      status: 'PAUSED',
      special_ad_categories: '[]',
      is_adset_budget_sharing_enabled: 'false',
      ...signed,
    });
    const { targeting: targetingJson, ...adSet } = sent[1]!.form;
    expect(adSet).toEqual({
      name: 'Diwali sale – ad set',
      campaign_id: '120200000000001',
      // ₹850 a day = 85,000 paise (INR offset 100).
      daily_budget: '85000',
      billing_event: 'IMPRESSIONS',
      optimization_goal: 'LANDING_PAGE_VIEWS',
      bid_strategy: 'LOWEST_COST_WITHOUT_CAP',
      status: 'ACTIVE',
      end_time: String(Date.parse('2027-01-31T18:29:59.000Z') / 1000),
      ...signed,
    });
    expect(JSON.parse(targetingJson!)).toEqual({
      geo_locations: { regions: [{ key: '1734' }] },
      age_min: 18,
      age_max: 45,
      publisher_platforms: ['instagram', 'facebook'],
      instagram_positions: ['stream', 'reels'],
      facebook_positions: ['feed'],
      locales: [46],
    });
    expect(JSON.parse(sent[2]!.form.object_story_spec!)).toEqual({
      page_id: '400000000004',
      link_data: {
        link: 'https://shop.example.in/diwali',
        message: 'Up to 50% off this Diwali',
        name: 'Diwali sale',
        image_hash: '0a1b2c3d4e5f60718293a4b5c6d7e8f9',
        call_to_action: { type: 'SHOP_NOW', value: { link: 'https://shop.example.in/diwali' } },
      },
    });
    expect(sent[2]!.form.instagram_user_id).toBe('600000000006');
    expect(sent[3]!.form).toEqual({
      name: 'Diwali banner',
      adset_id: '120200000000002',
      creative: '{"creative_id":"120200000000003"}',
      status: 'ACTIVE',
      ...signed,
    });
  });

  it('uses the video thumbnail for video ads; a video still processing is retried later', async () => {
    const spec: ChannelCampaignSpec = {
      ...META_SPEC,
      creatives: [
        { externalId: 'video:500000000005', landingUrl: 'https://x.example/', name: 'Clip' },
      ],
    };
    const { provider, sent } = metaProvider(
      META.campaignCreated!,
      META.adSetCreated!,
      META.videoPicture!,
      META.creativeCreated!,
      META.adCreated!,
    );
    await provider.createCampaign(metaCtx(), 'act_300000000003', spec);
    expect(sent[2]!.url.pathname).toBe('/v27.0/500000000005');
    expect(sent[2]!.form.fields).toBe('picture');
    expect(JSON.parse(sent[3]!.form.object_story_spec!).video_data).toEqual({
      video_id: '500000000005',
      image_url: 'https://scontent.example.invalid/thumb.jpg',
      message: 'Up to 50% off this Diwali',
      title: 'Diwali sale',
      call_to_action: { type: 'SHOP_NOW', value: { link: 'https://x.example/' } },
    });

    // Not ready: the half-made campaign is deleted and the error is retryable.
    const processing = metaProvider(
      META.campaignCreated!,
      META.adSetCreated!,
      META.videoProcessing!,
      META.success!,
    );
    const error = await failure(
      processing.provider.createCampaign(metaCtx(), 'act_300000000003', spec),
    );
    expect(error.code).toBe('unavailable');
    expect(processing.sent.at(-1)!.url.pathname).toBe('/v27.0/120200000000001');
    expect(processing.sent.at(-1)!.form.status).toBe('DELETED');
  });

  it('maps awareness and leads objectives; leads need the pixel', async () => {
    const awareness = metaProvider(
      META.campaignCreated!,
      META.adSetCreated!,
      META.creativeCreated!,
      META.adCreated!,
    );
    await awareness.provider.createCampaign(metaCtx(), 'act_300000000003', {
      ...META_SPEC,
      meta: { ...META_SPEC.meta!, objective: 'awareness' },
    });
    expect(awareness.sent[0]!.form.objective).toBe('OUTCOME_AWARENESS');
    expect(awareness.sent[1]!.form.optimization_goal).toBe('REACH');
    expect(JSON.parse(awareness.sent[1]!.form.promoted_object!)).toEqual({
      page_id: '400000000004',
    });

    const noPixel = metaProvider();
    const error = await failure(
      noPixel.provider.createCampaign(metaCtx(), 'act_300000000003', {
        ...META_SPEC,
        meta: { ...META_SPEC.meta!, objective: 'leads' },
      }),
    );
    expect(error.code).toBe('not_configured');
    expect(noPixel.sent).toHaveLength(0);

    const http = replay(
      META.campaignCreated!,
      META.adSetCreated!,
      META.creativeCreated!,
      META.adCreated!,
    );
    const withPixel = createMetaAdsProvider(
      { ...META_CONFIG, pixelId: '800000000008' },
      deps(http.fetch),
    );
    await withPixel.createCampaign(metaCtx(), 'act_300000000003', {
      ...META_SPEC,
      meta: { ...META_SPEC.meta!, objective: 'leads' },
    });
    expect(http.sent[0]!.form.objective).toBe('OUTCOME_LEADS');
    expect(http.sent[1]!.form.optimization_goal).toBe('LINK_CLICKS');
    expect(JSON.parse(http.sent[1]!.form.promoted_object!)).toEqual({
      pixel_id: '800000000008',
      custom_event_type: 'LEAD',
    });
  });

  it('pushes name, budget, end date and targeting; status; stop archives (S8)', async () => {
    const { provider, sent } = metaProvider(
      META.success!,
      META.success!,
      META.success!,
      META.success!,
    );
    const ids = { campaignId: '120200000000001', adSetId: '120200000000002', adIds: [] };
    await provider.updateCampaign(metaCtx(), 'act_300000000003', ids, {
      name: 'Diwali sale 2',
      dailyBudgetMicros: 1_000_000_000,
      endAt: null,
      meta: META_SPEC.meta!,
    });
    expect(sent[0]!.url.pathname).toBe('/v27.0/120200000000001');
    expect(sent[0]!.form).toEqual({ name: 'Diwali sale 2', ...signed });
    expect(sent[1]!.url.pathname).toBe('/v27.0/120200000000002');
    expect(sent[1]!.form).toMatchObject({ daily_budget: '100000', end_time: '0' });
    expect(JSON.parse(sent[1]!.form.targeting!).locales).toEqual([46]);

    await provider.setStatus(metaCtx(), 'act_300000000003', ids, 'active');
    expect(sent[2]!.form).toEqual({ status: 'ACTIVE', ...signed });
    await provider.stopCampaign(metaCtx(), 'act_300000000003', ids);
    expect(sent[3]!.url.pathname).toBe('/v27.0/120200000000001');
    expect(sent[3]!.form).toEqual({ status: 'ARCHIVED', ...signed });
  });

  it('reads status, budget, end date and review; a missing campaign is skipped', async () => {
    const { provider, sent } = metaProvider(
      META.campaignRead!,
      META.adSetsRead!,
      META.adsDisapproved!,
      META.errorNotFound!,
      META.campaignArchived!,
      META.adSetsRead!,
      META.adsPending!,
    );
    const states = await provider.readCampaigns(metaCtx(), 'act_300000000003', [
      '120200000000001',
      '120200000000099',
      '120200000000011',
    ]);
    expect(sent[0]!.form.fields).toBe('id,status,effective_status');
    expect(sent[1]!.url.pathname).toBe('/v27.0/120200000000001/adsets');
    expect(sent[1]!.form.fields).toBe('id,daily_budget,end_time');
    expect(sent[2]!.url.pathname).toBe('/v27.0/120200000000001/ads');
    expect(sent[2]!.form.fields).toBe('id,effective_status,ad_review_feedback');
    expect(states).toEqual([
      {
        campaignId: '120200000000001',
        status: 'active',
        review: { status: 'rejected', reason: 'Ads must not make misleading claims.' },
        dailyBudgetMicros: 850_000_000,
        endAt: new Date('2027-01-31T18:29:59.000Z'),
      },
      {
        campaignId: '120200000000011',
        status: 'removed',
        review: { status: 'pending', reason: null },
        dailyBudgetMicros: 850_000_000,
        endAt: new Date('2027-01-31T18:29:59.000Z'),
      },
    ]);
  });

  it('reads insights by day and platform across pages, in micros, with conversions', async () => {
    const { provider, sent } = metaProvider(META.insightsPage1!, META.insightsPage2!);
    const ctx = metaCtx();
    const rows = await provider.readInsights(ctx, 'act_300000000003', {
      campaignIds: ['120200000000001'],
      date: '2026-12-14',
    });
    expect(sent[0]!.url.pathname).toBe('/v27.0/act_300000000003/insights');
    expect(sent[0]!.form).toEqual({
      level: 'campaign',
      fields:
        'campaign_id,account_currency,spend,impressions,clicks,inline_link_clicks,conversions',
      breakdowns: 'publisher_platform',
      time_range: '{"since":"2026-12-14","until":"2026-12-14"}',
      filtering: '[{"field":"campaign.id","operator":"IN","value":["120200000000001"]}]',
      limit: '500',
      ...signedGet,
    });
    // Page 2 asks with the `after` cursor, never by following the `next` URL.
    expect(sent[1]!.form.after).toBe('MQZDZD');
    expect(rows).toEqual([
      {
        campaignId: '120200000000001',
        date: '2026-12-14',
        placement: 'instagram',
        impressions: 361_324,
        clicks: 3_801,
        spendMicros: 5_339_500_000,
        conversions: 12,
        currency: 'INR',
      },
      {
        campaignId: '120200000000001',
        date: '2026-12-14',
        placement: 'facebook',
        impressions: 9_004,
        clicks: 80,
        spendMicros: 120_080_000,
        conversions: 0,
        currency: 'INR',
      },
    ]);
    expect(ctx.reportUsage).toHaveBeenCalledWith(12);
  });

  it("reads the account's spend for reconciliation (S10)", async () => {
    const { provider, sent } = metaProvider(META.accountSpend!);
    expect(await provider.readAccountSpend(metaCtx(), 'act_300000000003', '2026-12-14')).toBe(
      5_459_580_000,
    );
    expect(sent[0]!.form).toMatchObject({ level: 'account', fields: 'spend' });
  });

  it('looks up region, city, zip and locale keys once, and maps them into the targeting', async () => {
    const { provider, sent } = metaProvider(
      META.searchRegion!,
      META.searchCity!,
      META.searchZip!,
      META.searchEmpty!,
      META.searchLocale!,
    );
    const input = targeting({
      geoInclude: [
        { level: 'state', code: 'IN-MH', label: 'Maharashtra' },
        { level: 'city', code: 'gn-1259229', label: 'Pune, Maharashtra' },
        { level: 'pincode', code: '411001', label: '411001' },
        { level: 'city', code: 'gn-1', label: 'Nowhere, Maharashtra' },
      ],
      languages: ['hi'],
    });
    const query = { locations: codedRulesOf(input), languages: input.languages };
    const resolver = await provider.resolveTargets!(metaCtx(), 'act_300000000003', query);
    expect(sent[0]!.url.pathname).toBe('/v27.0/search');
    expect(sent[0]!.form).toEqual({
      limit: '25',
      type: 'adgeolocation',
      location_types: '["region"]',
      q: 'Maharashtra',
      country_code: 'IN',
      ...signedGet,
    });
    expect(sent[1]!.form).toMatchObject({ location_types: '["city"]', q: 'Pune' });
    expect(sent[2]!.form).toMatchObject({ location_types: '["zip"]', q: '411001' });
    expect(sent[4]!.form).toMatchObject({ type: 'adlocale', q: 'Hindi' });
    const { spec, unmapped } = toMetaTargeting(
      input,
      { placements: ['instagram_feed'], ageMin: 18, ageMax: 65, genders: [] },
      resolver,
    );
    expect(spec.geo_locations).toEqual({
      regions: [{ key: '1734' }],
      cities: [{ key: '1035921' }],
      zips: [{ key: 'IN:411001' }],
    });
    expect(spec.locales).toEqual(['46']);
    expect(unmapped).toEqual(['location:Nowhere, Maharashtra']);
    // Cached: the same places again cost no call.
    await provider.resolveTargets!(metaCtx(), 'act_300000000003', query);
    expect(sent).toHaveLength(5);
  });
});

describe('Meta adapter: errors and rate limits (S13)', () => {
  it('maps throttling to rate_limited with the wait the usage header gives', async () => {
    const { provider } = metaProvider(META.errorRateLimit!);
    const ctx = metaCtx();
    const error = await failure(
      provider.setStatus(
        ctx,
        'act_300000000003',
        {
          campaignId: '120200000000001',
          adSetId: '',
          adIds: [],
        },
        'paused',
      ),
    );
    expect(error).toMatchObject({ code: 'rate_limited', retryAfterMs: 3 * 60_000 });
    expect(error.retryable).toBe(true);
    expect(error.message).toBe(
      'meta 80004/2446079: (#80004) There have been too many calls to this ad-account. Wait a bit and try again.',
    );
    expect(ctx.reportUsage).toHaveBeenCalledWith(100);

    const user = await failure(
      metaProvider(META.errorUserRateLimit!).provider.stopCampaign(metaCtx(), 'act_300000000003', {
        campaignId: '1',
        adSetId: '',
        adIds: [],
      }),
    );
    expect(user).toMatchObject({ code: 'rate_limited', retryAfterMs: undefined });
  });

  it('reads usage from all three headers', () => {
    const usage = metaUsage(
      new Headers({
        'x-business-use-case-usage': META.errorRateLimit!.headers!['x-business-use-case-usage']!,
        'x-ad-account-usage': '{"acc_id_util_pct":97}',
        'x-app-usage': '{"call_count":40,"total_time":20,"total_cputime":10}',
      }),
    );
    expect(usage).toEqual({ percent: 100, regainMs: 180_000 });
    expect(metaUsage(new Headers({ 'x-app-usage': 'not json' }))).toEqual({
      percent: null,
      regainMs: null,
    });
  });

  it('maps OAuthException 190 to auth, 100/200 to invalid, 2 and 5xx to unavailable', async () => {
    const ids = { campaignId: '120200000000001', adSetId: '', adIds: [] };
    const cases: [Fixture, string][] = [
      [META.errorTokenExpired!, 'auth'],
      [META.errorInvalidParameter!, 'invalid'],
      [META.errorPermission!, 'invalid'],
      [META.errorService!, 'unavailable'],
    ];
    for (const [fixture, code] of cases) {
      const error = await failure(
        metaProvider(fixture).provider.setStatus(metaCtx(), 'act_300000000003', ids, 'paused'),
      );
      expect(error.code).toBe(code);
      // Never the token, the app secret or the request.
      expect(error.message).not.toContain(META_TOKEN);
      expect(error.message).not.toContain(META_CONFIG.appSecret);
      expect(error.message).not.toContain('graph.facebook.com');
    }
    const invalid = await failure(
      metaProvider(META.errorInvalidParameter!).provider.setStatus(
        metaCtx(),
        'act_300000000003',
        ids,
        'paused',
      ),
    );
    // The user-facing text Meta gives is kept.
    expect(invalid.message).toBe('meta 100/1885183: The app must be live to create ads.');
  });

  it('refuses ids that are not Meta ids before calling', async () => {
    const { provider, sent } = metaProvider();
    expect(
      (
        await failure(
          provider.readInsights(metaCtx(), '../me', { campaignIds: [], date: '2026-12-14' }),
        )
      ).code,
    ).toBe('invalid');
    expect(
      (
        await failure(
          provider.setStatus(
            metaCtx(),
            'act_1',
            { campaignId: '1/../x', adSetId: '', adIds: [] },
            'active',
          ),
        )
      ).code,
    ).toBe('invalid');
    expect(sent).toHaveLength(0);
  });
});

// ---------------------------------------------------------------------------------------------
// Google
// ---------------------------------------------------------------------------------------------

const GOOGLE_CONFIG: GoogleConfig = {
  apiVersion: 'v26',
  clientId: 'test-client-id.apps.googleusercontent.com',
  clientSecret: 'test-client-secret', // gitleaks:allow
  loginCustomerId: '1234567890',
};
const GOOGLE_TOKEN = 'test-access-token'; // gitleaks:allow
const ADS = 'https://googleads.googleapis.com/v26';
const CID = '9876543210';

function googleCtx(): CallContext {
  return { accessToken: GOOGLE_TOKEN, managerAccountId: '1234567890', reportUsage: vi.fn() };
}

function googleProvider(...answers: (Fixture | Error)[]) {
  const http = replay(...answers);
  const dependencies = deps(http.fetch);
  return {
    provider: createGoogleAdsProvider(GOOGLE_CONFIG, dependencies),
    ...http,
    loadMedia: dependencies.loadMedia,
  };
}

const API_HEADERS = {
  authorization: `Bearer ${GOOGLE_TOKEN}`,
  'login-customer-id': '1234567890',
  'content-type': 'application/json',
};

const SEARCH_SPEC: ChannelCampaignSpec = {
  name: 'Shoes search',
  reference: 'adsp-000000000000000000000002',
  status: 'active',
  dailyBudgetMicros: 850_000_000,
  startAt: null,
  endAt: new Date('2027-01-31T18:29:59.000Z'),
  creatives: [],
  google: {
    campaignType: 'search',
    criteria: [
      { type: 'LOCATION', geoTargetConstant: 'geoTargetConstants/2356', negative: false },
      {
        type: 'PROXIMITY',
        latitudeMicroDegrees: 18_520_430,
        longitudeMicroDegrees: 73_856_740,
        radiusKm: 5,
      },
      { type: 'LANGUAGE', languageConstant: 'languageConstants/1000' },
      { type: 'DEVICE', device: 'DESKTOP' },
    ],
    keywords: [
      { text: 'running shoes', matchType: 'phrase' },
      { text: 'buy shoes online', matchType: 'exact' },
    ],
    headlines: ['Shoes for every run', 'Free delivery', 'Shop now'],
    descriptions: ['Light running shoes.', 'Delivered across India.'],
    finalUrl: 'https://shoes.example.in/',
    genders: [],
  },
};

describe('Google adapter: OAuth and the manager account (S4)', () => {
  it('builds the consent URL with offline access and the adwords scope', () => {
    const { provider } = googleProvider();
    const url = new URL(
      provider.authorizeUrl({ state: 'st4te', redirectUri: 'https://app.example/cb/google' }),
    );
    expect(`${url.origin}${url.pathname}`).toBe('https://accounts.google.com/o/oauth2/v2/auth');
    expect(Object.fromEntries(url.searchParams)).toEqual({
      client_id: 'test-client-id.apps.googleusercontent.com',
      redirect_uri: 'https://app.example/cb/google',
      response_type: 'code',
      scope: 'https://www.googleapis.com/auth/adwords',
      access_type: 'offline',
      prompt: 'consent',
      include_granted_scopes: 'true',
      state: 'st4te',
    });
  });

  it('exchanges the code and checks the login customer is a manager account', async () => {
    const { provider, sent } = googleProvider(GOOGLE.tokenExchange!, GOOGLE.managerCustomer!);
    const tokens = await provider.exchangeCode({
      code: 'the-code',
      redirectUri: 'https://app.example/cb/google',
    });
    expect(sent[0]!.url.href).toBe('https://oauth2.googleapis.com/token');
    expect(sent[0]!.method).toBe('POST');
    expect(sent[0]!.headers).toEqual({ 'content-type': 'application/x-www-form-urlencoded' });
    expect(sent[0]!.form).toEqual({
      code: 'the-code',
      client_id: 'test-client-id.apps.googleusercontent.com',
      client_secret: 'test-client-secret',
      redirect_uri: 'https://app.example/cb/google',
      grant_type: 'authorization_code',
    });
    expect(sent[1]!.url.href).toBe(`${ADS}/customers/1234567890/googleAds:searchStream`);
    // No developer-token header: Google sunset developer tokens on 2026-09-09.
    expect(sent[1]!.headers).toEqual(API_HEADERS);
    expect(sent[1]!.json).toEqual({
      query: 'SELECT customer.id, customer.descriptive_name, customer.manager FROM customer',
    });
    expect(tokens).toMatchObject({
      accessToken: 'test-access-token',
      refreshToken: 'test-refresh-token',
      scopes: ['https://www.googleapis.com/auth/adwords'],
      managerAccount: { id: '1234567890', name: 'Adspherio Manager' },
    });
    expect(tokens.expiresAt!.getTime()).toBeGreaterThan(Date.now() + 3_500_000);
  });

  it('refuses a non-manager login customer and a consent without a refresh token', async () => {
    const client = googleProvider(GOOGLE.tokenExchange!, GOOGLE.clientCustomer!);
    expect(
      (
        await failure(
          client.provider.exchangeCode({ code: 'c', redirectUri: 'https://x.example/' }),
        )
      ).code,
    ).toBe('invalid');
    const noRefresh = googleProvider(GOOGLE.tokenExchangeNoRefresh!);
    expect(
      (
        await failure(
          noRefresh.provider.exchangeCode({ code: 'c', redirectUri: 'https://x.example/' }),
        )
      ).code,
    ).toBe('auth');
  });

  it('refreshes with the refresh token and keeps it; invalid_grant is an auth error', async () => {
    const { provider, sent } = googleProvider(GOOGLE.tokenRefresh!, GOOGLE.tokenInvalidGrant!);
    const current = {
      accessToken: GOOGLE_TOKEN,
      refreshToken: 'test-refresh-token', // gitleaks:allow
      scopes: ['https://www.googleapis.com/auth/adwords'],
    };
    const renewed = await provider.refreshToken(current);
    expect(sent[0]!.form).toEqual({
      client_id: 'test-client-id.apps.googleusercontent.com',
      client_secret: 'test-client-secret',
      refresh_token: 'test-refresh-token',
      grant_type: 'refresh_token',
    });
    expect(renewed).toMatchObject({
      accessToken: 'test-access-token-2',
      refreshToken: 'test-refresh-token',
    });
    const error = await failure(provider.refreshToken(current));
    expect(error).toMatchObject({ code: 'auth', message: 'google oauth invalid_grant' });
  });

  it('sends the legacy developer-token header only when configured', async () => {
    const http = replay(GOOGLE.accountSpend!);
    const provider = createGoogleAdsProvider(
      { ...GOOGLE_CONFIG, developerToken: 'test-dev-token-1' }, // gitleaks:allow
      deps(http.fetch),
    );
    await provider.readAccountSpend(googleCtx(), CID, '2026-12-14');
    expect(http.sent[0]!.headers['developer-token']).toBe('test-dev-token-1');
  });
});

describe('Google adapter: accounts, assets and campaigns (S5–S8)', () => {
  it('creates the customer client under the manager, in INR and Asia/Kolkata', async () => {
    const { provider, sent } = googleProvider(GOOGLE.customerClientCreated!);
    const { externalId } = await provider.createChildAccount(googleCtx(), {
      name: 'Sharma Sweets',
      currency: 'INR',
      timeZone: 'Asia/Kolkata',
      reference: 'adv1',
    });
    expect(externalId).toBe(CID);
    expect(sent[0]!.url.href).toBe(`${ADS}/customers/1234567890:createCustomerClient`);
    expect(sent[0]!.headers).toEqual(API_HEADERS);
    expect(sent[0]!.json).toEqual({
      customerClient: {
        descriptiveName: 'Sharma Sweets',
        currencyCode: 'INR',
        timeZone: 'Asia/Kolkata',
      },
    });
  });

  it('uploads images as base64 assets; videos cannot be uploaded through the API', async () => {
    const { provider, sent, loadMedia } = googleProvider(GOOGLE.assetCreated!);
    const { externalId } = await provider.uploadCreative(googleCtx(), CID, {
      kind: 'image',
      url: 'https://cdn.example/ads/1.jpg',
      name: 'Banner',
    });
    expect(loadMedia).toHaveBeenCalledWith('https://cdn.example/ads/1.jpg');
    expect(externalId).toBe(`customers/${CID}/assets/7001`);
    expect(sent[0]!.url.href).toBe(`${ADS}/customers/${CID}/googleAds:mutate`);
    const operation = (
      sent[0]!.json as {
        mutateOperations: { assetOperation: { create: { name: string; imageAsset: unknown } } }[];
      }
    ).mutateOperations[0]!;
    expect(operation.assetOperation.create.imageAsset).toEqual({ data: media.toString('base64') });
    expect(operation.assetOperation.create.name).toMatch(/^Banner \d+$/);
    const video = await failure(
      provider.uploadCreative(googleCtx(), CID, {
        kind: 'video',
        url: 'https://cdn.example/v.mp4',
        name: 'v',
      }),
    );
    expect(video.code).toBe('invalid');
    expect(sent).toHaveLength(1);
  });

  it('creates a search campaign in one atomic mutate: budget, campaign, criteria, ad group, keywords, ad', async () => {
    const { provider, sent } = googleProvider(GOOGLE.searchCampaignCreated!);
    const ids = await provider.createCampaign(googleCtx(), CID, SEARCH_SPEC);
    expect(ids).toEqual({ campaignId: '8002', adSetId: '8003', adIds: ['8004'] });
    expect(sent[0]!.url.href).toBe(`${ADS}/customers/${CID}/googleAds:mutate`);
    const campaign = `customers/${CID}/campaigns/-2`;
    const adGroup = `customers/${CID}/adGroups/-3`;
    expect(sent[0]!.json).toEqual({
      mutateOperations: [
        {
          campaignBudgetOperation: {
            create: {
              resourceName: `customers/${CID}/campaignBudgets/-1`,
              amountMicros: 850_000_000,
              deliveryMethod: 'STANDARD',
              explicitlyShared: false,
            },
          },
        },
        {
          campaignOperation: {
            create: {
              resourceName: campaign,
              name: 'Shoes search',
              status: 'ENABLED',
              advertisingChannelType: 'SEARCH',
              campaignBudget: `customers/${CID}/campaignBudgets/-1`,
              targetSpend: {},
              containsEuPoliticalAdvertising: 'DOES_NOT_CONTAIN_EU_POLITICAL_ADVERTISING',
              networkSettings: {
                targetGoogleSearch: true,
                targetSearchNetwork: true,
                targetContentNetwork: false,
                targetPartnerSearchNetwork: false,
              },
              endDateTime: '2027-01-31 23:59:59',
            },
          },
        },
        {
          campaignCriterionOperation: {
            create: {
              campaign,
              negative: false,
              location: { geoTargetConstant: 'geoTargetConstants/2356' },
            },
          },
        },
        {
          campaignCriterionOperation: {
            create: {
              campaign,
              proximity: {
                geoPoint: {
                  latitudeInMicroDegrees: 18_520_430,
                  longitudeInMicroDegrees: 73_856_740,
                },
                radius: 5,
                radiusUnits: 'KILOMETERS',
              },
            },
          },
        },
        // No language criterion: not supported on Search campaigns. Devices not chosen: opted out.
        {
          campaignCriterionOperation: {
            create: { campaign, device: { type: 'MOBILE' }, bidModifier: 0 },
          },
        },
        {
          campaignCriterionOperation: {
            create: { campaign, device: { type: 'TABLET' }, bidModifier: 0 },
          },
        },
        {
          adGroupOperation: {
            create: {
              resourceName: adGroup,
              name: 'Shoes search – ad group',
              campaign,
              status: 'ENABLED',
              type: 'SEARCH_STANDARD',
            },
          },
        },
        {
          adGroupCriterionOperation: {
            create: {
              adGroup,
              status: 'ENABLED',
              keyword: { text: 'running shoes', matchType: 'PHRASE' },
            },
          },
        },
        {
          adGroupCriterionOperation: {
            create: {
              adGroup,
              status: 'ENABLED',
              keyword: { text: 'buy shoes online', matchType: 'EXACT' },
            },
          },
        },
        {
          adGroupAdOperation: {
            create: {
              adGroup,
              status: 'ENABLED',
              ad: {
                finalUrls: ['https://shoes.example.in/'],
                responsiveSearchAd: {
                  headlines: [
                    { text: 'Shoes for every run' },
                    { text: 'Free delivery' },
                    { text: 'Shop now' },
                  ],
                  descriptions: [
                    { text: 'Light running shoes.' },
                    { text: 'Delivered across India.' },
                  ],
                },
              },
            },
          },
        },
      ],
    });
  });

  it('creates a display campaign with image ads and gender on the ad group', async () => {
    const { provider, sent } = googleProvider(GOOGLE.displayCampaignCreated!);
    const ids = await provider.createCampaign(googleCtx(), CID, {
      ...SEARCH_SPEC,
      name: 'Shoes display',
      status: 'paused',
      creatives: [
        {
          externalId: `customers/${CID}/assets/7001`,
          landingUrl: 'https://shoes.example.in/sale',
          name: 'Sale 300x250',
        },
      ],
      google: {
        ...SEARCH_SPEC.google!,
        campaignType: 'display',
        criteria: [
          { type: 'LOCATION', geoTargetConstant: 'geoTargetConstants/2356', negative: false },
          { type: 'LANGUAGE', languageConstant: 'languageConstants/1000' },
          { type: 'GENDER', gender: 'FEMALE' },
        ],
        genders: ['female'],
      },
    });
    expect(ids).toEqual({ campaignId: '8102', adSetId: '8103', adIds: ['8104'] });
    const operations = (
      sent[0]!.json as { mutateOperations: Record<string, { create: Record<string, unknown> }>[] }
    ).mutateOperations;
    expect(operations[1]!.campaignOperation!.create).toMatchObject({
      status: 'PAUSED',
      advertisingChannelType: 'DISPLAY',
    });
    expect(operations[1]!.campaignOperation!.create.networkSettings).toBeUndefined();
    expect(operations[3]!.campaignCriterionOperation!.create).toEqual({
      campaign: `customers/${CID}/campaigns/-2`,
      language: { languageConstant: 'languageConstants/1000' },
    });
    expect(operations[4]!.adGroupOperation!.create.type).toBe('DISPLAY_STANDARD');
    expect(operations[5]!.adGroupCriterionOperation!.create).toEqual({
      adGroup: `customers/${CID}/adGroups/-3`,
      status: 'ENABLED',
      gender: { type: 'FEMALE' },
    });
    expect(operations[6]!.adGroupAdOperation!.create).toEqual({
      adGroup: `customers/${CID}/adGroups/-3`,
      status: 'ENABLED',
      ad: {
        name: 'Sale 300x250',
        finalUrls: ['https://shoes.example.in/sale'],
        imageAd: { imageAsset: { asset: `customers/${CID}/assets/7001` } },
      },
    });
  });

  it('refuses video campaigns (not creatable through the Google Ads API)', async () => {
    const { provider, sent } = googleProvider();
    const error = await failure(
      provider.createCampaign(googleCtx(), CID, {
        ...SEARCH_SPEC,
        google: { ...SEARCH_SPEC.google!, campaignType: 'video' },
      }),
    );
    expect(error.code).toBe('invalid');
    expect(sent).toHaveLength(0);
  });

  it('pushes name, end date and budget atomically, then only the targeting differences (S8)', async () => {
    const { provider, sent } = googleProvider(
      GOOGLE.budgetOfCampaign!,
      GOOGLE.mutateOk!,
      GOOGLE.existingCampaignCriteria!,
      GOOGLE.existingAdGroupCriteria!,
      GOOGLE.mutateOk!,
      GOOGLE.mutateOk!,
    );
    const ids = { campaignId: '8002', adSetId: '8003', adIds: ['8004'] };
    await provider.updateCampaign(googleCtx(), CID, ids, {
      name: 'Shoes search 2',
      endAt: null,
      dailyBudgetMicros: 1_000_000_000,
      google: {
        ...SEARCH_SPEC.google!,
        criteria: [
          { type: 'LOCATION', geoTargetConstant: 'geoTargetConstants/20461', negative: false },
          {
            type: 'PROXIMITY',
            latitudeMicroDegrees: 18_520_430,
            longitudeMicroDegrees: 73_856_740,
            radiusKm: 5,
          },
          { type: 'DEVICE', device: 'DESKTOP' },
          { type: 'DEVICE', device: 'MOBILE' },
        ],
        keywords: [{ text: 'Running Shoes', matchType: 'phrase' }],
      },
    });
    expect((sent[0]!.json as { query: string }).query).toBe(
      'SELECT campaign.campaign_budget FROM campaign WHERE campaign.id = 8002',
    );
    expect(sent[1]!.json).toEqual({
      mutateOperations: [
        {
          campaignOperation: {
            update: { resourceName: `customers/${CID}/campaigns/8002`, name: 'Shoes search 2' },
            updateMask: 'name,end_date_time',
          },
        },
        {
          campaignBudgetOperation: {
            update: {
              resourceName: `customers/${CID}/campaignBudgets/8001`,
              amountMicros: 1_000_000_000,
            },
            updateMask: 'amount_micros',
          },
        },
      ],
    });
    expect((sent[2]!.json as { query: string }).query).toContain(
      'FROM campaign_criterion WHERE campaign.id = 8002',
    );
    expect((sent[3]!.json as { query: string }).query).toContain(
      'FROM ad_group_criterion WHERE ad_group.id = 8003',
    );
    // Security fixes M8: the additions go first; removals are sent only once they succeeded,
    // so a failed addition never leaves the campaign with wider (or no) targeting.
    expect(sent[4]!.json).toEqual({
      partialFailure: true,
      mutateOperations: [
        {
          campaignCriterionOperation: {
            create: {
              campaign: `customers/${CID}/campaigns/8002`,
              negative: false,
              location: { geoTargetConstant: 'geoTargetConstants/20461' },
            },
          },
        },
        // Mobile is chosen again: its opt-out is lifted. Tablet stays out.
        {
          campaignCriterionOperation: {
            update: {
              resourceName: `customers/${CID}/campaignCriteria/8002~30000`,
              bidModifier: 1,
            },
            updateMask: 'bid_modifier',
          },
        },
      ],
    });
    expect(sent[5]!.json).toEqual({
      partialFailure: true,
      mutateOperations: [
        { campaignCriterionOperation: { remove: `customers/${CID}/campaignCriteria/8002~2356` } },
        { adGroupCriterionOperation: { remove: `customers/${CID}/adGroupCriteria/8003~2` } },
      ],
    });
  });

  it('reports partial failures of a targeting push', async () => {
    const { provider } = googleProvider(
      GOOGLE.existingCampaignCriteria!,
      GOOGLE.existingAdGroupCriteria!,
      GOOGLE.partialFailure!,
    );
    const error = await failure(
      provider.updateCampaign(
        googleCtx(),
        CID,
        { campaignId: '8002', adSetId: '8003', adIds: [] },
        {
          google: {
            ...SEARCH_SPEC.google!,
            keywords: [{ text: 'x'.repeat(90), matchType: 'broad' }],
          },
        },
      ),
    );
    expect(error.code).toBe('invalid');
    expect(error.message).toContain('google partial failure: 1 of');
    expect(error.message).toContain('criterionError.KEYWORD_TEXT_TOO_LONG');
  });

  it('pauses, resumes and removes the campaign (S8)', async () => {
    const { provider, sent } = googleProvider(GOOGLE.mutateOk!, GOOGLE.mutateOk!);
    const ids = { campaignId: '8002', adSetId: '8003', adIds: [] };
    await provider.setStatus(googleCtx(), CID, ids, 'paused');
    expect(sent[0]!.json).toEqual({
      mutateOperations: [
        {
          campaignOperation: {
            update: { resourceName: `customers/${CID}/campaigns/8002`, status: 'PAUSED' },
            updateMask: 'status',
          },
        },
      ],
    });
    await provider.stopCampaign(googleCtx(), CID, ids);
    expect(sent[1]!.json).toEqual({
      mutateOperations: [{ campaignOperation: { remove: `customers/${CID}/campaigns/8002` } }],
    });
  });

  it('reads status, budget, end date and policy review', async () => {
    const { provider, sent } = googleProvider(GOOGLE.campaignsRead!, GOOGLE.adsRead!);
    const states = await provider.readCampaigns(googleCtx(), CID, ['8002', '8102', '8202']);
    expect((sent[0]!.json as { query: string }).query).toBe(
      'SELECT campaign.id, campaign.status, campaign.end_date_time, campaign_budget.amount_micros FROM campaign WHERE campaign.id IN (8002, 8102, 8202)',
    );
    expect((sent[1]!.json as { query: string }).query).toBe(
      "SELECT campaign.id, ad_group_ad.status, ad_group_ad.policy_summary.approval_status, ad_group_ad.policy_summary.review_status, ad_group_ad.policy_summary.policy_topic_entries FROM ad_group_ad WHERE campaign.id IN (8002, 8102, 8202) AND ad_group_ad.status != 'REMOVED'",
    );
    expect(states).toEqual([
      {
        campaignId: '8002',
        status: 'active',
        review: { status: 'rejected', reason: 'MISLEADING_CONTENT' },
        dailyBudgetMicros: 850_000_000,
        endAt: new Date('2027-01-31T18:29:59.000Z'),
      },
      {
        campaignId: '8102',
        status: 'paused',
        review: { status: 'approved', reason: null },
        dailyBudgetMicros: 500_000_000,
        endAt: null,
      },
      {
        campaignId: '8202',
        status: 'removed',
        review: { status: 'pending', reason: null },
        dailyBudgetMicros: 100_000_000,
        endAt: null,
      },
    ]);
  });

  it('reads cost_micros, impressions, clicks and conversions by segments.date', async () => {
    const { provider, sent } = googleProvider(GOOGLE.insights!, GOOGLE.accountSpend!);
    const rows = await provider.readInsights(googleCtx(), CID, {
      campaignIds: ['8002'],
      date: '2026-12-14',
    });
    expect(sent[0]!.url.href).toBe(`${ADS}/customers/${CID}/googleAds:searchStream`);
    expect((sent[0]!.json as { query: string }).query).toBe(
      "SELECT campaign.id, customer.currency_code, segments.date, metrics.cost_micros, metrics.impressions, metrics.clicks, metrics.conversions FROM campaign WHERE segments.date = '2026-12-14' AND campaign.id IN (8002)",
    );
    expect(rows).toEqual([
      {
        campaignId: '8002',
        date: '2026-12-14',
        placement: 'google',
        impressions: 15_230,
        clicks: 412,
        spendMicros: 312_450_000,
        conversions: 8,
        // Read so a non-INR account is refused before charging (security fixes M3).
        currency: 'INR',
      },
    ]);
    expect(await provider.readAccountSpend(googleCtx(), CID, '2026-12-14')).toBe(512_450_000);
    expect((sent[1]!.json as { query: string }).query).toBe(
      "SELECT metrics.cost_micros FROM customer WHERE segments.date = '2026-12-14'",
    );
  });

  it('looks up geo target and language constants once and maps them into criteria', async () => {
    const { provider, sent } = googleProvider(GOOGLE.geoTargets!, GOOGLE.languages!);
    const input = targeting({
      geoInclude: [
        { level: 'state', code: 'IN-MH', label: 'Maharashtra' },
        { level: 'city', code: 'gn-1259229', label: 'Pune, Maharashtra' },
      ],
      geoExclude: [{ level: 'pincode', code: '411001', label: '411001' }],
      languages: ['hi', 'en'],
    });
    const query = { locations: codedRulesOf(input), languages: input.languages };
    const resolver = await provider.resolveTargets!(googleCtx(), CID, query);
    expect((sent[0]!.json as { query: string }).query).toBe(
      "SELECT geo_target_constant.resource_name, geo_target_constant.name, geo_target_constant.canonical_name, geo_target_constant.target_type FROM geo_target_constant WHERE geo_target_constant.country_code = 'IN' AND geo_target_constant.status = 'ENABLED' AND geo_target_constant.name IN ('Maharashtra', 'Pune', '411001', 'India')",
    );
    expect((sent[1]!.json as { query: string }).query).toBe(
      "SELECT language_constant.resource_name, language_constant.code FROM language_constant WHERE language_constant.code IN ('hi', 'en')",
    );
    const { criteria, unmapped } = toGoogleCriteria(
      input,
      { genders: [], withAudience: false },
      resolver,
    );
    expect(criteria).toEqual([
      { type: 'LOCATION', geoTargetConstant: 'geoTargetConstants/20461', negative: false },
      { type: 'LOCATION', geoTargetConstant: 'geoTargetConstants/1007788', negative: false },
      { type: 'LOCATION', geoTargetConstant: 'geoTargetConstants/9061642', negative: true },
      { type: 'LANGUAGE', languageConstant: 'languageConstants/1023' },
      { type: 'LANGUAGE', languageConstant: 'languageConstants/1000' },
    ]);
    expect(unmapped).toEqual([]);
    // No rule at all: India from the same table.
    expect(
      toGoogleCriteria(targeting(), { genders: [], withAudience: false }, resolver).criteria,
    ).toEqual([
      { type: 'LOCATION', geoTargetConstant: 'geoTargetConstants/2356', negative: false },
    ]);
    await provider.resolveTargets!(googleCtx(), CID, query);
    expect(sent).toHaveLength(2);
  });

  it('formats and reads IST date-times', () => {
    expect(googleDateTime(new Date('2027-01-31T18:29:59.000Z'))).toBe('2027-01-31 23:59:59');
    expect(parseGoogleDateTime('2027-01-31 23:59:59')).toEqual(
      new Date('2027-01-31T18:29:59.000Z'),
    );
    expect(parseGoogleDateTime('2037-12-30 23:59:59')).toBeNull();
    expect(parseGoogleDateTime(undefined)).toBeNull();
  });
});

describe('Google adapter: errors and rate limits (S13)', () => {
  const ids = { campaignId: '8002', adSetId: '8003', adIds: [] };

  it('maps quota errors to rate_limited with the retry delay Google gives', async () => {
    const error = await failure(
      googleProvider(GOOGLE.errorQuota!).provider.setStatus(googleCtx(), CID, ids, 'active'),
    );
    expect(error).toMatchObject({ code: 'rate_limited', retryAfterMs: 12_000 });
    expect(error.retryable).toBe(true);
    expect(error.message).toBe(
      'google quotaError.RESOURCE_TEMPORARILY_EXHAUSTED: Too many requests in a short amount of time. (request fake-request-13)',
    );
  });

  it('maps authentication, internal and validation errors', async () => {
    const cases: [Fixture, string][] = [
      [GOOGLE.errorAuth!, 'auth'],
      [GOOGLE.errorInternal!, 'unavailable'],
      [GOOGLE.errorInvalid!, 'invalid'],
    ];
    for (const [fixture, code] of cases) {
      const error = await failure(
        googleProvider(fixture).provider.setStatus(googleCtx(), CID, ids, 'active'),
      );
      expect(error.code).toBe(code);
      expect(error.message).not.toContain(GOOGLE_TOKEN);
      expect(error.message).not.toContain('googleads.googleapis.com');
    }
    const invalid = await failure(
      googleProvider(GOOGLE.errorInvalid!).provider.setStatus(googleCtx(), CID, ids, 'active'),
    );
    expect(invalid.message).toBe(
      'google fieldError.REQUIRED: The required field was not present. (request AbCdEfGhIjKlMnOpQrStUv)',
    );
  });

  it('refuses ids and dates that could change the query before calling', async () => {
    const { provider, sent } = googleProvider();
    expect((await failure(provider.readCampaigns(googleCtx(), CID, ['1 OR 1=1']))).code).toBe(
      'invalid',
    );
    expect(
      (await failure(provider.readAccountSpend(googleCtx(), CID, "2026-12-14' OR"))).code,
    ).toBe('invalid');
    expect((await failure(provider.setStatus(googleCtx(), '../x', ids, 'active'))).code).toBe(
      'invalid',
    );
    expect(sent).toHaveLength(0);
  });
});

describe('the fake keeps our codes', () => {
  it('pass-through resolver is still the default of the mapping', () => {
    expect(PASS_THROUGH_RESOLVER.location({ level: 'pincode', code: '411001', label: '' })).toBe(
      'IN:411001',
    );
  });
});
