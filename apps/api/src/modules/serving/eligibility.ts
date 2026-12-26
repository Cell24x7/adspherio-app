/**
 * Eligibility rules of the ad server (SRV-01, plan 07 G3, G13). Pure functions over the serving
 * snapshot and the visitor, so each rule can be tested on its own. `decide.ts` adds the Redis
 * checks (budgets, pacing, frequency cap) and the ranking.
 */
import { INSTREAM_RULES, MICROS_PER_PAISE, VideoPlacement, isInDayParts } from '@adspherio/shared';
import { isbot } from 'isbot';

import { brandSafetyCheck } from '@/modules/targeting/brandSafety';
import { matchesDevice, type VisitorDevice } from '@/modules/targeting/device';
import { matchesLanguages } from '@/modules/targeting/language';

import { matchesGeo, type VisitorLocation } from './geoMatch';
import type { BudgetState } from './counters';
import { pacingAllowanceMicros } from './ranking';
import type {
  SnapAd,
  SnapBanner,
  SnapCampaign,
  SnapSite,
  SnapUnit,
  ServingSnapshot,
} from './snapshot';

/** `www.news.example` → `news.example`; null when the URL cannot be read. */
export function pageDomainOf(pageUrl: string | undefined): string | null {
  if (!pageUrl) return null;
  try {
    const url = new URL(pageUrl);
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return null;
    return url.hostname
      .toLowerCase()
      .replace(/^www\./, '')
      .replace(/\.$/, '');
  } catch {
    return null;
  }
}

/** FRD-04: the page must be on the site's domain or one of its subdomains. */
export function domainMatches(pageDomain: string | null, siteDomain: string): boolean {
  if (!pageDomain) return false;
  return pageDomain === siteDomain || pageDomain.endsWith(`.${siteDomain}`);
}

export interface VisitorSignals {
  ip: string;
  userAgent: string;
  /** From the tag: navigator.webdriver, or headless hints. */
  webdriver: boolean;
  headless: boolean;
}

export type ServeBlock =
  'bot_user_agent' | 'headless_browser' | 'blocked_ip' | 'datacenter_ip' | 'ip_rate_limit';

/** G13 "at serving": checks that need no Redis. The per-IP limit is checked by the caller. */
export function trafficBlock(
  snapshot: ServingSnapshot,
  visitor: VisitorSignals,
): ServeBlock | null {
  const ua = visitor.userAgent.trim();
  if (!ua || isbot(ua)) return 'bot_user_agent';
  const lower = ua.toLowerCase();
  if (snapshot.blockedUserAgents.some((pattern) => lower.includes(pattern)))
    return 'bot_user_agent';
  if (visitor.webdriver || visitor.headless) return 'headless_browser';
  if (snapshot.blockedIps.has(visitor.ip)) return 'blocked_ip';
  if (snapshot.fraud.blockDatacenterIps && snapshot.datacenterIps.has(visitor.ip))
    return 'datacenter_ip';
  return null;
}

export interface Visitor {
  location: VisitorLocation;
  device: VisitorDevice;
  languages: string[];
  /**
   * The interests of the page the ad would show on (plan 14 I4, I9). They belong to the page, not
   * to the person (I13).
   */
  interests: readonly string[];
}

export type CampaignRule =
  | 'channel'
  | 'format'
  | 'video_placement'
  | 'schedule'
  | 'day_parts'
  | 'device'
  | 'language'
  | 'geo'
  | 'interest';

/** Where a video unit plays; a video unit without settings is outstream (plan 14 V1). */
export const unitVideoPlacement = (unit: SnapUnit): VideoPlacement =>
  unit.video?.placement ?? VideoPlacement.Outstream;

/** Interest rule (plan 14 I9): a campaign that lists interests needs a page with one of them. */
export function matchesInterests(
  campaignInterests: readonly string[],
  pageInterests: readonly string[],
): boolean {
  return (
    campaignInterests.length === 0 ||
    campaignInterests.some((interest) => pageInterests.includes(interest))
  );
}

/**
 * Campaign-level targeting (G3), without budgets. Null = allowed. `interestRule` is the
 * `interestTargetingEnabled` setting (S7): when off, campaigns that list interests do not serve at
 * all, so an advertiser never pays for pages outside the interests they chose.
 */
export function campaignBlock(
  campaign: SnapCampaign,
  unit: SnapUnit,
  visitor: Visitor,
  now: Date,
  interestRule = true,
): CampaignRule | null {
  // Websites, apps or both (plan 15 R18): a web-only campaign never shows in an app.
  if (!campaign.channels.includes(unit.channel)) return 'channel';
  if (campaign.format !== unit.format) return 'format';
  // Video campaigns choose outstream, instream or both (plan 14 V2).
  if (unit.format === 'video' && !campaign.videoPlacements.includes(unitVideoPlacement(unit)))
    return 'video_placement';
  const time = now.getTime();
  if (
    (campaign.startAt !== null && time < campaign.startAt) ||
    (campaign.endAt !== null && time >= campaign.endAt)
  )
    return 'schedule';
  if (!isInDayParts(campaign.dayParts, now)) return 'day_parts';
  if (!matchesDevice({ devices: campaign.devices, os: campaign.os }, visitor.device))
    return 'device';
  if (!matchesLanguages(campaign.languages, visitor.languages)) return 'language';
  if (!matchesGeo(campaign.geo, visitor.location)) return 'geo';
  if (
    interestRule
      ? !matchesInterests(campaign.interests, visitor.interests)
      : campaign.interests.length > 0
  )
    return 'interest';
  return null;
}

