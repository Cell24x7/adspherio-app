/**
 * Instagram, Facebook and Google ads (M15, plan 17 Batch 1) against the fake provider: every
 * decision S2–S11 and the SOC "done when" checks. Runs in its own Vitest project with
 * SOCIAL_ADS_ENABLED=true and Redis db 12 (Redis is only touched by the usual wallet follow-up,
 * which never fails a test when Redis is down). Never calls Meta or Google.
 */
import { randomUUID } from 'node:crypto';

import {
  AD_POLICY_VERSION,
  CampaignStatus,
  LedgerEntryType,
  MICROS_PER_PAISE,
  Role,
  channelBudgetPaise,
  istDayKey,
  percentOf,
  paise,
} from '@adspherio/shared';
import mongoose, { Types, trusted } from 'mongoose';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { channelNameOf } from '@/modules/social/social.push';
import { env } from '@/config/env';
import { isEncrypted } from '@/lib/crypto';
import { closeRedis } from '@/lib/redis';
import { AdvertiserProfileModel } from '@/modules/accounts/advertiserProfile.model';
import { AdModel } from '@/modules/ads/ad.model';
import { startSession } from '@/modules/auth/auth.service';
import { AuditLogModel } from '@/modules/audit/auditLog.model';
import { CampaignModel } from '@/modules/campaigns/campaign.model';
import { moveCampaign } from '@/modules/campaigns/campaign.service';
import { NotificationModel } from '@/modules/notifications/notification.model';
import { clearReportCache, runReport } from '@/modules/reports/reports.service';
import { buildSnapshot } from '@/modules/serving/snapshot';
import { SettingModel } from '@/modules/settings/setting.model';
import { clearSettingsCache } from '@/modules/settings/settings.service';
import {
  finishConnection,
  listConnections,
  refreshAllTokens,
  setChannelBackoffForTests,
  startConnection,
  callChannel,
} from '@/modules/social/connection.service';
import {
  PASS_THROUGH_RESOLVER,
  desiredChannelState,
  toGoogleCriteria,
  toGoogleTime,
  toMetaTargeting,
  type TargetingInput,
} from '@/modules/social/mapping';
import * as fake from '@/modules/social/providers/fake';
import { runSocialJob } from '@/modules/social/social.jobs';
import { pullSocialSpend } from '@/modules/social/social.spend';
import { channelStats } from '@/modules/social/social.stats';
import { syncSocialCampaigns } from '@/modules/social/social.sync';
import { checkSocialWallet, resumeSocialAfterTopup } from '@/modules/social/social.wallet';
import { SocialAccountModel } from '@/modules/social/socialAccount.model';
import { SocialConnectionModel } from '@/modules/social/socialConnection.model';
import { SocialStatsDailyModel } from '@/modules/social/socialStatsDaily.model';
import { ReconciliationModel } from '@/modules/stats/reconciliation.model';
import { reconcileDay } from '@/modules/stats/reconcile.service';
import { StatsDailyModel } from '@/modules/stats/statsDaily.model';
import { LedgerEntryModel } from '@/modules/wallet/ledgerEntry.model';
import { ledgerSums, postLedgerEntries } from '@/modules/wallet/ledger.service';
import { WalletModel } from '@/modules/wallet/wallet.model';

import { createUser, resetTestDb, startTestDb, stopTestDb, testApp } from './helpers/testApp';

vi.mock('@/jobs/queues', async (importOriginal) =>
  (await import('./helpers/emailQueueMock')).mockEmailQueue(await importOriginal()),
);

// Without Redis locally, the wallet follow-up after a charge waits for its retries.
vi.setConfig({ hookTimeout: 120_000, testTimeout: 120_000 });

const app = testApp();
const baseCtx = { actorRole: 'system' as const, ip: '127.0.0.1', ipHash: 'x', userAgent: 'test' };
const bearer = (token: string) => ({ Authorization: `Bearer ${token}` });

beforeAll(async () => {
  await startTestDb();
  setChannelBackoffForTests(0);
}, 120_000);
afterAll(async () => {
  await closeRedis();
  await stopTestDb();
});

interface Admin {
  id: string;
  token: string;
  ctx: {
    actorRole: 'admin';
    actorId: string;
    ip: string;
    ipHash: string;
    userAgent: string;
    isSuperAdmin: boolean;
  };
}

async function enableSocial(values: Record<string, unknown> = {}) {
  await SettingModel.updateOne(
    { _id: 'business' },
    { $set: { values: { socialAdsEnabled: true, ...values }, version: 1 } },
    { upsert: true },
  );
  clearSettingsCache();
}

/** An admin; `superAdmin` for the one super admin (only one may exist, L1). */
async function makeAdmin(superAdmin = false): Promise<Admin> {
  const user = await createUser({
    email: `admin-${randomUUID()}@example.com`,
    role: Role.Admin,
    twoFactorSecret: 'JBSWY3DPEHPK3PXP', // gitleaks:allow
    isSuperAdmin: superAdmin,
  });
  const id = user._id.toString();
  return {
    id,
    token: (await startSession(user, baseCtx)).accessToken,
    ctx: { ...baseCtx, actorRole: 'admin', actorId: id, isSuperAdmin: superAdmin },
  };
}

async function connect(channel: 'meta' | 'google', admin: Admin) {
  const { authorizeUrl } = await startConnection(channel, admin.ctx);
  const url = new URL(authorizeUrl);
  return finishConnection(
    channel,
    { code: url.searchParams.get('code')!, state: url.searchParams.get('state')! },
    admin.ctx,
  );
}

async function makeAdvertiser(businessName = 'Sharma Sweets') {
  const user = await createUser({ email: `adv-${randomUUID()}@example.com` });
  await AdvertiserProfileModel.create({
    userId: user._id,
    businessName,
    contactPerson: 'Asha Sharma',
    phone: '+919876543210',
    address: { line1: '1 MG Road', city: 'Pune', stateCode: 'MH', pincode: '411001' },
  });
  return {
    id: user._id.toString(),
    oid: user._id,
    token: (await startSession(user, baseCtx)).accessToken,
  };
}
type Advertiser = Awaited<ReturnType<typeof makeAdvertiser>>;

/** Wallet credit (an admin correction: no payment order, so reconciliation stays clean). */
async function fund(advertiserId: string, amountPaise: number) {
  await postLedgerEntries(advertiserId, [
    {
      type: LedgerEntryType.AdjustmentCredit,
      bucket: 'paid',
      amountPaise,
      idempotencyKey: `test-credit:${randomUUID()}`,
      description: 'Test credit',
    },
  ]);
}

const META = {
  objective: 'traffic',
  placements: ['instagram_feed', 'facebook_feed'],
  primaryText: 'Fresh kaju katli for Diwali',
  headline: 'Order today',
};
const SEARCH = {
  campaignType: 'search',
  keywords: [
    { text: 'diwali sweets', matchType: 'phrase' },
    { text: 'kaju katli pune', matchType: 'exact' },
  ],
  headlines: ['Diwali sweets', 'Kaju katli', 'Delivered today'],
  descriptions: ['Fresh sweets made every morning.', 'Order before 6 pm for delivery today.'],
  finalUrl: 'https://sweets.example/diwali',
};
const DAILY = 1_15_000; // ₹1,150 a day: ₹1,000 for the channel + 15% fee
const TOTAL = 10_00_000;
const TARGETING = {
  geoInclude: [
    { level: 'radius', label: 'Pune centre', center: { lat: 18.52, lng: 73.8567 }, radiusKm: 15 },
  ],
  devices: ['mobile'],
  languages: ['hi'],
};

async function addAd(campaignId: string, advertiserId: string, name = 'Kaju katli') {
  const id = new Types.ObjectId();
  await AdModel.create({
    _id: id,
    campaignId,
    advertiserId,
    name,
    format: 'banner',
    banners: [
      {
        sizeKey: '300x250',
        size: { width: 300, height: 250 },
        file: {
          bucket: 'public',
          key: `creatives/images/test/${id.toString()}.png`,
          url: `https://cdn.example/${id.toString()}.png`,
          mime: 'image/png',
          bytes: 1_000,
        },
      },
    ],
    landingUrl: 'https://sweets.example/diwali',
    landingDomain: 'sweets.example',
    categorySlug: 'food',
    policyAcceptedAt: new Date(),
    policyVersion: AD_POLICY_VERSION,
  });
}

