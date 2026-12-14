/**
 * Demo data for local development (DB-03, decision E12). Never runs outside APP_ENV=local.
 * Everything is made from a fixed random seed, so every reset gives the same numbers.
 *
 * Creates:
 * - 2 advertisers and 2 publishers (one active and one waiting for approval of each)
 * - publisher sites and ad units (banner, outstream video, in-stream video and an in-feed native
 *   unit per live site)
 * - campaigns with banner, video and native ads
 * - a wallet with ledger entries
 * - 8 metro cities
 * - 7 days of events, with matching hourly and daily stats and publisher earnings
 * - an approved Android app and an approved iOS app (plan 15 D9) with fixed local app keys and one
 *   unit of each kind, a banner campaign with interstitial sizes on websites and apps, and the
 *   settings the SDK samples need (`appsEnabled` on, `blockEmulators` off)
 * Login for every demo user: the email below + DEMO_PASSWORD.
 */
import { randomBytes } from 'node:crypto';

import {
  AD_POLICY_VERSION,
  AccountStatus,
  AdFormat,
  AppPlatform,
  AppStoreStatus,
  InventoryChannel,
  SiteKind,
  AdStatus,
  AdUnitStatus,
  CampaignStatus,
  DEFAULT_SETTINGS,
  DeliveryPacing,
  EarningStage,
  EventType,
  InstreamPosition,
  InvalidTrafficReason,
  LedgerEntryType,
  NativeLabel,
  NativeLayout,
  NoFillBehavior,
  PaymentStatus,
  PlacementLabel,
  PlacementType,
  PricingModel,
  PublisherType,
  Role,
  SiteStatus,
  VerificationMethod,
  VideoPlacement,
  bidToMicrosPerEvent,
  cpmBidToMicrosPerImpression,
  istDayKey,
  istMonthKey,
  micros,
  microsToPaiseWithCarry,
  paise,
  splitRevenue,
  topupWithGst,
  type DeviceType,
  type OperatingSystem,
} from '@adspherio/shared';
import mongoose, { Types, trusted, type ClientSession } from 'mongoose';

import { env } from '@/config/env';
import { encryptField, hashIp } from '@/lib/crypto';
import { newSellerId } from '@/lib/ids';
import { hashPassword } from '@/lib/password';
import { SYSTEM_CONTEXT } from '@/lib/requestContext';
import { AdvertiserProfileModel } from '@/modules/accounts/advertiserProfile.model';
import { PublisherProfileModel } from '@/modules/accounts/publisherProfile.model';
import { AdModel } from '@/modules/ads/ad.model';
import { CampaignModel } from '@/modules/campaigns/campaign.model';
import { CategoryModel } from '@/modules/categories/category.model';
import { PublisherEarningModel } from '@/modules/earnings/publisherEarning.model';
import { EventModel } from '@/modules/events/event.model';
import { GeoCityModel } from '@/modules/geo/geoCity.model';
import { PaymentOrderModel } from '@/modules/payments/paymentOrder.model';
import { SettingModel } from '@/modules/settings/setting.model';
import {
  clearSettingsCache,
  getSettingsGroup,
  updateSettings,
} from '@/modules/settings/settings.service';
import { SettingHistoryModel } from '@/modules/settings/settingHistory.model';
import { AdUnitModel } from '@/modules/sites/adUnit.model';
import { SiteModel } from '@/modules/sites/site.model';
import { StatsDailyModel } from '@/modules/stats/statsDaily.model';
import { StatsHourlyModel } from '@/modules/stats/statsHourly.model';
import { UserModel } from '@/modules/users/user.model';
import { LedgerEntryModel } from '@/modules/wallet/ledgerEntry.model';
import { WalletModel } from '@/modules/wallet/wallet.model';

import { uploadDemoAssets, type DemoAsset } from './demoAssets';
import { SeedRefusedError } from './superAdmin';

/** Local demo login only; never used outside APP_ENV=local. */
export const DEMO_PASSWORD = 'Demo@12345';
export const DEMO_EMAILS = {
  advertiser: 'advertiser@demo.adspherio.test',
  advertiserPending: 'advertiser2@demo.adspherio.test',
  publisher: 'publisher@demo.adspherio.test',
  publisherPending: 'publisher2@demo.adspherio.test',
} as const;

export const DEMO_CITIES = [
  { code: 'gn-1275339', stateCode: 'MH', name: 'Mumbai', lng: 72.88261, lat: 19.07283 },
  { code: 'gn-1273294', stateCode: 'DL', name: 'Delhi', lng: 77.23149, lat: 28.65195 },
  { code: 'gn-1277333', stateCode: 'KA', name: 'Bengaluru', lng: 77.59369, lat: 12.97194 },
  { code: 'gn-1269843', stateCode: 'TG', name: 'Hyderabad', lng: 78.45636, lat: 17.38405 },
  { code: 'gn-1264527', stateCode: 'TN', name: 'Chennai', lng: 80.27847, lat: 13.08784 },
  { code: 'gn-1275004', stateCode: 'WB', name: 'Kolkata', lng: 88.36304, lat: 22.56263 },
  { code: 'gn-1259229', stateCode: 'MH', name: 'Pune', lng: 73.85535, lat: 18.51957 },
  { code: 'gn-1279233', stateCode: 'GJ', name: 'Ahmedabad', lng: 72.58727, lat: 23.02579 },
] as const;

const DAYS = 7;
const DAY_MS = 24 * 60 * 60 * 1_000;
const HOUR_MS = 60 * 60 * 1_000;

/** Small deterministic random generator (mulberry32). */
function createRandom(seed: number) {
  let state = seed >>> 0;
  const next = () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4_294_967_296;
  };
  return {
    next,
    int: (min: number, max: number) => min + Math.floor(next() * (max - min + 1)),
    pick: <T>(items: readonly T[]): T => items[Math.floor(next() * items.length)]!,
    chance: (probability: number) => next() < probability,
  };
}

function publicId(): string {
  return randomBytes(9).toString('base64url');
}

function address(stateCode: string, city: string, pincode: string) {
  return { line1: '42, Demo Business Park', city, stateCode, pincode, countryCode: 'IN' };
}

/**
 * The local SDK sample apps (plan 15 D9): fixed public ids and app keys, so the Android and iOS
 * sample apps work against a fresh local database. Local only: never used anywhere else.
 */
