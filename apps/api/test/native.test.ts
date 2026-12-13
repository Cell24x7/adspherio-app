/**
 * Native ads in the API (NAT-01, NAT-02; plan 14 Batch 2): creative rules, re-encoding and small
 * copies, upload → submit → approve (the NAT-01 "done when"), pending changes, native units with
 * sanitised CSS, the `nativeAdsEnabled` switch and floors, several ads in one answer (`pickAds`),
 * per-card tokens and billing, and test cards. Needs S3 storage and Redis.
 */
import { randomUUID } from 'node:crypto';

import { AccountStatus, Role } from '@adspherio/shared';
import mongoose from 'mongoose';
import request, { type Response } from 'supertest';
import sharp from 'sharp';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { env } from '@/config/env';
import { Migrator } from '@/db/migrator';
import type { EventsJobData } from '@/jobs/queues';
import { closeRedis, getRedis } from '@/lib/redis';
import { closeStorage, deleteObject, getObjectBuffer, putObject } from '@/lib/storage';
import { MIGRATIONS } from '@/migrations';
import { PublisherProfileModel } from '@/modules/accounts/publisherProfile.model';
import { AdModel, type Ad } from '@/modules/ads/ad.model';
import { AuditLogModel } from '@/modules/audit/auditLog.model';
import { startSession } from '@/modules/auth/auth.service';
import { CampaignModel } from '@/modules/campaigns/campaign.model';
import { EventModel } from '@/modules/events/event.model';
import { chargeMicros, processEvents } from '@/modules/events/event.processor';
import { ExperimentModel } from '@/modules/experiments/experiment.model';
import { decide, type AdResponse } from '@/modules/serving/decide';
import { refreshSnapshot, resetSnapshotForTests } from '@/modules/serving/snapshot';
import { variantFor } from '@/modules/serving/split';
import { verifyAdToken, type AdTokenPayload } from '@/modules/serving/token';
import { getSettingsGroup, updateSettings } from '@/modules/settings/settings.service';
import { AdUnitModel } from '@/modules/sites/adUnit.model';
import { SiteModel } from '@/modules/sites/site.model';
import { personKey, recordCapImpression } from '@/modules/targeting/frequencyCap';
import { rememberUploadOwner } from '@/modules/uploads/uploads.owners';
import { WalletModel } from '@/modules/wallet/wallet.model';

import { DESKTOP_UA, PAGE_URL, SITE_DOMAIN } from './helpers/serving';
import { isReachable, warnSkipped } from './helpers/services';
import { createUser, resetTestDb, startTestDb, stopTestDb, testApp } from './helpers/testApp';

vi.mock('@/jobs/queues', async (importOriginal) =>
  (await import('./helpers/emailQueueMock')).mockEmailQueue(await importOriginal()),
);

const s3Up = await isReachable(env.S3_ENDPOINT, 9000);
if (!s3Up) warnSkipped('S3 storage', env.S3_ENDPOINT);
const redisUp = await isReachable(env.REDIS_URL, 6379);
if (!redisUp) warnSkipped('Redis', env.REDIS_URL);
const servicesUp = s3Up && redisUp;

const app = testApp();
const systemCtx = { actorRole: 'system' as const, ip: '127.0.0.1', ipHash: 'x', userAgent: 'test' };
const bearer = (token: string) => ({ Authorization: `Bearer ${token}` });
const VISITOR_IP = '49.36.10.20';
/** Keys this file put in storage (uploads and the small copies made from them). */
const stored = new Set<string>();

beforeAll(startTestDb, 120_000);
afterAll(async () => {
  if (s3Up)
    await Promise.all([...stored].map((key) => deleteObject('public', key).catch(() => undefined)));
  closeStorage();
  if (redisUp) await closeRedis();
  await stopTestDb();
});
beforeEach(async () => {
  await resetTestDb();
  resetSnapshotForTests();
  if (redisUp) await getRedis().flushdb();
  await new Migrator(mongoose.connection.db!, mongoose.connection.getClient(), MIGRATIONS).up();
});

// ---------------------------------------------------------------------------------------------
// Images and uploads
// ---------------------------------------------------------------------------------------------

type Format = 'jpeg' | 'png' | 'webp' | 'gif';
const MIME: Record<Format, string> = {
  jpeg: 'image/jpeg',
  png: 'image/png',
  webp: 'image/webp',
  gif: 'image/gif',
};
const EXT: Record<Format, string> = { jpeg: 'jpg', png: 'png', webp: 'webp', gif: 'gif' };

/** A real image; JPEGs carry EXIF (with a fake GPS note) to prove it is dropped. */
async function image(width: number, height: number, format: Format = 'jpeg'): Promise<Buffer> {
  const base = sharp({
    create: { width, height, channels: 3, background: { r: 194, g: 65, b: 12 } },
  });
  if (format === 'jpeg')
    return base
      .jpeg()
      .withExif({ IFD0: { Copyright: 'GPS 19.07N 72.87E, phone of the advertiser' } })
      .toBuffer();
  if (format === 'png') return base.png().toBuffer();
  if (format === 'webp') return base.webp().toBuffer();
  return base.gif().toBuffer();
}

async function animatedWebp(width: number, height: number): Promise<Buffer> {
  const frame = (r: number) =>
    sharp({ create: { width, height, channels: 3, background: { r, g: 0, b: 0 } } })
      .png()
      .toBuffer();
  return sharp([await frame(10), await frame(200)], { join: { animated: true } })
    .webp()
    .toBuffer();
}

