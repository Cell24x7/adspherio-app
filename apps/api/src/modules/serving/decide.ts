/**
 * Answering one ad request (SRV-01, SRV-02, SRV-07, NAT-02; plan 07 G3, G5, G9, G13; plan 14 N9,
 * N10, N14). The traffic checks run here; choosing the ads is `pickAds` (pick.ts). Reads only the
 * in-memory snapshot and Redis counters, never MongoDB on the hot path (the wallet counter is
 * loaded from MongoDB once when it is missing).
 */
import { createHash } from 'node:crypto';

import { VideoPlacement } from '@adspherio/shared';
import { z } from 'zod';

import { hashIp } from '@/lib/crypto';
import { lookupIp } from '@/lib/geoip';
import { pageMatches } from '@/modules/interests/pageCache';
import {
  hasHandSetInterests,
  resolveInterests,
  type PageInterests,
} from '@/modules/interests/resolve';
import { personKey } from '@/modules/targeting/frequencyCap';
import { parseDevice, type ClientHints } from '@/modules/targeting/device';
import { parseLanguages } from '@/modules/targeting/language';

import {
  VIEWABLE_MS,
  creativeOf,
  houseAd,
  nativeCardOf,
  paidToken,
  testAd,
  testNative,
  type AdResponse,
  type NativeCard,
} from './answers';
import { countIpRequest, countServe, countUnitServe } from './counters';
import {
  domainMatches,
  pageDomainOf,
  trafficBlock,
  unitVideoPlacement,
  type Visitor,
} from './eligibility';
import { pickAds, type PickedAd } from './pick';
import { getSnapshot, type SnapSite, type SnapUnit } from './snapshot';
import { newImpressionId } from './token';
import { clickUrlFor } from './urls';

export type {
  AdResponse,
  BannerCreative,
  NativeAnswer,
  NativeCard,
  VideoCreative,
} from './answers';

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

const noFill = (unit: SnapUnit | undefined, reason: string, allowFallback = true): AdResponse => ({
  fill: false,
  noFill:
    unit && allowFallback
      ? { behavior: unit.noFill.behavior, html: unit.noFill.fallbackHtml }
      : { behavior: 'collapse', html: null },
  reason,
});

/**
 * The page's interests (plan 14 I4, I5). Hand-set unit or site lists win and skip the page match;
 * otherwise the page cache is read and, as this request passed every traffic, IP and domain check,
 * it votes for the page's value (S5, security review M2).
 */
async function pageInterestsOf(
  request: AdRequest,
  site: SnapSite,
  unit: SnapUnit,
  ipHash: string,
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
    // The visitor votes for the page's value (review M2); only the keyed IP hash is used.
    { write: true, voter: ipHash },
  );
  return resolveInterests({ ...input, pageMatches: matches });
}

/**
 * Picks the ad (or, for a native unit, up to its count of ads) for one request. `random` is
 * injectable for tests. Every path answers; errors in Redis or the snapshot are left to the
 * caller, which answers "no ad".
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
  // App units are served to the SDK only (plan 15 R5).
  if (site.kind === 'app') return noFill(undefined, 'app_unit');
  // In-stream units are served through VAST only (plan 14 V1).
  if (unit.format === 'video' && unitVideoPlacement(unit) === VideoPlacement.Instream)
    return noFill(undefined, 'instream_unit');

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

  // Native ads switched off (plan 14 S7): native units answer "no ad", test cards included.
  const native = unit.format === 'native' ? unit.native : null;
  if (unit.format === 'native' && (!native || !snapshot.business.nativeAdsEnabled))
    return noFill(unit, native ? 'native_disabled' : 'no_native_settings');

  if (request.test) {
    if (native)
      return {
        fill: true,
        kind: 'test',
        format: 'native',
        token: null,
        clickUrl: null,
        native: testNative(site, native, base),
        rules,
      };
    return testAd(unit, site, slotWidth, base) ?? noFill(unit, 'test_no_size');
  }
  // Before approval the code can be tested, but no paid or house ad is shown.
  if (site.testOnly) return noFill(unit, 'site_not_approved');
  const unitRef = { unitId: unit.id, siteId: site.id, publisherId: site.publisherId };
  await countUnitServe('request', unitRef, now);

  const page = await pageInterestsOf(request, site, unit, ipHash);
  const interestRule = snapshot.business.interestTargetingEnabled;
  const visitor: Visitor = {
    location: await lookupIp(meta.ip),
    device: parseDevice(meta.userAgent, meta.hints),
    languages: parseLanguages(request.l, meta.acceptLanguage),
    interests: page.interests,
  };

  const { picks, eligible } = await pickAds(
    { snapshot, site, unit, visitor, person, slotWidth, now, random, interestRule },
    native ? native.count : 1,
  );

  if (picks.length === 0) {
    if (unit.noFill.behavior === 'blank' && snapshot.business.houseAdsEnabled) {
      const house = houseAd(unit, slotWidth);
      if (house) {
        await countServe('house', now);
        await countUnitServe('house', unitRef, now);
        return house;
      }
    }
    return noFill(unit, eligible === 0 ? 'no_eligible_ads' : 'no_budget');
  }

  /** The signed token of one picked ad; each native card gets its own impression id (N10). */
  const tokenFor = (pick: PickedAd, size: string, impressionId: string) =>
    paidToken(base, pick, size, impressionId, page, interestRule);

  if (native) {
    const ads = picks.map((pick): NativeCard =>
      nativeCardOf(pick, tokenFor(pick, `native:${native.layout}`, newImpressionId())),
    );
    // One answer, however many cards: fill rate counts answers (each card bills on its own).
    await countServe('filled', now);
    await countUnitServe('filled', unitRef, now);
    return {
      fill: true,
      kind: 'paid',
      format: 'native',
      token: null,
      clickUrl: null,
      native: {
        layout: native.layout,
        label: native.label,
        title: native.title,
        css: native.css,
        ads,
      },
      rules,
    };
  }

  const choice = picks[0]!;
  const creative = creativeOf(choice.ad, unit, slotWidth);
  if (!creative) return noFill(unit, 'no_size');
  const token = tokenFor(choice, creative.size, base.i);
  await countServe('filled', now);
  await countUnitServe('filled', unitRef, now);
  return {
    fill: true,
    kind: 'paid',
    format: unit.format === 'video' ? 'video' : 'banner',
    token,
    clickUrl: clickUrlFor(token),
    ...('banner' in creative ? { banner: creative.banner } : { video: creative.video }),
    rules,
  };
}

/** Short hash of a user agent for events (privacy: never the raw string). */
export const uaHash = (userAgent: string) =>
  createHash('sha256').update(userAgent).digest('base64url').slice(0, 16);
