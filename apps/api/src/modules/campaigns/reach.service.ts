/**
 * Estimated reach (CMP-05, plan 09 R11): matching traffic of the last 30 days, from the daily
 * rollups, for the placement and targeting chosen in the wizard. An estimate only.
 */
import {
  GeoLevel,
  InventoryChannel,
  LEGACY_CHANNELS,
  PlacementType,
  SiteKind,
  SiteStatus,
  interestsOfCategories,
  type InterestSlug,
  type ReachEstimate,
  type reachEstimateRequestSchema,
} from '@adspherio/shared';
import { Types, trusted, type Model } from 'mongoose';
import type { z } from 'zod';

import { GeoCityModel } from '@/modules/geo/geoCity.model';
import { GeoPincodeModel } from '@/modules/geo/geoPincode.model';
import { getSettings } from '@/modules/settings/settings.service';
import { AdUnitModel } from '@/modules/sites/adUnit.model';
import { SiteModel } from '@/modules/sites/site.model';
import { StatsDailyModel } from '@/modules/stats/statsDaily.model';
import { StatsInterestDailyModel } from '@/modules/stats/statsInterestDaily.model';

type Input = z.output<typeof reachEstimateRequestSchema>;
type GeoRule = Input['targeting']['geoInclude'][number];

const DAYS = 30;
const MIN_IMPRESSIONS = 1_000;
/** Assumed impressions per person per day, to turn impressions into people. */
const IMPRESSIONS_PER_PERSON = 2;
const SPREAD = 0.3;

const range = (value: number) => ({
  low: Math.max(0, Math.round(value * (1 - SPREAD))),
  high: Math.round(value * (1 + SPREAD)),
});

const istDate = (date: Date) => date.toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' });

interface GeoMatch {
  /** A `$match` clause, and the share of that place's traffic it stands for (pincode, radius). */
  clause: Record<string, unknown>;
  share: number;
}

/** Turns one geo rule into a condition on the rollup's country, state and city. */
async function geoClause(rule: GeoRule): Promise<GeoMatch | null> {
  switch (rule.level) {
    case GeoLevel.Country:
      return { clause: { countryCode: rule.code }, share: 1 };
    case GeoLevel.State: {
      const [country, state] = rule.code.split('-');
      return { clause: { countryCode: country, stateCode: state }, share: 1 };
    }
    case GeoLevel.City:
      return { clause: { cityCode: rule.code }, share: 1 };
    case GeoLevel.Pincode: {
      // Rollups know the city, not the pincode: use the city, scaled by its number of pincodes.
      const pin = await GeoPincodeModel.findOne({ pincode: rule.code })
        .select('cityCode stateCode')
        .lean();
      if (!pin?.cityCode)
        return pin
          ? { clause: { countryCode: 'IN', stateCode: pin.stateCode }, share: 0.01 }
          : null;
      const inCity = await GeoPincodeModel.countDocuments({ cityCode: pin.cityCode });
      return { clause: { cityCode: pin.cityCode }, share: 1 / Math.max(1, inCity) };
    }
    case GeoLevel.Radius: {
      const cities = await GeoCityModel.find({
        location: trusted({
          $geoWithin: {
            $centerSphere: [[rule.center.lng, rule.center.lat], rule.radiusKm / 6_378.1],
          },
        }),
      })
        .select('code')
        .limit(200)
        .lean();
      if (cities.length === 0) return null;
      return { clause: { cityCode: { $in: cities.map((city) => city.code) } }, share: 1 };
    }
  }
}

/** Share of the week's hours the day parts cover (traffic assumed even over the week). */
function dayPartShare(dayParts: Input['targeting']['dayParts']): number {
  if (dayParts.length === 0) return 1;
  const minutes = new Set<number>();
  for (const part of dayParts)
    for (const day of part.days)
      for (let minute = part.startMinute; minute < part.endMinute; minute += 60)
        minutes.add(day * 1_440 + minute);
  return Math.min(1, minutes.size / (7 * 24));
}

interface ScopeUnit {
  _id: Types.ObjectId;
  siteId: Types.ObjectId;
  interests?: string[] | null;
}
interface ScopeSite {
  _id: Types.ObjectId;
  primaryCategory: string;
  secondaryCategory?: string | null;
  interests?: string[] | null;
}

const overlaps = (a: readonly string[], b: readonly string[]) => a.some((item) => b.includes(item));