/** Stores a file as if the user uploaded and confirmed it (FND-07). */
async function upload(userId: string, body: Buffer, format: Format): Promise<string> {
  const key = `creatives/images/test/${randomUUID()}.${EXT[format]}`;
  await putObject('public', key, body, MIME[format]);
  await rememberUploadOwner(key, userId, true);
  stored.add(key);
  return key;
}

/** Remembers the small copies of an ad, so they are removed after the tests. */
function keepCopies(ad: Pick<Ad, 'native' | 'pendingChange'> | null) {
  for (const native of [ad?.native, ad?.pendingChange?.native])
    for (const kind of ['image', 'squareImage', 'logo'] as const) {
      const file = native?.[kind];
      if (file) {
        stored.add(file.small.key);
        stored.add(file.file.key);
      }
    }
}

// ---------------------------------------------------------------------------------------------
// Accounts, campaigns and units
// ---------------------------------------------------------------------------------------------

async function advertiser(walletPaise = 10_000_00) {
  const user = await createUser({ role: Role.Advertiser, status: AccountStatus.Active });
  await WalletModel.create({ advertiserId: user._id, paidPaise: walletPaise });
  return {
    user,
    id: user._id.toString(),
    token: (await startSession(user, systemCtx)).accessToken,
  };
}

async function admin() {
  const user = await createUser({
    email: `admin-${randomUUID()}@example.com`,
    role: Role.Admin,
    twoFactorSecret: 'JBSWY3DPEHPK3PXP', // gitleaks:allow -- the well-known RFC test secret
  });
  return (await startSession(user, systemCtx)).accessToken;
}

/** An active publisher with an approved site on news.example and a native unit. */
async function publisherWithNativeUnit(
  native: Record<string, unknown> = { layout: 'in_feed', count: 4, label: 'sponsored' },
  noFill: 'collapse' | 'blank' | 'fallback_html' = 'collapse',
) {
  const publisher = await createUser({ role: Role.Publisher, status: AccountStatus.Active });
  await PublisherProfileModel.create({
    userId: publisher._id,
    publisherType: 'business',
    displayName: 'News Example',
    phone: '+919876543211',
    address: { line1: '1 MG Road', city: 'Bengaluru', stateCode: 'KA', pincode: '560001' },
    sellerId: randomUUID().replace(/-/g, '').slice(0, 12),
  });
  const site = await SiteModel.create({
    publisherId: publisher._id,
    domain: SITE_DOMAIN,
    name: 'News Example',
    primaryCategory: 'news',
    language: 'en',
    status: 'approved',
    approvedAt: new Date(),
    publicId: randomUUID().replace(/-/g, '').slice(0, 12),
    verification: { token: randomUUID() },
  });
  const unit = await AdUnitModel.create({
    siteId: site._id,
    publisherId: publisher._id,
    publicId: randomUUID().replace(/-/g, '').slice(0, 12),
    name: 'Feed',
    format: 'native',
    placement: 'in_content',
    noFill:
      noFill === 'fallback_html'
        ? { behavior: noFill, fallbackHtml: '<b>Ours</b>' }
        : { behavior: noFill },
    native,
    status: 'active',
  });
  return {
    publisher,
    site,
    unit,
    token: (await startSession(publisher, systemCtx)).accessToken,
  };
}

const file = (key: string, bytes = 1_000) => ({
  bucket: 'public' as const,
  key,
  url: `https://cdn.example/${key}`,
  mime: 'image/jpeg',
  bytes,
});
const storedImage = (name: string, width: number, height: number) => ({
  file: file(`creatives/images/2026/12/${name}.jpg`),
  size: { width, height },
  small: file(`creatives/images/native/2026/12/${name}-small.jpg`),
});

interface NativeCampaignInput {
  advertiser?: Awaited<ReturnType<typeof advertiser>>;
  pricingModel?: 'cpm' | 'cpc';
  bidPaise?: number;
  ads?: number;
  frequencyCap?: { count: number; periodHours: 24 | 168 };
  walletPaise?: number;
}

/** An active native campaign with approved native ads, straight into the database. */
async function nativeCampaign(input: NativeCampaignInput = {}) {
  const owner = input.advertiser ?? (await advertiser(input.walletPaise));
  const campaign = await CampaignModel.create({
    advertiserId: owner.user._id,
    name: 'Festive native',
    format: 'native',
    pricingModel: input.pricingModel ?? 'cpm',
    bidPaise: input.bidPaise ?? 3_000,
    dailyBudgetPaise: 1_000_00,
    totalBudgetPaise: 10_000_00,
    pacing: 'asap',
    status: 'active',
    schedule: { startAt: new Date(Date.now() - 86_400_000) },
    ...(input.frequencyCap ? { targeting: { frequencyCap: input.frequencyCap } } : {}),
  });
  const ads = await AdModel.create(
    Array.from({ length: input.ads ?? 1 }, (_, index) => {
      const name = `${campaign._id.toString()}-${index.toString()}`;
      const landingUrl = `https://shop${index.toString()}.example/offer?c=${campaign._id.toString()}`;
      return {
        campaignId: campaign._id,
        advertiserId: owner.user._id,
        name: `Native ${index.toString()}`,
        format: 'native' as const,
        status: 'approved' as const,
        landingUrl,
        landingDomain: new URL(landingUrl).hostname,
        categorySlug: 'shopping',
        native: {
          headline: `Festive sale ${index.toString()}`,
          body: 'Up to 40% off silk sarees, free delivery across India.',
          brandName: 'Shree Fashion',
          ctaKey: 'shop_now' as const,
          image: storedImage(`${name}-main`, 1200, 628),
          logo: storedImage(`${name}-logo`, 256, 256),
        },
      };
    }),
  );
  return { advertiser: owner, campaign, ads };
}

