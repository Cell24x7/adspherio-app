/** Ad server (plan 07 batch 1): eligibility, ranking, pacing, tokens, request and click. */
import { MICROS_PER_PAISE } from '@adspherio/shared';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { env } from '@/config/env';
import { closeRedis, getRedis } from '@/lib/redis';
import { CampaignPlacementModel } from '@/modules/placements/placement.model';
import { countSiteImpression, counterKeys, siteImpressionCounts } from '@/modules/serving/counters';
import { decide } from '@/modules/serving/decide';
import {
  budgetBlock,
  domainMatches,
  pageDomainOf,
  trafficBlock,
} from '@/modules/serving/eligibility';
import { compileGeo, matchesGeo } from '@/modules/serving/geoMatch';
import { houseSvg } from '@/modules/serving/house';
import {
  ecpmPaise,
  pacingAllowanceMicros,
  pickBest,
  smoothedRateBps,
} from '@/modules/serving/ranking';
import {
  buildSnapshot,
  getSnapshot,
  refreshSnapshot,
  resetSnapshotForTests,
} from '@/modules/serving/snapshot';
import { signAdToken, verifyAdToken, type AdTokenPayload } from '@/modules/serving/token';
import { CampaignModel } from '@/modules/campaigns/campaign.model';
import { SiteModel } from '@/modules/sites/site.model';

import { DESKTOP_UA, PAGE_URL, createLiveCampaign, createPublisherSite } from './helpers/serving';
import { isReachable, warnSkipped } from './helpers/services';
import { queuedEvents, resetTestDb, startTestDb, stopTestDb, testApp } from './helpers/testApp';

vi.mock('@/jobs/queues', async (importOriginal) =>
  (await import('./helpers/emailQueueMock')).mockEmailQueue(await importOriginal()),
);

const redisUp = await isReachable(env.REDIS_URL, 6379);
if (!redisUp) warnSkipped('Redis', env.REDIS_URL);

const app = testApp();

beforeAll(startTestDb, 120_000);
afterAll(async () => {
  await stopTestDb();
  if (redisUp) await closeRedis();
});
beforeEach(async () => {
  await resetTestDb();
  resetSnapshotForTests();
  queuedEvents.length = 0;
  if (redisUp) await getRedis().flushdb();
});

const UNKNOWN = {
  countryCode: null,
  stateCode: null,
  cityCode: null,
  pincode: null,
  lat: null,
  lng: null,
};
const JAIPUR = {
  countryCode: 'IN',
  stateCode: 'RJ',
  cityCode: 'gn-1269515',
  pincode: '302001',
  lat: 26.9124,
  lng: 75.7873,
};

describe('location matching (GEO-04)', () => {
  it('matches country, state, city, pincode and radius; exclude wins', () => {
    const geo = (include: object[], exclude: object[] = []) =>
      compileGeo(include as never, exclude as never);
    expect(matchesGeo(geo([]), JAIPUR)).toBe(true);
    expect(matchesGeo(geo([{ level: 'country', code: 'IN' }]), JAIPUR)).toBe(true);
    expect(matchesGeo(geo([{ level: 'state', code: 'IN-RJ' }]), JAIPUR)).toBe(true);
    expect(matchesGeo(geo([{ level: 'state', code: 'IN-MH' }]), JAIPUR)).toBe(false);
    expect(matchesGeo(geo([{ level: 'city', code: 'gn-1269515' }]), JAIPUR)).toBe(true);
    expect(matchesGeo(geo([{ level: 'pincode', code: '302001' }]), JAIPUR)).toBe(true);
    const radius = {
      level: 'radius',
      center: { coordinates: [75.8, 26.92] },
      radiusKm: 5,
    };
    expect(matchesGeo(geo([radius]), JAIPUR)).toBe(true);
    expect(matchesGeo(geo([{ ...radius, center: { coordinates: [72.87, 19.07] } }]), JAIPUR)).toBe(
      false,
    );
    expect(
      matchesGeo(
        geo([{ level: 'country', code: 'IN' }], [{ level: 'state', code: 'IN-RJ' }]),
        JAIPUR,
      ),
    ).toBe(false);
  });

  it('a city rule also matches a visitor known by a pincode in that city', () => {
    const geo = compileGeo([{ level: 'city', code: 'gn-1' }] as never, []);
    const visitor = { ...UNKNOWN, countryCode: 'IN', pincode: '302001' };
    expect(matchesGeo(geo, visitor)).toBe(false);
    expect(matchesGeo(geo, visitor, new Map([['302001', 'gn-1']]))).toBe(true);
  });

  it('an unknown location matches only campaigns without include rules', () => {
    expect(matchesGeo(compileGeo([], []), UNKNOWN)).toBe(true);
    expect(matchesGeo(compileGeo([{ level: 'country', code: 'IN' }] as never, []), UNKNOWN)).toBe(
      false,
    );
    expect(matchesGeo(compileGeo([], [{ level: 'country', code: 'IN' }] as never), UNKNOWN)).toBe(
      true,
    );
  });
});