/**
 * Plan 14 I12: the share of the units' traffic that is on pages with one of `interests`, each
 * unit weighted by its impressions in `base`. Per unit: hand-set unit or site interests decide it
 * (they are what the ad server uses); else its last 30 days in `statsInterestDaily`; a unit without
 * data counts by its site categories (all of its traffic, or none).
 */
async function interestShare(
  interests: readonly InterestSlug[],
  units: ScopeUnit[],
  sites: ScopeSite[],
  base: Record<string, unknown>,
  from: string,
): Promise<number> {
  const weights = await (StatsDailyModel as unknown as Model<never>).aggregate<{
    _id: Types.ObjectId;
    impressions: number;
  }>([{ $match: base }, { $group: { _id: '$adUnitId', impressions: { $sum: '$impressions' } } }]);
  const total = weights.reduce((sum, row) => sum + row.impressions, 0);
  if (total <= 0) return 0;
  const byInterest = await (StatsInterestDailyModel as unknown as Model<never>).aggregate<{
    _id: Types.ObjectId;
    all: number;
    chosen: number;
  }>([
    { $match: { date: { $gte: from }, adUnitId: { $in: units.map((unit) => unit._id) } } },
    {
      $group: {
        _id: '$adUnitId',
        all: { $sum: '$impressions' },
        chosen: {
          $sum: { $cond: [{ $in: ['$interest', [...interests]] }, '$impressions', 0] },
        },
      },
    },
  ]);
  const data = new Map(byInterest.map((row) => [row._id.toString(), row]));
  const unitById = new Map(units.map((unit) => [unit._id.toString(), unit]));
  const siteById = new Map(sites.map((site) => [site._id.toString(), site]));
  let matching = 0;
  for (const row of weights) {
    const unit = unitById.get(row._id.toString());
    const site = unit ? siteById.get(unit.siteId.toString()) : undefined;
    if (!unit || !site) continue;
    const handSet = unit.interests?.length ? unit.interests : (site.interests ?? []);
    const seen = data.get(row._id.toString());
    let share: number;
    if (handSet.length > 0) share = overlaps(interests, handSet) ? 1 : 0;
    else if (seen && seen.all > 0) share = seen.chosen / seen.all;
    else
      share = overlaps(
        interests,
        interestsOfCategories([site.primaryCategory, site.secondaryCategory]),
      )
        ? 1
        : 0;
    matching += row.impressions * share;
  }
  return matching / total;
}

