/**
 * Placement rules (plan 18): the super admin's rules API (read by every admin, changed by the
 * super admin, audited, the 100% check) and how `pickAds` applies them (site rule, daily cap per
 * site, fixed shares). The Redis counters and the frequency cap are replaced by fakes here, so
 * the serving rules run without Redis; serving.test.ts and tracking.test.ts cover the real
 * counters.
 */
import { randomUUID } from 'node:crypto';

import { AccountStatus, Role, placementInfoSchema, sitePlacementsSchema } from '@adspherio/shared';
import type { Types } from 'mongoose';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { AuditLogModel } from '@/modules/audit/auditLog.model';
import { startSession } from '@/modules/auth/auth.service';
import { CampaignModel } from '@/modules/campaigns/campaign.model';
import { createCampaign, deleteDraft } from '@/modules/campaigns/campaign.service';
import { CampaignPlacementModel } from '@/modules/placements/placement.model';
import { shareWinner, siteRuleAllows } from '@/modules/serving/eligibility';
import type * as Counters from '@/modules/serving/counters';
import { pickAds } from '@/modules/serving/pick';
import { refreshSnapshot, resetSnapshotForTests } from '@/modules/serving/snapshot';
import { AdUnitModel } from '@/modules/sites/adUnit.model';
import { SiteModel } from '@/modules/sites/site.model';
import { parseDevice } from '@/modules/targeting/device';
import type * as FrequencyCap from '@/modules/targeting/frequencyCap';

import { DESKTOP_UA, createLiveCampaign, createPublisherSite } from './helpers/serving';
import { createUser, resetTestDb, startTestDb, stopTestDb, testApp } from './helpers/testApp';

/** What the fake counters answer: closed budgets, today's impressions per campaign on a site. */
const fake = vi.hoisted(() => ({
  noBudget: new Set<string>(),
  capped: new Set<string>(),
  siteImpressions: new Map<string, number>(),
  siteCountCalls: 0,
}));

vi.mock('@/jobs/queues', async (importOriginal) =>
  (await import('./helpers/emailQueueMock')).mockEmailQueue(await importOriginal()),
);
vi.mock('@/modules/serving/counters', async (importOriginal) => ({
  ...(await importOriginal<typeof Counters>()),
  budgetStates: vi.fn((items: { campaignId: string }[]) =>
    Promise.resolve(
      new Map(
        items.map((item) => [
          item.campaignId,
          {
            daySpentMicros: 0,
            totalSpentMicros: fake.noBudget.has(item.campaignId) ? Number.MAX_SAFE_INTEGER : 0,
            walletMicros: 1_000_000_000_000,
          },
        ]),
      ),
    ),
  ),
  ensureWalletCounter: vi.fn(() => Promise.resolve()),
  perfOf: vi.fn((ids: string[]) =>
    Promise.resolve(new Map(ids.map((id) => [id, { impressions: 0, clicks: 0, views: 0 }]))),
  ),
  siteImpressionCounts: vi.fn((ids: string[], siteId: string) => {
    fake.siteCountCalls += 1;
    return Promise.resolve(
      new Map(ids.map((id) => [id, fake.siteImpressions.get(`${id}|${siteId}`) ?? 0])),
    );
  }),
  campaignSiteImpressions: vi.fn((campaignId: string, siteIds: string[]) =>
    Promise.resolve(
      new Map(siteIds.map((id) => [id, fake.siteImpressions.get(`${campaignId}|${id}`) ?? 0])),
    ),
  ),
}));
vi.mock('@/modules/targeting/frequencyCap', async (importOriginal) => ({
  ...(await importOriginal<typeof FrequencyCap>()),
  capAllows: vi.fn((id: string) => Promise.resolve(!fake.capped.has(id))),
}));

const app = testApp();
const ctx = { actorRole: 'system' as const, ip: '127.0.0.1', ipHash: 'x', userAgent: 'test' };
const bearer = (token: string) => ({ Authorization: `Bearer ${token}` });