describe('ranking and pacing (SRV-02, SRV-04)', () => {
  it('turns bids into eCPM with smoothed rates', () => {
    const defaults = { ctrBps: 50, viewRateBps: 3_000 };
    const none = { impressions: 0, clicks: 0, views: 0 };
    expect(ecpmPaise('cpm', 2_000, none, defaults)).toBe(2_000);
    // CPC ₹5 at 0.5% expected CTR = ₹25 per 1,000.
    expect(ecpmPaise('cpc', 500, none, defaults)).toBeCloseTo(2_500);
    expect(ecpmPaise('cpv', 100, none, defaults)).toBeCloseTo(30_000);
    // Real clicks move the rate away from the prior.
    expect(smoothedRateBps(100, 1_000, 50)).toBeCloseTo(525);
    expect(smoothedRateBps(0, 0, 50)).toBe(50);
  });

  it('paces evenly through the IST day; ASAP has no allowance', () => {
    // 06:00 IST = 00:30 UTC: a quarter of the day + 10%.
    const morning = new Date('2026-12-08T00:30:00Z');
    expect(pacingAllowanceMicros(1_000_000, 'even', morning)).toBeCloseTo(350_000);
    expect(pacingAllowanceMicros(1_000_000, 'asap', morning)).toBe(1_000_000);
    expect(pacingAllowanceMicros(1_000_000, 'even', new Date('2026-12-08T17:00:00Z'))).toBe(
      1_000_000,
    );
  });

  it('picks the best value and breaks ties at random', () => {
    expect(pickBest([1, 5, 3], (v) => v)).toBe(5);
    expect(
      pickBest(
        ['a', 'b'],
        () => 1,
        () => 0.99,
      ),
    ).toBe('b');
    expect(
      pickBest(
        ['a', 'b'],
        () => 1,
        () => 0,
      ),
    ).toBe('a');
    expect(pickBest([], () => 1)).toBeNull();
  });

  it('blocks on daily, total, wallet and pacing limits', () => {
    const campaign = {
      dailyBudgetPaise: 100,
      totalBudgetPaise: 1_000,
      pacing: 'asap',
    } as never;
    const now = new Date();
    const micros = (paise: number) => paise * MICROS_PER_PAISE;
    const state = (day: number, total: number, wallet: number | null) => ({
      daySpentMicros: micros(day),
      totalSpentMicros: micros(total),
      walletMicros: wallet === null ? null : micros(wallet),
    });
    expect(budgetBlock(campaign, state(0, 0, 50), now)).toBeNull();
    expect(budgetBlock(campaign, state(100, 0, 50), now)).toBe('daily_budget');
    expect(budgetBlock(campaign, state(0, 1_000, 50), now)).toBe('total_budget');
    expect(budgetBlock(campaign, state(0, 0, 0), now)).toBe('wallet');
    const even = { ...(campaign as object), pacing: 'even' } as never;
    expect(budgetBlock(even, state(99, 0, 50), new Date('2026-12-08T00:30:00Z'))).toBe('pacing');
  });
});

