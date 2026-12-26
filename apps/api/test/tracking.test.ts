/** Plan 07 batch 2: events, fraud checks, charges, billing batches, wallets and reversals. */
import { MICROS_PER_PAISE, Role, type EventType } from '@adspherio/shared';
import type { Job } from 'bullmq';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { env } from '@/config/env';
import { EVENTS_IMPRESSION_WAIT_MS, type EventsJobData } from '@/jobs/queues';
import { processEventsJob } from '@/jobs/processors/events.processor';
import { hashIp } from '@/lib/crypto';
import { closeRedis, getRedis } from '@/lib/redis';
import { PublisherProfileModel } from '@/modules/accounts/publisherProfile.model';
import { AuditLogModel } from '@/modules/audit/auditLog.model';
import { startSession } from '@/modules/auth/auth.service';
import { CampaignModel } from '@/modules/campaigns/campaign.model';
import { PublisherEarningModel } from '@/modules/earnings/publisherEarning.model';
import { EventModel } from '@/modules/events/event.model';
import { chargeMicros, processEvents } from '@/modules/events/event.processor';
import { onWalletChanged, runSpendBatch } from '@/modules/events/spend.service';
import { SpendBatchModel } from '@/modules/events/spendBatch.model';
import { BlocklistModel } from '@/modules/fraud/blocklist.model';
import {
  cleanRanges,
  RANGE_SOURCES,
  saveProviderRanges,
  updateDatacenterRanges,
} from '@/modules/fraud/datacenter';
import { FraudAlertModel } from '@/modules/fraud/fraudAlert.model';
import { checkCtrAnomalies, reverseSiteTraffic } from '@/modules/fraud/fraud.service';
import { counterKeys } from '@/modules/serving/counters';
import { refreshSnapshot, resetSnapshotForTests } from '@/modules/serving/snapshot';
import { newImpressionId, signAdToken, type AdTokenPayload } from '@/modules/serving/token';
import { WalletModel } from '@/modules/wallet/wallet.model';

import {
  DESKTOP_UA,
  createLiveCampaign,
  createPublisherSite,
  type CampaignInput,
} from './helpers/serving';
import { queuedEvents } from './helpers/emailQueueMock';
import { isReachable, warnSkipped } from './helpers/services';
import { createUser, resetTestDb, startTestDb, stopTestDb, testApp } from './helpers/testApp';

vi.mock('@/jobs/queues', async (importOriginal) =>
  (await import('./helpers/emailQueueMock')).mockEmailQueue(await importOriginal()),
);

const redisUp = await isReachable(env.REDIS_URL, 6379);
if (!redisUp) warnSkipped('Redis', env.REDIS_URL);

const app = testApp();
const ctx = { actorRole: 'system' as const, ip: '127.0.0.1', ipHash: 'x', userAgent: 'test' };
const VISITOR_IP = '49.36.10.20';
/** The token's IP field for a visitor IP (plan 14 review M3: other IPs are never billed). */
const hOf = (ip: string) => hashIp(ip).slice(0, 12);
/** Served this long before the events, so the views are not too soon after serving (M3). */
const SERVED_AGO_MS = 60_000;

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

async function setUp(input: CampaignInput = {}) {
  const pub = await createPublisherSite();
  const live = await createLiveCampaign(input);
  await refreshSnapshot();
  const token = (overrides: Partial<AdTokenPayload> = {}) =>
    signAdToken({
      i: newImpressionId(),
      c: live.campaign._id.toString(),
      a: live.ad._id.toString(),
      u: pub.unit._id.toString(),
      s: pub.site._id.toString(),
      p: pub.publisher._id.toString(),
      v: live.advertiser._id.toString(),
      m: live.campaign.pricingModel,
      b: live.campaign.bidPaise ?? 0,
      t: Date.now() - SERVED_AGO_MS,
      h: hOf(VISITOR_IP),
      f: 'banner',
      k: 'paid',
      q: 'person-1',
      ...overrides,
    });
  return { ...pub, ...live, token };
}

const job = (
  events: EventsJobData['events'],
  overrides: Partial<EventsJobData> = {},
): EventsJobData => ({
  events,
  ip: VISITOR_IP,
  userAgent: DESKTOP_UA,
  pageDomain: 'news.example',
  webdriver: false,
  headless: false,
  receivedAt: Date.now(),
  ...overrides,
});