beforeAll(startTestDb, 120_000);
afterAll(stopTestDb);
beforeEach(async () => {
  await resetTestDb();
  resetSnapshotForTests();
  fake.noBudget.clear();
  fake.capped.clear();
  fake.siteImpressions.clear();
  fake.siteCountCalls = 0;
});

async function admin(superAdmin: boolean) {
  const user = await createUser({
    email: `admin-${randomUUID()}@example.com`,
    role: Role.Admin,
    status: AccountStatus.Active,
    twoFactorSecret: 'JBSWY3DPEHPK3PXP', // gitleaks:allow
    isSuperAdmin: superAdmin,
  });
  const tokens = await startSession(user, ctx);
  return { user, token: tokens.accessToken };
}

/** Two websites (one with a second unit) and two live banner campaigns. */
async function world() {
  const [owner, staff] = await Promise.all([admin(true), admin(false)]);
  const one = await createPublisherSite();
  const two = await createPublisherSite();
  const second = await AdUnitModel.create({
    siteId: one.site._id,
    publisherId: one.publisher._id,
    publicId: randomUUID().replace(/-/g, '').slice(0, 12),
    name: 'Header',
    format: 'banner',
    placement: 'header',
    sizes: [{ width: 300, height: 250 }],
    noFill: { behavior: 'collapse' },
    status: 'active',
  });
  const high = await createLiveCampaign({ bidPaise: 5_000 });
  const low = await createLiveCampaign({ bidPaise: 1_000 });
  return { owner, staff, one, two, second, high, low };
}

const placementUrl = (campaign: { _id: unknown }) =>
  `/api/v1/admin/campaigns/${String(campaign._id)}/placement`;

