/**
 * Live serving counters in Redis (SRV-04, plan 07 G6). Money in micros.
 * - `srv:day:<campaign>:<IST date>`: today's spend
 * - `srv:total:<campaign>`: total spend (starts from the campaign's billed spend)
 * - `srv:wallet:<advertiser>`: wallet left after unbilled charges (starts from MongoDB)
 * - `srv:perf:<campaign>`: impressions, clicks and views for the expected rates (SRV-02)
 * - `srv:siteimp:<site>:<IST date>`: hash, one field per campaign: its impressions on the site
 *   today, for the super admin's daily caps (plan 18)
 * `charge` is one Lua script, so concurrent processors can never spend more than a limit.
 */
import { MICROS_PER_PAISE, istDayKey, startOfIstDay } from '@adspherio/shared';
import type { Redis } from 'ioredis';
import { Types } from 'mongoose';

import { getRedis } from '@/lib/redis';
import { CampaignModel } from '@/modules/campaigns/campaign.model';
import { EventModel } from '@/modules/events/event.model';
import { availableOf } from '@/modules/wallet/ledger.service';
import { WalletModel } from '@/modules/wallet/wallet.model';

const DAY_TTL_SECONDS = 3 * 86_400;
const day = (now: Date) => istDayKey(now).replace(/-/g, '');

export const counterKeys = {
  day: (campaignId: string, now: Date) => `srv:day:${campaignId}:${day(now)}`,
  total: (campaignId: string) => `srv:total:${campaignId}`,
  wallet: (advertiserId: string) => `srv:wallet:${advertiserId}`,
  perf: (campaignId: string) => `srv:perf:${campaignId}`,
  siteImpressions: (siteId: string, now: Date) => `srv:siteimp:${siteId}:${day(now)}`,
  ipRequests: (ipHash: string, now: Date) =>
    `srv:ipreq:${ipHash}:${Math.floor(now.getTime() / 60_000).toString()}`,
  requests: (now: Date) => `srv:requests:${day(now)}`,
  filled: (now: Date) => `srv:filled:${day(now)}`,
  house: (now: Date) => `srv:house:${day(now)}`,
  /** Hash per IST day: VAST error code → pings (plan 14 V13). */
  vastErrors: (istDate: string) => `srv:vasterr:${istDate}`,
  /** Hash per app and IST day: `<platform>/<sdk version>` → requests (plan 15 R20). */
  sdkVersions: (siteId: string, istDate: string) => `sdkv:${siteId}:${istDate}`,
  /** App ad requests of one install (its person key) in a minute (plan 15 F3). */
  installRequests: (person: string, now: Date) =>
    `srv:instreq:${person}:${Math.floor(now.getTime() / 60_000).toString()}`,
  /** HyperLogLog of the installs seen from one IP in an hour (plan 15 F3, install churn). */
  ipInstalls: (ipHash: string, now: Date) =>
    `ipinst:${ipHash}:${Math.floor(now.getTime() / 3_600_000).toString()}`,
  /** Hash per IST day: `<unit>|<site>|<publisher>` → count (plan 09 R3). */
  unit: (kind: 'request' | 'filled' | 'house', istDate: string) => `srv:unit:${kind}:${istDate}`,
};

/** Counts a request, paid fill or house ad for one unit (fill rate, plan 09 R3). */
export async function countUnitServe(
  kind: 'request' | 'filled' | 'house',
  unit: { unitId: string; siteId: string; publisherId: string },
  now: Date,
  redis: Redis = getRedis(),
): Promise<void> {
  const key = counterKeys.unit(kind, istDayKey(now));
  await redis
    .multi()
    .hincrby(key, `${unit.unitId}|${unit.siteId}|${unit.publisherId}`, 1)
    .expire(key, 4 * 86_400)
    .exec();
}

/** Loads the wallet counter from MongoDB when it is missing. */
export async function ensureWalletCounter(
  advertiserId: string,
  redis: Redis = getRedis(),
): Promise<void> {
  const key = counterKeys.wallet(advertiserId);
  if ((await redis.exists(key)) === 1) return;
  const wallet = await WalletModel.findOne({
    advertiserId: new Types.ObjectId(advertiserId),
  }).lean();
  const available = wallet ? availableOf(wallet) : 0;
  await redis.set(key, Math.max(0, available) * MICROS_PER_PAISE, 'NX');
}

/** Loads the total-spend counter from the campaign's billed spend when it is missing. */
export async function ensureTotalCounter(
  campaignId: string,
  redis: Redis = getRedis(),
): Promise<void> {
  const key = counterKeys.total(campaignId);
  if ((await redis.exists(key)) === 1) return;
  const campaign = await CampaignModel.findById(campaignId).select('spentPaise').lean();
  await redis.set(key, (campaign?.spentPaise ?? 0) * MICROS_PER_PAISE, 'NX');
}