/** rendered at `start`, then the given type 2 seconds later. */
async function renderThen(
  token: string,
  type: EventsJobData['events'][number]['type'],
  start = Date.now(),
  overrides: Partial<EventsJobData> = {},
) {
  await processEvents(job([{ token, type: 'rendered' }], overrides), getRedis(), start);
  return processEvents(job([{ token, type }], overrides), getRedis(), start + 2_000);
}

describe.skipIf(!redisUp)('charges (TRK-02, G10)', () => {
  it('works out CPM, CPC and CPV charges', () => {
    expect(chargeMicros('cpm', 2_000)).toBe(20_000); // ₹20 CPM = 2 paise per impression
    expect(chargeMicros('cpc', 500)).toBe(500 * MICROS_PER_PAISE);
    expect(chargeMicros('cpv', 75)).toBe(75 * MICROS_PER_PAISE);
  });

  it('CPM charges the viewable impression once; rendered and repeats are free', async () => {
    const { token, campaign } = await setUp({ bidPaise: 2_000 });
    const t = token();
    const result = await renderThen(t, 'viewable');
    expect(result).toMatchObject({ stored: 1, billed: 1 });
    const again = await processEvents(job([{ token: t, type: 'viewable' }]), getRedis());
    expect(again).toMatchObject({ stored: 0, dropped: 1 });
    const events = await EventModel.find({ campaignId: campaign._id }).lean();
    expect(events.map((event) => [event.type, event.billable, event.costMicros]).sort()).toEqual([
      ['rendered', false, 0],
      ['viewable', true, 20_000],
    ]);
    expect(events.find((event) => event.type === 'viewable')?.dedupeKey).toMatch(/:viewable$/);
  });

  it('CPC charges a valid click; CPV charges a video view', async () => {
    const cpc = await setUp({ pricingModel: 'cpc', bidPaise: 500 });
    await renderThen(cpc.token(), 'click');
    const click = await EventModel.findOne({ type: 'click' }).lean();
    expect(click).toMatchObject({ billable: true, costMicros: 500 * MICROS_PER_PAISE });

    const cpv = await setUp({ pricingModel: 'cpv', bidPaise: 75 });
    const t = cpv.token({ f: 'video' });
    await processEvents(
      job([
        { token: t, type: 'rendered' },
        { token: t, type: 'video_start' },
        { token: t, type: 'video_view', watched: 10 },
      ]),
      getRedis(),
    );
    const view = await EventModel.findOne({ type: 'video_view' }).lean();
    expect(view).toMatchObject({ billable: true, costMicros: 75 * MICROS_PER_PAISE });
  });

  it('never charges more than the daily budget or the wallet', async () => {
    const { token, campaign, advertiser } = await setUp({
      pricingModel: 'cpc',
      bidPaise: 400,
      dailyBudgetPaise: 1_000,
      walletPaise: 100_000,
    });
    // Different visitors, so no click counts as a repeat.
    for (let i = 0; i < 3; i += 1)
      await renderThen(
        token({ q: `p${i.toString()}`, h: hOf(`49.36.10.${(30 + i).toString()}`) }),
        'click',
        Date.now() + i * 10,
        { ip: `49.36.10.${(30 + i).toString()}` },
      );
    const clicks = await EventModel.find({ type: 'click' }).sort({ costMicros: -1 }).lean();
    // ₹4 + ₹4 + only ₹2 left of the ₹10 daily budget.
    expect(clicks.map((event) => event.costMicros)).toEqual(
      [400, 400, 200].map((p) => p * MICROS_PER_PAISE),
    );
    expect((await CampaignModel.findById(campaign._id).lean())?.status).toBe(
      'daily_budget_reached',
    );

    // Wallet: the Redis value is what is left before billing.
    const other = await setUp({ pricingModel: 'cpc', bidPaise: 400, walletPaise: 100 });
    await renderThen(other.token(), 'click');
    const capped = await EventModel.findOne({
      campaignId: other.campaign._id,
      type: 'click',
    }).lean();
    expect(capped?.costMicros).toBe(100 * MICROS_PER_PAISE);
    expect(Number(await getRedis().get(counterKeys.wallet(other.advertiser._id.toString())))).toBe(
      0,
    );
    expect(advertiser).toBeTruthy();
  });

  it('rebuilds a lost daily counter from the stored events (SRV-04)', async () => {
    const { token, campaign } = await setUp({
      pricingModel: 'cpc',
      bidPaise: 600,
      dailyBudgetPaise: 1_000,
    });
    await renderThen(token({ q: 'a', h: hOf('49.36.11.1') }), 'click', Date.now(), {
      ip: '49.36.11.1',
    });
    // Redis loses the counter (restart, eviction): the next charge reads the events instead.
    await getRedis().del(counterKeys.day(campaign._id.toString(), new Date()));
    await renderThen(token({ q: 'b', h: hOf('49.36.11.2') }), 'click', Date.now() + 10, {
      ip: '49.36.11.2',
    });
    const costs = (await EventModel.find({ type: 'click' }).lean()).map(
      (event) => event.costMicros,
    );
    expect(costs.sort()).toEqual([400 * MICROS_PER_PAISE, 600 * MICROS_PER_PAISE]);
  });

  it('counts each valid impression once per campaign and site for the daily caps (plan 18)', async () => {
    const { token, campaign, site } = await setUp();
    const key = counterKeys.siteImpressions(site._id.toString(), new Date());
    const field = campaign._id.toString();
    const t = token();
    await processEvents(job([{ token: t, type: 'rendered' }]), getRedis());
    await processEvents(job([{ token: t, type: 'rendered' }]), getRedis());
    expect(await getRedis().hget(key, field)).toBe('1');
    // Invalid traffic is not counted.
    await processEvents(
      job([{ token: token(), type: 'rendered' }], { userAgent: 'Googlebot/2.1' }),
      getRedis(),
    );
    expect(await getRedis().hget(key, field)).toBe('1');
    expect(await getRedis().ttl(key)).toBeLessThanOrEqual(2 * 86_400);
  });

  it('house and test tokens are never stored or billed; forged tokens are dropped', async () => {
    const { token } = await setUp();
    const result = await processEvents(
      job([
        { token: token({ k: 'test' }), type: 'viewable' },
        { token: 'forged.tokenvalue', type: 'viewable' },
      ]),
      getRedis(),
    );
    expect(result).toMatchObject({ stored: 0, dropped: 2 });
    expect(await EventModel.countDocuments()).toBe(0);
  });
});