export async function estimateReach(input: Input, now = new Date()): Promise<ReachEstimate> {
  const notes: string[] = [];
  const business = await getSettings('business');
  // Interest targeting switched off (S7): campaigns that list interests do not serve at all, so
  // they reach no one until it is back on (security review L3).
  if (input.targeting.interests.length > 0 && !business.interestTargetingEnabled)
    return {
      enoughData: true,
      impressionsPerDay: range(0),
      peoplePerDay: range(0),
      expected: null,
      notes: [
        'Interest targeting is switched off for now, so campaigns that choose interests do not show. Remove the interests to reach people now.',
      ],
    };
  const from = istDate(new Date(now.getTime() - DAYS * 86_400_000));
  const base: Record<string, unknown> = { date: { $gte: from } };

  // Placement: which approved sites, and units of the campaign's format.
  const siteFilter: Record<string, unknown> = { status: SiteStatus.Approved };
  // Websites, apps or both (plan 15 R18); left out = websites only, like a stored campaign.
  const channels = input.placement.channels ?? LEGACY_CHANNELS;
  if (!channels.includes(InventoryChannel.App)) siteFilter.kind = trusted({ $ne: SiteKind.App });
  else if (!channels.includes(InventoryChannel.Web)) siteFilter.kind = SiteKind.App;
  if (input.placement.type === PlacementType.Sites)
    siteFilter._id = trusted({ $in: input.placement.siteIds.map((id) => new Types.ObjectId(id)) });
  if (input.placement.type === PlacementType.Categories)
    siteFilter.$or = [
      { primaryCategory: trusted({ $in: input.placement.categorySlugs }) },
      { secondaryCategory: trusted({ $in: input.placement.categorySlugs }) },
    ];
  let sites: ScopeSite[] = await SiteModel.find(siteFilter)
    .select('_id primaryCategory secondaryCategory interests')
    .lean();
  if (input.placement.excludedCategorySlugs.length > 0)
    sites = sites.filter(
      (site) =>
        !input.placement.excludedCategorySlugs.includes(site.primaryCategory) &&
        !(
          site.secondaryCategory &&
          input.placement.excludedCategorySlugs.includes(site.secondaryCategory)
        ),
    );
  const units: ScopeUnit[] = await AdUnitModel.find({
    siteId: trusted({ $in: sites.map((site) => site._id) }),
    format: input.format,
  })
    .select('_id siteId interests')
    .lean();
  base.adUnitId = { $in: units.map((unit) => unit._id) };
  if (input.targeting.devices.length > 0) base.device = { $in: input.targeting.devices };
  if (input.targeting.os.length > 0) base.os = { $in: input.targeting.os };
  if (input.targeting.languages.length > 0)
    notes.push('Language is not counted: the estimate includes visitors of every language.');

  const sum = async (match: Record<string, unknown>) => {
    const [row] = await (StatsDailyModel as unknown as Model<never>).aggregate<{
      impressions: number;
      viewable: number;
      clicks: number;
      starts: number;
      views: number;
    }>([
      { $match: match },
      {
        $group: {
          _id: null,
          impressions: { $sum: '$impressions' },
          viewable: { $sum: '$viewableImpressions' },
          clicks: { $sum: '$clicks' },
          starts: { $sum: '$videoStarts' },
          views: { $sum: '$videoViews' },
        },
      },
    ]);
    return row ?? { impressions: 0, viewable: 0, clicks: 0, starts: 0, views: 0 };
  };

  // Geo: included places (each counted with its share), minus excluded places.
  let impressions: number;
  let rates = await sum(base);
  if (input.targeting.geoInclude.length === 0) {
    impressions = rates.impressions;
  } else {
    impressions = 0;
    const included = (await Promise.all(input.targeting.geoInclude.map(geoClause))).filter(
      (item): item is GeoMatch => item !== null,
    );
    for (const item of included)
      impressions += (await sum({ ...base, ...item.clause })).impressions * item.share;
    if (included.length > 0)
      rates = await sum({ ...base, $or: included.map((item) => item.clause) });
  }
  for (const rule of input.targeting.geoExclude) {
    const item = await geoClause(rule);
    if (item) impressions -= (await sum({ ...base, ...item.clause })).impressions * item.share;
  }
  impressions = Math.max(0, impressions) * dayPartShare(input.targeting.dayParts);
  // Interests (plan 14 I12).
  if (input.targeting.interests.length > 0) {
    impressions *= await interestShare(input.targeting.interests, units, sites, base, from);
    notes.push('Interests are estimated from the topics of pages that showed ads before.');
  }
  const perDay = impressions / DAYS;

  if (impressions < MIN_IMPRESSIONS)
    return {
      enoughData: false,
      impressionsPerDay: range(perDay),
      peoplePerDay: range(perDay / IMPRESSIONS_PER_PERSON),
      expected: null,
      notes,
    };

  const ctr = rates.viewable > 0 ? rates.clicks / rates.viewable : business.defaultCtrBps / 10_000;
  const viewRate =
    rates.starts > 0 ? rates.views / rates.starts : business.defaultViewRateBps / 10_000;
  let expected: ReachEstimate['expected'] = null;
  if (input.bidPaise && input.dailyBudgetPaise) {
    const budget = input.dailyBudgetPaise;
    const affordable =
      input.pricingModel === 'cpm'
        ? (budget / input.bidPaise) * 1_000
        : input.pricingModel === 'cpc'
          ? budget / input.bidPaise / Math.max(ctr, 0.0001)
          : budget / input.bidPaise / Math.max(viewRate, 0.0001);
    const buys = Math.min(perDay, affordable);
    expected = {
      impressionsPerDay: range(buys),
      clicksPerDay: input.format !== 'video' ? range(buys * ctr) : null,
      viewsPerDay: input.format === 'video' ? range(buys * viewRate) : null,
      limitedBy: affordable < perDay ? 'budget' : 'traffic',
    };
  }
  notes.push('Other campaigns compete for the same traffic, so delivery can be lower.');
  return {
    enoughData: true,
    impressionsPerDay: range(perDay),
    peoplePerDay: range(perDay / IMPRESSIONS_PER_PERSON),
    expected,
    notes,
  };
}
