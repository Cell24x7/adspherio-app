/**
 * A/B testing (ABT-01..03, plan 13 Batch 1): the rules and status changes, the even split in the
 * ad server, the experiment on every event, the rollup, and the hourly winner check.
 */
import { AccountStatus, MICROS_PER_PAISE, Role } from '@adspherio/shared';
import { randomUUID } from 'node:crypto';
import { Types, trusted } from 'mongoose';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { env } from '@/config/env';
import type { EventsJobData } from '@/jobs/queues';
import { closeRedis, getRedis } from '@/lib/redis';
import { AdModel } from '@/modules/ads/ad.model';
import { approveAd, holdAd, releaseAd } from '@/modules/ads/adminAds.service';
import { archiveAd, pauseAd, resumeAd, updateAd } from '@/modules/ads/ad.service';
import { startSession } from '@/modules/auth/auth.service';
import { AuditLogModel } from '@/modules/audit/auditLog.model';
import { CampaignModel } from '@/modules/campaigns/campaign.model';
import { campaignsTick } from '@/modules/campaigns/campaign.jobs';
import { stopCampaign } from '@/modules/campaigns/campaign.service';
import { CategoryModel } from '@/modules/categories/category.model';
import { clickIdForImpression } from '@/modules/conversions/clickId';
import { processConversion } from '@/modules/conversions/conversion.processor';
import { ConversionGoalModel } from '@/modules/conversions/conversionGoal.model';
import { EventModel } from '@/modules/events/event.model';
import { processEvents } from '@/modules/events/event.processor';
import {
  checkExperiment,
  checkExperiments,
  declareWinner,
} from '@/modules/experiments/experiment.jobs';
import { followUpExperiment } from '@/modules/experiments/experiment.lifecycle';
import { ExperimentModel, type Experiment } from '@/modules/experiments/experiment.model';
import { evaluateEpoch } from '@/modules/experiments/experiment.results';
import { startExperiment, updateExperiment } from '@/modules/experiments/experiment.service';
import { reverseSiteTraffic } from '@/modules/fraud/fraud.service';
import { NotificationModel } from '@/modules/notifications/notification.model';
import { counterKeys } from '@/modules/serving/counters';
import { decide, type AdRequest } from '@/modules/serving/decide';
import { refreshSnapshot, resetSnapshotForTests } from '@/modules/serving/snapshot';
import { verifyAdToken } from '@/modules/serving/token';
import { ExperimentStatsDailyModel } from '@/modules/stats/experimentStatsDaily.model';
import { RollupStateModel } from '@/modules/stats/rollupState.model';
import { rebuildSiteStats, runRollup } from '@/modules/stats/rollup.service';

import {
  DESKTOP_UA,
  PAGE_URL,
  createLiveCampaign,
  createPublisherSite,
  type CampaignInput,
} from './helpers/serving';
import { isReachable, warnSkipped } from './helpers/services';
import { createUser, resetTestDb, startTestDb, stopTestDb, testApp } from './helpers/testApp';

vi.mock('@/jobs/queues', async (importOriginal) =>
  (await import('./helpers/emailQueueMock')).mockEmailQueue(await importOriginal()),
);

const redisUp = await isReachable(env.REDIS_URL, 6379);
if (!redisUp) warnSkipped('Redis', env.REDIS_URL);

const app = testApp();
const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const VISITOR_IP = '49.36.10.20';
const systemCtx = { actorRole: 'system' as const, ip: '127.0.0.1', ipHash: 'x', userAgent: 'test' };
const adminCtx = {
  actorRole: 'admin' as const,
  actorId: '65a000000000000000000001',
  ip: '127.0.0.1',
  ipHash: 'x',
  userAgent: 'test',
};

beforeAll(startTestDb, 120_000);
afterAll(async () => {
  await stopTestDb();
  if (redisUp) await closeRedis();
});
beforeEach(async () => {
  await resetTestDb();
  resetSnapshotForTests();
  if (redisUp) await getRedis().flushdb();
});

type Live = Awaited<ReturnType<typeof createLiveCampaign>>;

/** Another approved banner ad in the same campaign, with its own image. */
async function copyAd(live: Live, name: string, sizes: string[] = ['300x250']) {
  const source = live.ad.toObject();
  return AdModel.create({
    campaignId: source.campaignId,
    advertiserId: source.advertiserId,
    name,
    format: 'banner',
    status: 'approved',
    landingUrl: source.landingUrl,
    landingDomain: source.landingDomain,
    categorySlug: source.categorySlug,
    altText: source.altText,
    banners: sizes.map((size) => {
      const [width, height] = size.split('x').map(Number) as [number, number];
      return {
        sizeKey: size,
        size: { width, height },
        file: {
          bucket: 'public',
          key: `ads/${randomUUID()}.png`,
          url: `https://cdn.example/${name.replace(/\W/g, '')}-${size}.png`,
          mime: 'image/png',
          bytes: 1_000,
        },
      };
    }),
  });
}

/** A publisher site and a live campaign with `variants` approved ads (A first), plus `extra`. */
async function setUp(
  options: { variants?: number; extra?: number; campaign?: CampaignInput } = {},
) {
  const pub = await createPublisherSite();
  const live = await createLiveCampaign(options.campaign);
  await CategoryModel.updateOne(
    { slug: 'shopping' },
    { $setOnInsert: { name: 'Shopping' } },
    { upsert: true },
  );
  const ads = [live.ad];
  for (let i = 1; i < (options.variants ?? 2); i += 1)
    ads.push(await copyAd(live, `Banner ${String.fromCharCode(65 + i)}`));
  const extra = [];
  for (let i = 0; i < (options.extra ?? 0); i += 1) extra.push(await copyAd(live, `Other ${i}`));
  const advertiserId = live.advertiser._id.toString();
  const auth = {
    Authorization: `Bearer ${(await startSession(live.advertiser, systemCtx)).accessToken}`,
  };
  const ctx = { ...systemCtx, actorRole: 'advertiser' as const, actorId: advertiserId };
  return { ...pub, ...live, ads, extra, advertiserId, auth, ctx };
}
type SetUp = Awaited<ReturnType<typeof setUp>>;

async function start(
  setup: SetUp,
  input: Partial<Parameters<typeof startExperiment>[2]> = {},
): Promise<Experiment> {
  const dto = await startExperiment(
    setup.advertiserId,
    setup.campaign._id.toString(),
    {
      name: 'Headline test',
      adIds: setup.ads.map((ad) => ad._id.toString()),
      goal: 'ctr',
      minImpressions: 1_000,
      autoApply: true,
      ...input,
    },
    setup.ctx,
  );
  return (await ExperimentModel.findById(dto.id).lean<Experiment>())!;
}

const reload = async (id: Types.ObjectId) =>
  (await ExperimentModel.findById(id).lean<Experiment>())!;

const adRequest = (setup: SetUp, fp?: string): AdRequest => ({
  s: setup.site.publicId,
  u: setup.unit.publicId,
  url: PAGE_URL,
  ...(fp ? { fp } : {}),
});
const ipOf = (i: number) =>
  `49.${((i >> 16) & 255).toString()}.${((i >> 8) & 255).toString()}.${(i & 255).toString()}`;

async function serve(setup: SetUp, fp: string, ip = VISITOR_IP) {
  const answer = await decide(adRequest(setup, fp), { ip, userAgent: DESKTOP_UA });
  if (!answer.fill || !answer.token) return { answer, payload: null };
  const check = verifyAdToken(answer.token, 60_000);
  return { answer, payload: check.ok ? check.payload : null };
}

/** `receivedAt`: when the API got them (views sooner after serving are invalid, review M3). */
const eventsJob = (events: EventsJobData['events'], receivedAt = Date.now()): EventsJobData => ({
  events,
  ip: VISITOR_IP,
  userAgent: DESKTOP_UA,
  pageDomain: 'news.example',
  webdriver: false,
  headless: false,
  receivedAt,
});

