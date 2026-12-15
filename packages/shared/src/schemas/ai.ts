/**
 * AI assistant (M14, plan 16): requests, answers, admin settings and usage. Every AI output is a
 * suggestion: the advertiser picks and edits, the reviewer decides.
 */
import { z } from 'zod';

import type { DayPart } from '../constants/dayParts';
import type { DAY_PART_PRESETS } from '../constants/dayParts';
import type { InterestSlug } from '../constants/interests';
import { NATIVE_CTA_KEYS, type NativeCtaKey } from '../constants/native';
import { AdFormatSchema, type AdFormat, type PricingModel } from '../enums/ad';
import {
  AiGoalSchema,
  AiLanguageSchema,
  type AiFeature,
  type AiLanguage,
  type AiReviewVerdict,
} from '../enums/ai';
import type { DeviceType } from '../enums/targeting';
import { adTextSchema, videoCtaTextSchema } from './ad';
import type { GeoRule, ReachEstimate } from './campaign';
import { httpsUrlSchema, isoDateSchema, objectIdSchema, pincodeSchema } from './common';

/** 1 US cent = 10,000 micros. AI costs are kept as whole US-dollar micros (never floats). */
export const USD_MICROS_PER_CENT = 10_000;

// --- Policy categories (A9, A11) ---

/** Fixed list used by the policy check (A9) and the review note's flags (A11). */
export const AI_POLICY_CATEGORIES = [
  { key: 'misleading_claim', label: 'Misleading or absolute claim' },
  { key: 'prohibited_content', label: 'Prohibited product or content' },
  { key: 'scam', label: 'Possible scam' },
  { key: 'restricted_category', label: 'Restricted category' },
  { key: 'wrong_category', label: 'Category does not match the ad' },
  { key: 'contact_details', label: 'Phone number, email or web address in the text' },
  { key: 'shouting', label: 'All capitals or too many exclamation marks' },
  { key: 'landing_mismatch', label: 'Landing page does not match the ad' },
  { key: 'low_quality', label: 'Unclear or low quality' },
  { key: 'other', label: 'Other' },
] as const;
export type AiPolicyCategory = (typeof AI_POLICY_CATEGORIES)[number]['key'];
export const AI_POLICY_CATEGORY_KEYS = AI_POLICY_CATEGORIES.map((item) => item.key) as [
  AiPolicyCategory,
  ...AiPolicyCategory[],
];
export const AiPolicyCategorySchema = z.enum(AI_POLICY_CATEGORY_KEYS);

/** A policy problem found in a text, by the deterministic check or the review helper. */
export interface AiPolicyIssue {
  category: AiPolicyCategory;
  reason: string;
}

// --- Ad text writer (AIA-02, A9) ---

/** Text lengths of the AI's suggestions that have no field of their own. */
export const AI_TEXT_LIMITS = {
  /** Video title: fills the video ad's description. */
  videoTitle: { min: 2, max: 60 },
  /** Banner image text suggestions (no image generation). */
  bannerHeadline: { min: 2, max: 40 },
  bannerLine: { min: 2, max: 60 },
  /** Input fields. */
  product: 200,
  offer: 200,
} as const;

/** Options the ad text writer returns (A9). */
export const AI_AD_TEXT_OPTIONS = { min: 3, max: 5 } as const;

const categorySlug = z
  .string()
  .trim()
  .regex(/^[a-z0-9-]{2,60}$/, 'Choose a category');

export const aiAdTextRequestSchema = z
  .strictObject({
    /** One of the advertiser's campaigns: its newest ad's landing page is read. */
    campaignId: objectIdSchema.optional(),
    /**
     * The landing page the ad will use (read server-side, SSRF-safe). Only a page on the
     * advertiser's own sites (the website in their profile, their ads' landing pages), or, for
     * a campaign's first ad, the page given with the campaignId; otherwise 400.
     */
    landingUrl: httpsUrlSchema.optional(),
    product: z
      .string()
      .trim()
      .min(2, 'Describe the product or service')
      .max(AI_TEXT_LIMITS.product),
    offer: z.string().trim().max(AI_TEXT_LIMITS.offer).optional(),
    language: AiLanguageSchema.default('en'),
    format: AdFormatSchema,
    /**
     * The ad's category: words of a restricted category are allowed only in its own ads. Used
     * only when one of the campaign's saved ads has it (never on the client's word alone).
     */
    categorySlug: categorySlug.optional(),
  })
  .refine((value) => Boolean(value.campaignId ?? value.landingUrl), {
    path: ['landingUrl'],
    message: 'Choose a campaign or enter the landing page',
  });
