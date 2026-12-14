/** Plan 09 batch 1: rollups, reports API, export, reconciliation, dashboards, reach, fraud. */
import { MICROS_PER_PAISE, Role, istDayKey } from '@adspherio/shared';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { env } from '@/config/env';
import { closeRedis, getRedis } from '@/lib/redis';
import { PublisherProfileModel } from '@/modules/accounts/publisherProfile.model';
import { AuditLogModel } from '@/modules/audit/auditLog.model';
import { startSession } from '@/modules/auth/auth.service';
import { EventModel } from '@/modules/events/event.model';
import { runSpendBatch } from '@/modules/events/spend.service';
import { FraudAlertModel } from '@/modules/fraud/fraudAlert.model';
import { checkIvtSpikes } from '@/modules/fraud/fraudOverview.service';
import { reverseSiteTraffic } from '@/modules/fraud/fraud.service';
import { NotificationModel } from '@/modules/notifications/notification.model';
import { buildFile, csvCell } from '@/modules/reports/export.service';
import { clearReportCache } from '@/modules/reports/reports.service';
import { countUnitServe } from '@/modules/serving/counters';
import { SiteModel } from '@/modules/sites/site.model';
import { reconcileDay } from '@/modules/stats/reconcile.service';
import { runRollup } from '@/modules/stats/rollup.service';
import { RollupStateModel } from '@/modules/stats/rollupState.model';
import { StatsDailyModel } from '@/modules/stats/statsDaily.model';
import { StatsHourlyModel } from '@/modules/stats/statsHourly.model';
import { UnitStatsDailyModel } from '@/modules/stats/unitStatsDaily.model';
import { LedgerEntryModel } from '@/modules/wallet/ledgerEntry.model';

import { createLiveCampaign, createPublisherSite } from './helpers/serving';
import { isReachable, warnSkipped } from './helpers/services';
import { createUser, resetTestDb, startTestDb, stopTestDb, testApp } from './helpers/testApp';

vi.mock('@/jobs/queues', async (importOriginal) =>
  (await import('./helpers/emailQueueMock')).mockEmailQueue(await importOriginal()),
);

const redisUp = await isReachable(env.REDIS_URL, 6379);
if (!redisUp) warnSkipped('Redis', env.REDIS_URL);

const app = testApp();
const ctx = { actorRole: 'system' as const, ip: '127.0.0.1', ipHash: 'x', userAgent: 'test' };
const bearer = (token: string) => ({ Authorization: `Bearer ${token}` });

beforeAll(startTestDb, 120_000);
afterAll(async () => {
  await stopTestDb();
  if (redisUp) await closeRedis();
});
beforeEach(async () => {
  await resetTestDb();
  clearReportCache();
  if (redisUp) await getRedis().flushdb();
});

/** A publisher site and a live campaign, plus a helper to write raw events. */
async function world(campaignInput: Parameters<typeof createLiveCampaign>[0] = {}) {
  const pub = await createPublisherSite();
  const live = await createLiveCampaign(campaignInput);
  let n = 0;
  const event = (type: string, at: Date, extra: Record<string, unknown> = {}) => {
    n += 1;
    return {
      type,
      at,
      impressionId: `imp${n.toString()}`,
      advertiserId: live.advertiser._id,
      campaignId: live.campaign._id,
      adId: live.ad._id,
      publisherId: pub.publisher._id,
      siteId: pub.site._id,
      adUnitId: pub.unit._id,
      pricingModel: live.campaign.pricingModel,
      billable: false,
      costMicros: 0,
      geo: { countryCode: 'IN', stateCode: 'RJ', cityCode: 'gn-1269515' },
      device: 'mobile',
      os: 'android',
      ipHash: 'iphash-visitor-1',
      expiresAt: new Date(Date.now() + 86_400_000),
      ...extra,
    };
  };
  return { ...pub, ...live, event };
}

const minutesAgo = (minutes: number) => new Date(Date.now() - minutes * 60_000);

async function tokenFor(role: Role, email: string) {
  const user = await createUser({
    email,
    role,
    ...(role === Role.Admin ? { twoFactorSecret: 'JBSWY3DPEHPK3PXP' } : {}),
  });
  return { user, token: (await startSession(user, ctx)).accessToken };
}

