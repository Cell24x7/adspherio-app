/**
 * The ad server for apps (APP-03, SDK-01; plan 15 Batch 1 step 10): signed SDK calls through a
 * fake SDK client, the order of checks (R5), emulator, install limits and churn, interstitials,
 * device location and jumps, channels, the app event rules (R15, R16) and the end-to-end "done
 * when": init → request → rendered → viewable → click → billed, for CPM banner, CPC native (per
 * card) and CPV video. Also the contract vectors and the channel breakdown of reports. Needs Redis
 * (its own database: the file empties it between tests).
 */
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import {
  AccountStatus,
  Role,
  sdkAdResponseSchema,
  sdkInitResponseSchema,
  type SdkAdResponse,
} from '@adspherio/shared';
import mongoose from 'mongoose';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { env } from '@/config/env';
import { Migrator } from '@/db/migrator';
import type { EventsJobData } from '@/jobs/queues';
import { encryptField } from '@/lib/crypto';
import { closeRedis, getRedis } from '@/lib/redis';
import { MIGRATIONS } from '@/migrations';
import { PublisherProfileModel } from '@/modules/accounts/publisherProfile.model';
import { AdModel } from '@/modules/ads/ad.model';
import { startSession } from '@/modules/auth/auth.service';
import { CampaignModel } from '@/modules/campaigns/campaign.model';
import { toCampaignInfo } from '@/modules/campaigns/campaign.service';
import { EventModel } from '@/modules/events/event.model';
import { chargeMicros, processEvents } from '@/modules/events/event.processor';
import { BlocklistModel } from '@/modules/fraud/blocklist.model';
import { GeoPincodeModel } from '@/modules/geo/geoPincode.model';
import { resetPincodeIndexForTests } from '@/modules/geo/nearestPincode';
import { clearReportCache, runReport } from '@/modules/reports/reports.service';
import { decideApp, type AppDecision } from '@/modules/serving/appDecide';
import { checkSdkSignature, signSdkRequest } from '@/modules/serving/appSignature';
import { decide } from '@/modules/serving/decide';
import { refreshSnapshot, resetSnapshotForTests } from '@/modules/serving/snapshot';
import { verifyAdToken, type AdTokenPayload } from '@/modules/serving/token';
import { decideVast } from '@/modules/serving/vast';
import { getSettingsGroup, updateSettings } from '@/modules/settings/settings.service';
import { AdUnitModel } from '@/modules/sites/adUnit.model';
import { SiteModel } from '@/modules/sites/site.model';
import { runRollup } from '@/modules/stats/rollup.service';
import { RollupStateModel } from '@/modules/stats/rollupState.model';
import { appPersonKey } from '@/modules/targeting/frequencyCap';
import { parseDevice } from '@/modules/targeting/device';
import { WalletModel } from '@/modules/wallet/wallet.model';

import { FakeSdk, sdkSignature } from './helpers/fakeSdk';
import { DESKTOP_UA } from './helpers/serving';
import { isReachable, warnSkipped } from './helpers/services';
import {
  createUser,
  queuedEvents,
  resetTestDb,
  startTestDb,
  stopTestDb,
  testApp,
} from './helpers/testApp';

vi.mock('@/jobs/queues', async (importOriginal) =>
  (await import('./helpers/emailQueueMock')).mockEmailQueue(await importOriginal()),
);

const redisUp = await isReachable(env.REDIS_URL, 6379);
if (!redisUp) warnSkipped('Redis', env.REDIS_URL);

const app = testApp();
// The fake SDK sends the phone's IP in X-Forwarded-For, as Cloudflare and Render do.
app.set('trust proxy', 1);
const systemCtx = { actorRole: 'system' as const, ip: '127.0.0.1', ipHash: 'x', userAgent: 'test' };
const bearer = (token: string) => ({ Authorization: `Bearer ${token}` });
const KEY = 'app-key-for-tests-only-aaaaaaaaaaaaaaaaaaaa'; // gitleaks:allow -- fake test key
const NEW_KEY = 'app-key-for-tests-only-bbbbbbbbbbbbbbbbbbbb'; // gitleaks:allow -- fake test key
const WRONG_KEY = 'app-key-for-tests-only-cccccccccccccccccccc'; // gitleaks:allow -- fake test key
const BUNDLE = 'com.example.game';
const IP = '49.36.10.20';
const shortId = () => randomUUID().replace(/-/g, '').slice(0, 12);

beforeAll(startTestDb, 120_000);
afterAll(async () => {
  if (redisUp) await closeRedis();
  await stopTestDb();
});
beforeEach(async () => {
  await resetTestDb();
  resetSnapshotForTests();
  resetPincodeIndexForTests();
  clearReportCache();
  queuedEvents.length = 0;
  if (redisUp) await getRedis().flushdb();
  await new Migrator(mongoose.connection.db!, mongoose.connection.getClient(), MIGRATIONS).up();
  await setGroup('business', { appsEnabled: true });
});

async function setGroup(group: 'business' | 'fraud', values: Record<string, unknown>) {
  const current = await getSettingsGroup(group);
  await updateSettings(
    group,
    { version: current.version, values: { ...current.values, ...values } },
    systemCtx,
  );
  await refreshSnapshot();
}

// ---------------------------------------------------------------------------------------------
// Set-up
// ---------------------------------------------------------------------------------------------

