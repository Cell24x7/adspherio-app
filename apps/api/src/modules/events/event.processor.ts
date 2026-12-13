/**
 * Ad event processor (TRK-02, plan 07 G10, G13). For each event from the tag or a click redirect:
 * 1. check the token signature and age
 * 2. drop duplicates (one of each type per impression, Redis SET NX + the unique dedupeKey)
 * 3. run the fraud checks; invalid events are stored with a reason and never billed
 * 4. charge the billable ones (CPM viewable, CPC click, CPV video_view), capped at the daily and
 *    total budgets and the wallet (Lua script)
 * 5. store the raw events (IP and user agent hashed), update the expected rates, the frequency
 *    cap and the tag-health times
 * Billing batches (spend.service) later move the charges from wallets to publisher earnings.
 */
import { createHash } from 'node:crypto';

import {
  EventType,
  INTEREST_NONE,
  InvalidTrafficReason,
  MICROS_PER_PAISE,
  isInterestSlug,
} from '@adspherio/shared';
import type { Redis } from 'ioredis';
import { Types } from 'mongoose';

import type { EventsJobData } from '@/jobs/queues';
import { hashIp } from '@/lib/crypto';
import { lookupIp } from '@/lib/geoip';
import { logger } from '@/lib/logger';
import { getRedis } from '@/lib/redis';
import { onBudgetFinished, onDailyBudgetReached } from '@/modules/campaigns/campaign.jobs';
import { charge, countPerf } from '@/modules/serving/counters';
import { domainMatches, trafficBlock } from '@/modules/serving/eligibility';
import { getSnapshot, type ServingSnapshot } from '@/modules/serving/snapshot';
import { verifyAdToken, type AdTokenPayload } from '@/modules/serving/token';
import { AdUnitModel } from '@/modules/sites/adUnit.model';
import { SiteModel } from '@/modules/sites/site.model';
import { recordCapImpression } from '@/modules/targeting/frequencyCap';
import { parseDevice } from '@/modules/targeting/device';

import { EventModel } from './event.model';

const CLICK_TOKEN_MAX_AGE_MS = 60 * 60_000;
/** The longest any token lives (clicks, and VAST answers with their own lifetime `l`). */
const MAX_TOKEN_AGE_MS = 60 * 60_000;

/**
 * Age limit of a token for an event: an hour for clicks; else the token's own lifetime (VAST,
 * plan 14), at most an hour; else the fraud setting.
 */
export function tokenMaxAgeMs(
  type: EventType,
  payload: Pick<AdTokenPayload, 'l'> | undefined,
  defaultTtlSeconds: number,
): number {
  if (type === EventType.Click) return CLICK_TOKEN_MAX_AGE_MS;
  const own = payload?.l;
  if (typeof own === 'number' && Number.isFinite(own) && own > 0)
    return Math.min(own * 1_000, MAX_TOKEN_AGE_MS);
  return defaultTtlSeconds * 1_000;
}
const DEDUPE_TTL_SECONDS = 2 * 3_600;
const TAG_HEALTH_EVERY_SECONDS = 60;

/** Which event a pricing model pays for. */
export const BILLABLE: Record<'cpm' | 'cpc' | 'cpv', EventType> = {
  cpm: EventType.Viewable,
  cpc: EventType.Click,
  cpv: EventType.VideoView,
};

/** Charge of one billable event in micros. The CPM bid is per 1,000 impressions. */
export function chargeMicros(model: 'cpm' | 'cpc' | 'cpv', bidPaise: number): number {
  return model === 'cpm' ? (bidPaise * MICROS_PER_PAISE) / 1_000 : bidPaise * MICROS_PER_PAISE;
}

const keys = {
  seen: (impression: string, type: string) => `ev:${impression}:${type}`,
  repeatClick: (ipHash: string, campaign: string) => `rc:${ipHash}:${campaign}`,
  clicksPerHour: (ipHash: string, now: number) =>
    `cph:${ipHash}:${Math.floor(now / 3_600_000).toString()}`,
  tagHealth: (unit: string) => `th:${unit}`,
  invalidToken: () => 'srv:invalid_tokens',
};

export const uaHashOf = (userAgent: string) =>
  createHash('sha256').update(`ua:${userAgent}`).digest('base64url').slice(0, 22);

interface Context {
  snapshot: ServingSnapshot;
  redis: Redis;
  now: number;
  ip: string;
  ipHash: string;
  userAgent: string;
  job: EventsJobData;
}

