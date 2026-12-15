/**
 * Campaign requests and responses (CMP-01, CMP-02, CMP-04, ADM-04; plan 06 A1–A4, A10–A18).
 * Money is whole paise. Dates are ISO strings in requests and responses.
 */
import { z } from 'zod';

import { MAX_CAMPAIGN_INTERESTS, type InterestSlug } from '../constants/interests';
import { TARGETING_LANGUAGES } from '../constants/targeting';
import {
  AdFormat,
  AdFormatSchema,
  PricingModel,
  PricingModelSchema,
  isPricingModelAllowed,
} from '../enums/ad';
import {
  CampaignStatusSchema,
  DeliveryPacingSchema,
  InventoryChannel,
  InventoryChannelSchema,
  PlacementType,
  PlacementTypeSchema,
  type CampaignStatus,
  type DeliveryPacing,
} from '../enums/campaign';
import { DeviceTypeSchema, OperatingSystemSchema, GeoLevel } from '../enums/targeting';
import { VideoPlacement, VideoPlacementSchema } from '../enums/adUnit';
import type { DayPart } from '../constants/dayParts';
import type { CampaignChannel } from '../enums/social';
import type { BusinessSettings } from './settings';
import type { SocialCampaignInfo } from './social';
import { interestSlugSchema, isoDateTimeSchema, objectIdSchema } from './common';
import { paginationQuerySchema } from './pagination';

const categorySlug = z
  .string()
  .trim()
  .regex(/^[a-z0-9-]{2,60}$/, 'Choose a category');
const label = z.string().trim().min(1).max(200);
const money = z.number().int().min(1).max(Number.MAX_SAFE_INTEGER);
const unique = <T>(list: T[]) => new Set(list).size === list.length;

/** Steps of the create-campaign wizard, in order. */
export const CAMPAIGN_WIZARD_STEPS = [
  'basics',
  'ads',
  'budget',
  'placement',
  'targeting',
  'review',
] as const;
export const CampaignWizardStepSchema = z.enum(CAMPAIGN_WIZARD_STEPS);
export type CampaignWizardStep = z.infer<typeof CampaignWizardStepSchema>;

// --- Location rules (GEO-03) ---

/**
 * Rule codes: country `IN`; state `IN-MH` (country + state code); city `gn-<geonameid>`;
 * pincode `411001`. Radius rules have a centre and 1–50 km instead of a code.
 */
export const geoRuleSchema = z.discriminatedUnion('level', [
  z.strictObject({
    level: z.literal(GeoLevel.Country),
    code: z.string().regex(/^[A-Z]{2}$/, 'Invalid country'),
    label,
  }),
  z.strictObject({
    level: z.literal(GeoLevel.State),
    code: z.string().regex(/^[A-Z]{2}-[A-Z0-9]{1,10}$/, 'Invalid state'),
    label,
  }),
  z.strictObject({
    level: z.literal(GeoLevel.City),
    code: z.string().regex(/^[a-z]{2}-[A-Za-z0-9-]{1,60}$/, 'Invalid city'),
    label,
  }),
  z.strictObject({
    level: z.literal(GeoLevel.Pincode),
    code: z.string().regex(/^[1-9]\d{5}$/, 'Invalid pincode'),
    label,
  }),
  z.strictObject({
    level: z.literal(GeoLevel.Radius),
    center: z.strictObject({
      lat: z.number().min(-90).max(90),
      lng: z.number().min(-180).max(180),
    }),
    radiusKm: z.number().int().min(1).max(50),
    label,
  }),
]);
export type GeoRule = z.infer<typeof geoRuleSchema>;

/** Same rule twice (by level and code, or by centre and radius). */
export const geoRuleKey = (rule: GeoRule): string =>
  rule.level === GeoLevel.Radius
    ? `radius:${rule.center.lat.toFixed(5)},${rule.center.lng.toFixed(5)}:${rule.radiusKm.toString()}`
    : `${rule.level}:${rule.code}`;