describe('signed tokens (SRV-05)', () => {
  const payload: AdTokenPayload = {
    i: 'imp1',
    c: 'c',
    a: 'a',
    u: 'u',
    s: 's',
    p: 'p',
    v: 'v',
    m: 'cpm',
    b: 2_000,
    t: Date.now(),
    h: 'hash',
    f: 'banner',
    k: 'paid',
    q: 'person',
  };

  it('accepts a fresh token and refuses tampered, foreign and expired ones', () => {
    const token = signAdToken(payload);
    expect(verifyAdToken(token, 60_000)).toMatchObject({ ok: true, payload: { b: 2_000 } });
    const [body, mac] = token.split('.');
    const forged = Buffer.from(JSON.stringify({ ...payload, b: 999_999 })).toString('base64url');
    expect(verifyAdToken(`${forged}.${mac}`, 60_000)).toEqual({
      ok: false,
      reason: 'invalid_token',
    });
    expect(verifyAdToken(signAdToken(payload, 'x'.repeat(40)), 60_000).ok).toBe(false);
    expect(verifyAdToken(`${body}`, 60_000).ok).toBe(false);
    expect(verifyAdToken(token, 60_000, payload.t + 120_000)).toMatchObject({
      ok: false,
      reason: 'expired_token',
    });
  });
});

describe('domains and traffic checks (FRD-01, FRD-04)', () => {
  it('reads the page domain and accepts only the site or its subdomains', () => {
    expect(pageDomainOf('https://www.News.example/a?b=1')).toBe('news.example');
    expect(pageDomainOf('javascript:alert(1)')).toBeNull();
    expect(pageDomainOf('not a url')).toBeNull();
    expect(domainMatches('news.example', 'news.example')).toBe(true);
    expect(domainMatches('m.news.example', 'news.example')).toBe(true);
    expect(domainMatches('fakenews.example', 'news.example')).toBe(false);
    expect(domainMatches(null, 'news.example')).toBe(false);
  });

  it('flags bots, headless browsers, blocked and data-centre IPs', async () => {
    const snapshot = await buildSnapshot();
    const visitor = { ip: '49.36.1.1', userAgent: DESKTOP_UA, webdriver: false, headless: false };
    expect(trafficBlock(snapshot, visitor)).toBeNull();
    expect(trafficBlock(snapshot, { ...visitor, userAgent: '' })).toBe('bot_user_agent');
    expect(trafficBlock(snapshot, { ...visitor, userAgent: 'Googlebot/2.1' })).toBe(
      'bot_user_agent',
    );
    expect(trafficBlock(snapshot, { ...visitor, webdriver: true })).toBe('headless_browser');
    const { BlocklistModel } = await import('@/modules/fraud/blocklist.model');
    await BlocklistModel.create([
      { type: 'ip', value: '49.36.1.1/32', reason: 'manual', active: true },
      { type: 'ip_range', value: '3.0.0.0/8', reason: 'datacenter:aws', active: true },
    ] as never);
    const withRules = await buildSnapshot();
    expect(trafficBlock(withRules, visitor)).toBe('blocked_ip');
    expect(trafficBlock(withRules, { ...visitor, ip: '3.4.5.6' })).toBe('datacenter_ip');
  });
});

describe('house and test creatives (SRV-07)', () => {
  it('makes an SVG for standard sizes only', () => {
    expect(houseSvg('300x250')).toContain('Advertise with Adspherio');
    expect(houseSvg('728x90', true)).toContain('Test ad');
    expect(houseSvg('301x250')).toBeNull();
  });
});