/** Fraud reason for one event, or null. Order matters: the first reason found is kept. */
async function fraudReason(
  ctx: Context,
  payload: AdTokenPayload,
  type: EventType,
): Promise<InvalidTrafficReason | null> {
  const { snapshot, redis, job } = ctx;
  const block = trafficBlock(snapshot, {
    ip: ctx.ip,
    userAgent: ctx.userAgent,
    webdriver: job.webdriver,
    headless: job.headless,
  });
  if (block) return block;
  const site = snapshot.sitesById.get(payload.s);
  if (job.pageDomain && site && !domainMatches(job.pageDomain, site.domain))
    return InvalidTrafficReason.DomainMismatch;
  if (payload.o === 1 || snapshot.publisherIpHashes.get(payload.p)?.has(ctx.ipHash))
    return InvalidTrafficReason.PublisherSelfTraffic;
  if (type !== EventType.Click) return null;

  const renderedAt = await redis.get(keys.seen(payload.i, EventType.Rendered));
  if (!renderedAt) return InvalidTrafficReason.ClickWithoutImpression;
  if (ctx.now - Number(renderedAt) < snapshot.fraud.minClickDelayMs)
    return InvalidTrafficReason.ClickTooFast;
  const repeat = await redis.set(
    keys.repeatClick(ctx.ipHash, payload.c),
    '1',
    'EX',
    snapshot.fraud.repeatClickWindowMinutes * 60,
    'NX',
  );
  if (repeat === null) return InvalidTrafficReason.RepeatedClick;
  const hourKey = keys.clicksPerHour(ctx.ipHash, ctx.now);
  const [[, clicks]] = (await redis.multi().incr(hourKey).expire(hourKey, 3_700).exec()) as [
    [Error | null, number],
  ];
  if (clicks > snapshot.fraud.maxClicksPerIpPerHour) return InvalidTrafficReason.IpRateLimit;
  return null;
}

/** Updates the site's and unit's "last impression" at most once a minute per unit. */
async function touchTagHealth(ctx: Context, payload: AdTokenPayload): Promise<void> {
  const first = await ctx.redis.set(
    keys.tagHealth(payload.u),
    '1',
    'EX',
    TAG_HEALTH_EVERY_SECONDS,
    'NX',
  );
  if (first === null) return;
  const at = new Date(ctx.now);
  await Promise.all([
    AdUnitModel.updateOne({ _id: payload.u }, { $set: { lastImpressionAt: at } }),
    SiteModel.updateOne({ _id: payload.s }, { $set: { lastImpressionAt: at } }),
  ]);
}

/** A/B test fields from the token (plan 13 D7); none when missing or malformed. */
function experimentOf(payload: AdTokenPayload) {
  const epoch = payload.e;
  if (!payload.x || !Types.ObjectId.isValid(payload.x)) return {};
  if (epoch === undefined || !Number.isInteger(epoch) || epoch < 1) return {};
  return { experimentId: new Types.ObjectId(payload.x), experimentEpoch: epoch };
}

/** The page's interest from the token (plan 14 I10), when it is a known one; else none stored. */
function interestOf(payload: AdTokenPayload) {
  const interest = payload.n;
  return interest === INTEREST_NONE || isInterestSlug(interest) ? { interest } : {};
}

export interface ProcessResult {
  stored: number;
  billed: number;
  invalid: number;
  dropped: number;
}