/** The impression and its viewable, in one batch (a viewable needs its impression, M3). */
const seen = (token: string): EventsJobData['events'] => [
  { token, type: 'rendered' },
  { token, type: 'viewable' },
];

describe.skipIf(!redisUp)('invalid traffic (FRD-01..04)', () => {
  const reasonOf = async (type: 'viewable' | 'click') =>
    (await EventModel.findOne({ type }).sort({ _id: -1 }).lean())?.invalidReason;

  it('marks bots, headless browsers, data-centre and blocked IPs, never billed', async () => {
    const { token } = await setUp();
    await processEvents(job(seen(token()), { userAgent: 'Googlebot/2.1' }), getRedis());
    expect(await reasonOf('viewable')).toBe('bot_user_agent');
    await processEvents(job(seen(token()), { headless: true }), getRedis());
    expect(await reasonOf('viewable')).toBe('headless_browser');

    await BlocklistModel.create([
      { type: 'ip_range', value: '3.0.0.0/8', reason: 'datacenter:aws', active: true },
      { type: 'ip', value: '49.36.99.1/32', reason: 'manual', active: true },
    ] as never);
    await refreshSnapshot();
    await processEvents(job(seen(token()), { ip: '3.1.2.3' }), getRedis());
    expect(await reasonOf('viewable')).toBe('datacenter_ip');
    await processEvents(job(seen(token()), { ip: '49.36.99.1' }), getRedis());
    expect(await reasonOf('viewable')).toBe('blocked_ip');
    expect(await EventModel.countDocuments({ billable: true })).toBe(0);
  });

  it('marks other domains, expired tokens and the publisher’s own visits', async () => {
    const { token, publisher } = await setUp();
    await processEvents(job(seen(token()), { pageDomain: 'copycat.example' }), getRedis());
    expect(await reasonOf('viewable')).toBe('domain_mismatch');
    await processEvents(
      job([{ token: token({ t: Date.now() - 60 * 60_000 }), type: 'viewable' }]),
      getRedis(),
    );
    expect(await reasonOf('viewable')).toBe('expired_token');
    await processEvents(job(seen(token({ o: 1 }))), getRedis());
    expect(await reasonOf('viewable')).toBe('publisher_self_traffic');
    // An IP the publisher logged in from, seen in their sessions.
    const { hashIp } = await import('@/lib/crypto');
    await startSession(publisher, { ...ctx, ip: VISITOR_IP, ipHash: hashIp(VISITOR_IP) });
    await refreshSnapshot();
    await processEvents(job(seen(token())), getRedis());
    expect(await reasonOf('viewable')).toBe('publisher_self_traffic');
  });

  it('checks clicks: no impression, too fast, repeated, too many per hour', async () => {
    const { token } = await setUp({ pricingModel: 'cpc', bidPaise: 100 });
    await processEvents(job([{ token: token(), type: 'click' }]), getRedis());
    expect(await reasonOf('click')).toBe('click_without_impression');

    const fast = token();
    const now = Date.now();
    await processEvents(job([{ token: fast, type: 'rendered' }]), getRedis(), now);
    await processEvents(job([{ token: fast, type: 'click' }]), getRedis(), now + 200);
    expect(await reasonOf('click')).toBe('click_too_fast');

    await renderThen(token(), 'click');
    expect(await reasonOf('click')).toBeUndefined();
    await renderThen(token(), 'click');
    expect(await reasonOf('click')).toBe('repeated_click');

    const clearRepeats = async () => {
      const repeatKeys = await getRedis().keys('rc:*');
      if (repeatKeys.length > 0) await getRedis().del(...repeatKeys);
    };
    await clearRepeats();
    const many = await setUp({ pricingModel: 'cpc', bidPaise: 100 });
    for (let i = 0; i < 12; i += 1) {
      await clearRepeats();
      await renderThen(many.token(), 'click', Date.now() + i);
    }
    expect(await reasonOf('click')).toBe('ip_rate_limit');
  });
});

