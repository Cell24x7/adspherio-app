/**
 * Conversion tracking (CNV-01..05, plan 12): click ids, goals, conversion calls, the processor,
 * the rollups and reversals.
 */
import {
  AccountStatus,
  CLICK_ID_PARAM,
  ConversionHitResult,
  Role,
  istDayKey,
} from '@adspherio/shared';
import type { Job } from 'bullmq';
import { Types } from 'mongoose';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { env } from '@/config/env';
import { processConversionsJob } from '@/jobs/processors/conversions.processor';
import { CONVERSION_ATTEMPTS } from '@/jobs/queues';
import { encryptField } from '@/lib/crypto';
import { LIMITS, pointsUsed } from '@/lib/rateLimit';
import { closeRedis } from '@/lib/redis';
import { AdvertiserProfileModel } from '@/modules/accounts/advertiserProfile.model';
import { AdModel } from '@/modules/ads/ad.model';
import { startSession } from '@/modules/auth/auth.service';
import { AuditLogModel } from '@/modules/audit/auditLog.model';
import { CampaignModel } from '@/modules/campaigns/campaign.model';
import { clickIdForImpression, newClickId, withClickId } from '@/modules/conversions/clickId';
import {
  ClickNotYetStored,
  MAX_BROWSER_CONVERSIONS_PER_CLICK,
  processConversion,
} from '@/modules/conversions/conversion.processor';
import { orderHashOf, signPostback } from '@/modules/conversions/conversion.routes';
import { ConversionGoalModel } from '@/modules/conversions/conversionGoal.model';
import { ConversionHitModel } from '@/modules/conversions/conversionHit.model';
import { EventModel } from '@/modules/events/event.model';
import { reverseSiteTraffic } from '@/modules/fraud/fraud.service';
import { LedgerEntryModel } from '@/modules/wallet/ledgerEntry.model';
import { refreshSnapshot, resetSnapshotForTests } from '@/modules/serving/snapshot';
import { newImpressionId, signAdToken } from '@/modules/serving/token';
import { ConversionDailyModel } from '@/modules/stats/conversionDaily.model';
import { RollupStateModel } from '@/modules/stats/rollupState.model';
import { runRollup } from '@/modules/stats/rollup.service';
import { StatsDailyModel } from '@/modules/stats/statsDaily.model';
import { StatsPincodeDailyModel } from '@/modules/stats/statsPincodeDaily.model';

