/**
 * Instagram, Facebook and Google ads (M15, plan 17): requests and responses for the admin
 * connection, social campaign fields, social stats and the channel cards. Money is whole paise.
 */
import { z } from 'zod';

import { AdFormat } from '../enums/ad';
import {
  AudienceGenderSchema,
  ChannelCampaignStatus,
  ChannelReviewStatus,
  GoogleCampaignType,
  GoogleCampaignTypeSchema,
  KeywordMatchTypeSchema,
  MetaCallToAction,
  MetaCallToActionSchema,
  MetaObjectiveSchema,
  MetaPlacementSchema,
  SocialChannel,
  SocialChannelSchema,
  type AudienceGender,
  type GoogleCampaignType as GoogleType,
  type KeywordMatchType,
  type MetaObjective,
  type MetaPlacement,
  type SocialAccountStatus,
  type SocialConnectionStatus,
  type SocialPlacementChannel,
} from '../enums/social';
import { httpsUrlSchema, isoDateSchema } from './common';

const unique = <T>(list: T[]) => new Set(list).size === list.length;
const text = (max: number) => z.string().trim().min(1).max(max);

// --- Channel settings (S6) ---

/** Meta (Instagram and Facebook) fields of a social campaign. */
export const metaSettingsSchema = z
  .strictObject({
    objective: MetaObjectiveSchema,
    placements: z
      .array(MetaPlacementSchema)
      .min(1, 'Choose at least one placement')
      .max(4)
      .refine(unique, 'Each placement once'),
    ageMin: z.number().int().min(18).max(65).default(18),
    ageMax: z.number().int().min(18).max(65).default(65),
    /** Empty = everyone. */
    genders: z.array(AudienceGenderSchema).max(2).refine(unique, 'Each gender once').default([]),
    /** The text above the image or video. */
    primaryText: text(500),
    headline: text(100),
    callToAction: MetaCallToActionSchema.default(MetaCallToAction.LearnMore),
  })
  .refine((value) => value.ageMin <= value.ageMax, {
    path: ['ageMax'],
    message: 'The highest age must be at least the lowest',
  });
export type MetaSettings = z.output<typeof metaSettingsSchema>;