/**
 * Loads today's spend counter from the stored events when it is missing (start of the day, or
 * Redis was lost), so a lost counter can never let a campaign spend its daily budget twice.
 */
export async function ensureDayCounter(
  campaignId: string,
  now: Date,
  redis: Redis = getRedis(),
): Promise<void> {
  const key = counterKeys.day(campaignId, now);
  if ((await redis.exists(key)) === 1) return;
  const [row] = await EventModel.aggregate<{ micros: number }>([
    {
      $match: {
        campaignId: new Types.ObjectId(campaignId),
        billable: true,
        at: { $gte: startOfIstDay(now), $lte: now },
      },
    },
    { $group: { _id: null, micros: { $sum: '$costMicros' } } },
  ]);
  await redis.set(key, row?.micros ?? 0, 'EX', DAY_TTL_SECONDS, 'NX');
}

/** Sets the wallet counter after a billing batch: balance minus charges not billed yet. */
export async function resetWalletCounter(
  advertiserId: string,
  availablePaise: number,
  unbilledMicros: number,
  redis: Redis = getRedis(),
): Promise<void> {
  await redis.set(
    counterKeys.wallet(advertiserId),
    Math.max(0, availablePaise * MICROS_PER_PAISE - unbilledMicros),
  );
}

export interface BudgetState {
  daySpentMicros: number;
  totalSpentMicros: number;
  walletMicros: number | null;
}

/** Spend and wallet counters of many campaigns in one round trip. */
export async function budgetStates(
  items: { campaignId: string; advertiserId: string }[],
  now: Date,
  redis: Redis = getRedis(),
): Promise<Map<string, BudgetState>> {
  const result = new Map<string, BudgetState>();
  if (items.length === 0) return result;
  const keys = items.flatMap((item) => [
    counterKeys.day(item.campaignId, now),
    counterKeys.total(item.campaignId),
    counterKeys.wallet(item.advertiserId),
  ]);
  const values = await redis.mget(keys);
  items.forEach((item, index) => {
    const [d, t, w] = values.slice(index * 3, index * 3 + 3);
    result.set(item.campaignId, {
      daySpentMicros: Number(d ?? 0),
      totalSpentMicros: Number(t ?? 0),
      walletMicros: w === null || w === undefined ? null : Number(w),
    });
  });
  return result;
}

const CHARGE_SCRIPT = `
local day = tonumber(redis.call('GET', KEYS[1]) or '0')
local total = tonumber(redis.call('GET', KEYS[2]) or '0')
local wallet = tonumber(redis.call('GET', KEYS[3]) or '0')
local want = tonumber(ARGV[1])
local allowed = math.min(want, tonumber(ARGV[2]) - day, tonumber(ARGV[3]) - total, wallet)
if allowed < 0 then allowed = 0 end
allowed = math.floor(allowed)
if allowed > 0 then
  redis.call('INCRBY', KEYS[1], allowed)
  redis.call('EXPIRE', KEYS[1], tonumber(ARGV[4]))
  redis.call('INCRBY', KEYS[2], allowed)
  redis.call('DECRBY', KEYS[3], allowed)
end
return {allowed, day + allowed, total + allowed, wallet - allowed}
`;

export interface ChargeResult {
  chargedMicros: number;
  daySpentMicros: number;
  totalSpentMicros: number;
  walletMicros: number;
}

/**
 * Charges up to `micros`, never more than what is left of the daily budget, the total budget or
 * the wallet (G6). Returns what was charged (0 = over-delivery, not billed).
 */
export async function charge(
  input: {
    campaignId: string;
    advertiserId: string;
    micros: number;
    dailyBudgetPaise: number;
    totalBudgetPaise: number;
  },
  now: Date,
  redis: Redis = getRedis(),
): Promise<ChargeResult> {
  await Promise.all([
    ensureWalletCounter(input.advertiserId, redis),
    ensureTotalCounter(input.campaignId, redis),
    ensureDayCounter(input.campaignId, now, redis),
  ]);
  const reply = (await redis.eval(
    CHARGE_SCRIPT,
    3,
    counterKeys.day(input.campaignId, now),
    counterKeys.total(input.campaignId),
    counterKeys.wallet(input.advertiserId),
    input.micros,
    input.dailyBudgetPaise * MICROS_PER_PAISE,
    input.totalBudgetPaise * MICROS_PER_PAISE,
    DAY_TTL_SECONDS,
  )) as number[];
  const [chargedMicros = 0, daySpentMicros = 0, totalSpentMicros = 0, walletMicros = 0] = reply;
  return { chargedMicros, daySpentMicros, totalSpentMicros, walletMicros };
}