describe.skipIf(!redisUp)('POST /ad/v1/request (SRV-01)', () => {
  const ask = (body: object, ua = DESKTOP_UA) =>
    request(app)
      .post('/ad/v1/request')
      .set('Content-Type', 'text/plain')
      .set('User-Agent', ua)
      .set('Origin', 'https://www.news.example')
      .send(JSON.stringify(body));

  it('serves the approved banner with a signed token, cross-origin', async () => {
    const { site, unit, publisher } = await createPublisherSite();
    const { campaign, ad, advertiser } = await createLiveCampaign();
    await refreshSnapshot();

    const res = await ask({ s: site.publicId, u: unit.publicId, url: PAGE_URL, w: 320 });
    expect(res.status).toBe(200);
    expect(res.headers['access-control-allow-origin']).toBe('*');
    expect(res.headers['cross-origin-resource-policy']).toBe('cross-origin');
    expect(res.body).toMatchObject({
      fill: true,
      kind: 'paid',
      format: 'banner',
      banner: { url: 'https://cdn.example/banner.png', width: 300, height: 250 },
      rules: { viewableMs: 1_000 },
    });
    const check = verifyAdToken(res.body.token, 60_000);
    expect(check.ok && check.payload).toMatchObject({
      c: campaign._id.toString(),
      a: ad._id.toString(),
      v: advertiser._id.toString(),
      p: publisher._id.toString(),
      m: 'cpm',
      b: 2_000,
      k: 'paid',
      z: '300x250',
    });
    expect(res.body.clickUrl).toContain('/ad/v1/click?t=');
  });

  it('gives no ad on another domain, to bots, or for an unknown unit', async () => {
    const { site, unit } = await createPublisherSite();
    await createLiveCampaign();
    await refreshSnapshot();
    const base = { s: site.publicId, u: unit.publicId };
    expect((await ask({ ...base, url: 'https://copycat.example/' })).body).toMatchObject({
      fill: false,
      reason: 'domain_mismatch',
    });
    expect(
      (await ask({ ...base, url: PAGE_URL }, 'Mozilla/5.0 (compatible; bingbot/2.0)')).body,
    ).toMatchObject({ fill: false, reason: 'bot_user_agent' });
    expect((await ask({ ...base, url: PAGE_URL, wd: true })).body.reason).toBe('headless_browser');
    expect((await ask({ s: site.publicId, u: 'unknownunit1', url: PAGE_URL })).body.reason).toBe(
      'unknown_unit',
    );
    const bad = await request(app)
      .post('/ad/v1/request')
      .set('Content-Type', 'text/plain')
      .send('{');
    expect(bad.status).toBe(400);
  });

  it('respects targeting, placement, brand safety and slot width', async () => {
    const { site, unit } = await createPublisherSite();
    await createLiveCampaign({
      targeting: { devices: ['mobile'] },
    });
    await refreshSnapshot();
    const base = { s: site.publicId, u: unit.publicId, url: PAGE_URL };
    expect((await ask(base)).body).toMatchObject({ fill: false, reason: 'no_eligible_ads' });

    await CampaignModel.updateMany({}, { $set: { 'targeting.devices': [] } });
    await refreshSnapshot();
    expect((await ask(base)).body.fill).toBe(true);
    // A slot narrower than the banner gets nothing.
    expect((await ask({ ...base, w: 250 })).body.fill).toBe(false);

    // The publisher blocks the ad's category.
    await SiteModel.updateMany({}, { $set: { 'categoryRules.blocked': ['shopping'] } });
    await refreshSnapshot();
    expect((await ask(base)).body.fill).toBe(false);
  });

  it('stops when the daily budget or the wallet is used up', async () => {
    const { site, unit } = await createPublisherSite();
    const { campaign, advertiser } = await createLiveCampaign({ dailyBudgetPaise: 100_00 });
    await refreshSnapshot();
    const base = { s: site.publicId, u: unit.publicId, url: PAGE_URL };
    expect((await ask(base)).body.fill).toBe(true);
    const redis = getRedis();
    await redis.set(
      counterKeys.day(campaign._id.toString(), new Date()),
      100_00 * MICROS_PER_PAISE,
    );
    expect((await ask(base)).body).toMatchObject({ fill: false, reason: 'no_budget' });
    await redis.del(counterKeys.day(campaign._id.toString(), new Date()));
    await redis.set(counterKeys.wallet(advertiser._id.toString()), 0);
    expect((await ask(base)).body.fill).toBe(false);
  });

  it('ranks by eCPM: a higher CPM bid wins', async () => {
    const { site, unit } = await createPublisherSite();
    await createLiveCampaign({ bidPaise: 1_000 });
    const { campaign: rich } = await createLiveCampaign({ bidPaise: 5_000 });
    await refreshSnapshot();
    for (let i = 0; i < 5; i += 1) {
      const res = await ask({ s: site.publicId, u: unit.publicId, url: PAGE_URL });
      const check = verifyAdToken(res.body.token, 60_000);
      expect(check.ok && check.payload.c).toBe(rich._id.toString());
    }
  });

  it('shows a house ad for blank units, and a test ad on request', async () => {
    const { site, unit } = await createPublisherSite({ noFill: 'blank' });
    await refreshSnapshot();
    const base = { s: site.publicId, u: unit.publicId, url: PAGE_URL };
    const house = await ask(base);
    expect(house.body).toMatchObject({
      fill: true,
      kind: 'house',
      token: null,
      banner: { width: 300, height: 250 },
    });
    expect(house.body.clickUrl).toBe(
      'https://adspherio.com/advertisers?utm_source=house_ad&utm_medium=display',
    );
    const svg = await request(app).get('/ad/v1/house/300x250.svg');
    expect(svg.status).toBe(200);
    expect(svg.headers['content-type']).toMatch(/image\/svg\+xml/);
    expect(svg.headers['cross-origin-resource-policy']).toBe('cross-origin');

    const test = await ask({ ...base, test: true });
    expect(test.body).toMatchObject({ fill: true, kind: 'test' });
    const check = verifyAdToken(test.body.token, 60_000);
    expect(check.ok && check.payload.k).toBe('test');
  });

  it('before approval: test ads work, paid ads do not', async () => {
    const { site, unit } = await createPublisherSite();
    await createLiveCampaign();
    await SiteModel.updateOne({ _id: site._id }, { $set: { status: 'pending_approval' } });
    await refreshSnapshot();
    const base = { s: site.publicId, u: unit.publicId, url: PAGE_URL };
    expect((await ask(base)).body).toMatchObject({ fill: false, reason: 'site_not_approved' });
    expect((await ask({ ...base, test: true })).body).toMatchObject({ fill: true, kind: 'test' });
  });

  it('limits ad requests per IP per minute', async () => {
    const { site, unit } = await createPublisherSite();
    await refreshSnapshot();
    const { getSettingsGroup, updateSettings } =
      await import('@/modules/settings/settings.service');
    const fraud = await getSettingsGroup('fraud');
    await updateSettings(
      'fraud',
      { version: fraud.version, values: { ...fraud.values, maxAdRequestsPerIpPerMinute: 2 } },
      { actorRole: 'system', ip: 'x', ipHash: 'x', userAgent: 'x' },
    );
    await refreshSnapshot();
    const base = { s: site.publicId, u: unit.publicId, url: PAGE_URL };
    await ask(base);
    await ask(base);
    expect((await ask(base)).body.reason).toBe('ip_rate_limit');
  });
});