async function draft(adv: Advertiser, body: Record<string, unknown>, daily = DAILY) {
  const res = await request(app)
    .post('/api/v1/advertiser/social/campaigns')
    .set(bearer(adv.token))
    .send(body);
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  const id = res.body.data.id as string;
  const patch = await request(app)
    .patch(`/api/v1/advertiser/campaigns/${id}`)
    .set(bearer(adv.token))
    .send({
      budget: {
        totalBudgetPaise: TOTAL,
        dailyBudgetPaise: daily,
        pacing: 'even',
        startAt: new Date(Date.now() - 60_000).toISOString(),
        endAt: null,
      },
      targeting: TARGETING,
    });
  expect(patch.status, JSON.stringify(patch.body)).toBe(200);
  return id;
}

/** A Meta campaign: draft, one ad, submitted, the ad approved by an admin (→ launched). */
async function runningMeta(
  adv: Advertiser,
  admin: Admin,
  options: { daily?: number; name?: string } = {},
) {
  const id = await draft(
    adv,
    { channel: 'meta', name: options.name ?? 'Diwali sweets', format: 'banner', meta: META },
    options.daily,
  );
  await addAd(id, adv.id);
  const submitted = await request(app)
    .post(`/api/v1/advertiser/campaigns/${id}/submit`)
    .set(bearer(adv.token));
  expect(submitted.status, JSON.stringify(submitted.body)).toBe(200);
  for (const ad of await AdModel.find({ campaignId: id, status: 'pending_review' }).lean()) {
    const approved = await request(app)
      .post(`/api/v1/admin/ads/${ad._id.toString()}/approve`)
      .set(bearer(admin.token))
      .send({});
    expect(approved.status, JSON.stringify(approved.body)).toBe(204);
  }
  return id;
}

const loadCampaign = async (id: string) => (await CampaignModel.findById(id).lean())!;
const externalId = async (id: string) => (await loadCampaign(id)).social!.externalIds!.campaignId!;
const notifications = (type: string) => NotificationModel.find({ type }).lean();
const auditCount = (action: string, targetId?: string) =>
  AuditLogModel.countDocuments({ action, ...(targetId ? { targetId } : {}) });

// ---------------------------------------------------------------------------------------------
// Pure mapping (S6)
// ---------------------------------------------------------------------------------------------

const targeting = (overrides: Partial<TargetingInput> = {}): TargetingInput => ({
  geoInclude: [],
  geoExclude: [],
  devices: [],
  os: [],
  languages: [],
  dayParts: [],
  frequencyCap: null,
  interests: [],
  ...overrides,
});

describe('S6: Adspherio targeting → Meta targeting spec', () => {
  it('maps places, radius, exclusions, audience and placements', () => {
    const { spec, unmapped } = toMetaTargeting(
      targeting({
        geoInclude: [
          { level: 'state', code: 'IN-MH', label: 'Maharashtra' },
          { level: 'city', code: 'gn-1275339', label: 'Mumbai' },
          { level: 'pincode', code: '411001', label: '411001' },
          { level: 'radius', label: 'Pune', center: { lat: 18.52, lng: 73.85 }, radiusKm: 10 },
        ],
        geoExclude: [{ level: 'pincode', code: '400001', label: '400001' }],
        devices: ['mobile', 'tablet'],
        os: ['android', 'ios'],
        languages: ['hi', 'mr'],
        dayParts: [{ days: [1], startMinute: 540, endMinute: 1_080 }],
      }),
      {
        placements: ['instagram_feed', 'instagram_reels', 'facebook_feed'],
        ageMin: 21,
        ageMax: 45,
        genders: ['female'],
      },
    );
    expect(spec).toEqual({
      geo_locations: {
        regions: [{ key: 'IN-MH' }],
        cities: [{ key: 'gn-1275339' }],
        zips: [{ key: 'IN:411001' }],
        custom_locations: [
          { latitude: 18.52, longitude: 73.85, radius: 10, distance_unit: 'kilometer' },
        ],
      },
      excluded_geo_locations: { zips: [{ key: 'IN:400001' }] },
      age_min: 21,
      age_max: 45,
      genders: [2],
      publisher_platforms: ['instagram', 'facebook'],
      instagram_positions: ['stream', 'reels'],
      facebook_positions: ['feed'],
      device_platforms: ['mobile'],
      user_os: ['Android', 'iOS'],
      locales: ['hi', 'mr'],
    });
    expect(unmapped).toEqual(['dayParts']);
  });

  it('defaults to India, both genders, and lists what Meta cannot express', () => {
    const { spec, unmapped } = toMetaTargeting(
      targeting({
        os: ['android', 'windows'],
        interests: ['cricket'],
        frequencyCap: { count: 3, periodHours: 24 },
      }),
      { placements: ['instagram_stories'], ageMin: 18, ageMax: 65, genders: ['male', 'female'] },
      { ...PASS_THROUGH_RESOLVER, language: () => null },
    );
    expect(spec.geo_locations).toEqual({ countries: ['IN'] });
    expect(spec.genders).toBeUndefined();
    expect(spec.user_os).toBeUndefined();
    expect(spec.publisher_platforms).toEqual(['instagram']);
    expect(spec.instagram_positions).toEqual(['story']);
    expect(spec.facebook_positions).toBeUndefined();
    expect(unmapped).toEqual(['os:android,windows', 'interests', 'frequencyCap']);
  });

  it('reports places the resolver does not know, and never widens to all of India', () => {
    const { spec, unmapped, unmappedPlaces } = toMetaTargeting(
      targeting({ geoInclude: [{ level: 'city', code: 'gn-1', label: 'Nowhere' }] }),
      { placements: ['facebook_feed'], ageMin: 18, ageMax: 65, genders: [] },
      { location: () => null, language: () => null },
    );
    expect(unmapped).toEqual(['location:Nowhere']);
    expect(unmappedPlaces).toEqual(['Nowhere']);
    // Security fixes M8: no fallback to the whole country; the push refuses the campaign instead.
    expect(spec.geo_locations).toEqual({});
  });
});

describe('S6: Adspherio targeting → Google criteria', () => {
  it('maps locations, proximity, exclusions, languages, devices, schedule and gender', () => {
    const { criteria, unmapped } = toGoogleCriteria(
      targeting({
        geoInclude: [
          { level: 'state', code: 'IN-KA', label: 'Karnataka' },
          {
            level: 'radius',
            label: 'Pune',
            center: { lat: 18.520_43, lng: 73.856_74 },
            radiusKm: 5,
          },
        ],
        geoExclude: [
          { level: 'pincode', code: '560001', label: '560001' },
          { level: 'radius', label: 'Airport', center: { lat: 13.2, lng: 77.7 }, radiusKm: 3 },
        ],
        languages: ['en'],
        devices: ['desktop', 'other'],
        dayParts: [{ days: [6, 0], startMinute: 545, endMinute: 1_050 }],
      }),
      { genders: ['male'], withAudience: true },
    );
    expect(criteria).toEqual([
      { type: 'LOCATION', geoTargetConstant: 'IN-KA', negative: false },
      {
        type: 'PROXIMITY',
        latitudeMicroDegrees: 18_520_430,
        longitudeMicroDegrees: 73_856_740,
        radiusKm: 5,
      },
      { type: 'LOCATION', geoTargetConstant: 'IN:560001', negative: true },
      { type: 'LANGUAGE', languageConstant: 'en' },
      { type: 'DEVICE', device: 'DESKTOP' },
      {
        type: 'AD_SCHEDULE',
        dayOfWeek: 'SUNDAY',
        startHour: 9,
        startMinute: 'ZERO',
        endHour: 17,
        endMinute: 'THIRTY',
      },
      {
        type: 'AD_SCHEDULE',
        dayOfWeek: 'SATURDAY',
        startHour: 9,
        startMinute: 'ZERO',
        endHour: 17,
        endMinute: 'THIRTY',
      },
      { type: 'GENDER', gender: 'MALE' },
    ]);
    expect(unmapped).toEqual(['exclude:Airport']);
  });

  it('defaults to India and leaves audience out of search campaigns', () => {
    const { criteria, unmapped } = toGoogleCriteria(targeting({ os: ['ios'] }), {
      genders: ['female'],
      withAudience: false,
    });
    expect(criteria).toEqual([{ type: 'LOCATION', geoTargetConstant: 'IN', negative: false }]);
    expect(unmapped).toEqual(['os']);
  });

  it('rounds schedule times to quarters (start down, end up; midnight is 24:00)', () => {
    expect(toGoogleTime(0, 'down')).toEqual({ hour: 0, minute: 'ZERO' });
    expect(toGoogleTime(59, 'down')).toEqual({ hour: 0, minute: 'FORTY_FIVE' });
    expect(toGoogleTime(61, 'up')).toEqual({ hour: 1, minute: 'FIFTEEN' });
    expect(toGoogleTime(1_440, 'up')).toEqual({ hour: 24, minute: 'ZERO' });
  });
});