export const DEMO_APPS = {
  android: {
    appId: 'demo-android-app',
    storeId: 'com.adspherio.sample',
    key: 'local-demo-android-app-key-not-a-secret-0001', // gitleaks:allow -- fixed local demo key
    units: {
      banner: 'demo-and-banner',
      interstitial: 'demo-and-inter',
      interstitialVideo: 'demo-and-inter-video',
      native: 'demo-and-native',
      video: 'demo-and-video',
    },
  },
  ios: {
    appId: 'demo-ios-app',
    storeId: '6740000001',
    key: 'local-demo-ios-app-key-not-a-secret-00000001', // gitleaks:allow -- fixed local demo key
    units: {
      banner: 'demo-ios-banner',
      interstitial: 'demo-ios-inter',
      interstitialVideo: 'demo-ios-inter-video',
      native: 'demo-ios-native',
      video: 'demo-ios-video',
    },
  },
} as const;
/** Both sample apps use this bundle (Android package name and iOS bundle id). */
export const DEMO_APP_BUNDLE = 'com.adspherio.sample';

export interface DemoSummary {
  users: number;
  sites: number;
  adUnits: number;
  campaigns: number;
  ads: number;
  events: number;
  statsHourly: number;
  statsDaily: number;
  earnings: number;
  walletPaidPaise: number;
  /** False when storage was not reachable: the demo ads then point at files that are missing. */
  demoFilesUploaded: boolean;
  /** The local sample apps' ids and keys (plan 15 D9), printed by `db:seed:demo`. */
  apps: { platform: string; appId: string; key: string; bundle: string; units: string[] }[];
}

interface StatsRow {
  [key: string]: unknown;
  requests: number;
  impressions: number;
  viewableImpressions: number;
  clicks: number;
  videoStarts: number;
  videoQ25: number;
  videoQ50: number;
  videoQ75: number;
  videoCompletes: number;
  videoViews: number;
  invalidImpressions: number;
  invalidClicks: number;
  spendMicros: number;
  publisherRevenueMicros: number;
}

type Metrics = Pick<StatsRow, (typeof METRIC_KEYS)[number]>;
const METRIC_KEYS = [
  'requests',
  'impressions',
  'viewableImpressions',
  'clicks',
  'videoStarts',
  'videoQ25',
  'videoQ50',
  'videoQ75',
  'videoCompletes',
  'videoViews',
  'invalidImpressions',
  'invalidClicks',
  'spendMicros',
  'publisherRevenueMicros',
] as const;

function emptyMetrics(): Metrics {
  return {
    requests: 0,
    impressions: 0,
    viewableImpressions: 0,
    clicks: 0,
    videoStarts: 0,
    videoQ25: 0,
    videoQ50: 0,
    videoQ75: 0,
    videoCompletes: 0,
    videoViews: 0,
    invalidImpressions: 0,
    invalidClicks: 0,
    spendMicros: 0,
    publisherRevenueMicros: 0,
  };
}