/** Known numbers for the current epoch, as the rollup would write them. */
async function setStats(
  setup: SetUp,
  experiment: Experiment,
  rows: { impressions: number; clicks: number; videoStarts?: number; videoViews?: number }[],
  epoch = experiment.epoch,
) {
  await ExperimentStatsDailyModel.deleteMany({ experimentId: experiment._id, epoch });
  await ExperimentStatsDailyModel.insertMany(
    rows.map((row, index) => ({
      date: '2026-12-12',
      experimentId: experiment._id,
      epoch,
      adId: experiment.variants[index]!.adId,
      siteId: setup.site._id,
      advertiserId: setup.advertiser._id,
      campaignId: setup.campaign._id,
      impressions: row.impressions,
      viewableImpressions: 0,
      clicks: row.clicks,
      videoStarts: row.videoStarts ?? 0,
      videoViews: row.videoViews ?? 0,
      videoCompletes: 0,
    })),
  );
}

describe('starting an experiment: the rules (ABT-01, D3)', () => {
  it('starts with 2 approved ads, labels them, audits it, and allows one open test', async () => {
    const setup = await setUp();
    const body = {
      name: 'Headline test',
      adIds: setup.ads.map((ad) => ad._id.toString()),
      goal: 'ctr',
    };
    const url = `/api/v1/advertiser/campaigns/${setup.campaign._id.toString()}/experiments`;
    const res = await request(app).post(url).set(setup.auth).send(body);
    expect(res.status).toBe(201);
    expect(res.body.data).toMatchObject({
      name: 'Headline test',
      status: 'running',
      goal: 'ctr',
      epoch: 1,
      minImpressions: 1_000,
      autoApply: true,
      variants: [
        { label: 'A', adId: setup.ads[0]!._id.toString(), adStatus: 'approved' },
        { label: 'B', adId: setup.ads[1]!._id.toString(), adStatus: 'approved' },
      ],
      live: { epoch: 1, minimumReached: false, progress: 0 },
      result: null,
    });
    expect(await AuditLogModel.countDocuments({ action: 'experiment.start' })).toBe(1);

    // One open experiment per campaign: the API refuses, and so does the index.
    expect((await request(app).post(url).set(setup.auth).send(body)).status).toBe(409);
    await expect(
      ExperimentModel.create({
        advertiserId: setup.advertiser._id,
        campaignId: setup.campaign._id,
        name: 'Twin',
        variants: [
          { label: 'A', adId: setup.ads[0]!._id },
          { label: 'B', adId: setup.ads[1]!._id },
        ],
        goal: 'ctr',
        status: 'paused',
        epochStartedAt: new Date(),
        startedAt: new Date(),
      }),
    ).rejects.toMatchObject({ code: 11000 });

    const list = await request(app).get(url).set(setup.auth);
    expect(list.body.data).toHaveLength(1);
    const one = await request(app)
      .get(`/api/v1/advertiser/experiments/${res.body.data.id as string}`)
      .set(setup.auth);
    expect(one.body.data.id).toBe(res.body.data.id);
  });

  it('refuses variants that are not approved, of another campaign, or of other sizes', async () => {
    const setup = await setUp({ variants: 2 });
    const url = `/api/v1/advertiser/campaigns/${setup.campaign._id.toString()}/experiments`;
    const send = (body: object) => request(app).post(url).set(setup.auth).send(body);
    const ids = setup.ads.map((ad) => ad._id.toString());
    const base = { name: 'Test', goal: 'ctr', adIds: ids };

    // Request rules (shared schema): 2 or 3 ads, each once, a goal only with conversion_rate.
    expect((await send({ ...base, adIds: [ids[0]] })).status).toBe(400);
    expect((await send({ ...base, adIds: [ids[0], ids[0]] })).status).toBe(400);
    const four = [...ids, new Types.ObjectId().toString(), new Types.ObjectId().toString()];
    expect((await send({ ...base, adIds: four })).status).toBe(400);
    expect((await send({ ...base, goal: 'conversion_rate' })).status).toBe(400);
    expect((await send({ ...base, minImpressions: 499 })).status).toBe(400);
    expect((await send({ ...base, minImpressions: 100_001 })).status).toBe(400);
    expect(
      (await send({ ...base, conversionGoalId: new Types.ObjectId().toString() })).status,
    ).toBe(400);

    // An ad of another campaign.
    const other = await createLiveCampaign();
    const foreign = await send({ ...base, adIds: [ids[0], other.ad._id.toString()] });
    expect(foreign.status).toBe(400);
    expect(foreign.body.error.details[0].path).toBe('adIds.1');

    // A paused ad, and an ad on admin hold.
    await AdModel.updateOne({ _id: setup.ads[1]!._id }, { $set: { status: 'paused' } });
    expect((await send(base)).status).toBe(400);
    await AdModel.updateOne(
      { _id: setup.ads[1]!._id },
      {
        $set: { status: 'approved', adminHold: { action: 'pause', reason: 'x', at: new Date() } },
      },
    );
    expect((await send(base)).status).toBe(400);
    await AdModel.updateOne({ _id: setup.ads[1]!._id }, { $unset: { adminHold: 1 } });

    // Other banner sizes.
    const wide = await copyAd(setup, 'Wide', ['300x250', '728x90']);
    const sizes = await send({ ...base, adIds: [ids[0], wide._id.toString()] });
    expect(sizes.status).toBe(400);
    expect(sizes.body.error.message).toContain('same sizes');

    // View rate needs a video campaign.
    const view = await send({ ...base, goal: 'view_rate' });
    expect(view.status).toBe(400);
    expect(view.body.error.details[0].path).toBe('goal');

    // Conversion rate needs one of the campaign's own active goals.
    const goal = await ConversionGoalModel.create({
      advertiserId: setup.advertiser._id,
      name: 'Purchase',
      type: 'purchase',
      counting: 'every',
      key: `goalkey_${randomUUID().replace(/-/g, '')}`.slice(0, 32),
    });
    const conversion = { ...base, goal: 'conversion_rate', conversionGoalId: goal._id.toString() };
    expect((await send(conversion)).status).toBe(400);
    await CampaignModel.updateOne(
      { _id: setup.campaign._id },
      { $set: { conversionGoalIds: [goal._id] } },
    );
    const ok = await send(conversion);
    expect(ok.status).toBe(201);
    expect(ok.body.data.conversionGoalId).toBe(goal._id.toString());

    // Another advertiser sees nothing.
    const stranger = await createUser({ role: Role.Advertiser, status: AccountStatus.Active });
    const strangerAuth = {
      Authorization: `Bearer ${(await startSession(stranger, systemCtx)).accessToken}`,
    };
    expect((await request(app).post(url).set(strangerAuth).send(base)).status).toBe(404);
    expect(
      (
        await request(app)
          .get(`/api/v1/advertiser/experiments/${ok.body.data.id as string}`)
          .set(strangerAuth)
      ).status,
    ).toBe(404);
  });

  it('refuses a campaign that has ended', async () => {
    const setup = await setUp();
    await CampaignModel.updateOne({ _id: setup.campaign._id }, { $set: { status: 'completed' } });
    const res = await request(app)
      .post(`/api/v1/advertiser/campaigns/${setup.campaign._id.toString()}/experiments`)
      .set(setup.auth)
      .send({ name: 'Test', goal: 'ctr', adIds: setup.ads.map((ad) => ad._id.toString()) });
    expect(res.status).toBe(409);
  });
});