const nativeAnswer = (answer: AdResponse) => {
  expect(answer).toMatchObject({ fill: true, format: 'native' });
  return answer.fill && answer.format === 'native' ? answer.native : null;
};
const payloadOf = (token: string): AdTokenPayload => {
  const check = verifyAdToken(token, 60_000);
  if (!check.ok) throw new Error('bad token');
  return check.payload;
};

let requests = 0;
async function serve(
  setup: { site: { publicId: string }; unit: { publicId: string } },
  extra: Record<string, unknown> = {},
  ip = `49.36.${(Math.floor(requests / 250) % 250).toString()}.${((requests++ % 250) + 1).toString()}`,
) {
  return decide(
    { s: setup.site.publicId, u: setup.unit.publicId, url: PAGE_URL, ...extra },
    { ip, userAgent: DESKTOP_UA },
  );
}

async function setBusiness(values: Record<string, unknown>) {
  const business = await getSettingsGroup('business');
  await updateSettings(
    'business',
    { version: business.version, values: { ...business.values, ...values } },
    systemCtx,
  );
  await refreshSnapshot();
}

/** `receivedAt`: when the API got them (views sooner after serving are invalid, review M3). */
const job = (events: EventsJobData['events'], receivedAt = Date.now()): EventsJobData => ({
  events,
  ip: VISITOR_IP,
  userAgent: DESKTOP_UA,
  pageDomain: SITE_DOMAIN,
  webdriver: false,
  headless: false,
  receivedAt,
});

// ---------------------------------------------------------------------------------------------
// NAT-01: creatives
// ---------------------------------------------------------------------------------------------

