/**
 * Reports API (RPT-01, plan 09 R5–R7). Reads the rollups (never raw events), scoped by role:
 * advertisers see their own campaigns, publishers their own sites, admins everything.
 */
import {
  HOURLY_GROUP_BYS,
  MAX_HOURLY_DAYS,
  MAX_REPORT_DAYS,
  MICROS_PER_PAISE,
  REPORT_GROUPS_FOR,
  buildPageMeta,
  startOfIstDay,
  type ReportGroupBy,
  type ReportMetrics,
  type ReportResult,
  type ReportRow,
  type reportQuerySchema,
} from '@adspherio/shared';
import { Types, trusted, type Model, type PipelineStage } from 'mongoose';
import type { z } from 'zod';

import { badRequest } from '@/lib/errors';
import { AdvertiserProfileModel } from '@/modules/accounts/advertiserProfile.model';
import { PublisherProfileModel } from '@/modules/accounts/publisherProfile.model';
import { AdModel } from '@/modules/ads/ad.model';
import { CampaignModel } from '@/modules/campaigns/campaign.model';
import { GeoCityModel } from '@/modules/geo/geoCity.model';
import { GeoStateModel } from '@/modules/geo/geoState.model';
import { AdUnitModel } from '@/modules/sites/adUnit.model';
import { SiteModel } from '@/modules/sites/site.model';
import { lastRollupAt } from '@/modules/stats/rollup.service';
import { StatsDailyModel } from '@/modules/stats/statsDaily.model';
import { StatsHourlyModel } from '@/modules/stats/statsHourly.model';
import { UnitStatsDailyModel } from '@/modules/stats/unitStatsDaily.model';

export type ReportQueryInput = z.output<typeof reportQuerySchema>;

export interface ReportScope {
  role: 'admin' | 'advertiser' | 'publisher';
  userId: string;
}

const SUMMED = [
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
type Summed = Record<(typeof SUMMED)[number], number>;

/** Groupings that `unitStatsDaily` can answer (requests and fill rate). */
const REQUEST_GROUPS: readonly ReportGroupBy[] = ['date', 'site', 'unit', 'publisher'];

const oid = (id: string) => new Types.ObjectId(id);
const daysBetween = (from: string, to: string) =>
  Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000) + 1;

/** The `$group` key for a grouping. */
function groupKey(groupBy: ReportGroupBy): unknown {
  switch (groupBy) {
    case 'date':
      return '$date';
    case 'hour':
      return {
        $dateToString: { date: '$hour', format: '%Y-%m-%d %H:00', timezone: 'Asia/Kolkata' },
      };
    case 'hourOfDay':
      return { $hour: { date: '$hour', timezone: 'Asia/Kolkata' } };
    case 'campaign':
      return '$campaignId';
    case 'ad':
      return '$adId';
    case 'advertiser':
      return '$advertiserId';
    case 'site':
      return '$siteId';
    case 'unit':
      return '$adUnitId';
    case 'publisher':
      return '$publisherId';
    case 'country':
      return '$countryCode';
    case 'state':
      return { $concat: ['$countryCode', '-', '$stateCode'] };
    case 'city':
      return '$cityCode';
    case 'device':
      return '$device';
    case 'os':
      return '$os';
    case 'format':
    case 'pricingModel':
      // Grouped by campaign first; the campaign's format or pricing is looked up afterwards.
      return '$campaignId';
  }
}

/** Format and pricing live on the campaign: regroup the per-campaign rows by that field. */
const viaCampaign = (
  field: 'format' | 'pricingModel',
  sums: Record<string, unknown>,
): PipelineStage[] => [
  {
    $lookup: {
      from: 'campaigns',
      localField: '_id',
      foreignField: '_id',
      pipeline: [{ $project: { [field]: 1 } }],
      as: 'campaign',
    },
  },
  {
    $group: {
      _id: { $ifNull: [{ $first: `$campaign.${field}` }, 'unknown'] },
      ...Object.fromEntries(Object.keys(sums).map((key) => [key, { $sum: `$${key}` }])),
    },
  },
];

const div = (a: number, b: number) => (b > 0 ? a / b : null);