describe('placement rules API (plan 18)', () => {
  it('shows the defaults while a campaign has no rules, to every admin', async () => {
    const { staff, high } = await world();
    const res = await request(app).get(placementUrl(high.campaign)).set(bearer(staff.token));
    expect(res.status).toBe(200);
    expect(placementInfoSchema.parse(res.body.data)).toMatchObject({
      campaignId: high.campaign._id.toString(),
      campaignName: 'Diwali sale',
      advertiserId: high.advertiser._id.toString(),
      campaignStatus: 'active',
      sites: { mode: 'all', siteIds: [], siteRefs: [] },
      shares: [],
      caps: [],
      note: null,
      hasRules: false,
      updatedAt: null,
    });
    const missing = await request(app)
      .get(`/api/v1/admin/campaigns/${randomUUID().replace(/-/g, '').slice(0, 24)}/placement`)
      .set(bearer(staff.token));
    expect(missing.status).toBe(404);
  });

  it('the super admin saves, every admin reads, others cannot change; each change is audited', async () => {
    const { owner, staff, one, two, second, high } = await world();
    const body = {
      sites: { mode: 'only', siteIds: [one.site._id.toString(), two.site._id.toString()] },
      shares: [
        { siteId: one.site._id.toString(), unitId: null, percent: 30 },
        { siteId: one.site._id.toString(), unitId: second._id.toString(), percent: 20 },
      ],
      caps: [{ siteId: two.site._id.toString(), dailyImpressions: 5_000 }],
      note: '  Launch week  ',
    };

    const refused = await request(app)
      .put(placementUrl(high.campaign))
      .set(bearer(staff.token))
      .send(body);
    expect(refused.status).toBe(403);
    expect(await CampaignPlacementModel.countDocuments()).toBe(0);

    fake.siteImpressions.set(`${high.campaign._id.toString()}|${two.site._id.toString()}`, 1_234);
    const saved = await request(app)
      .put(placementUrl(high.campaign))
      .set(bearer(owner.token))
      .send(body);
    expect(saved.status).toBe(200);
    const info = placementInfoSchema.parse(saved.body.data);
    expect(info).toMatchObject({
      hasRules: true,
      note: 'Launch week',
      sites: {
        mode: 'only',
        siteIds: [one.site._id.toString(), two.site._id.toString()],
        siteRefs: [
          { id: one.site._id.toString(), name: 'News Example', domain: 'news.example' },
          { id: two.site._id.toString(), name: 'News Example', domain: 'news.example' },
        ],
      },
      shares: [
        { siteId: one.site._id.toString(), unitId: null, unitName: null, percent: 30 },
        { unitId: second._id.toString(), unitName: 'Header', percent: 20 },
      ],
      caps: [
        {
          siteId: two.site._id.toString(),
          siteName: 'News Example',
          dailyImpressions: 5_000,
          todayImpressions: 1_234,
        },
      ],
    });
    expect(info.updatedAt).not.toBeNull();

    const read = await request(app).get(placementUrl(high.campaign)).set(bearer(staff.token));
    expect(read.body.data).toEqual(saved.body.data);

    const log = await AuditLogModel.findOne({ action: 'placement.update' }).lean();
    expect(log).toMatchObject({ targetType: 'campaign', actorId: owner.user._id });
    expect(log?.targetId?.toString()).toBe(high.campaign._id.toString());
    expect(JSON.stringify(log?.changes?.after)).toContain('"percent":30');

    // The list: every campaign with rules, or only those touching a site.
    const list = await request(app).get('/api/v1/admin/placements').set(bearer(staff.token));
    expect(list.status).toBe(200);
    expect(list.body.data.map((item: { campaignId: string }) => item.campaignId)).toEqual([
      high.campaign._id.toString(),
    ]);
    const other = await createPublisherSite();
    const none = await request(app)
      .get(`/api/v1/admin/placements?siteId=${other.site._id.toString()}`)
      .set(bearer(staff.token));
    expect(none.body.data).toEqual([]);
    const forTwo = await request(app)
      .get(`/api/v1/admin/placements?siteId=${two.site._id.toString()}`)
      .set(bearer(staff.token));
    expect(forTwo.body.data).toHaveLength(1);
    expect(
      (await request(app).get('/api/v1/admin/placements?siteId=nope').set(bearer(staff.token)))
        .status,
    ).toBe(400);

    // The site's card: shares and what is free for the auction.
    const card = await request(app)
      .get(`/api/v1/admin/sites/${one.site._id.toString()}/placements`)
      .set(bearer(staff.token));
    expect(card.status).toBe(200);
    expect(sitePlacementsSchema.parse(card.body.data)).toMatchObject({
      siteId: one.site._id.toString(),
      freePercent: 50,
      shares: [
        { campaignId: high.campaign._id.toString(), unitId: null, percent: 30 },
        { unitId: second._id.toString(), unitName: 'Header', percent: 20 },
      ],
    });

    // Remove: super admin only, audited, back to automatic.
    expect(
      (await request(app).delete(placementUrl(high.campaign)).set(bearer(staff.token))).status,
    ).toBe(403);
    const removed = await request(app).delete(placementUrl(high.campaign)).set(bearer(owner.token));
    expect(removed.status).toBe(204);
    expect(await CampaignPlacementModel.countDocuments()).toBe(0);
    expect(await AuditLogModel.countDocuments({ action: 'placement.remove' })).toBe(1);
    const after = await request(app).get(placementUrl(high.campaign)).set(bearer(staff.token));
    expect(after.body.data).toMatchObject({ hasRules: false, sites: { mode: 'all' } });
    expect(
      (await request(app).get('/api/v1/admin/placements').set(bearer(staff.token))).body.data,
    ).toEqual([]);
    // Removing again changes nothing and writes no second audit row.
    expect(
      (await request(app).delete(placementUrl(high.campaign)).set(bearer(owner.token))).status,
    ).toBe(204);
    expect(await AuditLogModel.countDocuments({ action: 'placement.remove' })).toBe(1);
  });

  it('refuses unknown, blocked or wrong websites and units, repeats and social campaigns', async () => {
    const { owner, one, two, second, high } = await world();
    const put = (body: object, campaign: { _id: unknown } = high.campaign) =>
      request(app).put(placementUrl(campaign)).set(bearer(owner.token)).send(body);
    const pathsOf = (res: request.Response) =>
      (res.body.error.details as { path: string }[]).map((item) => item.path);
    const s1 = one.site._id.toString();
    const s2 = two.site._id.toString();
    const ghost = '0123456789abcdef01234567';

    const empty = await put({ sites: { mode: 'only', siteIds: [] } });
    expect(empty.status).toBe(400);
    expect(pathsOf(empty)).toContain('sites.siteIds');

    const unknown = await put({ sites: { mode: 'except', siteIds: [ghost] } });
    expect(unknown.status).toBe(400);
    expect(unknown.body.error.details).toEqual([
      { path: 'sites.siteIds.0', message: 'This website does not exist' },
    ]);

    await SiteModel.updateOne({ _id: two.site._id }, { $set: { status: 'blocked' } });
    const blocked = await put({
      sites: { mode: 'all' },
      caps: [{ siteId: s2, dailyImpressions: 10 }],
    });
    expect(blocked.body.error.details).toEqual([
      { path: 'caps.0.siteId', message: 'This website is blocked' },
    ]);
    await SiteModel.updateOne({ _id: two.site._id }, { $set: { status: 'approved' } });

    const wrongUnit = await put({
      sites: { mode: 'all' },
      shares: [{ siteId: s2, unitId: second._id.toString(), percent: 10 }],
    });
    expect(wrongUnit.body.error.details).toEqual([
      { path: 'shares.0.unitId', message: 'This ad unit is not on that website' },
    ]);

    const twice = await put({
      sites: { mode: 'all' },
      shares: [
        { siteId: s1, percent: 10 },
        { siteId: s1, unitId: null, percent: 5 },
      ],
      caps: [
        { siteId: s2, dailyImpressions: 10 },
        { siteId: s2, dailyImpressions: 20 },
      ],
    });
    expect(pathsOf(twice)).toEqual(['shares.1.siteId', 'caps.1.siteId']);

    const excluded = await put({
      sites: { mode: 'except', siteIds: [s1] },
      shares: [{ siteId: s1, percent: 10 }],
    });
    expect(excluded.body.error.details).toEqual([
      {
        path: 'shares.0.siteId',
        message: 'The sites rule above does not let this campaign show here',
      },
    ]);

    const badPercent = await put({ sites: { mode: 'all' }, shares: [{ siteId: s1, percent: 0 }] });
    expect(badPercent.status).toBe(400);
    expect(pathsOf(badPercent)).toEqual(['shares.0.percent']);

    await CampaignModel.updateOne({ _id: high.campaign._id }, { $set: { channel: 'meta' } });
    const social = await put({
      sites: { mode: 'all' },
      caps: [{ siteId: s1, dailyImpressions: 1 }],
    });
    expect(social.status).toBe(400);
    expect(await CampaignPlacementModel.countDocuments()).toBe(0);
  });

  it('keeps every website and unit at 100% or less across campaigns', async () => {
    const { owner, one, second, high, low } = await world();
    const third = await createLiveCampaign({ bidPaise: 3_000 });
    const s1 = one.site._id.toString();
    const unit = second._id.toString();
    const put = (campaign: { _id: unknown }, shares: object[]) =>
      request(app)
        .put(placementUrl(campaign))
        .set(bearer(owner.token))
        .send({ sites: { mode: 'all' }, shares });

    expect((await put(high.campaign, [{ siteId: s1, percent: 60 }])).status).toBe(200);
    const tooMuch = await put(low.campaign, [{ siteId: s1, percent: 50 }]);
    expect(tooMuch.status).toBe(400);
    expect(tooMuch.body.error.details).toEqual([
      { path: 'shares.0.percent', message: 'Only 40% of this website is left' },
    ]);
    const unitTooMuch = await put(low.campaign, [{ siteId: s1, unitId: unit, percent: 41 }]);
    expect(unitTooMuch.body.error.details).toEqual([
      { path: 'shares.0.percent', message: 'Only 40% of this ad unit is left' },
    ]);
    expect((await put(low.campaign, [{ siteId: s1, unitId: unit, percent: 40 }])).status).toBe(200);
    // Site-wide 60% + the unit's 40% = 100%: nothing is left for another site-wide share,
    // but the site's other unit still has 40% left.
    const full = await put(third.campaign, [{ siteId: s1, percent: 1 }]);
    expect(full.body.error.details).toEqual([
      { path: 'shares.0.percent', message: 'Only 0% of this website is left' },
    ]);
    expect(
      (await put(third.campaign, [{ siteId: s1, unitId: one.unit._id.toString(), percent: 40 }]))
        .status,
    ).toBe(200);
    // A campaign's own old shares do not count against its new ones.
    expect((await put(high.campaign, [{ siteId: s1, percent: 60 }])).status).toBe(200);
    // Two shares of one request count together.
    const both = await put(high.campaign, [
      { siteId: s1, percent: 30 },
      { siteId: s1, unitId: unit, percent: 40 },
    ]);
    expect(both.status).toBe(400);
    expect(both.body.error.details[0]).toEqual({
      path: 'shares.0.percent',
      message: 'Only 20% of this website is left',
    });
    const card = await request(app)
      .get(`/api/v1/admin/sites/${s1}/placements`)
      .set(bearer(owner.token));
    expect(card.body.data.freePercent).toBe(0);
  });
});

