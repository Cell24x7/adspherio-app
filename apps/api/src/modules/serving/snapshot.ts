/**
 * Serving snapshot (SRV-03, plan 07 G2): everything the ad server needs, kept in memory, so
 * choosing an ad never queries MongoDB. Rebuilt every 30 seconds, and at once when any process
 * publishes `serving:changed` on Redis (the models below publish it on every write).
 */
import {
  AccountStatus,
  AdStatus,
  CampaignStatus,
  SOCIAL_CHANNELS,
  DEFAULT_VIDEO_PLACEMENTS,
  ExperimentStatus,
  InventoryChannel,
  LEGACY_CHANNELS,
  SiteKind,
  SiteStatus,
  VideoPlacement,
  interestsOfCategories,
  isInterestSlug,
  nativeCtaLabel,
  sanitiseNativeCss,
  type AdFormat,
  type AppPlatform,
  type AutoAdPosition,
  type BusinessSettings,
  type DayPart,
  type FraudSettings,
  type InstreamPosition,
  type InterestSlug,
  type NativeLabel,
  type NativeLayout,
  type PlacementSiteMode,
} from '@adspherio/shared';
import { trusted } from 'mongoose';

import { decryptField } from '@/lib/crypto';
import { logger } from '@/lib/logger';
import { AdModel } from '@/modules/ads/ad.model';
import { SessionModel } from '@/modules/auth/session.model';
import { CampaignModel } from '@/modules/campaigns/campaign.model';
import { CategoryModel } from '@/modules/categories/category.model';
import { ExperimentModel } from '@/modules/experiments/experiment.model';
import { BlocklistModel } from '@/modules/fraud/blocklist.model';
import { CampaignPlacementModel } from '@/modules/placements/placement.model';
import { getSettings } from '@/modules/settings/settings.service';
import { AdUnitModel } from '@/modules/sites/adUnit.model';
import { SiteModel } from '@/modules/sites/site.model';
import { UserModel } from '@/modules/users/user.model';

import { onServingChanged } from './changes';
import { compileGeo, type CompiledGeo } from './geoMatch';
import { IpRangeSet } from './ipRanges';

/**
 * A native unit's stored CSS, checked again with today's sanitiser (security review H1, M1): CSS
 * saved under older, looser rules is not served (the unit shows with its default look) until the
 * publisher saves CSS that passes. Its re-written form is served.
 */
export function servedCss(css: string | null | undefined): string | null {
  if (!css) return null;
  const checked = sanitiseNativeCss(css);
  return checked.errors.length === 0 && checked.css ? checked.css : null;
}

/** What the app ad server needs of an app (plan 15 R4, R5, R9). */
export interface SnapApp {
  platform: AppPlatform;
  /** The bundle the SDK must send (R5); null until the store gave it (iOS). */
  bundleId: string | null;
  /** The active app keys, decrypted (R4): a request is signed with one of them. */
  keys: string[];
  /** Device location for targeting (R9). */
  shareLocation: boolean;
}

export interface SnapSite {
  id: string;
  publicId: string;
  publisherId: string;
  /** `web` or `app` (plan 15 P1). */
  kind: SiteKind;
  /** Websites: the domain. Apps: the developer domain, or '' while not known. */
  domain: string;
  primaryCategory: string;
  secondaryCategory: string | null;
  categoryRules: { blocked: string[]; allowedSensitive: string[] };
  blockedAdvertiserDomains: string[];
  /** Verified or waiting for approval: only test ads (PUB-04), never paid ones. */
  testOnly: boolean;
  /** Hand-set interests (plan 14 I7); empty = automatic. */
  interests: InterestSlug[];
  /** Interests of the primary and second category, primary first (plan 14 I2). */
  categoryInterests: InterestSlug[];
  /** Apps only (null for websites). */
  app: SnapApp | null;
  /**
   * Fixed shares of this site's ad requests (plan 18), of campaigns in the snapshot: the shares
   * of one unit first, then the site-wide ones (`unitId` null), each in campaign id order.
   * Empty for almost every site; then serving draws no extra random number.
   */
  shares: SnapShare[];
  /**
   * Auto ads (plan 19): the spaces the site script places by itself, oldest first. Empty for apps
   * and for websites whose auto ads the super admin turned off.
   */
  autoSlots: SnapAutoSlot[];
}