// --- Steps ---

export const campaignBasicsSchema = z
  .strictObject({
    name: z.string().trim().min(3, 'Enter a campaign name').max(120),
    format: AdFormatSchema,
    pricingModel: PricingModelSchema,
    bidPaise: money,
  })
  .refine((value) => isPricingModelAllowed(value.format, value.pricingModel), {
    path: ['pricingModel'],
    message: 'Banner and native ads use CPM or CPC; video ads use CPM or CPV',
  });
export type CampaignBasics = z.input<typeof campaignBasicsSchema>;

export const campaignBudgetSchema = z
  .strictObject({
    totalBudgetPaise: money,
    dailyBudgetPaise: money,
    pacing: DeliveryPacingSchema,
    startAt: isoDateTimeSchema,
    endAt: isoDateTimeSchema.nullable(),
  })
  .refine((value) => value.dailyBudgetPaise <= value.totalBudgetPaise, {
    path: ['dailyBudgetPaise'],
    message: 'The daily budget cannot be more than the total budget',
  })
  .refine((value) => !value.endAt || Date.parse(value.endAt) > Date.parse(value.startAt), {
    path: ['endAt'],
    message: 'The end must be after the start',
  });
export type CampaignBudget = z.input<typeof campaignBudgetSchema>;

/** Where a video campaign may play (plan 14 V2): one or both, each once. */
export const videoPlacementsSchema = z
  .array(VideoPlacementSchema)
  .min(1, 'Choose where the video should play')
  .max(2)
  .refine(unique, 'Each place once');
/** What a campaign without a stored choice (saved before VST-01) runs on: both. */
export const DEFAULT_VIDEO_PLACEMENTS: readonly VideoPlacement[] = [
  VideoPlacement.Outstream,
  VideoPlacement.Instream,
];

/** Websites, apps or both (plan 15 R18): one or both, each once. */
export const inventoryChannelsSchema = z
  .array(InventoryChannelSchema)
  .min(1, 'Choose where the ads should show')
  .max(2)
  .refine(unique, 'Each place once');
/** What a campaign without a stored choice (saved before M13) shows on: websites only. */
export const LEGACY_CHANNELS: readonly InventoryChannel[] = [InventoryChannel.Web];
/** What new campaigns start with: websites and apps. */
export const DEFAULT_CHANNELS: readonly InventoryChannel[] = [
  InventoryChannel.Web,
  InventoryChannel.App,
];

export const campaignPlacementSchema = z
  .strictObject({
    type: PlacementTypeSchema,
    categorySlugs: z.array(categorySlug).max(50).refine(unique, 'Each category once').default([]),
    siteIds: z.array(objectIdSchema).max(500).refine(unique, 'Each site once').default([]),
    /** Site categories this campaign never runs on (brand safety, REV-03). */
    excludedCategorySlugs: z
      .array(categorySlug)
      .max(50)
      .refine(unique, 'Each category once')
      .default([]),
    /**
     * Video campaigns (VST-01, plan 14 V2): in the page (outstream), in publishers' players
     * (instream) or both. Left out = unchanged (a new campaign starts with both while in-stream
     * video is switched on). Ignored for banner and native campaigns.
     */
    videoPlacements: videoPlacementsSchema.optional(),
    /**
     * Websites, apps or both (plan 15 R18). Left out = unchanged. It can change on a running
     * campaign without a new review.
     */
    channels: inventoryChannelsSchema.optional(),
    /** Read-only (`CampaignInfo`): accepted so the panel can send its placement as it is; ignored. */
    channelsSet: z.boolean().optional(),
  })
  .refine((value) => value.type !== PlacementType.Categories || value.categorySlugs.length > 0, {
    path: ['categorySlugs'],
    message: 'Choose at least one category',
  })
  .refine((value) => value.type !== PlacementType.Sites || value.siteIds.length > 0, {
    path: ['siteIds'],
    message: 'Choose at least one site',
  })
  .refine(
    (value) =>
      value.type !== PlacementType.Categories ||
      !value.categorySlugs.some((slug) => value.excludedCategorySlugs.includes(slug)),
    { path: ['excludedCategorySlugs'], message: 'A chosen category cannot also be excluded' },
  );