/** Money in paise and the derived rates (plan 09 R7). */
export function toMetrics(
  sum: Summed,
  admin: boolean,
  requests: number | null,
  filled: number | null,
): ReportMetrics {
  const spendPaise = sum.spendMicros / MICROS_PER_PAISE;
  const publisherRevenuePaise = sum.publisherRevenueMicros / MICROS_PER_PAISE;
  const shown = sum.viewableImpressions || sum.impressions;
  return {
    impressions: sum.impressions,
    viewableImpressions: sum.viewableImpressions,
    clicks: sum.clicks,
    videoStarts: sum.videoStarts,
    videoQ25: sum.videoQ25,
    videoQ50: sum.videoQ50,
    videoQ75: sum.videoQ75,
    videoCompletes: sum.videoCompletes,
    videoViews: sum.videoViews,
    invalidImpressions: sum.invalidImpressions,
    invalidClicks: sum.invalidClicks,
    spendPaise,
    publisherRevenuePaise,
    platformRevenuePaise: admin ? spendPaise - publisherRevenuePaise : 0,
    requests,
    filled,
    ctr: div(sum.clicks, shown),
    avgCpmPaise:
      sum.viewableImpressions > 0 ? (spendPaise / sum.viewableImpressions) * 1_000 : null,
    avgCpcPaise: div(spendPaise, sum.clicks),
    viewRate: div(sum.videoViews, sum.videoStarts),
    ecpmPaise: sum.impressions > 0 ? (publisherRevenuePaise / sum.impressions) * 1_000 : null,
    fillRate: requests !== null && filled !== null ? div(filled, requests) : null,
    invalidRate: div(sum.invalidImpressions, sum.impressions + sum.invalidImpressions),
  };
}

const COUNTRY_NAMES = new Intl.DisplayNames(['en-IN'], { type: 'region' });
const DEVICE_LABEL: Record<string, string> = {
  mobile: 'Mobile',
  tablet: 'Tablet',
  desktop: 'Desktop',
  other: 'Other',
};
const OS_LABEL: Record<string, string> = {
  android: 'Android',
  ios: 'iOS',
  windows: 'Windows',
  macos: 'macOS',
  other: 'Other',
};

/** Human names for the keys of one page of rows (R6). */
async function labelsFor(groupBy: ReportGroupBy, keys: string[]): Promise<Map<string, string>> {
  const map = new Map<string, string>();
  const ids = keys.filter((key) => /^[a-f0-9]{24}$/.test(key)).map(oid);
  const fill = (rows: { _id: Types.ObjectId; label?: string | null }[]) => {
    for (const row of rows) map.set(row._id.toString(), row.label ?? row._id.toString());
  };
  switch (groupBy) {
    case 'date':
      for (const key of keys) map.set(key, key);
      break;
    case 'hour':
      for (const key of keys) map.set(key, `${key} IST`);
      break;
    case 'hourOfDay':
      for (const key of keys) {
        const hour = Number(key);
        map.set(
          key,
          `${String(hour).padStart(2, '0')}:00–${String((hour + 1) % 24).padStart(2, '0')}:00`,
        );
      }
      break;
    case 'campaign':
      fill(
        await CampaignModel.aggregate([
          { $match: { _id: { $in: ids } } },
          { $project: { label: '$name' } },
        ]),
      );
      break;
    case 'ad':
      fill(
        await AdModel.aggregate([
          { $match: { _id: { $in: ids } } },
          { $project: { label: '$name' } },
        ]),
      );
      break;
    case 'site':
      fill(
        await SiteModel.aggregate([
          { $match: { _id: { $in: ids } } },
          { $project: { label: '$domain' } },
        ]),
      );
      break;
    case 'unit':
      fill(
        await AdUnitModel.aggregate([
          { $match: { _id: { $in: ids } } },
          { $project: { label: '$name' } },
        ]),
      );
      break;
    case 'advertiser':
      for (const row of await AdvertiserProfileModel.find({ userId: trusted({ $in: ids }) })
        .select('userId businessName')
        .lean())
        map.set(row.userId.toString(), row.businessName);
      break;
    case 'publisher':
      for (const row of await PublisherProfileModel.find({ userId: trusted({ $in: ids }) })
        .select('userId displayName')
        .lean())
        map.set(row.userId.toString(), row.displayName);
      break;
    case 'country':
      for (const key of keys)
        map.set(key, key === 'ZZ' ? 'Unknown' : (COUNTRY_NAMES.of(key) ?? key));
      break;
    case 'state': {
      const pairs = keys.map((key) => key.split('-') as [string, string]);
      const wanted = pairs
        .filter(([, state]) => state)
        .map(([countryCode, code]) => ({ countryCode, code }));
      const states = await GeoStateModel.find(
        trusted({ $or: wanted.length ? wanted : [{ code: '-' }] }),
      )
        .select('countryCode code name')
        .lean()
        .catch(() => []);
      for (const [country, state] of pairs) {
        const found = states.find((row) => row.countryCode === country && row.code === state);
        map.set(`${country}-${state}`, state ? (found?.name ?? state) : 'Unknown');
      }
      break;
    }
    case 'city': {
      const cities = await GeoCityModel.find({ code: trusted({ $in: keys.filter(Boolean) }) })
        .select('code name')
        .lean();
      for (const key of keys)
        map.set(key, key ? (cities.find((row) => row.code === key)?.name ?? key) : 'Unknown');
      break;
    }
    case 'device':
      for (const key of keys) map.set(key, DEVICE_LABEL[key] ?? key);
      break;
    case 'os':
      for (const key of keys) map.set(key, OS_LABEL[key] ?? key);
      break;
    case 'format':
      for (const key of keys) map.set(key, { banner: 'Banner', video: 'Video' }[key] ?? 'Unknown');
      break;
    case 'pricingModel':
      for (const key of keys)
        map.set(
          key,
          { cpm: 'CPM (per 1,000 impressions)', cpc: 'CPC (per click)', cpv: 'CPV (per view)' }[
            key
          ] ?? 'Unknown',
        );
      break;
  }
  // Rows can outlive what they point to (a deleted draft, a removed unit): never show raw ids.
  const removed = REMOVED_LABEL[groupBy];
  if (removed)
    for (const key of keys) if (!map.has(key)) map.set(key, `${removed} (${key.slice(-6)})`);
  return map;
}