/** Processes one queued batch of events. Safe to run twice: duplicates are dropped. */
export async function processEvents(
  job: EventsJobData,
  redis: Redis = getRedis(),
  now = Date.now(),
): Promise<ProcessResult> {
  const snapshot = await getSnapshot();
  const ctx: Context = {
    snapshot,
    redis,
    now,
    ip: job.ip,
    ipHash: hashIp(job.ip),
    userAgent: job.userAgent,
    job,
  };
  const result: ProcessResult = { stored: 0, billed: 0, invalid: 0, dropped: 0 };
  const rows: Record<string, unknown>[] = [];
  let location: Awaited<ReturnType<typeof lookupIp>> | undefined;
  const device = parseDevice(job.userAgent);
  const retentionMs = snapshot.business.rawEventRetentionDays * 86_400_000;

  for (const event of job.events) {
    const type = event.type as EventType;
    // The signature is checked first; a valid token's own lifetime (VAST) then sets its age limit.
    const signed = verifyAdToken(event.token, MAX_TOKEN_AGE_MS, now);
    const maxAge = tokenMaxAgeMs(type, signed.payload, snapshot.fraud.tokenTtlSeconds);
    const check = verifyAdToken(event.token, maxAge, now);
    if (!check.ok && !check.payload) {
      // Forged or broken: nothing in it can be trusted, so it is only counted.
      await redis.incr(keys.invalidToken());
      result.dropped += 1;
      continue;
    }
    const payload = check.ok ? check.payload : check.payload!;
    // House and test ads are never billed or stored (TAG-07, SRV-07).
    if (payload.k !== 'paid') {
      logger.debug({ kind: payload.k, type }, 'test or house ad event');
      result.dropped += 1;
      continue;
    }

    // One of each type per impression. The first rendered time is kept for the click check.
    const fresh = await redis.set(
      keys.seen(payload.i, type),
      type === EventType.Rendered ? String(now) : '1',
      'EX',
      DEDUPE_TTL_SECONDS,
      'NX',
    );
    if (fresh === null) {
      result.dropped += 1;
      continue;
    }

    const invalidReason: InvalidTrafficReason | null = check.ok
      ? await fraudReason(ctx, payload, type)
      : InvalidTrafficReason.ExpiredToken;

    const campaign = snapshot.campaignsById.get(payload.c);
    const billableType = BILLABLE[payload.m] === type;
    let costMicros = 0;
    if (billableType && !invalidReason) {
      // A campaign missing from the snapshot was paused, stopped or ran out of money after the
      // ad was served: the event is kept but not billed.
      if (campaign) {
        const charged = await charge(
          {
            campaignId: payload.c,
            advertiserId: payload.v,
            micros: chargeMicros(payload.m, payload.b),
            dailyBudgetPaise: campaign.dailyBudgetPaise,
            totalBudgetPaise: campaign.totalBudgetPaise,
          },
          new Date(now),
          redis,
        );
        costMicros = charged.chargedMicros;
        if (charged.daySpentMicros >= campaign.dailyBudgetPaise * MICROS_PER_PAISE)
          await onDailyBudgetReached(payload.c, new Date(now));
        if (charged.totalSpentMicros >= campaign.totalBudgetPaise * MICROS_PER_PAISE)
          await onBudgetFinished(payload.c, new Date(now));
      }
    }

    if (!invalidReason) {
      if (type === EventType.Rendered) {
        await countPerf(payload.c, 'impressions', redis);
        if (campaign?.frequencyCap)
          await recordCapImpression(payload.c, payload.q, campaign.frequencyCap, redis);
        await touchTagHealth(ctx, payload);
      } else if (type === EventType.Click) await countPerf(payload.c, 'clicks', redis);
      else if (type === EventType.VideoView) await countPerf(payload.c, 'views', redis);
    }

    location ??= await lookupIp(job.ip);
    const billable = costMicros > 0;
    rows.push({
      type,
      at: new Date(now),
      impressionId: payload.i,
      ...(billableType ? { dedupeKey: `${payload.i}:${type}` } : {}),
      advertiserId: new Types.ObjectId(payload.v),
      campaignId: new Types.ObjectId(payload.c),
      adId: new Types.ObjectId(payload.a),
      publisherId: new Types.ObjectId(payload.p),
      siteId: new Types.ObjectId(payload.s),
      adUnitId: new Types.ObjectId(payload.u),
      pricingModel: payload.m,
      billable,
      costMicros,
      ...(invalidReason ? { invalidReason } : {}),
      geo: {
        ...(location.countryCode ? { countryCode: location.countryCode } : {}),
        ...(location.stateCode ? { stateCode: location.stateCode } : {}),
        ...(location.cityCode ? { cityCode: location.cityCode } : {}),
        ...(location.pincode ? { pincode: location.pincode } : {}),
      },
      device: device.device,
      os: device.os,
      ipHash: ctx.ipHash,
      uaHash: uaHashOf(job.userAgent),
      ...(job.pageDomain ? { pageDomain: job.pageDomain } : {}),
      ...(type === EventType.Click && event.clickId ? { clickId: event.clickId } : {}),
      // A/B test (plan 13 D7): the experiment and epoch the ad was served in.
      ...experimentOf(payload),
      // Interest of the page (plan 14 I10), never of the visitor.
      ...interestOf(payload),
      expiresAt: new Date(now + retentionMs),
    });
    if (invalidReason) result.invalid += 1;
    if (billable) result.billed += 1;
  }

  if (rows.length > 0) {
    try {
      await EventModel.insertMany(rows, { ordered: false });
    } catch (error) {
      // A dedupeKey that already exists means this event was stored by an earlier run.
      if ((error as { code?: number }).code !== 11000) throw error;
    }
  }
  result.stored = rows.length;
  return result;
}