describe.skipIf(!servicesUp)('native creatives (NAT-01, plan 14 N2, N4)', () => {
  async function draftNativeCampaign(token: string) {
    const created = await request(app)
      .post('/api/v1/advertiser/campaigns')
      .set(bearer(token))
      .send({ name: 'Festive native', format: 'native', pricingModel: 'cpc', bidPaise: 250 });
    expect(created.status).toBe(201);
    return created.body.data.id as string;
  }

  async function nativeBody(userId: string, overrides: Record<string, unknown> = {}) {
    return {
      format: 'native',
      name: 'Silk sarees',
      landingUrl: 'https://shop.example/sarees',
      categorySlug: 'fashion',
      policyAccepted: true,
      native: {
        headline: 'Silk sarees for the festive season',
        body: 'Hand-woven Banarasi sarees, up to 40% off. Free delivery across India.',
        brandName: 'Shree Fashion',
        ctaKey: 'shop_now',
        imageKey: await upload(userId, await image(1200, 628), 'jpeg'),
        logoKey: await upload(userId, await image(256, 256, 'png'), 'png'),
        ...overrides,
      },
    };
  }

  it('uses the native floors: ₹2.50 CPC and ₹20 CPM by default', async () => {
    const { token } = await advertiser();
    const low = await request(app)
      .post('/api/v1/advertiser/campaigns')
      .set(bearer(token))
      .send({ name: 'Festive native', format: 'native', pricingModel: 'cpc', bidPaise: 249 });
    expect(low.status).toBe(400);
    expect(low.body.error.details[0].message).toContain('₹2.50');
    const cpm = await request(app)
      .post('/api/v1/advertiser/campaigns')
      .set(bearer(token))
      .send({ name: 'Festive native', format: 'native', pricingModel: 'cpm', bidPaise: 1_999 });
    expect(cpm.body.error.details[0].message).toContain('₹20');
    const cpv = await request(app)
      .post('/api/v1/advertiser/campaigns')
      .set(bearer(token))
      .send({ name: 'Festive native', format: 'native', pricingModel: 'cpv', bidPaise: 500 });
    expect(cpv.status).toBe(400);
    const limits = await request(app).get('/api/v1/advertiser/campaigns/limits').set(bearer(token));
    expect(limits.body.data).toMatchObject({
      floors: { nativeCpmPaise: 2_000, nativeCpcPaise: 250 },
      nativeImageMaxBytes: 300 * 1024,
      nativeAdsEnabled: true,
    });
  });

  it('refuses images that break the rules, with a reason for each', async () => {
    const { token, id: userId } = await advertiser();
    const other = await advertiser();
    const campaignId = await draftNativeCampaign(token);
    const post = async (overrides: Record<string, unknown>) =>
      request(app)
        .post(`/api/v1/advertiser/campaigns/${campaignId}/ads`)
        .set(bearer(token))
        .send(await nativeBody(userId, overrides));
    const message = (res: Response) =>
      (res.body.error.details as { path: string; message: string }[])
        .map((detail) => `${detail.path}: ${detail.message}`)
        .join(' | ');

    const wrongSize = await post({
      imageKey: await upload(userId, await image(1199, 628), 'jpeg'),
    });
    expect(wrongSize.status).toBe(400);
    expect(message(wrongSize)).toContain(
      'native.imageKey: This image is 1199×628. It must be exactly 1200×628',
    );
    expect(
      message(await post({ logoKey: await upload(userId, await image(256, 200, 'png'), 'png') })),
    ).toContain('native.logoKey: This image is 256×200. It must be square (1:1)');
    expect(
      message(await post({ logoKey: await upload(userId, await image(100, 100, 'png'), 'png') })),
    ).toContain('between 128 and 512 pixels');
    expect(
      message(
        await post({ squareImageKey: await upload(userId, await image(1300, 1300), 'jpeg') }),
      ),
    ).toContain('native.squareImageKey: This image is 1300×1300');
    expect(
      message(await post({ imageKey: await upload(userId, await image(1200, 628, 'gif'), 'gif') })),
    ).toContain('Use a JPG, PNG or WebP image');
    expect(
      message(
        await post({ imageKey: await upload(userId, await animatedWebp(1200, 628), 'webp') }),
      ),
    ).toContain('Animated images cannot be used');
    const theirs = await upload(other.id, await image(1200, 628), 'jpeg');
    expect(message(await post({ imageKey: theirs }))).toContain('not uploaded from your account');
    expect(
      message(await post({ imageKey: 'creatives/images/native/2026/12/someone-main.jpg' })),
    ).toContain('native.imageKey');
    expect(message(await post({ headline: '<b>Sale</b>' }))).toContain('native.headline');

    // The size limit is the admin setting.
    await setBusiness({ nativeImageMaxBytes: 1_024 });
    const big = await post({});
    expect(message(big)).toContain('The limit is 1 KB');
    expect(await AdModel.countDocuments({})).toBe(0);
  });

  it('re-encodes every image, makes small copies and keeps them on edits', async () => {
    const { token, id: userId } = await advertiser();
    const campaignId = await draftNativeCampaign(token);
    const squareKey = await upload(userId, await image(800, 800, 'webp'), 'webp');
    const body = await nativeBody(userId, {
      squareImageKey: squareKey,
      headline: '  Silk   sarees  sale ',
    });
    const created = await request(app)
      .post(`/api/v1/advertiser/campaigns/${campaignId}/ads`)
      .set(bearer(token))
      .send(body);
    expect(created.status).toBe(201);
    const info = created.body.data;
    expect(info).toMatchObject({
      format: 'native',
      status: 'draft',
      altText: null,
      native: {
        headline: 'Silk sarees sale',
        ctaKey: 'shop_now',
        ctaLabel: 'Shop now',
        image: { width: 1200, height: 628, mime: 'image/jpeg' },
        squareImage: { width: 800, height: 800, mime: 'image/webp' },
        logo: { width: 256, height: 256, mime: 'image/png' },
      },
    });
    const ad = await AdModel.findById(info.id).lean();
    keepCopies(ad);
    const native = ad!.native!;
    // SEC-07: the stored main image is a clean copy, without the EXIF note.
    const main = await getObjectBuffer('public', native.image.file.key);
    expect((await sharp(main).metadata()).exif).toBeUndefined();
    expect(main.toString('latin1')).not.toContain('GPS 19.07N');
    expect(native.image.file.bytes).toBe(main.length);
    // Small copies, in their own folder.
    const sizes = { image: [600, 314], squareImage: [300, 300], logo: [96, 96] } as const;
    for (const kind of ['image', 'squareImage', 'logo'] as const) {
      const small = native[kind]!.small;
      expect(small.key).toMatch(
        new RegExp(
          `^creatives/images/native/\\d{4}/\\d{2}/[0-9a-f-]{36}-(main|square|logo)\\.(jpg|png|webp)$`,
        ),
      );
      const meta = await sharp(await getObjectBuffer('public', small.key)).metadata();
      expect([meta.width, meta.height]).toEqual(sizes[kind]);
    }

    // An edit that keeps the images does not process them again.
    const edited = await request(app)
      .put(`/api/v1/advertiser/ads/${info.id as string}`)
      .set(bearer(token))
      .send({ ...body, native: { ...body.native, body: 'New text, same images.' } });
    expect(edited.status).toBe(200);
    const after = await AdModel.findById(info.id).lean();
    expect(after!.native!.body).toBe('New text, same images.');
    expect(after!.native!.image.small.key).toBe(native.image.small.key);
    expect(after!.native!.logo.small.key).toBe(native.logo.small.key);
  });

  it('upload, submit and approve a native ad; a later change waits for review (NAT-01 done when)', async () => {
    const owner = await advertiser();
    const adminToken = await admin();
    const campaignId = await draftNativeCampaign(owner.token);
    const budget = await request(app)
      .patch(`/api/v1/advertiser/campaigns/${campaignId}`)
      .set(bearer(owner.token))
      .send({
        budget: {
          totalBudgetPaise: 5_00_000,
          dailyBudgetPaise: 50_000,
          pacing: 'asap',
          startAt: new Date(Date.now() - 60_000).toISOString(),
          endAt: null,
        },
        wizardStep: 'placement',
      });
    expect(budget.status).toBe(200);
    const body = await nativeBody(owner.id);
    const created = await request(app)
      .post(`/api/v1/advertiser/campaigns/${campaignId}/ads`)
      .set(bearer(owner.token))
      .send(body);
    expect(created.status).toBe(201);
    const adId = created.body.data.id as string;
    keepCopies(await AdModel.findById(adId).lean());

    const submitted = await request(app)
      .post(`/api/v1/advertiser/campaigns/${campaignId}/submit`)
      .set(bearer(owner.token));
    expect(submitted.status).toBe(200);
    expect((await AdModel.findById(adId).lean())?.status).toBe('pending_review');

    // The review queue filters by format and shows each image with its size (N6).
    const queue = await request(app)
      .get('/api/v1/admin/ads?view=review&format=native')
      .set(bearer(adminToken));
    expect(queue.status).toBe(200);
    expect(queue.body.data).toHaveLength(1);
    expect(queue.body.data[0]).toMatchObject({
      id: adId,
      format: 'native',
      native: {
        headline: 'Silk sarees for the festive season',
        image: {
          width: 1200,
          height: 628,
          smallUrl: expect.stringContaining('/creatives/images/native/'),
        },
        logo: { width: 256, height: 256 },
        squareImage: null,
      },
    });
    const banners = await request(app)
      .get('/api/v1/admin/ads?view=review&format=banner')
      .set(bearer(adminToken));
    expect(banners.body.data).toHaveLength(0);

    const approved = await request(app)
      .post(`/api/v1/admin/ads/${adId}/approve`)
      .set(bearer(adminToken))
      .send({});
    expect(approved.status).toBe(204);
    expect(await AdModel.findById(adId).lean()).toMatchObject({ status: 'approved' });
    expect((await CampaignModel.findById(campaignId).lean())?.status).toBe('active');
    expect(await AuditLogModel.countDocuments({ action: 'ad.approve' })).toBe(1);

    // It serves on a native unit.
    const pub = await publisherWithNativeUnit({ layout: 'in_feed', count: 1, label: 'sponsored' });
    await refreshSnapshot();
    const native = nativeAnswer(await serve(pub))!;
    expect(native.ads).toHaveLength(1);
    expect(native.ads[0]).toMatchObject({
      headline: 'Silk sarees for the festive season',
      ctaLabel: 'Shop now',
      imageSmallUrl: expect.stringContaining('/creatives/images/native/'),
    });
    expect(payloadOf(native.ads[0]!.token).a).toBe(adId);

    // A new headline waits for review; the approved one keeps serving.
    const changed = await request(app)
      .put(`/api/v1/advertiser/ads/${adId}`)
      .set(bearer(owner.token))
      .send({ ...body, native: { ...body.native, headline: 'Silk sarees, now 50% off' } });
    expect(changed.status).toBe(200);
    expect(changed.body.data).toMatchObject({
      status: 'approved',
      native: { headline: 'Silk sarees for the festive season' },
      pendingChange: { native: { headline: 'Silk sarees, now 50% off' } },
    });
    await refreshSnapshot();
    expect(nativeAnswer(await serve(pub))!.ads[0]!.headline).toBe(
      'Silk sarees for the festive season',
    );
    const changes = await request(app).get('/api/v1/admin/ads').set(bearer(adminToken));
    expect(changes.body.data[0]).toMatchObject({ id: adId, isChange: true });
    await request(app).post(`/api/v1/admin/ads/${adId}/approve`).set(bearer(adminToken)).send({});
    const live = await AdModel.findById(adId).lean();
    expect(live?.native?.headline).toBe('Silk sarees, now 50% off');
    expect(live?.pendingChange).toBeUndefined();
    await refreshSnapshot();
    expect(nativeAnswer(await serve(pub))!.ads[0]!.headline).toBe('Silk sarees, now 50% off');
  });
});