describe.skipIf(!redisUp)(
  'views need their impression, time and the same IP (plan 14 review M3)',
  () => {
    const only = async (type: EventType) => EventModel.findOne({ type }).sort({ _id: -1 }).lean();

    it('a viewable before its impression waits once, then is invalid and never billed', async () => {
      const { token } = await setUp({ bidPaise: 2_000 });
      const t = token();
      const first = await processEvents(job([{ token: t, type: 'viewable' }]), getRedis());
      // Not stored yet and its dedupe key not taken: the impression may be in another job.
      expect(first).toMatchObject({ stored: 0 });
      expect(first.later).toMatchObject({
        events: [{ token: t, type: 'viewable' }],
        waitedForImpression: true,
      });
      const second = await processEvents(first.later!, getRedis());
      expect(second).toMatchObject({ stored: 1, billed: 0, invalid: 1, later: null });
      expect(await only('viewable')).toMatchObject({
        invalidReason: 'view_without_impression',
        billable: false,
        costMicros: 0,
      });
    });

    it('the events job queues the waiting views once more, 5 seconds later', async () => {
      const { token } = await setUp({ bidPaise: 2_000 });
      const t = token();
      queuedEvents.length = 0;
      const data = job([{ token: t, type: 'viewable' }]);
      const result = await processEventsJob({ data } as Job);
      expect(result).toMatchObject({ stored: 0, later: 1 });
      expect(queuedEvents).toEqual([
        {
          ...data,
          events: [{ token: t, type: 'viewable' }],
          waitedForImpression: true,
          delayMs: EVENTS_IMPRESSION_WAIT_MS,
        },
      ]);
      // The second time nothing is queued again.
      const { delayMs: _delay, ...again } = queuedEvents[0]!;
      await processEventsJob({ data: again } as unknown as Job);
      expect(queuedEvents).toHaveLength(1);
    });

    it('a viewable whose impression arrives while it waits is billed', async () => {
      const { token } = await setUp({ bidPaise: 2_000 });
      const t = token();
      const first = await processEvents(job([{ token: t, type: 'viewable' }]), getRedis());
      await processEvents(job([{ token: t, type: 'rendered' }]), getRedis());
      expect(await processEvents(first.later!, getRedis())).toMatchObject({ billed: 1 });
    });

    it('handles the impression first inside one batch, whatever the order', async () => {
      const { token } = await setUp({ bidPaise: 2_000 });
      const t = token();
      const result = await processEvents(
        job([
          { token: t, type: 'viewable' },
          { token: t, type: 'rendered' },
        ]),
        getRedis(),
      );
      expect(result).toMatchObject({ stored: 2, billed: 1, later: null });
    });

    it('a video view and the CPV charge need the impression too', async () => {
      const cpv = await setUp({ pricingModel: 'cpv', bidPaise: 75 });
      const t = cpv.token({ f: 'video' });
      const first = await processEvents(
        job([{ token: t, type: 'video_view', watched: 10 }]),
        getRedis(),
      );
      await processEvents(first.later!, getRedis());
      expect(await only('video_view')).toMatchObject({
        invalidReason: 'view_without_impression',
        billable: false,
      });
    });

    it('refuses views sooner after serving than they can happen, by the time they were received', async () => {
      const { token } = await setUp({ bidPaise: 2_000 });
      const now = Date.now();
      // A banner viewable needs 1 s; processing late (a queue backlog) does not help.
      const quick = token({ t: now - 400 });
      await processEvents(job(seen(quick), { receivedAt: now }), getRedis(), now + 30_000);
      expect(await only('viewable')).toMatchObject({
        invalidReason: 'event_too_fast',
        billable: false,
      });
      const fine = token({ t: now - 1_200 });
      expect(
        await processEvents(job(seen(fine), { receivedAt: now }), getRedis(), now),
      ).toMatchObject({ billed: 1 });

      // Outstream video: viewable after 2 s; a video view after the view time (10 s) less 0.25 s.
      const cpv = await setUp({ pricingModel: 'cpv', bidPaise: 75 });
      const early = cpv.token({ f: 'video', t: now - 5_000 });
      await processEvents(
        job(
          [
            { token: early, type: 'rendered' },
            { token: early, type: 'video_view', watched: 10 },
          ],
          { receivedAt: now },
        ),
        getRedis(),
        now,
      );
      expect(await only('video_view')).toMatchObject({ invalidReason: 'event_too_fast' });
      const watched = cpv.token({ f: 'video', t: now - 9_800 });
      expect(
        await processEvents(
          job(
            [
              { token: watched, type: 'rendered' },
              { token: watched, type: 'video_view', watched: 10 },
            ],
            { receivedAt: now },
          ),
          getRedis(),
          now,
        ),
      ).toMatchObject({ billed: 1 });
    });

    it('stores events from another IP than the ad was served to, valid but never billed', async () => {
      const { token } = await setUp({ bidPaise: 2_000 });
      const t = token({ h: hOf('49.36.200.7') });
      const result = await processEvents(job(seen(t)), getRedis());
      expect(result).toMatchObject({ stored: 2, billed: 0, invalid: 0, ipMismatch: 2 });
      const viewable = await only('viewable');
      expect(viewable).toMatchObject({ ipMismatch: true, billable: false, costMicros: 0 });
      expect(viewable?.invalidReason).toBeUndefined();

      // A CPC click from another IP: not billed either.
      const cpc = await setUp({ pricingModel: 'cpc', bidPaise: 500 });
      await renderThen(cpc.token({ h: hOf('2401:4900::1') }), 'click');
      expect(await only('click')).toMatchObject({ ipMismatch: true, billable: false });
    });
  },
);