/** Seeds the demo data. Refuses outside APP_ENV=local or when it has run already. */
export async function seedDemo(now = new Date()): Promise<DemoSummary> {
  if (env.APP_ENV !== 'local' && env.APP_ENV !== 'test') {
    throw new SeedRefusedError('Demo data is for local development only (APP_ENV=local).');
  }
  if (!(await CategoryModel.exists({}))) {
    throw new SeedRefusedError('Run the migrations first: pnpm --filter @adspherio/api db:migrate');
  }
  if (await UserModel.exists({ email: DEMO_EMAILS.advertiser })) {
    throw new SeedRefusedError('Demo data already exists. Start again with db:reset.');
  }

  await fillDemoCompanyDetails(now);

  const random = createRandom(20_261_207);
  const passwordHash = await hashPassword(DEMO_PASSWORD);
  const accepted = { version: '2026-12-01', at: now };
  const commissionBps = DEFAULT_SETTINGS.commissionBps;

  // --- Cities used by the demo traffic ---
  await GeoCityModel.bulkWrite(
    DEMO_CITIES.map((city) => ({
      updateOne: {
        filter: { code: city.code },
        update: {
          $setOnInsert: {
            code: city.code,
            countryCode: 'IN',
            stateCode: city.stateCode,
            name: city.name,
            nameLower: city.name.toLowerCase(),
            location: { type: 'Point', coordinates: [city.lng, city.lat] },
            active: true,
          },
        },
        upsert: true,
      },
    })),
  );

  // --- Users and profiles ---
  const userBase = {
    passwordHash,
    emailVerifiedAt: now,
    termsAccepted: accepted,
    privacyAccepted: accepted,
  };
  const [advertiser, advertiserPending, publisher, publisherPending] = await UserModel.create([
    {
      ...userBase,
      email: DEMO_EMAILS.advertiser,
      role: Role.Advertiser,
      status: AccountStatus.Active,
      name: 'Riya Sharma',
      phone: '+919876500001',
      approvedAt: now,
    },
    {
      ...userBase,
      email: DEMO_EMAILS.advertiserPending,
      role: Role.Advertiser,
      status: AccountStatus.PendingApproval,
      name: 'Kabir Mehta',
      phone: '+919876500002',
    },
    {
      ...userBase,
      email: DEMO_EMAILS.publisher,
      role: Role.Publisher,
      status: AccountStatus.Active,
      name: 'Arjun Nair',
      phone: '+919876500003',
      approvedAt: now,
    },
    {
      ...userBase,
      email: DEMO_EMAILS.publisherPending,
      role: Role.Publisher,
      status: AccountStatus.PendingApproval,
      name: 'Meera Iyer',
      phone: '+919876500004',
    },
  ]);

  await AdvertiserProfileModel.create([
    {
      userId: advertiser!._id,
      businessName: 'Shree Fashion House',
      contactPerson: 'Riya Sharma',
      phone: '+919876500001',
      address: address('MH', 'Mumbai', '400001'),
      website: 'https://shreefashion.example',
      industry: 'fashion',
      submittedAt: now,
      reviewedAt: now,
    },
    {
      userId: advertiserPending!._id,
      businessName: 'Mehta Electronics',
      contactPerson: 'Kabir Mehta',
      phone: '+919876500002',
      address: address('DL', 'New Delhi', '110001'),
      industry: 'technology',
      submittedAt: now,
    },
  ]);
  await PublisherProfileModel.create([
    {
      userId: publisher!._id,
      publisherType: PublisherType.Business,
      displayName: 'Nair Digital Media',
      sellerId: newSellerId(),
      phone: '+919876500003',
      address: address('KA', 'Bengaluru', '560001'),
      submittedAt: now,
      reviewedAt: now,
    },
    {
      userId: publisherPending!._id,
      publisherType: PublisherType.Individual,
      displayName: 'Meera Iyer',
      sellerId: newSellerId(),
      phone: '+919876500004',
      address: address('TN', 'Chennai', '600001'),
      submittedAt: now,
    },
  ]);

  // --- Sites and ad units (active publisher) ---
  const sites = await SiteModel.create([
    {
      publisherId: publisher!._id,
      publicId: publicId(),
      domain: 'technewsdaily.example',
      name: 'Tech News Daily',
      primaryCategory: 'technology',
      secondaryCategory: 'news',
      language: 'en',
      monthlyVisitors: 250_000,
      status: SiteStatus.Approved,
      statusHistory: approvedStatus(now),
      verification: {
        method: VerificationMethod.MetaTag,
        token: publicId(),
        verifiedAt: now,
        lastCheckedAt: now,
        lastCheckOk: true,
      },
      approvedAt: now,
    },
    {
      publisherId: publisher!._id,
      publicId: publicId(),
      domain: 'cricketzone.example',
      name: 'Cricket Zone',
      primaryCategory: 'sports',
      language: 'hi',
      monthlyVisitors: 120_000,
      status: SiteStatus.Approved,
      statusHistory: approvedStatus(now),
      verification: {
        method: VerificationMethod.DnsTxt,
        token: publicId(),
        verifiedAt: now,
        lastCheckedAt: now,
        lastCheckOk: true,
      },
      approvedAt: now,
    },
    {
      publisherId: publisher!._id,
      publicId: publicId(),
      domain: 'recipesbyarjun.example',
      name: 'Recipes by Arjun',
      primaryCategory: 'food',
      language: 'en',
      status: SiteStatus.PendingVerification,
      statusHistory: [{ status: SiteStatus.PendingVerification, at: now }],
      verification: { token: publicId() },
    },
  ]);
  const liveSites = sites.slice(0, 2);
  const adUnits = await AdUnitModel.create(
    liveSites.flatMap((site) => [
      {
        siteId: site._id,
        publisherId: publisher!._id,
        publicId: publicId(),
        name: `${site.name} – Sidebar`,
        format: AdFormat.Banner,
        sizes: [{ width: 300, height: 250 }],
        placement: PlacementLabel.Sidebar,
        status: AdUnitStatus.Active,
      },
      {
        siteId: site._id,
        publisherId: publisher!._id,
        publicId: publicId(),
        name: `${site.name} – Header`,
        format: AdFormat.Banner,
        sizes: [
          { width: 728, height: 90 },
          { width: 320, height: 50 },
        ],
        placement: PlacementLabel.Header,
        status: AdUnitStatus.Active,
      },
      {
        siteId: site._id,
        publisherId: publisher!._id,
        publicId: publicId(),
        name: `${site.name} – In-article video`,
        format: AdFormat.Video,
        placement: PlacementLabel.InContent,
        noFill: { behavior: NoFillBehavior.Collapse },
        status: AdUnitStatus.Active,
      },
      {
        // In-stream video (VST-01): pre-roll in the publisher's own player, through VAST.
        siteId: site._id,
        publisherId: publisher!._id,
        publicId: publicId(),
        name: `${site.name} – Pre-roll (VAST)`,
        format: AdFormat.Video,
        placement: PlacementLabel.Other,
        noFill: { behavior: NoFillBehavior.Collapse },
        video: {
          placement: VideoPlacement.Instream,
          position: InstreamPosition.PreRoll,
          skipAfterSeconds: 5,
          maxDurationSeconds: 30,
        },
        status: AdUnitStatus.Active,
      },
      {
        siteId: site._id,
        publisherId: publisher!._id,
        publicId: publicId(),
        name: `${site.name} – In-feed native`,
        format: AdFormat.Native,
        placement: PlacementLabel.InContent,
        noFill: { behavior: NoFillBehavior.Collapse },
        native: {
          layout: NativeLayout.InFeed,
          count: 2,
          label: NativeLabel.Sponsored,
          css: '.adsp-card{border-bottom:1px solid #e2e8f0;padding:0 0 12px}',
        },
        status: AdUnitStatus.Active,
      },
    ]),
  );

  // --- Campaigns and ads (active advertiser) ---
  const start = new Date(now.getTime() - DAYS * DAY_MS);
  const [bannerCampaign, videoCampaign, , nativeCampaign] = await CampaignModel.create([
    {
      advertiserId: advertiser!._id,
      name: 'Diwali Sale – Banners',
      format: AdFormat.Banner,
      pricingModel: PricingModel.Cpm,
      bidPaise: 2_000,
      totalBudgetPaise: 5_00_000,
      dailyBudgetPaise: 50_000,
      pacing: DeliveryPacing.Even,
      schedule: { startAt: start },
      placement: { type: PlacementType.All },
      targeting: {
        geoInclude: [{ level: 'country', code: 'IN', label: 'India' }],
        geoExclude: [{ level: 'state', code: 'IN-JK', label: 'Jammu and Kashmir' }],
        devices: [],
        os: [],
        languages: [],
        frequencyCap: { count: 5, periodHours: 24 },
      },
      status: CampaignStatus.Active,
      statusHistory: live(start),
      submittedAt: start,
    },
    {
      advertiserId: advertiser!._id,
      name: 'New Collection – Video',
      format: AdFormat.Video,
      pricingModel: PricingModel.Cpv,
      bidPaise: 75,
      totalBudgetPaise: 3_00_000,
      dailyBudgetPaise: 30_000,
      pacing: DeliveryPacing.Even,
      schedule: { startAt: start, endAt: new Date(now.getTime() + 30 * DAY_MS) },
      // Plays in the page and in publishers' players (VST-01, plan 14 V2), and in apps (M13).
      placement: {
        type: PlacementType.Categories,
        categorySlugs: ['technology', 'sports'],
        videoPlacements: [VideoPlacement.Outstream, VideoPlacement.Instream],
        channels: [InventoryChannel.Web, InventoryChannel.App],
      },
      targeting: {
        geoInclude: [
          {
            level: 'radius',
            label: 'Mumbai + 25 km',
            center: { type: 'Point', coordinates: [72.8777, 19.076] },
            radiusKm: 25,
          },
          { level: 'city', code: 'gn-1277333', label: 'Bengaluru, Karnataka' },
        ],
        devices: ['mobile', 'tablet'],
        os: [],
        languages: ['en', 'hi'],
      },
      status: CampaignStatus.Active,
      statusHistory: live(start),
      submittedAt: start,
    },
    {
      advertiserId: advertiser!._id,
      name: 'Wedding Season (draft)',
      format: AdFormat.Banner,
      pricingModel: PricingModel.Cpc,
      bidPaise: 300,
      totalBudgetPaise: 2_00_000,
      dailyBudgetPaise: 20_000,
      schedule: { startAt: new Date(now.getTime() + 14 * DAY_MS) },
      placement: { type: PlacementType.All },
      status: CampaignStatus.Draft,
      statusHistory: [{ status: CampaignStatus.Draft, at: now }],
    },
    {
      advertiserId: advertiser!._id,
      name: 'Festive Offers – Native',
      format: AdFormat.Native,
      pricingModel: PricingModel.Cpc,
      bidPaise: 400,
      totalBudgetPaise: 2_00_000,
      dailyBudgetPaise: 20_000,
      pacing: DeliveryPacing.Even,
      schedule: { startAt: start },
      placement: {
        type: PlacementType.All,
        channels: [InventoryChannel.Web, InventoryChannel.App],
      },
      targeting: {
        geoInclude: [{ level: 'country', code: 'IN', label: 'India' }],
        devices: [],
        os: [],
        languages: [],
      },
      status: CampaignStatus.Active,
      statusHistory: live(start),
      submittedAt: start,
    },
  ]);

  // Real files in the public bucket when storage is up, so the demo ads show on the demo page.
  let uploaded = new Map<string, DemoAsset>();
  try {
    uploaded = await uploadDemoAssets();
  } catch {
    // Storage down: the ads still get made, without their files.
  }
  const demoFile = demoFileOf(uploaded);
  const [bannerAd, videoAd] = await AdModel.create([
    {
      campaignId: bannerCampaign!._id,
      advertiserId: advertiser!._id,
      name: 'Diwali 40% off',
      format: AdFormat.Banner,
      banners: [
        {
          sizeKey: '300x250',
          size: { width: 300, height: 250 },
          file: demoFile('diwali-300x250.png', 'image/png', 48_000),
        },
        {
          sizeKey: '728x90',
          size: { width: 728, height: 90 },
          file: demoFile('diwali-728x90.png', 'image/png', 36_000),
        },
        {
          sizeKey: '320x50',
          size: { width: 320, height: 50 },
          file: demoFile('diwali-320x50.png', 'image/png', 12_000),
        },
      ],
      landingUrl: 'https://shreefashion.example/diwali?utm_source=adspherio',
      landingDomain: 'shreefashion.example',
      altText: 'Diwali sale: 40% off ethnic wear',
      categorySlug: 'fashion',
      policyAcceptedAt: start,
      policyVersion: AD_POLICY_VERSION,
      status: AdStatus.Approved,
      statusHistory: adStatusHistory(start),
      submittedAt: start,
    },
    {
      campaignId: videoCampaign!._id,
      advertiserId: advertiser!._id,
      name: 'New collection 15s',
      format: AdFormat.Video,
      video: {
        file: demoFile('collection-15s.mp4', 'video/mp4', 4_200_000),
        durationMs: 15_000,
        size: { width: 1280, height: 720 },
        aspectRatio: '16:9',
        codec: 'h264',
        poster: demoFile('collection-15s-poster.jpg', 'image/jpeg', 60_000),
        processing: 'ready',
        skippable: true,
        skipAfterSeconds: 5,
        ctaText: 'Shop now',
      },
      landingUrl: 'https://shreefashion.example/new?utm_source=adspherio',
      landingDomain: 'shreefashion.example',
      categorySlug: 'fashion',
      policyAcceptedAt: start,
      policyVersion: AD_POLICY_VERSION,
      status: AdStatus.Approved,
      statusHistory: adStatusHistory(start),
      submittedAt: start,
    },
  ]);
  // Native ads (NAT-01): two ads, so a two-card unit shows both.
  const nativeImage = (name: string, width: number, height: number, small: string) => ({
    file: demoFile(name, name.endsWith('.png') ? 'image/png' : 'image/jpeg', 40_000),
    size: { width, height },
    small: demoFile(small, small.endsWith('.png') ? 'image/png' : 'image/jpeg', 12_000),
  });
  const logo = nativeImage('native-logo-256.png', 256, 256, 'native-logo-96.png');
  const nativeAds = await AdModel.create([
    {
      campaignId: nativeCampaign!._id,
      advertiserId: advertiser!._id,
      name: 'Silk sarees – native',
      format: AdFormat.Native,
      native: {
        headline: 'Silk sarees for the festive season',
        body: 'Hand-woven Banarasi and Kanjivaram sarees, up to 40% off. Free delivery across India.',
        brandName: 'Shree Fashion',
        ctaKey: 'shop_now',
        image: nativeImage('native-silk-1200x628.jpg', 1200, 628, 'native-silk-600x314.jpg'),
        squareImage: nativeImage('native-silk-600x600.jpg', 600, 600, 'native-silk-300x300.jpg'),
        logo,
      },
      landingUrl: 'https://shreefashion.example/sarees?utm_source=adspherio',
      landingDomain: 'shreefashion.example',
      categorySlug: 'fashion',
      policyAcceptedAt: start,
      policyVersion: AD_POLICY_VERSION,
      status: AdStatus.Approved,
      statusHistory: adStatusHistory(start),
      submittedAt: start,
    },
    {
      campaignId: nativeCampaign!._id,
      advertiserId: advertiser!._id,
      name: 'Diwali gift box – native',
      format: AdFormat.Native,
      native: {
        headline: 'A Diwali gift box they will remember',
        body: 'Handmade diyas, dry fruits and sweets in one box. Order by 25 October for Diwali delivery.',
        brandName: 'Shree Fashion',
        ctaKey: 'order_now',
        image: nativeImage('native-diya-1200x628.jpg', 1200, 628, 'native-diya-600x314.jpg'),
        logo,
      },
      landingUrl: 'https://shreefashion.example/diwali-gifts?utm_source=adspherio',
      landingDomain: 'shreefashion.example',
      categorySlug: 'fashion',
      policyAcceptedAt: start,
      policyVersion: AD_POLICY_VERSION,
      status: AdStatus.Approved,
      statusHistory: adStatusHistory(start),
      submittedAt: start,
    },
  ]);
  // No `review` block: demo ads have no reviewing admin (the status history shows the approval).

  // --- Apps (M13, plan 15 D9): the SDK sample apps, approved, with one unit of each kind ---
  const { appSites, appUnits } = await createDemoApps({
    publisherId: publisher!._id,
    advertiserId: advertiser!._id,
    now,
    start,
    demoFile,
    campaignName: 'Diwali Sale – Apps and websites',
    channels: [InventoryChannel.Web, InventoryChannel.App],
  });
  await turnOnDemoAppSettings(now);

  // --- Traffic: events plus matching hourly / daily stats and earnings ---
  const devices: DeviceType[] = ['mobile', 'mobile', 'mobile', 'desktop', 'tablet'];
  const osFor: Record<DeviceType, OperatingSystem[]> = {
    mobile: ['android', 'android', 'ios'],
    tablet: ['android', 'ios'],
    desktop: ['windows', 'windows', 'macos'],
    other: ['other'],
  };
  const cpmCost = cpmBidToMicrosPerImpression(paise(bannerCampaign!.bidPaise!));
  const cpvCost = bidToMicrosPerEvent(paise(videoCampaign!.bidPaise!));
  const cpcCost = bidToMicrosPerEvent(paise(nativeCampaign!.bidPaise!));
  const expiresAfterMs = DEFAULT_SETTINGS.rawEventRetentionDays * DAY_MS;

  const events: Record<string, unknown>[] = [];
  const hourly = new Map<string, StatsRow>();
  const daily = new Map<string, StatsRow>();
  const earnings = new Map<
    string,
    { siteId: Types.ObjectId; date: string; month: string; grossRevenueMicros: number }
  >();
  const spendByDay = new Map<string, number>();
  const spendByCampaign = new Map<string, number>();

  const firstHour = Math.floor(start.getTime() / HOUR_MS) * HOUR_MS;
  for (let hourStart = firstHour; hourStart + HOUR_MS <= now.getTime(); hourStart += HOUR_MS) {
    const hour = new Date(hourStart);
    const istHourOfDay = (hour.getUTCHours() + 5) % 24;
    // Fewer visitors at night (IST).
    const traffic = istHourOfDay >= 1 && istHourOfDay <= 6 ? 0.25 : 1;
    for (const unit of adUnits) {
      const isVideo = unit.format === AdFormat.Video;
      const isNative = unit.format === AdFormat.Native;
      const campaign = isVideo ? videoCampaign! : isNative ? nativeCampaign! : bannerCampaign!;
      const site = liveSites.find((item) => item._id.equals(unit.siteId))!;
      const impressions = random.int(0, Math.round((isVideo ? 3 : 6) * traffic));
      for (let i = 0; i < impressions; i++) {
        const at = new Date(hourStart + random.int(0, HOUR_MS - 1));
        const ad = isVideo ? videoAd! : isNative ? random.pick(nativeAds) : bannerAd!;
        const city = random.pick(DEMO_CITIES);
        const device = random.pick(devices);
        const os = random.pick(osFor[device]);
        const invalid = random.chance(0.03);
        const impressionId = randomBytes(12).toString('base64url');
        const geo = { countryCode: 'IN', stateCode: city.stateCode, cityCode: city.code };
        const base = {
          impressionId,
          advertiserId: ad.advertiserId,
          campaignId: campaign._id,
          adId: ad._id,
          publisherId: publisher!._id,
          siteId: site._id,
          adUnitId: unit._id,
          pricingModel: campaign.pricingModel,
          geo,
          device,
          os,
          language: site.language,
          ipHash: hashIp(`49.36.${random.int(0, 255)}.${random.int(1, 254)}`),
          pageDomain: site.domain,
          expiresAt: new Date(at.getTime() + expiresAfterMs),
        };
        const metrics = emptyMetrics();
        metrics.requests = 1;
        let cost = 0;
        const push = (type: EventType, offsetMs: number, billableCost = 0) => {
          const billable = !invalid && billableCost > 0;
          events.push({
            ...base,
            type,
            at: new Date(at.getTime() + offsetMs),
            billable,
            costMicros: billable ? billableCost : 0,
            ...(billable ? { dedupeKey: `${impressionId}:${type}` } : {}),
            ...(invalid
              ? {
                  invalidReason: random.pick([
                    InvalidTrafficReason.Duplicate,
                    InvalidTrafficReason.BotUserAgent,
                    InvalidTrafficReason.DatacenterIp,
                  ]),
                }
              : {}),
          });
          if (billable) cost += billableCost;
        };
        push(EventType.Rendered, 0);
        if (invalid) metrics.invalidImpressions = 1;
        else metrics.impressions = 1;
        if (isVideo) {
          push(EventType.VideoStart, 500);
          if (!invalid) metrics.videoStarts = 1;
          const watchedQuartiles = random.int(0, 4);
          const quartileEvents = [
            EventType.VideoQ25,
            EventType.VideoQ50,
            EventType.VideoQ75,
            EventType.VideoComplete,
          ] as const;
          const quartileKeys = ['videoQ25', 'videoQ50', 'videoQ75', 'videoCompletes'] as const;
          for (let q = 0; q < watchedQuartiles; q++) {
            push(quartileEvents[q]!, 4_000 * (q + 1));
            if (!invalid) metrics[quartileKeys[q]!] = 1;
          }
          // A CPV view is 10 seconds watched (q75 of a 15 s video).
          if (watchedQuartiles >= 3) {
            push(EventType.VideoView, 10_000, cpvCost);
            if (!invalid) metrics.videoViews = 1;
          }
        } else if (random.chance(0.8)) {
          // Native is CPC here: its viewable impressions are free.
          push(EventType.Viewable, 1_000, isNative ? 0 : cpmCost);
          if (!invalid) metrics.viewableImpressions = 1;
        }
        if (random.chance(isVideo ? 0.02 : isNative ? 0.03 : 0.015)) {
          push(EventType.Click, random.int(2_000, 20_000), isNative ? cpcCost : 0);
          if (invalid) metrics.invalidClicks = 1;
          else metrics.clicks = 1;
        }
        metrics.spendMicros = cost;
        metrics.publisherRevenueMicros = cost
          ? splitRevenue(micros(cost), commissionBps).publisherMicros
          : 0;

        const dims = {
          advertiserId: ad.advertiserId,
          campaignId: campaign._id,
          adId: ad._id,
          publisherId: publisher!._id,
          siteId: site._id,
          adUnitId: unit._id,
          countryCode: 'IN',
          stateCode: city.stateCode,
          device,
        };
        const add = (map: Map<string, StatsRow>, key: string, extra: Record<string, unknown>) => {
          const row: StatsRow = map.get(key) ?? { ...dims, ...extra, ...emptyMetrics() };
          for (const field of METRIC_KEYS) row[field] += metrics[field];
          map.set(key, row);
        };
        const date = istDayKey(at);
        add(hourly, [hourStart, ad._id, unit._id, city.stateCode, device].join('|'), { hour });
        add(daily, [date, ad._id, unit._id, city.stateCode, city.code, device, os].join('|'), {
          date,
          cityCode: city.code,
          os,
        });
        const earningKey = `${site._id.toString()}|${date}`;
        const earning = earnings.get(earningKey) ?? {
          siteId: site._id,
          date,
          month: istMonthKey(at),
          grossRevenueMicros: 0,
        };
        earning.grossRevenueMicros += cost;
        earnings.set(earningKey, earning);
        spendByDay.set(date, (spendByDay.get(date) ?? 0) + cost);
        const campaignKey = campaign._id.toString();
        spendByCampaign.set(campaignKey, (spendByCampaign.get(campaignKey) ?? 0) + cost);
      }
    }
  }

  await EventModel.insertMany(events, { ordered: false });
  await StatsHourlyModel.insertMany([...hourly.values()], { ordered: false });
  await StatsDailyModel.insertMany([...daily.values()], { ordered: false });
  await PublisherEarningModel.insertMany(
    [...earnings.values()].map((earning) => {
      const estimated = splitRevenue(
        micros(earning.grossRevenueMicros),
        commissionBps,
      ).publisherMicros;
      return {
        ...earning,
        publisherId: publisher!._id,
        commissionBps,
        estimatedEarningMicros: estimated,
        stage: EarningStage.Estimated,
      };
    }),
  );
  // sanitizeFilter is on (lib/db), so query operators must be marked as trusted.
  await SiteModel.updateMany(
    { _id: trusted({ $in: liveSites.map((site) => site._id) }) },
    { $set: { lastImpressionAt: now } },
  );

  // --- Wallet: one top-up, a promo credit and a spend debit per day ---
  const wallet = await WalletModel.create({
    advertiserId: advertiser!._id,
    lowBalanceAlertPaise: 1_00_000,
  });
  const topupPaise = 10_00_000;
  const order = await PaymentOrderModel.create({
    advertiserId: advertiser!._id,
    receipt: `demo_${publicId()}`,
    razorpayOrderId: `order_demo${publicId()}`,
    razorpayPaymentId: `pay_demo${publicId()}`,
    status: PaymentStatus.Captured,
    statusHistory: [
      { status: PaymentStatus.Created, at: start },
      { status: PaymentStatus.Captured, at: start },
    ],
    creditPaise: topupPaise,
    gstPaise: topupWithGst(paise(topupPaise), DEFAULT_SETTINGS.gstRateBps) - topupPaise,
    totalPaise: topupWithGst(paise(topupPaise), DEFAULT_SETTINGS.gstRateBps),
    method: 'upi',
    capturedAt: start,
    provider: 'test',
    // Demo advertiser (Maharashtra) and demo company (Maharashtra): CGST + SGST.
    gst: {
      rateBps: DEFAULT_SETTINGS.gstRateBps,
      type: 'intra',
      cgstPaise: (topupWithGst(paise(topupPaise), DEFAULT_SETTINGS.gstRateBps) - topupPaise) / 2,
      sgstPaise: (topupWithGst(paise(topupPaise), DEFAULT_SETTINGS.gstRateBps) - topupPaise) / 2,
      igstPaise: 0,
      supplierGstCode: '27',
      customerGstCode: '27',
    },
  });
  const balance = { paidPaise: 0, promoPaise: 0, heldPaise: 0 };
  const entries: Record<string, unknown>[] = [];
  const addEntry = (
    type: LedgerEntryType,
    bucket: 'paid' | 'promo',
    amountPaise: number,
    at: Date,
    key: string,
    description: string,
    reference?: { type: string; id: Types.ObjectId },
  ) => {
    if (bucket === 'paid') balance.paidPaise += amountPaise;
    else balance.promoPaise += amountPaise;
    entries.push({
      walletId: wallet._id,
      advertiserId: advertiser!._id,
      type,
      bucket,
      amountPaise,
      balanceAfter: { ...balance },
      idempotencyKey: key,
      description,
      createdAt: at,
      ...(reference ? { reference } : {}),
    });
  };
  addEntry(
    LedgerEntryType.TopupCredit,
    'paid',
    topupPaise,
    start,
    `payment:${order.razorpayPaymentId}`,
    'Wallet top-up (demo)',
    { type: 'payment_order', id: order._id },
  );
  addEntry(
    LedgerEntryType.PromoCredit,
    'promo',
    50_000,
    start,
    `demo:promo:${advertiser!._id.toString()}`,
    'Welcome credit (demo)',
  );
  let carry = 0;
  for (const [date, spentMicros] of [...spendByDay.entries()].sort()) {
    const { paise: debit, carryMicros } = microsToPaiseWithCarry(micros(spentMicros + carry));
    carry = carryMicros;
    if (debit > 0) {
      const batchId = new Types.ObjectId();
      addEntry(
        LedgerEntryType.SpendDebit,
        'paid',
        -Number(debit),
        new Date(`${date}T23:59:00+05:30`),
        `spend:${advertiser!._id.toString()}:${date}`,
        `Ad spend ${date} (demo)`,
        { type: 'spend_batch', id: batchId },
      );
    }
  }
  await LedgerEntryModel.insertMany(entries);
  await WalletModel.updateOne(
    { _id: wallet._id },
    { $set: { ...balance, version: entries.length } },
  );
  // Cached campaign spend (whole paise, rounded down like the billing batches).
  for (const [campaignId, spentMicros] of spendByCampaign) {
    const { paise: spentPaise } = microsToPaiseWithCarry(micros(spentMicros));
    await CampaignModel.updateOne({ _id: campaignId }, { $set: { spentPaise } });
  }
  await PaymentOrderModel.updateOne(
    { _id: order._id },
    {
      $set: {
        ledgerEntryId: (await LedgerEntryModel.findOne({
          idempotencyKey: `payment:${order.razorpayPaymentId}`,
        }))!._id,
      },
    },
  );

  return {
    users: 4,
    sites: sites.length + appSites.length,
    adUnits: adUnits.length + appUnits.length,
    campaigns: 5,
    ads: 6,
    events: events.length,
    statsHourly: hourly.size,
    statsDaily: daily.size,
    earnings: earnings.size,
    walletPaidPaise: balance.paidPaise,
    demoFilesUploaded: uploaded.size > 0,
    apps: demoAppsSummary(),
  };
}