export type AiAdTextRequest = z.input<typeof aiAdTextRequestSchema>;

/** A native suggestion: passes the native ad's own field schemas (N2). */
export const aiNativeOptionSchema = z.strictObject({
  headline: adTextSchema(2, 50),
  body: adTextSchema(2, 120),
  ctaKey: z.enum(NATIVE_CTA_KEYS),
});
/** A video suggestion: the title fills the description, the button text the video's CTA. */
export const aiVideoOptionSchema = z.strictObject({
  title: adTextSchema(AI_TEXT_LIMITS.videoTitle.min, AI_TEXT_LIMITS.videoTitle.max),
  ctaText: adTextSchema(2, 30).pipe(videoCtaTextSchema),
});
/** A banner suggestion: text to put on the image (A9, no image generation). */
export const aiBannerOptionSchema = z.strictObject({
  headline: adTextSchema(AI_TEXT_LIMITS.bannerHeadline.min, AI_TEXT_LIMITS.bannerHeadline.max),
  line: adTextSchema(AI_TEXT_LIMITS.bannerLine.min, AI_TEXT_LIMITS.bannerLine.max),
});

export type AiAdTextOption =
  | ({ format: 'native'; ctaLabel: string } & {
      headline: string;
      body: string;
      ctaKey: NativeCtaKey;
    })
  | { format: 'video'; title: string; ctaText: string }
  | { format: 'banner'; headline: string; line: string };

/** `no_suggestion`: the model declined, or no option passed the checks. */
export type AiAnswerResult = 'ok' | 'no_suggestion';

export interface AiAdTextAnswer {
  /** True without an API key: fixed sample answers. */
  testMode: boolean;
  result: AiAnswerResult;
  format: AdFormat;
  language: AiLanguage;
  options: AiAdTextOption[];
  /** Options the model gave that failed the field or policy checks (dropped). */
  dropped: number;
  /** Whether the landing page text was used. */
  landingPageUsed: boolean;
  /** Why there is no suggestion, in plain words. */
  message: string | null;
}

// --- Targeting and budget (AIA-03, A10) ---

/** Device choices the targeting helper picks from. */
export const AI_DEVICE_PRESETS = [
  { key: 'all', label: 'All devices', devices: [] },
  { key: 'mobile', label: 'Mobile only', devices: ['mobile'] },
  { key: 'mobile_tablet', label: 'Mobile and tablet', devices: ['mobile', 'tablet'] },
  { key: 'desktop', label: 'Desktop only', devices: ['desktop'] },
] as const satisfies readonly { key: string; label: string; devices: readonly DeviceType[] }[];
export type AiDevicePreset = (typeof AI_DEVICE_PRESETS)[number]['key'];

/** Hour choices: the targeting step's day-part presets. */
export type AiHoursPreset = (typeof DAY_PART_PRESETS)[number]['key'];

/** Radius choices around a city or pincode (km). */
export const AI_RADIUS_OPTIONS_KM = [2, 5, 10, 25, 50] as const;

/** Daily budget levels the server works out from the reach estimate. */
export const AI_BUDGET_LEVELS = ['low', 'medium', 'high'] as const;
export type AiBudgetLevel = (typeof AI_BUDGET_LEVELS)[number];

export const aiTargetingRequestSchema = z
  .strictObject({
    businessType: z.string().trim().min(2, 'Describe the business').max(100),
    city: z.string().trim().min(2).max(80).optional(),
    pincode: pincodeSchema.optional(),
    goal: AiGoalSchema,
    format: AdFormatSchema,
  })
  .refine((value) => Boolean(value.city) !== Boolean(value.pincode), {
    path: ['city'],
    message: 'Enter a city or a pincode',
  });
export type AiTargetingRequest = z.input<typeof aiTargetingRequestSchema>;

export interface AiBudgetOption {
  level: AiBudgetLevel;
  dailyBudgetPaise: number;
}

