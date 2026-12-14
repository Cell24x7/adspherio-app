/**
 * Campaigns, ads, review and admin oversight (CMP-01..07, CRE-01..03, REV-01, ADM-04; plan 06).
 * Needs S3 storage and Redis (uploads); skipped without them, like the uploads tests.
 */
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { crc32, deflateSync } from 'node:zlib';

import { AccountStatus, CampaignStatus, Role } from '@adspherio/shared';
import mongoose from 'mongoose';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { env } from '@/config/env';
import { Migrator } from '@/db/migrator';
import { MediaError } from '@/lib/ffmpeg';
import { closeRedis } from '@/lib/redis';
import { closeStorage, deleteObject, putObject } from '@/lib/storage';
import { MIGRATIONS } from '@/migrations';
import { AdModel } from '@/modules/ads/ad.model';
import { processVideo, setMediaToolsForTests } from '@/modules/ads/media.service';
import { startSession } from '@/modules/auth/auth.service';
import { AuditLogModel } from '@/modules/audit/auditLog.model';
import { CampaignModel, type Campaign } from '@/modules/campaigns/campaign.model';
import { campaignsDailyReset, campaignsTick } from '@/modules/campaigns/campaign.jobs';
import { approxDailyImpressions, roughly } from '@/modules/campaigns/directory.service';
import { CAMPAIGN_TRANSITIONS, canMove } from '@/modules/campaigns/campaign.status';
import { GeoCityModel } from '@/modules/geo/geoCity.model';
import { GeoPincodeModel } from '@/modules/geo/geoPincode.model';
import { NotificationModel } from '@/modules/notifications/notification.model';
import { SiteModel, type Site } from '@/modules/sites/site.model';
import { UnitStatsDailyModel } from '@/modules/stats/unitStatsDaily.model';
import { rememberUploadOwner } from '@/modules/uploads/uploads.owners';

import { queuedMedia } from './helpers/emailQueueMock';
import { isReachable, warnSkipped } from './helpers/services';
import {
  createUser,
  lastEmail,
  resetTestDb,
  startTestDb,
  stopTestDb,
  testApp,
} from './helpers/testApp';

vi.mock('@/jobs/queues', async (importOriginal) =>
  (await import('./helpers/emailQueueMock')).mockEmailQueue(await importOriginal()),
);

const s3Up = await isReachable(env.S3_ENDPOINT, 9000);
if (!s3Up) warnSkipped('S3 storage', env.S3_ENDPOINT);
const redisUp = await isReachable(env.REDIS_URL, 6379);
if (!redisUp) warnSkipped('Redis', env.REDIS_URL);
const servicesUp = s3Up && redisUp;
let ffmpegUp = true;
try {
  execFileSync(env.FFMPEG_PATH, ['-version'], { stdio: 'ignore' });
} catch {
  ffmpegUp = false;
  warnSkipped('ffmpeg', env.FFMPEG_PATH);
}

const app = testApp();
const ctx = { actorRole: 'system' as const, ip: '127.0.0.1', ipHash: 'x', userAgent: 'test' };
const bearer = (token: string) => ({ Authorization: `Bearer ${token}` });
const DAY = 86_400_000;
const stored: string[] = [];