describe('S8/S9: status and budget rules', () => {
  it('maps our statuses to the channel', () => {
    expect(desiredChannelState(CampaignStatus.Active)).toBe('active');
    for (const status of [
      CampaignStatus.Scheduled,
      CampaignStatus.Paused,
      CampaignStatus.PausedByAdmin,
      CampaignStatus.PausedInsufficientFunds,
      CampaignStatus.PendingReview,
    ])
      expect(desiredChannelState(status)).toBe('paused');
    expect(desiredChannelState(CampaignStatus.Stopped)).toBe('stopped');
    expect(desiredChannelState(CampaignStatus.Completed)).toBe('stopped');
  });

  it('gives the channel the daily budget less the fee, so spend + fee stays inside it', () => {
    expect(channelBudgetPaise(1_15_000, 1_500)).toBe(1_00_000);
    expect(channelBudgetPaise(50_000, 1_500)).toBe(43_478);
    expect(channelBudgetPaise(50_000, 0)).toBe(50_000);
    for (const budget of [20_000, 33_333, 50_000, 1_15_000, 9_99_999]) {
      const spend = channelBudgetPaise(budget, 1_500);
      expect(spend + percentOf(paise(spend), 1_500, 'round')).toBeLessThanOrEqual(budget);
    }
  });
});

// ---------------------------------------------------------------------------------------------
// Switches (S2)
// ---------------------------------------------------------------------------------------------

describe('S2: both switches', () => {
  beforeEach(resetTestDb);

  it('runs with the environment switch on in this project', () => {
    expect(env.SOCIAL_ADS_ENABLED).toBe(true);
    expect(env.SOCIAL_PROVIDER_MODE).toBe('fake');
  });

  it('setting off: advertiser routes 404, jobs do nothing, admins see the set-up only', async () => {
    const admin = await makeAdmin();
    const adv = await makeAdvertiser();
    for (const [method, path] of [
      ['get', '/api/v1/advertiser/social/status'],
      ['post', '/api/v1/advertiser/social/campaigns'],
      ['get', '/api/v1/advertiser/social/stats?from=2026-12-01&to=2026-12-15'],
    ] as const)
      expect((await request(app)[method](path).set(bearer(adv.token)).send({})).status).toBe(404);
    const status = await request(app).get('/api/v1/admin/social/status').set(bearer(admin.token));
    expect(status.body.data).toMatchObject({
      envEnabled: true,
      settingEnabled: false,
      active: false,
      providerMode: 'fake',
      feeBps: 1_500,
    });
    // Admins can connect before switching it on.
    expect(
      (await request(app).get('/api/v1/admin/social/connections').set(bearer(admin.token))).status,
    ).toBe(200);
    expect(await runSocialJob('sync')).toEqual({ skipped: true });
    expect(await runSocialJob('spend')).toEqual({ skipped: true });
    expect(await runSocialJob('tokens')).toEqual({ skipped: true });
  });

  it('setting on: the advertiser sees the channels and the fee', async () => {
    await enableSocial();
    const admin = await makeAdmin();
    await connect('meta', admin);
    const adv = await makeAdvertiser();
    const res = await request(app).get('/api/v1/advertiser/social/status').set(bearer(adv.token));
    expect(res.status).toBe(200);
    expect(res.body.data).toMatchObject({
      active: true,
      channels: [
        { channel: 'meta', connected: true },
        { channel: 'google', connected: false },
      ],
    });
    // A channel that is not connected cannot be used yet.
    const google = await request(app)
      .post('/api/v1/advertiser/social/campaigns')
      .set(bearer(adv.token))
      .send({ channel: 'google', name: 'Search', google: SEARCH });
    expect(google.status).toBe(409);
  });

  it('only admins reach the admin routes', async () => {
    const adv = await makeAdvertiser();
    expect(
      (await request(app).get('/api/v1/admin/social/status').set(bearer(adv.token))).status,
    ).toBe(403);
  });
});

// ---------------------------------------------------------------------------------------------
// Connection (S4, SOC-01)
// ---------------------------------------------------------------------------------------------

describe('S4: admin connection, tokens and health (SOC-01)', () => {
  let admin: Admin;
  beforeEach(async () => {
    await resetTestDb();
    await enableSocial();
    admin = await makeAdmin(true);
  });

  it('connects through the OAuth routes; tokens are encrypted and never returned', async () => {
    const start = await request(app)
      .post('/api/v1/admin/social/connections/meta/start')
      .set(bearer(admin.token));
    expect(start.status).toBe(200);
    const url = new URL(start.body.data.authorizeUrl as string);
    expect(url.pathname).toBe('/admin/social/callback/meta');
    const state = url.searchParams.get('state')!;
    const code = url.searchParams.get('code')!;

    const wrong = await request(app)
      .post('/api/v1/admin/social/connections/meta/callback')
      .set(bearer(admin.token))
      .send({ code, state: 'x'.repeat(32) });
    expect(wrong.status).toBe(400);
    // Another admin cannot finish it: the channel routes are the super admin's (L1).
    const other = await makeAdmin();
    const notYours = await request(app)
      .post('/api/v1/admin/social/connections/meta/callback')
      .set(bearer(other.token))
      .send({ code, state });
    expect(notYours.status).toBe(403);

    const done = await request(app)
      .post('/api/v1/admin/social/connections/meta/callback')
      .set(bearer(admin.token))
      .send({ code, state });
    expect(done.status).toBe(200);
    expect(done.body.data).toMatchObject({
      channel: 'meta',
      status: 'connected',
      managerAccount: { id: 'fake-business-1' },
      scopes: ['ads_management', 'ads_read', 'business_management'],
    });
    expect(JSON.stringify(done.body)).not.toMatch(/fake-meta-access|tokenEnc/i);

    const row = await SocialConnectionModel.findOne({ channel: 'meta' }).lean();
    expect(isEncrypted(row!.accessTokenEnc!)).toBe(true);
    expect(row!.accessTokenEnc).not.toContain('fake-meta-access');
    expect(row!.oauth).toBeUndefined();
    const log = await AuditLogModel.findOne({ action: 'social.connect' }).lean();
    expect(JSON.stringify(log)).not.toContain('fake-meta-access');

    // The state is single use.
    const again = await request(app)
      .post('/api/v1/admin/social/connections/meta/callback')
      .set(bearer(admin.token))
      .send({ code, state });
    expect(again.status).toBe(400);
  });

  it('refreshes tokens that are due and tells admins when a refresh fails', async () => {
    await connect('google', admin);
    await connect('meta', admin);
    const before = await SocialConnectionModel.findOne({ channel: 'google' }).lean();
    expect(before!.refreshTokenEnc).toBeTruthy();
    // Google tokens last an hour: inside the 15-minute window they are renewed.
    const now = new Date(before!.tokenExpiresAt!.getTime() - 10 * 60_000);
    const result = await refreshAllTokens(now);
    expect(result).toEqual({ meta: 'skipped', google: 'refreshed' });
    const after = await SocialConnectionModel.findOne({ channel: 'google' }).lean();
    expect(after!.accessTokenEnc).not.toBe(before!.accessTokenEnc);

    await fake.failNext({ channel: 'meta', operation: 'refreshToken', code: 'auth', times: 1 });
    const metaRow = await SocialConnectionModel.findOne({ channel: 'meta' }).lean();
    const late = new Date(metaRow!.tokenExpiresAt!.getTime() - 86_400_000);
    expect((await refreshAllTokens(late)).meta).toBe('failed');
    const broken = (await listConnections(late)).find((item) => item.channel === 'meta')!;
    expect(broken.status).toBe('error');
    expect(broken.health.lastError).toBe('refreshToken: auth');
    expect(await notifications('admin.social_connection_problem')).toHaveLength(1);
  });

  it('retries rate limits with backoff and shows errors and rate-limit use on the health page', async () => {
    await connect('meta', admin);
    await fake.failNext({
      channel: 'meta',
      operation: 'readCampaigns',
      code: 'rate_limited',
      times: 2,
    });
    const states = await callChannel('meta', 'readCampaigns', (provider, ctx) =>
      provider.readCampaigns(ctx, 'act_none', []),
    );
    expect(states).toEqual([]);
    await fake.failNext({ channel: 'meta', code: 'unavailable', times: 3 });
    await expect(
      callChannel('meta', 'readCampaigns', (provider, ctx) =>
        provider.readCampaigns(ctx, 'act_none', []),
      ),
    ).rejects.toMatchObject({ code: 'unavailable' });

    const health = await request(app).get('/api/v1/admin/social/health').set(bearer(admin.token));
    const meta = (health.body.data as { channel: string }[]).find(
      (item) => item.channel === 'meta',
    );
    expect(meta).toMatchObject({
      status: 'connected',
      health: {
        errorsLast24h: 1,
        lastError: 'readCampaigns: unavailable',
        rateLimit: { usagePercent: 5, hitsLast24h: 2 },
      },
    });
    expect(JSON.stringify(health.body)).not.toMatch(/access-|refresh-/);
  });

  it('disconnects (audited)', async () => {
    await connect('meta', admin);
    const res = await request(app)
      .delete('/api/v1/admin/social/connections/meta')
      .set(bearer(admin.token));
    expect(res.body.data.status).toBe('not_connected');
    const row = await SocialConnectionModel.findOne({ channel: 'meta' }).lean();
    expect(row!.accessTokenEnc).toBeUndefined();
    expect(await auditCount('social.disconnect')).toBe(1);
  });

  it('leaves connect, renew and disconnect to the super admin (L1)', async () => {
    await connect('meta', admin);
    const other = await makeAdmin();
    for (const [method, path] of [
      ['post', '/connections/google/start'],
      ['post', '/connections/meta/refresh'],
      ['delete', '/connections/meta'],
    ] as const) {
      const res = await request(app)
        [method](`/api/v1/admin/social${path}`)
        .set(bearer(other.token));
      expect(res.status, path).toBe(403);
    }
    const res = await request(app)
      .post('/api/v1/admin/social/connections/google/callback')
      .set(bearer(other.token))
      .send({ code: 'c', state: 'x'.repeat(32) });
    expect(res.status).toBe(403);
    // Reading stays open to every admin.
    const list = await request(app)
      .get('/api/v1/admin/social/connections')
      .set(bearer(other.token));
    expect(list.status).toBe(200);
    const row = await SocialConnectionModel.findOne({ channel: 'meta' }).lean();
    expect(row!.status).toBe('connected');
  });

  it('switches social ads only with a reason, kept in the audit log (L1)', async () => {
    const plain = await makeAdmin();
    const all = await request(app).get('/api/v1/admin/settings').set(bearer(admin.token));
    const business = (
      all.body.data as { key: string; version: number; values: Record<string, unknown> }[]
    ).find((group) => group.key === 'business')!;
    const values = { ...business.values, socialAdsEnabled: false };
    const body = { version: business.version, values };

    const noReason = await request(app)
      .put('/api/v1/admin/settings/business')
      .set(bearer(admin.token))
      .send(body);
    expect(noReason.status).toBe(400);
    expect(noReason.body.error.details).toEqual([
      { path: 'note', message: 'Write a reason for switching social ads on or off' },
    ]);

    const notOwner = await request(app)
      .put('/api/v1/admin/settings/business')
      .set(bearer(plain.token))
      .send({ ...body, note: 'Pausing for now' });
    expect(notOwner.status).toBe(403);

    const done = await request(app)
      .put('/api/v1/admin/settings/business')
      .set(bearer(admin.token))
      .send({ ...body, note: 'Pausing for now' });
    expect(done.status).toBe(200);
    expect(done.body.data.values.socialAdsEnabled).toBe(false);
    const log = await AuditLogModel.findOne({ action: 'settings.update' }).lean();
    expect(log?.note).toBe('Pausing for now');
  });
});