describe.skipIf(!redisUp)('billing batches (TRK-03) and wallets (WAL-05)', () => {
  it('moves charges to the wallet and earnings once, carrying micros', async () => {
    const { token, campaign, advertiser, site, publisher } = await setUp({ bidPaise: 1_550 });
    // 3 CPM impressions at ₹15.50 CPM = 15,500 micros each = 46,500 micros = 4 paise + 6,500 carry.
    for (let i = 0; i < 3; i += 1) await renderThen(token(), 'viewable');
    const first = await runSpendBatch(new Date(Date.now() + 60_000));
    expect(first).toMatchObject({ events: 3, chargedPaise: 4, campaigns: 1 });
    const after = await CampaignModel.findById(campaign._id).lean();
    expect(after).toMatchObject({ spentPaise: 4, spendCarryMicros: 6_500 });
    const wallet = await WalletModel.findOne({ advertiserId: advertiser._id }).lean();
    expect(wallet?.paidPaise).toBe(10_000_00 - 4);

    const earning = await PublisherEarningModel.findOne({ siteId: site._id }).lean();
    expect(earning).toMatchObject({
      publisherId: publisher._id,
      grossRevenueMicros: 46_500,
      commissionBps: 3_000,
      estimatedEarningMicros: 32_550,
    });

    // Run again: nothing left to claim, nothing changes.
    expect((await runSpendBatch(new Date(Date.now() + 60_000))).batchId).toBeNull();
    expect((await WalletModel.findOne({ advertiserId: advertiser._id }).lean())?.paidPaise).toBe(
      10_000_00 - 4,
    );
  });

  it('a claimed batch that did not finish is finished once, not twice', async () => {
    const { token, advertiser } = await setUp({ bidPaise: 10_000 });
    await renderThen(token(), 'viewable');
    await runSpendBatch(new Date(Date.now() + 60_000));
    const batch = await SpendBatchModel.findOne().lean();
    // Pretend the run stopped after the money moved but before "done" was seen.
    await SpendBatchModel.updateOne({ _id: batch!._id }, { $set: { status: 'claimed' } });
    await runSpendBatch(new Date(Date.now() + 60_000));
    const wallet = await WalletModel.findOne({ advertiserId: advertiser._id }).lean();
    expect(wallet?.paidPaise).toBe(10_000_00 - 10);
  });

  it('uses the publisher’s own commission when set', async () => {
    const { token, publisher, site } = await setUp({ bidPaise: 10_000 });
    await PublisherProfileModel.updateOne(
      { userId: publisher._id },
      { $set: { commissionBpsOverride: 2_000 } },
    );
    await renderThen(token(), 'viewable');
    await runSpendBatch(new Date(Date.now() + 60_000));
    expect(await PublisherEarningModel.findOne({ siteId: site._id }).lean()).toMatchObject({
      commissionBps: 2_000,
      grossRevenueMicros: 100_000,
      estimatedEarningMicros: 80_000,
    });
  });

  it('an empty wallet pauses the campaigns; a top-up resumes them', async () => {
    const { token, campaign, advertiser } = await setUp({
      pricingModel: 'cpc',
      bidPaise: 500,
      walletPaise: 500,
    });
    await renderThen(token(), 'click');
    await runSpendBatch(new Date(Date.now() + 60_000));
    expect((await CampaignModel.findById(campaign._id).lean())?.status).toBe(
      'paused_insufficient_funds',
    );
    expect((await WalletModel.findOne({ advertiserId: advertiser._id }).lean())?.paidPaise).toBe(0);

    await WalletModel.updateOne(
      { advertiserId: advertiser._id },
      { $inc: { paidPaise: 1_000_00 } },
    );
    await onWalletChanged(advertiser._id.toString());
    expect((await CampaignModel.findById(campaign._id).lean())?.status).toBe('active');
  });

  it('sends the low-balance alert once, and again after the balance recovers', async () => {
    const { token, advertiser } = await setUp({
      pricingModel: 'cpc',
      bidPaise: 500,
      walletPaise: 1_200,
    });
    await WalletModel.updateOne(
      { advertiserId: advertiser._id },
      { $set: { lowBalanceAlertPaise: 1_000 } },
    );
    await renderThen(token(), 'click');
    await runSpendBatch(new Date(Date.now() + 60_000));
    const wallet = await WalletModel.findOne({ advertiserId: advertiser._id }).lean();
    expect(wallet?.lowBalanceNotifiedAt).toBeInstanceOf(Date);
    const { NotificationModel } = await import('@/modules/notifications/notification.model');
    expect(await NotificationModel.countDocuments({ type: 'money.low_balance' })).toBe(1);
    await WalletModel.updateOne({ advertiserId: advertiser._id }, { $inc: { paidPaise: 5_000 } });
    await onWalletChanged(advertiser._id.toString());
    expect(
      (await WalletModel.findOne({ advertiserId: advertiser._id }).lean())?.lowBalanceNotifiedAt,
    ).toBeUndefined();
  });
});