export type CampaignPlacement = z.input<typeof campaignPlacementSchema>;

export const dayPartSchema = z
  .strictObject({
    days: z.array(z.number().int().min(0).max(6)).min(1).max(7).refine(unique, 'Each day once'),
    startMinute: z.number().int().min(0).max(1_439),
    endMinute: z.number().int().min(1).max(1_440),
  })
  .refine((value) => value.endMinute > value.startMinute, {
    path: ['endMinute'],
    message: 'The end must be after the start',
  });

export const frequencyCapSchema = z.strictObject({
  count: z.number().int().min(1).max(100),
  /** 24 = per day, 168 = per week. */
  periodHours: z.union([z.literal(24), z.literal(168)]),
});

const languageCode = z.enum(
  TARGETING_LANGUAGES.map((language) => language.code) as [string, ...string[]],
);

export const campaignTargetingSchema = z
  .strictObject({
    geoInclude: z.array(geoRuleSchema).max(500).default([]),
    geoExclude: z.array(geoRuleSchema).max(500).default([]),
    devices: z.array(DeviceTypeSchema).max(4).refine(unique, 'Each device once').default([]),
    os: z.array(OperatingSystemSchema).max(5).refine(unique, 'Each system once').default([]),
    languages: z.array(languageCode).max(20).refine(unique, 'Each language once').default([]),
    /** Empty = always (TGT-03). */
    dayParts: z.array(dayPartSchema).max(50).default([]),
    frequencyCap: frequencyCapSchema.nullable().default(null),
    /**
     * Interests (INT-02, plan 14 I8): include only; the page must have one of them. Empty = all.
     * Refused while the `interestTargetingEnabled` setting is off.
     */
    interests: z
      .array(interestSlugSchema)
      .max(MAX_CAMPAIGN_INTERESTS)
      .refine(unique, 'Each interest once')
      .default([]),
  })
  .refine((value) => unique([...value.geoInclude, ...value.geoExclude].map(geoRuleKey)), {
    path: ['geoExclude'],
    message: 'The same place is listed twice',
  });
export type CampaignTargeting = z.input<typeof campaignTargetingSchema>;

// --- Requests ---

export const createCampaignRequestSchema = campaignBasicsSchema;
export type CreateCampaignRequest = CampaignBasics;

/** Saves one or more wizard steps (drafts) or edits a submitted campaign (CMP-04). */
export const updateCampaignRequestSchema = z.strictObject({
  basics: campaignBasicsSchema.optional(),
  budget: campaignBudgetSchema.optional(),
  placement: campaignPlacementSchema.optional(),
  targeting: campaignTargetingSchema.optional(),
  /** Conversion goals this campaign reports on (CNV-04); the advertiser's own active goals. */
  conversionGoalIds: z.array(objectIdSchema).max(20).refine(unique, 'Each goal once').optional(),
  wizardStep: CampaignWizardStepSchema.optional(),
});
export type UpdateCampaignRequest = z.input<typeof updateCampaignRequestSchema>;

export const campaignListQuerySchema = paginationQuerySchema.extend({
  status: CampaignStatusSchema.optional(),
  format: AdFormatSchema.optional(),
});

export const adminCampaignListQuerySchema = campaignListQuerySchema.extend({
  advertiserId: objectIdSchema.optional(),
});

/** Admin pause or stop of a campaign, or hold of an ad (ADM-04). */
export const adminReasonRequestSchema = z.strictObject({
  reason: z.string().trim().min(5, 'Give a reason of at least 5 characters').max(500),
});

// --- Responses ---