// ---------------------------------------------------------------------------------------------
// Campaigns (S5–S8, SOC-01..03)
// ---------------------------------------------------------------------------------------------

describe('S5–S8: social campaigns through the fake channel (SOC-01, SOC-02, SOC-03)', () => {
  let admin: Admin;
  let adv: Advertiser;
  beforeEach(async () => {
    await resetTestDb();
    await enableSocial();
    admin = await makeAdmin();
    await connect('meta', admin);
    await connect('google', admin);
    adv = await makeAdvertiser();
    await fund(adv.id, 50_000_00);
  });

  it('checks the channel fields', async () => {
    const bad = await request(app)
      .post('/api/v1/advertiser/social/campaigns')
      .set(bearer(adv.token))
      .send({ channel: 'meta', name: 'x', meta: { ...META, placements: [] } });
    expect(bad.status).toBe(400);
    const search = await request(app)
      .post('/api/v1/advertiser/social/campaigns')
      .set(bearer(adv.token))
      .send({
        channel: 'google',
        name: 'Search',
        google: { ...SEARCH, keywords: [], headlines: ['a'] },
      });
    expect(search.status).toBe(400);
    const videoMismatch = await request(app)
      .post('/api/v1/advertiser/social/campaigns')
      .set(bearer(adv.token))
      .send({
        channel: 'google',
        name: 'Video',
        format: 'banner',
        google: { campaignType: 'video' },
      });
    expect(videoMismatch.status).toBe(400);
  });

  it('done when: a campaign made in Adspherio appears in the channel, with a child account', async () => {
    const id = await runningMeta(adv, admin);
    const campaign = await loadCampaign(id);
    expect(campaign.status).toBe('active');
    expect(campaign.channel).toBe('meta');
    // S5: one child account, named after the business, INR, Asia/Kolkata.
    const account = await SocialAccountModel.findOne({
      advertiserId: adv.oid,
      channel: 'meta',
    }).lean();
    expect(account).toMatchObject({
      name: 'Sharma Sweets',
      currency: 'INR',
      timeZone: 'Asia/Kolkata',
      externalId: campaign.social!.externalIds!.accountId,
    });
    expect(account!.externalId).toMatch(/^act_fake_\d+$/);
    expect(await auditCount('social.account_create')).toBe(1);

    const onChannel = await fake.fakeCampaign(campaign.social!.externalIds!.campaignId!);
    // Security fixes M7: the channel name carries our reference, so a lost answer can be found.
    expect(onChannel).toMatchObject({
      name: channelNameOf(campaign),
      status: 'active',
      review: { status: 'pending' },
      dailyBudgetMicros: 1_00_000 * MICROS_PER_PAISE,
      placements: ['instagram', 'facebook'],
    });
    expect(onChannel!.creativeIds).toHaveLength(1);
    const spec = onChannel!.spec as {
      meta: { targeting: Record<string, unknown>; primaryText: string };
    };
    expect(spec.meta.primaryText).toBe(META.primaryText);
    expect(spec.meta.targeting).toMatchObject({
      geo_locations: {
        custom_locations: [
          { latitude: 18.52, longitude: 73.8567, radius: 15, distance_unit: 'kilometer' },
        ],
      },
      device_platforms: ['mobile'],
      locales: ['hi'],
      publisher_platforms: ['instagram', 'facebook'],
    });
    expect(campaign.social).toMatchObject({
      feeBps: 1_500,
      channelStatus: 'active',
      channelDailyBudgetPaise: 1_00_000,
      pendingPush: false,
      review: { status: 'pending' },
    });
    expect(await auditCount('social.push', id)).toBe(1);

    // The API shows the social part; external ids stay internal.
    const detail = await request(app)
      .get(`/api/v1/advertiser/social/campaigns/${id}`)
      .set(bearer(adv.token));
    expect(detail.body.data).toMatchObject({
      channel: 'meta',
      social: { launched: true, channelStatus: 'active', feeBps: 1_500, syncPending: false },
    });
    expect(JSON.stringify(detail.body)).not.toContain('externalIds');

    // A second campaign reuses the child account.
    await runningMeta(adv, admin, { name: 'Holi colours' });
    expect(await SocialAccountModel.countDocuments({ advertiserId: adv.oid })).toBe(1);

    // The ad server never serves a social campaign.
    const snapshot = await buildSnapshot();
    expect(snapshot.campaignsById.has(id)).toBe(false);
  });

  it('pushes pause, resume, budget, end date and stop at once (S8)', async () => {
    const id = await runningMeta(adv, admin);
    const external = await externalId(id);
    const action = (name: string) =>
      request(app).post(`/api/v1/advertiser/campaigns/${id}/${name}`).set(bearer(adv.token));

    expect((await action('pause')).status).toBe(200);
    expect((await fake.fakeCampaign(external))!.status).toBe('paused');
    expect((await action('resume')).status).toBe(200);
    expect((await fake.fakeCampaign(external))!.status).toBe('active');

    const end = new Date(Date.now() + 7 * 86_400_000);
    const patch = await request(app)
      .patch(`/api/v1/advertiser/campaigns/${id}`)
      .set(bearer(adv.token))
      .send({
        budget: {
          totalBudgetPaise: TOTAL,
          dailyBudgetPaise: 2_30_000,
          pacing: 'even',
          startAt: (await loadCampaign(id)).schedule.startAt!.toISOString(),
          endAt: end.toISOString(),
        },
      });
    expect(patch.status, JSON.stringify(patch.body)).toBe(200);
    const updated = await fake.fakeCampaign(external);
    expect(updated!.dailyBudgetMicros).toBe(2_00_000 * MICROS_PER_PAISE);
    expect(updated!.endAt).toBe(end.toISOString());

    // Channel fields: audience changes go out; the reviewed ad text is fixed.
    const settings = await request(app)
      .put(`/api/v1/advertiser/social/campaigns/${id}/settings`)
      .set(bearer(adv.token))
      .send({ meta: { ...META, ageMin: 25 } });
    expect(settings.status, JSON.stringify(settings.body)).toBe(200);
    const spec = (await fake.fakeCampaign(external))!.spec as {
      meta: { targeting: { age_min: number } };
    };
    expect(spec.meta.targeting.age_min).toBe(25);
    const text = await request(app)
      .put(`/api/v1/advertiser/social/campaigns/${id}/settings`)
      .set(bearer(adv.token))
      .send({ meta: { ...META, headline: 'Something else' } });
    expect(text.status).toBe(400);

    expect((await action('stop')).status).toBe(200);
    expect((await fake.fakeCampaign(external))!.status).toBe('removed');
    expect((await loadCampaign(id)).social!.channelStatus).toBe('removed');
    expect(await auditCount('social.push', id)).toBeGreaterThanOrEqual(5);
  });

  it('pushes admin holds too, and keeps them when the channel is resumed there (S8)', async () => {
    const id = await runningMeta(adv, admin);
    const external = await externalId(id);
    const hold = await request(app)
      .post(`/api/v1/admin/campaigns/${id}/pause`)
      .set(bearer(admin.token))
      .send({ reason: 'Checking the landing page' });
    expect(hold.status, JSON.stringify(hold.body)).toBe(204);
    expect((await fake.fakeCampaign(external))!.status).toBe('paused');

    await fake.setChannelStatus(external, 'active');
    await syncSocialCampaigns();
    expect((await loadCampaign(id)).status).toBe('paused_by_admin');
    expect((await fake.fakeCampaign(external))!.status).toBe('paused');
    expect(await auditCount('social.sync_conflict', id)).toBe(1);
  });

  it('done when: status changes sync both ways; the channel wins and is audited (S8)', async () => {
    const id = await runningMeta(adv, admin);
    const external = await externalId(id);

    // Review: the first read approves (the fake's rule).
    let result = await syncSocialCampaigns();
    expect(result).toMatchObject({ campaigns: 1, reviews: 1, errors: 0 });
    expect((await loadCampaign(id)).social!.review.status).toBe('approved');

    // Paused on Meta → paused here, audited, the advertiser told.
    await fake.setChannelStatus(external, 'paused');
    result = await syncSocialCampaigns();
    expect(result.changed).toBe(1);
    let campaign = await loadCampaign(id);
    expect(campaign.status).toBe('paused');
    expect(campaign.statusHistory.at(-1)).toMatchObject({
      status: 'paused',
      reason: 'channel_paused',
    });
    expect(await auditCount('social.sync_conflict', id)).toBe(1);
    expect(await notifications('campaigns.social_paused')).toHaveLength(1);

    // Resumed on Meta → never taken over (security fixes H1): paused again on Meta.
    await fake.setChannelStatus(external, 'active');
    await syncSocialCampaigns();
    expect((await loadCampaign(id)).status).toBe('paused');
    expect((await fake.fakeCampaign(external))!.status).toBe('paused');
    // The advertiser resumes it here.
    const resumed = await request(app)
      .post(`/api/v1/advertiser/campaigns/${id}/resume`)
      .set(bearer(adv.token));
    expect(resumed.status, JSON.stringify(resumed.body)).toBe(200);
    expect((await fake.fakeCampaign(external))!.status).toBe('active');

    // Budget lowered on Meta → ours follows (grossed up with the fee).
    const ours = (await loadCampaign(id)).social!.channelDailyBudgetPaise!;
    await fake.setChannelBudget(external, 50_000 * MICROS_PER_PAISE);
    await syncSocialCampaigns();
    campaign = await loadCampaign(id);
    expect(campaign.dailyBudgetPaise).toBe(57_500);
    expect(campaign.social!.channelDailyBudgetPaise).toBe(50_000);
    expect(ours).toBeGreaterThan(50_000);
    // Raised on Meta → ours is pushed back (M2).
    await fake.setChannelBudget(external, 5_00_000 * MICROS_PER_PAISE);
    await syncSocialCampaigns();
    campaign = await loadCampaign(id);
    expect(campaign.dailyBudgetPaise).toBe(57_500);
    expect((await fake.fakeCampaign(external))!.dailyBudgetMicros).toBe(50_000 * MICROS_PER_PAISE);

    // Rejected by Meta's review → stored and the advertiser told.
    await fake.review(external, 'rejected', 'Misleading claims');
    await syncSocialCampaigns();
    campaign = await loadCampaign(id);
    expect(campaign.social!.review).toMatchObject({
      status: 'rejected',
      reason: 'Misleading claims',
    });
    const rejected = await notifications('campaigns.social_review_rejected');
    expect(rejected).toHaveLength(1);
    expect(rejected[0]!.body).toBe('Misleading claims');

    // Removed on Meta → stopped here.
    await fake.setChannelStatus(external, 'removed');
    await syncSocialCampaigns();
    expect((await loadCampaign(id)).status).toBe('stopped');
    expect((await syncSocialCampaigns()).campaigns).toBe(0);
  });

  it('keeps a failed push and sends it with the next sync', async () => {
    const id = await runningMeta(adv, admin);
    const external = await externalId(id);
    await fake.failNext({ channel: 'meta', operation: 'setStatus', code: 'unavailable', times: 3 });
    const paused = await request(app)
      .post(`/api/v1/advertiser/campaigns/${id}/pause`)
      .set(bearer(adv.token));
    expect(paused.status).toBe(200);
    let campaign = await loadCampaign(id);
    expect(campaign.status).toBe('paused');
    expect(campaign.social).toMatchObject({ pendingPush: true });
    expect(campaign.social!.lastPushError).toContain('unavailable');
    expect((await fake.fakeCampaign(external))!.status).toBe('active');
    expect(await auditCount('social.push_failed', id)).toBe(1);

    const result = await syncSocialCampaigns();
    expect(result.pushes).toEqual({ retried: 1, failed: 0 });
    campaign = await loadCampaign(id);
    expect(campaign.social!.pendingPush).toBe(false);
    expect(campaign.status).toBe('paused');
    expect((await fake.fakeCampaign(external))!.status).toBe('paused');
  });

  it('a launch that fails is tried again by the sync', async () => {
    await fake.failNext({
      channel: 'meta',
      operation: 'createCampaign',
      code: 'invalid',
      times: 1,
    });
    const id = await runningMeta(adv, admin);
    let campaign = await loadCampaign(id);
    expect(campaign.status).toBe('active');
    expect(campaign.social!.externalIds?.campaignId).toBeUndefined();
    expect(campaign.social!.pendingPush).toBe(true);
    await syncSocialCampaigns();
    campaign = await loadCampaign(id);
    expect(campaign.social!.externalIds!.campaignId).toBeTruthy();
    expect((await fake.fakeCampaign(campaign.social!.externalIds!.campaignId!))!.status).toBe(
      'active',
    );
  });

  it('Google search: our review of the text ad, then the campaign on Google (SOC-03)', async () => {
    const id = await draft(adv, { channel: 'google', name: 'Search Diwali', google: SEARCH });
    const submit = await request(app)
      .post(`/api/v1/advertiser/campaigns/${id}/submit`)
      .set(bearer(adv.token));
    expect(submit.status, JSON.stringify(submit.body)).toBe(200);
    expect(submit.body.data.status).toBe('pending_review');

    const reject = await request(app)
      .post(`/api/v1/admin/social/campaigns/${id}/review`)
      .set(bearer(admin.token))
      .send({ decision: 'reject', reason: 'The offer is not on the page' });
    expect(reject.body.data.status).toBe('rejected');
    expect(await notifications('campaigns.ad_rejected')).toHaveLength(1);
    // Fixing the text sends it back to review.
    const fixed = await request(app)
      .put(`/api/v1/advertiser/social/campaigns/${id}/settings`)
      .set(bearer(adv.token))
      .send({ google: { ...SEARCH, headlines: [...SEARCH.headlines, '40% off'] } });
    expect(fixed.body.data.status).toBe('pending_review');

    const approve = await request(app)
      .post(`/api/v1/admin/social/campaigns/${id}/review`)
      .set(bearer(admin.token))
      .send({ decision: 'approve' });
    expect(approve.body.data.status).toBe('active');
    const campaign = await loadCampaign(id);
    const onChannel = await fake.fakeCampaign(campaign.social!.externalIds!.campaignId!);
    expect(onChannel).toMatchObject({ status: 'active', placements: ['google'] });
    const spec = onChannel!.spec as {
      google: {
        keywords: unknown[];
        headlines: string[];
        criteria: { type: string }[];
        finalUrl: string;
      };
    };
    expect(spec.google.keywords).toEqual(SEARCH.keywords);
    expect(spec.google.headlines).toHaveLength(4);
    expect(spec.google.finalUrl).toBe(SEARCH.finalUrl);
    expect(spec.google.criteria.map((item) => item.type)).toEqual([
      'PROXIMITY',
      'LANGUAGE',
      'DEVICE',
    ]);
    const account = await SocialAccountModel.findOne({
      advertiserId: adv.oid,
      channel: 'google',
    }).lean();
    expect(account!.externalId).toMatch(/^\d{10}$/);
    expect(await auditCount('campaign.text_approve', id)).toBe(1);
  });

  it('keywords changed after approval wait for our review; the channel keeps the approved ones (L4)', async () => {
    const id = await draft(adv, { channel: 'google', name: 'Search Diwali', google: SEARCH });
    await request(app).post(`/api/v1/advertiser/campaigns/${id}/submit`).set(bearer(adv.token));
    await request(app)
      .post(`/api/v1/admin/social/campaigns/${id}/review`)
      .set(bearer(admin.token))
      .send({ decision: 'approve' });
    const external = (await loadCampaign(id)).social!.externalIds!.campaignId!;
    const keywordsOnChannel = async () =>
      ((await fake.fakeCampaign(external))!.spec as { google: { keywords: unknown[] } }).google
        .keywords;
    expect(await keywordsOnChannel()).toEqual(SEARCH.keywords);

    const changed = [{ text: 'kaju katli online', matchType: 'exact' }];
    const edit = await request(app)
      .put(`/api/v1/advertiser/social/campaigns/${id}/settings`)
      .set(bearer(adv.token))
      .send({ google: { ...SEARCH, keywords: changed } });
    expect(edit.status, JSON.stringify(edit.body)).toBe(200);
    expect(edit.body.data.status).toBe('active');
    expect(edit.body.data.social).toMatchObject({
      textReviewPending: true,
      approvedKeywords: SEARCH.keywords,
    });
    expect(await keywordsOnChannel()).toEqual(SEARCH.keywords);
    expect(await notifications('admin.ad_review_needed')).not.toHaveLength(0);

    // Rejected: the approved keywords come back and the advertiser is told.
    const reject = await request(app)
      .post(`/api/v1/admin/social/campaigns/${id}/review`)
      .set(bearer(admin.token))
      .send({ decision: 'reject', reason: 'Another brand’s name' });
    expect(reject.status, JSON.stringify(reject.body)).toBe(200);
    expect(reject.body.data.status).toBe('active');
    expect(reject.body.data.social.textReviewPending).toBe(false);
    expect(reject.body.data.social.google.keywords).toEqual(SEARCH.keywords);
    expect(await auditCount('campaign.keywords_reject', id)).toBe(1);

    // Changed again and approved: now the channel gets them.
    await request(app)
      .put(`/api/v1/advertiser/social/campaigns/${id}/settings`)
      .set(bearer(adv.token))
      .send({ google: { ...SEARCH, keywords: changed } });
    const approve = await request(app)
      .post(`/api/v1/admin/social/campaigns/${id}/review`)
      .set(bearer(admin.token))
      .send({ decision: 'approve' });
    expect(approve.status, JSON.stringify(approve.body)).toBe(200);
    expect(approve.body.data.social.textReviewPending).toBe(false);
    expect(await keywordsOnChannel()).toEqual(changed);
    expect(await auditCount('campaign.keywords_approve', id)).toBe(1);

    // Nothing waits: another review is refused.
    const again = await request(app)
      .post(`/api/v1/admin/social/campaigns/${id}/review`)
      .set(bearer(admin.token))
      .send({ decision: 'approve' });
    expect(again.status).toBe(409);

    // Changed back to the approved keywords: nothing waits.
    await request(app)
      .put(`/api/v1/advertiser/social/campaigns/${id}/settings`)
      .set(bearer(adv.token))
      .send({ google: { ...SEARCH, keywords: SEARCH.keywords } });
    const back = await request(app)
      .put(`/api/v1/advertiser/social/campaigns/${id}/settings`)
      .set(bearer(adv.token))
      .send({ google: { ...SEARCH, keywords: changed } });
    expect(back.body.data.social.textReviewPending).toBe(false);
  });

  it('duplicates a social campaign with its channel fields only', async () => {
    const id = await runningMeta(adv, admin);
    const copy = await request(app)
      .post(`/api/v1/advertiser/campaigns/${id}/duplicate`)
      .set(bearer(adv.token));
    expect(copy.status).toBe(201);
    const row = await loadCampaign(copy.body.data.id as string);
    expect(row.channel).toBe('meta');
    expect(row.status).toBe('draft');
    expect(row.social!.meta!.headline).toBe(META.headline);
    expect(row.social!.externalIds).toBeUndefined();
    expect(row.social!.channelStatus).toBe('not_launched');
  });

  it('while the setting is off, pauses still reach the channel and spend is still pulled (S2, H2)', async () => {
    const id = await runningMeta(adv, admin);
    const external = await externalId(id);
    await enableSocial({ socialAdsEnabled: false });
    const res = await request(app)
      .post(`/api/v1/advertiser/campaigns/${id}/pause`)
      .set(bearer(adv.token));
    expect(res.status).toBe(200);
    // Security fixes H2: a launched campaign is never left spending while the feature is off.
    expect((await fake.fakeCampaign(external))!.status).toBe('paused');
    expect((await loadCampaign(id)).social!.pendingPush).toBe(false);
    // The sync stays off (nothing is resumed or changed), but spend is still pulled and charged.
    expect(await runSocialJob('sync')).toEqual({ skipped: true });
    expect(await runSocialJob('spend')).not.toEqual({ skipped: true });
    await enableSocial();
    await runSocialJob('sync');
    expect((await fake.fakeCampaign(external))!.status).toBe('paused');
    expect((await loadCampaign(id)).status).toBe('paused');
  });
});