describe.skipIf(!redisUp)('placement rules with the live counters (plan 18)', () => {
  let requests = 0;
  const serve = (
    setup: { site: { publicId: string }; unit: { publicId: string } },
    random: () => number = Math.random,
  ) =>
    decide(
      { s: setup.site.publicId, u: setup.unit.publicId, url: PAGE_URL },
      {
        ip: `49.36.${(Math.floor(requests / 250) % 250).toString()}.${((requests++ % 250) + 1).toString()}`,
        userAgent: DESKTOP_UA,
      },
      new Date(),
      random,
    );
  const campaignOf = (res: Awaited<ReturnType<typeof decide>>) => {
    if (!res.fill || !res.token) return null;
    const check = verifyAdToken(res.token, 60_000);
    return check.ok ? check.payload.c : null;
  };

  it('counts impressions per campaign and site for two days', async () => {
    const now = new Date();
    await countSiteImpression('c1', 's1', now);
    await countSiteImpression('c1', 's1', now);
    await countSiteImpression('c1', 's2', now);
    expect(await siteImpressionCounts(['c1', 'c2'], 's1', now)).toEqual(
      new Map([
        ['c1', 2],
        ['c2', 0],
      ]),
    );
    const ttl = await getRedis().ttl(counterKeys.siteImpressions('s1', now));
    expect(ttl).toBeGreaterThan(86_400);
    expect(ttl).toBeLessThanOrEqual(2 * 86_400);
  });

  it('serves by the site rule, stops at the daily cap and gives a fixed share first', async () => {
    const pub = await createPublisherSite();
    const { campaign: high } = await createLiveCampaign({ bidPaise: 5_000 });
    const { campaign: low } = await createLiveCampaign({ bidPaise: 1_000 });
    const highId = high._id.toString();
    const lowId = low._id.toString();
    await refreshSnapshot();
    expect(campaignOf(await serve(pub))).toBe(highId);

    // Site rule: the high bid may not show here.
    await CampaignPlacementModel.create({
      campaignId: high._id,
      sites: { mode: 'except', siteIds: [pub.site._id] },
    });
    await refreshSnapshot();
    expect(campaignOf(await serve(pub))).toBe(lowId);

    // Daily cap: 3 a day here, 3 counted today.
    await CampaignPlacementModel.updateOne(
      { campaignId: high._id },
      {
        $set: {
          sites: { mode: 'all', siteIds: [] },
          caps: [{ siteId: pub.site._id, dailyImpressions: 3 }],
        },
      },
    );
    await refreshSnapshot();
    expect(campaignOf(await serve(pub))).toBe(highId);
    await getRedis().hset(
      counterKeys.siteImpressions(pub.site._id.toString(), new Date()),
      highId,
      3,
    );
    expect(campaignOf(await serve(pub))).toBe(lowId);
    await CampaignPlacementModel.deleteOne({ campaignId: high._id });

    // Fixed share: the low bid first on about 40% of the requests.
    await CampaignPlacementModel.create({
      campaignId: low._id,
      shares: [{ siteId: pub.site._id, unitId: null, percent: 40 }],
    });
    await refreshSnapshot();
    // Seeded (mulberry32), so the share is checked on the same numbers every run.
    let state = 42;
    const random = () => {
      state = (state + 0x6d2b79f5) | 0;
      let t = Math.imul(state ^ (state >>> 15), 1 | state);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4_294_967_296;
    };
    let lowFirst = 0;
    for (let i = 0; i < 200; i += 1)
      if (campaignOf(await serve(pub, random)) === lowId) lowFirst += 1;
    expect(lowFirst).toBeGreaterThan(55);
    expect(lowFirst).toBeLessThan(105);
  });
});

