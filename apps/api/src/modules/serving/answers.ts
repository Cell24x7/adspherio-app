/**
 * Answer builders shared by the tag's `/ad/v1/request` (decide.ts) and the SDK's
 * `/ad/v1/app/request` (appDecide.ts), so web and app answers cannot drift (plan 15 R3): the
 * creative of a picked ad, house and test creatives, test native cards, the native card of a
 * picked ad and the signed token of a paid pick. Moved out of decide.ts without a change in
 * behaviour (the serving tests prove it).
 */
import { env } from '@/config/env';
import { eventInterest, type PageInterests } from '@/modules/interests/resolve';

import { fittingBanners } from './eligibility';
import type { PickedAd } from './pick';
import type { SnapAd, SnapNativeUnit, SnapSite, SnapUnit } from './snapshot';
import { newImpressionId, signAdToken, type AdTokenPayload } from './token';
import { adServerUrl, clickUrlFor } from './urls';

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

/** One native ad (plan 14 N10): its own impression id, signed token and click URL. */
export interface NativeCard {
  token: string;
  clickUrl: string;
  headline: string;
  body: string;
  brandName: string;
  ctaLabel: string;
  /** 1200×628 and its 600×314 copy. */
  imageUrl: string;
  imageSmallUrl: string;
  /** 300×300 copy of the square image, when the ad has one. */
  squareUrl: string | null;
  /** 96×96 copy of the logo. */
  logoUrl: string;
}

export interface NativeAnswer {
  layout: SnapNativeUnit['layout'];
  label: SnapNativeUnit['label'];
  title: string | null;
  /** The unit's sanitised CSS (N8); the tag adds it inside the shadow root. */
  css: string | null;
  ads: NativeCard[];
}

/** Viewability and CPV rules for the tag. */
export interface TagRules {
  viewableMs: number;
  cpvViewSeconds: number;
}

/** A banner or video ad (or a house or test banner). */
export interface CreativeAnswer {
  fill: true;
  kind: 'paid' | 'test' | 'house';
  format: 'banner' | 'video';
  /** Signed token for events (absent for house ads, which are never tracked). */
  token: string | null;
  clickUrl: string;
  banner?: BannerCreative;
  video?: VideoCreative;
  /** Viewability and CPV rules for the tag. */
  rules: TagRules;
}

/** Native cards (plan 14 N10). The tokens and click URLs are per card, never for the answer. */
export interface NativeAdAnswer {
  fill: true;
  kind: 'paid' | 'test';
  format: 'native';
  token: null;
  clickUrl: null;
  /** One to four cards, each tracked and billed on its own. */
  native: NativeAnswer;
  rules: TagRules;
}

export type AdResponse =
  | NativeAdAnswer
  | CreativeAnswer
  | {
      fill: false;
      noFill: { behavior: 'collapse' | 'blank' | 'fallback_html'; html: string | null };
      /** Why, for `?adspherio_debug=1` (no private data). */
      reason: string;
    };

/** Native cards follow the banner rule (plan 14 N13). */
export const VIEWABLE_MS = { banner: 1_000, video: 2_000, native: 1_000 } as const;

/** House ad (G9): "Advertise with Adspherio" for the unit's biggest size that fits. */
export function houseAd(unit: SnapUnit, slotWidth: number | null): CreativeAnswer | null {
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

export function creativeOf(ad: SnapAd, unit: SnapUnit, slotWidth: number | null) {
  if (unit.format === 'video' && ad.video) {
    const { companion, aspectRatio: _ratio, renditions: _files, ...shown } = ad.video;
    const video: VideoCreative = {
      ...shown,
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

export type TokenBase = Omit<AdTokenPayload, 'c' | 'a' | 'v' | 'm' | 'b' | 'k' | 'z' | 'x' | 'e'>;

/** A test creative (TAG-07): the publisher's own install check. Never billed. */
export function testAd(
  unit: SnapUnit,
  site: SnapSite,
  slotWidth: number | null,
  base: TokenBase,
): CreativeAnswer | null {
  const house = houseAd(unit, slotWidth);
  if (!house?.banner) return null;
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
 * Test native cards (plan 14 N14): as many as the unit shows, each with its own test token (never
 * billed), pointing at the test image.
 */
export function testNative(site: SnapSite, native: SnapNativeUnit, base: TokenBase): NativeAnswer {
  const image = `${adServerUrl()}/ad/v1/house/native.svg?test=1`;
  const ads = Array.from({ length: native.count }, (): NativeCard => {
    const token = signAdToken({
      ...base,
      i: newImpressionId(),
      c: '',
      a: '',
      v: '',
      m: 'cpm',
      b: 0,
      k: 'test',
      z: `native:${native.layout}`,
    });
    return {
      token,
      clickUrl: clickUrlFor(token),
      headline: 'Test ad: your native unit works',
      body: `Adspherio native ads will show here on ${site.domain}, in your page's own style.`,
      brandName: 'Adspherio',
      ctaLabel: 'Learn more',
      imageUrl: image,
      imageSmallUrl: image,
      squareUrl: null,
      logoUrl: `${adServerUrl()}/ad/v1/house/native-logo.svg?test=1`,
    };
  });
  return { layout: native.layout, label: native.label, title: native.title, css: native.css, ads };
}

/**
 * The signed token of one picked ad (each native card gets its own impression id, N10): the
 * campaign, ad, price and A/B test of the pick on the request's base, and the page's interest
 * (plan 14 I10; campaign interests count only while the interest rule is on).
 */
export function paidToken(
  base: TokenBase,
  { campaign, ad }: PickedAd,
  size: string,
  impressionId: string,
  page: PageInterests,
  interestRule: boolean,
): string {
  const experiment = campaign.experiment;
  return signAdToken({
    ...base,
    i: impressionId,
    c: campaign.id,
    a: ad.id,
    v: campaign.advertiserId,
    m: campaign.pricingModel,
    b: campaign.bidPaise,
    k: 'paid',
    z: size,
    // The variant's experiment and epoch go on every event of this impression (plan 13 D7).
    ...(experiment ? { x: experiment.id, e: experiment.epoch } : {}),
    n: eventInterest(interestRule ? campaign.interests : [], page),
  });
}

/** The native card of a picked ad with its own token (plan 14 N10). */
export function nativeCardOf(pick: PickedAd, token: string): NativeCard {
  const card = pick.ad.native!;
  return {
    token,
    clickUrl: clickUrlFor(token),
    headline: card.headline,
    body: card.body,
    brandName: card.brandName,
    ctaLabel: card.ctaLabel,
    imageUrl: card.imageUrl,
    imageSmallUrl: card.imageSmallUrl,
    squareUrl: card.squareUrl,
    logoUrl: card.logoUrl,
  };
}