/** One auto ad space (plan 19), as `GET /ad/v1/auto` sends it to the site script. */
export interface SnapAutoSlot {
  /** The unit's public id. */
  u: string;
  /** The position. */
  p: AutoAdPosition;
  /** `in_content`: after this paragraph. */
  n?: number;
  /** `before_selector` / `after_selector`: the CSS selector. */
  sel?: string;
}

/** One campaign's fixed share of a site, or of one unit of it (plan 18). */
export interface SnapShare {
  campaignId: string;
  unitId: string | null;
  percent: number;
}

/** The super admin's rules of a campaign (plan 18); null on a campaign without rules. */
export interface SnapPlacementRules {
  mode: PlacementSiteMode;
  /** The sites of `only` or `except` (database ids). */
  siteIds: Set<string>;
  /** Site id → the most impressions a day (IST) on that site. */
  caps: Map<string, number>;
}

/** Native unit settings (plan 14 N7); `css` is the sanitised CSS (N8). */
export interface SnapNativeUnit {
  layout: NativeLayout;
  count: number;
  label: NativeLabel;
  title: string | null;
  css: string | null;
}

/** In-stream video unit settings (VST-01, plan 14 V1, S1). */
export interface SnapVideoUnit {
  placement: VideoPlacement;
  /** In-stream only (null for outstream units). */
  position: InstreamPosition | null;
  /** Null = the ad cannot be skipped (or an outstream unit). */
  skipAfterSeconds: number | null;
  /** Longest in-stream ad in seconds (null for outstream units). */
  maxDurationSeconds: number | null;
}

export interface SnapUnit {
  id: string;
  publicId: string;
  siteId: string;
  format: AdFormat;
  sizes: { width: number; height: number }[];
  noFill: { behavior: 'collapse' | 'blank' | 'fallback_html'; fallbackHtml: string | null };
  /** Hand-set interests (plan 14 I7): win over the site's; empty = the site's, or automatic. */
  interests: InterestSlug[];
  /** Native units only (S1); null for banner and video units. */
  native: SnapNativeUnit | null;
  /** Video units only (S1); a video unit without settings is outstream. Null for the others. */
  video: SnapVideoUnit | null;
  /** Where the unit is: a website or an app (from its site, plan 15 R18). */
  channel: InventoryChannel;
  /** App interstitial units only (plan 15 U3); null for every other unit. */
  interstitial: { minIntervalSeconds: number } | null;
}

/** One file of a video ad (plan 14 V9): the upload or its 720p H.264 copy. */
export interface SnapRendition {
  url: string;
  /** `video/mp4` or `video/webm`. */
  mime: string;
  /** ffprobe codec name: `h264`, `vp8` or `vp9`. */
  codec: string;
  width: number;
  height: number;
  /** Average bitrate in kbit/s (file size ÷ length), 0 when unknown. */
  bitrateKbps: number;
  bytes: number;
}

/** What a native card shows (plan 14 N2, N10). Image URLs are always our storage's. */
export interface SnapNative {
  headline: string;
  body: string;
  brandName: string;
  ctaLabel: string;
  /** 1200×628, its 600×314 copy, the square copy (300×300) and the logo copy (96×96). */
  imageUrl: string;
  imageSmallUrl: string;
  squareUrl: string | null;
  logoUrl: string;
}

export interface SnapBanner {
  sizeKey: string;
  width: number;
  height: number;
  url: string;
}

export interface SnapAd {
  id: string;
  /** The advertiser's name for the ad (VAST AdTitle, escaped). */
  name: string;
  categorySlug: string;
  landingDomain: string;
  landingUrl: string;
  altText: string | null;
  banners: SnapBanner[];
  video: {
    url: string;
    posterUrl: string | null;
    durationMs: number;
    width: number;
    height: number;
    skippable: boolean;
    skipAfterSeconds: number;
    ctaText: string | null;
    companion: SnapBanner | null;
    /** `16:9`, `9:16` or `1:1` (in-stream needs 16:9, V3); null when unknown. */
    aspectRatio: string | null;
    /** Every file of the ad, H.264 MP4 up to 720p first (V9). */
    renditions: SnapRendition[];
  } | null;
  /** Native ads only (S1). */
  native: SnapNative | null;
}

/** A running A/B test of a campaign (ABT-02, plan 13 D6). */
export interface SnapExperiment {
  id: string;
  epoch: number;
  /** The variants that can be served now, in label order (A, B, C). */
  adIds: string[];
}