describe('placement rules: access and leftovers (plan 18)', () => {
  it('refuses advertisers and publishers on every placement route', async () => {
    const { one, high } = await world();
    for (const role of [Role.Advertiser, Role.Publisher]) {
      const user = await createUser({ role });
      const headers = bearer((await startSession(user, ctx)).accessToken);
      const url = placementUrl(high.campaign);
      expect((await request(app).get(url).set(headers)).status).toBe(403);
      expect(
        (
          await request(app)
            .put(url)
            .set(headers)
            .send({ sites: { mode: 'all' } })
        ).status,
      ).toBe(403);
      expect((await request(app).delete(url).set(headers)).status).toBe(403);
      expect((await request(app).get('/api/v1/admin/placements').set(headers)).status).toBe(403);
      expect(
        (
          await request(app)
            .get(`/api/v1/admin/sites/${one.site._id.toString()}/placements`)
            .set(headers)
        ).status,
      ).toBe(403);
    }
  });

  it('frees the share of a deleted draft or an ended campaign, and can remove its rules', async () => {
    const { owner, one, high, low } = await world();
    const s1 = one.site._id.toString();
    const put = (campaign: { _id: unknown }, percent: number) =>
      request(app)
        .put(placementUrl(campaign))
        .set(bearer(owner.token))
        .send({ sites: { mode: 'all' }, shares: [{ siteId: s1, percent }] });

    expect((await put(high.campaign, 70)).status).toBe(200);
    expect((await put(low.campaign, 40)).status).toBe(400);

    // The campaign is gone (a deleted draft): its 70% no longer counts.
    await CampaignModel.deleteOne({ _id: high.campaign._id });
    const card = await request(app)
      .get(`/api/v1/admin/sites/${s1}/placements`)
      .set(bearer(owner.token));
    expect(card.body.data).toMatchObject({ shares: [], freePercent: 100 });
    expect((await put(low.campaign, 40)).status).toBe(200);

    // Its leftover rules can still be removed.
    const removed = await request(app).delete(placementUrl(high.campaign)).set(bearer(owner.token));
    expect(removed.status).toBe(204);
    expect(await CampaignPlacementModel.exists({ campaignId: high.campaign._id })).toBeNull();
    expect(
      await AuditLogModel.exists({ action: 'placement.remove', targetId: high.campaign._id }),
    ).toBeTruthy();
    // Nothing left for a campaign that does not exist: 404.
    expect(
      (await request(app).delete(placementUrl(high.campaign)).set(bearer(owner.token))).status,
    ).toBe(404);

    // An ended campaign frees its share too.
    await CampaignModel.updateOne({ _id: low.campaign._id }, { $set: { status: 'stopped' } });
    const third = await createLiveCampaign({ bidPaise: 3_000 });
    expect((await put(third.campaign, 100)).status).toBe(200);
  });

  it('deleting a draft deletes its placement rules', async () => {
    const { owner, one } = await world();
    const advertiser = await createUser({ role: Role.Advertiser });
    const draft = await createCampaign(
      advertiser._id.toString(),
      { name: 'Draft', format: 'banner', pricingModel: 'cpm', bidPaise: 100_000 },
      ctx,
    );
    const saved = await request(app)
      .put(placementUrl({ _id: draft.id }))
      .set(bearer(owner.token))
      .send({ sites: { mode: 'all' }, shares: [{ siteId: one.site._id.toString(), percent: 10 }] });
    expect(saved.status).toBe(200);
    await deleteDraft(advertiser._id.toString(), draft.id, ctx);
    expect(await CampaignPlacementModel.exists({ campaignId: draft.id })).toBeNull();
  });
});