/** The local sample apps' ids and keys, to print (local demo values, not secrets). */
const demoAppsSummary = (): DemoSummary['apps'] =>
  (Object.entries(DEMO_APPS) as [AppPlatform, (typeof DEMO_APPS)[AppPlatform]][]).map(
    ([platform, demo]) => ({
      platform,
      appId: demo.appId,
      key: demo.key,
      bundle: DEMO_APP_BUNDLE,
      units: Object.values(demo.units),
    }),
  );

const approvedStatus = (at: Date) => [
  { status: SiteStatus.PendingVerification, at },
  { status: SiteStatus.Verified, at },
  { status: SiteStatus.PendingApproval, at },
  { status: SiteStatus.Approved, at },
];
const live = (at: Date) => [
  { status: CampaignStatus.Draft, at },
  { status: CampaignStatus.PendingReview, at },
  { status: CampaignStatus.Active, at },
];
const adStatusHistory = (at: Date) => [
  { status: AdStatus.Draft, at },
  { status: AdStatus.PendingReview, at },
  { status: AdStatus.Approved, at },
];

/** A demo file in the public bucket, with its real size when it was uploaded. */
const demoFileOf =
  (uploaded: Map<string, DemoAsset>) => (key: string, mime: string, bytes: number) => ({
    bucket: 'public' as const,
    key: `demo/${key}`,
    url: `${env.PUBLIC_ASSETS_URL}/demo/${key}`,
    mime,
    bytes: uploaded.get(key)?.bytes ?? bytes,
  });

