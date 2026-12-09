/**
 * Report rollups (TRK-04, plan 09 R1–R4). Every minute the raw events between the watermark and
 * now − 30 s are added to `statsHourly` and `statsDaily` with `$merge`; per-unit request counters
 * are copied from Redis to `unitStatsDaily`. A reversal rebuilds the rows of the site it touched.
 */
import { istDayKey, startOfIstDay } from '@adspherio/shared';
import { trusted, type PipelineStage, type Types } from 'mongoose';

import { logger } from '@/lib/logger';
import { getRedis } from '@/lib/redis';
import { EventModel } from '@/modules/events/event.model';
import { counterKeys } from '@/modules/serving/counters';
import { getSettings } from '@/modules/settings/settings.service';

import { RollupStateModel } from './rollupState.model';
import { StatsDailyModel } from './statsDaily.model';
import { StatsHourlyModel } from './statsHourly.model';
import { UnitStatsDailyModel } from './unitStatsDaily.model';

const STATE_ID = 'events';
/** Events newer than this may still be being written. */
export const ROLLUP_MARGIN_MS = 30_000;
/** One run handles at most this much time, so a long outage catches up in steps. */
const MAX_WINDOW_MS = 6 * 3_600_000;
const LOCK_KEY = 'lock:stats-rollup';

export const METRICS = [
  'requests',
  'impressions',
  'viewableImpressions',
  'clicks',
  'videoStarts',
  'videoQ25',
  'videoQ50',
  'videoQ75',
  'videoCompletes',
  'videoViews',
  'invalidImpressions',
  'invalidClicks',
  'spendMicros',
  'publisherRevenueMicros',
] as const;

const valid = { $eq: [{ $type: '$invalidReason' }, 'missing'] };
const countIf = (type: string, isValid: boolean) => ({
  $sum: {
    $cond: [{ $and: [{ $eq: ['$type', type] }, isValid ? valid : { $not: [valid] }] }, 1, 0],
  },
});

/** `$group` measures shared by hourly and daily rows (R2). */
const measures = {
  advertiserId: { $first: '$advertiserId' },
  campaignId: { $first: '$campaignId' },
  publisherId: { $first: '$publisherId' },
  siteId: { $first: '$siteId' },
  requests: { $sum: 0 },
  impressions: countIf('rendered', true),
  viewableImpressions: countIf('viewable', true),
  clicks: countIf('click', true),
  videoStarts: countIf('video_start', true),
  videoQ25: countIf('video_q25', true),
  videoQ50: countIf('video_q50', true),
  videoQ75: countIf('video_q75', true),
  videoCompletes: countIf('video_complete', true),
  videoViews: countIf('video_view', true),
  invalidImpressions: countIf('rendered', false),
  invalidClicks: countIf('click', false),
  spendMicros: { $sum: { $cond: ['$billable', '$costMicros', 0] } },
};

/** Publisher revenue = spend × (1 − commission), with the publisher's own commission if set. */
const revenueStages = (defaultBps: number): PipelineStage[] => [
  {
    $lookup: {
      from: 'publisherProfiles',
      localField: 'publisherId',
      foreignField: 'userId',
      pipeline: [{ $project: { commissionBpsOverride: 1 } }],
      as: 'profile',
    },
  },
  {
    $set: {
      publisherRevenueMicros: {
        $floor: {
          $divide: [
            {
              $multiply: [
                '$spendMicros',
                {
                  $subtract: [
                    10_000,
                    { $ifNull: [{ $first: '$profile.commissionBpsOverride' }, defaultBps] },
                  ],
                },
              ],
            },
            10_000,
          ],
        },
      },
    },
  },
  { $unset: ['profile', '_id'] },
];

/** Adds to existing rows instead of replacing them. */
const mergeInto = (collection: string, on: string[]): PipelineStage => ({
  $merge: {
    into: collection,
    on,
    whenMatched: [
      {
        $set: {
          ...Object.fromEntries(
            METRICS.map((metric) => [metric, { $add: [`$${metric}`, `$$new.${metric}`] }]),
          ),
          updatedAt: '$$NOW',
        },
      },
    ],
    whenNotMatched: 'insert',
  },
});

const HOURLY_KEY = ['hour', 'adId', 'adUnitId', 'countryCode', 'stateCode', 'device'];
const DAILY_KEY = [
  'date',
  'adId',
  'adUnitId',
  'countryCode',
  'stateCode',
  'cityCode',
  'device',
  'os',
];

/** Aggregates the events matching `match` into both rollups. */
export async function rollUpEvents(match: Record<string, unknown>): Promise<void> {
  const business = await getSettings('business');
  const base: PipelineStage[] = [{ $match: { ...match, adId: { $exists: true } } }];
  const dims = {
    adId: '$adId',
    adUnitId: '$adUnitId',
    countryCode: { $ifNull: ['$geo.countryCode', 'ZZ'] },
    stateCode: { $ifNull: ['$geo.stateCode', ''] },
    device: { $ifNull: ['$device', 'other'] },
  };
  const flatten = (extra: Record<string, unknown>): PipelineStage => ({
    $set: {
      ...Object.fromEntries(Object.keys({ ...dims, ...extra }).map((key) => [key, `$_id.${key}`])),
      requests: 0,
      updatedAt: '$$NOW',
    },
  });
  const hourExtra = { hour: { $dateTrunc: { date: '$at', unit: 'hour' } } };
  await EventModel.aggregate([
    ...base,
    { $group: { _id: { ...dims, ...hourExtra }, ...measures } },
    flatten(hourExtra),
    ...revenueStages(business.commissionBps),
    mergeInto('statsHourly', HOURLY_KEY),
  ]);
  const dayExtra = {
    date: { $dateToString: { date: '$at', format: '%Y-%m-%d', timezone: 'Asia/Kolkata' } },
    cityCode: { $ifNull: ['$geo.cityCode', ''] },
    os: { $ifNull: ['$os', 'other'] },
  };
  await EventModel.aggregate([
    ...base,
    { $group: { _id: { ...dims, ...dayExtra }, ...measures } },
    flatten(dayExtra),
    ...revenueStages(business.commissionBps),
    mergeInto('statsDaily', DAILY_KEY),
  ]);
}