export const googleKeywordSchema = z.strictObject({
  text: z
    .string()
    .trim()
    .min(1)
    .max(80)
    .regex(/^[^!@%^*()={};~`<>?\\|]+$/, 'Keywords cannot contain special characters'),
  matchType: KeywordMatchTypeSchema.default('broad'),
});

/** Google Ads fields of a social campaign. Search needs keywords and text ads. */
export const googleSettingsSchema = z
  .strictObject({
    campaignType: GoogleCampaignTypeSchema,
    keywords: z.array(googleKeywordSchema).max(200).default([]),
    /** Responsive search ad: 3–15 headlines of up to 30 characters. */
    headlines: z.array(text(30)).max(15).refine(unique, 'Each headline once').default([]),
    /** 2–4 descriptions of up to 90 characters. */
    descriptions: z.array(text(90)).max(4).refine(unique, 'Each description once').default([]),
    /** Where a search ad leads (display and video ads use their ad's landing page). */
    finalUrl: httpsUrlSchema.optional(),
    /** Display and video only; empty = everyone. */
    genders: z.array(AudienceGenderSchema).max(2).refine(unique, 'Each gender once').default([]),
  })
  .superRefine((value, ctx) => {
    if (value.campaignType !== GoogleCampaignType.Search) return;
    if (value.keywords.length === 0)
      ctx.addIssue({ code: 'custom', path: ['keywords'], message: 'Add at least one keyword' });
    if (value.headlines.length < 3)
      ctx.addIssue({ code: 'custom', path: ['headlines'], message: 'Add at least 3 headlines' });
    if (value.descriptions.length < 2)
      ctx.addIssue({
        code: 'custom',
        path: ['descriptions'],
        message: 'Add at least 2 descriptions',
      });
    if (!value.finalUrl)
      ctx.addIssue({ code: 'custom', path: ['finalUrl'], message: 'Enter the landing page' });
  });
export type GoogleSettings = z.output<typeof googleSettingsSchema>;

/** Banner (image) or video: what the campaign's Adspherio ads are (S7). */
const socialFormatSchema = z.enum([AdFormat.Banner, AdFormat.Video]);

/**
 * Creates a social campaign draft (S6). Budget, dates and location targeting are saved through
 * the usual campaign update (`PATCH /advertiser/campaigns/:id`); there is no bid.
 */
export const createSocialCampaignRequestSchema = z
  .discriminatedUnion('channel', [
    z.strictObject({
      channel: z.literal(SocialChannel.Meta),
      name: z.string().trim().min(3, 'Enter a campaign name').max(120),
      format: socialFormatSchema.default(AdFormat.Banner),
      meta: metaSettingsSchema,
    }),
    z.strictObject({
      channel: z.literal(SocialChannel.Google),
      name: z.string().trim().min(3, 'Enter a campaign name').max(120),
      /** Display: banner; video (YouTube): video; search: no Adspherio ad needed. */
      format: socialFormatSchema.optional(),
      google: googleSettingsSchema,
    }),
  ])
  .superRefine((value, ctx) => {
    if (value.channel !== SocialChannel.Google || !value.format) return;
    const wanted = value.google.campaignType === GoogleCampaignType.Video ? 'video' : 'banner';
    if (value.format !== wanted)
      ctx.addIssue({
        code: 'custom',
        path: ['format'],
        message:
          value.google.campaignType === GoogleCampaignType.Video
            ? 'Video campaigns use video ads'
            : 'Display and search campaigns use banner ads',
      });
  });
export type CreateSocialCampaignRequest = z.input<typeof createSocialCampaignRequestSchema>;

/** Changes the channel fields of a social campaign (pushed to the channel at once, S8). */
export const updateSocialSettingsRequestSchema = z.union([
  z.strictObject({ meta: metaSettingsSchema }),
  z.strictObject({ google: googleSettingsSchema }),
]);
export type UpdateSocialSettingsRequest = z.input<typeof updateSocialSettingsRequestSchema>;

/** Our review of a Google search campaign's text ad (no Adspherio ad to review, S7). */
export const socialTextReviewRequestSchema = z.discriminatedUnion('decision', [
  z.strictObject({ decision: z.literal('approve') }),
  z.strictObject({
    decision: z.literal('reject'),
    reason: z.string().trim().min(5, 'Give a reason of at least 5 characters').max(500),
  }),
]);

// --- Admin connection (S4) ---

export const oauthCallbackRequestSchema = z.strictObject({
  code: z.string().trim().min(1).max(2_000),
  state: z
    .string()
    .trim()
    .regex(/^[\w-]{20,100}$/, 'Invalid state'),
});

export const socialChannelParamsSchema = z.strictObject({ channel: SocialChannelSchema });

/** Fake provider controls (local, test and e2e only; plan 17 S3). */
export const fakeSimulateRequestSchema = z.discriminatedUnion('action', [
  /** Spend accrues for `hours` hours on every running fake campaign. */
  z.strictObject({
    action: z.literal('accrue'),
    hours: z.number().int().min(1).max(48).default(1),
    at: z.iso.datetime({ offset: true }).optional(),
  }),
  z.strictObject({
    action: z.literal('review'),
    externalCampaignId: z.string().min(1).max(100),
    status: z.enum([ChannelReviewStatus.Approved, ChannelReviewStatus.Rejected]),
    reason: z.string().max(300).optional(),
  }),
  z.strictObject({
    action: z.literal('status'),
    externalCampaignId: z.string().min(1).max(100),
    status: z.enum([
      ChannelCampaignStatus.Active,
      ChannelCampaignStatus.Paused,
      ChannelCampaignStatus.Removed,
    ]),
  }),
  z.strictObject({
    action: z.literal('fail'),
    channel: SocialChannelSchema.optional(),
    operation: z.string().max(40).optional(),
    error: z.enum(['rate_limited', 'auth', 'unavailable', 'invalid']),
    times: z.number().int().min(1).max(20).default(1),
  }),
]);
export type FakeSimulateRequest = z.input<typeof fakeSimulateRequestSchema>;

export const socialStatsQuerySchema = z
  .strictObject({ from: isoDateSchema, to: isoDateSchema })
  .refine((value) => value.from <= value.to, {
    path: ['to'],
    message: 'The end is before the start',
  });

// --- Responses ---

export interface SocialStatus {
  /** `SOCIAL_ADS_ENABLED` in the API's environment. */
  envEnabled: boolean;
  /** The `socialAdsEnabled` business setting. */
  settingEnabled: boolean;
  /** Both on: advertisers can use social campaigns and the jobs run. */
  active: boolean;
  providerMode: 'fake' | 'live';
  channels: { channel: SocialChannel; connected: boolean }[];
  feeBps: number;
}

export interface SocialConnectionInfo {
  channel: SocialChannel;
  status: SocialConnectionStatus;
  managerAccount: { id: string; name: string } | null;
  scopes: string[];
  tokenExpiresAt: string | null;
  connectedAt: string | null;
  connectedBy: { id: string; name: string } | null;
  childAccounts: number;
  health: {
    lastRefreshAt: string | null;
    lastErrorAt: string | null;
    /** Short reason of the last error (never a token or a response body). */
    lastError: string | null;
    errorsLast24h: number;
    rateLimit: { usagePercent: number | null; hitsLast24h: number; lastLimitedAt: string | null };
    lastSyncAt: string | null;
    lastSpendPullAt: string | null;
    /** Charges held for an admin's review (plan 17 security fixes M3, L6). */
    heldCharges: number;
  };
}

/** Why a day's charge was held instead of taken from the wallet (security fixes M3, L6). */
export const SOCIAL_HOLD_REASONS = [
  /** The channel reported more than 2× the campaign's channel daily budget. */
  'over_daily_cap',
  /** The charge would take the campaign past its total budget. */
  'over_total_budget',
] as const;
export type SocialHoldReason = (typeof SOCIAL_HOLD_REASONS)[number];

/** A held charge on the admin social page. Money in paise. */
export interface SocialChargeHoldInfo {
  id: string;
  date: string;
  channel: SocialChannel;
  campaignId: string;
  campaignName: string;
  advertiserId: string;
  reason: SocialHoldReason;
  /** Spend + fee the channel's numbers asked for beyond what was charged. */
  heldPaise: number;
  status: 'open' | 'approved' | 'dismissed';
  note: string | null;
  createdAt: string;
  updatedAt: string;
}

/** An admin's decision on a held charge: charge it after all, or never charge it. */
export const socialHoldDecisionRequestSchema = z.strictObject({
  decision: z.enum(['approve', 'dismiss']),
  reason: z.string().trim().min(5).max(500),
});
export type SocialHoldDecisionRequest = z.input<typeof socialHoldDecisionRequestSchema>;

export interface SocialAccountInfo {
  id: string;
  advertiserId: string;
  advertiserName: string | null;
  channel: SocialChannel;
  externalId: string;
  name: string;
  status: SocialAccountStatus;
  createdAt: string;
}

/** The social part of a campaign (`CampaignInfo.social`). */
export interface SocialCampaignInfo {
  channel: SocialChannel;
  meta: {
    objective: MetaObjective;
    placements: MetaPlacement[];
    ageMin: number;
    ageMax: number;
    genders: AudienceGender[];
    primaryText: string;
    headline: string;
    callToAction: MetaCallToAction;
  } | null;
  google: {
    campaignType: GoogleType;
    keywords: { text: string; matchType: KeywordMatchType }[];
    headlines: string[];
    descriptions: string[];
    finalUrl: string | null;
    genders: AudienceGender[];
  } | null;
  /** The service fee this campaign is charged (set when it is launched). */
  feeBps: number | null;
  /** What the channel may spend per day: the daily budget less the fee. */
  channelDailyBudgetPaise: number | null;
  launched: boolean;
  channelStatus: ChannelCampaignStatus;
  review: { status: ChannelReviewStatus; reason: string | null; at: string | null };
  lastSyncAt: string | null;
  /** True while a change could not be sent to the channel yet (retried every 15 minutes). */
  syncPending: boolean;
  /**
   * Keywords changed after our review: they wait for an admin's approval; the channel keeps the
   * approved ones meanwhile (security fixes L4).
   */
  textReviewPending: boolean;
  /** While keywords wait for review: the approved ones the channel still runs. Null otherwise. */
  approvedKeywords: { text: string; matchType: KeywordMatchType }[] | null;
  /**
   * Why the last change was refused by the channel or by our checks, when the advertiser can fix
   * it (for example a place that cannot be targeted there). Null otherwise.
   */
  syncProblem: string | null;
}

/** One channel's numbers (S11). Money in paise; spend includes the service fee. */
export interface ChannelTotals {
  channel: 'adspherio' | SocialPlacementChannel;
  label: string;
  impressions: number;
  clicks: number;
  spendPaise: number;
  conversions: number;
  ctr: number | null;
}

/** "All channels" (SOC-05): each channel and their sum. */
export interface ChannelStats {
  from: string;
  to: string;
  channels: ChannelTotals[];
  total: Omit<ChannelTotals, 'channel' | 'label'>;
}

/**
 * What the channel may spend per day so that spend plus the service fee stays within the
 * advertiser's daily budget (S9): floor(budget × 10,000 / (10,000 + fee)).
 */
export function channelBudgetPaise(walletBudgetPaise: number, feeBps: number): number {
  if (!Number.isSafeInteger(walletBudgetPaise) || walletBudgetPaise < 0)
    throw new RangeError('budget must be whole paise');
  if (!Number.isInteger(feeBps) || feeBps < 0 || feeBps > 10_000)
    throw new RangeError('feeBps must be 0–10,000');
  return Number((BigInt(walletBudgetPaise) * 10_000n) / BigInt(10_000 + feeBps));
}

export const SOCIAL_CHANNEL_LABELS = {
  [SocialChannel.Meta]: 'Instagram and Facebook',
  [SocialChannel.Google]: 'Google',
} as const;