/** An active publisher with an approved Android app (one unit of each kind) and a website. */
async function publisherWithApp(
  input: { shareLocation?: boolean; status?: 'approved' | 'pending_approval' } = {},
) {
  const publisher = await createUser({ role: Role.Publisher, status: AccountStatus.Active });
  await PublisherProfileModel.create({
    userId: publisher._id,
    publisherType: 'business',
    displayName: 'Example Games',
    phone: '+919876543211',
    address: { line1: '1 MG Road', city: 'Bengaluru', stateCode: 'KA', pincode: '560001' },
    sellerId: shortId(),
  });
  const status = input.status ?? 'approved';
  const site = await SiteModel.create({
    publisherId: publisher._id,
    publicId: shortId(),
    kind: 'app',
    domain: 'example-games.example',
    name: 'Example Game',
    primaryCategory: 'games',
    language: 'en',
    status,
    ...(status === 'approved' ? { approvedAt: new Date() } : {}),
    verification: { token: randomUUID(), method: 'app_ads_txt', verifiedAt: new Date() },
    app: {
      platform: 'android',
      storeId: BUNDLE,
      bundleId: BUNDLE,
      storeUrl: `https://play.google.com/store/apps/details?id=${BUNDLE}`,
      storeStatus: 'live',
      shareLocation: input.shareLocation ?? false,
      keys: [{ id: 'key001', keyEnc: encryptField(KEY), createdAt: new Date() }],
    },
  });
  const unitBase = {
    siteId: site._id,
    publisherId: publisher._id,
    placement: 'other' as const,
    status: 'active' as const,
  };
  const [banner, interstitial, interstitialVideo, native, video] = await AdUnitModel.create([
    {
      ...unitBase,
      publicId: shortId(),
      name: 'Banner',
      format: 'banner',
      sizes: [{ width: 320, height: 50 }],
    },
    {
      ...unitBase,
      publicId: shortId(),
      name: 'Level end',
      format: 'banner',
      sizes: [
        { width: 320, height: 480 },
        { width: 480, height: 320 },
        { width: 768, height: 1024 },
        { width: 1024, height: 768 },
      ],
      interstitial: { minIntervalSeconds: 30 },
    },
    {
      ...unitBase,
      publicId: shortId(),
      name: 'Level end video',
      format: 'video',
      interstitial: { minIntervalSeconds: 30 },
    },
    {
      ...unitBase,
      publicId: shortId(),
      name: 'Feed',
      format: 'native',
      native: { layout: 'in_feed', count: 2, label: 'sponsored' },
    },
    { ...unitBase, publicId: shortId(), name: 'Video', format: 'video' },
  ]);
  const web = await SiteModel.create({
    publisherId: publisher._id,
    publicId: shortId(),
    kind: 'web',
    domain: 'news.example',
    name: 'News',
    primaryCategory: 'news',
    language: 'en',
    status: 'approved',
    approvedAt: new Date(),
    verification: { token: randomUUID() },
  });
  const webUnit = await AdUnitModel.create({
    ...unitBase,
    siteId: web._id,
    publicId: shortId(),
    name: 'Web banner',
    format: 'banner',
    sizes: [{ width: 320, height: 50 }],
  });
  const units = {
    banner: banner!,
    interstitial: interstitial!,
    interstitialVideo: interstitialVideo!,
    native: native!,
    video: video!,
  };
  return {
    publisher,
    site,
    web,
    webUnit,
    units,
    token: (await startSession(publisher, systemCtx)).accessToken,
    sdk: (over: Partial<ConstructorParameters<typeof FakeSdk>[1]> = {}) =>
      new FakeSdk(app, { appId: site.publicId, key: KEY, bundle: BUNDLE, ip: IP, ...over }),
  };
}

const fileOf = (key: string, mime = 'image/png', bytes = 1_000) => ({
  bucket: 'public' as const,
  key,
  url: `https://cdn.example/${key}`,
  mime,
  bytes,
});

async function advertiser() {
  const user = await createUser({ role: Role.Advertiser, status: AccountStatus.Active });
  await WalletModel.create({ advertiserId: user._id, paidPaise: 10_000_00 });
  return user;
}

const campaignBase = (owner: { _id: mongoose.Types.ObjectId }) => ({
  advertiserId: owner._id,
  name: 'Campaign',
  dailyBudgetPaise: 1_000_00,
  totalBudgetPaise: 10_000_00,
  pacing: 'asap' as const,
  status: 'active' as const,
  schedule: { startAt: new Date(Date.now() - 86_400_000) },
});
const adBase = (campaign: {
  _id: mongoose.Types.ObjectId;
  advertiserId: mongoose.Types.ObjectId;
}) => ({
  campaignId: campaign._id,
  advertiserId: campaign.advertiserId,
  name: 'Ad',
  status: 'approved' as const,
  landingUrl: 'https://shop.example/offer',
  landingDomain: 'shop.example',
  categorySlug: 'shopping',
});

/** A banner campaign with every app size and the interstitial sizes. */
async function bannerCampaign(
  input: {
    channels?: ('web' | 'app')[] | null;
    pricingModel?: 'cpm' | 'cpc';
    targeting?: object;
  } = {},
) {
  const owner = await advertiser();
  const campaign = await CampaignModel.create({
    ...campaignBase(owner),
    format: 'banner',
    pricingModel: input.pricingModel ?? 'cpm',
    bidPaise: 2_000,
    placement: {
      type: 'all',
      ...(input.channels === null ? {} : { channels: input.channels ?? ['web', 'app'] }),
    },
    ...(input.targeting ? { targeting: input.targeting } : {}),
  });
  const ad = await AdModel.create({
    ...adBase(campaign),
    format: 'banner',
    banners: (
      [
        [320, 50],
        [320, 480],
        [480, 320],
        [768, 1024],
        [1024, 768],
      ] as const
    ).map(([width, height]) => ({
      sizeKey: `${String(width)}x${String(height)}`,
      size: { width, height },
      file: fileOf(`creatives/${shortId()}-${String(width)}x${String(height)}.png`),
    })),
  });
  return { owner, campaign, ad };
}

