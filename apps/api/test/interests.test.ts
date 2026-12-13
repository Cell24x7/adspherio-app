/**
 * Interest targeting in the API (INT-01, INT-02; plan 14 Batch 1): page interests from the tag's
 * texts and the page cache, hand-set unit and site lists, the campaign rule in the ad server, the
 * interest on events and conversions, the rollup and report grouping, estimated reach, the
 * `interestTargetingEnabled` switch, and the site, unit and campaign APIs.
 */
import {
  AccountStatus,
  Role,
  istDayKey,
  reportQuerySchema,
  type InterestSlug,
} from '@adspherio/shared';
import { randomUUID } from 'node:crypto';
import { trusted } from 'mongoose';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { env } from '@/config/env';
import type { EventsJobData } from '@/jobs/queues';
import { closeRedis, getRedis } from '@/lib/redis';
import { startSession } from '@/modules/auth/auth.service';
import { AuditLogModel } from '@/modules/audit/auditLog.model';
import { CampaignModel } from '@/modules/campaigns/campaign.model';
import { CategoryModel } from '@/modules/categories/category.model';
import { clickIdForImpression } from '@/modules/conversions/clickId';
import { processConversion } from '@/modules/conversions/conversion.processor';
import { ConversionGoalModel } from '@/modules/conversions/conversionGoal.model';
import { EventModel } from '@/modules/events/event.model';
import { processEvents } from '@/modules/events/event.processor';
import {
  NEW_PAGES_PER_SITE_PER_DAY,
  newPagesKey,
  pageCacheKey,
  pageVotesKey,
  resetPageCacheForTests,
} from '@/modules/interests/pageCache';
import { clearReportCache, runReport, type ReportScope } from '@/modules/reports/reports.service';
import { decide, type AdRequest, type RequestMeta } from '@/modules/serving/decide';
import { refreshSnapshot, resetSnapshotForTests } from '@/modules/serving/snapshot';
import { signAdToken, verifyAdToken, type AdTokenPayload } from '@/modules/serving/token';
import { getSettingsGroup, updateSettings } from '@/modules/settings/settings.service';
import { AdUnitModel } from '@/modules/sites/adUnit.model';
import { SiteModel } from '@/modules/sites/site.model';
import { RollupStateModel } from '@/modules/stats/rollupState.model';
import { rebuildSiteStats, runRollup } from '@/modules/stats/rollup.service';
import { StatsDailyModel } from '@/modules/stats/statsDaily.model';
import { StatsInterestDailyModel } from '@/modules/stats/statsInterestDaily.model';

import { DESKTOP_UA, createLiveCampaign, createPublisherSite } from './helpers/serving';
import { isReachable, warnSkipped } from './helpers/services';
import { createUser, resetTestDb, startTestDb, stopTestDb, testApp } from './helpers/testApp';

vi.mock('@/jobs/queues', async (importOriginal) =>
  (await import('./helpers/emailQueueMock')).mockEmailQueue(await importOriginal()),
);

const redisUp = await isReachable(env.REDIS_URL, 6379);
if (!redisUp) warnSkipped('Redis', env.REDIS_URL);

const app = testApp();
const HOUR = 3_600_000;
const systemCtx = { actorRole: 'system' as const, ip: '127.0.0.1', ipHash: 'x', userAgent: 'test' };
const bearer = (token: string) => ({ Authorization: `Bearer ${token}` });

/** Pages of the demo site (news.example, primary category `news`). */
const CRICKET = {
  url: 'https://www.news.example/cricket/india-beat-australia',
  pt: 'India beat Australia by 6 wickets in the Adelaide Test',
  pd: "Kohli's unbeaten century and Bumrah's five-wicket haul sealed the series opener.",
  pk: 'cricket, india vs australia, test match',
};
const RECIPE = {
  url: 'https://news.example/recipes/paneer-butter-masala',
  pt: 'Paneer Butter Masala Recipe (Restaurant Style)',
  pd: 'Learn how to make creamy paneer butter masala at home.',
  pk: 'paneer, recipe, curry',
};
const HINDI_CRICKET = {
  url: 'https://news.example/hindi/cricket',
  pt: 'क्रिकेट: भारत ने ऑस्ट्रेलिया को 6 विकेट से हराया',
};
type Page = { url: string; pt?: string; pd?: string; pk?: string };

beforeAll(startTestDb, 120_000);
afterAll(async () => {
  await stopTestDb();
  if (redisUp) await closeRedis();
});
beforeEach(async () => {
  await resetTestDb();
  resetSnapshotForTests();
  resetPageCacheForTests();
  clearReportCache();
  if (redisUp) await getRedis().flushdb();
});

const ipOf = (i: number) =>
  `49.${((i >> 16) & 255).toString()}.${((i >> 8) & 255).toString()}.${(i & 255).toString()}`;

/** A publisher site, a Sports campaign and a Food campaign. */
async function setUp() {
  const pub = await createPublisherSite();
  await CategoryModel.updateOne(
    { slug: 'shopping' },
    { $setOnInsert: { name: 'Shopping' } },
    { upsert: true },
  );
  const sports = await createLiveCampaign({ targeting: { interests: ['sports'] } });
  const food = await createLiveCampaign({ targeting: { interests: ['food'] } });
  await refreshSnapshot();
  return { ...pub, sports, food };
}
type SetUp = Awaited<ReturnType<typeof setUp>>;