export interface SnapCampaign {
  id: string;
  advertiserId: string;
  format: AdFormat;
  pricingModel: 'cpm' | 'cpc' | 'cpv';
  bidPaise: number;
  dailyBudgetPaise: number;
  totalBudgetPaise: number;
  pacing: 'even' | 'asap';
  startAt: number | null;
  endAt: number | null;
  dayParts: DayPart[];
  placement: {
    type: 'all' | 'categories' | 'sites';
    categorySlugs: string[];
    siteIds: string[];
    excludedCategorySlugs: string[];
  };
  devices: string[];
  os: string[];
  languages: string[];
  frequencyCap: { count: number; periodHours: number } | null;
  /** Include only (plan 14 I8, I9): the page must have one of them. Empty = every page. */
  interests: InterestSlug[];
  /** Video campaigns: outstream, instream or both (plan 14 V2, S1). */
  videoPlacements: VideoPlacement[];
  /** Websites, apps or both (plan 15 R18); campaigns saved before M13 show on websites. */
  channels: InventoryChannel[];
  geo: CompiledGeo;
  /** While an A/B test runs, only its servable variants. */
  ads: SnapAd[];
  /** The running A/B test, if any; null when none runs (or it is paused). */
  experiment: SnapExperiment | null;
  /** The super admin's placement rules (plan 18); null = automatic. */
  rules: SnapPlacementRules | null;
}

export interface ServingSnapshot {
  builtAt: number;
  /** By public id (the tag sends public ids). */
  sites: Map<string, SnapSite>;
  units: Map<string, SnapUnit>;
  /** By database id (tokens carry database ids). */
  sitesById: Map<string, SnapSite>;
  unitsById: Map<string, SnapUnit>;
  campaigns: SnapCampaign[];
  campaignsById: Map<string, SnapCampaign>;
  /** Ad id → landing URL and campaign, for click redirects. */
  adsById: Map<string, { landingUrl: string; campaignId: string; appendClickId: boolean }>;
  sensitiveCategories: Set<string>;
  blockedIps: IpRangeSet;
  datacenterIps: IpRangeSet;
  blockedUserAgents: string[];
  blockedDomains: Set<string>;
  /** Publisher id → IP hashes of their logins in the last 30 days (FRD-04). */
  publisherIpHashes: Map<string, Set<string>>;
  business: BusinessSettings;
  fraud: FraudSettings;
}

const REFRESH_MS = 30_000;
const SELF_TRAFFIC_DAYS = 30;

/** A stored interest list; lists saved before INT-01 are missing (lean reads skip defaults). */
const interestList = (list: readonly string[] | null | undefined): InterestSlug[] =>
  (list ?? []).filter(isInterestSlug);

/** An auto space as the site script gets it (plan 19): only what the position needs. */
function autoSlotOf(
  publicId: string,
  auto: { position: string; paragraph?: number | null; selector?: string | null },
): SnapAutoSlot {
  const position = auto.position as AutoAdPosition;
  return {
    u: publicId,
    p: position,
    ...(position === 'in_content' ? { n: auto.paragraph ?? 2 } : {}),
    ...((position === 'before_selector' || position === 'after_selector') && auto.selector
      ? { sel: auto.selector }
      : {}),
  };
}

type StoredFile = { url?: string | null; mime: string; bytes: number } | null | undefined;

/**
 * The files of a ready video ad (plan 14 V9), H.264 MP4 up to 720p first. The 720p copy is made
 * for every upload that is not H.264 or is taller than 720 (media.service), so every ready ad has
 * at least one H.264 MP4. The copy keeps the aspect ratio with an even width.
 */
export function videoRenditions(video: {
  file: StoredFile;
  transcoded?: StoredFile;
  codec?: string | null;
  size?: { width: number; height: number } | null;
  durationMs?: number | null;
}): SnapRendition[] {
  const width = video.size?.width ?? 0;
  const height = video.size?.height ?? 0;
  const seconds = (video.durationMs ?? 0) / 1_000;
  const kbps = (bytes: number) => (seconds > 0 ? Math.round((bytes * 8) / seconds / 1_000) : 0);
  const list: SnapRendition[] = [];
  const original = video.file;
  if (original?.url)
    list.push({
      url: original.url,
      mime: original.mime,
      codec: (video.codec ?? '').toLowerCase(),
      width,
      height,
      bitrateKbps: kbps(original.bytes),
      bytes: original.bytes,
    });
  const copy = video.transcoded;
  if (copy?.url) {
    const copyHeight = height > 720 ? 720 : height;
    const copyWidth =
      height > 720 && height > 0 ? Math.round((width * 720) / height / 2) * 2 : width;
    list.push({
      url: copy.url,
      mime: 'video/mp4',
      codec: 'h264',
      width: copyWidth,
      height: copyHeight,
      bitrateKbps: kbps(copy.bytes),
      bytes: copy.bytes,
    });
  }
  const rank = (item: SnapRendition) =>
    item.mime === 'video/mp4' && item.codec === 'h264' && item.height <= 720 ? 0 : 1;
  return list.sort((a, b) => rank(a) - rank(b));
}