describe.skipIf(!redisUp)('rollups (TRK-04)', () => {
  it('adds valid, invalid and billed events into hourly and daily rows once', async () => {
    const w = await world({ bidPaise: 2_000 });
    const at = minutesAgo(10);
    await EventModel.insertMany([
      w.event('rendered', at),
      w.event('viewable', at, { billable: true, costMicros: 20_000, dedupeKey: 'a:viewable' }),
      w.event('click', at),
      w.event('rendered', at, { invalidReason: 'bot_user_agent' }),
      w.event('click', at, { invalidReason: 'click_too_fast' }),
    ]);
    await RollupStateModel.create({ _id: 'events', watermark: minutesAgo(60) });
    expect(await runRollup()).toMatchObject({ events: 5 });
    expect(await runRollup()).toMatchObject({ events: 0 });

    const daily = await StatsDailyModel.find().lean();
    expect(daily).toHaveLength(1);
    expect(daily[0]).toMatchObject({
      date: istDayKey(at),
      countryCode: 'IN',
      stateCode: 'RJ',
      cityCode: 'gn-1269515',
      device: 'mobile',
      os: 'android',
      impressions: 1,
      viewableImpressions: 1,
      clicks: 1,
      invalidImpressions: 1,
      invalidClicks: 1,
      spendMicros: 20_000,
      publisherRevenueMicros: 14_000,
    });
    const hourly = await StatsHourlyModel.find().lean();
    expect(hourly).toHaveLength(1);
    expect(hourly[0]).toMatchObject({ impressions: 1, spendMicros: 20_000 });

    // Later events add to the same row; the publisher's own commission is used.
    await PublisherProfileModel.updateOne(
      { userId: w.publisher._id },
      { $set: { commissionBpsOverride: 2_000 } },
    );
    // An event after the watermark (written now), rolled up by a run a minute later.
    await EventModel.insertMany([
      w.event('viewable', new Date(), {
        billable: true,
        costMicros: 10_000,
        dedupeKey: 'b:viewable',
      }),
    ]);
    await runRollup(new Date(Date.now() + 60_000));
    const after = await StatsDailyModel.findOne().lean();
    expect(after).toMatchObject({
      viewableImpressions: 2,
      spendMicros: 30_000,
      publisherRevenueMicros: 14_000 + 8_000,
    });
  });

  it('copies per-unit request counters and leaves new events for the next run', async () => {
    const w = await world();
    const unitRef = {
      unitId: w.unit._id.toString(),
      siteId: w.site._id.toString(),
      publisherId: w.publisher._id.toString(),
    };
    for (let i = 0; i < 4; i += 1) await countUnitServe('request', unitRef, new Date());
    await countUnitServe('filled', unitRef, new Date());
    await EventModel.insertMany([w.event('rendered', new Date())]); // inside the 30 s margin
    await RollupStateModel.create({ _id: 'events', watermark: minutesAgo(60) });
    expect(await runRollup()).toMatchObject({ events: 0 });
    expect(await UnitStatsDailyModel.findOne().lean()).toMatchObject({
      requests: 4,
      filled: 1,
      house: 0,
    });
  });
});