let requestCount = 0;
async function serve(
  setup: Pick<SetUp, 'site' | 'unit'>,
  page: Page,
  extra: Partial<AdRequest> = {},
  meta: Partial<RequestMeta> = {},
) {
  requestCount += 1;
  const answer = await decide(
    { s: setup.site.publicId, u: setup.unit.publicId, ...page, ...extra },
    { ip: ipOf(requestCount), userAgent: DESKTOP_UA, ...meta },
  );
  const check = answer.fill && answer.token ? verifyAdToken(answer.token, 60_000) : null;
  return { answer, payload: check?.ok ? check.payload : null };
}

const pageKeys = () => getRedis().keys('int:pg:*');
const votesKeys = () => getRedis().keys('int:pv:*');

async function setBusiness(values: Record<string, unknown>) {
  const business = await getSettingsGroup('business');
  await updateSettings(
    'business',
    { version: business.version, values: { ...business.values, ...values } },
    systemCtx,
  );
  await refreshSnapshot();
}

describe.skipIf(!redisUp)('the interest rule in the ad server (INT-02 done when)', () => {
  it('a Sports campaign serves on Sports pages and never on Food pages over 1,000 requests', async () => {
    const setup = await setUp();
    const sportsId = setup.sports.campaign._id.toString();
    const foodId = setup.food.campaign._id.toString();
    const seen = { cricket: new Map<string, number>(), recipe: new Map<string, number>() };
    for (let i = 0; i < 1_000; i += 1) {
      const onCricket = i % 2 === 0;
      const { answer, payload } = await serve(setup, onCricket ? CRICKET : RECIPE, {
        fp: `person-${i.toString()}`,
      });
      expect(answer.fill).toBe(true);
      const tally = onCricket ? seen.cricket : seen.recipe;
      tally.set(payload!.c, (tally.get(payload!.c) ?? 0) + 1);
      expect(payload!.n).toBe(onCricket ? 'sports' : 'food');
    }
    expect(seen.cricket.get(sportsId)).toBe(500);
    expect(seen.cricket.get(foodId)).toBeUndefined();
    expect(seen.recipe.get(foodId)).toBe(500);
    expect(seen.recipe.get(sportsId)).toBeUndefined();

    // With the Food campaign paused, a Food page has no ad for the Sports campaign.
    await CampaignModel.updateOne({ _id: setup.food.campaign._id }, { $set: { status: 'paused' } });
    await refreshSnapshot();
    expect((await serve(setup, RECIPE)).answer).toMatchObject({
      fill: false,
      reason: 'no_eligible_ads',
    });
    // A Hindi cricket headline is a Sports page too.
    expect((await serve(setup, HINDI_CRICKET)).payload).toMatchObject({ c: sportsId, n: 'sports' });
  });

  it('campaigns without interests serve everywhere and record the page primary interest', async () => {
    const pub = await createPublisherSite();
    await createLiveCampaign();
    await refreshSnapshot();
    expect((await serve(pub, CRICKET)).payload?.n).toBe('sports');
    expect((await serve(pub, RECIPE)).payload?.n).toBe('food');
    // Nothing matched: the primary category's interest.
    expect(
      (await serve(pub, { url: 'https://news.example/about', pt: 'Lorem ipsum' })).payload?.n,
    ).toBe('news');
    // A site category without an interest and no match: none.
    await SiteModel.updateOne({ _id: pub.site._id }, { $set: { primaryCategory: 'other' } });
    await refreshSnapshot();
    expect(
      (await serve(pub, { url: 'https://news.example/contact', pt: 'Lorem ipsum' })).payload?.n,
    ).toBe('none');
  });

  it('a unit list beats the site list, which beats the automatic match', async () => {
    const setup = await setUp();
    const sportsId = setup.sports.campaign._id.toString();
    const foodId = setup.food.campaign._id.toString();
    // The site says Sports: a recipe page counts as Sports.
    await SiteModel.updateOne({ _id: setup.site._id }, { $set: { interests: ['sports'] } });
    await refreshSnapshot();
    expect((await serve(setup, RECIPE)).payload).toMatchObject({ c: sportsId, n: 'sports' });
    // The unit says Food: it wins over the site.
    await AdUnitModel.updateOne({ _id: setup.unit._id }, { $set: { interests: ['food'] } });
    await refreshSnapshot();
    expect((await serve(setup, CRICKET)).payload).toMatchObject({ c: foodId, n: 'food' });
    // Hand-set lists skip the page match and the cache.
    expect(await pageKeys()).toEqual([]);
    // Back to automatic.
    await AdUnitModel.updateOne({ _id: setup.unit._id }, { $set: { interests: [] } });
    await SiteModel.updateOne({ _id: setup.site._id }, { $set: { interests: [] } });
    await refreshSnapshot();
    expect((await serve(setup, CRICKET)).payload?.c).toBe(sportsId);
  });
});