describe('status changes (ABT-01, D2, D5)', () => {
  it('pauses, resumes in the same epoch, edits and stops, with audit entries', async () => {
    const setup = await setUp();
    const experiment = await start(setup);
    const url = `/api/v1/advertiser/experiments/${experiment._id.toString()}`;
    const post = (action: string) => request(app).post(`${url}/${action}`).set(setup.auth);

    expect((await post('resume')).status).toBe(409);
    const paused = await post('pause');
    expect(paused.body.data).toMatchObject({ status: 'paused', epoch: 1 });
    expect((await post('pause')).status).toBe(409);
    const resumed = await post('resume');
    expect(resumed.body.data).toMatchObject({ status: 'running', epoch: 1 });
    expect((await reload(experiment._id)).pausedMs).toBeGreaterThanOrEqual(0);

    const edited = await request(app)
      .patch(url)
      .set(setup.auth)
      .send({ name: 'Hero image', minImpressions: 2_000, autoApply: false });
    expect(edited.body.data).toMatchObject({
      name: 'Hero image',
      minImpressions: 2_000,
      autoApply: false,
    });
    expect((await request(app).patch(url).set(setup.auth).send({})).status).toBe(400);

    const stopped = await post('stop');
    expect(stopped.body.data).toMatchObject({ status: 'stopped', stopReason: 'advertiser' });
    expect((await post('stop')).status).toBe(409);
    expect((await post('apply')).status).toBe(409);
    // Once ended only the name can change.
    expect((await request(app).patch(url).set(setup.auth).send({ autoApply: true })).status).toBe(
      409,
    );
    expect(
      (await request(app).patch(url).set(setup.auth).send({ name: 'Old test' })).body.data.name,
    ).toBe('Old test');
    const actions = (await AuditLogModel.find({ targetType: 'experiment' }).lean()).map(
      (row) => row.action,
    );
    for (const action of [
      'experiment.start',
      'experiment.pause',
      'experiment.resume',
      'experiment.update',
      'experiment.stop',
    ])
      expect(actions).toContain(action);
    // Stopping it yourself sends no notification.
    expect(await NotificationModel.countDocuments({ type: 'experiment.stopped' })).toBe(0);
    // A new test can start once the old one has ended.
    expect((await start(setup)).status).toBe('running');
  });

  it('a variant removed (by the advertiser or an admin) stops the test and tells the advertiser', async () => {
    const setup = await setUp();
    const experiment = await start(setup);
    await archiveAd(setup.advertiserId, setup.ads[1]!._id.toString(), setup.ctx);
    expect(await reload(experiment._id)).toMatchObject({
      status: 'stopped',
      stopReason: 'variant_archived',
    });
    const note = await NotificationModel.findOne({ type: 'experiment.stopped' }).lean();
    expect(note?.body).toBe('Ad B (Banner B) was removed.');

    const again = await start(setup, {
      adIds: [setup.ads[0]!._id.toString(), (await copyAd(setup, 'C'))._id.toString()],
    });
    await holdAd(again.variants[1]!.adId.toString(), 'archive', 'Misleading', adminCtx);
    expect((await reload(again._id)).stopReason).toBe('variant_archived');
  });

  it('a campaign that is stopped or completes stops its test', async () => {
    const setup = await setUp();
    const experiment = await start(setup);
    await stopCampaign(setup.advertiserId, setup.campaign._id.toString(), setup.ctx);
    expect(await reload(experiment._id)).toMatchObject({
      status: 'stopped',
      stopReason: 'campaign_stopped',
    });

    const other = await setUp();
    const second = await start(other);
    await CampaignModel.updateOne(
      { _id: other.campaign._id },
      { $set: { 'schedule.endAt': new Date(Date.now() - 1_000) } },
    );
    await campaignsTick();
    expect(await reload(second._id)).toMatchObject({
      status: 'stopped',
      stopReason: 'campaign_completed',
    });
    expect(await NotificationModel.countDocuments({ type: 'experiment.stopped' })).toBe(2);
  });

  it('a creative edit, its approval, or a variant running again start a new epoch (D4)', async () => {
    const setup = await setUp();
    const experiment = await start(setup);
    await ExperimentModel.updateOne(
      { _id: experiment._id },
      { $set: { leaderAdId: setup.ads[1]!._id, leaderSince: new Date() } },
    );
    const adB = setup.ads[1]!;
    const edit = {
      format: 'banner' as const,
      name: 'Banner B',
      landingUrl: 'https://shop.example/new-offer',
      addUtm: false,
      categorySlug: 'shopping',
      altText: 'Diwali sale',
      policyAccepted: true as const,
      banners: [{ size: '300x250', fileKey: adB.banners[0]!.file.key }],
    };
    // A name-only save is not a creative change.
    await updateAd(
      setup.advertiserId,
      adB._id.toString(),
      { ...edit, landingUrl: adB.landingUrl },
      setup.ctx,
    );
    expect((await reload(experiment._id)).epoch).toBe(1);

    await updateAd(setup.advertiserId, adB._id.toString(), edit, setup.ctx);
    const restarted = await reload(experiment._id);
    expect(restarted.epoch).toBe(2);
    expect(restarted.leaderAdId).toBeUndefined();
    expect(restarted.epochStartedAt.getTime()).toBeGreaterThan(
      experiment.epochStartedAt.getTime() - 1,
    );

    // The change is approved: the new creative is served from now on.
    await approveAd(adB._id.toString(), {}, adminCtx);
    expect((await reload(experiment._id)).epoch).toBe(3);

    // Paused: still the same epoch (it just gets no traffic). Running again: a new one.
    await pauseAd(setup.advertiserId, adB._id.toString(), setup.ctx);
    expect((await AdModel.findById(adB._id).lean())?.pausedBy).toBe('advertiser');
    expect((await reload(experiment._id)).epoch).toBe(3);
    await resumeAd(setup.advertiserId, adB._id.toString(), setup.ctx);
    expect((await AdModel.findById(adB._id).lean())?.pausedBy).toBeUndefined();
    expect((await reload(experiment._id)).epoch).toBe(4);

    // Admin hold and release.
    await holdAd(adB._id.toString(), 'pause', 'Check the landing page', adminCtx);
    expect((await AdModel.findById(adB._id).lean())?.pausedBy).toBe('admin');
    await releaseAd(adB._id.toString(), adminCtx);
    expect((await reload(experiment._id)).epoch).toBe(5);
    expect(await AuditLogModel.countDocuments({ action: 'experiment.restart' })).toBe(4);

    // The ad server uses the new epoch at once.
    if (redisUp) {
      await refreshSnapshot();
      const { payload } = await serve(setup, 'person-epoch-1');
      expect(payload).toMatchObject({ x: experiment._id.toString(), e: 5 });
    }
  });
});

describe('admin view (D12)', () => {
  it('lists a campaign’s experiments read only', async () => {
    const setup = await setUp();
    await start(setup);
    const admin = await createUser({
      email: `admin-${randomUUID()}@example.com`,
      role: Role.Admin,
      twoFactorSecret: 'JBSWY3DPEHPK3PXP',
    });
    const token = (await startSession(admin, systemCtx)).accessToken;
    const url = `/api/v1/admin/campaigns/${setup.campaign._id.toString()}/experiments`;
    const res = await request(app)
      .get(url)
      .set({ Authorization: `Bearer ${token}` });
    expect(res.status).toBe(200);
    expect(res.body.data).toHaveLength(1);
    expect(res.body.data[0]).toMatchObject({ status: 'running', live: { epoch: 1 } });
    expect((await request(app).get(url).set(setup.auth)).status).toBe(403);
    const missing = `/api/v1/admin/campaigns/${new Types.ObjectId().toString()}/experiments`;
    expect(
      (
        await request(app)
          .get(missing)
          .set({ Authorization: `Bearer ${token}` })
      ).status,
    ).toBe(404);
  });
});