// ---------------------------------------------------------------------------------------------
// Wallet (S9, SOC-04)
// ---------------------------------------------------------------------------------------------

describe('S9: one wallet, spend + fee, low-wallet pause (SOC-04)', () => {
  let admin: Admin;
  let adv: Advertiser;
  beforeEach(async () => {
    await resetTestDb();
    await enableSocial();
    admin = await makeAdmin();
    await connect('meta', admin);
    adv = await makeAdvertiser();
  });

  const debits = async (type: LedgerEntryType) =>
    -(await LedgerEntryModel.find({ advertiserId: adv.oid, type }).lean()).reduce(
      (sum, row) => sum + row.amountPaise,
      0,
    );
  const expectConsistent = async () => {
    const wallet = await WalletModel.findOne({ advertiserId: adv.oid }).lean();
    expect({
      paidPaise: wallet!.paidPaise,
      promoPaise: wallet!.promoPaise,
      heldPaise: wallet!.heldPaise,
    }).toEqual(await ledgerSums(adv.oid));
  };

  it('done when: spend is charged to the wallet with the fee, once per hour, and reconciles', async () => {
    await fund(adv.id, 10_000_00);
    const id = await runningMeta(adv, admin);
    await syncSocialCampaigns(); // the channel approves the ad
    const now = new Date();
    const today = istDayKey(now);
    await fake.accrue({ at: now, hours: 5 });

    // One hour of a ₹1,000 channel budget = ₹41.66; five hours = ₹208.30; fee 15% = ₹31.25.
    const pulled = await pullSocialSpend(now);
    expect(pulled).toMatchObject({ campaigns: 1, chargedPaise: 20_830 + 3_125, errors: 0 });
    expect(await debits(LedgerEntryType.ChannelSpendDebit)).toBe(20_830);
    expect(await debits(LedgerEntryType.ServiceFeeDebit)).toBe(3_125);
    expect((await loadCampaign(id)).spentPaise).toBe(23_955);
    const wallet = await WalletModel.findOne({ advertiserId: adv.oid }).lean();
    expect(wallet!.paidPaise).toBe(10_000_00 - 23_955);
    await expectConsistent();

    // Stats per placement channel (60/40 Instagram/Facebook), with the fee.
    const rows = await SocialStatsDailyModel.find({ campaignId: id }).sort({ placement: 1 }).lean();
    expect(rows.map((row) => [row.date, row.placement, row.spendMicros])).toEqual([
      [today, 'facebook', 83_320_000],
      [today, 'instagram', 124_980_000],
    ]);
    expect(rows[1]!.feeMicros).toBe(18_747_000);

    // Same hour again: nothing twice, even with more spend on the channel.
    await fake.accrue({ at: now, hours: 1 });
    expect((await pullSocialSpend(now)).chargedPaise).toBe(0);
    expect(await debits(LedgerEntryType.ChannelSpendDebit)).toBe(20_830);
    // The next hour charges the difference.
    const later = new Date(now.getTime() + 3_600_000);
    if (istDayKey(later) === today) {
      const next = await pullSocialSpend(later);
      expect(next.chargedPaise).toBe(4_166 + percentOf(paise(24_996), 1_500, 'round') - 3_125);
      expect(await debits(LedgerEntryType.ChannelSpendDebit)).toBe(24_996);
    }
    expect(await auditCount('social.spend_charge', id)).toBeGreaterThanOrEqual(1);
    await expectConsistent();

    // S10: our pulled spend = the channel's bill = what wallets paid.
    const reconciled = await reconcileDay(now);
    const social = reconciled.checks.filter((check) => check.name.startsWith('social_'));
    expect(social.map((check) => [check.name, check.ok])).toEqual([
      ['social_meta_pulled_vs_channel', true],
      ['social_meta_charged_vs_pulled', true],
    ]);
    expect(reconciled.ok).toBe(true);

    // A ₹5 difference on the channel's bill goes to the finance report and the admins.
    const account = (await loadCampaign(id)).social!.externalIds!.accountId!;
    await fake.adjustAccountSpend('meta', account, today, 500 * MICROS_PER_PAISE);
    const mismatch = await reconcileDay(now);
    expect(mismatch.ok).toBe(false);
    expect(
      mismatch.checks.find((check) => check.name === 'social_meta_pulled_vs_channel'),
    ).toMatchObject({
      ok: false,
      unit: 'paise',
      tolerance: 100,
    });
    expect((await ReconciliationModel.findOne({ date: today }).lean())!.ok).toBe(false);
    expect(await notifications('admin.reconciliation_mismatch')).toHaveLength(1);
    const finance = await request(app)
      .get(`/api/v1/admin/finance/reconciliations?from=${today}&to=${today}`)
      .set(bearer(admin.token));
    expect(JSON.stringify(finance.body.data)).toContain('social_meta_pulled_vs_channel');
  });

  it('does not launch active without the daily budget in the wallet; a top-up resumes it', async () => {
    await fund(adv.id, 50_000); // ₹500 < ₹1,150
    const id = await runningMeta(adv, admin);
    const campaign = await loadCampaign(id);
    expect(campaign.status).toBe('paused_insufficient_funds');
    expect((await fake.fakeCampaign(campaign.social!.externalIds!.campaignId!))!.status).toBe(
      'paused',
    );
    const told = await notifications('campaigns.social_paused');
    expect(told).toHaveLength(1);
    expect(told[0]!.link).toBe('/advertiser/wallet');

    await fund(adv.id, 1_00_000);
    expect(await resumeSocialAfterTopup(adv.id)).toBe(1);
    expect((await loadCampaign(id)).status).toBe('active');
    expect((await fake.fakeCampaign(campaign.social!.externalIds!.campaignId!))!.status).toBe(
      'active',
    );
  });

  it('pauses social campaigns through the channel when the wallet runs low (S9)', async () => {
    await fund(adv.id, 1_20_000); // covers one day of ₹1,150
    const id = await runningMeta(adv, admin);
    await syncSocialCampaigns();
    const external = await externalId(id);
    // Another debit leaves less than today's remaining reservation.
    await postLedgerEntries(adv.id, [
      {
        type: LedgerEntryType.AdjustmentDebit,
        bucket: 'paid',
        amountPaise: -50_000,
        idempotencyKey: `debit:${randomUUID()}`,
        description: 'Correction',
      },
    ]);
    expect(await checkSocialWallet(adv.id)).toBe(1);
    expect((await loadCampaign(id)).status).toBe('paused_insufficient_funds');
    expect((await fake.fakeCampaign(external))!.status).toBe('paused');
    expect(await resumeSocialAfterTopup(adv.id)).toBe(0); // still not covered
    await fund(adv.id, 1_00_000);
    expect(await resumeSocialAfterTopup(adv.id)).toBe(1);
    expect((await fake.fakeCampaign(external))!.status).toBe('active');
  });

  it('charges what the wallet can, pauses, and charges the rest after a top-up', async () => {
    await fund(adv.id, 1_15_000);
    const id = await runningMeta(adv, admin);
    await syncSocialCampaigns();
    // Spend elsewhere empties most of the wallet, then a full day accrues on the channel.
    await postLedgerEntries(adv.id, [
      {
        type: LedgerEntryType.AdjustmentDebit,
        bucket: 'paid',
        amountPaise: -1_00_000,
        idempotencyKey: `debit:${randomUUID()}`,
        description: 'Correction',
      },
    ]);
    const now = new Date();
    await fake.accrue({ at: now, hours: 24 });
    const first = await pullSocialSpend(now);
    expect(first.chargedPaise).toBe(15_000);
    expect(first.paused).toBe(1);
    expect((await WalletModel.findOne({ advertiserId: adv.oid }).lean())!.paidPaise).toBe(0);
    await fund(adv.id, 5_00_000);
    const later = new Date(now.getTime() + 3_600_000);
    const second = await pullSocialSpend(later);
    // The rest of the day: ₹999.84 spend + ₹149.98 fee, less the ₹150 paid before.
    const spend = 99_984;
    const fee = percentOf(paise(spend), 1_500, 'round');
    if (istDayKey(later) === istDayKey(now)) expect(second.chargedPaise).toBe(spend + fee - 15_000);
    expect((await loadCampaign(id)).spentPaise).toBe(first.chargedPaise + second.chargedPaise);
    await expectConsistent();
  });

  it('completes and stops the campaign on the channel when the total budget is used', async () => {
    await fund(adv.id, 50_000_00);
    const id = await runningMeta(adv, admin);
    await syncSocialCampaigns();
    await CampaignModel.updateOne(
      { _id: id },
      { $set: { totalBudgetPaise: 1_15_000, spentPaise: 1_00_000 } },
    );
    const now = new Date();
    await fake.accrue({ at: now, hours: 10 });
    await pullSocialSpend(now);
    const campaign = await loadCampaign(id);
    expect(campaign.status).toBe('completed');
    expect((await fake.fakeCampaign(campaign.social!.externalIds!.campaignId!))!.status).toBe(
      'removed',
    );
    expect(await notifications('campaigns.budget_finished')).toHaveLength(1);
  });
});