describe.skipIf(!redisUp)('the page cache (I5, S5, I6)', () => {
  it('stores the matched slugs for 24 hours once 3 visitors agree (review M2); first writer wins', async () => {
    const setup = await setUp();
    const sportsId = setup.sports.campaign._id.toString();
    const siteId = setup.site._id.toString();
    const key = pageCacheKey(siteId, CRICKET.url)!;
    const votes = pageVotesKey(siteId, CRICKET.url)!;
    // Two visitors: each request uses its own match; nothing is stored yet.
    expect((await serve(setup, CRICKET)).payload?.c).toBe(sportsId);
    expect((await serve(setup, CRICKET)).payload?.c).toBe(sportsId);
    expect(await pageKeys()).toEqual([]);
    expect(Object.values(await getRedis().hgetall(votes))).toEqual(['sports', 'sports']);
    const voteTtl = await getRedis().ttl(votes);
    expect(voteTtl).toBeGreaterThan(86_300);
    expect(voteTtl).toBeLessThanOrEqual(86_400);
    // The third agrees: stored for 24 hours, and the votes go.
    await serve(setup, CRICKET);
    expect(await pageKeys()).toEqual([key]);
    expect(await getRedis().get(key)).toBe('sports');
    expect(await getRedis().exists(votes)).toBe(0);
    const ttl = await getRedis().ttl(key);
    expect(ttl).toBeGreaterThan(86_300);
    expect(ttl).toBeLessThanOrEqual(86_400);

    // The same page (www, query, trailing slash) with other texts: still Sports, from Redis.
    resetPageCacheForTests();
    const again = await serve(setup, {
      ...RECIPE,
      url: 'https://news.example/cricket/india-beat-australia/?ref=home',
    });
    expect(again.payload?.c).toBe(sportsId);
    expect(await getRedis().get(key)).toBe('sports');

    // The in-process LRU answers without Redis for a while.
    await getRedis().del(key);
    expect((await serve(setup, { ...RECIPE, url: CRICKET.url })).payload?.c).toBe(sportsId);
    // Without the LRU and the stored value, one request uses its own match and stores nothing.
    resetPageCacheForTests();
    expect((await serve(setup, { ...RECIPE, url: CRICKET.url })).payload?.c).toBe(
      setup.food.campaign._id.toString(),
    );
    expect(await getRedis().get(key)).toBeNull();
  });

  it('one visitor or a split vote cannot set a page, and empty matches are never stored', async () => {
    const setup = await setUp();
    const siteId = setup.site._id.toString();
    const page = 'https://news.example/cricket/poisoned';
    // The same visitor three times counts once.
    for (let i = 0; i < 3; i++)
      await serve(setup, { ...RECIPE, url: page }, {}, { ip: '49.9.9.9' });
    expect(await pageKeys()).toEqual([]);
    expect(await getRedis().hlen(pageVotesKey(siteId, page)!)).toBe(1);
    // Two visitors say Sports: with the Food vote, no value has 3 yet.
    await serve(setup, { ...CRICKET, url: page });
    await serve(setup, { ...CRICKET, url: page });
    expect(await pageKeys()).toEqual([]);
    // A third Sports visitor settles it; the Food vote never counted.
    await serve(setup, { ...CRICKET, url: page });
    expect(await getRedis().get(pageCacheKey(siteId, page)!)).toBe('sports');

    // A page that matched nothing: no value and no votes.
    for (let i = 0; i < 3; i++)
      await serve(setup, { url: 'https://news.example/about-us', pt: 'Lorem ipsum dolor' });
    expect(await getRedis().exists(pageCacheKey(siteId, 'https://news.example/about-us')!)).toBe(0);
    expect(await getRedis().exists(pageVotesKey(siteId, 'https://news.example/about-us')!)).toBe(0);
  });

  it('caps the pages a site may start caching per IST day; above it pages match in memory', async () => {
    const setup = await setUp();
    const siteId = setup.site._id.toString();
    await getRedis().set(
      newPagesKey(siteId, new Date()),
      String(NEW_PAGES_PER_SITE_PER_DAY),
      'EX',
      86_400,
    );
    const page = { ...CRICKET, url: 'https://news.example/cricket/one-too-many' };
    for (let i = 0; i < 3; i++)
      expect((await serve(setup, page)).payload?.c).toBe(setup.sports.campaign._id.toString());
    expect(await votesKeys()).toEqual([]);
    expect(await pageKeys()).toEqual([]);
  });

  it('only requests that pass every traffic, IP and domain check may vote', async () => {
    const setup = await setUp();
    const page = (path: string) => ({ ...CRICKET, url: `https://news.example/${path}` });
    expect(
      (await serve(setup, { ...CRICKET, url: 'https://evil.example/cricket' })).answer,
    ).toMatchObject({ reason: 'domain_mismatch' });
    expect((await serve(setup, page('bot'), {}, { userAgent: 'curl/8.4.0' })).answer).toMatchObject(
      { reason: 'bot_user_agent' },
    );
    expect((await serve(setup, page('headless'), { wd: true })).answer).toMatchObject({
      reason: 'headless_browser',
    });
    // A test ad (the publisher's own check) never reaches the page match.
    expect((await serve(setup, page('test'), { test: true })).answer).toMatchObject({
      kind: 'test',
    });
    expect(await votesKeys()).toEqual([]);

    // Over the per-IP limit: no vote.
    const fraud = await getSettingsGroup('fraud');
    await updateSettings(
      'fraud',
      { version: fraud.version, values: { ...fraud.values, maxAdRequestsPerIpPerMinute: 2 } },
      systemCtx,
    );
    await refreshSnapshot();
    const sameIp = { ip: '49.200.1.1' };
    await serve(setup, page('one'), {}, sameIp);
    await serve(setup, page('two'), {}, sameIp);
    expect((await serve(setup, page('three'), {}, sameIp)).answer).toMatchObject({
      reason: 'ip_rate_limit',
    });
    const siteId = setup.site._id.toString();
    expect((await votesKeys()).sort()).toEqual(
      [
        pageVotesKey(siteId, 'https://news.example/one')!,
        pageVotesKey(siteId, 'https://news.example/two')!,
      ].sort(),
    );

    // A site waiting for approval shows test ads only: no vote either.
    await SiteModel.updateOne({ _id: setup.site._id }, { $set: { status: 'pending_approval' } });
    await refreshSnapshot();
    await serve(setup, page('pending'));
    expect(await votesKeys()).toHaveLength(2);
  });

  it('a request without texts (an older tag) uses the categories and writes nothing', async () => {
    const setup = await setUp();
    expect(
      (await serve(setup, { url: 'https://news.example/cricket/old-tag' })).answer,
    ).toMatchObject({ fill: false, reason: 'no_eligible_ads' });
    expect(await votesKeys()).toEqual([]);
    // A later request with the texts votes.
    expect(
      (await serve(setup, { ...CRICKET, url: 'https://news.example/cricket/old-tag' })).payload?.c,
    ).toBe(setup.sports.campaign._id.toString());
    expect(await votesKeys()).toHaveLength(1);
  });

  it('never stores the page texts: not in Redis, not on events', async () => {
    const setup = await setUp();
    const { answer } = await serve(setup, CRICKET);
    const token = answer.fill ? answer.token! : '';
    await processEvents(eventsJob([{ token, type: 'rendered' }]), getRedis(), Date.now());
    const redis = getRedis();
    const dump: string[] = [];
    for (const key of await redis.keys('*')) {
      dump.push(key);
      const type = await redis.type(key);
      if (type === 'string') dump.push((await redis.get(key)) ?? '');
      if (type === 'hash') dump.push(JSON.stringify(await redis.hgetall(key)));
    }
    const all = dump.join('\n') + JSON.stringify(await EventModel.find().lean());
    for (const text of ['Adelaide', 'Bumrah', 'india vs australia', 'india-beat-australia'])
      expect(all).not.toContain(text);
  });

  it('the ad request cuts long page texts and refuses absurd ones', async () => {
    const setup = await setUp();
    const send = (body: object) =>
      request(app)
        .post('/ad/v1/request')
        .set('Content-Type', 'text/plain')
        .set('User-Agent', DESKTOP_UA)
        .set('X-Forwarded-For', '49.10.10.10')
        .send(JSON.stringify(body));
    const base = { s: setup.site.publicId, u: setup.unit.publicId, url: CRICKET.url };
    const long = await send({ ...base, pt: `Cricket ${'x'.repeat(400)}`, pd: 'y'.repeat(900) });
    expect(long.status).toBe(200);
    expect(long.body.fill).toBe(true);
    const absurd = await send({ ...base, pt: 'x'.repeat(1_001) });
    expect(absurd.status).toBe(400);
    expect(absurd.body).toMatchObject({ fill: false, reason: 'bad_request' });
  });
});