/** An app's keys are decrypted once per snapshot; a key that cannot be read is skipped. */
function snapApp(
  app: {
    platform: AppPlatform;
    bundleId?: string | null;
    shareLocation?: boolean | null;
    keys?: { keyEnc: string; revokedAt?: Date | null }[] | null;
  },
  siteId: string,
): SnapApp {
  const keys: string[] = [];
  for (const key of app.keys ?? []) {
    if (key.revokedAt) continue;
    try {
      keys.push(decryptField(key.keyEnc));
    } catch (error) {
      logger.error({ err: error, siteId }, 'app key cannot be read');
    }
  }
  return {
    platform: app.platform,
    bundleId: app.bundleId ?? null,
    keys,
    shareLocation: app.shareLocation === true,
  };
}

/** A stored rule set as serving reads it; null when it changes nothing. */
function snapRules(
  rule:
    | {
        sites?: { mode?: PlacementSiteMode | null; siteIds?: unknown[] | null } | null;
        caps?: { siteId: unknown; dailyImpressions: number }[] | null;
      }
    | undefined,
): SnapPlacementRules | null {
  if (!rule) return null;
  const mode = rule.sites?.mode ?? 'all';
  const siteIds = new Set(mode === 'all' ? [] : (rule.sites?.siteIds ?? []).map(String));
  const caps = new Map((rule.caps ?? []).map((cap) => [String(cap.siteId), cap.dailyImpressions]));
  if (mode === 'all' && caps.size === 0) return null;
  return { mode, siteIds, caps };
}

const toBanner = (banner: {
  sizeKey: string;
  size: { width: number; height: number };
  file: { url?: string | null };
}): SnapBanner => ({
  sizeKey: banner.sizeKey,
  width: banner.size.width,
  height: banner.size.height,
  url: banner.file.url ?? '',
});