/**
 * The SDK sample apps (plan 15 D9), approved, with one unit of each kind, and a banner campaign
 * with the interstitial sizes. Used by `db:seed:demo` and `db:seed:apps`.
 */
async function createDemoApps(
  input: {
    publisherId: Types.ObjectId;
    advertiserId: Types.ObjectId;
    now: Date;
    start: Date;
    demoFile: ReturnType<typeof demoFileOf>;
    campaignName: string;
    channels: InventoryChannel[];
  },
  session?: ClientSession,
) {
  const appSites = await SiteModel.create(
    (Object.entries(DEMO_APPS) as [AppPlatform, (typeof DEMO_APPS)[AppPlatform]][]).map(
      ([platform, demo]) => ({
        publisherId: input.publisherId,
        publicId: demo.appId,
        kind: SiteKind.App,
        domain: 'sampleapps.example',
        name: 'Adspherio Sample',
        primaryCategory: 'technology',
        language: 'en',
        monthlyVisitors: 10_000,
        status: SiteStatus.Approved,
        statusHistory: approvedStatus(input.now),
        verification: {
          method: VerificationMethod.AppAdsTxt,
          token: publicId(),
          verifiedAt: input.now,
          lastCheckedAt: input.now,
          lastCheckOk: true,
        },
        approvedAt: input.now,
        app: {
          platform,
          storeId: demo.storeId,
          bundleId: DEMO_APP_BUNDLE,
          storeUrl:
            platform === AppPlatform.Android
              ? `https://play.google.com/store/apps/details?id=${demo.storeId}`
              : `https://apps.apple.com/app/id${demo.storeId}`,
          developerName: 'Nair Digital Media',
          developerUrl: 'https://sampleapps.example',
          storeGenre: platform === AppPlatform.Android ? 'TOOLS' : 'Utilities',
          storeStatus: AppStoreStatus.Live,
          lastLookupAt: input.now,
          forChildren: false,
          shareLocation: true,
          keys: [{ id: `demo${platform}`, keyEnc: encryptField(demo.key), createdAt: input.now }],
        },
      }),
    ),
    { session, ordered: true },
  );
  const appUnits = await AdUnitModel.create(
    appSites.flatMap((site) => {
      const demo = DEMO_APPS[site.app!.platform];
      const base = {
        siteId: site._id,
        publisherId: input.publisherId,
        placement: PlacementLabel.Other,
        noFill: { behavior: NoFillBehavior.Collapse },
        status: AdUnitStatus.Active,
      };
      return [
        {
          ...base,
          publicId: demo.units.banner,
          name: 'Home banner',
          format: AdFormat.Banner,
          sizes: [{ width: 320, height: 50 }],
        },
        {
          ...base,
          publicId: demo.units.interstitial,
          name: 'Level end (image)',
          format: AdFormat.Banner,
          sizes: [
            { width: 320, height: 480 },
            { width: 480, height: 320 },
            { width: 768, height: 1024 },
            { width: 1024, height: 768 },
          ],
          interstitial: { minIntervalSeconds: 30 },
        },
        {
          ...base,
          publicId: demo.units.interstitialVideo,
          name: 'Level end (video)',
          format: AdFormat.Video,
          interstitial: { minIntervalSeconds: 30 },
        },
        {
          ...base,
          publicId: demo.units.native,
          name: 'Feed',
          format: AdFormat.Native,
          native: { layout: NativeLayout.InFeed, count: 2, label: NativeLabel.Sponsored },
        },
        { ...base, publicId: demo.units.video, name: 'Article video', format: AdFormat.Video },
      ];
    }),
    { session, ordered: true },
  );
  // A banner campaign with the interstitial sizes and no location rules, so the sample apps fill
  // from a local or emulator IP.
  const [appBannerCampaign] = await CampaignModel.create(
    [
      {
        advertiserId: input.advertiserId,
        name: input.campaignName,
        format: AdFormat.Banner,
        pricingModel: PricingModel.Cpm,
        bidPaise: 2_500,
        totalBudgetPaise: 2_00_000,
        dailyBudgetPaise: 20_000,
        pacing: DeliveryPacing.Asap,
        schedule: { startAt: input.start },
        placement: {
          type: PlacementType.All,
          channels: input.channels,
        },
        targeting: { devices: [], os: [], languages: [] },
        status: CampaignStatus.Active,
        statusHistory: live(input.start),
        submittedAt: input.start,
      },
    ],
    { session, ordered: true },
  );
  await AdModel.create(
    [
      {
        campaignId: appBannerCampaign!._id,
        advertiserId: input.advertiserId,
        name: 'Diwali 40% off – apps',
        format: AdFormat.Banner,
        banners: (
          [
            [320, 50, 12_000],
            [300, 250, 48_000],
            [728, 90, 36_000],
            [320, 480, 60_000],
            [768, 1024, 120_000],
          ] as const
        ).map(([width, height, bytes]) => ({
          sizeKey: `${String(width)}x${String(height)}`,
          size: { width, height },
          file: input.demoFile(`diwali-${String(width)}x${String(height)}.png`, 'image/png', bytes),
        })),
        landingUrl: 'https://shreefashion.example/diwali?utm_source=adspherio_app',
        landingDomain: 'shreefashion.example',
        altText: 'Diwali sale: 40% off ethnic wear',
        categorySlug: 'fashion',
        policyAcceptedAt: input.start,
        policyVersion: AD_POLICY_VERSION,
        status: AdStatus.Approved,
        statusHistory: adStatusHistory(input.start),
        submittedAt: input.start,
      },
    ],
    { session, ordered: true },
  );
  return { appSites, appUnits };
}