/** A real PNG of the given size (all black). */
function png(width: number, height: number): Buffer {
  const chunk = (type: string, data: Buffer) => {
    const length = Buffer.alloc(4);
    length.writeUInt32BE(data.length);
    const body = Buffer.concat([Buffer.from(type, 'ascii'), data]);
    const crc = Buffer.alloc(4);
    crc.writeUInt32BE(crc32(body));
    return Buffer.concat([length, body, crc]);
  };
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header[8] = 8; // bit depth
  header[9] = 2; // RGB
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk('IHDR', header),
    chunk('IDAT', deflateSync(Buffer.alloc((width * 3 + 1) * height))),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

/** Stores a file as if the user uploaded and confirmed it (FND-07). */
async function uploaded(userId: string, body: Buffer, mime: string, folder: 'images' | 'videos') {
  const ext = mime === 'image/png' ? 'png' : 'mp4';
  const key = `creatives/${folder}/test/${randomUUID()}.${ext}`;
  await putObject('public', key, body, mime);
  await rememberUploadOwner(key, userId, true);
  stored.push(key);
  return key;
}

let videoDir = '';
let sixSecondVideo: Buffer = Buffer.alloc(0);

beforeAll(async () => {
  await startTestDb();
  if (ffmpegUp) {
    videoDir = mkdtempSync(join(tmpdir(), 'adspherio-test-video-'));
    const out = join(videoDir, 'six.mp4');
    execFileSync(env.FFMPEG_PATH, [
      '-v',
      'error',
      '-y',
      '-f',
      'lavfi',
      '-i',
      'testsrc=size=640x360:rate=15',
      '-t',
      '6',
      '-c:v',
      'libx264',
      '-pix_fmt',
      'yuv420p',
      out,
    ]);
    sixSecondVideo = readFileSync(out);
  }
}, 120_000);
afterAll(async () => {
  if (s3Up)
    await Promise.all(stored.map((key) => deleteObject('public', key).catch(() => undefined)));
  if (videoDir) rmSync(videoDir, { recursive: true, force: true });
  closeStorage();
  await closeRedis();
  await stopTestDb();
});
beforeEach(async () => {
  await resetTestDb();
  queuedMedia.length = 0;
  await new Migrator(mongoose.connection.db!, mongoose.connection.getClient(), MIGRATIONS).up();
  await GeoCityModel.create({
    code: 'gn-1259229',
    countryCode: 'IN',
    stateCode: 'MH',
    name: 'Pune',
    nameLower: 'pune',
    location: { type: 'Point', coordinates: [73.85535, 18.51957] },
  });
  await GeoPincodeModel.create({ pincode: '411001', stateCode: 'MH', cityCode: 'gn-1259229' });
});

async function advertiser(email = `adv-${randomUUID()}@example.com`) {
  const user = await createUser({ email, role: Role.Advertiser });
  return { user, id: user._id.toString(), token: (await startSession(user, ctx)).accessToken };
}

async function admin() {
  const user = await createUser({
    email: `admin-${randomUUID()}@example.com`,
    role: Role.Admin,
    twoFactorSecret: 'JBSWY3DPEHPK3PXP',
  });
  return (await startSession(user, ctx)).accessToken;
}

const basics = { name: 'Diwali Sale', format: 'banner', pricingModel: 'cpm', bidPaise: 2_000 };
const budget = (start = new Date(Date.now() - 60_000), end: Date | null = null) => ({
  totalBudgetPaise: 5_00_000,
  dailyBudgetPaise: 50_000,
  pacing: 'even',
  startAt: start.toISOString(),
  endAt: end ? end.toISOString() : null,
});

async function bannerAd(userId: string, overrides: Record<string, unknown> = {}) {
  return {
    format: 'banner',
    name: 'Diwali 40% off',
    landingUrl: 'https://shop.example/diwali',
    categorySlug: 'fashion',
    altText: 'Diwali sale',
    policyAccepted: true,
    banners: [
      { size: '300x250', fileKey: await uploaded(userId, png(300, 250), 'image/png', 'images') },
    ],
    ...overrides,
  };
}

/** A banner campaign with one ad, ready to submit. */
async function draftWithAd(token: string, userId: string, start?: Date) {
  const created = await request(app)
    .post('/api/v1/advertiser/campaigns')
    .set(bearer(token))
    .send(basics);
  expect(created.status).toBe(201);
  const id = created.body.data.id as string;
  const saved = await request(app)
    .patch(`/api/v1/advertiser/campaigns/${id}`)
    .set(bearer(token))
    .send({ budget: budget(start), wizardStep: 'placement' });
  expect(saved.status).toBe(200);
  const ad = await request(app)
    .post(`/api/v1/advertiser/campaigns/${id}/ads`)
    .set(bearer(token))
    .send(await bannerAd(userId));
  expect(ad.status).toBe(201);
  return { campaignId: id, adId: ad.body.data.id as string };
}

describe('campaign statuses (CMP-01)', () => {
  it('allows only the listed changes, and nothing leaves completed or stopped', () => {
    const all = Object.keys(CAMPAIGN_TRANSITIONS) as CampaignStatus[];
    expect(all).toHaveLength(Object.values(CampaignStatus).length);
    for (const from of all) {
      for (const to of all) {
        expect(canMove(from, to)).toBe(CAMPAIGN_TRANSITIONS[from].includes(to));
      }
    }
    expect(CAMPAIGN_TRANSITIONS.completed).toEqual([]);
    expect(CAMPAIGN_TRANSITIONS.stopped).toEqual([]);
    expect(canMove('draft', 'active')).toBe(false);
    expect(canMove('pending_review', 'active')).toBe(true);
    expect(canMove('paused', 'active')).toBe(true);
    expect(canMove('paused_by_admin', 'paused')).toBe(false);
  });
});

describe.skipIf(!servicesUp)('wizard drafts and submit (CMP-02)', () => {
  it('checks every step, keeps the draft, and sends the ads for review', async () => {
    const { token, id: userId } = await advertiser();
    const adminToken = await admin();

    const low = await request(app)
      .post('/api/v1/advertiser/campaigns')
      .set(bearer(token))
      .send({ ...basics, bidPaise: 100 });
    expect(low.status).toBe(400);
    expect(low.body.error.details[0]).toMatchObject({ path: 'basics.bidPaise' });
    const wrongPricing = await request(app)
      .post('/api/v1/advertiser/campaigns')
      .set(bearer(token))
      .send({ ...basics, pricingModel: 'cpv' });
    expect(wrongPricing.status).toBe(400);

    const created = await request(app)
      .post('/api/v1/advertiser/campaigns')
      .set(bearer(token))
      .send(basics);
    expect(created.body.data).toMatchObject({
      status: 'draft',
      wizardStep: 'ads',
      bidPaise: 2_000,
    });
    const id = created.body.data.id as string;
    const patch = (body: object) =>
      request(app).patch(`/api/v1/advertiser/campaigns/${id}`).set(bearer(token)).send(body);

    expect((await patch({ budget: { ...budget(), dailyBudgetPaise: 6_00_000 } })).status).toBe(400);
    const tooSmall = await patch({
      budget: { ...budget(), totalBudgetPaise: 50_000, dailyBudgetPaise: 50_000 },
    });
    expect(tooSmall.status).toBe(400);
    expect(tooSmall.body.error.details[0].message).toContain('at least');
    expect(
      (await patch({ placement: { type: 'categories', categorySlugs: ['no-such'] } })).status,
    ).toBe(400);
    expect((await patch({ placement: { type: 'sites', siteIds: [] } })).status).toBe(400);

    const contradiction = await patch({
      targeting: {
        geoInclude: [{ level: 'city', code: 'gn-1259229', label: 'Pune' }],
        geoExclude: [{ level: 'state', code: 'IN-MH', label: 'Maharashtra' }],
      },
    });
    expect(contradiction.status).toBe(400);
    expect(contradiction.body.error.details[0].message).toBe(
      'Excluding Maharashtra removes Pune, which you included',
    );
    const unknownPlace = await patch({
      targeting: { geoInclude: [{ level: 'pincode', code: '999999', label: '999999' }] },
    });
    expect(unknownPlace.status).toBe(400);

    const saved = await patch({
      budget: budget(),
      placement: { type: 'all', excludedCategorySlugs: ['games'] },
      targeting: {
        geoInclude: [{ level: 'country', code: 'IN', label: 'India' }],
        geoExclude: [
          { level: 'pincode', code: '411001', label: '411001' },
          {
            level: 'radius',
            center: { lat: 19.07, lng: 72.88 },
            radiusKm: 10,
            label: 'Mumbai + 10 km',
          },
        ],
        devices: ['mobile'],
        languages: ['hi', 'en'],
        dayParts: [{ days: [1, 2, 3, 4, 5], startMinute: 540, endMinute: 1_080 }],
        frequencyCap: { count: 3, periodHours: 24 },
      },
      wizardStep: 'review',
    });
    expect(saved.status).toBe(200);
    expect(saved.body.data).toMatchObject({
      wizardStep: 'review',
      placement: { type: 'all', excludedCategorySlugs: ['games'] },
      targeting: {
        geoExclude: [
          { level: 'pincode', code: '411001' },
          { level: 'radius', center: { lat: 19.07, lng: 72.88 }, radiusKm: 10 },
        ],
        frequencyCap: { count: 3, periodHours: 24 },
      },
    });

    // The panel sends back the placement it got, with the read-only `channelsSet` (plan 15).
    expect(saved.body.data.placement).toMatchObject({
      channels: ['web', 'app'],
      channelsSet: true,
    });
    const resent = await patch({ placement: saved.body.data.placement });
    expect(resent.status).toBe(200);
    const stored = await CampaignModel.findById(id).lean();
    expect(stored?.placement).not.toHaveProperty('channelsSet');

    // Submit needs an ad.
    const noAds = await request(app)
      .post(`/api/v1/advertiser/campaigns/${id}/submit`)
      .set(bearer(token));
    expect(noAds.status).toBe(400);
    expect(noAds.body.error.message).toBe('Add at least one ad');

    // Banner checks: exact size, own upload, https.
    const wrongSize = await request(app)
      .post(`/api/v1/advertiser/campaigns/${id}/ads`)
      .set(bearer(token))
      .send(
        await bannerAd(userId, {
          banners: [
            {
              size: '300x250',
              fileKey: await uploaded(userId, png(300, 251), 'image/png', 'images'),
            },
          ],
        }),
      );
    expect(wrongSize.status).toBe(400);
    expect(wrongSize.body.error.details[0]).toMatchObject({
      path: 'banners.0.fileKey',
      message: 'This image is 300×251. It must be exactly 300×250',
    });
    const other = await advertiser();
    const stolen = await request(app)
      .post(`/api/v1/advertiser/campaigns/${id}/ads`)
      .set(bearer(token))
      .send(
        await bannerAd(userId, {
          banners: [
            {
              size: '300x250',
              fileKey: await uploaded(other.id, png(300, 250), 'image/png', 'images'),
            },
          ],
        }),
      );
    expect(stolen.status).toBe(400);
    expect(
      (
        await request(app)
          .post(`/api/v1/advertiser/campaigns/${id}/ads`)
          .set(bearer(token))
          .send(await bannerAd(userId, { landingUrl: 'http://shop.example' }))
      ).status,
    ).toBe(400);
    expect(
      (
        await request(app)
          .post(`/api/v1/advertiser/campaigns/${id}/ads`)
          .set(bearer(token))
          .send(await bannerAd(userId, { policyAccepted: false }))
      ).status,
    ).toBe(400);

    const ad = await request(app)
      .post(`/api/v1/advertiser/campaigns/${id}/ads`)
      .set(bearer(token))
      .send(
        await bannerAd(userId, {
          banners: [
            {
              size: '300x250',
              fileKey: await uploaded(userId, png(300, 250), 'image/png', 'images'),
            },
            {
              size: '728x90',
              fileKey: await uploaded(userId, png(728, 90), 'image/png', 'images'),
            },
          ],
        }),
      );
    expect(ad.status).toBe(201);
    expect(ad.body.data).toMatchObject({
      status: 'draft',
      landingDomain: 'shop.example',
      banners: [
        { size: '300x250', width: 300 },
        { size: '728x90', height: 90 },
      ],
    });
    expect(ad.body.data.landingUrl).toBe(
      `https://shop.example/diwali?utm_source=adspherio&utm_medium=banner&utm_campaign=${id}`,
    );

    const submitted = await request(app)
      .post(`/api/v1/advertiser/campaigns/${id}/submit`)
      .set(bearer(token));
    expect(submitted.status).toBe(200);
    expect(submitted.body.data).toMatchObject({
      status: 'pending_review',
      ads: { total: 1, pendingReview: 1 },
    });
    expect(
      await NotificationModel.countDocuments({ type: 'admin.ad_review_needed' }),
    ).toBeGreaterThan(0);

    // Format and pricing are fixed now.
    expect(
      (await patch({ basics: { ...basics, pricingModel: 'cpc', bidPaise: 500 } })).status,
    ).toBe(400);
    // The queue shows it.
    const queue = await request(app).get('/api/v1/admin/ads').set(bearer(adminToken));
    expect(queue.body.data).toHaveLength(1);
    expect(queue.body.data[0]).toMatchObject({ name: 'Diwali 40% off', isChange: false });
  });

  it('other advertisers get 404 and publishers 403', async () => {
    const owner = await advertiser();
    const { campaignId, adId } = await draftWithAd(owner.token, owner.id);
    const other = await advertiser();
    expect(
      (
        await request(app)
          .get(`/api/v1/advertiser/campaigns/${campaignId}`)
          .set(bearer(other.token))
      ).status,
    ).toBe(404);
    expect(
      (await request(app).post(`/api/v1/advertiser/ads/${adId}/archive`).set(bearer(other.token)))
        .status,
    ).toBe(404);
    const publisher = await createUser({ role: Role.Publisher });
    const pubToken = (await startSession(publisher, ctx)).accessToken;
    expect(
      (await request(app).get('/api/v1/advertiser/campaigns').set(bearer(pubToken))).status,
    ).toBe(403);
    expect((await request(app).get('/api/v1/admin/ads').set(bearer(owner.token))).status).toBe(403);
  });
});

describe.skipIf(!servicesUp)('review: the campaign follows its ads (REV-01, A2)', () => {
  it('rejects, fixes, approves; then a change to the approved ad waits for review', async () => {
    const { token, id: userId, user } = await advertiser();
    const adminToken = await admin();
    const { campaignId, adId } = await draftWithAd(token, userId);
    await request(app).post(`/api/v1/advertiser/campaigns/${campaignId}/submit`).set(bearer(token));
    const campaignStatus = async () =>
      (await request(app).get(`/api/v1/advertiser/campaigns/${campaignId}`).set(bearer(token))).body
        .data.status as string;

    const rejected = await request(app)
      .post(`/api/v1/admin/ads/${adId}/reject`)
      .set(bearer(adminToken))
      .send({ reason: 'misleading', note: 'Remove "best price in India"' });
    expect(rejected.status).toBe(204);
    expect(await campaignStatus()).toBe('rejected');
    expect((await lastEmail(user.email, 'notification'))?.subject).toBe(
      'Diwali 40% off was not approved',
    );

    // Fixing the ad sends it (and the campaign) back to review.
    const fixed = await request(app)
      .put(`/api/v1/advertiser/ads/${adId}`)
      .set(bearer(token))
      .send(await bannerAd(userId, { name: 'Diwali 40% off (fixed)' }));
    expect(fixed.status).toBe(200);
    expect(fixed.body.data).toMatchObject({ status: 'pending_review', review: null });
    expect(await campaignStatus()).toBe('pending_review');

    const approved = await request(app)
      .post(`/api/v1/admin/ads/${adId}/approve`)
      .set(bearer(adminToken))
      .send({ categorySlug: 'shopping' });
    expect(approved.status).toBe(204);
    expect(await campaignStatus()).toBe('active');
    const ad = await AdModel.findById(adId).lean();
    expect(ad).toMatchObject({ status: 'approved', categorySlug: 'shopping' });
    expect(
      await NotificationModel.countDocuments({ userId: user._id, type: 'campaigns.started' }),
    ).toBe(1);

    // Edit the landing URL of the approved ad: it keeps running, the change waits.
    const liveUrl = ad!.landingUrl;
    const changed = await request(app)
      .put(`/api/v1/advertiser/ads/${adId}`)
      .set(bearer(token))
      .send({
        ...(await bannerAd(userId)),
        banners: ad!.banners.map((banner) => ({ size: banner.sizeKey, fileKey: banner.file.key })),
        landingUrl: 'https://shop.example/new-offer',
        categorySlug: 'shopping',
        name: 'Renamed at once',
      });
    expect(changed.status).toBe(200);
    expect(changed.body.data).toMatchObject({
      status: 'approved',
      name: 'Renamed at once',
      landingUrl: liveUrl,
      pendingChange: { landingDomain: 'shop.example' },
    });
    const queue = await request(app).get('/api/v1/admin/ads').set(bearer(adminToken));
    expect(queue.body.data).toHaveLength(1);
    expect(queue.body.data[0]).toMatchObject({ id: adId, isChange: true });

    // Reject the change: the approved version stays.
    await request(app)
      .post(`/api/v1/admin/ads/${adId}/reject`)
      .set(bearer(adminToken))
      .send({ reason: 'broken_link' });
    let after = await AdModel.findById(adId).lean();
    expect(after).toMatchObject({ status: 'approved', landingUrl: liveUrl });
    expect(after?.pendingChange).toBeUndefined();
    expect((await lastEmail(user.email, 'notification'))?.subject).toBe(
      'Your change to Renamed at once was not approved',
    );

    // Send it again and approve: the change is applied.
    await request(app)
      .put(`/api/v1/advertiser/ads/${adId}`)
      .set(bearer(token))
      .send({
        ...(await bannerAd(userId)),
        banners: ad!.banners.map((banner) => ({ size: banner.sizeKey, fileKey: banner.file.key })),
        landingUrl: 'https://shop.example/new-offer',
        categorySlug: 'shopping',
      });
    await request(app).post(`/api/v1/admin/ads/${adId}/approve`).set(bearer(adminToken)).send({});
    after = await AdModel.findById(adId).lean();
    expect(after?.landingUrl).toContain('https://shop.example/new-offer?utm_source=adspherio');
    expect(after?.pendingChange).toBeUndefined();
    expect(
      await AuditLogModel.countDocuments({
        action: mongoose.trusted({ $in: ['ad.approve', 'ad.reject', 'ad.reject_change'] }),
      }),
    ).toBe(4);
  });

  it('a future start makes the campaign scheduled; bulk approve reports what it could not do', async () => {
    const { token, id: userId } = await advertiser();
    const adminToken = await admin();
    const one = await draftWithAd(token, userId, new Date(Date.now() + 3 * DAY));
    const two = await draftWithAd(token, userId);
    await request(app)
      .post(`/api/v1/advertiser/campaigns/${one.campaignId}/submit`)
      .set(bearer(token));
    await request(app)
      .post(`/api/v1/advertiser/campaigns/${two.campaignId}/submit`)
      .set(bearer(token));
    const bulk = await request(app)
      .post('/api/v1/admin/ads/bulk-approve')
      .set(bearer(adminToken))
      .send({ ids: [one.adId, two.adId, new mongoose.Types.ObjectId().toString()] });
    expect(bulk.status).toBe(200);
    expect(bulk.body.data.approved).toEqual([one.adId, two.adId]);
    expect(bulk.body.data.failed).toHaveLength(1);
    expect((await CampaignModel.findById(one.campaignId).lean())?.status).toBe('scheduled');
    expect((await CampaignModel.findById(two.campaignId).lean())?.status).toBe('active');
  });
});

describe.skipIf(!servicesUp)('changes, duplicate and admin oversight (CMP-04, ADM-04)', () => {
  it('pauses, resumes, edits budgets and dates, duplicates and stops', async () => {
    const { token, id: userId } = await advertiser();
    const adminToken = await admin();
    const { campaignId, adId } = await draftWithAd(token, userId);
    await request(app).post(`/api/v1/advertiser/campaigns/${campaignId}/submit`).set(bearer(token));
    await request(app).post(`/api/v1/admin/ads/${adId}/approve`).set(bearer(adminToken)).send({});
    const url = `/api/v1/advertiser/campaigns/${campaignId}`;

    await CampaignModel.updateOne({ _id: campaignId }, { $set: { spentPaise: 2_00_000 } });
    const belowSpent = await request(app)
      .patch(url)
      .set(bearer(token))
      .send({
        budget: {
          ...budget(new Date((await CampaignModel.findById(campaignId).lean())!.schedule.startAt!)),
          totalBudgetPaise: 1_50_000,
        },
      });
    expect(belowSpent.status).toBe(400);
    expect(belowSpent.body.error.details[0].message).toContain('already spent');
    const moveStart = await request(app)
      .patch(url)
      .set(bearer(token))
      .send({ budget: budget(new Date(Date.now() + DAY)) });
    expect(moveStart.status).toBe(400);
    expect(moveStart.body.error.details[0].path).toBe('budget.startAt');

    const start = (await CampaignModel.findById(campaignId).lean())!.schedule.startAt!;
    const raised = await request(app)
      .patch(url)
      .set(bearer(token))
      .send({
        budget: { ...budget(start, new Date(Date.now() + 10 * DAY)), totalBudgetPaise: 9_00_000 },
        basics: { ...basics, bidPaise: 2_500, name: 'Diwali Sale v2' },
      });
    expect(raised.status).toBe(200);
    expect(raised.body.data).toMatchObject({
      totalBudgetPaise: 9_00_000,
      bidPaise: 2_500,
      name: 'Diwali Sale v2',
    });

    expect((await request(app).post(`${url}/pause`).set(bearer(token))).body.data.status).toBe(
      'paused',
    );
    expect((await request(app).post(`${url}/resume`).set(bearer(token))).body.data.status).toBe(
      'active',
    );

    const copy = await request(app).post(`${url}/duplicate`).set(bearer(token));
    expect(copy.status).toBe(201);
    expect(copy.body.data).toMatchObject({
      name: 'Copy of Diwali Sale v2',
      status: 'draft',
      ads: { draft: 1 },
    });

    // Admin pause: the advertiser cannot resume it; release puts it back.
    const pause = await request(app)
      .post(`/api/v1/admin/campaigns/${campaignId}/pause`)
      .set(bearer(adminToken))
      .send({ reason: 'Landing page down' });
    expect(pause.status).toBe(204);
    const resume = await request(app).post(`${url}/resume`).set(bearer(token));
    expect(resume.status).toBe(409);
    expect(resume.body.error.message).toContain('Contact support');
    expect(
      (
        await request(app)
          .post(`/api/v1/admin/campaigns/${campaignId}/release`)
          .set(bearer(adminToken))
      ).status,
    ).toBe(204);
    expect((await CampaignModel.findById(campaignId).lean())?.status).toBe('active');

    // Admin ad hold.
    await request(app)
      .post(`/api/v1/admin/ads/${adId}/pause`)
      .set(bearer(adminToken))
      .send({ reason: 'Wrong claims' });
    expect(
      (await request(app).post(`/api/v1/advertiser/ads/${adId}/resume`).set(bearer(token))).status,
    ).toBe(409);
    await request(app).post(`/api/v1/admin/ads/${adId}/release`).set(bearer(adminToken));
    expect((await AdModel.findById(adId).lean())?.status).toBe('approved');

    expect((await request(app).post(`${url}/stop`).set(bearer(token))).body.data.status).toBe(
      'stopped',
    );
    expect(
      (await request(app).patch(url).set(bearer(token)).send({ wizardStep: 'ads' })).status,
    ).toBe(409);
    const list = await request(app)
      .get('/api/v1/admin/campaigns?status=stopped')
      .set(bearer(adminToken));
    expect(list.body.data).toHaveLength(1);
    expect(list.body.data[0].advertiser.email).toContain('adv-');
  });

  it('deletes drafts only', async () => {
    const { token, id: userId } = await advertiser();
    const { campaignId } = await draftWithAd(token, userId);
    expect(
      (await request(app).delete(`/api/v1/advertiser/campaigns/${campaignId}`).set(bearer(token)))
        .status,
    ).toBe(204);
    expect(await AdModel.countDocuments({ campaignId })).toBe(0);
  });
});

describe('scheduled jobs (CMP-06)', () => {
  it('starts, completes and resets campaigns on time', async () => {
    const user = await createUser({ role: Role.Advertiser });
    const now = new Date();
    const base = {
      advertiserId: user._id,
      format: 'banner',
      pricingModel: 'cpm',
      bidPaise: 2_000,
      totalBudgetPaise: 5_00_000,
      dailyBudgetPaise: 50_000,
    };
    const [starting, ending, reset, later] = await CampaignModel.create([
      {
        ...base,
        name: 'Starts',
        status: 'scheduled',
        schedule: { startAt: new Date(now.getTime() - 1_000) },
      },
      {
        ...base,
        name: 'Ends',
        status: 'active',
        schedule: {
          startAt: new Date(now.getTime() - DAY),
          endAt: new Date(now.getTime() - 1_000),
        },
      },
      {
        ...base,
        name: 'Reset',
        status: 'daily_budget_reached',
        schedule: { startAt: new Date(now.getTime() - DAY) },
      },
      {
        ...base,
        name: 'Later',
        status: 'scheduled',
        schedule: { startAt: new Date(now.getTime() + DAY) },
      },
    ] as unknown as Campaign[]);
    expect(await campaignsTick(now)).toEqual({ started: 1, completed: 1 });
    expect(await campaignsDailyReset(now)).toEqual({ resumed: 1 });
    const status = async (id: mongoose.Types.ObjectId) =>
      (await CampaignModel.findById(id).lean())?.status;
    expect(await status(starting!._id)).toBe('active');
    expect(await status(ending!._id)).toBe('completed');
    expect(await status(reset!._id)).toBe('active');
    expect(await status(later!._id)).toBe('scheduled');
    expect(await NotificationModel.countDocuments({ type: 'campaigns.completed' })).toBe(1);
  });
});

describe('site directory (CMP-07)', () => {
  it('lists approved sites of active publishers only', async () => {
    const { token } = await advertiser();
    const active = await createUser({ role: Role.Publisher });
    const suspended = await createUser({ role: Role.Publisher, status: AccountStatus.Suspended });
    const site = (publisherId: mongoose.Types.ObjectId, domain: string, status: string) => ({
      publisherId,
      domain,
      name: domain,
      primaryCategory: 'sports',
      language: 'en',
      status,
      publicId: randomUUID().slice(0, 12),
      verification: { token: randomUUID() },
    });
    await SiteModel.create([
      site(active._id, 'cricket.example', 'approved'),
      site(active._id, 'pending.example', 'pending_approval'),
      site(suspended._id, 'gone.example', 'approved'),
    ] as unknown as Site[]);
    const res = await request(app)
      .get('/api/v1/advertiser/directory/sites?q=cricket')
      .set(bearer(token));
    expect(res.status).toBe(200);
    expect(res.body.data.map((row: { domain: string }) => row.domain)).toEqual(['cricket.example']);
    const all = await request(app)
      .get('/api/v1/advertiser/directory/sites?category=sports')
      .set(bearer(token));
    expect(all.body.meta.total).toBe(1);
  });

  it('shows approximate daily impressions once a site has a few days of traffic', async () => {
    expect([roughly(7), roughly(12_345), roughly(987), roughly(1_050)]).toEqual([
      7, 12_000, 990, 1_100,
    ]);
    const now = new Date('2026-12-08T06:30:00Z'); // 12:00 IST
    const busy = new mongoose.Types.ObjectId();
    const fresh = new mongoose.Types.ObjectId();
    const publisherId = new mongoose.Types.ObjectId();
    const row = (siteId: mongoose.Types.ObjectId, date: string, requests: number) => ({
      date,
      siteId,
      publisherId,
      adUnitId: new mongoose.Types.ObjectId(),
      requests,
    });
    await UnitStatsDailyModel.create([
      // Two units on one day count as one day.
      row(busy, '2026-12-05', 3_000),
      row(busy, '2026-12-05', 1_000),
      row(busy, '2026-12-06', 4_400),
      row(busy, '2026-12-07', 4_600),
      row(busy, '2026-12-08', 99_999), // today: not a full day yet
      row(busy, '2026-10-01', 99_999), // older than 30 days
      row(fresh, '2026-12-06', 500),
      row(fresh, '2026-12-07', 700),
    ]);
    const daily = await approxDailyImpressions([busy, fresh], now);
    expect(daily.get(busy.toString())).toBe(4_300);
    expect(daily.has(fresh.toString())).toBe(false);
  });
});

describe.skipIf(!servicesUp)('video ads (CRE-02)', () => {
  async function videoCampaign(token: string) {
    const res = await request(app)
      .post('/api/v1/advertiser/campaigns')
      .set(bearer(token))
      .send({ name: 'Video', format: 'video', pricingModel: 'cpv', bidPaise: 75 });
    return res.body.data.id as string;
  }

  it.skipIf(!ffmpegUp)('checks the video with ffmpeg and makes a poster', async () => {
    const { token, id: userId } = await advertiser();
    const campaignId = await videoCampaign(token);
    const key = await uploaded(userId, sixSecondVideo, 'video/mp4', 'videos');
    const created = await request(app)
      .post(`/api/v1/advertiser/campaigns/${campaignId}/ads`)
      .set(bearer(token))
      .send({
        format: 'video',
        name: 'Six seconds',
        landingUrl: 'https://shop.example',
        categorySlug: 'fashion',
        policyAccepted: true,
        videoKey: key,
        skippable: true,
        ctaText: 'Shop now',
      });
    expect(created.status).toBe(201);
    expect(created.body.data.video).toMatchObject({ processing: 'pending', skipAfterSeconds: 5 });
    expect(queuedMedia).toEqual([{ adId: created.body.data.id, target: 'live', key }]);

    expect(await processVideo(queuedMedia[0]!)).toEqual({ status: 'ready' });
    const ad = await AdModel.findById(created.body.data.id).lean();
    expect(ad?.video).toMatchObject({
      processing: 'ready',
      codec: 'h264',
      aspectRatio: '16:9',
      size: { width: 640, height: 360 },
    });
    expect(ad?.video?.durationMs).toBeGreaterThan(5_500);
    expect(ad?.video?.poster?.mime).toBe('image/jpeg');
    expect(ad?.video?.transcoded).toBeUndefined();
    if (ad?.video?.poster) stored.push(ad.video.poster.key);
    // A second run (retry) does nothing.
    expect(await processVideo(queuedMedia[0]!)).toEqual({ status: 'skipped' });
  });

  it('refuses a bad video with a clear reason, and a ready video goes to review by itself', async () => {
    const { token, id: userId } = await advertiser();
    const campaignId = await videoCampaign(token);
    await CampaignModel.updateOne({ _id: campaignId }, { $set: { status: 'pending_review' } });
    const make = async () => {
      const key = await uploaded(
        userId,
        Buffer.from('00000000ftypisom-not-really'),
        'video/mp4',
        'videos',
      );
      const res = await request(app)
        .post(`/api/v1/advertiser/campaigns/${campaignId}/ads`)
        .set(bearer(token))
        .send({
          format: 'video',
          name: `Ad ${key.slice(-8)}`,
          landingUrl: 'https://shop.example',
          categorySlug: 'fashion',
          policyAccepted: true,
          videoKey: key,
          skippable: false,
        });
      expect(res.body.data.status).toBe('draft');
      return { id: res.body.data.id as string, key };
    };
    const poster = async (_in: string, out: string) => {
      const { writeFile } = await import('node:fs/promises');
      await writeFile(out, Buffer.from([0xff, 0xd8, 0xff, 0xe0]));
    };

    const bad = await make();
    setMediaToolsForTests({
      probe: () =>
        Promise.resolve({
          codec: 'hevc',
          width: 1000,
          height: 900,
          durationMs: 90_000,
          container: 'mp4',
        }),
      poster,
      transcode720: () => Promise.reject(new MediaError('not used')),
    });
    const result = await processVideo({ adId: bad.id, target: 'live', key: bad.key });
    expect(result.status).toBe('failed');
    expect(result.problems).toEqual([
      'The video uses hevc. Use H.264 (MP4) or VP8/VP9 (WebM)',
      'The video is 90.0 s. The limit is 60 s',
      'The video is 1000×900. Use 16:9, 9:16 or 1:1',
    ]);

    const good = await make();
    const transcoded: string[] = [];
    setMediaToolsForTests({
      probe: () =>
        Promise.resolve({
          codec: 'vp9',
          width: 1920,
          height: 1080,
          durationMs: 15_000,
          container: 'webm',
        }),
      poster,
      transcode720: async (_in, out) => {
        transcoded.push(out);
        await poster(_in, out);
      },
    });
    try {
      expect((await processVideo({ adId: good.id, target: 'live', key: good.key })).status).toBe(
        'ready',
      );
    } finally {
      setMediaToolsForTests(null);
    }
    expect(transcoded).toHaveLength(1);
    const ad = await AdModel.findById(good.id).lean();
    expect(ad).toMatchObject({
      status: 'pending_review',
      video: { processing: 'ready', aspectRatio: '16:9' },
    });
    expect(ad?.video?.transcoded?.mime).toBe('video/mp4');
    for (const file of [ad?.video?.poster, ad?.video?.transcoded]) if (file) stored.push(file.key);
  });
});