// ---------------------------------------------------------------------------------------------
// Reports (S11, SOC-05)
// ---------------------------------------------------------------------------------------------

describe('S11: "All channels" report and channel cards (SOC-05)', () => {
  let admin: Admin;
  let adv: Advertiser;
  const today = istDayKey(new Date());

  async function adspherioStats(advertiserId: Types.ObjectId) {
    await StatsDailyModel.create({
      date: today,
      advertiserId,
      campaignId: new Types.ObjectId(),
      adId: new Types.ObjectId(),
      publisherId: new Types.ObjectId(),
      siteId: new Types.ObjectId(),
      adUnitId: new Types.ObjectId(),
      countryCode: 'IN',
      stateCode: 'MH',
      cityCode: 'gn-1259229',
      device: 'mobile',
      os: 'android',
      impressions: 10_000,
      viewableImpressions: 8_000,
      clicks: 120,
      conversions: 4,
      spendMicros: 3_000 * MICROS_PER_PAISE,
      publisherRevenueMicros: 2_100 * MICROS_PER_PAISE,
    });
  }

  beforeEach(async () => {
    await resetTestDb();
    clearReportCache();
    await enableSocial();
    admin = await makeAdmin();
    await connect('meta', admin);
    await connect('google', admin);
    adv = await makeAdvertiser();
    await fund(adv.id, 50_000_00);
    await runningMeta(adv, admin);
    const search = await draft(adv, { channel: 'google', name: 'Search Diwali', google: SEARCH });
    await request(app).post(`/api/v1/advertiser/campaigns/${search}/submit`).set(bearer(adv.token));
    await request(app)
      .post(`/api/v1/admin/social/campaigns/${search}/review`)
      .set(bearer(admin.token))
      .send({ decision: 'approve' });
    await syncSocialCampaigns();
    const now = new Date();
    await fake.accrue({ at: now, hours: 3 });
    await pullSocialSpend(now);
    await adspherioStats(adv.oid);
    // Someone else's numbers never show up.
    await adspherioStats(new Types.ObjectId());
  });

  it('done when: the combined totals equal the sum of the channels', async () => {
    const report = await runReport(
      { from: today, to: today, groupBy: 'channel', page: 1, limit: 50 } as never,
      { role: 'advertiser', userId: adv.id },
    );
    const keys = report.rows.map((row) => row.key).sort();
    expect(keys).toEqual(['facebook', 'google', 'instagram', 'unknown']);
    const sum = (field: 'impressions' | 'clicks' | 'spendPaise' | 'conversions') =>
      report.rows.reduce((total, row) => total + (row[field] ?? 0), 0);
    for (const field of ['impressions', 'clicks', 'spendPaise', 'conversions'] as const)
      expect(report.totals[field]).toBeCloseTo(sum(field), 6);

    // Adspherio's own report + the social stats = "All channels".
    const own = await runReport(
      { from: today, to: today, groupBy: 'date', page: 1, limit: 50 } as never,
      { role: 'advertiser', userId: adv.id },
    );
    const socialRows = await SocialStatsDailyModel.find({ advertiserId: adv.oid }).lean();
    const socialSpendMicros = socialRows.reduce(
      (total, row) => total + row.spendMicros + row.feeMicros,
      0,
    );
    expect(report.totals.spendPaise).toBeCloseTo(
      own.totals.spendPaise + socialSpendMicros / MICROS_PER_PAISE,
      6,
    );
    expect(report.totals.impressions).toBe(
      own.totals.impressions + socialRows.reduce((total, row) => total + row.impressions, 0),
    );
    expect(report.rows.find((row) => row.key === 'instagram')!.label).toBe('Instagram');

    // The cards: same numbers, and the total is the sum of the cards.
    const cards = await channelStats(adv.id, today, today);
    expect(cards.channels.map((card) => card.channel)).toEqual([
      'adspherio',
      'instagram',
      'facebook',
      'google',
    ]);
    // Cards show whole paise per channel (security fixes L5): at most a paisa per channel apart.
    expect(Math.abs(cards.total.spendPaise - report.totals.spendPaise)).toBeLessThanOrEqual(
      cards.channels.length,
    );
    expect(cards.total.impressions).toBe(report.totals.impressions);
    expect(cards.total.clicks).toBe(cards.channels.reduce((total, card) => total + card.clicks, 0));
    // The wallet paid exactly the social spend + fees in the report (whole paise).
    const charged = -(
      await LedgerEntryModel.find({
        advertiserId: adv.oid,
        type: trusted({ $in: ['channel_spend_debit', 'service_fee_debit'] }),
      }).lean()
    ).reduce((total, row) => total + row.amountPaise, 0);
    expect(Math.abs(charged - socialSpendMicros / MICROS_PER_PAISE)).toBeLessThanOrEqual(
      socialRows.length,
    );

    const route = await request(app)
      .get(`/api/v1/advertiser/social/stats?from=${today}&to=${today}`)
      .set(bearer(adv.token));
    expect(route.body.data.total.impressions).toBe(cards.total.impressions);
  });

  it('admins see the fee as platform revenue; publishers never see social rows', async () => {
    const report = await runReport(
      { from: today, to: today, groupBy: 'channel', page: 1, limit: 50 } as never,
      { role: 'admin', userId: admin.id },
    );
    const instagram = report.rows.find((row) => row.key === 'instagram')!;
    const rows = await SocialStatsDailyModel.find({ placement: 'instagram' }).lean();
    expect(instagram.platformRevenuePaise).toBeCloseTo(
      rows.reduce((total, row) => total + row.feeMicros, 0) / MICROS_PER_PAISE,
      6,
    );
    const publisher = await runReport(
      { from: today, to: today, groupBy: 'channel', page: 1, limit: 50 } as never,
      { role: 'publisher', userId: new mongoose.Types.ObjectId().toString() },
    );
    expect(
      publisher.rows.some((row) => ['instagram', 'facebook', 'google'].includes(row.key)),
    ).toBe(false);
  });

  it('moves a campaign by hand without a push when it came from the channel', async () => {
    const campaign = await CampaignModel.findOne({ channel: 'meta' }).lean();
    const external = campaign!.social!.externalIds!.campaignId!;
    await moveCampaign(campaign!, CampaignStatus.Paused, baseCtx, { fromChannel: true });
    expect((await fake.fakeCampaign(external))!.status).toBe('active');
  });
});

