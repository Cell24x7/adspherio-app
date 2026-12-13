/**
 * Video funnel (RPX-05, plan 12 C16). Reads the daily rollup (never raw events), with the same
 * scope and filters as the reports: advertisers see their own ads, publishers their own sites,
 * admins everything.
 */
import {
  MAX_REPORT_DAYS,
  REPORT_GROUPS_FOR,
  UnitType,
  VideoPlacement,
  type ReportGroupBy,
  type VideoFunnel,
  type VideoFunnelResult,
  type videoFunnelQuerySchema,
} from '@adspherio/shared';
import { Types, trusted, type Model, type PipelineStage } from 'mongoose';
import type { z } from 'zod';

import { badRequest } from '@/lib/errors';
import { AdModel } from '@/modules/ads/ad.model';
import { AdUnitModel } from '@/modules/sites/adUnit.model';
import { StatsDailyModel } from '@/modules/stats/statsDaily.model';

import { daysBetween, labelsFor, matchFor, type ReportScope } from './reports.service';

export type VideoFunnelQueryInput = z.output<typeof videoFunnelQuerySchema>;

/** Most rows a grouped funnel returns. */
export const MAX_FUNNEL_ROWS = 200;

const FUNNEL_FIELDS = [
  'videoStarts',
  'videoQ25',
  'videoQ50',
  'videoQ75',
  'videoCompletes',
  'videoViews',
  'videoSkips',
  'videoMutes',
  'videoUnmutes',
] as const;
type FunnelSums = Record<(typeof FUNNEL_FIELDS)[number], number>;

const emptySums = () => Object.fromEntries(FUNNEL_FIELDS.map((f) => [f, 0])) as FunnelSums;
const sumsSpec = () =>
  Object.fromEntries(FUNNEL_FIELDS.map((f) => [f, { $sum: { $ifNull: [`$${f}`, 0] } }]));

/**
 * About how much of the video was watched (0–1), from the quartile counts: people who stopped
 * between two quartiles are counted at the middle of that stretch, completes at 1.
 */
export function watchedShare(sum: FunnelSums): number | null {
  const starts = sum.videoStarts;
  if (starts <= 0) return null;
  const gap = (a: number, b: number) => Math.max(0, a - b);
  const watched =
    0.125 * gap(starts, sum.videoQ25) +
    0.375 * gap(sum.videoQ25, sum.videoQ50) +
    0.625 * gap(sum.videoQ50, sum.videoQ75) +
    0.875 * gap(sum.videoQ75, sum.videoCompletes) +
    sum.videoCompletes;
  return Math.min(1, watched / starts);
}

function toFunnel(sum: FunnelSums, durationMs: number | null): VideoFunnel {
  const starts = sum.videoStarts;
  const share = watchedShare(sum);
  return {
    starts,
    q25: sum.videoQ25,
    q50: sum.videoQ50,
    q75: sum.videoQ75,
    completes: sum.videoCompletes,
    views: sum.videoViews,
    skips: sum.videoSkips,
    mutes: sum.videoMutes,
    unmutes: sum.videoUnmutes,
    viewRate: starts > 0 ? sum.videoViews / starts : null,
    completionRate: starts > 0 ? sum.videoCompletes / starts : null,
    averageWatchedShare: share,
    averageWatchSeconds:
      share !== null && durationMs !== null ? (share * durationMs) / 1_000 : null,
  };
}

/** Video lengths of the given ads, for those that have one. */
async function durationsOf(adIds: string[]): Promise<Map<string, number>> {
  const ids = adIds.filter((id) => /^[a-f0-9]{24}$/.test(id));
  if (ids.length === 0) return new Map();
  const ads = await AdModel.find({ _id: trusted({ $in: ids.map((id) => new Types.ObjectId(id)) }) })
    .select('video.durationMs')
    .lean();
  const map = new Map<string, number>();
  for (const ad of ads) {
    const ms = ad.video?.durationMs;
    if (typeof ms === 'number' && ms > 0) map.set(ad._id.toString(), ms);
  }
  return map;
}

/**
 * Only video in the page or in the player (plan 14 V21). Only video units have video events, so
 * in-stream = the in-stream units and outstream = every other unit. Aggregations are not
 * sanitised, so the ids go into the match as they are.
 */
async function unitTypeMatch(
  unitType: VideoFunnelQueryInput['unitType'],
): Promise<Record<string, unknown>> {
  if (!unitType) return {};
  const instream = (
    await AdUnitModel.distinct('_id', {
      format: 'video',
      'video.placement': VideoPlacement.Instream,
    })
  ).map((id) => new Types.ObjectId(String(id)));
  return {
    adUnitId: unitType === UnitType.VideoInstream ? { $in: instream } : { $nin: instream },
  };
}

/** The funnel for the scope and filters, plus one row per ad or website when grouped. */
export async function videoFunnel(
  query: VideoFunnelQueryInput,
  scope: ReportScope,
): Promise<VideoFunnelResult> {
  if (query.groupBy !== 'total') {
    const allowed = REPORT_GROUPS_FOR[scope.role] as readonly ReportGroupBy[];
    if (!allowed.includes(query.groupBy))
      throw badRequest('This grouping is not available', [
        { path: 'groupBy', message: 'Not available' },
      ]);
  }
  if (daysBetween(query.from, query.to) > MAX_REPORT_DAYS)
    throw badRequest('Choose a shorter date range', [{ path: 'from', message: 'Range too long' }]);

  const match: Record<string, unknown> = {
    ...matchFor(query, scope),
    ...(await unitTypeMatch(query.unitType)),
    date: { $gte: query.from, $lte: query.to },
    // Rows without any video event (banner traffic) add nothing.
    $or: FUNNEL_FIELDS.map((field) => ({ [field]: { $gt: 0 } })),
  };
  const grouped = query.groupBy !== 'total';
  const pipeline: PipelineStage[] = [
    { $match: match },
    {
      $facet: {
        totals: [{ $group: { _id: null, ...sumsSpec() } }],
        ...(grouped
          ? {
              rows: [
                { $group: { _id: query.groupBy === 'ad' ? '$adId' : '$siteId', ...sumsSpec() } },
                { $sort: { videoStarts: -1, _id: 1 } },
                { $limit: MAX_FUNNEL_ROWS },
              ],
            }
          : {}),
      },
    },
  ];
  const [result] = await (StatsDailyModel as unknown as Model<never>).aggregate<{
    totals: FunnelSums[];
    rows?: (FunnelSums & { _id: Types.ObjectId })[];
  }>(pipeline);
  const rows = result?.rows ?? [];
  const keys = rows.map((row) => row._id.toString());

  // Seconds need the video length: the selected ad's, or each ad's own in per-ad rows.
  const durations = await durationsOf([
    ...(query.adId ? [query.adId] : []),
    ...(query.groupBy === 'ad' ? keys : []),
  ]);
  const selected = query.adId ? (durations.get(query.adId) ?? null) : null;
  const labels =
    query.groupBy === 'total' ? new Map<string, string>() : await labelsFor(query.groupBy, keys);

  return {
    from: query.from,
    to: query.to,
    totals: toFunnel(result?.totals[0] ?? emptySums(), selected),
    rows: rows.map((row) => {
      const key = row._id.toString();
      const duration = query.groupBy === 'ad' ? (durations.get(key) ?? null) : selected;
      return { key, label: labels.get(key) ?? key, ...toFunnel(row, duration) };
    }),
  };
}