describe.skipIf(!redisUp)('the even split in the ad server (ABT-02, D6)', () => {
  it('splits 30,000 requests evenly (±2%), keeps each person on one variant, never shows other ads', async () => {
    const setup = await setUp({ variants: 3, extra: 1 });
    const experiment = await start(setup);
    await refreshSnapshot();
    const variantIds = experiment.variants.map((variant) => variant.adId.toString());
    const seen = new Map<string, number>();
    const personAd = new Map<string, string>();
    const TOTAL = 30_000;
    const BATCH = 250;
    for (let from = 0; from < TOTAL; from += BATCH) {
      const answers = await Promise.all(
        Array.from({ length: BATCH }, async (_, offset) => {
          const i = from + offset;
          const fp = `visitor-${i.toString().padStart(6, '0')}`;
          const { payload } = await serve(setup, fp, ipOf(i));
          return { fp, payload };
        }),
      );
      for (const { fp, payload } of answers) {
        expect(payload).not.toBeNull();
        expect(payload!.x).toBe(experiment._id.toString());
        expect(payload!.e).toBe(1);
        seen.set(payload!.a, (seen.get(payload!.a) ?? 0) + 1);
        personAd.set(fp, payload!.a);
      }
    }
    expect([...seen.keys()].sort()).toEqual([...variantIds].sort());
    for (const id of variantIds)
      expect(Math.abs((seen.get(id) ?? 0) / TOTAL - 1 / 3)).toBeLessThanOrEqual(0.02);
    // The same person (first-party id) always gets the same variant, from any IP.
    for (let i = 0; i < 300; i += 1) {
      const fp = `visitor-${(i * 97).toString().padStart(6, '0')}`;
      const { payload } = await serve(setup, fp, ipOf(100_000 + i));
      expect(payload?.a).toBe(personAd.get(fp));
    }
  }, 600_000);

  it('a paused or ended test serves the campaign as before, without experiment fields', async () => {
    const setup = await setUp({ variants: 2, extra: 1 });
    const experiment = await start(setup);
    await refreshSnapshot();
    const running = await serve(setup, 'person-pause-1');
    expect(running.payload?.x).toBe(experiment._id.toString());

    await ExperimentModel.updateOne({ _id: experiment._id }, { $set: { status: 'paused' } });
    await refreshSnapshot();
    const served = new Set<string>();
    for (let i = 0; i < 60; i += 1) {
      const { payload } = await serve(setup, `person-pause-${i.toString()}`, ipOf(i));
      expect(payload?.x).toBeUndefined();
      expect(payload?.e).toBeUndefined();
      served.add(payload!.a);
    }
    // The extra ad is shown again.
    expect(served.has(setup.extra[0]!._id.toString())).toBe(true);
  });

  it('a person whose variant is paused gets the other one; budget, pacing, cap and targeting work as before', async () => {
    const setup = await setUp({
      variants: 2,
      campaign: {
        dailyBudgetPaise: 100_00,
        targeting: { frequencyCap: { count: 1, periodHours: 24 } },
      },
    });
    const experiment = await start(setup);
    await refreshSnapshot();

    // Frequency cap: one impression per person, recorded by the event processor.
    const first = await serve(setup, 'capped-person-1');
    expect(first.payload?.x).toBe(experiment._id.toString());
    await processEvents(
      eventsJob([{ token: first.answer.fill ? first.answer.token! : '', type: 'rendered' }]),
    );
    const again = await serve(setup, 'capped-person-1');
    expect(again.answer).toMatchObject({ fill: false, reason: 'no_budget' });
    expect((await serve(setup, 'capped-person-2')).answer.fill).toBe(true);

    // Daily budget used up.
    const redis = getRedis();
    const dayKey = counterKeys.day(setup.campaign._id.toString(), new Date());
    await redis.set(dayKey, 100_00 * MICROS_PER_PAISE);
    expect((await serve(setup, 'budget-person')).answer).toMatchObject({
      fill: false,
      reason: 'no_budget',
    });
    await redis.del(dayKey);

    // Even pacing: spent more than the allowance so far today. At noon IST the allowance is 60%
    // of the day (half the day plus 10%); late in the evening it reaches 100%, so fix the clock.
    await CampaignModel.updateOne({ _id: setup.campaign._id }, { $set: { pacing: 'even' } });
    await refreshSnapshot();
    const IST_MS = 5.5 * 3_600_000;
    const istMidnight = Math.floor((Date.now() + IST_MS) / 86_400_000) * 86_400_000 - IST_MS;
    vi.useFakeTimers({ toFake: ['Date'], now: istMidnight + 12 * 3_600_000 });
    try {
      const noonKey = counterKeys.day(setup.campaign._id.toString(), new Date());
      await redis.set(noonKey, Math.round(100_00 * MICROS_PER_PAISE * 0.7));
      expect((await serve(setup, 'pacing-person')).answer.fill).toBe(false);
      await redis.del(noonKey);
      expect((await serve(setup, 'pacing-person')).answer.fill).toBe(true);
    } finally {
      vi.useRealTimers();
    }

    // Targeting: mobile only, and the visitor is on a desktop.
    await CampaignModel.updateOne(
      { _id: setup.campaign._id },
      { $set: { 'targeting.devices': ['mobile'] } },
    );
    await refreshSnapshot();
    expect((await serve(setup, 'device-person')).answer).toMatchObject({
      fill: false,
      reason: 'no_eligible_ads',
    });
    await CampaignModel.updateOne(
      { _id: setup.campaign._id },
      { $set: { 'targeting.devices': [] } },
    );

    // Variant B paused: everyone in the test gets A until B runs again (with a new epoch).
    await AdModel.updateOne({ _id: setup.ads[1]!._id }, { $set: { status: 'paused' } });
    await refreshSnapshot();
    for (let i = 0; i < 20; i += 1) {
      const { payload } = await serve(setup, `paused-variant-${i.toString()}`, ipOf(i));
      expect(payload?.a).toBe(setup.ads[0]!._id.toString());
    }
  });
});

describe.skipIf(!redisUp)('events, conversions and the rollup (D7, D8)', () => {
  it('stores the experiment on every event, copies it to conversions, and rolls up valid traffic', async () => {
    const setup = await setUp({ campaign: { pricingModel: 'cpc', bidPaise: 300 } });
    const experiment = await start(setup);
    await refreshSnapshot();
    const { answer, payload } = await serve(setup, 'event-person-1');
    expect(answer.fill).toBe(true);
    const token = answer.fill ? answer.token! : '';
    const t0 = Date.now();
    await processEvents(eventsJob([{ token, type: 'rendered' }]), getRedis(), t0);
    await processEvents(
      eventsJob([{ token, type: 'viewable' }], t0 + 1_500),
      getRedis(),
      t0 + 1_500,
    );
    const clickId = clickIdForImpression(payload!.i);
    await processEvents(eventsJob([{ token, type: 'click', clickId }]), getRedis(), t0 + 3_000);
    const stored = await EventModel.find({ impressionId: payload!.i }).lean();
    expect(stored).toHaveLength(3);
    for (const event of stored) {
      expect(event.experimentId?.equals(experiment._id)).toBe(true);
      expect(event.experimentEpoch).toBe(1);
    }

    // A bot's impression is stored as invalid and never counted in the test.
    const bot = await serve(setup, 'event-person-2');
    await processEvents(
      {
        ...eventsJob([{ token: bot.answer.fill ? bot.answer.token! : '', type: 'rendered' }]),
        webdriver: true,
      },
      getRedis(),
      t0,
    );
    expect(await EventModel.countDocuments({ invalidReason: trusted({ $exists: true }) })).toBe(1);

    // The conversion copies the experiment from its click.
    const goal = await ConversionGoalModel.create({
      advertiserId: setup.advertiser._id,
      name: 'Purchase',
      type: 'purchase',
      counting: 'every',
      key: `goalkey_${randomUUID().replace(/-/g, '')}`.slice(0, 32),
    });
    const outcome = await processConversion(
      { goalKey: goal.key, source: 'script', receivedAt: Date.now(), clickId },
      { lastAttempt: true },
    );
    expect(outcome.result).toBe('counted');
    const conversion = await EventModel.findOne({ type: 'conversion' }).lean();
    expect(conversion?.experimentId?.equals(experiment._id)).toBe(true);
    expect(conversion?.experimentEpoch).toBe(1);

    // The rollup starts after an earlier run (a fresh database would start in 1970).
    await RollupStateModel.create({ _id: 'events', watermark: new Date(t0 - HOUR) });
    await runRollup(new Date(Date.now() + 60_000));
    const rows = await ExperimentStatsDailyModel.find({ experimentId: experiment._id }).lean();
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      epoch: 1,
      impressions: 1,
      viewableImpressions: 1,
      clicks: 1,
    });
    expect(rows[0]?.adId.toString()).toBe(payload!.a);

    // A reversal rebuilds the site's rows from the raw events: the same numbers.
    await rebuildSiteStats(setup.site._id, new Date(t0 - DAY), new Date(t0 + DAY));
    const rebuilt = await ExperimentStatsDailyModel.find({ experimentId: experiment._id }).lean();
    expect(rebuilt).toHaveLength(1);
    expect(rebuilt[0]).toMatchObject({ impressions: 1, viewableImpressions: 1, clicks: 1 });

    // The live numbers on the API.
    const res = await request(app)
      .get(`/api/v1/advertiser/experiments/${experiment._id.toString()}`)
      .set(setup.auth);
    const variant = (res.body.data.live.variants as { adId: string; impressions: number }[]).find(
      (item) => item.adId === payload!.a,
    );
    expect(variant).toMatchObject({ impressions: 1, trials: 1, successes: 1 });
  });
});