const eventsJob = (events: EventsJobData['events'], ip = '49.36.10.20'): EventsJobData => ({
  events,
  ip,
  userAgent: DESKTOP_UA,
  pageDomain: 'news.example',
  webdriver: false,
  headless: false,
  receivedAt: Date.now(),
});

/** The token's payload signed again with changes (a fresh impression id). */
const resign = (payload: AdTokenPayload, change: Partial<AdTokenPayload>, drop: string[] = []) => {
  const next: Record<string, unknown> = { ...payload, i: randomUUID().slice(0, 16), ...change };
  for (const key of drop) delete next[key];
  return signAdToken(next as unknown as AdTokenPayload);
};

describe.skipIf(!redisUp)('interest on events, conversions, rollups and reports (I10, I11)', () => {
  it('stores the token interest on events, copies it to conversions, and rolls up by interest', async () => {
    const setup = await setUp();
    const t0 = Date.now();
    const cricket = await serve(setup, CRICKET);
    const cricketToken = cricket.answer.fill ? cricket.answer.token! : '';
    await processEvents(eventsJob([{ token: cricketToken, type: 'rendered' }]), getRedis(), t0);
    await processEvents(
      eventsJob([{ token: cricketToken, type: 'viewable' }]),
      getRedis(),
      t0 + 1_500,
    );
    const clickId = clickIdForImpression(cricket.payload!.i);
    await processEvents(
      eventsJob([{ token: cricketToken, type: 'click', clickId }]),
      getRedis(),
      t0 + 3_000,
    );
    const recipe = await serve(setup, RECIPE);
    await processEvents(
      eventsJob(
        [{ token: recipe.answer.fill ? recipe.answer.token! : '', type: 'rendered' }],
        '49.36.10.21',
      ),
      getRedis(),
      t0,
    );
    // A token from before INT-02 (no `n`), and one with an unknown interest.
    await processEvents(
      eventsJob([{ token: resign(cricket.payload!, {}, ['n']), type: 'rendered' }], '49.36.10.22'),
      getRedis(),
      t0,
    );
    await processEvents(
      eventsJob(
        [{ token: resign(cricket.payload!, { n: 'astrology-ish' }), type: 'rendered' }],
        '49.36.10.23',
      ),
      getRedis(),
      t0,
    );

    const cricketEvents = await EventModel.find({ impressionId: cricket.payload!.i }).lean();
    expect(cricketEvents).toHaveLength(3);
    for (const event of cricketEvents) expect(event.interest).toBe('sports');
    expect((await EventModel.findOne({ impressionId: recipe.payload!.i }).lean())?.interest).toBe(
      'food',
    );
    expect(await EventModel.countDocuments({ interest: trusted({ $exists: false }) })).toBe(2);

    // The conversion copies the interest from its click.
    const goal = await ConversionGoalModel.create({
      advertiserId: setup.sports.advertiser._id,
      name: 'Purchase',
      type: 'purchase',
      counting: 'every',
      key: `goalkey_${randomUUID().replace(/-/g, '')}`.slice(0, 32), // gitleaks:allow
    });
    const outcome = await processConversion(
      { goalKey: goal.key, source: 'script', receivedAt: Date.now(), clickId },
      { lastAttempt: true },
    );
    expect(outcome.result).toBe('counted');
    expect((await EventModel.findOne({ type: 'conversion' }).lean())?.interest).toBe('sports');

    // Rollup: one row per interest; events without an interest count as `none`.
    await RollupStateModel.create({ _id: 'events', watermark: new Date(t0 - HOUR) });
    await runRollup(new Date(Date.now() + 60_000));
    const rows = await StatsInterestDailyModel.find().lean();
    const byInterest = (interest: string) =>
      rows
        .filter((row) => row.interest === interest)
        .reduce(
          (sum, row) => ({
            impressions: sum.impressions + row.impressions,
            clicks: sum.clicks + row.clicks,
            conversions: sum.conversions + row.conversions,
          }),
          { impressions: 0, clicks: 0, conversions: 0 },
        );
    expect(byInterest('sports')).toEqual({ impressions: 1, clicks: 1, conversions: 1 });
    expect(byInterest('food')).toMatchObject({ impressions: 1 });
    expect(byInterest('none')).toMatchObject({ impressions: 2 });
    expect(rows.every((row) => row.siteId.equals(setup.site._id))).toBe(true);

    // The report grouping adds up to the totals, for every role.
    const today = istDayKey(new Date());
    const query = (groupBy: string) => reportQuerySchema.parse({ from: today, to: today, groupBy });
    const admin: ReportScope = { role: 'admin', userId: '65a000000000000000000001' };
    const byDate = await runReport(query('date'), admin);
    const grouped = await runReport(query('interest'), admin);
    // Requests and fill rate are per unit, not per interest: every other total is the same.
    expect({ ...grouped.totals, requests: null, filled: null, fillRate: null }).toEqual({
      ...byDate.totals,
      requests: null,
      filled: null,
      fillRate: null,
    });
    expect(grouped.rows.map((row) => [row.key, row.label, row.impressions])).toEqual(
      [
        ['none', 'Not matched', 2],
        ['food', 'Food', 1],
        ['sports', 'Sports', 1],
      ].sort((a, b) => Number(b[2]) - Number(a[2]) || String(a[0]).localeCompare(String(b[0]))),
    );
    const sum = (field: 'impressions' | 'clicks' | 'spendPaise' | 'publisherRevenuePaise') =>
      grouped.rows.reduce((total, row) => total + row[field], 0);
    expect(sum('impressions')).toBe(byDate.totals.impressions);
    expect(sum('clicks')).toBe(byDate.totals.clicks);
    expect(sum('spendPaise')).toBe(byDate.totals.spendPaise);
    expect(sum('publisherRevenuePaise')).toBe(byDate.totals.publisherRevenuePaise);

    const advertiser = await runReport(query('interest'), {
      role: 'advertiser',
      userId: setup.sports.advertiser._id.toString(),
    });
    expect(advertiser.rows.map((row) => row.key).sort()).toEqual(['none', 'sports']);
    const publisher = await runReport(query('interest'), {
      role: 'publisher',
      userId: setup.publisher._id.toString(),
    });
    expect(publisher.totals.impressions).toBe(4);
    expect(publisher.totals.conversions).toBeNull();

    // A reversal rebuilds the site's interest rows from the raw events.
    await StatsInterestDailyModel.updateMany({}, { $set: { impressions: 999 } });
    await rebuildSiteStats(setup.site._id, new Date(t0 - HOUR), new Date());
    clearReportCache();
    expect((await runReport(query('interest'), admin)).totals.impressions).toBe(4);
  });
});