describe.skipIf(!redisUp)('reversals (FRD-05) and CTR alerts (FRD-03)', () => {
  it('credits the advertiser, deducts estimated earnings and marks the events', async () => {
    const { token, advertiser, site, campaign } = await setUp({
      pricingModel: 'cpc',
      bidPaise: 1_000,
    });
    const start = new Date(Date.now() - 60_000);
    await renderThen(token(), 'click');
    await runSpendBatch(new Date(Date.now() + 60_000));
    const before = await WalletModel.findOne({ advertiserId: advertiser._id }).lean();

    const result = await reverseSiteTraffic(
      {
        siteId: site._id.toString(),
        from: start,
        to: new Date(Date.now() + 60_000),
        reason: 'Click farm traffic found',
      },
      ctx,
    );
    expect(result).toMatchObject({ events: 1, creditedPaise: 1_000, advertisers: 1 });
    const wallet = await WalletModel.findOne({ advertiserId: advertiser._id }).lean();
    expect(wallet!.paidPaise - before!.paidPaise).toBe(1_000);
    expect((await CampaignModel.findById(campaign._id).lean())?.spentPaise).toBe(0);
    expect(await PublisherEarningModel.findOne({ siteId: site._id }).lean()).toMatchObject({
      invalidDeductionMicros: 7_000_000,
    });
    expect(await EventModel.findOne({ type: 'click' }).lean()).toMatchObject({
      billable: false,
      invalidReason: 'admin_reversal',
    });
    expect(await AuditLogModel.countDocuments({ action: 'fraud.reversal' })).toBe(1);

    // Running it again finds nothing left to reverse.
    const again = await reverseSiteTraffic(
      {
        siteId: site._id.toString(),
        from: start,
        to: new Date(Date.now() + 60_000),
        reason: 'Click farm traffic found',
      },
      ctx,
    );
    expect(again.events).toBe(0);
  });

  it('raises one CTR alert for a site far above the alert level', async () => {
    const { site, publisher } = await setUp();
    const base = {
      impressionId: 'x',
      publisherId: publisher._id,
      siteId: site._id,
      adUnitId: site._id,
      expiresAt: new Date(Date.now() + 86_400_000),
      at: new Date(),
    };
    await EventModel.insertMany([
      ...Array.from({ length: 200 }, () => ({ ...base, type: 'rendered' })),
      ...Array.from({ length: 50 }, () => ({ ...base, type: 'click' })),
    ]);
    expect(await checkCtrAnomalies()).toBe(1);
    expect(await checkCtrAnomalies()).toBe(0);
    expect(await FraudAlertModel.findOne().lean()).toMatchObject({
      type: 'ctr_anomaly',
      severity: 'high',
      metrics: { impressions: 200, clicks: 50, ctrPercent: 25 },
    });
  });
});