/**
 * The super admin's site rule (plan 18): `only` the listed sites, or all `except` them. It only
 * narrows the advertiser's own placement (checked with brand safety); it never widens it.
 */
export function siteRuleAllows(campaign: SnapCampaign, site: SnapSite): boolean {
  const rules = campaign.rules;
  if (!rules || rules.mode === 'all') return true;
  return rules.mode === 'only' ? rules.siteIds.has(site.id) : !rules.siteIds.has(site.id);
}

/** The campaign's daily impression cap on this site (plan 18), or null when it has none. */
export const siteDailyCap = (campaign: SnapCampaign, site: SnapSite): number | null =>
  campaign.rules?.caps.get(site.id) ?? null;

/**
 * The campaign that takes this request first by a fixed share (plan 18), or null for the
 * auction. `draw` is 0–100: the unit's own shares are laid out first, then the site-wide ones.
 */
export function shareWinner(
  shares: readonly { campaignId: string; unitId: string | null; percent: number }[],
  unitId: string,
  draw: number,
): string | null {
  let upTo = 0;
  for (const pass of [unitId, null]) {
    for (const share of shares) {
      if (share.unitId !== pass) continue;
      upTo += share.percent;
      if (draw < upTo) return share.campaignId;
    }
  }
  return null;
}

export type BudgetRule = 'daily_budget' | 'total_budget' | 'wallet' | 'pacing';

/** Budgets, wallet and the even-pacing allowance (G6). Null = may serve. */
export function budgetBlock(
  campaign: SnapCampaign,
  state: BudgetState,
  now: Date,
): BudgetRule | null {
  const daily = campaign.dailyBudgetPaise * MICROS_PER_PAISE;
  if (state.daySpentMicros >= daily) return 'daily_budget';
  if (state.totalSpentMicros >= campaign.totalBudgetPaise * MICROS_PER_PAISE) return 'total_budget';
  if (state.walletMicros !== null && state.walletMicros <= 0) return 'wallet';
  if (state.daySpentMicros >= pacingAllowanceMicros(daily, campaign.pacing, now)) return 'pacing';
  return null;
}

/**
 * The banner sizes of an ad that fit the unit: listed by the unit and not wider than the slot
 * (when the tag sent its width). Biggest first.
 */
export function fittingBanners(ad: SnapAd, unit: SnapUnit, slotWidth: number | null): SnapBanner[] {
  return ad.banners
    .filter(
      (banner) =>
        banner.url &&
        unit.sizes.some((size) => size.width === banner.width && size.height === banner.height) &&
        (slotWidth === null || banner.width <= slotWidth),
    )
    .sort((a, b) => b.width * b.height - a.width * a.height);
}

/** Ads of a campaign that may show on this site and unit (brand safety and size). */
export function eligibleAds(
  campaign: SnapCampaign,
  site: SnapSite,
  unit: SnapUnit,
  snapshot: ServingSnapshot,
  slotWidth: number | null,
): SnapAd[] {
  return campaign.ads.filter((ad) => {
    if (snapshot.blockedDomains.has(ad.landingDomain.toLowerCase())) return false;
    if (!brandSafetyCheck(site, campaign, ad, snapshot.sensitiveCategories).allowed) return false;
    if (unit.format === 'video') {
      if (ad.video === null || !ad.video.url) return false;
      return unitVideoPlacement(unit) === VideoPlacement.Instream
        ? fitsInstream(ad.video, unit)
        : true;
    }
    if (unit.format === 'native') return ad.native !== null && Boolean(ad.native.imageSmallUrl);
    return fittingBanners(ad, unit, slotWidth).length > 0;
  });
}

/** Allowed difference from the unit's longest ad, as for uploads (encoders round lengths). */
const DURATION_TOLERANCE_MS = 500;

/**
 * In-stream rules (plan 14 V3, V9): a 16:9 video no longer than the unit's maximum, with an H.264
 * MP4 file a player can always play.
 */
export function fitsInstream(video: NonNullable<SnapAd['video']>, unit: SnapUnit): boolean {
  const maxSeconds = unit.video?.maxDurationSeconds ?? INSTREAM_RULES.defaultMaxDurationSeconds;
  if (video.aspectRatio !== INSTREAM_RULES.aspectRatio) return false;
  if (video.durationMs <= 0 || video.durationMs > maxSeconds * 1_000 + DURATION_TOLERANCE_MS)
    return false;
  return video.renditions.some(
    (rendition) => rendition.mime === 'video/mp4' && rendition.codec === 'h264',
  );
}