describe.skipIf(!redisUp)('estimated reach with interests (I12)', () => {
  const body = (interests: InterestSlug[]) => ({
    format: 'banner',
    pricingModel: 'cpm',
    bidPaise: 2_000,
    dailyBudgetPaise: 10_000,
    placement: { type: 'all' },
    targeting: { interests },
  });

  async function reachSetUp() {
    const setup = await setUp();
    const yesterday = istDayKey(new Date(Date.now() - 86_400_000));
    const dims = {
      date: yesterday,
      advertiserId: setup.sports.advertiser._id,
      campaignId: setup.sports.campaign._id,
      adId: setup.sports.ad._id,
      publisherId: setup.publisher._id,
      siteId: setup.site._id,
      adUnitId: setup.unit._id,
    };
    await StatsDailyModel.create({
      ...dims,
      countryCode: 'IN',
      stateCode: 'KA',
      cityCode: 'gn-1277333',
      device: 'desktop',
      os: 'windows',
      impressions: 30_000,
      viewableImpressions: 30_000,
      clicks: 300,
    });
    const token = (await startSession(setup.sports.advertiser, systemCtx)).accessToken;
    const estimate = async (interests: InterestSlug[]) =>
      (
        await request(app)
          .post('/api/v1/advertiser/campaigns/estimate')
          .set(bearer(token))
          .send(body(interests))
      ).body.data as {
        enoughData: boolean;
        impressionsPerDay: { low: number; high: number };
        peoplePerDay: { low: number; high: number };
        expected: unknown;
        notes: string[];
      };
    return { setup, dims, estimate };
  }

  it('falls with the interest share of past traffic', async () => {
    const { dims, estimate } = await reachSetUp();
    await StatsInterestDailyModel.create([
      { ...dims, interest: 'sports', impressions: 21_000 },
      { ...dims, interest: 'food', impressions: 9_000 },
    ]);
    expect((await estimate([])).impressionsPerDay).toEqual({ low: 700, high: 1_300 });
    expect((await estimate(['sports'])).impressionsPerDay).toEqual({ low: 490, high: 910 });
    expect((await estimate(['sports', 'food'])).impressionsPerDay).toEqual({
      low: 700,
      high: 1_300,
    });
    expect((await estimate(['travel'])).enoughData).toBe(false);
  });

  it('counts units without data by their site categories, and hand-set lists first', async () => {
    const { setup, estimate } = await reachSetUp();
    // No interest rows: the site is `news`.
    expect((await estimate(['news'])).impressionsPerDay).toEqual({ low: 700, high: 1_300 });
    expect((await estimate(['sports'])).enoughData).toBe(false);
    await AdUnitModel.updateOne({ _id: setup.unit._id }, { $set: { interests: ['sports'] } });
    expect((await estimate(['sports'])).impressionsPerDay).toEqual({ low: 700, high: 1_300 });
    expect((await estimate(['news'])).enoughData).toBe(false);
  });

  it('reaches no one while interest targeting is off and the campaign lists interests (review L3)', async () => {
    const { estimate } = await reachSetUp();
    await setBusiness({ interestTargetingEnabled: false });
    // Such campaigns do not serve at all while it is off (S7).
    const off = await estimate(['travel']);
    expect(off.impressionsPerDay).toEqual({ low: 0, high: 0 });
    expect(off.peoplePerDay).toEqual({ low: 0, high: 0 });
    expect(off.expected).toBeNull();
    expect(off.notes.join(' ')).toMatch(/Interest targeting is switched off/);
    // A campaign without interests is not affected.
    expect((await estimate([])).impressionsPerDay.high).toBeGreaterThan(0);
  });
});