describe('data-centre ranges (FRD-02)', () => {
  it('parses each provider list and keeps valid CIDRs only', () => {
    const parse = (provider: string, body: string) =>
      RANGE_SOURCES.find((source) => source.provider === provider)!.parse(body);
    expect(
      parse(
        'aws',
        JSON.stringify({
          prefixes: [{ ip_prefix: '3.0.0.0/15' }],
          ipv6_prefixes: [{ ipv6_prefix: '2600:1f00::/24' }],
        }),
      ),
    ).toEqual(['3.0.0.0/15', '2600:1f00::/24']);
    expect(
      parse(
        'google_cloud',
        JSON.stringify({
          prefixes: [{ ipv4Prefix: '34.0.0.0/15' }, { ipv6Prefix: '2600:1900::/28' }],
        }),
      ),
    ).toEqual(['34.0.0.0/15', '2600:1900::/28']);
    expect(
      parse('oracle', JSON.stringify({ regions: [{ cidrs: [{ cidr: '129.146.0.0/21' }] }] })),
    ).toEqual(['129.146.0.0/21']);
    expect(parse('digitalocean', '5.101.96.0/21,NL,NL-NH,Amsterdam,\n')).toEqual(['5.101.96.0/21']);
    expect(cleanRanges(['3.0.0.0/15', 'nonsense', '3.0.0.0/15'])).toEqual(['3.0.0.0/15']);
  });

  it('stores ranges, turns off dropped ones, and survives a failing provider', async () => {
    await saveProviderRanges('aws', ['3.0.0.0/15', '52.0.0.0/11']);
    await saveProviderRanges('aws', ['3.0.0.0/15']);
    expect(await BlocklistModel.countDocuments({ reason: 'datacenter:aws', active: true })).toBe(1);
    const fake = vi.fn((url: string) =>
      Promise.resolve(
        url.includes('amazonaws')
          ? Response.json({ prefixes: [{ ip_prefix: '13.0.0.0/8' }], ipv6_prefixes: [] })
          : new Response('down', { status: 503 }),
      ),
    );
    const results = await updateDatacenterRanges(fake as unknown as typeof fetch);
    expect(results.find((row) => row.provider === 'aws')).toMatchObject({
      ranges: 1,
      turnedOff: 1,
    });
    expect(results.find((row) => row.provider === 'oracle')?.error).toBe('HTTP 503');
  });
});