// ---------------------------------------------------------------------------------------------
// NAT-02: units
// ---------------------------------------------------------------------------------------------

describe.skipIf(!redisUp)('native units (NAT-02, plan 14 N7, N8)', () => {
  it('saves the layout, count, label and title, and only the sanitised CSS; audited', async () => {
    const pub = await publisherWithNativeUnit();
    const url = `/api/v1/publisher/sites/${pub.site._id.toString()}/units`;
    const created = await request(app)
      .post(url)
      .set(bearer(pub.token))
      .send({
        name: 'Recommended',
        format: 'native',
        placement: 'in_content',
        native: {
          layout: 'content_recommendation',
          title: 'From around the web',
          css: '.adsp-card  { border-radius : 8px ; color: #222 !important }\n.adsp-title{font-size:16px}',
        },
      });
    expect(created.status).toBe(201);
    expect(created.body.data).toMatchObject({
      format: 'native',
      sizes: [],
      native: {
        layout: 'content_recommendation',
        count: 4,
        label: 'sponsored',
        title: 'From around the web',
        css: '.adsp-card{border-radius:8px;color:#222}\n.adsp-title{font-size:16px}',
      },
    });
    const unitId = created.body.data.id as string;
    expect((await AdUnitModel.findById(unitId).lean())?.native?.css).toBe(
      '.adsp-card{border-radius:8px;color:#222}\n.adsp-title{font-size:16px}',
    );
    const audit = await AuditLogModel.findOne({ action: 'ad_unit.create' }).lean();
    expect(audit?.changes?.after).toMatchObject({
      native: { layout: 'content_recommendation', count: 4 },
    });

    // Bad CSS is refused as a whole, with the sanitiser's reasons.
    const bad = await request(app)
      .put(`/api/v1/publisher/units/${unitId}`)
      .set(bearer(pub.token))
      .send({
        name: 'Recommended',
        format: 'native',
        placement: 'in_content',
        native: {
          layout: 'in_feed',
          css: '.adsp-label{display:none} .adsp-card{background-color:url(x)}',
        },
      });
    expect(bad.status).toBe(400);
    expect(bad.body.error.details[0].path).toContain('native.css');
    expect(JSON.stringify(bad.body.error.details)).toContain('label');

    const edited = await request(app)
      .put(`/api/v1/publisher/units/${unitId}`)
      .set(bearer(pub.token))
      .send({
        name: 'Feed',
        format: 'native',
        placement: 'in_content',
        native: { layout: 'side_card', count: 2, label: 'ad' },
      });
    expect(edited.status).toBe(200);
    expect(edited.body.data.native).toEqual({
      layout: 'side_card',
      count: 2,
      label: 'ad',
      title: null,
      css: null,
    });
    const update = await AuditLogModel.findOne({ action: 'ad_unit.update' }).lean();
    expect(update?.changes?.before).toMatchObject({ native: { layout: 'content_recommendation' } });
    expect(update?.changes?.after).toMatchObject({ native: { layout: 'side_card', css: null } });

    // A native unit needs its settings; other formats cannot have them.
    const missing = await request(app)
      .post(url)
      .set(bearer(pub.token))
      .send({ name: 'Feed', format: 'native', placement: 'in_content' });
    expect(missing.status).toBe(400);
    const banner = await request(app)
      .post(url)
      .set(bearer(pub.token))
      .send({
        name: 'Banner',
        format: 'banner',
        sizes: ['300x250'],
        placement: 'sidebar',
        native: { layout: 'in_feed' },
      });
    expect(banner.status).toBe(400);
  });
});

