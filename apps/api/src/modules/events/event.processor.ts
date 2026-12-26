/**
 * Ad event processor (TRK-02, plan 07 G10, G13). For each event from the tag or a click redirect:
 * 1. check the token signature and age
 * 2. drop duplicates (one of each type per impression, Redis SET NX + the unique dedupeKey)
 * 3. run the fraud checks; invalid events are stored with a reason and never billed. A viewable
 *    or video view needs its impression (`rendered`) first and some time since serving; one sent
 *    from another IP than the ad was served to is stored but never billed (plan 14 review M3)
 * 4. charge the billable ones (CPM viewable, CPC click, CPV video_view), capped at the daily and
 *    total budgets and the wallet (Lua script)
 * 5. store the raw events (IP and user agent hashed), update the expected rates, the frequency
 *    cap and the tag-health times
 * Billing batches (spend.service) later move the charges from wallets to publisher earnings.
 */
import { createHash } from 'node:crypto';

import {
  APP_RULES,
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
import { charge, countPerf, countSiteImpression } from '@/modules/serving/counters';
import { domainMatches, trafficBlock } from '@/modules/serving/eligibility';
import { getSnapshot, type ServingSnapshot } from '@/modules/serving/snapshot';
import { pincodePlace } from '@/modules/geo/nearestPincode';
import {
  isAppToken,
  isInstreamToken,
  isInterstitialToken,
  verifyAdToken,
  type AdTokenPayload,
} from '@/modules/serving/token';
import { INSTREAM_VIEWABLE_MS } from '@/modules/serving/vast';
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
/** Prefix of the rendered dedupe value when the impression was stored invalid (review H1). */
const INVALID_RENDERED = 'x:';

/** The reason a stored-invalid impression carries to its views and clicks, or null. */
const inheritedReason = (rendered: string): InvalidTrafficReason | null =>
  rendered.startsWith(INVALID_RENDERED)
    ? (rendered.slice(INVALID_RENDERED.length) as InvalidTrafficReason)
    : null;
const TAG_HEALTH_EVERY_SECONDS = 60;

/** Events that count as a view: they need their impression first (plan 14 review M3). */
const VIEW_TYPES: ReadonlySet<EventType> = new Set([EventType.Viewable, EventType.VideoView]);

/** Batches are handled impression first, so a view in the same batch finds it. */
const impressionFirst = (type: string) => (type === EventType.Rendered ? 0 : 1);

/** Viewable rule of the tag's formats (decide.ts `VIEWABLE_MS`): the earliest a viewable can be. */
const TAG_VIEWABLE_MS = { banner: 1_000, native: 1_000, video: 2_000 } as const;
/** The tag sends a video view up to 0.25 s before the view time (render.ts). */
const TAG_VIEW_EARLY_MS = 250;

/**
 * The least time between serving (the token's `t`) and a viewable or video view (review M3):
 * - in-stream (VAST): 2 s for viewable (impression + 2 s of play, V11) and the view time for a
 *   video view (`cpvViewSeconds`, or the video's length when it is shorter: its view is counted
 *   at `complete`)
 * - the tag's formats: the viewable rule (1 s for banners and native, 2 s for outstream video),
 *   and the view time less the 0.25 s the tag allows
 */
export function minViewDelayMs(
  payload: Pick<AdTokenPayload, 'f' | 'z'>,
  type: EventType,
  cpvViewSeconds: number,
  videoDurationMs: number | null,
): number {
  const instream = isInstreamToken(payload);
  if (type === EventType.Viewable)
    return instream ? INSTREAM_VIEWABLE_MS : (TAG_VIEWABLE_MS[payload.f] ?? TAG_VIEWABLE_MS.banner);
  let viewMs = cpvViewSeconds * 1_000;
  if (videoDurationMs !== null && videoDurationMs > 0) viewMs = Math.min(viewMs, videoDurationMs);
  return Math.max(0, instream ? viewMs : viewMs - TAG_VIEW_EARLY_MS);
}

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
  /** Clicks of one app install in an hour (plan 15 F3). */
  clicksPerInstall: (person: string, now: number) =>
    `cpi:${person}:${Math.floor(now / 3_600_000).toString()}`,
  /** The last interstitial of an app for a person (plan 15 R13). */
  interstitial: (siteId: string, person: string) => `isr:${siteId}:${person}`,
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

/**
 * True when the event's token belongs to an app (plan 15 R15): marked in the token since M13, or
 * its site is an app.
 */
const appTokenOf = (snapshot: ServingSnapshot, payload: AdTokenPayload) =>
  isAppToken(payload) || snapshot.sitesById.get(payload.s)?.kind === 'app';

/**
 * App rules (plan 15 R15, F2, F4): an app's token from the web tag's endpoints (clicks excepted:
 * they arrive from the browser through `/click`), a web token from the SDK's, another bundle or
 * another install than the ad was served to; then the emulator and rooted-device rules.
 */
function appReason(
  ctx: Context,
  payload: AdTokenPayload,
  type: EventType,
): InvalidTrafficReason | null {
  const { snapshot, job } = ctx;
  const fromSdk = job.channel === 'app';
  const appToken = appTokenOf(snapshot, payload);
  if (!appToken) return fromSdk ? InvalidTrafficReason.AppMismatch : null;
  if (!fromSdk) return type === EventType.Click ? null : InvalidTrafficReason.AppMismatch;
  const site = snapshot.sitesById.get(payload.s);
  if (site?.app && job.appBundle !== site.app.bundleId) return InvalidTrafficReason.AppMismatch;
  if (job.installKey !== payload.q) return InvalidTrafficReason.AppMismatch;
  if (job.emulator && snapshot.fraud.blockEmulators) return InvalidTrafficReason.Emulator;
  if (job.rooted && snapshot.fraud.blockRootedDevices) return InvalidTrafficReason.RootedDevice;
  return null;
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
  const app = appReason(ctx, payload, type);
  if (app) return app;
  const appToken = appTokenOf(snapshot, payload);
  const site = snapshot.sitesById.get(payload.s);
  // Apps have no page: the domain check is the bundle check above.
  if (!appToken && job.pageDomain && site && !domainMatches(job.pageDomain, site.domain))
    return InvalidTrafficReason.DomainMismatch;
  if (payload.o === 1 || snapshot.publisherIpHashes.get(payload.p)?.has(ctx.ipHash))
    return InvalidTrafficReason.PublisherSelfTraffic;
  if (VIEW_TYPES.has(type)) {
    // No view without its impression, and none sooner than it can happen (review M3).
    const rendered = await redis.get(keys.seen(payload.i, EventType.Rendered));
    if (!rendered) return InvalidTrafficReason.ViewWithoutImpression;
    // An invalid impression is never billed through its views (review H1).
    const inherited = inheritedReason(rendered);
    if (inherited) return inherited;
    const campaign = snapshot.campaignsById.get(payload.c);
    const durationMs = campaign?.ads.find((ad) => ad.id === payload.a)?.video?.durationMs ?? null;
    // When the API received it, not when it is processed: a queue backlog must not help.
    const sentAt = Math.min(job.receivedAt, ctx.now);
    if (
      sentAt - payload.t <
      minViewDelayMs(payload, type, snapshot.business.cpvViewSeconds, durationMs)
    )
      return InvalidTrafficReason.EventTooFast;
    return null;
  }
  // An interstitial shown sooner after the last one than the unit allows (plan 15 R13).
  if (type === EventType.Rendered && appToken && isInterstitialToken(payload)) {
    const interval =
      snapshot.unitsById.get(payload.u)?.interstitial?.minIntervalSeconds ??
      APP_RULES.interstitialMinIntervalSeconds;
    const first = await redis.set(
      keys.interstitial(payload.s, payload.q),
      String(ctx.now),
      'EX',
      interval,
      'NX',
    );
    if (first === null) return InvalidTrafficReason.InterstitialTooOften;
  }
  if (type !== EventType.Click) return null;

  const renderedAt = await redis.get(keys.seen(payload.i, EventType.Rendered));
  if (!renderedAt) return InvalidTrafficReason.ClickWithoutImpression;
  const inherited = inheritedReason(renderedAt);
  if (inherited) return inherited;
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
  // Clicks per app install (plan 15 F3), on the token's person key.
  if (appToken) {
    const installKey = keys.clicksPerInstall(payload.q, ctx.now);
    const [[, installClicks]] = (await redis
      .multi()
      .incr(installKey)
      .expire(installKey, 3_700)
      .exec()) as [[Error | null, number]];
    if (installClicks > snapshot.fraud.maxClicksPerInstallPerHour)
      return InvalidTrafficReason.InstallRateLimit;
  }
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
  /** Events sent from another IP than the ad was served to: stored, never billed (review M3). */
  ipMismatch: number;
  /**
   * Views whose impression is not stored yet, to process again a few seconds later (another job
   * may hold the impression), or null. Their second time they are processed whatever happens.
   */
  later: EventsJobData | null;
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
  const result: ProcessResult = {
    stored: 0,
    billed: 0,
    invalid: 0,
    dropped: 0,
    ipMismatch: 0,
    later: null,
  };
  const later: EventsJobData['events'] = [];
  const rows: Record<string, unknown>[] = [];
  let location: Awaited<ReturnType<typeof lookupIp>> | undefined;
  const device = parseDevice(job.userAgent);
  const retentionMs = snapshot.business.rawEventRetentionDays * 86_400_000;

  // Stable: the tag's order is kept otherwise.
  const events = [...job.events].sort((a, b) => impressionFirst(a.type) - impressionFirst(b.type));
  for (const event of events) {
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

    // A view before its impression: the impression may be in a job running at the same time, so
    // the view waits once (its dedupe key is not taken yet) before it counts as invalid (M3).
    if (
      check.ok &&
      VIEW_TYPES.has(type) &&
      !job.waitedForImpression &&
      !(await redis.exists(keys.seen(payload.i, EventType.Rendered)))
    ) {
      later.push(event);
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
    // Views and clicks only check that the impression was seen: an invalid one carries its
    // reason in the dedupe value so they are stored invalid too (review H1).
    if (type === EventType.Rendered && invalidReason)
      await redis.set(keys.seen(payload.i, type), `${INVALID_RENDERED}${invalidReason}`, 'KEEPTTL');

    // The token holds the first 12 characters of the IP hash it was served to. Another IP is
    // not proof of fraud (phones change networks, browsers switch between IPv6 and IPv4), so the
    // event is kept as valid but flagged and never billed (review M3). App events whose install
    // matched (plan 15 R15, checked above) are billed while `billAppIpMismatch` is on (R16).
    const ipMismatch = !invalidReason && payload.h !== ctx.ipHash.slice(0, 12);
    if (ipMismatch) result.ipMismatch += 1;
    const installMatched =
      job.channel === 'app' && Boolean(job.installKey) && job.installKey === payload.q;
    const mismatchBlocksBilling =
      ipMismatch && !(installMatched && snapshot.fraud.billAppIpMismatch);

    const campaign = snapshot.campaignsById.get(payload.c);
    const billableType = BILLABLE[payload.m] === type;
    let costMicros = 0;
    if (billableType && !invalidReason && !mismatchBlocksBilling) {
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
        // Daily cap per site (plan 18), counted for every campaign so the admin sees today's
        // number as soon as a cap is set.
        await countSiteImpression(payload.c, payload.s, new Date(now), redis);
        if (campaign?.frequencyCap)
          await recordCapImpression(payload.c, payload.q, campaign.frequencyCap, redis);
        await touchTagHealth(ctx, payload);
      } else if (type === EventType.Click) await countPerf(payload.c, 'clicks', redis);
      else if (type === EventType.VideoView) await countPerf(payload.c, 'views', redis);
    }

    location ??= await lookupIp(job.ip);
    // The pincode of the device location the ad was served for (plan 15 R9): stored as
    // `geoSource: 'device'`, never the point.
    const devicePlace = payload.g ? await pincodePlace(payload.g) : null;
    const geo = devicePlace
      ? {
          countryCode: 'IN',
          stateCode: devicePlace.stateCode,
          ...(devicePlace.cityCode ? { cityCode: devicePlace.cityCode } : {}),
          pincode: devicePlace.pincode,
        }
      : {
          ...(location.countryCode ? { countryCode: location.countryCode } : {}),
          ...(location.stateCode ? { stateCode: location.stateCode } : {}),
          ...(location.cityCode ? { cityCode: location.cityCode } : {}),
          ...(location.pincode ? { pincode: location.pincode } : {}),
        };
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
      ...(ipMismatch ? { ipMismatch: true } : {}),
      geo,
      ...(devicePlace ? { geoSource: 'device' } : {}),
      ...(job.channel === 'app' && job.rooted ? { rooted: true } : {}),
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
  if (later.length > 0) result.later = { ...job, events: later, waitedForImpression: true };
  return result;
}