async function nativeCampaign() {
  const owner = await advertiser();
  const campaign = await CampaignModel.create({
    ...campaignBase(owner),
    format: 'native',
    pricingModel: 'cpc',
    bidPaise: 500,
    placement: { type: 'all', channels: ['web', 'app'] },
  });
  const image = (name: string, width: number, height: number) => ({
    file: fileOf(`n/${name}.jpg`, 'image/jpeg'),
    size: { width, height },
    small: fileOf(`n/${name}-small.jpg`, 'image/jpeg'),
  });
  const ad = await AdModel.create({
    ...adBase(campaign),
    format: 'native',
    native: {
      headline: 'Festive sale',
      body: 'Up to 40% off silk sarees.',
      brandName: 'Shree Fashion',
      ctaKey: 'shop_now',
      image: image(shortId(), 1200, 628),
      logo: image(shortId(), 256, 256),
    },
  });
  return { owner, campaign, ad };
}

async function videoCampaign() {
  const owner = await advertiser();
  const campaign = await CampaignModel.create({
    ...campaignBase(owner),
    format: 'video',
    pricingModel: 'cpv',
    bidPaise: 100,
    placement: { type: 'all', channels: ['web', 'app'] },
  });
  const key = `creatives/videos/${shortId()}`;
  const ad = await AdModel.create({
    ...adBase(campaign),
    format: 'video',
    video: {
      file: fileOf(`${key}.webm`, 'video/webm', 3_000_000),
      transcoded: fileOf(`${key}-720.mp4`, 'video/mp4', 1_500_000),
      durationMs: 15_000,
      size: { width: 1920, height: 1080 },
      aspectRatio: '16:9',
      codec: 'vp9',
      processing: 'ready',
      skippable: true,
      skipAfterSeconds: 5,
    },
  });
  return { owner, campaign, ad };
}

/** Calls `decideApp` as the route would, signed like the SDK: the internal reason is visible. */
async function decideFor(
  sdk: FakeSdk,
  unit: string,
  extra: Record<string, unknown> = {},
  call: { ip?: string; userAgent?: string; key?: string } = {},
): Promise<AppDecision> {
  const { device, bundle, ...rest } = extra as {
    device?: object;
    bundle?: string;
  } & Record<string, unknown>;
  const body = JSON.stringify({
    v: 1,
    app: {
      id: (sdk as unknown as { options: { appId: string } }).options.appId,
      bundle: bundle ?? BUNDLE,
      version: '1',
    },
    sdk: { platform: sdk.platform, version: sdk.sdkVersion },
    device: { ...sdk.device, ...device },
    install: sdk.install,
    unit,
    ...rest,
  });
  const ts = Date.now();
  return decideApp({
    body: Buffer.from(body),
    method: 'POST',
    path: '/ad/v1/app/request',
    headers: {
      app: undefined,
      timestamp: String(ts),
      signature: sdkSignature(call.key ?? KEY, ts, 'POST', '/ad/v1/app/request', body),
    },
    ip: call.ip ?? sdk.ip,
    userAgent: call.userAgent ?? sdk.userAgent,
  });
}

const payloadOf = (token: string): AdTokenPayload => {
  const check = verifyAdToken(token, 3_600_000);
  if (!check.ok) throw new Error('bad token');
  return check.payload;
};

/** Processes the queued batches as if they came `afterMs` after serving. */
async function processQueued(afterMs = 3_000) {
  const jobs = queuedEvents.splice(0) as EventsJobData[];
  let billed = 0;
  for (const job of jobs) {
    const result = await processEvents(
      { ...job, receivedAt: job.receivedAt + afterMs },
      getRedis(),
      Date.now() + afterMs,
    );
    billed += result.billed;
  }
  return billed;
}

/** Opens a click URL as the phone's browser would; returns the redirect target. */
async function click(clickUrl: string, ip = IP, userAgent = DESKTOP_UA) {
  const url = new URL(clickUrl);
  const res = await request(app)
    .get(`${url.pathname}${url.search}`)
    .set('User-Agent', userAgent)
    .set('X-Forwarded-For', ip);
  expect(res.status).toBe(302);
  return res.headers.location as string;
}

type Fill = Extract<SdkAdResponse, { fill: true }>;
const filled = (body: unknown): Fill => {
  const parsed = sdkAdResponseSchema.parse(body);
  expect(parsed.fill).toBe(true);
  return parsed as Fill;
};

// ---------------------------------------------------------------------------------------------
// The contract and signing (R4, C3)
// ---------------------------------------------------------------------------------------------