describe('winner detection with known data (ABT-03, D9–D11, D13)', () => {
  it('a clear winner wins after 24 hours as the significant leader, and its losers are paused', async () => {
    const setup = await setUp();
    const experiment = await start(setup);
    await setStats(setup, experiment, [
      { impressions: 9_000, clicks: 135 },
      { impressions: 9_000, clicks: 180 },
    ]);
    const t0 = new Date(Date.now() + HOUR);
    expect(await checkExperiments(t0)).toMatchObject({ leading: 1, winner_found: 0 });
    const leading = await reload(experiment._id);
    expect(leading.status).toBe('running');
    expect(leading.leaderAdId?.equals(setup.ads[1]!._id)).toBe(true);
    expect(leading.leaderSince?.getTime()).toBe(t0.getTime());

    // 23 hours later (with new data): still the leader, not yet the winner.
    await setStats(setup, experiment, [
      { impressions: 9_500, clicks: 142 },
      { impressions: 9_500, clicks: 190 },
    ]);
    expect(await checkExperiments(new Date(t0.getTime() + 23 * HOUR))).toMatchObject({
      leading: 1,
    });
    expect((await reload(experiment._id)).leaderSince?.getTime()).toBe(t0.getTime());

    await setStats(setup, experiment, [
      { impressions: 10_000, clicks: 150 },
      { impressions: 10_000, clicks: 200 },
    ]);
    const decidedAt = new Date(t0.getTime() + 24 * HOUR);
    expect(await checkExperiments(decidedAt)).toMatchObject({ winner_found: 1 });
    const won = await reload(experiment._id);
    expect(won).toMatchObject({ status: 'winner_found' });
    expect(won.pendingFollowUp).toBeUndefined();
    expect(won.appliedAt?.getTime()).toBe(decidedAt.getTime());
    expect(won.result?.winnerAdId?.equals(setup.ads[1]!._id)).toBe(true);
    // The numbers used are stored.
    expect(won.result).toMatchObject({
      epoch: 1,
      minimumReached: true,
      leaderSignificant: true,
      alpha: 0.05,
      variants: [
        { label: 'A', impressions: 10_000, trials: 10_000, successes: 150, rate: 0.015 },
        { label: 'B', impressions: 10_000, trials: 10_000, successes: 200, rate: 0.02 },
      ],
      comparisons: [{ label: 'A', significant: true, confidencePercent: 99.3 }],
    });
    expect(won.result?.comparisons[0]?.z).toBeCloseTo(2.69631, 4);

    // Auto-apply: A is paused by the experiment, B keeps running; both are audited.
    const loser = await AdModel.findById(setup.ads[0]!._id).lean();
    expect(loser).toMatchObject({ status: 'paused', pausedBy: 'experiment' });
    expect((await AdModel.findById(setup.ads[1]!._id).lean())?.status).toBe('approved');
    expect(await AuditLogModel.countDocuments({ action: 'experiment.winner_found' })).toBe(1);
    expect(await AuditLogModel.countDocuments({ action: 'experiment.apply' })).toBe(1);
    const pauseAudit = await AuditLogModel.findOne({ action: 'ad.pause' }).lean();
    expect(pauseAudit?.targetId?.toString()).toBe(setup.ads[0]!._id.toString());
    expect(pauseAudit?.actorRole).toBe('system');

    const note = await NotificationModel.findOne({ type: 'experiment.winner_found' }).lean();
    expect(note?.title).toBe('Ad B won "Headline test"');
    expect(note?.body).toBe(
      'Ad B gets 33% more clicks than Ad A. We are 99.3% sure this is not chance.',
    );

    // The API shows the result and the paused ad; the ads list labels it.
    const res = await request(app)
      .get(`/api/v1/advertiser/experiments/${experiment._id.toString()}`)
      .set(setup.auth);
    expect(res.body.data).toMatchObject({
      status: 'winner_found',
      live: null,
      result: { winnerAdId: setup.ads[1]!._id.toString() },
      variants: [{ label: 'A', adStatus: 'paused', pausedBy: 'experiment' }, { label: 'B' }],
    });
    const ads = await request(app)
      .get(`/api/v1/advertiser/campaigns/${setup.campaign._id.toString()}/ads`)
      .set(setup.auth);
    expect(
      (ads.body.data as { id: string; pausedBy: string | null }[]).find(
        (ad) => ad.id === setup.ads[0]!._id.toString(),
      )?.pausedBy,
    ).toBe('experiment');
    // Applying again is refused.
    expect(
      (
        await request(app)
          .post(`/api/v1/advertiser/experiments/${experiment._id.toString()}/apply`)
          .set(setup.auth)
      ).status,
    ).toBe(409);
  });

  it('the 24 hours must be in a row: a check without significance starts again', async () => {
    const setup = await setUp();
    const experiment = await start(setup);
    const clear = (impressions: number) => [
      { impressions, clicks: impressions * 0.015 },
      { impressions, clicks: impressions * 0.02 },
    ];
    await setStats(setup, experiment, clear(10_000));
    const t0 = new Date(Date.now() + HOUR);
    await checkExperiments(t0);
    // Twelve hours later the difference has shrunk to noise.
    await setStats(setup, experiment, [
      { impressions: 12_000, clicks: 200 },
      { impressions: 12_000, clicks: 210 },
    ]);
    expect(await checkExperiments(new Date(t0.getTime() + 12 * HOUR))).toMatchObject({
      waiting: 1,
    });
    expect((await reload(experiment._id)).leaderAdId).toBeUndefined();
    // Clear again: the streak starts at this check, so 24 hours after t0 is not enough.
    await setStats(setup, experiment, clear(13_000));
    await checkExperiments(new Date(t0.getTime() + 13 * HOUR));
    await setStats(setup, experiment, clear(14_000));
    expect(await checkExperiments(new Date(t0.getTime() + 24 * HOUR))).toMatchObject({
      leading: 1,
      winner_found: 0,
    });
    await setStats(setup, experiment, clear(15_000));
    expect(await checkExperiments(new Date(t0.getTime() + 37 * HOUR))).toMatchObject({
      winner_found: 1,
    });
  });

  it('noise never wins; after 30 days running (pauses not counted) it ends as no_winner', async () => {
    const setup = await setUp();
    const experiment = await start(setup);
    await setStats(setup, experiment, [
      { impressions: 5_000, clicks: 48 },
      { impressions: 5_000, clicks: 52 },
    ]);
    const started = experiment.startedAt.getTime();
    for (let hours = 1; hours <= 48; hours += 1)
      await checkExperiments(new Date(started + hours * HOUR));
    expect((await reload(experiment._id)).status).toBe('running');

    // Two days of pause do not count towards the 30 days.
    await ExperimentModel.updateOne({ _id: experiment._id }, { $set: { pausedMs: 2 * DAY } });
    expect(await checkExperiments(new Date(started + 30 * DAY + HOUR))).toMatchObject({
      waiting: 1,
    });
    expect(await checkExperiments(new Date(started + 32 * DAY + HOUR))).toMatchObject({
      no_winner: 1,
    });
    const ended = await reload(experiment._id);
    expect(ended.status).toBe('no_winner');
    expect(ended.result?.winnerAdId).toBeUndefined();
    expect(ended.result?.variants.map((variant) => variant.successes)).toEqual([48, 52]);
    // All ads keep running.
    expect(await AdModel.countDocuments({ status: 'approved' })).toBe(2);
    const note = await NotificationModel.findOne({ type: 'experiment.no_winner' }).lean();
    expect(note?.body).toContain('After 30 days');
  });

  it('three variants: the leader must beat both others after the Bonferroni correction', async () => {
    const setup = await setUp({ variants: 3 });
    const experiment = await start(setup);
    // A at 2.4% against 1.8%: p ≈ 0.036 > 0.025 for each comparison.
    await setStats(setup, experiment, [
      { impressions: 5_000, clicks: 120 },
      { impressions: 5_000, clicks: 90 },
      { impressions: 5_000, clicks: 90 },
    ]);
    const t0 = new Date(Date.now() + HOUR);
    expect(await checkExperiments(t0)).toMatchObject({ waiting: 1 });
    // A at 2.56%: p ≈ 0.009 for both.
    await setStats(setup, experiment, [
      { impressions: 5_000, clicks: 128 },
      { impressions: 5_000, clicks: 90 },
      { impressions: 5_000, clicks: 90 },
    ]);
    await checkExperiments(new Date(t0.getTime() + HOUR));
    await setStats(setup, experiment, [
      { impressions: 5_200, clicks: 133 },
      { impressions: 5_200, clicks: 94 },
      { impressions: 5_200, clicks: 94 },
    ]);
    expect(await checkExperiments(new Date(t0.getTime() + 25 * HOUR))).toMatchObject({
      winner_found: 1,
    });
    const won = await reload(experiment._id);
    expect(won.result?.winnerAdId?.equals(setup.ads[0]!._id)).toBe(true);
    expect(won.result?.alpha).toBe(0.025);
    expect(await AdModel.countDocuments({ status: 'paused', pausedBy: 'experiment' })).toBe(2);
  });

  it('without auto-apply the advertiser applies the winner; a paused variant blocks the decision', async () => {
    const setup = await setUp();
    const experiment = await start(setup, { autoApply: false });
    await setStats(setup, experiment, [
      { impressions: 10_000, clicks: 150 },
      { impressions: 10_000, clicks: 200 },
    ]);
    const t0 = new Date(Date.now() + HOUR);

    // A variant that cannot run: no leader is kept.
    await AdModel.updateOne({ _id: setup.ads[0]!._id }, { $set: { status: 'paused' } });
    expect(await checkExperiments(t0)).toMatchObject({ waiting: 1 });
    expect((await reload(experiment._id)).leaderAdId).toBeUndefined();
    await AdModel.updateOne({ _id: setup.ads[0]!._id }, { $set: { status: 'approved' } });

    await checkExperiments(t0);
    await setStats(setup, experiment, [
      { impressions: 10_500, clicks: 158 },
      { impressions: 10_500, clicks: 210 },
    ]);
    expect(await checkExperiments(new Date(t0.getTime() + 24 * HOUR))).toMatchObject({
      winner_found: 1,
    });
    expect(await AdModel.countDocuments({ status: 'approved' })).toBe(2);
    expect((await reload(experiment._id)).appliedAt).toBeUndefined();
    const note = await NotificationModel.findOne({ type: 'experiment.winner_found' }).lean();
    expect(note).toBeTruthy();

    const applied = await request(app)
      .post(`/api/v1/advertiser/experiments/${experiment._id.toString()}/apply`)
      .set(setup.auth);
    expect(applied.status).toBe(200);
    expect(applied.body.data.appliedAt).toBeTruthy();
    expect(await AdModel.findById(setup.ads[0]!._id).lean()).toMatchObject({
      status: 'paused',
      pausedBy: 'experiment',
    });
    expect(await AuditLogModel.countDocuments({ action: 'experiment.apply' })).toBe(1);
  });

  it('only the current epoch counts: after a restart the old numbers are not compared', async () => {
    const setup = await setUp();
    const experiment = await start(setup);
    await setStats(setup, experiment, [
      { impressions: 10_000, clicks: 150 },
      { impressions: 10_000, clicks: 200 },
    ]);
    const t0 = new Date(Date.now() + HOUR);
    await checkExperiments(t0);
    await resumeAd(setup.advertiserId, setup.ads[0]!._id.toString(), setup.ctx).catch(() => null);
    await pauseAd(setup.advertiserId, setup.ads[0]!._id.toString(), setup.ctx);
    await resumeAd(setup.advertiserId, setup.ads[0]!._id.toString(), setup.ctx);
    const restarted = await reload(experiment._id);
    expect(restarted.epoch).toBe(2);
    expect(await checkExperiments(new Date(t0.getTime() + 24 * HOUR))).toMatchObject({
      waiting: 1,
    });
    const res = await request(app)
      .get(`/api/v1/advertiser/experiments/${experiment._id.toString()}`)
      .set(setup.auth);
    expect(res.body.data.live).toMatchObject({ epoch: 2, minimumReached: false, progress: 0 });
    // The old epoch's rows are kept.
    expect(await ExperimentStatsDailyModel.countDocuments({ epoch: 1 })).toBe(2);
  });

  it('conversion rate counts each converted click once, from the raw conversions', async () => {
    const setup = await setUp();
    const goal = await ConversionGoalModel.create({
      advertiserId: setup.advertiser._id,
      name: 'Purchase',
      type: 'purchase',
      counting: 'every',
      key: `goalkey_${randomUUID().replace(/-/g, '')}`.slice(0, 32),
    });
    await CampaignModel.updateOne(
      { _id: setup.campaign._id },
      { $set: { conversionGoalIds: [goal._id] } },
    );
    const experiment = await start(setup, {
      goal: 'conversion_rate',
      conversionGoalId: goal._id.toString(),
    });
    await setStats(setup, experiment, [
      { impressions: 20_000, clicks: 200 },
      { impressions: 20_000, clicks: 200 },
    ]);
    // A: 10 converted clicks (each converting 3 times); B: 40 converted clicks.
    const conversions = [];
    for (const [index, converted] of [10, 40].entries()) {
      for (let c = 0; c < converted; c += 1) {
        for (let repeat = 0; repeat < (index === 0 ? 3 : 1); repeat += 1)
          conversions.push({
            type: 'conversion',
            at: new Date(),
            impressionId: `imp-${index.toString()}-${c.toString()}`,
            advertiserId: setup.advertiser._id,
            campaignId: setup.campaign._id,
            adId: experiment.variants[index]!.adId,
            publisherId: setup.publisher._id,
            siteId: setup.site._id,
            adUnitId: setup.unit._id,
            billable: false,
            costMicros: 0,
            clickId: `click-${index.toString()}-${c.toString()}-xxxxxxxx`,
            goalId: goal._id,
            experimentId: experiment._id,
            experimentEpoch: 1,
            expiresAt: new Date(Date.now() + DAY),
          });
      }
    }
    await EventModel.insertMany(conversions);
    const res = await request(app)
      .get(`/api/v1/advertiser/experiments/${experiment._id.toString()}`)
      .set(setup.auth);
    expect(
      (res.body.data.live.variants as { trials: number; successes: number }[]).map((variant) => [
        variant.trials,
        variant.successes,
      ]),
    ).toEqual([
      [200, 10],
      [200, 40],
    ]);
    expect(res.body.data.live.leaderAdId).toBe(experiment.variants[1]!.adId.toString());
    expect(res.body.data.live.leaderSignificant).toBe(true);
  });
});

