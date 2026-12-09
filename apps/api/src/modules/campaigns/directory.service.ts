/**
 * Site directory for advertisers (CMP-07, plan 06 A11): approved sites of active publishers.
 * Approximate daily impressions: valid ad requests per day over the last 30 full IST days, from
 * the unit rollups, rounded so they read as an estimate. Empty until a site has a few days of data.
 */
import { AccountStatus, SiteStatus, buildPageMeta, type PageMeta } from '@adspherio/shared';
import { Types, trusted, type Model, type QueryFilter } from 'mongoose';

import { SiteModel, type Site } from '@/modules/sites/site.model';
import { UnitStatsDailyModel } from '@/modules/stats/unitStatsDaily.model';
import { UserModel } from '@/modules/users/user.model';

export interface DirectorySite {
  id: string;
  name: string;
  domain: string;
  primaryCategory: string;
  secondaryCategory: string | null;
  language: string;
  approxDailyImpressions: number | null;
}

const WINDOW_DAYS = 30;
/** Fewer days of data than this and the average says too little to show. */
const MIN_DAYS = 3;

const istDate = (date: Date) => date.toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' });

/** Rounds to two significant figures: 12,345 becomes 12,000. */
export function roughly(value: number): number {
  if (value < 10) return Math.round(value);
  const step = 10 ** (Math.floor(Math.log10(value)) - 1);
  return Math.round(value / step) * step;
}

/** Average valid requests a day per site, over the days each site had traffic. */
export async function approxDailyImpressions(
  siteIds: Types.ObjectId[],
  now = new Date(),
): Promise<Map<string, number>> {
  if (siteIds.length === 0) return new Map();
  const today = istDate(now);
  const from = istDate(new Date(now.getTime() - WINDOW_DAYS * 86_400_000));
  const rows = await (UnitStatsDailyModel as unknown as Model<never>).aggregate<{
    _id: Types.ObjectId;
    requests: number;
    days: number;
  }>([
    { $match: { siteId: { $in: siteIds }, date: { $gte: from, $lt: today } } },
    { $group: { _id: { siteId: '$siteId', date: '$date' }, requests: { $sum: '$requests' } } },
    { $match: { requests: { $gt: 0 } } },
    { $group: { _id: '$_id.siteId', requests: { $sum: '$requests' }, days: { $sum: 1 } } },
  ]);
  const result = new Map<string, number>();
  for (const row of rows)
    if (row.days >= MIN_DAYS) result.set(row._id.toString(), roughly(row.requests / row.days));
  return result;
}

const escapeRegex = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

export async function listDirectory(filter: {
  page: number;
  limit: number;
  q?: string | undefined;
  category?: string | undefined;
  ids?: string[] | undefined;
}): Promise<{ items: DirectorySite[]; meta: PageMeta }> {
  const activePublishers = await UserModel.find({
    role: 'publisher',
    status: AccountStatus.Active,
  }).distinct('_id');
  const query: QueryFilter<Site> = {
    status: SiteStatus.Approved,
    publisherId: trusted({ $in: activePublishers }),
  };
  if (filter.ids?.length)
    query._id = trusted({ $in: filter.ids.map((id) => new Types.ObjectId(id)) });
  if (filter.category)
    query.$and = [
      { $or: [{ primaryCategory: filter.category }, { secondaryCategory: filter.category }] },
    ];
  if (filter.q) {
    const pattern = new RegExp(escapeRegex(filter.q.toLowerCase()), 'i');
    query.$or = [{ domain: trusted({ $regex: pattern }) }, { name: trusted({ $regex: pattern }) }];
  }
  const [rows, total] = await Promise.all([
    SiteModel.find(query)
      .sort({ name: 1 })
      .skip((filter.page - 1) * filter.limit)
      .limit(filter.limit)
      .select('name domain primaryCategory secondaryCategory language')
      .lean(),
    SiteModel.countDocuments(query),
  ]);
  const daily = await approxDailyImpressions(rows.map((row) => row._id));
  return {
    items: rows.map((row) => ({
      id: row._id.toString(),
      name: row.name,
      domain: row.domain,
      primaryCategory: row.primaryCategory,
      secondaryCategory: row.secondaryCategory ?? null,
      language: row.language,
      approxDailyImpressions: daily.get(row._id.toString()) ?? null,
    })),
    meta: buildPageMeta(filter.page, filter.limit, total),
  };
}