describe.skipIf(!redisUp)('SDK contract and signing (SDK-01, R4)', () => {
  const vectors = (name: string) =>
    JSON.parse(
      readFileSync(resolve(process.cwd(), '../../sdks/contract/v1/vectors', name), 'utf8'),
    ) as unknown;

  it('every signature vector matches the server and the fake SDK', () => {
    const { cases } = vectors('signatures.json') as {
      cases: {
        key: string;
        timestampMs: string;
        method: string;
        path: string;
        body: string;
        signature: string;
      }[];
    };
    expect(cases.length).toBeGreaterThan(2);
    for (const item of cases) {
      expect(signSdkRequest(item.key, item.timestampMs, item.method, item.path, item.body)).toBe(
        item.signature,
      );
      expect(sdkSignature(item.key, item.timestampMs, item.method, item.path, item.body)).toBe(
        item.signature,
      );
      expect(
        checkSdkSignature(
          [item.key],
          { timestamp: item.timestampMs, signature: item.signature },
          item.method,
          item.path,
          Buffer.from(item.body),
          Number(item.timestampMs) + 1_000,
        ),
      ).toBe('ok');
    }
  });

  it('the user agents of the vectors pass the bot check and read as the right device', () => {
    const agents = vectors('user-agent.json') as {
      platform: string;
      deviceType: string;
      userAgent: string;
    }[];
    for (const agent of agents) {
      expect(parseDevice(agent.userAgent)).toEqual({
        device: agent.deviceType === 'tablet' ? 'tablet' : 'mobile',
        os: agent.platform,
      });
    }
  });

  it('init: settings when signed; bad signature, clock skew, old keys and apps switched off', async () => {
    const pub = await publisherWithApp({ shareLocation: true });
    await refreshSnapshot();
    const sdk = pub.sdk();
    const okRes = await sdk.init();
    expect(okRes.status).toBe(200);
    expect(sdkInitResponseSchema.parse(okRes.body)).toMatchObject({
      ok: true,
      locationEnabled: true,
      testOnly: false,
      minSdkWarning: 'none',
    });
    expect(Math.abs((okRes.body as { serverTime: number }).serverTime - Date.now())).toBeLessThan(
      5_000,
    );
    const old = await pub.sdk({ sdkVersion: '0.9.0' }).init();
    expect(old.body.minSdkWarning).toBe('unsupported');

    const bad = await sdk.init({ key: WRONG_KEY });
    expect(bad.status).toBe(401);
    expect(bad.body).toMatchObject({ ok: false, reason: 'bad_signature' });
    expect((await sdk.init({ key: null })).body.reason).toBe('bad_signature');
    const tampered = await sdk.init({ tamper: (body) => body.replace('"1.0.0"', '"1.0.1"') });
    expect(tampered.body.reason).toBe('bad_signature');
    const skew = await sdk.init({ clockOffsetMs: -11 * 60_000 });
    expect(skew.status).toBe(401);
    expect(skew.body).toMatchObject({ ok: false, reason: 'clock_skew' });
    expect(Math.abs((skew.body as { serverTime: number }).serverTime - Date.now())).toBeLessThan(
      5_000,
    );
    expect((await sdk.init({ clockOffsetMs: 9 * 60_000 })).status).toBe(200);

    // A new key: the old one stays valid until it is revoked (released app versions carry it).
    await SiteModel.updateOne(
      { _id: pub.site._id },
      {
        $push: {
          'app.keys': { id: 'key002', keyEnc: encryptField(NEW_KEY), createdAt: new Date() },
        },
      },
    );
    await refreshSnapshot();
    expect((await sdk.init()).status).toBe(200);
    expect((await sdk.init({ key: NEW_KEY })).status).toBe(200);
    await SiteModel.updateOne(
      { _id: pub.site._id },
      { $set: { 'app.keys.0.revokedAt': new Date() } },
    );
    await refreshSnapshot();
    expect((await sdk.init()).body.reason).toBe('bad_signature');
    expect((await sdk.init({ key: NEW_KEY })).status).toBe(200);

    // SDK versions seen (R20).
    const versions = await request(app)
      .get(`/api/v1/publisher/apps/${pub.site._id.toString()}/sdk-versions`)
      .set(bearer(pub.token));
    expect(versions.body.data.versions).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ version: '1.0.0', warning: 'none' }),
        expect.objectContaining({ version: '0.9.0', warning: 'unsupported' }),
      ]),
    );

    await setGroup('business', { appsEnabled: false });
    expect((await sdk.init()).body).toMatchObject({ ok: false, reason: 'apps_disabled' });
    expect((await sdk.request(pub.units.banner.publicId)).body.reason).toBe('apps_disabled');
  });
});

// ---------------------------------------------------------------------------------------------
// Order of checks (R5, R22, F2, F3)
// ---------------------------------------------------------------------------------------------