/** What "Apply" fills in the wizard. The advertiser can change anything. */
export interface AiTargetingSuggestion {
  geoInclude: GeoRule[];
  devicePreset: AiDevicePreset;
  devices: DeviceType[];
  hoursPreset: AiHoursPreset;
  dayParts: DayPart[];
  interests: InterestSlug[];
  pricingModel: PricingModel;
  bidPaise: number;
  budgetLevel: AiBudgetLevel;
  dailyBudgetPaise: number;
  /** The model's explanation of its picks. */
  explanation: string;
}

export interface AiTargetingAnswer {
  testMode: boolean;
  result: AiAnswerResult;
  suggestion: AiTargetingSuggestion | null;
  /** The server's reach estimate for the suggestion (never the model's numbers). */
  reach: ReachEstimate | null;
  budgetOptions: AiBudgetOption[];
  message: string | null;
}

// --- Review helper (AIA-04, A11) ---

export interface AiReviewFlagInfo extends AiPolicyIssue {
  /** `ai` = the model's note, `rule` = the deterministic policy check. */
  source: 'ai' | 'rule';
}

/** The AI note on an ad in review. Only a hint: the reviewer decides. */
export interface AiReviewInfo {
  verdict: AiReviewVerdict;
  flags: AiReviewFlagInfo[];
  summary: string | null;
  testMode: boolean;
  at: string;
  /** False when the ad changed after the note was made (the note is about an older version). */
  current: boolean;
}

// --- Admin (A7, A8, A11) ---

export const aiSettingsRequestSchema = z.strictObject({
  /** The business settings version the edit started from (409 when someone saved meanwhile). */
  version: z.number().int().min(1),
  aiEnabled: z.boolean(),
  aiDailyRequestsPerAccount: z.number().int().min(0).max(10_000),
  aiMonthlyBudgetUsdCents: z.number().int().min(0).max(100_000_000),
  /** Left out: unchanged. */
  aiAccountMonthlyShareBps: z.number().int().min(0).max(10_000).optional(),
  /** Left out: unchanged. */
  aiDailyReviewsPerAccount: z.number().int().min(0).max(10_000).optional(),
  note: z.string().trim().max(500).optional(),
});
export type AiSettingsRequest = z.input<typeof aiSettingsRequestSchema>;

export interface AiSettingsInfo {
  aiEnabled: boolean;
  aiDailyRequestsPerAccount: number;
  aiMonthlyBudgetUsdCents: number;
  /** The most one account may use per month, as a share of the budget (basis points). */
  aiAccountMonthlyShareBps: number;
  /** AI review notes per account per IST day. */
  aiDailyReviewsPerAccount: number;
  /** Only the super admin may raise the budget or the account share. */
  canRaiseBudget: boolean;
  /** The business settings version (send it back when saving). */
  version: number;
  /** True while the API has no Anthropic key. */
  testMode: boolean;
  model: string;
}

export const aiUsageQuerySchema = z
  .strictObject({ from: isoDateSchema.optional(), to: isoDateSchema.optional() })
  .refine((value) => !value.from || !value.to || value.from <= value.to, {
    path: ['from'],
    message: '`from` must be on or before `to`',
  })
  .refine(
    (value) =>
      !value.from ||
      !value.to ||
      (Date.parse(value.to) - Date.parse(value.from)) / 86_400_000 < 180,
    { path: ['to'], message: 'At most 180 days' },
  );

export interface AiUsageRow {
  /** IST day, YYYY-MM-DD. */
  date: string;
  feature: AiFeature;
  requests: number;
  ok: number;
  refused: number;
  invalid: number;
  error: number;
  limited: number;
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
  costUsdMicros: number;
}

export interface AiUsageReport {
  from: string;
  to: string;
  rows: AiUsageRow[];
  totals: { requests: number; costUsdMicros: number };
  /** This IST month's spend against the budget. */
  month: { month: string; spentUsdMicros: number; budgetUsdCents: number };
  testMode: boolean;
  model: string;
}

export const aiAgreementQuerySchema = z.strictObject({
  weeks: z.coerce.number().int().min(1).max(26).default(12),
});

/** How often reviewers agreed with the AI note, per IST week (Monday first). */
export interface AiAgreementWeek {
  weekStart: string;
  decisions: number;
  agreed: number;
  /** agreed / decisions in basis points; null without decisions. */
  agreedBps: number | null;
}

/** What the advertiser's screens need to show the AI buttons. */
export interface AiStatus {
  enabled: boolean;
  testMode: boolean;
  dailyLimit: number;
  usedToday: number;
}