describe.skipIf(!redisUp)('the interestTargetingEnabled switch (S7)', () => {
  it('off: interest-targeted campaigns do not serve and cannot save a new list', async () => {
    const setup = await setUp();
    const sportsId = setup.sports.campaign._id.toString();
    await CampaignModel.updateOne({ _id: setup.food.campaign._id }, { $set: { status: 'paused' } });
    await setBusiness({ interestTargetingEnabled: false });
    // The Sports campaign is held back everywhere, even on a Sports page, so its advertiser never
    // pays for pages outside the interests they chose.
    expect((await serve(setup, RECIPE)).answer).toMatchObject({ fill: false });
    expect((await serve(setup, CRICKET)).answer).toMatchObject({ fill: false });

    const token = (await startSession(setup.sports.advertiser, systemCtx)).accessToken;
    // The wizard reads the switch from the limits.
    const limits = () => request(app).get('/api/v1/advertiser/campaigns/limits').set(bearer(token));
    expect((await limits()).body.data).toMatchObject({ interestTargetingEnabled: false });
    const patch = (interests: string[]) =>
      request(app)
        .patch(`/api/v1/advertiser/campaigns/${sportsId}`)
        .set(bearer(token))
        .send({ targeting: { interests } });
    const refused = await patch(['travel']);
    expect(refused.status).toBe(400);
    expect(refused.body.error.details[0]).toMatchObject({ path: 'targeting.interests' });
    // The list it already has (other targeting can still be edited), or none, is fine.
    expect((await patch(['sports'])).status).toBe(200);
    expect((await patch([])).status).toBe(200);
    expect((await patch(['sports'])).status).toBe(400);

    await setBusiness({ interestTargetingEnabled: true });
    expect((await limits()).body.data).toMatchObject({ interestTargetingEnabled: true });
    const saved = await patch(['sports', 'travel']);
    expect(saved.status).toBe(200);
    expect(saved.body.data.targeting.interests).toEqual(['sports', 'travel']);
    await refreshSnapshot();
    expect((await serve(setup, RECIPE)).answer).toMatchObject({ fill: false });
  });
});