import { createLiveCampaign, createPublisherSite } from './helpers/serving';
import { isReachable, warnSkipped } from './helpers/services';
import {
  createUser,
  queuedConversions,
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
const ctx = { actorRole: 'system' as const, ip: '127.0.0.1', ipHash: 'x', userAgent: 'test' };
const DAY = 86_400_000;

beforeAll(startTestDb, 120_000);
afterAll(async () => {
  await stopTestDb();
  if (redisUp) await closeRedis();
});
beforeEach(async () => {
  await resetTestDb();
  resetSnapshotForTests();
  queuedConversions.length = 0;
  queuedEvents.length = 0;
});

const bearer = async (user: Awaited<ReturnType<typeof createUser>>) => ({
  Authorization: `Bearer ${(await startSession(user, ctx)).accessToken}`,
});

/** A live campaign, a publisher site and one stored ad click with a click id. */
async function clickSetup(
  options: { at?: Date; invalid?: boolean; pincode?: string; billable?: boolean } = {},
) {
  const pub = await createPublisherSite();
  const live = await createLiveCampaign({ pricingModel: 'cpc', bidPaise: 300 });
  const clickId = newClickId();
  const click = await EventModel.create({
    type: 'click',
    at: options.at ?? new Date(),
    impressionId: newImpressionId(),
    dedupeKey: `${newImpressionId()}:click`,
    advertiserId: live.advertiser._id,
    campaignId: live.campaign._id,
    adId: live.ad._id,
    publisherId: pub.publisher._id,
    siteId: pub.site._id,
    adUnitId: pub.unit._id,
    pricingModel: 'cpc',
    billable: options.billable ?? false,
    costMicros: options.billable ? 3_000_000 : 0,
    ...(options.invalid ? { invalidReason: 'bot_user_agent' } : {}),
    geo: {
      countryCode: 'IN',
      stateCode: 'MH',
      cityCode: 'pune',
      pincode: options.pincode ?? '411001',
    },
    device: 'mobile',
    os: 'android',
    clickId,
    expiresAt: new Date(Date.now() + 90 * DAY),
  });
  const goal = await ConversionGoalModel.create({
    advertiserId: live.advertiser._id,
    name: 'Purchase',
    type: 'purchase',
    counting: 'every',
    key: `goalkey_${newClickId()}`.slice(0, 32),
  });
  return { ...pub, ...live, clickId, click, goal };
}

const job = (
  goalKey: string,
  extra: Partial<Parameters<typeof processConversion>[0]> = {},
): Parameters<typeof processConversion>[0] => ({
  goalKey,
  source: 'script',
  receivedAt: Date.now(),
  ...extra,
});

describe('click ids (CNV-02)', () => {
  it('adds adsp_cid to the landing URL, replacing an old one and keeping the rest', () => {
    const id = 'abcdefghijklmnop1234';
    expect(withClickId('https://shop.example/p?a=1#top', id)).toBe(
      `https://shop.example/p?a=1&${CLICK_ID_PARAM}=${id}#top`,
    );
    expect(withClickId(`https://shop.example/?${CLICK_ID_PARAM}=old`, id)).toBe(
      `https://shop.example/?${CLICK_ID_PARAM}=${id}`,
    );
    expect(withClickId('not a url', id)).toBe('not a url');
    expect(newClickId()).toMatch(/^[A-Za-z0-9_-]{22}$/);
  });

  it('keeps the rest of the query exactly as written (signed affiliate links)', () => {
    const id = 'abcdefghijklmnop1234';
    const signed = 'https://aff.example/go?q=red%20shoes&x=a+b&sig=Zm9v%2Fbar%3D#frag';
    expect(withClickId(signed, id)).toBe(
      `https://aff.example/go?q=red%20shoes&x=a+b&sig=Zm9v%2Fbar%3D&${CLICK_ID_PARAM}=${id}#frag`,
    );
    // An old id is replaced wherever it is; no query and an empty query work too.
    expect(withClickId(`https://shop.example/p?${CLICK_ID_PARAM}=old&q=a%20b`, id)).toBe(
      `https://shop.example/p?q=a%20b&${CLICK_ID_PARAM}=${id}`,
    );
    expect(withClickId('https://shop.example/p?', id)).toBe(
      `https://shop.example/p?${CLICK_ID_PARAM}=${id}`,
    );
  });

  it('gives every click on an impression the same unguessable id', () => {
    const impression = newImpressionId();
    expect(clickIdForImpression(impression)).toBe(clickIdForImpression(impression));
    expect(clickIdForImpression(impression)).toMatch(/^[A-Za-z0-9_-]{22}$/);
    expect(clickIdForImpression(impression)).not.toBe(clickIdForImpression(newImpressionId()));
    expect(clickIdForImpression(impression)).not.toContain(impression);
  });

  it.skipIf(!redisUp)('the click redirect adds the id and queues it with the click', async () => {
    const pub = await createPublisherSite();
    const live = await createLiveCampaign({ pricingModel: 'cpc', bidPaise: 300 });
    await refreshSnapshot();
    const impressionId = newImpressionId();
    const token = signAdToken({
      i: impressionId,
      c: live.campaign._id.toString(),
      a: live.ad._id.toString(),
      u: pub.unit._id.toString(),
      s: pub.site._id.toString(),
      p: pub.publisher._id.toString(),
      v: live.advertiser._id.toString(),
      m: 'cpc',
      b: 300,
      t: Date.now(),
      h: 'hash',
      f: 'banner',
      k: 'paid',
      q: 'person-1',
    });
    const res = await request(app).get('/ad/v1/click').query({ t: token });
    expect(res.status).toBe(302);
    const location = new URL(res.headers.location as string);
    const clickId = location.searchParams.get(CLICK_ID_PARAM);
    expect(clickId).toMatch(/^[A-Za-z0-9_-]{22}$/);
    expect(location.searchParams.get('utm_source')).toBe('adspherio');
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(queuedEvents.at(-1)).toMatchObject({ events: [{ type: 'click', clickId }] });
    // A repeat click on the same impression lands with the same id (review L2).
    expect(clickId).toBe(clickIdForImpression(impressionId));
    const again = await request(app).get('/ad/v1/click').query({ t: token });
    expect(new URL(again.headers.location as string).searchParams.get(CLICK_ID_PARAM)).toBe(
      clickId,
    );

    // Turned off on the ad: the landing URL is left alone.
    await AdModel.updateOne({ _id: live.ad._id }, { $set: { appendClickId: false } });
    resetSnapshotForTests();
    await refreshSnapshot();
    const plain = await request(app).get('/ad/v1/click').query({ t: token });
    expect(plain.headers.location).toBe('https://shop.example/diwali?utm_source=adspherio');
  });
});

describe('goals API (CNV-01)', () => {
  it('creates, lists, edits, archives and restores; advertisers see only their own', async () => {
    const advertiser = await createUser({ role: Role.Advertiser, status: AccountStatus.Active });
    const auth = await bearer(advertiser);
    const created = await request(app).post('/api/v1/advertiser/conversions/goals').set(auth).send({
      name: 'Order placed',
      type: 'purchase',
      counting: 'every',
      defaultValuePaise: 50_000,
    });
    expect(created.status).toBe(201);
    const goal = created.body.data as { id: string; key: string; status: string };
    expect(goal.key).toMatch(/^[A-Za-z0-9_-]{20}$/);
    expect(goal.status).toBe('active');

    const edited = await request(app)
      .put(`/api/v1/advertiser/conversions/goals/${goal.id}`)
      .set(auth)
      .send({
        name: 'Sign-up',
        type: 'signup',
        counting: 'one_per_click',
        defaultValuePaise: null,
      });
    expect(edited.body.data).toMatchObject({
      name: 'Sign-up',
      counting: 'one_per_click',
      defaultValuePaise: null,
      key: goal.key,
    });

    const archived = await request(app)
      .post(`/api/v1/advertiser/conversions/goals/${goal.id}/archive`)
      .set(auth);
    expect(archived.body.data.status).toBe('archived');
    const listed = await request(app)
      .get('/api/v1/advertiser/conversions/goals')
      .query({ status: 'archived' })
      .set(auth);
    expect(listed.body.data).toHaveLength(1);
    const restored = await request(app)
      .post(`/api/v1/advertiser/conversions/goals/${goal.id}/restore`)
      .set(auth);
    expect(restored.body.data.status).toBe('active');

    const other = await createUser({ role: Role.Advertiser, status: AccountStatus.Active });
    const otherAuth = await bearer(other);
    expect(
      (await request(app).get('/api/v1/advertiser/conversions/goals').set(otherAuth)).body.data,
    ).toHaveLength(0);
    expect(
      (
        await request(app)
          .post(`/api/v1/advertiser/conversions/goals/${goal.id}/archive`)
          .set(otherAuth)
      ).status,
    ).toBe(404);

    const publisher = await createUser({ role: Role.Publisher, status: AccountStatus.Active });
    expect(
      (
        await request(app)
          .get('/api/v1/advertiser/conversions/goals')
          .set(await bearer(publisher))
      ).status,
    ).toBe(403);
  });

  it('tells the advertiser where the install code points', async () => {
    const advertiser = await createUser({ role: Role.Advertiser });
    const res = await request(app)
      .get('/api/v1/advertiser/conversions/install')
      .set(await bearer(advertiser));
    expect(res.status).toBe(200);
    expect(res.body.data).toEqual({
      scriptUrl: (
        env.AD_TAG_URL ?? `${(env.AD_SERVER_URL ?? env.API_PUBLIC_URL).replace(/\/+$/, '')}/tag.js`
      ).replace(/tag\.js$/, 'conv.js'),
      adServerOrigin: (env.AD_SERVER_URL ?? env.API_PUBLIC_URL).replace(/\/+$/, ''),
      clickWindowDays: 7,
    });
    expect(res.body.data.scriptUrl).toMatch(/\/conv\.js$/);
    const publisher = await createUser({ role: Role.Publisher });
    expect(
      (
        await request(app)
          .get('/api/v1/advertiser/conversions/install')
          .set(await bearer(publisher))
      ).status,
    ).toBe(403);
  });

  it('allows at most 20 active goals', async () => {
    const advertiser = await createUser({ role: Role.Advertiser, status: AccountStatus.Active });
    await ConversionGoalModel.insertMany(
      Array.from({ length: 20 }, (_, index) => ({
        advertiserId: advertiser._id,
        name: `Goal ${index.toString()}`,
        type: 'lead',
        counting: 'every',
        key: `goalkey_limit_${index.toString().padStart(6, '0')}`,
      })),
    );
    const res = await request(app)
      .post('/api/v1/advertiser/conversions/goals')
      .set(await bearer(advertiser))
      .send({ name: 'One more', type: 'lead', counting: 'every' });
    expect(res.status).toBe(409);
  });

  it('makes a postback secret that is shown once and stored encrypted', async () => {
    const advertiser = await createUser({ role: Role.Advertiser, status: AccountStatus.Active });
    await AdvertiserProfileModel.create({
      userId: advertiser._id,
      businessName: 'Shop',
      contactPerson: 'Asha',
      phone: '+919876543210',
      address: { line1: '1 FC Road', city: 'Pune', stateCode: 'MH', pincode: '411004' },
    });
    const auth = await bearer(advertiser);
    const made = await request(app)
      .post('/api/v1/advertiser/conversions/postback-secret')
      .set(auth);
    expect(made.status).toBe(201);
    expect(made.headers['cache-control']).toBe('no-store');
    expect(made.body.data.secret).toMatch(/^adsp_pb_/);
    const profile = await AdvertiserProfileModel.findOne({ userId: advertiser._id }).lean();
    expect(profile?.conversionPostbackSecret).not.toContain(made.body.data.secret);
    const status = await request(app)
      .get('/api/v1/advertiser/conversions/postback-secret')
      .set(auth);
    expect(status.body.data).toMatchObject({ exists: true });
    expect(JSON.stringify(status.body)).not.toContain('adsp_pb_');
  });
});

describe('conversion processor (CNV-02, C1–C5)', () => {
  it('counts a conversion with the click’s dimensions and value, and logs it', async () => {
    const setup = await clickSetup();
    const outcome = await processConversion(
      job(setup.goal.key, { clickId: setup.clickId, valuePaise: 99_900 }),
      { lastAttempt: false },
    );
    expect(outcome.result).toBe(ConversionHitResult.Counted);
    const conversion = await EventModel.findOne({ type: 'conversion' }).lean();
    expect(conversion).toMatchObject({
      billable: false,
      costMicros: 0,
      clickId: setup.clickId,
      valueMicros: 99_900 * 10_000,
      device: 'mobile',
      geo: { pincode: '411001' },
    });
    expect(conversion?.campaignId?.equals(setup.campaign._id)).toBe(true);
    expect(conversion?.siteId.equals(setup.site._id)).toBe(true);
    const hit = await ConversionHitModel.findOne().lean();
    expect(hit).toMatchObject({ result: 'counted', clickIdEnd: setup.clickId.slice(-6) });
    expect((await ConversionGoalModel.findById(setup.goal._id).lean())?.lastHitAt).toBeTruthy();
  });

  it('drops repeats of the same order; one_per_click goals count once per click', async () => {
    const setup = await clickSetup();
    const order = { clickId: setup.clickId, orderHash: orderHashOf(setup.goal.key, 'A-1') };
    expect(
      (await processConversion(job(setup.goal.key, order), { lastAttempt: true })).result,
    ).toBe('counted');
    expect(
      (await processConversion(job(setup.goal.key, order), { lastAttempt: true })).result,
    ).toBe('duplicate');
    // `every` without an order id: each call counts.
    await processConversion(job(setup.goal.key, { clickId: setup.clickId }), { lastAttempt: true });
    await processConversion(job(setup.goal.key, { clickId: setup.clickId }), { lastAttempt: true });
    expect(await EventModel.countDocuments({ type: 'conversion' })).toBe(3);

    await ConversionGoalModel.updateOne(
      { _id: setup.goal._id },
      { $set: { counting: 'one_per_click' } },
    );
    await EventModel.deleteMany({ type: 'conversion' });
    const once = job(setup.goal.key, { clickId: setup.clickId });
    expect((await processConversion(once, { lastAttempt: true })).result).toBe('counted');
    expect((await processConversion(once, { lastAttempt: true })).result).toBe('duplicate');
    // Another order id does not get round one_per_click (review M2).
    const otherOrder = job(setup.goal.key, {
      clickId: setup.clickId,
      orderHash: orderHashOf(setup.goal.key, 'B-2'),
    });
    expect((await processConversion(otherOrder, { lastAttempt: true })).result).toBe('duplicate');
  });

  it('a retried `every` call without an order id counts once (review L3)', async () => {
    const setup = await clickSetup();
    const call = job(setup.goal.key, { clickId: setup.clickId, nonce: 'nonce_abcdefghijklmn' });
    expect((await processConversion(call, { lastAttempt: true })).result).toBe('counted');
    expect((await processConversion(call, { lastAttempt: true })).result).toBe('duplicate');
    const next = job(setup.goal.key, { clickId: setup.clickId, nonce: 'nonce_opqrstuvwxyz01' });
    expect((await processConversion(next, { lastAttempt: true })).result).toBe('counted');
    expect(await EventModel.countDocuments({ type: 'conversion' })).toBe(2);

    // A job queued before the nonce existed dedupes on its job id instead.
    const oldJob = {
      id: '42',
      attemptsMade: CONVERSION_ATTEMPTS - 1,
      data: job(setup.goal.key, { clickId: setup.clickId }),
    } as unknown as Job;
    expect(await processConversionsJob(oldJob)).toEqual({ result: 'counted' });
    expect(await processConversionsJob(oldJob)).toEqual({ result: 'duplicate' });
  });

  it('caps browser conversions per click and goal; postbacks are not capped', async () => {
    const setup = await clickSetup();
    const results: string[] = [];
    for (let i = 0; i <= MAX_BROWSER_CONVERSIONS_PER_CLICK; i += 1)
      results.push(
        (
          await processConversion(
            job(setup.goal.key, {
              clickId: setup.clickId,
              source: i % 2 ? 'pixel' : 'script',
              nonce: `nonce_${String(i).padStart(14, '0')}`,
            }),
            { lastAttempt: true },
          )
        ).result,
      );
    expect(results).toEqual([
      ...Array.from({ length: MAX_BROWSER_CONVERSIONS_PER_CLICK }, () => 'counted'),
      'click_limit',
    ]);
    expect(
      (
        await processConversion(
          job(setup.goal.key, {
            clickId: setup.clickId,
            source: 'postback',
            nonce: 'nonce_postback000001',
          }),
          { lastAttempt: true },
        )
      ).result,
    ).toBe('counted');
    expect(await ConversionHitModel.countDocuments({ result: 'click_limit' })).toBe(1);
    expect(await EventModel.countDocuments({ type: 'conversion' })).toBe(
      MAX_BROWSER_CONVERSIONS_PER_CLICK + 1,
    );
  });

  it('rejects calls with no click, an unknown or foreign click, an invalid or old click', async () => {
    const setup = await clickSetup();
    const result = async (extra: Partial<Parameters<typeof processConversion>[0]>) =>
      (await processConversion(job(setup.goal.key, extra), { lastAttempt: true })).result;

    expect(await result({})).toBe('no_click');
    expect(await result({ clickId: 'unknownclickid_00000000' })).toBe('unknown_click');
    // Not the last try yet: the click may still be in the events queue.
    await expect(
      processConversion(job(setup.goal.key, { clickId: 'unknownclickid_00000000' }), {
        lastAttempt: false,
      }),
    ).rejects.toBeInstanceOf(ClickNotYetStored);

    // A click of another advertiser.
    const other = await clickSetup();
    expect(await result({ clickId: other.clickId })).toBe('unknown_click');

    const invalid = await clickSetup({ invalid: true });
    expect(
      (
        await processConversion(job(invalid.goal.key, { clickId: invalid.clickId }), {
          lastAttempt: true,
        })
      ).result,
    ).toBe('invalid_click');

    const old = await clickSetup({ at: new Date(Date.now() - 8 * DAY) });
    expect(
      (await processConversion(job(old.goal.key, { clickId: old.clickId }), { lastAttempt: true }))
        .result,
    ).toBe('outside_window');

    await ConversionGoalModel.updateOne({ _id: setup.goal._id }, { $set: { status: 'archived' } });
    expect(await result({ clickId: setup.clickId })).toBe('goal_archived');
    expect(await EventModel.countDocuments({ type: 'conversion' })).toBe(0);

    expect(
      (await processConversion(job('nosuchgoalkey_000000'), { lastAttempt: true })).result,
    ).toBe('unknown_goal');
  });

  it('caps huge values and uses the goal’s default value', async () => {
    const setup = await clickSetup();
    await ConversionGoalModel.updateOne(
      { _id: setup.goal._id },
      { $set: { defaultValuePaise: 20_000 } },
    );
    await processConversion(job(setup.goal.key, { clickId: setup.clickId }), { lastAttempt: true });
    await processConversion(
      job(setup.goal.key, { clickId: setup.clickId, valuePaise: 99_00_00_000_00 }),
      { lastAttempt: true },
    );
    const values = (await EventModel.find({ type: 'conversion' }).sort({ _id: 1 }).lean()).map(
      (event) => event.valueMicros,
    );
    expect(values).toEqual([20_000 * 10_000, 10_00_000_00 * 10_000]);
    // The capped one is flagged on the event and in the hit log (plan 12 C2).
    const flags = (await EventModel.find({ type: 'conversion' }).sort({ _id: 1 }).lean()).map(
      (event) => event.valueCapped ?? false,
    );
    expect(flags).toEqual([false, true]);
    const hits = await ConversionHitModel.find().sort({ _id: 1 }).lean();
    expect(hits.map((hit) => hit.valueCapped ?? false)).toEqual([false, true]);
    const listed = await request(app)
      .get('/api/v1/advertiser/conversions/hits')
      .set(await bearer(setup.advertiser));
    expect(listed.body.data[0]).toMatchObject({ valuePaise: 10_00_000_00, valueCapped: true });
    expect(listed.body.data[1]).not.toHaveProperty('valueCapped');
  });
});

describe('conversion endpoints (CNV-02, C6)', () => {
  it('conv.js calls answer 204 and are queued with a hashed order id', async () => {
    const res = await request(app)
      .post('/ad/v1/conv')
      .set('Content-Type', 'text/plain')
      .send(
        JSON.stringify({
          g: 'goalkey_purchase_0001',
          c: 'abcdefghijklmnop1234',
          v: 499.5,
          o: 'A-1',
        }),
      );
    expect(res.status).toBe(204);
    expect(res.headers['access-control-allow-origin']).toBe('*');
    expect(res.headers['set-cookie']).toBeUndefined();
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(queuedConversions).toHaveLength(1);
    expect(queuedConversions[0]).toMatchObject({
      goalKey: 'goalkey_purchase_0001',
      clickId: 'abcdefghijklmnop1234',
      valuePaise: 49_950,
      source: 'script',
      orderHash: orderHashOf('goalkey_purchase_0001', 'A-1'),
    });
    expect(JSON.stringify(queuedConversions[0])).not.toContain('A-1');

    // Bad calls still get 204 and are not queued.
    expect(
      (await request(app).post('/ad/v1/conv').set('Content-Type', 'text/plain').send('x')).status,
    ).toBe(204);
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(queuedConversions).toHaveLength(1);
  });

  it('the pixel always returns a GIF and queues valid calls', async () => {
    const res = await request(app)
      .get('/ad/v1/conv.gif')
      .query({ g: 'goalkey_purchase_0001', c: 'abcdefghijklmnop1234' });
    expect(res.status).toBe(200);
    expect(res.headers['content-type']).toBe('image/gif');
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(queuedConversions[0]).toMatchObject({ source: 'pixel' });
  });

  it('postbacks need a fresh, valid signature', async () => {
    const setup = await clickSetup();
    const secret = 'adsp_pb_test_secret_value';
    await AdvertiserProfileModel.create({
      userId: setup.advertiser._id,
      businessName: 'Shop',
      contactPerson: 'Asha',
      phone: '+919876543210',
      address: { line1: '1 FC Road', city: 'Pune', stateCode: 'MH', pincode: '411004' },
      conversionPostbackSecret: encryptField(secret),
    });
    const body = JSON.stringify({ goal: setup.goal.key, clickId: setup.clickId, value: '250' });
    const now = Math.floor(Date.now() / 1_000).toString();
    const post = (timestamp: string, signature: string, payload = body) =>
      request(app)
        .post('/ad/v1/conv/postback')
        .set('Content-Type', 'application/json')
        .set('X-Adspherio-Timestamp', timestamp)
        .set('X-Adspherio-Signature', signature)
        .send(payload);

    const ipKeys = ['::ffff:127.0.0.1', '127.0.0.1', '::1'];
    const ipPoints = async () => {
      let total = 0;
      for (const key of ipKeys) total += await pointsUsed(LIMITS.postbacksPerIp, key);
      return total;
    };

    expect((await post(now, 'sha256=00')).status).toBe(401);
    // The per-IP limit runs first; the goal's postback bucket is not touched by a bad call.
    expect(await ipPoints()).toBe(1);
    expect(await pointsUsed(LIMITS.postbacksPerGoal, setup.goal.key)).toBe(0);
    const stale = (Math.floor(Date.now() / 1_000) - 600).toString();
    expect((await post(stale, signPostback(secret, stale, body))).status).toBe(401);
    // Signed for another body.
    expect((await post(now, signPostback(secret, now, '{}'))).status).toBe(401);
    expect(queuedConversions).toHaveLength(0);

    const ok = await post(now, signPostback(secret, now, body));
    expect(ok.status).toBe(202);
    expect(queuedConversions[0]).toMatchObject({
      goalKey: setup.goal.key,
      clickId: setup.clickId,
      valuePaise: 25_000,
      source: 'postback',
    });
    expect((await post(now, 'sha256=x', '{"goal":1}')).status).toBe(400);
    // Only the good call used the goal's postback bucket, not the script and pixel one.
    expect(await pointsUsed(LIMITS.postbacksPerGoal, setup.goal.key)).toBe(1);
    expect(await pointsUsed(LIMITS.conversionsPerGoal, setup.goal.key)).toBe(0);

    // The same signed call again inside the window is a replay (review L5).
    if (redisUp) {
      const replay = await post(now, signPostback(secret, now, body));
      expect(replay.status).toBe(409);
      expect(queuedConversions).toHaveLength(1);
    }
  });
});

describe.skipIf(!redisUp)('rollups and reversals (CNV-05, RPX-01)', () => {
  it('counts conversions in the daily, per-goal and pincode rows', async () => {
    const setup = await clickSetup({ at: new Date(Date.now() - 120_000) });
    // An existing daily row from before conversions existed (no conversion fields).
    await RollupStateModel.create({ _id: 'events', watermark: new Date(Date.now() - 180_000) });
    await processConversion(job(setup.goal.key, { clickId: setup.clickId, valuePaise: 50_000 }), {
      lastAttempt: true,
      now: Date.now() - 60_000,
    });
    await runRollup(new Date());

    const daily = await StatsDailyModel.find({ campaignId: setup.campaign._id }).lean();
    const sum = (key: 'clicks' | 'conversions' | 'conversionValueMicros') =>
      daily.reduce(
        (total, row) => total + ((row as unknown as Record<string, number | undefined>)[key] ?? 0),
        0,
      );
    expect(sum('clicks')).toBe(1);
    expect(sum('conversions')).toBe(1);
    expect(sum('conversionValueMicros')).toBe(50_000 * 10_000);

    const perGoal = await ConversionDailyModel.find({ goalId: setup.goal._id }).lean();
    expect(perGoal).toHaveLength(1);
    expect(perGoal[0]).toMatchObject({ conversions: 1, conversionValueMicros: 50_000 * 10_000 });

    const pincode = await StatsPincodeDailyModel.find({ pincode: '411001' }).lean();
    expect(pincode.reduce((total, row) => total + row.clicks, 0)).toBe(1);
    expect(pincode.reduce((total, row) => total + row.conversions, 0)).toBe(1);

    // A second run adds to rows that already exist.
    await processConversion(job(setup.goal.key, { clickId: setup.clickId, valuePaise: 10_000 }), {
      lastAttempt: true,
      now: Date.now() - 40_000,
    });
    await RollupStateModel.updateOne(
      { _id: 'events' },
      { $set: { watermark: new Date(Date.now() - 50_000) } },
    );
    await runRollup(new Date());
    const again = await ConversionDailyModel.findOne({ goalId: setup.goal._id }).lean();
    expect(again).toMatchObject({ conversions: 2, conversionValueMicros: 60_000 * 10_000 });
  });

  it('a reversed click takes its conversions with it', async () => {
    const setup = await clickSetup({ billable: true, at: new Date(Date.now() - 3_600_000) });
    await processConversion(job(setup.goal.key, { clickId: setup.clickId, valuePaise: 50_000 }), {
      lastAttempt: true,
    });
    await reverseSiteTraffic(
      {
        siteId: setup.site._id.toString(),
        from: new Date(Date.now() - 2 * 3_600_000),
        to: new Date(Date.now() - 60_000),
        reason: 'Click farm found in review',
      },
      ctx,
    );
    const conversion = await EventModel.findOne({ type: 'conversion' }).lean();
    expect(conversion?.invalidReason).toBe('admin_reversal');
  });

  it('a reversal also invalidates conversions of non-billable clicks, with no money', async () => {
    // A click that never billed (for example a CPM campaign's click, or one over budget).
    const setup = await clickSetup({ billable: false, at: new Date(Date.now() - 3_600_000) });
    await processConversion(job(setup.goal.key, { clickId: setup.clickId, valuePaise: 50_000 }), {
      lastAttempt: true,
      now: Date.now() - 60_000,
    });
    await RollupStateModel.create({
      _id: 'events',
      watermark: new Date(Date.now() - 3 * 3_600_000),
    });
    await runRollup(new Date());
    const conversionsCounted = async () =>
      (await StatsDailyModel.find({ campaignId: setup.campaign._id }).lean()).reduce(
        (total, row) =>
          total + ((row as unknown as Record<string, number | undefined>).conversions ?? 0),
        0,
      );
    expect(await conversionsCounted()).toBe(1);
    const reversal = await reverseSiteTraffic(
      {
        siteId: setup.site._id.toString(),
        from: new Date(Date.now() - 2 * 3_600_000),
        to: new Date(Date.now() - 60_000),
        reason: 'Click farm found in review',
      },
      ctx,
    );
    expect(reversal).toMatchObject({ events: 0, creditedPaise: 0 });
    const click = await EventModel.findById(setup.click._id).lean();
    expect(click).toMatchObject({ invalidReason: 'admin_reversal', billable: false });
    expect(click?.reversedAt).toBeUndefined();
    const conversion = await EventModel.findOne({ type: 'conversion' }).lean();
    expect(conversion?.invalidReason).toBe('admin_reversal');
    expect(await LedgerEntryModel.countDocuments({ type: 'ivt_reversal_credit' })).toBe(0);
    // The stats were rebuilt: the conversion no longer counts.
    expect(await conversionsCounted()).toBe(0);
  });
});

describe.skipIf(!redisUp)('reports with conversions and pincodes (CNV-05, RPX-01)', () => {
  async function reportSetup() {
    const setup = await clickSetup({ billable: true, at: new Date(Date.now() - 120_000) });
    const shown = (pincode: string) => ({
      type: 'rendered',
      at: new Date(Date.now() - 120_000),
      impressionId: newImpressionId(),
      advertiserId: setup.advertiser._id,
      campaignId: setup.campaign._id,
      adId: setup.ad._id,
      publisherId: setup.publisher._id,
      siteId: setup.site._id,
      adUnitId: setup.unit._id,
      pricingModel: 'cpc',
      billable: false,
      costMicros: 0,
      geo: { countryCode: 'IN', stateCode: 'MH', cityCode: 'pune', pincode },
      device: 'mobile',
      os: 'android',
      expiresAt: new Date(Date.now() + DAY),
    });
    await EventModel.insertMany([
      ...Array.from({ length: 12 }, () => shown('411001')),
      ...Array.from({ length: 3 }, () => shown('560001')),
    ]);
    const other = await ConversionGoalModel.create({
      advertiserId: setup.advertiser._id,
      name: 'Sign-up',
      type: 'signup',
      counting: 'every',
      key: `goalkey_${newClickId()}`.slice(0, 32),
    });
    await RollupStateModel.create({ _id: 'events', watermark: new Date(Date.now() - 180_000) });
    for (const [goal, valuePaise] of [
      [setup.goal, 50_000],
      [other, 20_000],
    ] as const)
      await processConversion(job(goal.key, { clickId: setup.clickId, valuePaise }), {
        lastAttempt: true,
        now: Date.now() - 60_000,
      });
    await runRollup(new Date());
    const range = `from=${istDayKey(new Date(Date.now() - DAY))}&to=${istDayKey(new Date())}`;
    return { ...setup, other, range };
  }

  it('advertisers get conversion columns, also for one goal', async () => {
    const setup = await reportSetup();
    const headers = await bearer(setup.advertiser);
    const all = await request(app)
      .get(`/api/v1/reports?${setup.range}&groupBy=campaign&sort=-conversions`)
      .set(headers);
    expect(all.status).toBe(200);
    expect(all.body.data.totals).toMatchObject({
      clicks: 1,
      spendPaise: 300,
      conversions: 2,
      conversionValuePaise: 70_000,
      conversionRate: 2,
      costPerConversionPaise: 150,
    });
    expect(all.body.data.totals.roas).toBeCloseTo(70_000 / 300);

    // The home dashboard's "Conversions today" matches the report for today (IST).
    const today = istDayKey(new Date());
    const todayReport = await request(app)
      .get(`/api/v1/reports?from=${today}&to=${today}&groupBy=campaign`)
      .set(headers);
    const dashboard = await request(app).get('/api/v1/advertiser/dashboard').set(headers);
    expect(dashboard.status).toBe(200);
    expect(dashboard.body.data.today).toMatchObject({
      conversions: todayReport.body.data.totals.conversions,
      conversionValuePaise: todayReport.body.data.totals.conversionValuePaise,
    });

    const one = await request(app)
      .get(`/api/v1/reports?${setup.range}&groupBy=date&goalId=${setup.goal._id.toString()}`)
      .set(headers);
    expect(one.status).toBe(200);
    expect(one.body.data.totals).toMatchObject({ conversions: 1, conversionValuePaise: 50_000 });
    expect(one.body.data.rows[0]).toMatchObject({ conversions: 1, clicks: 1 });

    // Goals cannot split dimensions that the per-goal rollup does not keep.
    const bad = await request(app)
      .get(`/api/v1/reports?${setup.range}&groupBy=country&goalId=${setup.goal._id.toString()}`)
      .set(headers);
    expect(bad.status).toBe(400);
  });

  it('pincode rows fold small areas; publishers see earnings but never conversions', async () => {
    const setup = await reportSetup();
    const advertiser = await request(app)
      .get(`/api/v1/reports?${setup.range}&groupBy=pincode`)
      .set(await bearer(setup.advertiser));
    expect(advertiser.status).toBe(200);
    const rows = advertiser.body.data.rows as { key: string; label: string; impressions: number }[];
    expect(rows.map((row) => [row.label, row.impressions])).toEqual([
      ['411001', 12],
      ['Other (small areas)', 3],
    ]);
    expect(advertiser.body.data.totals.conversions).toBe(2);

    const publisherHeaders = await bearer(setup.publisher);
    const publisher = await request(app)
      .get(`/api/v1/reports?${setup.range}&groupBy=pincode`)
      .set(publisherHeaders);
    expect(publisher.status).toBe(200);
    expect(publisher.body.data.totals).toMatchObject({
      impressions: 15,
      conversions: null,
      conversionValuePaise: null,
      roas: null,
    });
    expect(publisher.body.data.totals.publisherRevenuePaise).toBeGreaterThan(0);
    const goal = await request(app)
      .get(`/api/v1/reports?${setup.range}&groupBy=site&goalId=${setup.goal._id.toString()}`)
      .set(publisherHeaders);
    expect(goal.status).toBe(400);
    // Sorting by conversion columns falls back to the default for publishers (review L1).
    for (const sort of ['-conversions', 'conversionValue']) {
      const sorted = await request(app)
        .get(`/api/v1/reports?${setup.range}&groupBy=pincode&sort=${sort}`)
        .set(publisherHeaders);
      expect(sorted.status).toBe(200);
      expect(sorted.body.data.rows).toEqual(publisher.body.data.rows);
    }
  });
});

describe.skipIf(!redisUp)('campaign goals (CNV-04)', () => {
  const goalFor = (advertiserId: Types.ObjectId, status: 'active' | 'archived' = 'active') =>
    ConversionGoalModel.create({
      advertiserId,
      name: `Goal ${status}`,
      type: 'lead',
      counting: 'one_per_click',
      status,
      key: `goalkey_${newClickId()}`.slice(0, 32),
    });

  it('stores the advertiser’s own active goals, returns, copies and clears them', async () => {
    const live = await createLiveCampaign();
    const headers = await bearer(live.advertiser);
    const url = `/api/v1/advertiser/campaigns/${live.campaign._id.toString()}`;
    const goal = await goalFor(live.advertiser._id);
    const goalId = goal._id.toString();

    // Campaigns saved before CNV-04 have no list.
    await CampaignModel.collection.updateOne(
      { _id: live.campaign._id },
      { $unset: { conversionGoalIds: '' } },
    );
    expect((await request(app).get(url).set(headers)).body.data.conversionGoalIds).toEqual([]);

    // A submitted (active) campaign can change its goals; the change is audited.
    const saved = await request(app)
      .patch(url)
      .set(headers)
      .send({ conversionGoalIds: [goalId] });
    expect(saved.status).toBe(200);
    expect(saved.body.data.conversionGoalIds).toEqual([goalId]);
    expect((await request(app).get(url).set(headers)).body.data.conversionGoalIds).toEqual([
      goalId,
    ]);
    expect(
      await AuditLogModel.countDocuments({
        action: 'campaign.update',
        targetId: live.campaign._id,
      }),
    ).toBe(1);

    const copy = await request(app).post(`${url}/duplicate`).set(headers);
    expect(copy.status).toBe(201);
    expect(copy.body.data).toMatchObject({ status: 'draft', conversionGoalIds: [goalId] });

    // Drafts too, and an empty list clears them.
    const draftUrl = `/api/v1/advertiser/campaigns/${copy.body.data.id as string}`;
    const cleared = await request(app).patch(draftUrl).set(headers).send({ conversionGoalIds: [] });
    expect(cleared.status).toBe(200);
    expect(cleared.body.data.conversionGoalIds).toEqual([]);

    const list = await request(app).get('/api/v1/advertiser/campaigns').set(headers);
    expect(list.body.data.map((c: { conversionGoalIds: string[] }) => c.conversionGoalIds)).toEqual(
      expect.arrayContaining([[goalId], []]),
    );
  });

  it('refuses another advertiser’s goal, an archived goal and repeats', async () => {
    const live = await createLiveCampaign();
    const other = await createLiveCampaign();
    const headers = await bearer(live.advertiser);
    const url = `/api/v1/advertiser/campaigns/${live.campaign._id.toString()}`;
    const own = (await goalFor(live.advertiser._id))._id.toString();
    const foreign = (await goalFor(other.advertiser._id))._id.toString();
    const archived = (await goalFor(live.advertiser._id, 'archived'))._id.toString();

    for (const ids of [[foreign], [own, archived], [new Types.ObjectId().toString()]]) {
      const res = await request(app).patch(url).set(headers).send({ conversionGoalIds: ids });
      expect(res.status).toBe(400);
      expect(res.body.error.details[0]).toMatchObject({ path: 'conversionGoalIds' });
    }
    const repeated = await request(app)
      .patch(url)
      .set(headers)
      .send({ conversionGoalIds: [own, own] });
    expect(repeated.status).toBe(400);
    expect((await CampaignModel.findById(live.campaign._id).lean())?.conversionGoalIds).toEqual([]);
  });
});