// ---------------------------------------------------------------------------------------------
// S7: the switch and the floors in settings
// ---------------------------------------------------------------------------------------------

describe.skipIf(!redisUp)('nativeAdsEnabled and native settings (plan 14 S7, N5)', () => {
  it('off: no new native campaigns or units, and native units answer "no ad"', async () => {
    const pub = await publisherWithNativeUnit(undefined, 'fallback_html');
    const live = await nativeCampaign();
    await refreshSnapshot();
    expect(nativeAnswer(await serve(pub))!.ads).toHaveLength(1);

    await setBusiness({ nativeAdsEnabled: false });
    const off = await serve(pub);
    expect(off).toEqual({
      fill: false,
      noFill: { behavior: 'fallback_html', html: '<b>Ours</b>' },
      reason: 'native_disabled',
    });
    // Test cards too.
    expect(await serve(pub, { test: true })).toMatchObject({
      fill: false,
      reason: 'native_disabled',
    });

    const campaign = await request(app)
      .post('/api/v1/advertiser/campaigns')
      .set(bearer(live.advertiser.token))
      .send({ name: 'Another native', format: 'native', pricingModel: 'cpc', bidPaise: 300 });
    expect(campaign.status).toBe(400);
    expect(campaign.body.error.message).toBe('Native ads are not available right now');
    // Duplicating a native campaign is a new native campaign too.
    const copy = await request(app)
      .post(`/api/v1/advertiser/campaigns/${live.campaign._id.toString()}/duplicate`)
      .set(bearer(live.advertiser.token));
    expect(copy.status).toBe(400);
    // Banner campaigns are not affected.
    const banner = await request(app)
      .post('/api/v1/advertiser/campaigns')
      .set(bearer(live.advertiser.token))
      .send({ name: 'Banner', format: 'banner', pricingModel: 'cpm', bidPaise: 2_000 });
    expect(banner.status).toBe(201);
    const unit = await request(app)
      .post(`/api/v1/publisher/sites/${pub.site._id.toString()}/units`)
      .set(bearer(pub.token))
      .send({
        name: 'Feed 2',
        format: 'native',
        placement: 'in_content',
        native: { layout: 'in_feed' },
      });
    expect(unit.status).toBe(400);
    const limits = await request(app)
      .get('/api/v1/advertiser/campaigns/limits')
      .set(bearer(live.advertiser.token));
    expect(limits.body.data.nativeAdsEnabled).toBe(false);

    // Existing native units can still be edited, and serve again when the switch is back on.
    const edit = await request(app)
      .put(`/api/v1/publisher/units/${pub.unit._id.toString()}`)
      .set(bearer(pub.token))
      .send({
        name: 'Feed renamed',
        format: 'native',
        placement: 'in_content',
        native: { layout: 'in_feed' },
      });
    expect(edit.status).toBe(200);
    await setBusiness({ nativeAdsEnabled: true });
    expect(nativeAnswer(await serve(pub))!.ads).toHaveLength(1);
  });

  it('an admin changes the native floors and image limit in settings', async () => {
    const adminToken = await admin();
    const all = await request(app).get('/api/v1/admin/settings').set(bearer(adminToken));
    const current = { body: { data: all.body.data[0] as { version: number; values: object } } };
    expect(current.body.data.values).toMatchObject({
      floorNativeCpmPaise: 2_000,
      floorNativeCpcPaise: 250,
      nativeImageMaxBytes: 300 * 1024,
      nativeAdsEnabled: true,
    });
    const saved = await request(app)
      .put('/api/v1/admin/settings/business')
      .set(bearer(adminToken))
      .send({
        version: current.body.data.version,
        values: {
          ...current.body.data.values,
          floorNativeCpcPaise: 400,
          nativeImageMaxBytes: 200 * 1024,
        },
      });
    expect(saved.status).toBe(200);
    const tooBig = await request(app)
      .put('/api/v1/admin/settings/business')
      .set(bearer(adminToken))
      .send({
        version: saved.body.data.version,
        values: { ...saved.body.data.values, nativeImageMaxBytes: 501 * 1024 },
      });
    expect(tooBig.status).toBe(400);
    expect(tooBig.body.error.details[0].path).toBe('nativeImageMaxBytes');

    const { token } = await advertiser();
    const low = await request(app)
      .post('/api/v1/advertiser/campaigns')
      .set(bearer(token))
      .send({ name: 'Festive native', format: 'native', pricingModel: 'cpc', bidPaise: 399 });
    expect(low.body.error.details[0].message).toContain('₹4');
    const limits = await request(app).get('/api/v1/advertiser/campaigns/limits').set(bearer(token));
    expect(limits.body.data).toMatchObject({
      floors: { nativeCpcPaise: 400 },
      nativeImageMaxBytes: 200 * 1024,
    });
  });
});