describe.skipIf(!redisUp)('app requests: checks (R5)', () => {
  it('bundle, web units, app units on the web tag and VAST, bad requests and signatures', async () => {
    const pub = await publisherWithApp();
    await bannerCampaign();
    await refreshSnapshot();
    const sdk = pub.sdk();
    const res = await sdk.request(pub.units.banner.publicId, { slot: { w: 320, h: 50 } });
    expect(res.status).toBe(200);
    expect(filled(res.body)).toMatchObject({
      kind: 'paid',
      format: 'banner',
      banner: { width: 320, height: 50 },
      rules: { viewableMs: 1_000, minVisiblePercent: 50 },
      expiresInSeconds: 3_300,
    });

    expect(
      (await sdk.request(pub.units.banner.publicId, { bundle: 'com.copy.cat' })).body,
    ).toMatchObject({ fill: false, reason: 'app_mismatch' });
    // A web unit through the SDK.
    const webSdk = new FakeSdk(app, { appId: pub.web.publicId, key: KEY, bundle: BUNDLE });
    expect((await webSdk.request(pub.webUnit.publicId)).body.reason).toBe('not_app_unit');
    expect((await sdk.request(pub.webUnit.publicId)).body.reason).toBe('unknown_unit');
    expect((await sdk.request('nounit1234')).body.reason).toBe('unknown_unit');
    // An app unit through the web tag and VAST.
    const web = await decide(
      { s: pub.site.publicId, u: pub.units.banner.publicId, url: 'https://example-games.example/' },
      { ip: IP, userAgent: DESKTOP_UA },
    );
    expect(web).toMatchObject({ fill: false, reason: 'app_unit' });
    const vast = await decideVast(
      { unit: pub.units.video.publicId, url: 'https://example-games.example/' },
      { ip: IP, userAgent: DESKTOP_UA },
    );
    expect(vast).toMatchObject({ fill: false, reason: 'app_unit' });
    // Bad bodies and signatures.
    const broken = await sdk.post('/ad/v1/app/request', '{"v":1');
    expect(broken.status).toBe(400);
    expect(broken.body).toMatchObject({ fill: false, reason: 'bad_request' });
    const tampered = await sdk.request(
      pub.units.banner.publicId,
      {},
      {
        tamper: (body) => body.replace('"portrait"', '"landscape"'),
      },
    );
    expect(tampered.status).toBe(401);
    expect(tampered.body.reason).toBe('bad_signature');
    const skew = await sdk.request(pub.units.banner.publicId, {}, { clockOffsetMs: 20 * 60_000 });
    expect(skew.body).toMatchObject({ fill: false, reason: 'clock_skew' });
  });

  it('emulators: no paid ad while blocked (test ads still fill), paid when allowed', async () => {
    const pub = await publisherWithApp();
    await bannerCampaign();
    await refreshSnapshot();
    const emu = pub.sdk({ device: { emu: true } });
    const blocked = await decideFor(emu, pub.units.banner.publicId);
    expect(blocked.reason).toBe('emulator');
    expect(blocked.body).toMatchObject({ fill: false, reason: 'no_fill' });
    expect(
      filled((await decideFor(emu, pub.units.banner.publicId, { test: true })).body).kind,
    ).toBe('test');
    await setGroup('fraud', { blockEmulators: false });
    expect(filled((await decideFor(emu, pub.units.banner.publicId)).body).kind).toBe('paid');
  });

  it('per-install limit, install churn on one IP, and datacentre IPs', async () => {
    const pub = await publisherWithApp();
    await bannerCampaign();
    await setGroup('fraud', { maxAdRequestsPerInstallPerMinute: 2, maxNewInstallsPerIpPerHour: 3 });
    const sdk = pub.sdk({ ip: '49.36.50.1' });
    expect((await decideFor(sdk, pub.units.banner.publicId)).reason).toBeNull();
    expect((await decideFor(sdk, pub.units.banner.publicId)).reason).toBeNull();
    expect((await decideFor(sdk, pub.units.banner.publicId)).reason).toBe('install_rate_limit');
    // New installs from one IP: the fourth gets no ad.
    const results: (string | null)[] = [];
    for (let index = 0; index < 3; index++)
      results.push(
        (await decideFor(pub.sdk({ ip: '49.36.50.1' }), pub.units.banner.publicId)).reason,
      );
    expect(results).toEqual([null, null, 'install_churn']);
    await BlocklistModel.create([
      { type: 'ip_range', value: '3.0.0.0/8', reason: 'datacenter:aws', active: true },
    ] as never);
    await refreshSnapshot();
    expect((await decideFor(pub.sdk({ ip: '3.4.5.6' }), pub.units.banner.publicId)).reason).toBe(
      'datacenter_ip',
    );
  });

  it('a web-only campaign never shows in apps, and an app-only one never on websites', async () => {
    const pub = await publisherWithApp();
    const { campaign } = await bannerCampaign({ channels: null });
    expect(toCampaignInfo(campaign).placement).toMatchObject({
      channels: ['web'],
      channelsSet: false,
    });
    await refreshSnapshot();
    expect((await decideFor(pub.sdk(), pub.units.banner.publicId)).reason).toBe('no_eligible_ads');
    await CampaignModel.updateMany({}, { $set: { 'placement.channels': ['app'] } });
    expect(toCampaignInfo((await CampaignModel.findById(campaign._id))!).placement).toMatchObject({
      channels: ['app'],
      channelsSet: true,
    });
    await refreshSnapshot();
    expect((await decideFor(pub.sdk(), pub.units.banner.publicId)).reason).toBeNull();
    const web = await decide(
      { s: pub.web.publicId, u: pub.webUnit.publicId, url: 'https://news.example/a' },
      { ip: '49.36.60.1', userAgent: DESKTOP_UA },
    );
    expect(web).toMatchObject({ fill: false, reason: 'no_eligible_ads' });
  });

  it('public test ids always fill and the SDK test mode works before approval; never billed', async () => {
    const pub = await publisherWithApp({ status: 'pending_approval' });
    await refreshSnapshot();
    const testSdk = new FakeSdk(app, { appId: 'adsp-test-app', key: null, bundle: 'any.app.id' });
    const kinds = {
      'adsp-test-banner': 'banner',
      'adsp-test-interstitial': 'banner',
      'adsp-test-native': 'native',
      'adsp-test-video': 'video',
    } as const;
    const tokens: string[] = [];
    for (const [unit, format] of Object.entries(kinds)) {
      const answer = filled((await testSdk.request(unit, { count: 2 })).body);
      expect(answer).toMatchObject({ kind: 'test', format });
      if (unit === 'adsp-test-interstitial')
        expect(answer).toMatchObject({
          banner: { width: 320, height: 480 },
          interstitial: { closeAfterMs: 2_000 },
        });
      if (answer.native) expect(answer.native.ads).toHaveLength(2);
      tokens.push(
        ...(answer.token ? [answer.token] : (answer.native?.ads.map((ad) => ad.token) ?? [])),
      );
    }
    expect((await testSdk.init()).body).toMatchObject({ ok: true, testOnly: true });
    // The test image is a PNG the SDKs can draw.
    const image = await request(app).get('/ad/v1/house/320x480.png?test=1');
    expect(image.headers['content-type']).toBe('image/png');
    // Not approved: no paid ad, but test mode fills.
    const sdk = pub.sdk();
    expect((await sdk.request(pub.units.banner.publicId)).body.reason).toBe('site_not_approved');
    const test = filled((await sdk.request(pub.units.native.publicId, { test: true })).body);
    expect(test).toMatchObject({ kind: 'test', format: 'native' });
    tokens.push(...test.native!.ads.map((ad) => ad.token));
    // Events of test ads are never stored or billed.
    const result = await processEvents(
      {
        events: tokens.map((token) => ({ token, type: 'rendered' as const })),
        ip: IP,
        userAgent: sdk.userAgent,
        pageDomain: null,
        webdriver: false,
        headless: false,
        receivedAt: Date.now(),
        channel: 'app',
      },
      getRedis(),
    );
    expect(result).toMatchObject({ stored: 0, billed: 0 });
    expect(await EventModel.countDocuments()).toBe(0);
  });

  it('the public test app is limited per IP (review L5)', async () => {
    await setGroup('fraud', { maxAdRequestsPerIpPerMinute: 2 });
    const testSdk = (ip: string) =>
      new FakeSdk(app, { appId: 'adsp-test-app', key: null, bundle: 'any.app.id', ip });
    const sdk = testSdk('49.36.60.1');
    const reasons: (string | null)[] = [];
    for (let index = 0; index < 3; index++)
      reasons.push((await decideFor(sdk, 'adsp-test-banner')).reason);
    expect(reasons).toEqual([null, null, 'ip_rate_limit']);
    // Through the route the SDK sees a plain no fill.
    expect((await sdk.request('adsp-test-banner')).body).toMatchObject({
      fill: false,
      reason: 'no_fill',
    });
    // Another IP still gets test ads.
    expect(filled((await testSdk('49.36.60.2').request('adsp-test-banner')).body)).toMatchObject({
      kind: 'test',
    });
  });
});