export async function buildSnapshot(now = new Date()): Promise<ServingSnapshot> {
  const [business, fraud] = await Promise.all([getSettings('business'), getSettings('fraud')]);
  const activeUsers = await UserModel.find({
    status: AccountStatus.Active,
    role: trusted({ $in: ['publisher', 'advertiser'] }),
  })
    .select('_id role')
    .lean();
  const publishers = activeUsers
    .filter((user) => user.role === 'publisher')
    .map((user) => user._id);
  const advertisers = activeUsers
    .filter((user) => user.role === 'advertiser')
    .map((user) => user._id);

  const [sites, campaigns, categories, rules, sessions] = await Promise.all([
    SiteModel.find({
      status: trusted({
        $in: [SiteStatus.Approved, SiteStatus.Verified, SiteStatus.PendingApproval],
      }),
      publisherId: trusted({ $in: publishers }),
    }).lean(),
    CampaignModel.find({
      status: CampaignStatus.Active,
      advertiserId: trusted({ $in: advertisers }),
      // Instagram, Facebook and Google campaigns run on their channel, never here (plan 17 S6).
      channel: trusted({ $nin: SOCIAL_CHANNELS }),
    }).lean(),
    CategoryModel.find({ sensitive: true }).select('slug').lean(),
    BlocklistModel.find({
      active: true,
      $or: [{ expiresAt: trusted({ $exists: false }) }, { expiresAt: trusted({ $gt: now }) }],
    }).lean(),
    SessionModel.find({
      userId: trusted({ $in: publishers }),
      lastUsedAt: trusted({ $gte: new Date(now.getTime() - SELF_TRAFFIC_DAYS * 86_400_000) }),
      ipHash: trusted({ $exists: true }),
    })
      .select('userId ipHash')
      .lean(),
  ]);
  const units = await AdUnitModel.find({
    siteId: trusted({ $in: sites.map((site) => site._id) }),
    status: 'active',
  })
    .sort({ _id: 1 })
    .lean();
  const [ads, experiments, placementRules] = await Promise.all([
    AdModel.find({
      campaignId: trusted({ $in: campaigns.map((campaign) => campaign._id) }),
      status: AdStatus.Approved,
      adminHold: trusted({ $exists: false }),
    }).lean(),
    ExperimentModel.find({
      campaignId: trusted({ $in: campaigns.map((campaign) => campaign._id) }),
      status: ExperimentStatus.Running,
    })
      .select('campaignId epoch variants')
      .lean(),
    CampaignPlacementModel.find({
      campaignId: trusted({ $in: campaigns.map((campaign) => campaign._id) }),
    })
      .select('campaignId sites shares caps')
      .lean(),
  ]);
  const rulesByCampaign = new Map(placementRules.map((rule) => [rule.campaignId.toString(), rule]));
  const experimentByCampaign = new Map(
    experiments.map((experiment) => [experiment.campaignId.toString(), experiment]),
  );

  const siteMap = new Map<string, SnapSite>();
  const siteById = new Map<string, SnapSite>();
  const autoOff = new Set<string>();
  for (const site of sites) {
    const isApp = site.kind === SiteKind.App && Boolean(site.app);
    const snap: SnapSite = {
      id: site._id.toString(),
      publicId: site.publicId,
      publisherId: site.publisherId.toString(),
      kind: isApp ? SiteKind.App : SiteKind.Web,
      domain: site.domain ?? '',
      primaryCategory: site.primaryCategory,
      secondaryCategory: site.secondaryCategory ?? null,
      categoryRules: {
        blocked: site.categoryRules?.blocked ?? [],
        allowedSensitive: site.categoryRules?.allowedSensitive ?? [],
      },
      blockedAdvertiserDomains: site.blockedAdvertiserDomains ?? [],
      testOnly: site.status !== SiteStatus.Approved,
      interests: interestList(site.interests),
      categoryInterests: interestsOfCategories([site.primaryCategory, site.secondaryCategory]),
      app: isApp && site.app ? snapApp(site.app, site._id.toString()) : null,
      shares: [],
      autoSlots: [],
    };
    if (isApp || site.autoAds?.disabled) autoOff.add(snap.id);
    siteMap.set(site.publicId, snap);
    siteById.set(snap.id, snap);
  }
  const unitMap = new Map<string, SnapUnit>();
  const unitById = new Map<string, SnapUnit>();
  for (const unit of units) {
    const site = siteById.get(unit.siteId.toString());
    const snapUnit: SnapUnit = {
      id: unit._id.toString(),
      publicId: unit.publicId,
      siteId: unit.siteId.toString(),
      format: unit.format,
      sizes: unit.sizes.map((size) => ({ width: size.width, height: size.height })),
      noFill: {
        behavior: unit.noFill?.behavior ?? 'collapse',
        fallbackHtml: unit.noFill?.fallbackHtml ?? null,
      },
      interests: interestList(unit.interests),
      native: unit.native
        ? {
            layout: unit.native.layout,
            count: unit.native.count,
            label: unit.native.label,
            title: unit.native.title ?? null,
            css: servedCss(unit.native.css),
          }
        : null,
      video:
        unit.format === 'video'
          ? unit.video?.placement === VideoPlacement.Instream
            ? {
                placement: VideoPlacement.Instream,
                position: unit.video.position ?? 'pre_roll',
                skipAfterSeconds: unit.video.skipAfterSeconds ?? null,
                maxDurationSeconds: unit.video.maxDurationSeconds ?? 30,
              }
            : {
                placement: VideoPlacement.Outstream,
                position: null,
                skipAfterSeconds: null,
                maxDurationSeconds: null,
              }
          : null,
      channel: site?.kind === SiteKind.App ? InventoryChannel.App : InventoryChannel.Web,
      interstitial:
        site?.kind === SiteKind.App && unit.interstitial
          ? { minIntervalSeconds: unit.interstitial.minIntervalSeconds }
          : null,
    };
    unitMap.set(unit.publicId, snapUnit);
    unitById.set(snapUnit.id, snapUnit);
    if (site && unit.auto && unit.format === 'banner' && !autoOff.has(site.id))
      site.autoSlots.push(autoSlotOf(unit.publicId, unit.auto));
  }

  const adsByCampaign = new Map<string, SnapAd[]>();
  const adsById = new Map<
    string,
    { landingUrl: string; campaignId: string; appendClickId: boolean }
  >();
  for (const ad of ads) {
    const video = ad.video;
    if (ad.format === 'video' && (!video || video.processing !== 'ready')) continue;
    const native = ad.native;
    if (ad.format === 'native' && !native?.image.small.url) continue;
    const snap: SnapAd = {
      id: ad._id.toString(),
      name: ad.name,
      categorySlug: ad.categorySlug,
      landingDomain: ad.landingDomain,
      landingUrl: ad.landingUrl,
      altText: ad.altText ?? null,
      banners: ad.banners.map(toBanner),
      video: video
        ? {
            url: video.transcoded?.url ?? video.file.url ?? '',
            posterUrl: video.poster?.url ?? null,
            durationMs: video.durationMs ?? 0,
            width: video.size?.width ?? 16,
            height: video.size?.height ?? 9,
            skippable: video.skippable,
            skipAfterSeconds: video.skipAfterSeconds ?? business.skipAfterSeconds,
            ctaText: video.ctaText ?? null,
            companion: video.companionBanner ? toBanner(video.companionBanner) : null,
            aspectRatio: video.aspectRatio ?? null,
            renditions: videoRenditions(video),
          }
        : null,
      native:
        ad.format === 'native' && native
          ? {
              headline: native.headline,
              body: native.body,
              brandName: native.brandName,
              ctaLabel: nativeCtaLabel(native.ctaKey),
              imageUrl: native.image.file.url ?? '',
              imageSmallUrl: native.image.small.url ?? '',
              squareUrl: native.squareImage?.small.url ?? null,
              logoUrl: native.logo.small.url ?? '',
            }
          : null,
    };
    const key = ad.campaignId.toString();
    adsByCampaign.set(key, [...(adsByCampaign.get(key) ?? []), snap]);
    adsById.set(snap.id, {
      landingUrl: ad.landingUrl,
      campaignId: key,
      appendClickId: ad.appendClickId !== false,
    });
  }

  const snapCampaigns: SnapCampaign[] = [];
  for (const campaign of campaigns) {
    const id = campaign._id.toString();
    const allAds = adsByCampaign.get(id) ?? [];
    // A/B test (plan 13 D6): only the servable variants run, in label order; the campaign's other
    // ads wait until the test ends or is paused.
    const running = experimentByCampaign.get(id);
    const variantAds = running
      ? [...running.variants]
          .sort((a, b) => a.label.localeCompare(b.label))
          .map((variant) => allAds.find((ad) => ad.id === variant.adId.toString()))
          .filter((ad): ad is SnapAd => ad !== undefined)
      : null;
    const campaignAds = variantAds ?? allAds;
    if (
      campaignAds.length === 0 ||
      !campaign.bidPaise ||
      !campaign.dailyBudgetPaise ||
      !campaign.totalBudgetPaise
    )
      continue;
    const t = campaign.targeting;
    snapCampaigns.push({
      id,
      advertiserId: campaign.advertiserId.toString(),
      format: campaign.format,
      pricingModel: campaign.pricingModel,
      bidPaise: campaign.bidPaise,
      dailyBudgetPaise: campaign.dailyBudgetPaise,
      totalBudgetPaise: campaign.totalBudgetPaise,
      pacing: campaign.pacing,
      startAt: campaign.schedule.startAt?.getTime() ?? null,
      endAt: campaign.schedule.endAt?.getTime() ?? null,
      dayParts: t.dayParts.map((part) => ({
        days: part.days,
        startMinute: part.startMinute,
        endMinute: part.endMinute,
      })),
      placement: {
        type: campaign.placement.type,
        categorySlugs: campaign.placement.categorySlugs,
        siteIds: campaign.placement.siteIds.map(String),
        excludedCategorySlugs: campaign.placement.excludedCategorySlugs,
      },
      devices: t.devices,
      os: t.os,
      languages: t.languages,
      frequencyCap: t.frequencyCap
        ? { count: t.frequencyCap.count, periodHours: t.frequencyCap.periodHours }
        : null,
      interests: interestList(t.interests),
      videoPlacements:
        campaign.placement.videoPlacements && campaign.placement.videoPlacements.length > 0
          ? [...campaign.placement.videoPlacements]
          : [...DEFAULT_VIDEO_PLACEMENTS],
      channels:
        campaign.placement.channels && campaign.placement.channels.length > 0
          ? [...campaign.placement.channels]
          : [...LEGACY_CHANNELS],
      geo: compileGeo(t.geoInclude, t.geoExclude),
      ads: campaignAds,
      experiment: running
        ? {
            id: running._id.toString(),
            epoch: running.epoch,
            adIds: campaignAds.map((ad) => ad.id),
          }
        : null,
      rules: snapRules(rulesByCampaign.get(id)),
    });
  }

  // Fixed shares (plan 18), only of campaigns that can serve: a share of a paused campaign is
  // left to the auction without a draw.
  for (const campaign of snapCampaigns) {
    for (const share of rulesByCampaign.get(campaign.id)?.shares ?? []) {
      const site = siteById.get(share.siteId.toString());
      if (!site) continue;
      site.shares.push({
        campaignId: campaign.id,
        unitId: share.unitId ? share.unitId.toString() : null,
        percent: share.percent,
      });
    }
  }
  for (const site of siteById.values()) {
    if (site.shares.length > 1)
      site.shares.sort(
        (a, b) =>
          Number(a.unitId === null) - Number(b.unitId === null) ||
          (a.unitId ?? '').localeCompare(b.unitId ?? '') ||
          a.campaignId.localeCompare(b.campaignId),
      );
  }

  const ipRules: string[] = [];
  const datacenter: string[] = [];
  const userAgents: string[] = [];
  const domains = new Set<string>();
  for (const rule of rules) {
    if (rule.type === 'ip' || rule.type === 'ip_range') {
      if (rule.reason.startsWith('datacenter')) datacenter.push(rule.value);
      else ipRules.push(rule.value);
    } else if (rule.type === 'user_agent') userAgents.push(rule.value.toLowerCase());
    else domains.add(rule.value.toLowerCase());
  }
  const publisherIpHashes = new Map<string, Set<string>>();
  for (const session of sessions) {
    const key = session.userId.toString();
    const set = publisherIpHashes.get(key) ?? new Set<string>();
    if (session.ipHash) set.add(session.ipHash);
    publisherIpHashes.set(key, set);
  }

  return {
    builtAt: now.getTime(),
    sites: siteMap,
    units: unitMap,
    sitesById: siteById,
    unitsById: unitById,
    campaigns: snapCampaigns,
    campaignsById: new Map(snapCampaigns.map((campaign) => [campaign.id, campaign])),
    adsById,
    sensitiveCategories: new Set(categories.map((category) => category.slug)),
    blockedIps: new IpRangeSet(ipRules),
    datacenterIps: new IpRangeSet(datacenter),
    blockedUserAgents: userAgents,
    blockedDomains: domains,
    publisherIpHashes,
    business,
    fraud,
  };
}