describe.skipIf(!redisUp)('GET /ad/v1/click (SRV-06)', () => {
  it('redirects to the stored landing page and queues the click', async () => {
    const { site, unit } = await createPublisherSite();
    await createLiveCampaign({ landingUrl: 'https://shop.example/sale' });
    await refreshSnapshot();
    const served = await request(app)
      .post('/ad/v1/request')
      .set('Content-Type', 'text/plain')
      .set('User-Agent', DESKTOP_UA)
      .send(JSON.stringify({ s: site.publicId, u: unit.publicId, url: PAGE_URL }));
    const res = await request(app)
      .get('/ad/v1/click')
      .query({ t: served.body.token as string })
      .set('Referer', PAGE_URL);
    expect(res.status).toBe(302);
    // The stored landing page, plus the click id for conversion tracking (CNV-02).
    const location = new URL(res.headers.location as string);
    expect(`${location.origin}${location.pathname}`).toBe('https://shop.example/sale');
    const clickId = location.searchParams.get('adsp_cid');
    expect(clickId).toMatch(/^[A-Za-z0-9_-]{22}$/);
    expect(queuedEvents).toHaveLength(1);
    expect(queuedEvents[0]).toMatchObject({
      events: [{ type: 'click', clickId }],
      pageDomain: 'news.example',
    });
  });

  it('is not an open redirect: bad tokens go home and are never queued', async () => {
    const res = await request(app)
      .get('/ad/v1/click')
      .query({ t: 'forged.token', url: 'https://evil.example' });
    expect(res.status).toBe(302);
    expect(res.headers.location).toBe('https://adspherio.com/');
    expect(queuedEvents).toHaveLength(0);
  });
});

describe('snapshot age', () => {
  it('rebuilds before serving when the snapshot is older than a minute (quiet server)', async () => {
    await refreshSnapshot();
    const { site } = await createPublisherSite();
    const realNow = Date.now.bind(Date);
    const spy = vi.spyOn(Date, 'now').mockImplementation(() => realNow() + 61_000);
    try {
      const snapshot = await getSnapshot();
      expect(snapshot.sitesById.has(site._id.toString())).toBe(true);
    } finally {
      spy.mockRestore();
    }
  });
});
