/**
 * Choosing an ad for one request (SRV-01, SRV-02, SRV-07; plan 07 G3, G5, G9, G13). Reads only
 * the in-memory snapshot and Redis counters, never MongoDB on the hot path (the wallet counter is
 * loaded from MongoDB once when it is missing).
 */
import { createHash } from 'node:crypto';

import { z } from 'zod';

import { env } from '@/config/env';
import { hashIp } from '@/lib/crypto';
import { lookupIp } from '@/lib/geoip';
import { pageMatches } from '@/modules/interests/pageCache';
import {
  eventInterest,
  hasHandSetInterests,
  resolveInterests,
  type PageInterests,
} from '@/modules/interests/resolve';
import { capAllows, personKey } from '@/modules/targeting/frequencyCap';
import { parseDevice, type ClientHints } from '@/modules/targeting/device';
import { parseLanguages } from '@/modules/targeting/language';

import {
  budgetStates,
  countIpRequest,
  countServe,
  countUnitServe,
  ensureWalletCounter,
  perfOf,
} from './counters';
import {
  budgetBlock,
  campaignBlock,
  domainMatches,
  eligibleAds,
  fittingBanners,
  pageDomainOf,
  trafficBlock,
  type Visitor,
} from './eligibility';
import { ecpmPaise } from './ranking';
import { variantFor } from './split';
import {
  getSnapshot,
  type SnapAd,
  type SnapCampaign,
  type SnapSite,
  type SnapUnit,
} from './snapshot';
import { newImpressionId, signAdToken, type AdTokenPayload } from './token';

/**
 * Page title, meta description and meta keywords (plan 14 I6). The tag cuts them to 150, 300 and
 * 200 characters; longer ones (an older or edited tag) are cut here rather than refused, so the
 * page still gets an ad. Used in memory only: never stored or logged.
 */
const pageText = (max: number) =>
  z
    .string()
    .max(1_000)
    .transform((value) => value.slice(0, max))
    .optional();
export const PAGE_TEXT_LIMITS = { pt: 150, pd: 300, pk: 200 } as const;

/** What the tag sends (text/plain JSON, so no CORS preflight). Short keys keep the tag small. */
export const adRequestSchema = z.object({
  /** Site and unit public ids (data-site, data-unit). */
  s: z.string().trim().min(4).max(40),
  u: z.string().trim().min(4).max(40),
  /** Page URL: origin + path (the tag sends no query string or hash since plan 14 I6). */
  url: z.string().max(2_000).optional(),
  pt: pageText(PAGE_TEXT_LIMITS.pt),
  pd: pageText(PAGE_TEXT_LIMITS.pd),
  pk: pageText(PAGE_TEXT_LIMITS.pk),
  /** Slot width in CSS pixels (responsive units). */
  w: z.number().int().min(0).max(10_000).optional(),
  /** navigator.languages. */
  l: z.array(z.string().max(35)).max(10).optional(),
  /** First-party id the tag keeps in localStorage (frequency cap). */
  fp: z.string().max(64).optional(),
  /** Bot signals: navigator.webdriver, headless hints. */
  wd: z.boolean().optional(),
  hl: z.boolean().optional(),
  /** `?adspherio_test=1` on the page: a test ad, never billed (TAG-07). */
  test: z.boolean().optional(),
});
export type AdRequest = z.infer<typeof adRequestSchema>;

export interface RequestMeta {
  ip: string;
  userAgent: string;
  acceptLanguage?: string | undefined;
  hints?: ClientHints;
}

export interface BannerCreative {
  url: string;
  width: number;
  height: number;
  alt: string;
}

export interface VideoCreative {
  url: string;
  posterUrl: string | null;
  durationMs: number;
  width: number;
  height: number;
  skippable: boolean;
  skipAfterSeconds: number;
  ctaText: string | null;
  companion: BannerCreative | null;
}

export type AdResponse =
  | {
      fill: true;
      kind: 'paid' | 'test' | 'house';
      format: 'banner' | 'video';
      /** Signed token for events (absent for house ads, which are never tracked). */
      token: string | null;
      clickUrl: string;
      banner?: BannerCreative;
      video?: VideoCreative;
      /** Viewability and CPV rules for the tag. */
      rules: { viewableMs: number; cpvViewSeconds: number };
    }
  | {
      fill: false;
      noFill: { behavior: 'collapse' | 'blank' | 'fallback_html'; html: string | null };
      /** Why, for `?adspherio_debug=1` (no private data). */
      reason: string;
    };

const adServerUrl = () => (env.AD_SERVER_URL ?? env.API_PUBLIC_URL).replace(/\/+$/, '');
const clickUrlFor = (token: string) =>
  `${adServerUrl()}/ad/v1/click?t=${encodeURIComponent(token)}`;
const VIEWABLE_MS = { banner: 1_000, video: 2_000 } as const;

const noFill = (unit: SnapUnit | undefined, reason: string, allowFallback = true): AdResponse => ({
  fill: false,
  noFill:
    unit && allowFallback
      ? { behavior: unit.noFill.behavior, html: unit.noFill.fallbackHtml }
      : { behavior: 'collapse', html: null },
  reason,
});