/** The settings history note of `db:seed:apps`. */
export const DEMO_APPS_SEED_NOTE = 'local demo apps seed';

/**
 * `db:seed:apps` (plan 15 D9, for a local database seeded before M13): adds the two SDK sample
 * apps with their units, an app-only banner campaign with interstitial creatives (approved), and
 * turns on `appsEnabled` and off `blockEmulators` through the settings service. Needs the demo
 * publisher and advertiser from `db:seed:demo`; never creates or changes users. Does nothing when
 * the demo apps exist already. Local only.
 */
export async function seedDemoApps(
  now = new Date(),
  appEnv: string = env.APP_ENV,
): Promise<{ added: boolean; settingsChanged: string[]; apps: DemoSummary['apps'] }> {
  if (appEnv !== 'local') {
    throw new SeedRefusedError('The demo apps are for local development only (APP_ENV=local).');
  }
  const appIds = Object.values(DEMO_APPS).map((demo) => demo.appId);
  if (await SiteModel.exists({ publicId: trusted({ $in: appIds }) })) {
    return { added: false, settingsChanged: [], apps: demoAppsSummary() };
  }
  const [publisher, advertiser] = await Promise.all([
    UserModel.findOne({ email: DEMO_EMAILS.publisher, role: Role.Publisher }).select('_id').lean(),
    UserModel.findOne({ email: DEMO_EMAILS.advertiser, role: Role.Advertiser })
      .select('_id')
      .lean(),
  ]);
  if (!publisher || !advertiser) {
    throw new SeedRefusedError(
      'The demo publisher and advertiser are missing. Run db:seed:demo first (it adds the apps too).',
    );
  }

  // Settings first and only when they differ, so a run that stops halfway can be run again.
  const settingsChanged: string[] = [];
  const wanted = [
    ['business', { appsEnabled: true }],
    ['fraud', { blockEmulators: false }],
  ] as const;
  for (const [key, change] of wanted) {
    const group = await getSettingsGroup(key);
    const values = group.values as Record<string, unknown>;
    if (Object.entries(change).every(([field, value]) => values[field] === value)) continue;
    await updateSettings(
      key,
      { version: group.version, values: { ...values, ...change }, note: DEMO_APPS_SEED_NOTE },
      SYSTEM_CONTEXT,
    );
    settingsChanged.push(key);
  }

  let uploaded = new Map<string, DemoAsset>();
  try {
    uploaded = await uploadDemoAssets();
  } catch {
    // Storage down: the ads still get made, without their files.
  }
  const session = await mongoose.startSession();
  try {
    await session.withTransaction(() =>
      createDemoApps(
        {
          publisherId: publisher._id,
          advertiserId: advertiser._id,
          now,
          start: now,
          demoFile: demoFileOf(uploaded),
          campaignName: 'Diwali Sale – Apps',
          channels: [InventoryChannel.App],
        },
        session,
      ),
    );
  } finally {
    await session.endSession();
  }
  return { added: true, settingsChanged, apps: demoAppsSummary() };
}