/** Counts an impression, click or view for the campaign's expected rates. */
export async function countPerf(
  campaignId: string,
  field: 'impressions' | 'clicks' | 'views',
  redis: Redis = getRedis(),
): Promise<void> {
  await redis.hincrby(counterKeys.perf(campaignId), field, 1);
}

/** Kept two days: only today's count is read, yesterday's lets a late batch finish. */
const SITE_IMPRESSIONS_TTL_SECONDS = 2 * 86_400;

/** Counts one impression of a campaign on a site today (IST), for the daily caps (plan 18). */
export async function countSiteImpression(
  campaignId: string,
  siteId: string,
  now: Date,
  redis: Redis = getRedis(),
): Promise<void> {
  const key = counterKeys.siteImpressions(siteId, now);
  await redis.multi().hincrby(key, campaignId, 1).expire(key, SITE_IMPRESSIONS_TTL_SECONDS).exec();
}

/** Today's impressions (IST) of each campaign on one site, in one round trip. */
export async function siteImpressionCounts(
  campaignIds: string[],
  siteId: string,
  now: Date,
  redis: Redis = getRedis(),
): Promise<Map<string, number>> {
  const map = new Map<string, number>();
  if (campaignIds.length === 0) return map;
  const values = await redis.hmget(counterKeys.siteImpressions(siteId, now), ...campaignIds);
  campaignIds.forEach((id, index) => map.set(id, Number(values[index] ?? 0)));
  return map;
}

/** Today's impressions (IST) of one campaign on each of the sites, in one round trip. */
export async function campaignSiteImpressions(
  campaignId: string,
  siteIds: string[],
  now: Date,
  redis: Redis = getRedis(),
): Promise<Map<string, number>> {
  const map = new Map<string, number>();
  if (siteIds.length === 0) return map;
  const pipeline = redis.pipeline();
  for (const id of siteIds) pipeline.hget(counterKeys.siteImpressions(id, now), campaignId);
  const results = (await pipeline.exec()) ?? [];
  siteIds.forEach((id, index) => {
    const [error, value] = results[index] ?? [null, null];
    if (error) throw error;
    map.set(id, Number(value ?? 0));
  });
  return map;
}

export async function perfOf(
  campaignIds: string[],
  redis: Redis = getRedis(),
): Promise<Map<string, { impressions: number; clicks: number; views: number }>> {
  const map = new Map<string, { impressions: number; clicks: number; views: number }>();
  if (campaignIds.length === 0) return map;
  const pipeline = redis.pipeline();
  for (const id of campaignIds) pipeline.hgetall(counterKeys.perf(id));
  const replies = (await pipeline.exec()) ?? [];
  campaignIds.forEach((id, index) => {
    const value = (replies[index]?.[1] ?? {}) as Record<string, string>;
    map.set(id, {
      impressions: Number(value.impressions ?? 0),
      clicks: Number(value.clicks ?? 0),
      views: Number(value.views ?? 0),
    });
  });
  return map;
}

const SDK_VERSION_TTL_SECONDS = 8 * 86_400;

/** Counts one SDK call by platform and version for an app (plan 15 R20). */
export async function countSdkVersion(
  siteId: string,
  platform: string,
  version: string,
  now: Date,
  redis: Redis = getRedis(),
): Promise<void> {
  const key = counterKeys.sdkVersions(siteId, istDayKey(now));
  await redis
    .multi()
    .hincrby(key, `${platform}/${version}`.slice(0, 48), 1)
    .expire(key, SDK_VERSION_TTL_SECONDS)
    .exec();
}

/** SDK calls by `<platform>/<version>` of an app on each of the last `days` IST days. */
export async function sdkVersionCounts(
  siteId: string,
  now: Date,
  days = 7,
  redis: Redis = getRedis(),
): Promise<{ date: string; counts: Record<string, string> }[]> {
  const dates = Array.from({ length: days }, (_, index) =>
    istDayKey(new Date(now.getTime() - index * 86_400_000)),
  );
  const pipeline = redis.multi();
  for (const date of dates) pipeline.hgetall(counterKeys.sdkVersions(siteId, date));
  const replies = (await pipeline.exec()) ?? [];
  return dates.map((date, index) => ({
    date,
    counts: (replies[index]?.[1] as Record<string, string> | null) ?? {},
  }));
}