/** Random order, then highest eCPM first (ties stay random). */
function rankCampaigns<T extends { ecpm: number }>(items: T[], random: () => number): T[] {
  const shuffled = items
    .map((item) => ({ item, r: random() }))
    .sort((a, b) => a.r - b.r)
    .map(({ item }) => item);
  return shuffled.sort((a, b) => b.ecpm - a.ecpm);
}

/** House ad (G9): "Advertise with Adspherio" for the unit's biggest size that fits. */
function houseAd(unit: SnapUnit, slotWidth: number | null): AdResponse | null {
  if (unit.format !== 'banner') return null;
  const size = [...unit.sizes]
    .filter((item) => slotWidth === null || item.width <= slotWidth)
    .sort((a, b) => b.width * b.height - a.width * a.height)[0];
  if (!size) return null;
  return {
    fill: true,
    kind: 'house',
    format: 'banner',
    token: null,
    clickUrl: `${env.PUBLIC_SITE_URL}/advertisers?utm_source=house_ad&utm_medium=display`,
    banner: {
      url: `${adServerUrl()}/ad/v1/house/${size.width}x${size.height}.svg`,
      width: size.width,
      height: size.height,
      alt: 'Advertise with Adspherio',
    },
    rules: { viewableMs: VIEWABLE_MS.banner, cpvViewSeconds: 0 },
  };
}

interface Choice {
  campaign: SnapCampaign | null;
  ad: SnapAd | null;
  banner: BannerCreative | null;
}

function creativeOf(ad: SnapAd, unit: SnapUnit, slotWidth: number | null) {
  if (unit.format === 'video' && ad.video) {
    const companion = ad.video.companion;
    const video: VideoCreative = {
      ...ad.video,
      companion: companion
        ? {
            url: companion.url,
            width: companion.width,
            height: companion.height,
            alt: ad.altText ?? '',
          }
        : null,
    };
    return { video, size: `${ad.video.width}x${ad.video.height}` };
  }
  const banner = fittingBanners(ad, unit, slotWidth)[0];
  if (!banner) return null;
  return {
    banner: { url: banner.url, width: banner.width, height: banner.height, alt: ad.altText ?? '' },
    size: `${banner.width}x${banner.height}`,
  };
}

/** A test creative (TAG-07): the publisher's own install check. Never billed. */
function testAd(
  unit: SnapUnit,
  site: SnapSite,
  slotWidth: number | null,
  base: Omit<AdTokenPayload, 'c' | 'a' | 'v' | 'm' | 'b' | 'k' | 'z' | 'x' | 'e'>,
): AdResponse | null {
  const house = houseAd(unit, slotWidth);
  if (!house?.fill || !house.banner) return null;
  const token = signAdToken({
    ...base,
    c: '',
    a: '',
    v: '',
    m: 'cpm',
    b: 0,
    k: 'test',
    z: `${house.banner.width}x${house.banner.height}`,
  });
  return {
    ...house,
    kind: 'test',
    token,
    clickUrl: clickUrlFor(token),
    banner: {
      ...house.banner,
      url: `${house.banner.url}?test=1`,
      alt: `Test ad for ${site.domain}`,
    },
  };
}

/**
 * The page's interests (plan 14 I4, I5). Hand-set unit or site lists win and skip the page match;
 * otherwise the page cache is read and, as this request passed every traffic, IP and domain check,
 * may be written (S5).
 */
async function pageInterestsOf(
  request: AdRequest,
  site: SnapSite,
  unit: SnapUnit,
): Promise<PageInterests> {
  const input = {
    unitInterests: unit.interests,
    siteInterests: site.interests,
    primaryCategory: site.primaryCategory,
    secondaryCategory: site.secondaryCategory,
  };
  if (hasHandSetInterests(input)) return resolveInterests({ ...input, pageMatches: [] });
  const matches = await pageMatches(
    site.id,
    request.url,
    { title: request.pt, description: request.pd, keywords: request.pk },
    { write: true },
  );
  return resolveInterests({ ...input, pageMatches: matches });
}

/**
 * Picks the ad for one request. `random` is injectable for tests. Every path answers; errors in
 * Redis or the snapshot are left to the caller, which answers "no ad".
 */