/** A simple Redis lock so the job and a rebuild never run at the same time. */
async function withLock<T>(work: () => Promise<T>, waitMs = 20_000): Promise<T | null> {
  const redis = getRedis();
  const token = String(Math.random());
  const until = Date.now() + waitMs;
  while ((await redis.set(LOCK_KEY, token, 'PX', 120_000, 'NX')) === null) {
    if (Date.now() > until) return null;
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
  try {
    return await work();
  } finally {
    if ((await redis.get(LOCK_KEY)) === token) await redis.del(LOCK_KEY);
  }
}

/** Where to start the first time: after what the demo seed or an old run already rolled up. */
async function initialWatermark(): Promise<Date> {
  const last = await StatsHourlyModel.findOne().sort({ updatedAt: -1 }).select('updatedAt').lean();
  return (last as { updatedAt?: Date } | null)?.updatedAt ?? new Date(0);
}

/** Copies today's and yesterday's per-unit counters from Redis (absolute values, R3). */
export async function copyUnitCounters(now = new Date()): Promise<number> {
  const redis = getRedis();
  const days = [istDayKey(now), istDayKey(new Date(now.getTime() - 86_400_000))];
  let rows = 0;
  for (const date of days) {
    const [requests, filled, house] = await Promise.all(
      (['request', 'filled', 'house'] as const).map((kind) =>
        redis.hgetall(counterKeys.unit(kind, date)),
      ),
    );
    const fields = new Set([
      ...Object.keys(requests ?? {}),
      ...Object.keys(filled ?? {}),
      ...Object.keys(house ?? {}),
    ]);
    if (fields.size === 0) continue;
    await UnitStatsDailyModel.bulkWrite(
      [...fields].map((field) => {
        const [adUnitId, siteId, publisherId] = field.split('|');
        return {
          updateOne: {
            filter: { date, adUnitId },
            update: {
              $set: {
                siteId,
                publisherId,
                requests: Number(requests?.[field] ?? 0),
                filled: Number(filled?.[field] ?? 0),
                house: Number(house?.[field] ?? 0),
              },
            },
            upsert: true,
          },
        };
      }),
      { ordered: false },
    );
    rows += fields.size;
  }
  return rows;
}

export interface RollupResult {
  from: Date;
  to: Date;
  events: number;
}

/** One run of the `stats.rollup` job. Returns null when another run holds the lock. */
export async function runRollup(now = new Date()): Promise<RollupResult | null> {
  return withLock(async () => {
    const state = await RollupStateModel.findById(STATE_ID).lean();
    const from = state?.watermark ?? (await initialWatermark());
    const to = new Date(Math.min(now.getTime() - ROLLUP_MARGIN_MS, from.getTime() + MAX_WINDOW_MS));
    let events = 0;
    if (to > from) {
      const match = { at: { $gt: from, $lte: to } };
      events = await EventModel.countDocuments({ at: trusted({ $gt: from, $lte: to }) });
      if (events > 0) await rollUpEvents(match);
      await RollupStateModel.updateOne(
        { _id: STATE_ID },
        { $set: { watermark: to, lastRunAt: now, lastEvents: events } },
        { upsert: true },
      );
    }
    await copyUnitCounters(now);
    if (events) logger.info({ events, from, to }, 'stats rolled up');
    return { from, to, events };
  });
}

/** When reports were last brought up to date (shown as "last updated"). */
export async function lastRollupAt(): Promise<Date | null> {
  const state = await RollupStateModel.findById(STATE_ID).lean();
  return state?.watermark ?? null;
}

/**
 * Rebuilds a site's rows for the IST days covering `from`–`to` from the raw events (R4), after a
 * reversal changed them. Only events up to the watermark: later ones are added by the job.
 */
export async function rebuildSiteStats(
  siteId: Types.ObjectId,
  from: Date,
  to: Date,
): Promise<void> {
  const done = await withLock(async () => {
    const state = await RollupStateModel.findById(STATE_ID).lean();
    if (!state) return true; // nothing rolled up yet: the job will include everything
    const start = startOfIstDay(from);
    const end = new Date(startOfIstDay(to).getTime() + 86_400_000);
    const dates: string[] = [];
    for (let day = start.getTime(); day < end.getTime(); day += 86_400_000)
      dates.push(istDayKey(new Date(day)));
    await StatsHourlyModel.deleteMany({ siteId, hour: trusted({ $gte: start, $lt: end }) });
    await StatsDailyModel.deleteMany({ siteId, date: trusted({ $in: dates }) });
    const upTo = new Date(Math.min(end.getTime(), state.watermark.getTime()));
    await rollUpEvents({ siteId, at: { $gte: start, $lte: upTo } });
    return true;
  });
  if (!done) logger.warn({ siteId: siteId.toString() }, 'stats rebuild skipped: rollup busy');
}