describe('blocklist admin API (FRD-02)', () => {
  it('adds, lists and switches rules, audit-logged; admins only', async () => {
    const admin = await createUser({
      email: 'admin@example.com',
      role: Role.Admin,
      twoFactorSecret: 'JBSWY3DPEHPK3PXP',
    });
    const auth = { Authorization: `Bearer ${(await startSession(admin, ctx)).accessToken}` };
    const add = await request(app)
      .post('/api/v1/admin/fraud/blocklist')
      .set(auth)
      .send({ type: 'ip', value: '203.0.113.7', reason: 'Click farm' });
    expect(add.status).toBe(201);
    expect(add.body.data).toMatchObject({
      value: '203.0.113.7/32',
      active: true,
      createdBy: { email: 'admin@example.com' },
    });
    const dup = await request(app)
      .post('/api/v1/admin/fraud/blocklist')
      .set(auth)
      .send({ type: 'ip', value: '203.0.113.7', reason: 'Again' });
    expect(dup.status).toBe(409);
    const bad = await request(app)
      .post('/api/v1/admin/fraud/blocklist')
      .set(auth)
      .send({ type: 'ip_range', value: '999.0.0.0/8', reason: 'Bad' });
    expect(bad.status).toBe(400);

    await saveProviderRanges('aws', ['3.0.0.0/15']);
    const manual = await request(app).get('/api/v1/admin/fraud/blocklist').set(auth);
    expect(manual.body.data.map((row: { value: string }) => row.value)).toEqual(['203.0.113.7/32']);
    const dc = await request(app).get('/api/v1/admin/fraud/blocklist?source=datacenter').set(auth);
    expect(dc.body.meta.total).toBe(1);

    const off = await request(app)
      .patch(`/api/v1/admin/fraud/blocklist/${add.body.data.id as string}`)
      .set(auth)
      .send({ active: false });
    expect(off.body.data.active).toBe(false);
    expect(await AuditLogModel.countDocuments({ action: /^blocklist\./ })).toBe(2);

    const advertiser = await createUser({ role: Role.Advertiser });
    const denied = await request(app)
      .get('/api/v1/admin/fraud/blocklist')
      .set({ Authorization: `Bearer ${(await startSession(advertiser, ctx)).accessToken}` });
    expect(denied.status).toBe(403);
  });
});

describe.skipIf(!redisUp)('POST /ad/v1/events (TRK-01)', () => {
  it('answers 204 at once and queues valid batches only', async () => {
    const { queuedEvents } = await import('./helpers/testApp');
    queuedEvents.length = 0;
    const send = (body: string) =>
      request(app)
        .post('/ad/v1/events')
        .set('Content-Type', 'text/plain')
        .set('User-Agent', DESKTOP_UA)
        .send(body);
    const ok = await send(
      JSON.stringify({ url: 'https://news.example/a', e: [{ t: 'token.value1', y: 'rendered' }] }),
    );
    expect(ok.status).toBe(204);
    expect(ok.headers['access-control-allow-origin']).toBe('*');
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(queuedEvents).toHaveLength(1);
    expect(queuedEvents[0]).toMatchObject({
      events: [{ token: 'token.value1', type: 'rendered' }],
      pageDomain: 'news.example',
      webdriver: false,
    });
    expect((await send('not json')).status).toBe(204);
    expect((await send(JSON.stringify({ e: [{ t: 'token.value1', y: 'hack' }] }))).status).toBe(
      204,
    );
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(queuedEvents).toHaveLength(1);
  });
});
