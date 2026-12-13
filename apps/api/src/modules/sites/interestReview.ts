/**
 * Admin review of publishers' hand-set interest lists (plan 14 I7, security review L7). A hand-set
 * list wins over the page match, so a cricket site could claim `finance` to win better-paid,
 * interest-targeted campaigns. Lists are never refused (publishers know their audience), but a
 * site whose list (or one of its units' lists) shares no interest with what the site is known for
 * is marked for admin review:
 * - the interests of the site's categories, and
 * - the interests of its pages in the last 30 days of `statsInterestDaily` that had at least 5%
 *   of the site's impressions (`none` left out).
 * The mark (`site.interestsReviewAt`) is worked out again on every save of a site or unit list,
 * and cleared when every list overlaps. It is shown in the admin site list; nothing else changes.
 * The page texts are the publisher's own, so this is a prompt for a person, not a proof.
 */
import {
  AdUnitStatus,
  INTEREST_NONE,
  interestsOfCategories,
  isInterestSlug,
  type InterestSlug,
} from '@adspherio/shared';
import { Types, trusted, type Model } from 'mongoose';

import { StatsInterestDailyModel } from '@/modules/stats/statsInterestDaily.model';

import { AdUnitModel } from './adUnit.model';
import { SiteModel } from './site.model';

const DAYS = 30;
/** A page interest counts when it had at least this share of the site's impressions. */
const MIN_SHARE = 0.05;

const istDate = (date: Date) => date.toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' });

/** What the site is known for: its categories' interests and its pages' recent interests. */
export async function knownInterests(
  site: { _id: Types.ObjectId; primaryCategory: string; secondaryCategory?: string | null },
  now = new Date(),
): Promise<Set<InterestSlug>> {
  const known = new Set(interestsOfCategories([site.primaryCategory, site.secondaryCategory]));
  const rows = await (StatsInterestDailyModel as unknown as Model<never>).aggregate<{
    _id: string;
    impressions: number;
  }>([
    {
      $match: {
        siteId: site._id,
        date: trusted({ $gte: istDate(new Date(now.getTime() - DAYS * 86_400_000)) }),
      },
    },
    { $group: { _id: '$interest', impressions: { $sum: '$impressions' } } },
  ]);
  const total = rows.reduce((sum, row) => sum + row.impressions, 0);
  for (const row of rows)
    if (
      row._id !== INTEREST_NONE &&
      isInterestSlug(row._id) &&
      total > 0 &&
      row.impressions / total >= MIN_SHARE
    )
      known.add(row._id);
  return known;
}

/**
 * Works out the review mark of a site again from its list and its units' lists. Returns true when
 * the site needs a look.
 */
export async function refreshInterestReview(
  siteId: Types.ObjectId | string,
  now = new Date(),
): Promise<boolean> {
  const id = new Types.ObjectId(siteId.toString());
  const site = await SiteModel.findById(id)
    .select('_id primaryCategory secondaryCategory interests interestsReviewAt')
    .lean();
  if (!site) return false;
  const units = await AdUnitModel.find({
    siteId: id,
    status: trusted({ $ne: AdUnitStatus.Archived }),
    'interests.0': trusted({ $exists: true }),
  })
    .select('interests')
    .lean();
  const lists = [site.interests ?? [], ...units.map((unit) => unit.interests ?? [])].filter(
    (list) => list.length > 0,
  );
  let needed = false;
  if (lists.length > 0) {
    const known = await knownInterests(site, now);
    needed = lists.some((list) => !list.some((interest) => known.has(interest)));
  }
  if (needed && !site.interestsReviewAt)
    await SiteModel.updateOne({ _id: id }, { $set: { interestsReviewAt: now } });
  if (!needed && site.interestsReviewAt)
    await SiteModel.updateOne({ _id: id }, { $unset: { interestsReviewAt: 1 } });
  return needed;
}