describe.skipIf(!redisUp)('site, unit and campaign APIs (I7, I8)', () => {
  it('marks a site for admin review when its hand-set interests miss its topics (review L7)', async () => {
    const setup = await createPublisherSite();
    await CategoryModel.create({ slug: 'news', name: 'News', sensitive: false, active: true });
    const token = (await startSession(setup.publisher, systemCtx)).accessToken;
    // Admins need two-factor set up (a fake test secret).
    const admin = await createUser({
      role: Role.Admin,
      status: AccountStatus.Active,
      twoFactorSecret: 'JBSWY3DPEHPK3PXP', // gitleaks:allow
    });
    const adminToken = (await startSession(admin, systemCtx)).accessToken;
    const siteUrl = `/api/v1/publisher/sites/${setup.site._id.toString()}`;
    const reviewSince = async () => {
      const list = await request(app).get('/api/v1/admin/sites').set(bearer(adminToken));
      expect(list.status).toBe(200);
      return (list.body.data as { id: string; interestsReviewSince: string | null }[]).find(
        (item) => item.id === setup.site._id.toString(),
      )?.interestsReviewSince;
    };
    expect(await reviewSince()).toBeNull();

    // A news site claiming only Finance: stored, but marked for a look.
    const finance = await request(app)
      .patch(siteUrl)
      .set(bearer(token))
      .send({ interests: ['finance'] });
    expect(finance.status).toBe(200);
    expect(finance.body.data.interests).toEqual(['finance']);
    expect(await reviewSince()).toMatch(/^\d{4}-\d{2}-\d{2}T/);

    // One shared interest (the category's) clears it.
    await request(app)
      .patch(siteUrl)
      .set(bearer(token))
      .send({ interests: ['news', 'finance'] });
    expect(await reviewSince()).toBeNull();

    // A unit's own list counts too.
    const unitBody = {
      name: 'Sidebar',
      format: 'banner',
      sizes: ['300x250'],
      placement: 'sidebar',
    };
    await request(app)
      .put(`/api/v1/publisher/units/${setup.unit._id.toString()}`)
      .set(bearer(token))
      .send({ ...unitBody, interests: ['gaming'] });
    expect(await reviewSince()).not.toBeNull();

    // Pages of the site that showed ads about Gaming (at least 5% of its impressions) count.
    const yesterday = istDayKey(new Date(Date.now() - 86_400_000));
    const live = await createLiveCampaign();
    const row = (interest: InterestSlug | 'none', impressions: number) => ({
      date: yesterday,
      advertiserId: live.advertiser._id,
      campaignId: live.campaign._id,
      adId: live.ad._id,
      publisherId: setup.publisher._id,
      siteId: setup.site._id,
      adUnitId: setup.unit._id,
      interest,
      impressions,
    });
    await StatsInterestDailyModel.create([row('none', 900), row('gaming', 100)]);
    await request(app)
      .put(`/api/v1/publisher/units/${setup.unit._id.toString()}`)
      .set(bearer(token))
      .send({ ...unitBody, interests: ['gaming'] });
    expect(await reviewSince()).toBeNull();
  });

  it('publishers set interests on sites and units; saves are audited', async () => {
    const setup = await createPublisherSite();
    await CategoryModel.create({ slug: 'news', name: 'News', sensitive: false, active: true });
    const token = (await startSession(setup.publisher, systemCtx)).accessToken;
    const siteUrl = `/api/v1/publisher/sites/${setup.site._id.toString()}`;

    const saved = await request(app)
      .patch(siteUrl)
      .set(bearer(token))
      .send({ interests: ['sports', 'news'] });
    expect(saved.status).toBe(200);
    expect(saved.body.data.interests).toEqual(['sports', 'news']);
    expect((await SiteModel.findById(setup.site._id).lean())?.interests).toEqual([
      'sports',
      'news',
    ]);
    const siteAudit = await AuditLogModel.findOne({
      action: 'site.update',
      targetId: setup.site._id,
    }).lean();
    expect(siteAudit?.changes).toMatchObject({
      before: { interests: [] },
      after: { interests: ['sports', 'news'] },
    });
    for (const interests of [
      ['astrology'],
      ['sports', 'sports'],
      ['news', 'sports', 'food', 'travel', 'music', 'gaming'],
    ])
      expect(
        (await request(app).patch(siteUrl).set(bearer(token)).send({ interests })).status,
      ).toBe(400);
    expect(
      (await request(app).patch(siteUrl).set(bearer(token)).send({ interests: [] })).body.data
        .interests,
    ).toEqual([]);

    const unitUrl = `/api/v1/publisher/units/${setup.unit._id.toString()}`;
    const unitBody = {
      name: 'Sidebar',
      format: 'banner',
      sizes: ['300x250'],
      placement: 'sidebar',
    };
    const unit = await request(app)
      .put(unitUrl)
      .set(bearer(token))
      .send({ ...unitBody, interests: ['food'] });
    expect(unit.status).toBe(200);
    expect(unit.body.data.interests).toEqual(['food']);
    expect(
      (await AuditLogModel.findOne({ action: 'ad_unit.update', targetId: setup.unit._id }).lean())
        ?.changes,
    ).toMatchObject({ before: { interests: [] }, after: { interests: ['food'] } });
    // Left out on an edit: unchanged.
    const renamed = await request(app)
      .put(unitUrl)
      .set(bearer(token))
      .send({ ...unitBody, name: 'Side' });
    expect(renamed.body.data).toMatchObject({ name: 'Side', interests: ['food'] });
    expect(
      (
        await request(app)
          .put(unitUrl)
          .set(bearer(token))
          .send({ ...unitBody, interests: ['x'] })
      ).status,
    ).toBe(400);

    const createdUnit = await request(app)
      .post(`${siteUrl}/units`)
      .set(bearer(token))
      .send({ ...unitBody, name: 'Footer', interests: ['travel'] });
    expect(createdUnit.status).toBe(201);
    expect(createdUnit.body.data.interests).toEqual(['travel']);
    expect(
      (
        await AuditLogModel.findOne({
          action: 'ad_unit.create',
          targetId: (createdUnit.body.data as { id: string }).id,
        }).lean()
      )?.changes,
    ).toMatchObject({ after: { interests: ['travel'] } });
    const list = await request(app).get(`${siteUrl}/units`).set(bearer(token));
    expect(
      (list.body.data as { name: string; interests: string[] }[]).map((item) => [
        item.name,
        item.interests,
      ]),
    ).toEqual(
      expect.arrayContaining([
        ['Footer', ['travel']],
        ['Side', ['food']],
      ]),
    );
  });

  it('campaigns save up to 10 known interests, include only, and show them', async () => {
    const live = await createLiveCampaign();
    const token = (await startSession(live.advertiser, systemCtx)).accessToken;
    const id = live.campaign._id.toString();
    const patch = (interests: unknown) =>
      request(app)
        .patch(`/api/v1/advertiser/campaigns/${id}`)
        .set(bearer(token))
        .send({ targeting: { interests } });
    const saved = await patch(['sports', 'gaming']);
    expect(saved.status).toBe(200);
    expect(saved.body.data.targeting.interests).toEqual(['sports', 'gaming']);
    const stored = await CampaignModel.findById(id).lean<{ targeting: { interests: string[] } }>();
    expect(stored?.targeting.interests).toEqual(['sports', 'gaming']);
    // Allowed on a running campaign without review, and audited.
    expect(saved.body.data.status).toBe('active');
    expect(
      (
        await AuditLogModel.findOne({
          action: 'campaign.update',
          targetId: live.campaign._id,
        }).lean()
      )?.changes,
    ).toMatchObject({
      before: { targeting: { interests: [] } },
      after: { targeting: { interests: ['sports', 'gaming'] } },
    });
    expect((await patch(['astrology'])).status).toBe(400);
    expect((await patch(['sports', 'sports'])).status).toBe(400);
    const eleven = [
      'news',
      'sports',
      'fashion',
      'beauty',
      'technology',
      'gadgets',
      'gaming',
      'food',
      'travel',
      'automobile',
      'finance',
    ];
    expect((await patch(eleven)).status).toBe(400);
    expect((await patch(eleven.slice(0, 10))).status).toBe(200);
    // Other targeting saved without interests keeps none (empty = every page).
    const cleared = await request(app)
      .patch(`/api/v1/advertiser/campaigns/${id}`)
      .set(bearer(token))
      .send({ targeting: { devices: ['mobile'] } });
    expect(cleared.body.data.targeting.interests).toEqual([]);
  });
});

/** Units and sites saved before INT-01 have no lists at all. */
describe.skipIf(!redisUp)('records saved before INT-01', () => {
  it('serve as automatic and untargeted', async () => {
    const setup = await setUp();
    await SiteModel.collection.updateOne({ _id: setup.site._id }, { $unset: { interests: '' } });
    await AdUnitModel.collection.updateOne({ _id: setup.unit._id }, { $unset: { interests: '' } });
    await CampaignModel.collection.updateOne(
      { _id: setup.food.campaign._id },
      { $unset: { 'targeting.interests': '' } },
    );
    await CampaignModel.updateOne(
      { _id: setup.sports.campaign._id },
      { $set: { status: 'paused' } },
    );
    await refreshSnapshot();
    // The Food campaign has no list now: it serves on a cricket page.
    expect((await serve(setup, CRICKET)).payload).toMatchObject({
      c: setup.food.campaign._id.toString(),
      n: 'sports',
    });
  });
});
