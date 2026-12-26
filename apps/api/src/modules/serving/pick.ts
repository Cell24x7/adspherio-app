/**
 * Choosing the ads of one answer (SRV-01, SRV-02; plan 07 G3, G5; plan 14 N9, S2). Every rule
 * lives here, so banner, video and native (and VAST later) cannot drift apart:
 * 1. targeting and brand safety (no I/O)
 * 2. budgets, wallet and pacing (one Redis round trip, plus a load for missing wallets)
 * 3. ranking by eCPM (random order first, so ties stay random), then from the top down the
 *    frequency cap and the A/B variant (or an even rotation of the campaign's ads)
 * It walks down the ranking until it has `count` ads, with **one ad per campaign and one per
 * advertiser** in an answer, so caps, budgets and A/B splits stay right. Fewer eligible ads give
 * fewer picks; none gives an empty list.
 *
 * The super admin's placement rules (plan 18) apply at each step: the site rule with targeting,
 * the daily cap per site with budgets, and a fixed share puts its campaign at the top of the
 * ranking for its part of the requests. A share is "up to": a campaign that cannot show on this
 * request (any rule above, frequency cap, A/B variant) leaves it to the auction.
 *
 * With `count` 1 it calls `random()` exactly as `decide()` did before native ads (once per ranked
 * campaign, then once for the ad), so banner and video serving did not change. Only on a site
 * with fixed shares is one more number drawn, before the ranking.
 */
import { capAllows } from '@/modules/targeting/frequencyCap';

import { budgetStates, ensureWalletCounter, perfOf, siteImpressionCounts } from './counters';
import {
  budgetBlock,
  campaignBlock,
  eligibleAds,
  shareWinner,
  siteDailyCap,
  siteRuleAllows,
  type Visitor,
} from './eligibility';
import { ecpmPaise } from './ranking';
import { variantFor } from './split';
import type { ServingSnapshot, SnapAd, SnapCampaign, SnapSite, SnapUnit } from './snapshot';

export interface PickContext {
  snapshot: ServingSnapshot;
  site: SnapSite;
  unit: SnapUnit;
  visitor: Visitor;
  /** Frequency-cap person key (TGT-04), also the A/B split key. */
  person: string;
  /** Slot width from the tag (responsive banners), or null. */
  slotWidth: number | null;
  now: Date;
  random: () => number;
  /** The `interestTargetingEnabled` setting (plan 14 S7). */
  interestRule: boolean;
}

export interface PickedAd {
  campaign: SnapCampaign;
  ad: SnapAd;
}

export interface PickResult {
  picks: PickedAd[];
  /** Campaigns that passed targeting and brand safety; 0 means `no_eligible_ads`. */
  eligible: number;
}

/** Random order, then highest eCPM first (ties stay random). */
export function rankCampaigns<T extends { ecpm: number }>(items: T[], random: () => number): T[] {
  const shuffled = items
    .map((item) => ({ item, r: random() }))
    .sort((a, b) => a.r - b.r)
    .map(({ item }) => item);
  return shuffled.sort((a, b) => b.ecpm - a.ecpm);
}

/** Up to `count` ads for this request, best first. */
export async function pickAds(ctx: PickContext, count: number): Promise<PickResult> {
  const { snapshot, site, unit, visitor, person, slotWidth, now, random } = ctx;

  // 1. Targeting and brand safety (no I/O).
  const candidates: { campaign: SnapCampaign; ads: SnapAd[] }[] = [];
  for (const campaign of snapshot.campaigns) {
    if (campaignBlock(campaign, unit, visitor, now, ctx.interestRule)) continue;
    if (!siteRuleAllows(campaign, site)) continue;
    const ads = eligibleAds(campaign, site, unit, snapshot, slotWidth);
    if (ads.length > 0) candidates.push({ campaign, ads });
  }
  if (candidates.length === 0 || count < 1) return { picks: [], eligible: candidates.length };

  // 2. Budgets, wallet and pacing.
  const items = candidates.map(({ campaign }) => ({
    campaignId: campaign.id,
    advertiserId: campaign.advertiserId,
  }));
  let states = await budgetStates(items, now);
  const missing = [
    ...new Set(
      items
        .filter((item) => states.get(item.campaignId)?.walletMicros === null)
        .map((item) => item.advertiserId),
    ),
  ];
  if (missing.length > 0) {
    await Promise.all(missing.map((advertiserId) => ensureWalletCounter(advertiserId)));
    states = await budgetStates(items, now);
  }
  let open = candidates.filter(({ campaign }) => {
    const state = states.get(campaign.id);
    return state !== undefined && budgetBlock(campaign, state, now) === null;
  });
  // The daily cap per site (plan 18): one more round trip, only when a campaign has one here.
  const capped = open.filter(({ campaign }) => siteDailyCap(campaign, site) !== null);
  if (capped.length > 0) {
    const counts = await siteImpressionCounts(
      capped.map(({ campaign }) => campaign.id),
      site.id,
      now,
    );
    open = open.filter(({ campaign }) => {
      const cap = siteDailyCap(campaign, site);
      return cap === null || (counts.get(campaign.id) ?? 0) < cap;
    });
  }
  // Fixed shares (plan 18): one draw, only on a site that has shares.
  const shareDraw = site.shares.length > 0 ? random() * 100 : null;

  // 3. Ranking by eCPM, then the frequency cap and the ad from the top down.
  const perf = await perfOf(open.map(({ campaign }) => campaign.id));
  const defaults = {
    ctrBps: snapshot.business.defaultCtrBps,
    viewRateBps: snapshot.business.defaultViewRateBps,
  };
  const ranked = rankCampaigns(
    open.map((candidate) => ({
      ...candidate,
      ecpm: ecpmPaise(
        candidate.campaign.pricingModel,
        candidate.campaign.bidPaise,
        perf.get(candidate.campaign.id) ?? { impressions: 0, clicks: 0, views: 0 },
        defaults,
      ),
    })),
    random,
  );
  const sharedId = shareDraw === null ? null : shareWinner(site.shares, unit.id, shareDraw);
  const sharedAt = sharedId ? ranked.findIndex((item) => item.campaign.id === sharedId) : -1;
  // Not open (targeting, budget, cap): the request stays with the auction.
  if (sharedAt > 0) ranked.unshift(...ranked.splice(sharedAt, 1));

  const picks: PickedAd[] = [];
  const advertisers = new Set<string>();
  for (const candidate of ranked) {
    if (picks.length >= count) break;
    // One ad per advertiser in an answer (N9): their other campaigns wait for the next request.
    if (advertisers.has(candidate.campaign.advertiserId)) continue;
    if (!(await capAllows(candidate.campaign.id, person, candidate.campaign.frequencyCap)))
      continue;
    let ad: SnapAd | undefined;
    const experiment = candidate.campaign.experiment;
    if (experiment) {
      // A/B test (ABT-02, plan 13 D6): the person's own variant, the same on every request.
      // When it cannot show here (brand safety or slot size), the campaign is skipped instead of
      // showing another variant, so the split stays even.
      const variantId = variantFor(experiment, person);
      ad = candidate.ads.find((item) => item.id === variantId);
      if (!ad) continue;
    } else {
      // Rotate evenly among the campaign's eligible ads (CRE-03).
      ad = candidate.ads[Math.floor(random() * candidate.ads.length)] ?? candidate.ads[0]!;
    }
    picks.push({ campaign: candidate.campaign, ad });
    advertisers.add(candidate.campaign.advertiserId);
  }
  return { picks, eligible: candidates.length };
}