let current: ServingSnapshot | null = null;
let building: Promise<ServingSnapshot> | null = null;
let stale = false;

async function rebuild(): Promise<ServingSnapshot> {
  building ??= buildSnapshot()
    .then((snapshot) => {
      current = snapshot;
      stale = false;
      return snapshot;
    })
    .finally(() => {
      building = null;
    });
  return building;
}

/**
 * Older than this, a request waits for a new snapshot instead of being answered from the old one:
 * after a quiet period the old snapshot can be hours behind (a newly approved app or site would
 * be "unknown"), and nothing else rebuilds it.
 */
const MAX_SERVE_AGE_MS = 2 * REFRESH_MS;

/**
 * The current snapshot. While traffic flows, a stale or ageing one is served while a new one
 * builds in the background; one older than MAX_SERVE_AGE_MS is rebuilt first.
 */
export async function getSnapshot(): Promise<ServingSnapshot> {
  if (!current) return rebuild();
  const age = Date.now() - current.builtAt;
  if (age > MAX_SERVE_AGE_MS) {
    try {
      return await rebuild();
    } catch (error) {
      logger.error({ err: error }, 'serving snapshot failed');
      return current;
    }
  }
  if (stale || age > REFRESH_MS) {
    rebuild().catch((error: unknown) => logger.error({ err: error }, 'serving snapshot failed'));
  }
  return current;
}

/** Builds a new snapshot now and waits for it (tests and after big changes). */
export async function refreshSnapshot(): Promise<ServingSnapshot> {
  stale = true;
  if (building) await building;
  return rebuild();
}

/** Tests: forget the snapshot. */
export function resetSnapshotForTests(): void {
  current = null;
  building = null;
  stale = false;
}

onServingChanged(() => {
  stale = true;
});