/**
 * Local only (plan 15 D9): apps on (`appsEnabled`) and emulators not blocked (`blockEmulators`
 * off), so the sample apps show and bill ads on an emulator or simulator.
 */
async function turnOnDemoAppSettings(now: Date): Promise<void> {
  const changes: ['business' | 'fraud', Record<string, unknown>][] = [
    ['business', { appsEnabled: true }],
    ['fraud', { blockEmulators: false }],
  ];
  for (const [key, change] of changes) {
    const current = await SettingModel.findById(key).lean();
    const before = (current?.values as Record<string, unknown> | undefined) ?? {};
    const after = { ...before, ...change };
    const version = (current?.version ?? 1) + 1;
    await SettingModel.updateOne(
      { _id: key },
      { $set: { values: after, version } },
      { upsert: true },
    );
    await SettingHistoryModel.create({
      key,
      version,
      before: current ? before : null,
      after,
      note: 'Demo apps: apps on, emulators allowed (db:seed:demo, local only)',
      createdAt: now,
    });
  }
  clearSettingsCache();
}

/**
 * Clearly fake company details so payments and invoices work locally (plan 04, M8). Real values
 * are entered by an admin in Settings → Company; this never runs outside local and test.
 */
export const DEMO_COMPANY = {
  legalName: 'Adspherio Demo Private Limited',
  tradeName: 'Adspherio',
  address: { line1: '1 Demo Tower, Demo Road', city: 'Mumbai', stateCode: 'MH', pincode: '400001' },
  gstin: '27AAACA1234A1ZK',
  pan: 'AAACA1234A',
  stateCode: 'MH',
  sacCode: '998365',
  invoicePrefix: 'ADS',
  creditNotePrefix: 'ADS-CN',
  email: 'billing@demo.adspherio.test',
  phone: '+91 00000 00000',
  supportEmail: null,
  supportPhone: null,
} as const;

async function fillDemoCompanyDetails(now: Date): Promise<void> {
  const current = await SettingModel.findById('company').lean();
  const version = (current?.version ?? 1) + 1;
  await SettingModel.updateOne(
    { _id: 'company' },
    { $set: { values: DEMO_COMPANY, version } },
    { upsert: true },
  );
  await SettingHistoryModel.create({
    key: 'company',
    version,
    before: (current?.values as unknown) ?? null,
    after: DEMO_COMPANY,
    note: 'Demo company details (db:seed:demo, local only)',
    createdAt: now,
  });
  clearSettingsCache();
}