export async function decide(
  request: AdRequest,
  meta: RequestMeta,
  now = new Date(),
  random: () => number = Math.random,
): Promise<AdResponse> {
  const snapshot = await getSnapshot();
  const unit = snapshot.units.get(request.u);
  const site = snapshot.sites.get(request.s);
  if (!unit || !site || unit.siteId !== site.id) return noFill(undefined, 'unknown_unit');

  const pageDomain = pageDomainOf(request.url);
  if (!domainMatches(pageDomain, site.domain)) return noFill(unit, 'domain_mismatch', false);

  await countServe('request', now);
  const block = trafficBlock(snapshot, {
    ip: meta.ip,
    userAgent: meta.userAgent,
    webdriver: request.wd === true,
    headless: request.hl === true,
  });
  if (block) return noFill(unit, block, false);
  const ipHash = hashIp(meta.ip);
  if ((await countIpRequest(ipHash, now)) > snapshot.fraud.maxAdRequestsPerIpPerMinute)
    return noFill(unit, 'ip_rate_limit', false);

  const slotWidth = request.w && request.w > 0 ? request.w : null;
  const person = personKey(request.fp, meta.ip, meta.userAgent);
  const selfTraffic = snapshot.publisherIpHashes.get(site.publisherId)?.has(ipHash) === true;
  const base = {
    i: newImpressionId(),
    u: unit.id,
    s: site.id,
    p: site.publisherId,
    t: now.getTime(),
    h: ipHash.slice(0, 12),
    f: unit.format,
    q: person,
    ...(selfTraffic ? { o: 1 as const } : {}),
  };
  const rules = {
    viewableMs: VIEWABLE_MS[unit.format],
    cpvViewSeconds: snapshot.business.cpvViewSeconds,
  };

  if (request.test) {
    return testAd(unit, site, slotWidth, base) ?? noFill(unit, 'test_no_size');
  }
  // Before approval the code can be tested, but no paid or house ad is shown.
  if (site.testOnly) return noFill(unit, 'site_not_approved');
  const unitRef = { unitId: unit.id, siteId: site.id, publisherId: site.publisherId };
  await countUnitServe('request', unitRef, now);

  const page = await pageInterestsOf(request, site, unit);
  const interestRule = snapshot.business.interestTargetingEnabled;
  const visitor: Visitor = {
    location: await lookupIp(meta.ip),
    device: parseDevice(meta.userAgent, meta.hints),
    languages: parseLanguages(request.l, meta.acceptLanguage),
    interests: page.interests,
  };

  // 1. Targeting and brand safety (no I/O).
  const candidates: { campaign: SnapCampaign; ads: SnapAd[] }[] = [];
  for (const campaign of snapshot.campaigns) {
    if (campaignBlock(campaign, unit, visitor, now, interestRule)) continue;
    const ads = eligibleAds(campaign, site, unit, snapshot, slotWidth);
    if (ads.length > 0) candidates.push({ campaign, ads });
  }

  // 2. Budgets, wallet and pacing (one Redis round trip, plus a load for missing wallets).
  let choice: Choice = { campaign: null, ad: null, banner: null };
  if (candidates.length > 0) {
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
    const open = candidates.filter(({ campaign }) => {
      const state = states.get(campaign.id);
      return state !== undefined && budgetBlock(campaign, state, now) === null;
    });

    // 3. Ranking by eCPM, then the frequency cap from the top down.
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
    for (const candidate of ranked) {
      if (!(await capAllows(candidate.campaign.id, person, candidate.campaign.frequencyCap)))
        continue;
      const experiment = candidate.campaign.experiment;
      if (experiment) {
        // A/B test (ABT-02, plan 13 D6): the person's own variant, the same on every request.
        // When it cannot show here (brand safety or slot size), the campaign is skipped instead of
        // showing another variant, so the split stays even.
        const variantId = variantFor(experiment, person);
        const ad = candidate.ads.find((item) => item.id === variantId);
        if (!ad) continue;
        choice = { campaign: candidate.campaign, ad, banner: null };
        break;
      }
      // Rotate evenly among the campaign's eligible ads (CRE-03).
      const ad = candidate.ads[Math.floor(random() * candidate.ads.length)] ?? candidate.ads[0]!;
      choice = { campaign: candidate.campaign, ad, banner: null };
      break;
    }
  }

  if (!choice.campaign || !choice.ad) {
    if (unit.noFill.behavior === 'blank' && snapshot.business.houseAdsEnabled) {
      const house = houseAd(unit, slotWidth);
      if (house) {
        await countServe('house', now);
        await countUnitServe('house', unitRef, now);
        return house;
      }
    }
    return noFill(unit, candidates.length === 0 ? 'no_eligible_ads' : 'no_budget');
  }

  const creative = creativeOf(choice.ad, unit, slotWidth);
  if (!creative) return noFill(unit, 'no_size');
  const experiment = choice.campaign.experiment;
  const token = signAdToken({
    ...base,
    c: choice.campaign.id,
    a: choice.ad.id,
    v: choice.campaign.advertiserId,
    m: choice.campaign.pricingModel,
    b: choice.campaign.bidPaise,
    k: 'paid',
    z: creative.size,
    // The variant's experiment and epoch go on every event of this impression (plan 13 D7).
    ...(experiment ? { x: experiment.id, e: experiment.epoch } : {}),
    // The page's interest for reports (plan 14 I10); campaign interests count only while the
    // interest rule is on.
    n: eventInterest(interestRule ? choice.campaign.interests : [], page),
  });
  await countServe('filled', now);
  await countUnitServe('filled', unitRef, now);
  return {
    fill: true,
    kind: 'paid',
    format: unit.format,
    token,
    clickUrl: clickUrlFor(token),
    ...('banner' in creative ? { banner: creative.banner } : { video: creative.video }),
    rules,
  };
}

/** Short hash of a user agent for events (privacy: never the raw string). */
export const uaHash = (userAgent: string) =>
  createHash('sha256').update(userAgent).digest('base64url').slice(0, 16);