// ---------------------------------------------------------------------------------------------
// N9, N10: several ads in one answer, a token per card, billing per card
// ---------------------------------------------------------------------------------------------

describe.skipIf(!redisUp)('several ads in one answer (plan 14 N9)', () => {
  it('four cards come from different campaigns and advertisers, within budgets and caps', async () => {
    const pub = await publisherWithNativeUnit({ layout: 'in_feed', count: 4, label: 'sponsored' });
    const twoCampaigns = await advertiser();
    const a1 = await nativeCampaign({ advertiser: twoCampaigns, bidPaise: 9_000 });
    const a2 = await nativeCampaign({ advertiser: twoCampaigns, bidPaise: 8_000 });
    const b = await nativeCampaign({ bidPaise: 3_000, ads: 3 });
    const broke = await nativeCampaign({ bidPaise: 9_500, walletPaise: 0 });
    const capped = await nativeCampaign({
      bidPaise: 9_900,
      frequencyCap: { count: 1, periodHours: 24 },
    });
    const e = await nativeCampaign({ bidPaise: 2_500 });
    await refreshSnapshot();
    const fp = 'person-cap-1';
    await recordCapImpression(
      capped.campaign._id.toString(),
      personKey(fp, VISITOR_IP, DESKTOP_UA),
      { count: 1, periodHours: 24 },
    );

    for (let i = 0; i < 10; i += 1) {
      const native = nativeAnswer(await serve(pub, { fp }, VISITOR_IP))!;
      const payloads = native.ads.map((card) => payloadOf(card.token));
      // Advertiser A's two campaigns never both show; the empty wallet and the cap leave two out.
      expect(native.ads).toHaveLength(3);
      expect(new Set(payloads.map((p) => p.c)).size).toBe(3);
      expect(new Set(payloads.map((p) => p.v)).size).toBe(3);
      const campaigns = payloads.map((p) => p.c);
      expect(campaigns[0]).toBe(a1.campaign._id.toString()); // best eCPM first
      expect(campaigns).not.toContain(a2.campaign._id.toString());
      expect(campaigns).not.toContain(broke.campaign._id.toString());
      expect(campaigns).not.toContain(capped.campaign._id.toString());
      expect(campaigns.slice(1).sort()).toEqual(
        [b.campaign._id.toString(), e.campaign._id.toString()].sort(),
      );
      // One impression id per card.
      expect(new Set(payloads.map((p) => p.i)).size).toBe(3);
    }
    // Another person is not capped: the capped campaign comes first.
    const other = nativeAnswer(await serve(pub, { fp: 'person-2' }, '49.36.99.1'))!;
    expect(other.ads).toHaveLength(4);
    expect(payloadOf(other.ads[0]!.token).c).toBe(capped.campaign._id.toString());
  });

  it("fewer eligible ads give fewer cards; none gives the unit's no-fill", async () => {
    const pub = await publisherWithNativeUnit(
      { layout: 'in_feed', count: 4, label: 'sponsored' },
      'blank',
    );
    await refreshSnapshot();
    // No house ad for native units (N7), even with `blank`.
    expect(await serve(pub)).toMatchObject({
      fill: false,
      noFill: { behavior: 'blank' },
      reason: 'no_eligible_ads',
    });
    await nativeCampaign({ ads: 3 });
    await refreshSnapshot();
    expect(nativeAnswer(await serve(pub))!.ads).toHaveLength(1);
  });

  it("keeps each person's A/B variant", async () => {
    const pub = await publisherWithNativeUnit({ layout: 'in_feed', count: 2, label: 'sponsored' });
    const live = await nativeCampaign({ ads: 3 });
    const experiment = await ExperimentModel.create({
      advertiserId: live.advertiser.user._id,
      campaignId: live.campaign._id,
      name: 'Headlines',
      variants: [
        { label: 'A', adId: live.ads[0]!._id },
        { label: 'B', adId: live.ads[1]!._id },
      ],
      goal: 'ctr',
      status: 'running',
      epoch: 1,
      epochStartedAt: new Date(),
      startedAt: new Date(),
    });
    await refreshSnapshot();
    const variants = new Set<string>();
    for (let i = 0; i < 12; i += 1) {
      const fp = `person-${i.toString()}`;
      const expected = variantFor(
        {
          id: experiment._id.toString(),
          epoch: 1,
          adIds: [live.ads[0]!._id.toString(), live.ads[1]!._id.toString()],
        },
        personKey(fp, VISITOR_IP, DESKTOP_UA),
      );
      for (let repeat = 0; repeat < 2; repeat += 1) {
        const card = nativeAnswer(await serve(pub, { fp }, VISITOR_IP))!.ads[0]!;
        const payload = payloadOf(card.token);
        expect(payload.a).toBe(expected);
        expect(payload).toMatchObject({ x: experiment._id.toString(), e: 1 });
      }
      variants.add(expected!);
    }
    // The third ad is not in the test, so it never shows while the test runs.
    expect(variants.has(live.ads[2]!._id.toString())).toBe(false);
    expect(variants.size).toBe(2);
  });
});