// ---------------------------------------------------------------------------------------------
// Interstitials and location (U4, R9, R13, F5)
// ---------------------------------------------------------------------------------------------

describe.skipIf(!redisUp)('interstitials and device location', () => {
  it('picks the interstitial size by device and orientation; video closes at the skip time', async () => {
    const pub = await publisherWithApp();
    await bannerCampaign();
    await videoCampaign();
    await refreshSnapshot();
    const cases = [
      [{ type: 'phone', orientation: 'portrait' }, '320x480'],
      [{ type: 'phone', orientation: 'landscape' }, '480x320'],
      [{ type: 'tablet', orientation: 'portrait' }, '768x1024'],
      [{ type: 'tablet', orientation: 'landscape' }, '1024x768'],
    ] as const;
    for (const [device, size] of cases) {
      const answer = filled(
        (await decideFor(pub.sdk(), pub.units.interstitial.publicId, { device })).body,
      );
      expect(`${String(answer.banner!.width)}x${String(answer.banner!.height)}`).toBe(size);
      expect(answer.interstitial).toEqual({ closeAfterMs: 2_000, minIntervalSeconds: 30 });
      expect(payloadOf(answer.token!)).toMatchObject({
        z: `interstitial:${size}`,
        l: 3_600,
        ch: 'app',
      });
    }
    const video = filled((await decideFor(pub.sdk(), pub.units.interstitialVideo.publicId)).body);
    expect(video).toMatchObject({
      format: 'video',
      video: { mime: 'video/mp4', url: expect.stringContaining('-720.mp4') },
      interstitial: { closeAfterMs: 5_000, minIntervalSeconds: 30 },
    });
    expect(payloadOf(video.token!).z).toBe('interstitial:video');
  });

  it('an interstitial shown again within its interval is invalid', async () => {
    const pub = await publisherWithApp();
    await bannerCampaign();
    await refreshSnapshot();
    const sdk = pub.sdk();
    const first = filled((await sdk.request(pub.units.interstitial.publicId)).body);
    const second = filled((await sdk.request(pub.units.interstitial.publicId)).body);
    await sdk.events([[first.token!, 'rendered']]);
    await sdk.events([[second.token!, 'rendered']]);
    await vi.waitFor(() => expect(queuedEvents).toHaveLength(2));
    await processQueued();
    const rows = await EventModel.find({ type: 'rendered' }).sort({ _id: 1 }).lean();
    expect(rows.map((row) => row.invalidReason ?? null)).toEqual([null, 'interstitial_too_often']);

    // The invalid impression's view and click are never billed (review H1); the first one's is.
    await sdk.events([[first.token!, 'viewable']]);
    await sdk.events([[second.token!, 'viewable']]);
    await vi.waitFor(() => expect(queuedEvents).toHaveLength(2));
    expect(await processQueued(2_000)).toBe(1);
    await click(second.clickUrl!);
    await vi.waitFor(() => expect(queuedEvents).toHaveLength(1));
    await processQueued(6_000);
    const later = (await EventModel.find({}).sort({ _id: 1 }).lean()).filter(
      (row) => row.type !== 'rendered',
    );
    expect(
      later.map((row) => [
        row.impressionId,
        row.type,
        row.costMicros,
        row.billable,
        row.invalidReason ?? null,
      ]),
    ).toEqual([
      [payloadOf(first.token!).i, 'viewable', expect.any(Number), true, null],
      [payloadOf(second.token!).i, 'viewable', 0, false, 'interstitial_too_often'],
      [payloadOf(second.token!).i, 'click', 0, false, 'interstitial_too_often'],
    ]);
    expect(later[0]!.costMicros).toBeGreaterThan(0);
  });

  it('device location: rounded, nearest pincode, radius rules, jumps and the publisher switch', async () => {
    await GeoPincodeModel.create([
      {
        pincode: '400001',
        stateCode: 'MH',
        cityCode: 'gn-1275339',
        location: { type: 'Point', coordinates: [72.8355, 18.9388] },
      },
      {
        pincode: '400050',
        stateCode: 'MH',
        cityCode: 'gn-1275339',
        location: { type: 'Point', coordinates: [72.8333, 19.0544] },
      },
    ]);
    const pub = await publisherWithApp({ shareLocation: true });
    await bannerCampaign({
      targeting: { geoInclude: [{ level: 'pincode', code: '400050', label: '400050' }] },
    });
    await refreshSnapshot();
    const sdk = pub.sdk();
    const near = { loc: { lat: 19.05612, lng: 72.83601, ageS: 60 } };
    const answer = filled((await decideFor(sdk, pub.units.banner.publicId, near)).body);
    expect(payloadOf(answer.token!).g).toBe('400050');
    // The point is stored rounded, never as sent.
    const last = await getRedis().get(
      `al:${pub.site._id.toString()}:${appPersonKey(pub.site._id.toString(), sdk.install)}`,
    );
    expect(last?.split(',').slice(0, 2)).toEqual(['19.06', '72.84']);
    // A fix older than 30 minutes is ignored.
    expect(
      (await decideFor(sdk, pub.units.banner.publicId, { loc: { ...near.loc, ageS: 2_000 } }))
        .reason,
    ).toBe('no_eligible_ads');
    // A jump to Delhi a minute later is ignored (the IP gives no location here).
    expect(
      (
        await decideFor(sdk, pub.units.banner.publicId, {
          loc: { lat: 28.61, lng: 77.21, ageS: 0 },
        })
      ).reason,
    ).toBe('no_eligible_ads');
    // Events store the pincode with geoSource "device".
    await sdk.events([[answer.token!, 'rendered']]);
    await vi.waitFor(() => expect(queuedEvents).toHaveLength(1));
    await processQueued();
    expect(await EventModel.findOne({ type: 'rendered' }).lean()).toMatchObject({
      geoSource: 'device',
      geo: { countryCode: 'IN', stateCode: 'MH', pincode: '400050' },
    });

    // A radius rule matches the rounded point.
    await CampaignModel.updateMany(
      {},
      {
        $set: {
          'targeting.geoInclude': [
            {
              level: 'radius',
              label: 'Bandra + 5 km',
              center: { type: 'Point', coordinates: [72.84, 19.06] },
              radiusKm: 5,
            },
          ],
        },
      },
    );
    await refreshSnapshot();
    const other = pub.sdk();
    expect((await decideFor(other, pub.units.banner.publicId, near)).reason).toBeNull();

    // Location sharing off: the phone's location is not used.
    await SiteModel.updateOne({ _id: pub.site._id }, { $set: { 'app.shareLocation': false } });
    await refreshSnapshot();
    expect((await decideFor(pub.sdk(), pub.units.banner.publicId, near)).reason).toBe(
      'no_eligible_ads',
    );
  });
});