/** Counts one ad request of an app install (its person key) this minute; returns the count. */
export async function countInstallRequest(
  person: string,
  now: Date,
  redis: Redis = getRedis(),
): Promise<number> {
  const key = counterKeys.installRequests(person, now);
  const replies = (await redis.multi().incr(key).expire(key, 120).exec()) ?? [];
  return Number(replies[0]?.[1] ?? 0);
}

/** Adds an install to the IP's hourly set and returns how many installs the IP had (F3). */
export async function countIpInstall(
  ipHash: string,
  person: string,
  now: Date,
  redis: Redis = getRedis(),
): Promise<number> {
  const key = counterKeys.ipInstalls(ipHash, now);
  const replies =
    (await redis.multi().pfadd(key, person).expire(key, 3_700).pfcount(key).exec()) ?? [];
  return Number(replies[2]?.[1] ?? 0);
}

/** Counts one ad request from an IP in the current minute; returns the count. */
export async function countIpRequest(
  ipHash: string,
  now: Date,
  redis: Redis = getRedis(),
): Promise<number> {
  const key = counterKeys.ipRequests(ipHash, now);
  const replies = (await redis.multi().incr(key).expire(key, 120).exec()) ?? [];
  return Number(replies[0]?.[1] ?? 0);
}

export async function countServe(
  kind: 'request' | 'filled' | 'house',
  now: Date,
  redis: Redis = getRedis(),
): Promise<void> {
  const key =
    kind === 'request'
      ? counterKeys.requests(now)
      : kind === 'filled'
        ? counterKeys.filled(now)
        : counterKeys.house(now);
  await redis
    .multi()
    .incr(key)
    .expire(key, 400 * 86_400)
    .exec();
}

/** Live delivery of one campaign (M6 campaign page): spend counters and performance. */
export async function campaignDelivery(
  campaignId: string,
  billedPaise: number,
  now: Date,
  redis: Redis = getRedis(),
): Promise<{
  todaySpentPaise: number;
  totalSpentPaise: number;
  impressions: number;
  clicks: number;
  views: number;
}> {
  const [day, total] = await redis.mget(
    counterKeys.day(campaignId, now),
    counterKeys.total(campaignId),
  );
  const perf = (await perfOf([campaignId], redis)).get(campaignId) ?? {
    impressions: 0,
    clicks: 0,
    views: 0,
  };
  return {
    todaySpentPaise: Math.floor(Number(day ?? 0) / MICROS_PER_PAISE),
    // The Redis total starts from the billed spend; it is missing until the first charge.
    totalSpentPaise:
      total === null
        ? billedPaise
        : Math.max(billedPaise, Math.floor(Number(total) / MICROS_PER_PAISE)),
    ...perf,
  };
}

/**
 * IAB VAST error codes (VAST 4.2 section 2.3.6). A ping with another value (or the `[ERRORCODE]`
 * macro the player did not fill in) is counted as `other`.
 */
export const VAST_ERROR_CODES: ReadonlySet<string> = new Set([
  '100',
  '101',
  '102',
  '200',
  '201',
  '202',
  '203',
  '204',
  '205',
  '206',
  '300',
  '301',
  '302',
  '303',
  '400',
  '401',
  '402',
  '403',
  '405',
  '406',
  '407',
  '408',
  '409',
  '410',
  '500',
  '501',
  '502',
  '503',
  '600',
  '601',
  '602',
  '603',
  '604',
  '900',
  '901',
]);

/** The counted form of an error code from a player. */
export const vastErrorCode = (code: unknown): string =>
  typeof code === 'string' && VAST_ERROR_CODES.has(code) ? code : 'other';

/** Counts one VAST error ping in today's hash (kept 35 days). */
export async function countVastError(
  code: string,
  now: Date,
  redis: Redis = getRedis(),
): Promise<void> {
  const key = counterKeys.vastErrors(istDayKey(now));
  await redis
    .multi()
    .hincrby(key, code, 1)
    .expire(key, 35 * 86_400)
    .exec();
}

/** The most frequent VAST error codes of the last `days` IST days (today included). */
export async function topVastErrors(
  days: number,
  now: Date,
  limit = 5,
  redis: Redis = getRedis(),
): Promise<{ code: string; count: number }[]> {
  const totals = new Map<string, number>();
  for (let back = 0; back < days; back++) {
    const day = istDayKey(new Date(now.getTime() - back * 86_400_000));
    const hash = await redis.hgetall(counterKeys.vastErrors(day));
    for (const [code, count] of Object.entries(hash))
      totals.set(code, (totals.get(code) ?? 0) + Number(count));
  }
  return [...totals.entries()]
    .map(([code, count]) => ({ code, count }))
    .sort((a, b) => b.count - a.count || a.code.localeCompare(b.code))
    .slice(0, limit);
}