export interface CampaignStatusChange {
  status: string;
  at: string;
  reason: string | null;
  note: string | null;
  /** True when an admin made the change. */
  byAdmin: boolean;
}

export interface CampaignInfo {
  id: string;
  name: string;
  /**
   * Where it runs (M15, plan 17 S6): Adspherio's ad server, or Meta / Google through Adspherio's
   * manager accounts. Missing in data made before M15 = `adspherio`.
   */
  channel?: CampaignChannel;
  /** The channel fields and state of a Meta or Google campaign; null for Adspherio campaigns. */
  social?: SocialCampaignInfo | null;
  format: AdFormat;
  pricingModel: PricingModel;
  bidPaise: number | null;
  totalBudgetPaise: number | null;
  dailyBudgetPaise: number | null;
  spentPaise: number;
  pacing: DeliveryPacing;
  startAt: string | null;
  endAt: string | null;
  placement: {
    type: PlacementType;
    categorySlugs: string[];
    siteIds: string[];
    excludedCategorySlugs: string[];
    /** Video campaigns: outstream, instream or both (plan 14 V2). */
    videoPlacements: VideoPlacement[];
    /** Websites, apps or both (plan 15 R18); campaigns saved before M13 show on websites. */
    channels: InventoryChannel[];
    /** True only when the campaign stored its channels (false = the websites-only default). */
    channelsSet: boolean;
  };
  targeting: {
    geoInclude: GeoRule[];
    geoExclude: GeoRule[];
    devices: string[];
    os: string[];
    languages: string[];
    dayParts: DayPart[];
    frequencyCap: { count: number; periodHours: 24 | 168 } | null;
    /** Empty = every page (INT-02). */
    interests: InterestSlug[];
  };
  /** Conversion goals this campaign reports on (CNV-04). */
  conversionGoalIds: string[];
  status: CampaignStatus;
  wizardStep: CampaignWizardStep;
  adminHold: { reason: string; at: string } | null;
  ads: { total: number; approved: number; pendingReview: number; rejected: number; draft: number };
  /** Since the start, from the report rollups (lists only; CMP-03). */
  performance?: {
    impressions: number;
    viewableImpressions: number;
    clicks: number;
    videoViews: number;
    ctr: number | null;
  };
  submittedAt: string | null;
  completedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface CampaignDetail extends CampaignInfo {
  statusHistory: CampaignStatusChange[];
}

/** Limits the campaign wizard shows and checks before the API does (from the settings). */
export interface CampaignLimits {
  floors: {
    bannerCpmPaise: number;
    bannerCpcPaise: number;
    videoCpmPaise: number;
    cpvPaise: number;
    nativeCpmPaise: number;
    nativeCpcPaise: number;
  };
  minCampaignBudgetPaise: number;
  minDailyBudgetPaise: number;
  bannerMaxBytes: number;
  videoMaxBytes: number;
  videoMaxDurationSeconds: number;
  /** Largest native image file (plan 14 N4). */
  nativeImageMaxBytes: number;
  /** False while native ads are switched off (plan 14 S7): no new native campaigns. */
  nativeAdsEnabled: boolean;
  /** False while in-stream video is switched off (plan 14 S7): campaigns cannot add `instream`. */
  instreamVideoEnabled: boolean;
  /**
   * False while interest targeting is switched off (plan 14 S7): campaigns cannot save a new
   * interest list, and campaigns that list interests do not serve.
   */
  interestTargetingEnabled: boolean;
  skipAfterSeconds: number;
  cpvViewSeconds: number;
  adPolicyVersion: string;
}

// --- Floors (A4) ---

/** Lowest bid allowed for a format and pricing model, from the business settings. */
export function floorBidPaise(
  format: AdFormat,
  pricingModel: PricingModel,
  settings: Pick<
    BusinessSettings,
    | 'floorBannerCpmPaise'
    | 'floorBannerCpcPaise'
    | 'floorVideoCpmPaise'
    | 'floorCpvPaise'
    | 'floorNativeCpmPaise'
    | 'floorNativeCpcPaise'
  >,
): number {
  if (pricingModel === PricingModel.Cpv) return settings.floorCpvPaise;
  if (format === AdFormat.Native)
    return pricingModel === PricingModel.Cpc
      ? settings.floorNativeCpcPaise
      : settings.floorNativeCpmPaise;
  if (pricingModel === PricingModel.Cpc) return settings.floorBannerCpcPaise;
  return format === AdFormat.Video ? settings.floorVideoCpmPaise : settings.floorBannerCpmPaise;
}

/** Suggested bid shown in step 1: 1.5 × the floor, rounded up to a whole rupee when ≥ ₹1. */
export function suggestedBidPaise(floorPaise: number): number {
  const raw = Math.ceil(floorPaise * 1.5);
  return raw >= 100 ? Math.ceil(raw / 100) * 100 : raw;
}

/** Live delivery of a campaign from the ad server's counters (M6; reports come in M7). */
export interface CampaignDelivery {
  /** Charged today (IST), including charges not billed to the wallet yet. */
  todaySpentPaise: number;
  /** Charged in total, including charges not billed yet. */
  totalSpentPaise: number;
  /** Since the campaign started: rendered impressions, valid clicks and video views. */
  impressions: number;
  clicks: number;
  views: number;
}

// --- CMP-05: estimated reach ---

/** What the wizard sends to estimate reach (plan 09 R11). Budget and bid are optional. */
export const reachEstimateRequestSchema = z.strictObject({
  format: AdFormatSchema,
  pricingModel: PricingModelSchema,
  bidPaise: z.number().int().min(1).max(10_000_000).nullable().default(null),
  dailyBudgetPaise: z.number().int().min(1).max(1_000_000_000).nullable().default(null),
  placement: z.strictObject({
    type: PlacementTypeSchema,
    categorySlugs: z.array(categorySlug).max(50).default([]),
    siteIds: z.array(objectIdSchema).max(500).default([]),
    excludedCategorySlugs: z.array(categorySlug).max(50).default([]),
    /** Accepted so the wizard can send its placement as it is; not used by the estimate. */
    videoPlacements: videoPlacementsSchema.optional(),
    /** Websites, apps or both (plan 15 R18); left out = websites only, like a stored campaign. */
    channels: inventoryChannelsSchema.optional(),
    /** Read-only (`CampaignInfo`); accepted and ignored, like `videoPlacements`. */
    channelsSet: z.boolean().optional(),
  }),
  targeting: z.strictObject({
    geoInclude: z.array(geoRuleSchema).max(500).default([]),
    geoExclude: z.array(geoRuleSchema).max(500).default([]),
    devices: z.array(DeviceTypeSchema).max(4).default([]),
    os: z.array(OperatingSystemSchema).max(5).default([]),
    languages: z.array(languageCode).max(20).default([]),
    dayParts: z.array(dayPartSchema).max(50).default([]),
    /** Plan 14 I12: the estimate is scaled by the share of traffic on pages with these. */
    interests: z.array(interestSlugSchema).max(MAX_CAMPAIGN_INTERESTS).default([]),
  }),
});
export type ReachEstimateRequest = z.input<typeof reachEstimateRequestSchema>;

export interface ReachEstimate {
  /** False while the platform has too little matching traffic to say anything useful. */
  enoughData: boolean;
  /** Matching traffic per day (a range, ±30%). */
  impressionsPerDay: { low: number; high: number };
  peoplePerDay: { low: number; high: number };
  /** With the bid and daily budget: what the campaign can expect to buy per day. */
  expected: {
    impressionsPerDay: { low: number; high: number };
    clicksPerDay: { low: number; high: number } | null;
    viewsPerDay: { low: number; high: number } | null;
    /** What limits delivery: the budget, or the traffic available. */
    limitedBy: 'budget' | 'traffic';
  } | null;
  /** Things the estimate cannot count (for example language). */
  notes: string[];
}