describe.skipIf(!redisUp)('reports API (RPT-01) and export (RPT-06)', () => {
  async function rolledUp() {
    const w = await world({ bidPaise: 2_000 });
    const other = await createLiveCampaign({ bidPaise: 3_000 });
    const at = minutesAgo(10);
    await EventModel.insertMany([
      w.event('rendered', at),
      w.event('viewable', at, { billable: true, costMicros: 20_000, dedupeKey: 'w1' }),
      w.event('click', at),
      w.event('rendered', at),
      w.event('viewable', at, { billable: true, costMicros: 20_000, dedupeKey: 'w2' }),
      {
        ...w.event('viewable', at, { billable: true, costMicros: 30_000, dedupeKey: 'o1' }),
        advertiserId: other.advertiser._id,
        campaignId: other.campaign._id,
        adId: other.ad._id,
      },
    ]);
    await RollupStateModel.create({ _id: 'events', watermark: minutesAgo(60) });
    await runRollup();
    return { w, other };
  }
  const today = istDayKey(new Date());

  it('scopes rows by role and adds labels, totals and rates', async () => {
    const { w } = await rolledUp();
    const advertiser = (await startSession(w.advertiser, ctx)).accessToken;
    const res = await request(app)
      .get(`/api/v1/reports?from=${today}&to=${today}&groupBy=campaign`)
      .set(bearer(advertiser));
    expect(res.status).toBe(200);
    expect(res.body.data.rows).toHaveLength(1);
    expect(res.body.data.rows[0]).toMatchObject({
      label: 'Diwali sale',
      impressions: 2,
      viewableImpressions: 2,
      clicks: 1,
      spendPaise: 4,
      ctr: 0.5,
      avgCpmPaise: 2_000,
      avgCpcPaise: 4,
      platformRevenuePaise: 0,
      requests: null,
    });
    expect(res.body.data.lastUpdated).toBeTruthy();

    const state = await request(app)
      .get(`/api/v1/reports?from=${today}&to=${today}&groupBy=state`)
      .set(bearer(advertiser));
    expect(state.body.data.rows[0].key).toBe('IN-RJ');

    // Publishers may not group by campaign; they see their earnings and the requests.
    const publisher = (await startSession(w.publisher, ctx)).accessToken;
    const denied = await request(app)
      .get(`/api/v1/reports?from=${today}&to=${today}&groupBy=campaign`)
      .set(bearer(publisher));
    expect(denied.status).toBe(400);
    const sites = await request(app)
      .get(`/api/v1/reports?from=${today}&to=${today}&groupBy=site`)
      .set(bearer(publisher));
    expect(sites.body.data.rows[0]).toMatchObject({
      label: 'news.example',
      spendPaise: 7,
      publisherRevenuePaise: 4.9,
      requests: 0,
    });

    const admin = (await tokenFor(Role.Admin, 'admin@example.com')).token;
    const all = await request(app)
      .get(`/api/v1/reports?from=${today}&to=${today}&groupBy=advertiser`)
      .set(bearer(admin));
    expect(all.body.data.rows).toHaveLength(2);
    expect(all.body.data.totals).toMatchObject({ spendPaise: 7, platformRevenuePaise: 7 - 4.9 });

    // RPT-04: split by pricing model (through the campaign); removed records get a label, not an id.
    const pricing = await request(app)
      .get(`/api/v1/reports?from=${today}&to=${today}&groupBy=pricingModel`)
      .set(bearer(admin));
    expect(pricing.body.data.rows).toEqual([
      expect.objectContaining({ key: 'cpm', label: 'CPM (per 1,000 impressions)', spendPaise: 7 }),
    ]);
    const { CampaignModel } = await import('@/modules/campaigns/campaign.model');
    await CampaignModel.deleteOne({ _id: w.campaign._id });
    clearReportCache();
    const byCampaign = await request(app)
      .get(`/api/v1/reports?from=${today}&to=${today}&groupBy=campaign`)
      .set(bearer(admin));
    expect(byCampaign.body.data.rows.map((row: { label: string }) => row.label)).toEqual(
      expect.arrayContaining([expect.stringMatching(/^Removed campaign \(/)]),
    );

    const long = await request(app)
      .get(`/api/v1/reports?from=2026-01-01&to=2026-03-01&groupBy=hour`)
      .set(bearer(admin));
    expect(long.status).toBe(400);
  });

  it('exports CSV and XLSX', async () => {
    const { w } = await rolledUp();
    const advertiser = (await startSession(w.advertiser, ctx)).accessToken;
    const csv = await request(app)
      .get(`/api/v1/reports/export?from=${today}&to=${today}&groupBy=date&format=csv`)
      .set(bearer(advertiser));
    expect(csv.status).toBe(200);
    expect(csv.headers['content-type']).toMatch(/text\/csv/);
    expect(csv.headers['content-disposition']).toContain(`adspherio-report-date-${today}`);
    const lines = csv.text
      .replace(/^\uFEFF/, '')
      .trim()
      .split('\r\n');
    expect(lines[0]).toContain('Spend ₹');
    expect(lines[1]).toContain(today);
    const xlsx = await request(app)
      .get(`/api/v1/reports/export?from=${today}&to=${today}&groupBy=date&format=xlsx`)
      .set(bearer(advertiser))
      .buffer(true)
      .parse((res, done) => {
        const chunks: Buffer[] = [];
        res.on('data', (chunk: Buffer) => chunks.push(chunk));
        res.on('end', () => done(null, Buffer.concat(chunks)));
      });
    expect(xlsx.headers['content-type']).toMatch(/spreadsheetml/);
    expect((xlsx.body as Buffer).subarray(0, 2).toString()).toBe('PK');
  });

  it('keeps formulas out of CSV cells', async () => {
    const file = await buildFile(
      [{ key: 'x', label: '=HYPERLINK("evil")', impressions: 1 } as never],
      'advertiser',
      'csv',
    );
    expect(file.body.toString()).toContain(`"'=HYPERLINK(""evil"")"`);
    // A leading tab or carriage return is neutralised too; a \r is quoted (review L10).
    expect(csvCell('\t=1+2')).toBe("'\t=1+2");
    expect(csvCell('\r=1+2')).toBe(`"'\r=1+2"`);
    expect(csvCell('a\rb')).toBe('"a\rb"');
    expect(csvCell(-5)).toBe('-5');
  });
});

describe.skipIf(!redisUp)('reconciliation (TRK-05)', () => {
  it('passes after billing and reports a changed ledger', async () => {
    const w = await world({ pricingModel: 'cpc', bidPaise: 500 });
    await EventModel.insertMany([
      w.event('click', minutesAgo(2), {
        billable: true,
        costMicros: 500 * MICROS_PER_PAISE,
        dedupeKey: 'c1:click',
      }),
    ]);
    await runSpendBatch();
    expect((await reconcileDay(new Date())).ok).toBe(true);

    await tokenFor(Role.Admin, 'admin@example.com');
    await LedgerEntryModel.collection.updateOne(
      { type: 'spend_debit' },
      { $inc: { amountPaise: -100 } },
    );
    const failed = await reconcileDay(new Date());
    expect(failed.ok).toBe(false);
    expect(failed.checks.find((check) => !check.ok)?.name).toBe('billed_events_vs_wallet_debits');
    expect(await NotificationModel.countDocuments({ type: 'admin.reconciliation_mismatch' })).toBe(
      1,
    );
  });
});

describe.skipIf(!redisUp)('dashboards (RPT-07, PUB-06, ADM-01) and campaign list (CMP-03)', () => {
  it('answers each home page from the rollups', async () => {
    const w = await world({ bidPaise: 2_000 });
    await EventModel.insertMany([
      w.event('rendered', minutesAgo(10)),
      w.event('viewable', minutesAgo(10), { billable: true, costMicros: 20_000, dedupeKey: 'd1' }),
      w.event('click', minutesAgo(10)),
    ]);
    await RollupStateModel.create({ _id: 'events', watermark: minutesAgo(60) });
    await runRollup();

    const adv = await request(app)
      .get('/api/v1/advertiser/dashboard')
      .set(bearer((await startSession(w.advertiser, ctx)).accessToken));
    expect(adv.status).toBe(200);
    expect(adv.body.data).toMatchObject({
      today: { impressions: 1, clicks: 1, spendPaise: 2 },
      adsInReview: 0,
    });
    expect(adv.body.data.last30).toHaveLength(30);
    expect(adv.body.data.activeCampaigns[0].name).toBe('Diwali sale');

    const pub = await request(app)
      .get('/api/v1/publisher/dashboard')
      .set(bearer((await startSession(w.publisher, ctx)).accessToken));
    expect(pub.body.data.earnings.todayPaise).toBeCloseTo(1.4);
    expect(pub.body.data.topSites[0].label).toBe('news.example');
    expect(pub.body.data.alerts.map((alert: { kind: string }) => alert.kind)).toEqual(
      expect.arrayContaining(['tag_not_detected', 'kyc_needed']),
    );

    const admin = (await tokenFor(Role.Admin, 'admin@example.com')).token;
    const home = await request(app).get('/api/v1/admin/dashboard').set(bearer(admin));
    expect(home.body.data).toMatchObject({
      today: { spendPaise: 2 },
      activeCampaigns: 1,
      activeSites: 1,
    });

    const list = await request(app)
      .get('/api/v1/advertiser/campaigns')
      .set(bearer((await startSession(w.advertiser, ctx)).accessToken));
    expect(list.body.data[0].performance).toMatchObject({
      impressions: 1,
      viewableImpressions: 1,
      clicks: 1,
      ctr: 1,
    });
    const denied = await request(app)
      .get('/api/v1/admin/dashboard')
      .set(bearer((await startSession(w.advertiser, ctx)).accessToken));
    expect(denied.status).toBe(403);
  });
});

describe.skipIf(!redisUp)('estimated reach (CMP-05)', () => {
  const body = {
    format: 'banner',
    pricingModel: 'cpm',
    bidPaise: 2_000,
    dailyBudgetPaise: 10_000,
    placement: { type: 'all' },
    targeting: {},
  };

  it('says "not enough data" on a new platform, then estimates from the rollups', async () => {
    const w = await world();
    const token = (await startSession(w.advertiser, ctx)).accessToken;
    const empty = await request(app)
      .post('/api/v1/advertiser/campaigns/estimate')
      .set(bearer(token))
      .send(body);
    expect(empty.status).toBe(200);
    expect(empty.body.data.enoughData).toBe(false);

    await StatsDailyModel.create({
      date: istDayKey(minutesAgo(60 * 24)),
      advertiserId: w.advertiser._id,
      campaignId: w.campaign._id,
      adId: w.ad._id,
      publisherId: w.publisher._id,
      siteId: w.site._id,
      adUnitId: w.unit._id,
      countryCode: 'IN',
      stateCode: 'RJ',
      cityCode: 'gn-1269515',
      device: 'mobile',
      os: 'android',
      impressions: 30_000,
      viewableImpressions: 30_000,
      clicks: 300,
    });
    const full = await request(app)
      .post('/api/v1/advertiser/campaigns/estimate')
      .set(bearer(token))
      .send(body);
    expect(full.body.data).toMatchObject({
      enoughData: true,
      impressionsPerDay: { low: 700, high: 1_300 },
      expected: { limitedBy: 'traffic' },
    });
    const elsewhere = await request(app)
      .post('/api/v1/advertiser/campaigns/estimate')
      .set(bearer(token))
      .send({
        ...body,
        targeting: { geoInclude: [{ level: 'state', code: 'IN-MH', label: 'Maharashtra' }] },
      });
    expect(elsewhere.body.data.enoughData).toBe(false);
    const desktop = await request(app)
      .post('/api/v1/advertiser/campaigns/estimate')
      .set(bearer(token))
      .send({ ...body, targeting: { devices: ['desktop'] } });
    expect(desktop.body.data.enoughData).toBe(false);
  });
});

describe.skipIf(!redisUp)('fraud dashboard (FRD-06)', () => {
  it('shows invalid traffic, raises IVT alerts, resolves them and holds earnings', async () => {
    const w = await world();
    const rows = [
      ...Array.from({ length: 120 }, () => w.event('rendered', minutesAgo(30))),
      ...Array.from({ length: 100 }, () =>
        w.event('rendered', minutesAgo(30), {
          invalidReason: 'datacenter_ip',
          ipHash: 'iphash-bad-0001',
        }),
      ),
    ];
    await EventModel.insertMany(rows);
    await RollupStateModel.create({ _id: 'events', watermark: minutesAgo(60) });
    await runRollup();
    expect(await checkIvtSpikes()).toBe(1);
    expect(await checkIvtSpikes()).toBe(0);

    const admin = (await tokenFor(Role.Admin, 'admin@example.com')).token;
    const overview = await request(app)
      .get('/api/v1/admin/fraud/overview?days=7')
      .set(bearer(admin));
    expect(overview.status).toBe(200);
    expect(overview.body.data.totals).toMatchObject({ impressions: 120, invalidImpressions: 100 });
    expect(overview.body.data.sites[0]).toMatchObject({ label: 'news.example' });
    expect(overview.body.data.apps).toBeNull();
    expect(overview.body.data.byReason).toEqual([{ reason: 'datacenter_ip', events: 100 }]);
    expect(overview.body.data.suspiciousIps[0]).toMatchObject({
      ipHash: 'iphash-bad-0',
      invalidEvents: 100,
    });
    const alert = overview.body.data.alerts[0];
    expect(alert).toMatchObject({ type: 'ivt_spike', site: 'news.example' });

    expect(
      (
        await request(app)
          .post(`/api/v1/admin/fraud/alerts/${alert.id as string}`)
          .set(bearer(admin))
          .send({ status: 'resolved', note: 'Blocked the range' })
      ).status,
    ).toBe(204);
    expect((await FraudAlertModel.findById(alert.id).lean())?.status).toBe('resolved');

    const hold = await request(app)
      .post(`/api/v1/admin/fraud/publishers/${w.publisher._id.toString()}/earnings-hold`)
      .set(bearer(admin))
      .send({ hold: true, reason: 'Data-centre traffic under review' });
    expect(hold.status).toBe(204);
    expect(
      (await PublisherProfileModel.findOne({ userId: w.publisher._id }).lean())?.earningsHold
        ?.reason,
    ).toBe('Data-centre traffic under review');
    await request(app)
      .post(`/api/v1/admin/fraud/publishers/${w.publisher._id.toString()}/earnings-hold`)
      .set(bearer(admin))
      .send({ hold: false });
    expect(
      (await PublisherProfileModel.findOne({ userId: w.publisher._id }).lean())?.earningsHold,
    ).toBeFalsy();
    expect(
      (await AuditLogModel.find({ action: /^(fraud\.alert|publisher\.earnings)/ }).lean())
        .map((row) => row.action)
        .sort(),
    ).toEqual(['fraud.alert_resolved', 'publisher.earnings_hold', 'publisher.earnings_release']);
  });

  it('apps: rooted and IP-mismatch shares, reasons, and app labels on rows and alerts (plan 15 F4, R16)', async () => {
    const w = await world();
    await SiteModel.updateOne(
      { _id: w.site._id },
      {
        $set: {
          kind: 'app',
          name: 'Cricket Live',
          app: { platform: 'android', storeId: 'com.cricket.live', bundleId: 'com.cricket.live' },
        },
      },
    );
    await EventModel.insertMany([
      ...Array.from({ length: 150 }, () => w.event('rendered', minutesAgo(30))),
      ...Array.from({ length: 2 }, () => w.event('rendered', minutesAgo(30), { rooted: true })),
      ...Array.from({ length: 100 }, () =>
        w.event('rendered', minutesAgo(30), { invalidReason: 'emulator' }),
      ),
      w.event('click', minutesAgo(30), { invalidReason: 'click_too_fast' }),
      w.event('viewable', minutesAgo(30), {
        ipMismatch: true,
        billable: true,
        costMicros: 20_000,
        dedupeKey: 'm1:viewable',
      }),
      w.event('click', minutesAgo(30), { ipMismatch: true }),
      // Before the period: not counted.
      w.event('rendered', minutesAgo(60 * 24 * 10), { rooted: true, invalidReason: 'emulator' }),
    ]);
    await RollupStateModel.create({ _id: 'events', watermark: minutesAgo(60) });
    await runRollup();
    expect(await checkIvtSpikes()).toBe(1);

    const admin = (await tokenFor(Role.Admin, 'admin@example.com')).token;
    const overview = await request(app)
      .get('/api/v1/admin/fraud/overview?days=7')
      .set(bearer(admin));
    expect(overview.status).toBe(200);
    expect(overview.body.data.apps).toEqual({
      impressions: 252,
      rootedImpressions: 2,
      ipMismatchEvents: 2,
      ipMismatchBilled: 1,
    });
    expect(overview.body.data.byReason).toEqual([
      { reason: 'emulator', events: 100 },
      { reason: 'click_too_fast', events: 1 },
    ]);
    expect(overview.body.data.sites[0]).toMatchObject({ label: 'Cricket Live (Android)' });
    expect(overview.body.data.alerts[0]).toMatchObject({
      type: 'ivt_spike',
      site: 'Cricket Live (Android)',
    });
  });

  it('a reversal rebuilds the site rows (R4)', async () => {
    const w = await world({ pricingModel: 'cpc', bidPaise: 1_000 });
    const start = minutesAgo(30);
    await EventModel.insertMany([
      w.event('rendered', minutesAgo(20)),
      w.event('click', minutesAgo(20), {
        billable: true,
        costMicros: 1_000 * MICROS_PER_PAISE,
        dedupeKey: 'r1:click',
      }),
    ]);
    await runSpendBatch();
    await RollupStateModel.create({ _id: 'events', watermark: minutesAgo(60) });
    await runRollup();
    expect((await StatsDailyModel.findOne().lean())?.clicks).toBe(1);
    await reverseSiteTraffic(
      {
        siteId: w.site._id.toString(),
        from: start,
        to: new Date(),
        reason: 'Click farm confirmed',
      },
      ctx,
    );
    const row = await StatsDailyModel.findOne().lean();
    expect(row).toMatchObject({ clicks: 0, invalidClicks: 1, spendMicros: 0 });
  });
});