// ---------------------------------------------------------------------------------------------
// End to end and the event rules (APP-03 done when, R15, R16)
// ---------------------------------------------------------------------------------------------

describe.skipIf(!redisUp)(
  'end to end: init → request → rendered → viewable → click → billed',
  () => {
    it('CPM banner: billed once viewable; the click is valid and goes to the landing page', async () => {
      const pub = await publisherWithApp();
      const { campaign } = await bannerCampaign();
      await refreshSnapshot();
      const sdk = pub.sdk();
      expect((await sdk.init()).body.ok).toBe(true);
      const answer = filled((await sdk.request(pub.units.banner.publicId)).body);
      expect((await sdk.events([[answer.token!, 'rendered']])).status).toBe(204);
      expect((await sdk.events([[answer.token!, 'viewable']])).status).toBe(204);
      await vi.waitFor(() => expect(queuedEvents).toHaveLength(2));
      expect(queuedEvents[0]).toMatchObject({
        channel: 'app',
        appBundle: BUNDLE,
        installKey: appPersonKey(pub.site._id.toString(), sdk.install),
        emulator: false,
        rooted: false,
      });
      expect(await processQueued(2_000)).toBe(1);
      expect(await click(answer.clickUrl!)).toContain('https://shop.example/offer');
      await processQueued(6_000);
      const events = await EventModel.find({}).lean();
      expect(
        events.map((row) => [row.type, row.billable, row.invalidReason ?? null]).sort(),
      ).toEqual(
        [
          ['click', false, null],
          ['rendered', false, null],
          ['viewable', true, null],
        ].sort(),
      );
      const viewable = events.find((row) => row.type === 'viewable')!;
      expect(viewable).toMatchObject({
        costMicros: chargeMicros('cpm', campaign.bidPaise ?? 0),
        device: 'mobile',
        os: 'android',
      });
    });

    it('CPC native: each card is billed on its own click', async () => {
      const pub = await publisherWithApp();
      const one = await nativeCampaign();
      const two = await nativeCampaign();
      await refreshSnapshot();
      const sdk = pub.sdk();
      const answer = filled((await sdk.request(pub.units.native.publicId, { count: 2 })).body);
      expect(answer.native!.ads).toHaveLength(2);
      expect(answer.native!.label).toBe('sponsored');
      const [a, b] = answer.native!.ads as unknown as [
        { token: string; clickUrl: string },
        { token: string; clickUrl: string },
      ];
      expect(payloadOf(a.token).i).not.toBe(payloadOf(b.token).i);
      await sdk.events([
        [a.token, 'rendered'],
        [b.token, 'rendered'],
        [a.token, 'viewable'],
        [b.token, 'viewable'],
      ]);
      await vi.waitFor(() => expect(queuedEvents).toHaveLength(1));
      expect(await processQueued(2_000)).toBe(0);
      await click(a.clickUrl);
      await click(b.clickUrl);
      expect(await processQueued(6_000)).toBe(2);
      const clicks = await EventModel.find({ type: 'click', billable: true }).lean();
      expect(clicks.map((row) => row.campaignId!.toString()).sort()).toEqual(
        [one.campaign._id.toString(), two.campaign._id.toString()].sort(),
      );
      expect(clicks[0]!.costMicros).toBe(chargeMicros('cpc', 500));
    });

    it('CPV video: billed on the view after the view time', async () => {
      const pub = await publisherWithApp();
      await videoCampaign();
      await refreshSnapshot();
      const sdk = pub.sdk({ device: { conn: 'cellular' } });
      const answer = filled((await sdk.request(pub.units.video.publicId)).body);
      expect(answer.video).toMatchObject({
        mime: 'video/mp4',
        url: expect.stringContaining('.mp4'),
      });
      await sdk.events([
        [answer.token!, 'rendered'],
        [answer.token!, 'video_start'],
        [answer.token!, 'video_view', 10],
      ]);
      await vi.waitFor(() => expect(queuedEvents).toHaveLength(1));
      expect(await processQueued(12_000)).toBe(1);
      expect(await EventModel.findOne({ type: 'video_view' }).lean()).toMatchObject({
        billable: true,
        costMicros: chargeMicros('cpv', 100),
      });
    });

    it('app tokens through the web tag, web tokens through the SDK and other installs are app_mismatch', async () => {
      const pub = await publisherWithApp();
      await bannerCampaign();
      await refreshSnapshot();
      const sdk = pub.sdk();
      const answer = filled((await sdk.request(pub.units.banner.publicId)).body);
      // The web tag's /events.
      await request(app)
        .post('/ad/v1/events')
        .set('Content-Type', 'text/plain')
        .set('User-Agent', DESKTOP_UA)
        .set('X-Forwarded-For', IP)
        .send(JSON.stringify({ e: [{ t: answer.token, y: 'rendered' }] }));
      await vi.waitFor(() => expect(queuedEvents).toHaveLength(1));
      await processQueued();
      expect(await EventModel.findOne({ type: 'rendered' }).lean()).toMatchObject({
        invalidReason: 'app_mismatch',
      });
      // Another install, and another bundle.
      const second = filled((await sdk.request(pub.units.banner.publicId)).body);
      await pub.sdk().events([[second.token!, 'rendered']]);
      const third = filled((await sdk.request(pub.units.banner.publicId)).body);
      await sdk.events([[third.token!, 'rendered']], { bundle: 'com.copy.cat' });
      // A web token through the SDK.
      const web = await decide(
        { s: pub.web.publicId, u: pub.webUnit.publicId, url: 'https://news.example/a' },
        { ip: IP, userAgent: DESKTOP_UA },
      );
      expect(web.fill).toBe(true);
      await sdk.events([[(web as { token: string }).token, 'rendered']]);
      await vi.waitFor(() => expect(queuedEvents).toHaveLength(3));
      await processQueued();
      expect(
        await EventModel.countDocuments({ type: 'rendered', invalidReason: 'app_mismatch' }),
      ).toBe(4);
      // Events with a bad signature are dropped before queueing.
      await sdk.events([[answer.token!, 'viewable']], {}, { key: WRONG_KEY });
      await new Promise((done) => setTimeout(done, 200));
      expect(queuedEvents).toHaveLength(0);
    });

    it('an IP change with the same install is billed and flagged; not billed with billAppIpMismatch off', async () => {
      const pub = await publisherWithApp();
      await bannerCampaign();
      await refreshSnapshot();
      const sdk = pub.sdk();
      const first = filled((await sdk.request(pub.units.banner.publicId)).body);
      await sdk.events(
        [
          [first.token!, 'rendered'],
          [first.token!, 'viewable'],
        ],
        {},
        { ip: '106.200.1.1' },
      );
      await vi.waitFor(() => expect(queuedEvents).toHaveLength(1));
      expect(await processQueued(2_000)).toBe(1);
      expect(await EventModel.findOne({ type: 'viewable' }).lean()).toMatchObject({
        billable: true,
        ipMismatch: true,
      });

      await setGroup('fraud', { billAppIpMismatch: false });
      const second = filled((await sdk.request(pub.units.banner.publicId)).body);
      await sdk.events(
        [
          [second.token!, 'rendered'],
          [second.token!, 'viewable'],
        ],
        {},
        { ip: '106.200.1.2' },
      );
      await vi.waitFor(() => expect(queuedEvents).toHaveLength(1));
      expect(await processQueued(2_000)).toBe(0);
    });

    it('rooted phones are flagged, and invalid only while blockRootedDevices is on', async () => {
      const pub = await publisherWithApp();
      await bannerCampaign();
      await refreshSnapshot();
      const sdk = pub.sdk({ device: { root: true } });
      const first = filled((await sdk.request(pub.units.banner.publicId)).body);
      await sdk.events([[first.token!, 'rendered']]);
      await vi.waitFor(() => expect(queuedEvents).toHaveLength(1));
      await processQueued();
      expect(
        await EventModel.findOne({ impressionId: payloadOf(first.token!).i }).lean(),
      ).toMatchObject({ rooted: true });
      await setGroup('fraud', { blockRootedDevices: true });
      const second = filled((await sdk.request(pub.units.banner.publicId)).body);
      await sdk.events([[second.token!, 'rendered']]);
      await vi.waitFor(() => expect(queuedEvents).toHaveLength(1));
      await processQueued();
      expect(
        await EventModel.findOne({ impressionId: payloadOf(second.token!).i }).lean(),
      ).toMatchObject({ invalidReason: 'rooted_device' });
    });

    it('reports: the channel breakdown adds up to the totals; apps are labelled with their platform', async () => {
      const pub = await publisherWithApp();
      await bannerCampaign();
      await refreshSnapshot();
      const sdk = pub.sdk();
      for (let index = 0; index < 2; index++) {
        const answer = filled((await sdk.request(pub.units.banner.publicId)).body);
        await sdk.events([[answer.token!, 'rendered']]);
      }
      const web = await decide(
        { s: pub.web.publicId, u: pub.webUnit.publicId, url: 'https://news.example/a' },
        { ip: '49.36.70.1', userAgent: DESKTOP_UA },
      );
      await request(app)
        .post('/ad/v1/events')
        .set('Content-Type', 'text/plain')
        .set('User-Agent', DESKTOP_UA)
        .set('X-Forwarded-For', '49.36.70.1')
        .send(
          JSON.stringify({
            url: 'https://news.example/a',
            e: [{ t: (web as { token: string }).token, y: 'rendered' }],
          }),
        );
      await vi.waitFor(() => expect(queuedEvents).toHaveLength(3));
      await processQueued();
      await RollupStateModel.create({ _id: 'events', watermark: new Date(Date.now() - 3_600_000) });
      await runRollup(new Date(Date.now() + 60_000));
      const today = new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' });
      const scope = { role: 'admin' as const, userId: new mongoose.Types.ObjectId().toString() };
      const query = { from: today, to: today, page: 1, limit: 50 };
      const byChannel = await runReport({ ...query, groupBy: 'channel' }, scope);
      expect(byChannel.rows.map((row) => [row.key, row.label, row.impressions]).sort()).toEqual([
        ['app', 'Apps', 2],
        ['web', 'Websites', 1],
      ]);
      expect(byChannel.rows.reduce((sum, row) => sum + row.impressions, 0)).toBe(
        byChannel.totals.impressions,
      );
      const bySite = await runReport({ ...query, groupBy: 'site' }, scope);
      expect(bySite.rows.map((row) => row.label).sort()).toEqual([
        'Example Game (Android)',
        'news.example',
      ]);
      const publisherView = await runReport(
        { ...query, groupBy: 'channel' },
        { role: 'publisher', userId: pub.publisher._id.toString() },
      );
      expect(publisherView.totals.impressions).toBe(3);
    });
  },
);