describe.skipIf(!redisUp)('a token per card and billing per card (plan 14 N10, N13, N14)', () => {
  it('each card has its own signed token and is billed on its own', async () => {
    const pub = await publisherWithNativeUnit({ layout: 'side_card', count: 2, label: 'ad' });
    const first = await nativeCampaign({ pricingModel: 'cpm', bidPaise: 4_000 });
    const second = await nativeCampaign({ pricingModel: 'cpc', bidPaise: 500 });
    await refreshSnapshot();
    const answer = await serve(pub, {}, VISITOR_IP);
    expect(answer).toMatchObject({ token: null, clickUrl: null, rules: { viewableMs: 1_000 } });
    const native = nativeAnswer(answer)!;
    expect(native).toMatchObject({ layout: 'side_card', label: 'ad', title: null, css: null });
    const [cpmCard, cpcCard] = native.ads;
    const cpm = payloadOf(cpmCard!.token);
    const cpc = payloadOf(cpcCard!.token);
    expect(cpm).toMatchObject({
      c: first.campaign._id.toString(),
      a: first.ads[0]!._id.toString(),
      f: 'native',
      z: 'native:side_card',
      k: 'paid',
      m: 'cpm',
    });
    expect(cpc).toMatchObject({ c: second.campaign._id.toString(), m: 'cpc', f: 'native' });
    expect(cpm.i).not.toBe(cpc.i);
    expect(cpmCard!.clickUrl).toContain(encodeURIComponent(cpmCard!.token));

    // Both render, both become viewable: the CPM card pays for its viewable impression.
    const t0 = Date.now();
    await processEvents(
      job([
        { token: cpmCard!.token, type: 'rendered' },
        { token: cpcCard!.token, type: 'rendered' },
      ]),
      getRedis(),
      t0,
    );
    const viewable = await processEvents(
      job(
        [
          { token: cpmCard!.token, type: 'viewable' },
          { token: cpcCard!.token, type: 'viewable' },
          { token: cpmCard!.token, type: 'viewable' },
        ],
        t0 + 1_500,
      ),
      getRedis(),
      t0 + 1_500,
    );
    expect(viewable).toMatchObject({ stored: 2, billed: 1, dropped: 1 });
    // A click on the CPC card pays for that card only.
    const click = await processEvents(
      job([{ token: cpcCard!.token, type: 'click' }]),
      getRedis(),
      t0 + 3_000,
    );
    expect(click).toMatchObject({ stored: 1, billed: 1 });

    const events = await EventModel.find({}).lean();
    const billed = events.filter((event) => event.billable);
    expect(
      billed.map((event) => [String(event.campaignId), event.type, event.costMicros]).sort(),
    ).toEqual(
      [
        [first.campaign._id.toString(), 'viewable', chargeMicros('cpm', 4_000)],
        [second.campaign._id.toString(), 'click', chargeMicros('cpc', 500)],
      ].sort(),
    );
    expect(new Set(events.map((event) => event.impressionId)).size).toBe(2);

    // The click redirect of each card goes to its own ad's landing page.
    const res = await request(app).get(
      new URL(cpcCard!.clickUrl).pathname + new URL(cpcCard!.clickUrl).search,
    );
    expect(res.status).toBe(302);
    expect(res.headers.location).toContain('shop0.example/offer');
    expect(res.headers.location).toContain(second.campaign._id.toString());
  });

  it('test mode fills the unit with test cards that are never billed', async () => {
    const pub = await publisherWithNativeUnit({
      layout: 'content_recommendation',
      count: 3,
      label: 'sponsored',
      title: 'More stories',
    });
    await refreshSnapshot();
    const answer = await serve(pub, { test: true }, VISITOR_IP);
    expect(answer).toMatchObject({ fill: true, kind: 'test', format: 'native' });
    const native = nativeAnswer(answer)!;
    expect(native.title).toBe('More stories');
    expect(native.ads).toHaveLength(3);
    for (const card of native.ads) {
      expect(card.imageUrl).toMatch(/\/ad\/v1\/house\/native\.svg\?test=1$/);
      expect(payloadOf(card.token)).toMatchObject({ k: 'test', c: '', f: 'native' });
    }
    const result = await processEvents(
      job(native.ads.map((card) => ({ token: card.token, type: 'viewable' as const }))),
      getRedis(),
    );
    expect(result).toMatchObject({ stored: 0, billed: 0, dropped: 3 });
    const svg = await request(app).get('/ad/v1/house/native.svg?test=1');
    expect(svg.status).toBe(200);
    expect(svg.headers['content-type']).toContain('image/svg+xml');
    const text = Buffer.isBuffer(svg.body) ? svg.body.toString('utf8') : String(svg.text);
    expect(text).toContain('width="1200" height="628"');
    expect((await request(app).get('/ad/v1/house/native-logo.svg')).status).toBe(200);
  });
});