// ---------------------------------------------------------------------------------------------
// Security review of M15 (2026-12-17): the reviewer's probes P1–P5 as regression tests
// ---------------------------------------------------------------------------------------------

describe('security fixes: the channel never undoes, inflates or escapes our wallet', () => {
  let admin: Admin;
  let adv: Advertiser;
  beforeEach(async () => {
    await resetTestDb();
    await enableSocial();
    admin = await makeAdmin();
    await connect('meta', admin);
    adv = await makeAdvertiser();
    await fund(adv.id, 10_000_00);
  });

  const spendDebits = async () =>
    -(
      await LedgerEntryModel.find({
        advertiserId: adv.oid,
        type: LedgerEntryType.ChannelSpendDebit,
      }).lean()
    ).reduce((sum, row) => sum + row.amountPaise, 0);

  it('P1 (H1): a pause that could not reach the channel is not undone by the sync', async () => {
    const id = await runningMeta(adv, admin);
    await syncSocialCampaigns();
    const external = await externalId(id);
    await fake.failNext({ operation: 'setStatus', code: 'unavailable', times: 6 });
    const res = await request(app)
      .post(`/api/v1/advertiser/campaigns/${id}/pause`)
      .set(bearer(adv.token));
    expect(res.status).toBe(200);
    expect((await fake.fakeCampaign(external))!.status).toBe('active');
    await syncSocialCampaigns();
    // Still paused here, never "resumed by the channel".
    expect((await loadCampaign(id)).status).toBe('paused');
    // Once the channel answers again, the pause reaches it.
    await syncSocialCampaigns();
    await syncSocialCampaigns();
    expect((await loadCampaign(id)).status).toBe('paused');
    expect((await fake.fakeCampaign(external))!.status).toBe('paused');
  });

  it('P2 (M2): a budget raised on the channel does not raise ours', async () => {
    const id = await runningMeta(adv, admin);
    await syncSocialCampaigns();
    const before = (await loadCampaign(id)).dailyBudgetPaise;
    await fake.setChannelBudget(await externalId(id), 5_00_000_00 * MICROS_PER_PAISE);
    await syncSocialCampaigns();
    expect((await loadCampaign(id)).dailyBudgetPaise).toBe(before);
  });

  it('P3 (M2): a zero or missing budget from the channel is a read error, not a change', async () => {
    const id = await runningMeta(adv, admin);
    await syncSocialCampaigns();
    const before = (await loadCampaign(id)).dailyBudgetPaise;
    await fake.setChannelBudget(await externalId(id), 0);
    await syncSocialCampaigns();
    expect((await loadCampaign(id)).dailyBudgetPaise).toBe(before);
  });

  it('P4 (M1): two pulls running at once, either side of an hour, charge the day once', async () => {
    await runningMeta(adv, admin);
    await syncSocialCampaigns();
    const now = new Date();
    const later = new Date(now.getTime() + 3_600_000);
    if (istDayKey(later) !== istDayKey(now)) return; // the hour crosses midnight IST
    await fake.accrue({ at: now, hours: 5 });
    await Promise.all([pullSocialSpend(now), pullSocialSpend(later)]);
    // Five hours of a ₹1,000 channel budget: ₹208.30, charged once.
    expect(await spendDebits()).toBe(20_830);
  });

  it('M6: an admin takedown of an ad stops the campaign on the channel; one ad cannot be paused alone', async () => {
    const id = await runningMeta(adv, admin);
    await syncSocialCampaigns();
    const external = await externalId(id);
    const ad = (await AdModel.findOne({ campaignId: id }).lean())!;
    // The advertiser cannot pause one ad of a running social campaign: it would keep running there.
    const own = await request(app)
      .post(`/api/v1/advertiser/ads/${ad._id.toString()}/pause`)
      .set(bearer(adv.token));
    expect(own.status).toBe(409);
    // An admin takedown holds the whole campaign, here and on Meta.
    const held = await request(app)
      .post(`/api/v1/admin/ads/${ad._id.toString()}/pause`)
      .set(bearer(admin.token))
      .send({ reason: 'Misleading health claim in the image' });
    expect(held.status, JSON.stringify(held.body)).toBeLessThan(300);
    expect((await loadCampaign(id)).status).toBe('paused_by_admin');
    expect((await fake.fakeCampaign(external))!.status).toBe('paused');
  });

  it('P5 (H2): with the setting off, spend already made is still pulled and charged', async () => {
    const id = await runningMeta(adv, admin);
    await syncSocialCampaigns();
    await fake.accrue({ at: new Date(), hours: 5 });
    await enableSocial({ socialAdsEnabled: false });
    const result = (await runSocialJob('spend')) as { chargedPaise?: number; skipped?: boolean };
    expect(result.skipped).toBeUndefined();
    expect(await spendDebits()).toBe(20_830);
    expect((await loadCampaign(id)).spentPaise).toBeGreaterThan(0);
  });
});