describe('placement rules in serving (plan 18)', () => {
  it('site rule and share helpers', () => {
    const campaign = (mode: 'all' | 'only' | 'except', ids: string[]) =>
      ({ rules: { mode, siteIds: new Set(ids), caps: new Map() } }) as never;
    const site = { id: 's1' } as never;
    expect(siteRuleAllows({ rules: null } as never, site)).toBe(true);
    expect(siteRuleAllows(campaign('only', ['s1']), site)).toBe(true);
    expect(siteRuleAllows(campaign('only', ['s2']), site)).toBe(false);
    expect(siteRuleAllows(campaign('except', ['s1']), site)).toBe(false);
    expect(siteRuleAllows(campaign('except', ['s2']), site)).toBe(true);

    const shares = [
      { campaignId: 'unitShare', unitId: 'u1', percent: 20 },
      { campaignId: 'otherUnit', unitId: 'u2', percent: 50 },
      { campaignId: 'siteA', unitId: null, percent: 10 },
      { campaignId: 'siteB', unitId: null, percent: 30 },
    ];
    expect(shareWinner(shares, 'u1', 0)).toBe('unitShare');
    expect(shareWinner(shares, 'u1', 19.99)).toBe('unitShare');
    expect(shareWinner(shares, 'u1', 20)).toBe('siteA');
    expect(shareWinner(shares, 'u1', 30)).toBe('siteB');
    expect(shareWinner(shares, 'u1', 60)).toBeNull();
    expect(shareWinner(shares, 'u3', 0)).toBe('siteA');
    expect(shareWinner(shares, 'u3', 39.9)).toBe('siteB');
    expect(shareWinner(shares, 'u3', 40)).toBeNull();
  });

  /** A seeded random (mulberry32), counting its calls. */
  function seeded(seed: number) {
    let state = seed;
    const fn = () => {
      fn.calls += 1;
      state = (state + 0x6d2b79f5) | 0;
      let t = Math.imul(state ^ (state >>> 15), 1 | state);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4_294_967_296;
    };
    fn.calls = 0;
    return fn;
  }

  async function pickOn(
    site: { _id: unknown },
    unit: { _id: unknown },
    random: () => number = Math.random,
    count = 1,
  ) {
    const snapshot = await refreshSnapshot();
    return pickAds(
      {
        snapshot,
        site: snapshot.sitesById.get(String(site._id))!,
        unit: snapshot.unitsById.get(String(unit._id))!,
        visitor: {
          location: {
            countryCode: null,
            stateCode: null,
            cityCode: null,
            pincode: null,
            lat: null,
            lng: null,
          },
          device: parseDevice(DESKTOP_UA),
          languages: [],
          interests: [],
        },
        person: 'person-1',
        slotWidth: null,
        now: new Date(),
        random,
        interestRule: true,
      },
      count,
    );
  }

  const rules = (campaign: { _id: Types.ObjectId }, rule: Record<string, unknown>) =>
    CampaignPlacementModel.create({ campaignId: campaign._id, ...rule });
  const firstId = (result: Awaited<ReturnType<typeof pickAds>>) =>
    result.picks[0]?.campaign.id ?? null;

  it('only and except narrow where a campaign shows', async () => {
    const { one, two, high, low } = await world();
    expect(firstId(await pickOn(one.site, one.unit))).toBe(high.campaign._id.toString());

    await rules(high.campaign, { sites: { mode: 'only', siteIds: [two.site._id] } });
    const onOne = await pickOn(one.site, one.unit);
    expect(firstId(onOne)).toBe(low.campaign._id.toString());
    expect(onOne.eligible).toBe(1);
    expect(firstId(await pickOn(two.site, two.unit))).toBe(high.campaign._id.toString());

    await CampaignPlacementModel.updateOne(
      { campaignId: high.campaign._id },
      { $set: { sites: { mode: 'except', siteIds: [two.site._id] } } },
    );
    expect(firstId(await pickOn(one.site, one.unit))).toBe(high.campaign._id.toString());
    expect(firstId(await pickOn(two.site, two.unit))).toBe(low.campaign._id.toString());
  });

  it('stops a campaign on a site once its daily cap is reached', async () => {
    const { one, two, high, low } = await world();
    await rules(high.campaign, { caps: [{ siteId: one.site._id, dailyImpressions: 100 }] });
    const key = `${high.campaign._id.toString()}|${one.site._id.toString()}`;
    fake.siteImpressions.set(key, 99);
    expect(firstId(await pickOn(one.site, one.unit))).toBe(high.campaign._id.toString());
    fake.siteImpressions.set(key, 100);
    const capped = await pickOn(one.site, one.unit);
    expect(firstId(capped)).toBe(low.campaign._id.toString());
    // The cap is per site: the other website still gets it, without reading any cap counter.
    const calls = fake.siteCountCalls;
    expect(firstId(await pickOn(two.site, two.unit))).toBe(high.campaign._id.toString());
    expect(fake.siteCountCalls).toBe(calls);
  });

  it('a fixed share puts a lower bid first for about its share of requests', async () => {
    const { one, second, high, low } = await world();
    await rules(low.campaign, { shares: [{ siteId: one.site._id, unitId: null, percent: 30 }] });
    const snapshot = await refreshSnapshot();
    const random = seeded(18);
    let lowFirst = 0;
    const runs = 1_000;
    for (let index = 0; index < runs; index++) {
      const result = await pickAds(
        {
          snapshot,
          site: snapshot.sitesById.get(one.site._id.toString())!,
          unit: snapshot.unitsById.get(
            index % 2 === 0 ? one.unit._id.toString() : second._id.toString(),
          )!,
          visitor: {
            location: {
              countryCode: null,
              stateCode: null,
              cityCode: null,
              pincode: null,
              lat: null,
              lng: null,
            },
            device: parseDevice(DESKTOP_UA),
            languages: [],
            interests: [],
          },
          person: `person-${String(index)}`,
          slotWidth: null,
          now: new Date(),
          random,
          interestRule: true,
        },
        1,
      );
      if (firstId(result) === low.campaign._id.toString()) lowFirst += 1;
    }
    expect(lowFirst / runs).toBeGreaterThan(0.25);
    expect(lowFirst / runs).toBeLessThan(0.35);

    // Native answers (several ads): the shared campaign comes first, the auction fills the rest.
    const always = await CampaignPlacementModel.updateOne(
      { campaignId: low.campaign._id },
      { $set: { shares: [{ siteId: one.site._id, unitId: one.unit._id, percent: 100 }] } },
    );
    expect(always.modifiedCount).toBe(1);
    const two = await pickOn(one.site, one.unit, Math.random, 2);
    expect(two.picks.map((pick) => pick.campaign.id)).toEqual([
      low.campaign._id.toString(),
      high.campaign._id.toString(),
    ]);
    // A unit share does not touch the site's other units.
    expect(firstId(await pickOn(one.site, second))).toBe(high.campaign._id.toString());
  });

  it('falls back to the auction when the shared campaign cannot show', async () => {
    const { one, high, low } = await world();
    await rules(low.campaign, { shares: [{ siteId: one.site._id, unitId: null, percent: 100 }] });
    const lowId = low.campaign._id.toString();
    const highId = high.campaign._id.toString();
    expect(firstId(await pickOn(one.site, one.unit))).toBe(lowId);

    fake.capped.add(lowId); // frequency cap
    expect(firstId(await pickOn(one.site, one.unit))).toBe(highId);
    fake.capped.clear();

    fake.noBudget.add(lowId); // budget
    expect(firstId(await pickOn(one.site, one.unit))).toBe(highId);
    fake.noBudget.clear();

    await CampaignPlacementModel.updateOne(
      { campaignId: low.campaign._id },
      { $set: { caps: [{ siteId: one.site._id, dailyImpressions: 5 }] } },
    );
    fake.siteImpressions.set(`${lowId}|${one.site._id.toString()}`, 5); // daily cap on the site
    expect(firstId(await pickOn(one.site, one.unit))).toBe(highId);
    fake.siteImpressions.clear();

    await CampaignModel.updateOne(
      { _id: low.campaign._id },
      { $set: { 'targeting.devices': ['mobile'] } },
    ); // targeting
    expect(firstId(await pickOn(one.site, one.unit))).toBe(highId);

    await CampaignModel.updateOne({ _id: low.campaign._id }, { $set: { status: 'paused' } });
    const snapshot = await refreshSnapshot();
    // A paused campaign's share is not in the snapshot: no draw at all.
    expect(snapshot.sitesById.get(one.site._id.toString())?.shares).toEqual([]);
  });

  it('sites without shares draw exactly as before', async () => {
    const { one, two, high, low } = await world();
    // Two ranked campaigns: one number each for the ranking, one for the ad.
    const plain = seeded(7);
    await pickOn(one.site, one.unit, plain);
    expect(plain.calls).toBe(3);

    // A share on another site changes nothing here.
    await rules(low.campaign, { shares: [{ siteId: two.site._id, unitId: null, percent: 50 }] });
    const still = seeded(7);
    const result = await pickOn(one.site, one.unit, still);
    expect(still.calls).toBe(3);
    expect(firstId(result)).toBe(high.campaign._id.toString());

    // The site with the share draws one number more.
    const shared = seeded(7);
    await pickOn(two.site, two.unit, shared);
    expect(shared.calls).toBe(4);
  });

  it('the snapshot holds the rules of serving campaigns', async () => {
    const { one, second, high, low } = await world();
    await rules(high.campaign, {
      sites: { mode: 'except', siteIds: [one.site._id] },
      caps: [{ siteId: one.site._id, dailyImpressions: 7 }],
    });
    await rules(low.campaign, {
      shares: [
        { siteId: one.site._id, unitId: null, percent: 10 },
        { siteId: one.site._id, unitId: second._id, percent: 15 },
      ],
      note: 'Only a note and shares',
    });
    const snapshot = await refreshSnapshot();
    const highSnap = snapshot.campaignsById.get(high.campaign._id.toString())!;
    expect(highSnap.rules?.mode).toBe('except');
    expect([...highSnap.rules!.siteIds]).toEqual([one.site._id.toString()]);
    expect(highSnap.rules?.caps.get(one.site._id.toString())).toBe(7);
    // Shares alone need no campaign rules.
    expect(snapshot.campaignsById.get(low.campaign._id.toString())?.rules).toBeNull();
    expect(snapshot.sitesById.get(one.site._id.toString())?.shares).toEqual([
      { campaignId: low.campaign._id.toString(), unitId: second._id.toString(), percent: 15 },
      { campaignId: low.campaign._id.toString(), unitId: null, percent: 10 },
    ]);
  });
});