/** Drives an experiment to a significant leader at t0 with growing data (L8). */
async function leadUntil(setup: SetUp, experiment: Experiment, t0: Date) {
  await setStats(setup, experiment, [
    { impressions: 9_000, clicks: 135 },
    { impressions: 9_000, clicks: 180 },
  ]);
  await checkExperiments(t0);
  await setStats(setup, experiment, [
    { impressions: 10_000, clicks: 150 },
    { impressions: 10_000, clicks: 200 },
  ]);
}

const expUrl = (experiment: Experiment) =>
  `/api/v1/advertiser/experiments/${experiment._id.toString()}`;

describe('security review fixes (M11)', () => {
  it('M1: a copy loaded before a change cannot decide with the old values', async () => {
    const setup = await setUp();
    const experiment = await start(setup);
    const t0 = new Date(Date.now() + HOUR);
    await leadUntil(setup, experiment, t0);
    const decideAt = new Date(t0.getTime() + 24 * HOUR);

    // Auto-apply switched off after the job loaded its copy.
    const stale = await reload(experiment._id);
    expect(stale.leaderSince?.getTime()).toBe(t0.getTime());
    await request(app).patch(expUrl(experiment)).set(setup.auth).send({ autoApply: false });
    expect(await declareWinner(stale, await evaluateEpoch(stale), decideAt)).toBe(false);
    expect((await reload(experiment._id)).status).toBe('running');
    // The check reads it again: the winner is found, but nothing is paused.
    expect(await checkExperiment(stale, decideAt)).toBe('winner_found');
    const won = await reload(experiment._id);
    expect(won.autoApply).toBe(false);
    expect(won.appliedAt).toBeUndefined();
    expect(await AdModel.countDocuments({ status: 'approved' })).toBe(2);
    expect(
      (await NotificationModel.findOne({ type: 'experiment.winner_found' }).lean())?.title,
    ).toBeTruthy();
  });

  it('M1: a raised minimum sample or a pause and resume in between is not ignored', async () => {
    const setup = await setUp();
    const experiment = await start(setup);
    const t0 = new Date(Date.now() + HOUR);
    await leadUntil(setup, experiment, t0);
    const decideAt = new Date(t0.getTime() + 24 * HOUR);

    const stale = await reload(experiment._id);
    await request(app).patch(expUrl(experiment)).set(setup.auth).send({ minImpressions: 50_000 });
    expect(await declareWinner(stale, await evaluateEpoch(stale), decideAt)).toBe(false);
    expect(await checkExperiment(stale, decideAt)).toBe('waiting');
    expect((await reload(experiment._id)).leaderAdId).toBeUndefined();

    const other = await setUp();
    const second = await start(other);
    await leadUntil(other, second, t0);
    const staleSecond = await reload(second._id);
    expect(
      (
        await request(app)
          .post(`${expUrl(second)}/pause`)
          .set(other.auth)
      ).status,
    ).toBe(200);
    expect(
      (
        await request(app)
          .post(`${expUrl(second)}/resume`)
          .set(other.auth)
      ).status,
    ).toBe(200);
    expect(await declareWinner(staleSecond, await evaluateEpoch(staleSecond), decideAt)).toBe(
      false,
    );
    // The streak starts again at this check.
    expect(await checkExperiment(staleSecond, decideAt)).toBe('leading');
    const fresh = await reload(second._id);
    expect(fresh.status).toBe('running');
    expect(fresh.leaderSince?.getTime()).toBe(decideAt.getTime());
  });

  it('L1: no variant servable for 24 hours in a row stops the test and tells the advertiser', async () => {
    const setup = await setUp();
    const experiment = await start(setup);
    const ids = setup.ads.map((ad) => ad._id);
    await AdModel.updateMany({ _id: trusted({ $in: ids }) }, { $set: { status: 'paused' } });
    const t0 = new Date(Date.now() + HOUR);
    expect(await checkExperiments(t0)).toMatchObject({ waiting: 1 });
    expect((await reload(experiment._id)).noServableSince?.getTime()).toBe(t0.getTime());
    const dto = await request(app).get(expUrl(experiment)).set(setup.auth);
    expect(dto.body.data.noServableSince).toBe(t0.toISOString());

    // One variant back for a while resets the clock.
    await AdModel.updateOne({ _id: ids[0] }, { $set: { status: 'approved' } });
    await checkExperiments(new Date(t0.getTime() + HOUR));
    expect((await reload(experiment._id)).noServableSince).toBeUndefined();
    await AdModel.updateOne({ _id: ids[0] }, { $set: { status: 'paused' } });
    const t1 = new Date(t0.getTime() + 2 * HOUR);
    await checkExperiments(t1);
    expect(await checkExperiments(new Date(t1.getTime() + 23 * HOUR))).toMatchObject({
      waiting: 1,
    });
    expect(await checkExperiments(new Date(t1.getTime() + 24 * HOUR))).toMatchObject({
      stopped: 1,
    });
    expect(await reload(experiment._id)).toMatchObject({
      status: 'stopped',
      stopReason: 'no_servable_variant',
    });
    expect(
      await AuditLogModel.countDocuments({
        action: 'experiment.stop',
        'after.reason': 'no_servable_variant',
      }),
    ).toBe(1);
    const note = await NotificationModel.findOne({ type: 'experiment.stopped' }).lean();
    expect(note?.body).toBe(
      'None of its ads could be shown for 24 hours, so the campaign was not delivering.',
    );
  });

  it('L2: the winner is only applied while the winning ad runs', async () => {
    const setup = await setUp();
    const experiment = await start(setup, { autoApply: false });
    const t0 = new Date(Date.now() + HOUR);
    await leadUntil(setup, experiment, t0);
    expect(await checkExperiments(new Date(t0.getTime() + 24 * HOUR))).toMatchObject({
      winner_found: 1,
    });
    const winner = setup.ads[1]!;
    await pauseAd(setup.advertiserId, winner._id.toString(), setup.ctx);
    const refused = await request(app)
      .post(`${expUrl(experiment)}/apply`)
      .set(setup.auth);
    expect(refused.status).toBe(409);
    expect(refused.body.error.message).toContain('Ad B, the winner, is not running');
    expect((await AdModel.findById(setup.ads[0]!._id).lean())?.status).toBe('approved');
    expect((await reload(experiment._id)).appliedAt).toBeUndefined();

    // Auto-apply in the job: skipped, with the reason stored and audited.
    await ExperimentModel.updateOne(
      { _id: experiment._id },
      { $set: { autoApply: true, pendingFollowUp: true } },
    );
    await NotificationModel.deleteMany({});
    expect(await followUpExperiment(experiment._id)).toBe(true);
    const skipped = await reload(experiment._id);
    expect(skipped).toMatchObject({ applySkipReason: 'winner_not_running' });
    expect(skipped.pendingFollowUp).toBeUndefined();
    expect(await AuditLogModel.countDocuments({ action: 'experiment.apply_skipped' })).toBe(1);
    expect((await AdModel.findById(setup.ads[0]!._id).lean())?.status).toBe('approved');
    const note = await NotificationModel.findOne({ type: 'experiment.winner_found' }).lean();
    expect(note).toBeTruthy();

    // Once it runs again, the advertiser applies it by hand.
    await resumeAd(setup.advertiserId, winner._id.toString(), setup.ctx);
    const applied = await request(app)
      .post(`${expUrl(experiment)}/apply`)
      .set(setup.auth);
    expect(applied.status).toBe(200);
    expect(applied.body.data).toMatchObject({ applySkipReason: null });
    expect(applied.body.data.appliedAt).toBeTruthy();
    expect((await AdModel.findById(setup.ads[0]!._id).lean())?.status).toBe('paused');
  });

  it('L3: an apply or a notification a crash cut short is finished later', async () => {
    const setup = await setUp();
    const experiment = await start(setup, { autoApply: false });
    const t0 = new Date(Date.now() + HOUR);
    await leadUntil(setup, experiment, t0);
    await checkExperiments(new Date(t0.getTime() + 24 * HOUR));
    // A manual apply that stopped after pausing the loser: it can run again.
    await AdModel.updateOne(
      { _id: setup.ads[0]!._id },
      { $set: { status: 'paused', pausedBy: 'experiment' } },
    );
    const retried = await request(app)
      .post(`${expUrl(experiment)}/apply`)
      .set(setup.auth);
    expect(retried.status).toBe(200);
    expect(retried.body.data.appliedAt).toBeTruthy();
    expect(await AuditLogModel.countDocuments({ action: 'experiment.apply' })).toBe(1);

    // An auto-apply decision whose follow-up never ran (crash after the decision).
    const other = await setUp();
    const second = await start(other);
    await leadUntil(other, second, t0);
    await ExperimentModel.updateOne(
      { _id: second._id },
      {
        $set: {
          status: 'winner_found',
          pendingFollowUp: true,
          result: (await reload(experiment._id)).result,
        },
      },
    );
    await ExperimentModel.updateOne(
      { _id: second._id },
      {
        $set: {
          'result.winnerAdId': other.ads[1]!._id,
          'result.variants.0.adId': other.ads[0]!._id,
          'result.variants.1.adId': other.ads[1]!._id,
          'result.comparisons.0.adId': other.ads[0]!._id,
        },
      },
    );
    await NotificationModel.deleteMany({});
    await checkExperiments(new Date(t0.getTime() + 25 * HOUR));
    const finished = await reload(second._id);
    expect(finished.appliedAt).toBeTruthy();
    expect(finished.pendingFollowUp).toBeUndefined();
    expect((await AdModel.findById(other.ads[0]!._id).lean())?.status).toBe('paused');
    expect(await NotificationModel.countDocuments({ type: 'experiment.winner_found' })).toBe(1);
    // A second run sends nothing more.
    await checkExperiments(new Date(t0.getTime() + 26 * HOUR));
    expect(await NotificationModel.countDocuments({ type: 'experiment.winner_found' })).toBe(1);
  });

  it('L4: reversed traffic restarts a running streak, holds auto-apply, and tells a decided one', async () => {
    const setup = await setUp();
    const experiment = await start(setup);
    const click = (impressionId: string) => ({
      type: 'click' as const,
      at: new Date(Date.now() - HOUR),
      impressionId,
      advertiserId: setup.advertiser._id,
      campaignId: setup.campaign._id,
      adId: setup.ads[1]!._id,
      publisherId: setup.publisher._id,
      siteId: setup.site._id,
      adUnitId: setup.unit._id,
      billable: false,
      costMicros: 0,
      clickId: `${impressionId}-clickid-xxxxxxxx`.slice(0, 32),
      experimentId: experiment._id,
      experimentEpoch: 1,
      expiresAt: new Date(Date.now() + DAY),
    });
    const reverse = () =>
      reverseSiteTraffic(
        {
          siteId: setup.site._id.toString(),
          from: new Date(Date.now() - 2 * HOUR),
          to: new Date(Date.now() - 60_000),
          reason: 'Click farm',
        },
        adminCtx,
      );
    await ExperimentModel.updateOne(
      { _id: experiment._id },
      { $set: { leaderAdId: setup.ads[1]!._id, leaderSince: new Date(Date.now() - DAY) } },
    );
    await EventModel.create(click('imp-rev-1'));
    await reverse();
    const flagged = await reload(experiment._id);
    expect(flagged.trafficReversedAt).toBeTruthy();
    expect(flagged.leaderAdId).toBeUndefined();
    expect(await AuditLogModel.countDocuments({ action: 'experiment.traffic_reversed' })).toBe(1);
    // Traffic of an old epoch only: nothing happens.
    await ExperimentModel.updateOne({ _id: experiment._id }, { $inc: { epoch: 1 } });
    await EventModel.create(click('imp-rev-2'));
    await reverse();
    expect(await AuditLogModel.countDocuments({ action: 'experiment.traffic_reversed' })).toBe(1);
    await ExperimentModel.updateOne({ _id: experiment._id }, { $inc: { epoch: -1 } });

    // A winner found within 24 hours of a reversal is not applied automatically.
    const t0 = new Date(Date.now() + HOUR);
    await leadUntil(setup, experiment, t0);
    const decideAt = new Date(t0.getTime() + 24 * HOUR);
    await ExperimentModel.updateOne(
      { _id: experiment._id },
      { $set: { trafficReversedAt: new Date(decideAt.getTime() - HOUR) } },
    );
    expect(await checkExperiments(decideAt)).toMatchObject({ winner_found: 1 });
    const won = await reload(experiment._id);
    expect(won).toMatchObject({ status: 'winner_found', applySkipReason: 'traffic_reversed' });
    expect(won.appliedAt).toBeUndefined();
    expect(await AdModel.countDocuments({ status: 'approved' })).toBe(2);

    // Traffic behind the decided result is reversed later: the advertiser is told.
    await EventModel.create(click('imp-rev-3'));
    await reverse();
    const note = await NotificationModel.findOne({ type: 'experiment.traffic_reversed' }).lean();
    expect(note?.title).toBe('Some traffic of "Headline test" was invalid');
    const dto = await request(app).get(expUrl(experiment)).set(setup.auth);
    expect(dto.body.data.trafficReversedAt).toBeTruthy();
    expect(dto.body.data.applySkipReason).toBe('traffic_reversed');
  });

  it('L5: settings cannot change once the test ended between the read and the write', async () => {
    const setup = await setUp();
    const experiment = await start(setup);
    const stale = await reload(experiment._id);
    await ExperimentModel.updateOne({ _id: experiment._id }, { $set: { status: 'no_winner' } });
    const spy = vi
      .spyOn(ExperimentModel, 'findOne')
      .mockReturnValueOnce({ lean: () => Promise.resolve(stale) } as never);
    await expect(
      updateExperiment(
        setup.advertiserId,
        experiment._id.toString(),
        { autoApply: false },
        setup.ctx,
      ),
    ).rejects.toMatchObject({ status: 409 });
    spy.mockRestore();
    expect((await reload(experiment._id)).autoApply).toBe(true);
  });

  it('L7: at most 50 tests per campaign, the list shows the newest 50, and changes are rate limited', async () => {
    const setup = await setUp();
    const base = await start(setup);
    const { _id: _ignored, ...rest } = base;
    await ExperimentModel.collection.insertMany(
      Array.from({ length: 50 }, (_, index) => ({
        ...rest,
        name: `Old ${index.toString()}`,
        status: 'stopped',
        stopReason: 'advertiser',
        createdAt: new Date(Date.now() - (index + 1) * DAY),
      })),
    );
    await request(app)
      .post(`${expUrl(base)}/stop`)
      .set(setup.auth);
    const refused = await request(app)
      .post(`/api/v1/advertiser/campaigns/${setup.campaign._id.toString()}/experiments`)
      .set(setup.auth)
      .send({ name: 'One more', adIds: setup.ads.map((ad) => ad._id.toString()), goal: 'ctr' });
    expect(refused.status).toBe(409);
    expect(refused.body.error.message).toContain('at most 50 A/B tests');
    const list = await request(app)
      .get(`/api/v1/advertiser/campaigns/${setup.campaign._id.toString()}/experiments`)
      .set(setup.auth);
    expect(list.body.data).toHaveLength(50);
    expect(list.body.data[0].id).toBe(base._id.toString());

    // 60 changes an hour per user (the stop and the refused start used two); the 61st is refused.
    const statuses: number[] = [];
    for (let i = 0; i < 58; i += 1)
      statuses.push(
        (
          await request(app)
            .patch(expUrl(base))
            .set(setup.auth)
            .send({ name: `Name ${i.toString()}` })
        ).status,
      );
    expect(new Set(statuses)).toEqual(new Set([200]));
    expect(
      (await request(app).patch(expUrl(base)).set(setup.auth).send({ name: 'x1' })).status,
    ).toBe(429);
  });

  it('L8: an hour without new trials does not count towards the 24 hours', async () => {
    const setup = await setUp();
    const experiment = await start(setup);
    const t0 = new Date(Date.now() + HOUR);
    await setStats(setup, experiment, [
      { impressions: 10_000, clicks: 150 },
      { impressions: 10_000, clicks: 200 },
    ]);
    await checkExperiments(t0);
    // The campaign ran out of budget: no new data for 24 hours.
    const idleUntil = new Date(t0.getTime() + 24 * HOUR);
    expect(await checkExperiments(idleUntil)).toMatchObject({ leading: 1, winner_found: 0 });
    expect((await reload(experiment._id)).leaderSince?.getTime()).toBe(idleUntil.getTime());
    // Data again: 24 hours with data are still needed.
    await setStats(setup, experiment, [
      { impressions: 11_000, clicks: 165 },
      { impressions: 11_000, clicks: 220 },
    ]);
    expect(await checkExperiments(new Date(idleUntil.getTime() + 12 * HOUR))).toMatchObject({
      leading: 1,
    });
    await setStats(setup, experiment, [
      { impressions: 12_000, clicks: 180 },
      { impressions: 12_000, clicks: 240 },
    ]);
    expect(await checkExperiments(new Date(idleUntil.getTime() + 24 * HOUR))).toMatchObject({
      winner_found: 1,
    });
  });
});
