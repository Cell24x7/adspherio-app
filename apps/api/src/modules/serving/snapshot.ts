/**
 * Serving snapshot (SRV-03, plan 07 G2): everything the ad server needs, kept in memory, so
 * choosing an ad never queries MongoDB. Rebuilt every 30 seconds, and at once when any process
 * publishes `serving:changed` on Redis (the models below publish it on every write).
 */
import {
  AccountStatus,
  AdStatus,
  CampaignStatus,
  SiteStatus,
  type BusinessSettings,
  type DayPart,
  type FraudSettings,
} from '@adspherio/shared';
import { trusted } from 'mongoose';

import { logger } from '@/lib/logger';
import { AdModel } from '@/modules/ads/ad.model';
import { SessionModel } from '@/modules/auth/session.model';
import { CampaignModel } from '@/modules/campaigns/campaign.model';
import { CategoryModel } from '@/modules/categories/category.model';
import { BlocklistModel } from '@/modules/fraud/blocklist.model';
import { getSettings } from '@/modules/settings/settings.service';
import { AdUnitModel } from '@/modules/sites/adUnit.model';
import { SiteModel } from '@/modules/sites/site.model';
import { UserModel } from '@/modules/users/user.model';

import { onServingChanged } from './changes';
import { compileGeo, type CompiledGeo } from './geoMatch';
import { IpRangeSet } from './ipRanges';

export interface SnapSite {
  id: string;
  publicId: string;
  publisherId: string;
  domain: string;
  primaryCategory: string;
  secondaryCategory: string | null;
  categoryRules: { blocked: string[]; allowedSensitive: string[] };
  blockedAdvertiserDomains: string[];
  /** Verified or waiting for approval: only test ads (PUB-04), never paid ones. */
  testOnly: boolean;
}

export interface SnapUnit {
  id: string;
  publicId: string;
  siteId: string;
  format: 'banner' | 'video';
  sizes: { width: number; height: number }[];
  noFill: { behavior: 'collapse' | 'blank' | 'fallback_html'; fallbackHtml: string | null };
}

export interface SnapBanner {
  sizeKey: string;
  width: number;
  height: number;
  url: string;
}

export interface SnapAd {
  id: string;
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
  } | null;
}

export interface SnapCampaign {
  id: string;
  advertiserId: string;
  format: 'banner' | 'video';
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
  geo: CompiledGeo;
  ads: SnapAd[];
}

export interface ServingSnapshot {
  builtAt: number;
  /** By public id (the tag sends public ids). */
  sites: Map<string, SnapSite>;
  units: Map<string, SnapUnit>;
  /** By database id (tokens carry database ids). */
  sitesById: Map<string, SnapSite>;
  campaigns: SnapCampaign[];
  campaignsById: Map<string, SnapCampaign>;
  /** Ad id → landing URL and campaign, for click redirects. */
  adsById: Map<string, { landingUrl: string; campaignId: string }>;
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
  }).lean();
  const ads = await AdModel.find({
    campaignId: trusted({ $in: campaigns.map((campaign) => campaign._id) }),
    status: AdStatus.Approved,
    adminHold: trusted({ $exists: false }),
  }).lean();

  const siteMap = new Map<string, SnapSite>();
  const siteById = new Map<string, SnapSite>();
  for (const site of sites) {
    const snap: SnapSite = {
      id: site._id.toString(),
      publicId: site.publicId,
      publisherId: site.publisherId.toString(),
      domain: site.domain,
      primaryCategory: site.primaryCategory,
      secondaryCategory: site.secondaryCategory ?? null,
      categoryRules: {
        blocked: site.categoryRules?.blocked ?? [],
        allowedSensitive: site.categoryRules?.allowedSensitive ?? [],
      },
      blockedAdvertiserDomains: site.blockedAdvertiserDomains ?? [],
      testOnly: site.status !== SiteStatus.Approved,
    };
    siteMap.set(site.publicId, snap);
    siteById.set(snap.id, snap);
  }
  const unitMap = new Map<string, SnapUnit>();
  for (const unit of units) {
    unitMap.set(unit.publicId, {
      id: unit._id.toString(),
      publicId: unit.publicId,
      siteId: unit.siteId.toString(),
      format: unit.format,
      sizes: unit.sizes.map((size) => ({ width: size.width, height: size.height })),
      noFill: {
        behavior: unit.noFill?.behavior ?? 'collapse',
        fallbackHtml: unit.noFill?.fallbackHtml ?? null,
      },
    });
  }

  const adsByCampaign = new Map<string, SnapAd[]>();
  const adsById = new Map<string, { landingUrl: string; campaignId: string }>();
  for (const ad of ads) {
    const video = ad.video;
    if (ad.format === 'video' && (!video || video.processing !== 'ready')) continue;
    const snap: SnapAd = {
      id: ad._id.toString(),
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
          }
        : null,
    };
    const key = ad.campaignId.toString();
    adsByCampaign.set(key, [...(adsByCampaign.get(key) ?? []), snap]);
    adsById.set(snap.id, { landingUrl: ad.landingUrl, campaignId: key });
  }

  const snapCampaigns: SnapCampaign[] = [];
  for (const campaign of campaigns) {
    const id = campaign._id.toString();
    const campaignAds = adsByCampaign.get(id) ?? [];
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
      geo: compileGeo(t.geoInclude, t.geoExclude),
      ads: campaignAds,
    });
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

/** The current snapshot. Stale ones are served while a new one builds in the background. */
export async function getSnapshot(): Promise<ServingSnapshot> {
  if (!current) return rebuild();
  if (stale || Date.now() - current.builtAt > REFRESH_MS) {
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