const REMOVED_LABEL: Partial<Record<ReportGroupBy, string>> = {
  campaign: 'Removed campaign',
  ad: 'Removed ad',
  site: 'Removed website',
  unit: 'Removed ad unit',
  advertiser: 'Advertiser without a profile',
  publisher: 'Publisher without a profile',
};

/** The scope and filters as a `$match` on rollup rows. */
function matchFor(query: ReportQueryInput, scope: ReportScope): Record<string, unknown> {
  const match: Record<string, unknown> = {};
  if (scope.role === 'advertiser') match.advertiserId = oid(scope.userId);
  if (scope.role === 'publisher') match.publisherId = oid(scope.userId);
  if (scope.role === 'admin') {
    if (query.advertiserId) match.advertiserId = oid(query.advertiserId);
    if (query.publisherId) match.publisherId = oid(query.publisherId);
  }
  if (query.campaignId) match.campaignId = oid(query.campaignId);
  if (query.adId) match.adId = oid(query.adId);
  if (query.siteId) match.siteId = oid(query.siteId);
  if (query.unitId) match.adUnitId = oid(query.unitId);
  return match;
}

const SORT_FIELD: Record<string, string> = {
  key: '_id',
  impressions: 'impressions',
  viewableImpressions: 'viewableImpressions',
  clicks: 'clicks',
  spend: 'spendMicros',
  publisherRevenue: 'publisherRevenueMicros',
  videoViews: 'videoViews',
  requests: 'impressions',
};
const TIME_GROUPS: readonly ReportGroupBy[] = ['date', 'hour', 'hourOfDay'];

const cache = new Map<string, { at: number; value: ReportResult }>();
const CACHE_MS = 30_000;

export function clearReportCache(): void {
  cache.clear();
}

/** One report (RPT-01). Throws 400 for groupings the role may not use or too long ranges. */
export async function runReport(
  query: ReportQueryInput,
  scope: ReportScope,
): Promise<ReportResult> {
  const allowed = REPORT_GROUPS_FOR[scope.role] as readonly ReportGroupBy[];
  if (!allowed.includes(query.groupBy))
    throw badRequest('This grouping is not available', [
      { path: 'groupBy', message: 'Not available' },
    ]);
  const days = daysBetween(query.from, query.to);
  const hourly = HOURLY_GROUP_BYS.includes(query.groupBy);
  if (days > (hourly ? MAX_HOURLY_DAYS : MAX_REPORT_DAYS))
    throw badRequest(
      hourly
        ? `Hourly reports cover at most ${String(MAX_HOURLY_DAYS)} days`
        : 'Choose a shorter date range',
      [{ path: 'from', message: 'Range too long' }],
    );

  const cacheKey = JSON.stringify([scope, query]);
  const hit = cache.get(cacheKey);
  if (hit && Date.now() - hit.at < CACHE_MS) return hit.value;

  const match = matchFor(query, scope);
  const start = startOfIstDay(new Date(`${query.from}T12:00:00+05:30`));
  const end = new Date(
    startOfIstDay(new Date(`${query.to}T12:00:00+05:30`)).getTime() + 86_400_000,
  );
  if (hourly) match.hour = { $gte: start, $lt: end };
  else match.date = { $gte: query.from, $lte: query.to };

  const sortSpec = query.sort ?? (TIME_GROUPS.includes(query.groupBy) ? 'key' : '-impressions');
  const descending = sortSpec.startsWith('-');
  const sortField = SORT_FIELD[sortSpec.replace(/^-/, '')] ?? 'impressions';
  const sums = Object.fromEntries(SUMMED.map((field) => [field, { $sum: `$${field}` }]));
  const model = (hourly ? StatsHourlyModel : StatsDailyModel) as unknown as Model<never>;
  const pipeline: PipelineStage[] = [
    { $match: match },
    { $group: { _id: groupKey(query.groupBy), ...sums } },
    ...(query.groupBy === 'format' || query.groupBy === 'pricingModel'
      ? viaCampaign(query.groupBy, sums)
      : []),
    {
      $facet: {
        rows: [
          { $sort: { [sortField]: descending ? -1 : 1, _id: 1 } },
          { $skip: (query.page - 1) * query.limit },
          { $limit: query.limit },
        ],
        totals: [
          {
            $group: { _id: null, ...Object.fromEntries(SUMMED.map((f) => [f, { $sum: `$${f}` }])) },
          },
        ],
        count: [{ $count: 'n' }],
      },
    },
  ];
  const [result] = await model.aggregate<{
    rows: (Summed & { _id: unknown })[];
    totals: Summed[];
    count: { n: number }[];
  }>(pipeline);
  const rows = result?.rows ?? [];
  const keyOf = (value: unknown): string => {
    if (value === null || value === undefined) return '';
    if (typeof value === 'string') return value;
    if (typeof value === 'number') return value.toString();
    return value instanceof Types.ObjectId ? value.toHexString() : JSON.stringify(value);
  };

  // Requests and fill rate (R3), for publisher and admin views that unitStatsDaily can answer.
  const withRequests =
    scope.role !== 'advertiser' &&
    REQUEST_GROUPS.includes(query.groupBy) &&
    !query.campaignId &&
    !query.adId &&
    !query.advertiserId;
  const requestRows = new Map<string, { requests: number; filled: number }>();
  let requestTotals: { requests: number; filled: number } | null = null;
  if (withRequests) {
    const unitMatch: Record<string, unknown> = { date: { $gte: query.from, $lte: query.to } };
    if (scope.role === 'publisher') unitMatch.publisherId = oid(scope.userId);
    if (scope.role === 'admin' && query.publisherId) unitMatch.publisherId = oid(query.publisherId);
    if (query.siteId) unitMatch.siteId = oid(query.siteId);
    if (query.unitId) unitMatch.adUnitId = oid(query.unitId);
    const unitKey = {
      date: '$date',
      site: '$siteId',
      unit: '$adUnitId',
      publisher: '$publisherId',
    }[query.groupBy as 'date' | 'site' | 'unit' | 'publisher'];
    const grouped = await (UnitStatsDailyModel as unknown as Model<never>).aggregate<{
      _id: unknown;
      requests: number;
      filled: number;
    }>([
      { $match: unitMatch },
      { $group: { _id: unitKey, requests: { $sum: '$requests' }, filled: { $sum: '$filled' } } },
    ]);
    requestTotals = { requests: 0, filled: 0 };
    for (const row of grouped) {
      requestRows.set(keyOf(row._id), { requests: row.requests, filled: row.filled });
      requestTotals.requests += row.requests;
      requestTotals.filled += row.filled;
    }
  }

  const keys = rows.map((row) => keyOf(row._id));
  const labels = await labelsFor(query.groupBy, keys);
  const admin = scope.role === 'admin';
  const outRows: ReportRow[] = rows.map((row) => {
    const key = keyOf(row._id);
    const req = withRequests ? (requestRows.get(key) ?? { requests: 0, filled: 0 }) : null;
    return {
      key,
      label: labels.get(key) ?? key,
      ...toMetrics(row, admin, req?.requests ?? null, req?.filled ?? null),
    };
  });
  const empty = Object.fromEntries(SUMMED.map((field) => [field, 0])) as Summed;
  const watermark = await lastRollupAt();
  const value: ReportResult = {
    groupBy: query.groupBy,
    from: query.from,
    to: query.to,
    rows: outRows,
    totals: toMetrics(
      result?.totals[0] ?? empty,
      admin,
      requestTotals?.requests ?? null,
      requestTotals?.filled ?? null,
    ),
    meta: buildPageMeta(query.page, query.limit, result?.count[0]?.n ?? 0),
    lastUpdated: watermark?.toISOString() ?? null,
  };
  if (cache.size > 500) cache.clear();
  cache.set(cacheKey, { at: Date.now(), value });
  return value;
}
