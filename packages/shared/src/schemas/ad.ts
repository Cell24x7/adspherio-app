/**
 * Ad (creative) requests and responses (CRE-01..03, REV-01, ADM-04; plan 06 A5–A9).
 */
import { z } from 'zod';

import { AD_SIZES } from '../constants/adSizes';
import { NATIVE_CTA_KEYS, NATIVE_TEXT_LIMITS, type NativeCtaKey } from '../constants/native';
import { AdFormat, AdFormatSchema, AdRejectionReasonSchema, AdStatusSchema } from '../enums/ad';
import type { AdPausedBy, AdRejectionReason, AdStatus } from '../enums/ad';
import { httpsUrlSchema, objectIdSchema } from './common';
import { paginationQuerySchema } from './pagination';

const categorySlug = z
  .string()
  .trim()
  .regex(/^[a-z0-9-]{2,60}$/, 'Choose a category');
const sizeKey = z.enum(AD_SIZES.map((size) => size.key) as [string, ...string[]]);
/** Storage key returned by the upload confirm step. */
const fileKey = z
  .string()
  .trim()
  .min(1)
  .max(300)
  .regex(/^[A-Za-z0-9/_.-]+$/, 'Upload the file again');

export const bannerInputSchema = z.strictObject({ size: sizeKey, fileKey });
export type BannerInput = z.infer<typeof bannerInputSchema>;

const common = {
  name: z.string().trim().min(2, 'Enter an ad name').max(120),
  landingUrl: httpsUrlSchema,
  /** Adds utm_source, utm_medium and utm_campaign when missing (A5). */
  addUtm: z.boolean().default(true),
  /** Adds `adsp_cid` to the landing URL on every click, for conversion tracking (CNV-02). */
  appendClickId: z.boolean().default(true),
  categorySlug,
  policyAccepted: z.literal(true, { error: 'Accept the ad content policy' }),
};

export const bannerAdRequestSchema = z.strictObject({
  format: z.literal(AdFormat.Banner),
  ...common,
  altText: z.string().trim().min(2, 'Describe the image').max(150),
  banners: z
    .array(bannerInputSchema)
    .min(1, 'Upload at least one size')
    .max(AD_SIZES.length)
    .refine(
      (list) => new Set(list.map((banner) => banner.size)).size === list.length,
      'One image per size',
    ),
});

/** The button text on a video ad (also checked on AI suggestions, plan 16 A9). */
export const videoCtaTextSchema = z.string().trim().min(2).max(30);

export const videoAdRequestSchema = z.strictObject({
  format: z.literal(AdFormat.Video),
  ...common,
  altText: z.string().trim().max(150).optional(),
  videoKey: fileKey,
  skippable: z.boolean(),
  ctaText: videoCtaTextSchema.optional(),
  /** Shown when the video cannot play. */
  companionBanner: bannerInputSchema.optional(),
});

// --- Native (NAT-01, plan 14 N2, N3) ---

/**
 * `<` and `>`, control characters and invisible format characters (zero-width spaces, direction
 * marks and overrides, the byte-order mark, soft hyphens). They could hide or fake text in the ad.
 * The zero-width joiner and non-joiner (U+200D, U+200C) are allowed: Hindi spellings and emoji
 * need them. Tabs and line breaks are white space: they are collapsed, not refused.
 */
/* eslint-disable no-control-regex -- control characters are exactly what is refused */
const NATIVE_TEXT_REFUSED =
  /[<>\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F-\u009F]|(?![\u200C\u200D])\p{Cf}/u;
/* eslint-enable no-control-regex */

/**
 * Ad text: trimmed, inner white space collapsed to one space; length in characters (not UTF-16
 * units). Refuses `<`, `>` and hidden or control characters. Native texts and the AI's text
 * suggestions (plan 16 A9) use it.
 */
export const adTextSchema = (min: number, max: number) =>
  z
    .string()
    .max(1_000)
    .refine((value) => !NATIVE_TEXT_REFUSED.test(value), {
      message: 'Remove <, > and hidden or control characters',
    })
    .transform((value) => value.replace(/\s+/g, ' ').trim())
    .refine((value) => [...value].length >= min && [...value].length <= max, {
      message: `Use ${String(min)}–${String(max)} characters`,
    });

/** A native ad text field within its limits (N2). */
export const nativeTextSchema = (field: keyof typeof NATIVE_TEXT_LIMITS) =>
  adTextSchema(NATIVE_TEXT_LIMITS[field].min, NATIVE_TEXT_LIMITS[field].max);

export const nativeAdInputSchema = z.strictObject({
  headline: nativeTextSchema('headline'),
  body: nativeTextSchema('body'),
  brandName: nativeTextSchema('brandName'),
  ctaKey: z.enum(NATIVE_CTA_KEYS, { error: 'Choose a button' }),
  /** 1200×628 (required). */
  imageKey: fileKey,
  /** 1:1, 600–1200 px (optional). */
  squareImageKey: fileKey.optional(),
  /** 1:1, 128–512 px (required). */
  logoKey: fileKey,
});
export type NativeAdInput = z.input<typeof nativeAdInputSchema>;

/** The headline is the image's alt text (N2), so a native ad has no separate description. */
export const nativeAdRequestSchema = z.strictObject({
  format: z.literal(AdFormat.Native),
  ...common,
  native: nativeAdInputSchema,
});

export const adRequestSchema = z.discriminatedUnion('format', [
  bannerAdRequestSchema,
  videoAdRequestSchema,
  nativeAdRequestSchema,
]);
export type AdRequest = z.input<typeof adRequestSchema>;

// --- Admin review (REV-01) ---

export const approveAdRequestSchema = z.strictObject({
  note: z.string().trim().max(2_000).optional(),
  /** Corrected ad category, when the advertiser chose the wrong one. */
  categorySlug: categorySlug.optional(),
});

export const rejectAdRequestSchema = z.strictObject({
  reason: AdRejectionReasonSchema,
  note: z.string().trim().max(2_000).optional(),
});

export const bulkApproveAdsRequestSchema = z.strictObject({
  ids: z
    .array(objectIdSchema)
    .min(1)
    .max(50)
    .refine((list) => new Set(list).size === list.length, 'Each ad once'),
});

export const adminAdListQuerySchema = paginationQuerySchema.extend({
  /** `review` = the review queue (pending ads and pending changes), oldest first. */
  view: z.enum(['review', 'all']).default('review'),
  status: AdStatusSchema.optional(),
  format: AdFormatSchema.optional(),
  advertiserId: objectIdSchema.optional(),
});

export const AD_REJECTION_REASON_LABELS = {
  misleading: 'Misleading',
  prohibited_content: 'Prohibited content',
  broken_link: 'Broken link',
  low_quality: 'Low quality',
  wrong_category: 'Wrong category',
  other: 'Other',
} as const satisfies Record<AdRejectionReason, string>;

// --- Responses ---

export interface AdFileInfo {
  url: string;
  mime: string;
  bytes: number;
}

export interface AdBannerInfo extends AdFileInfo {
  size: string;
  width: number;
  height: number;
  key: string;
}

export interface AdVideoInfo {
  key: string;
  url: string;
  mime: string;
  bytes: number;
  processing: 'pending' | 'ready' | 'failed';
  processingError: string | null;
  durationMs: number | null;
  width: number | null;
  height: number | null;
  aspectRatio: string | null;
  posterUrl: string | null;
  /** 720p copy, when one was made. */
  transcodedUrl: string | null;
  skippable: boolean;
  skipAfterSeconds: number | null;
  ctaText: string | null;
  companionBanner: AdBannerInfo | null;
}

/** A native image with its size and the small copy the ad server serves (plan 14 N4). */
export interface AdNativeImageInfo extends AdFileInfo {
  key: string;
  width: number;
  height: number;
  /** The small copy (600×314, 300×300 or 96×96). */
  smallUrl: string;
}

export interface AdNativeInfo {
  headline: string;
  body: string;
  brandName: string;
  ctaKey: NativeCtaKey;
  /** The button text of `ctaKey`. */
  ctaLabel: string;
  image: AdNativeImageInfo;
  squareImage: AdNativeImageInfo | null;
  logo: AdNativeImageInfo;
}

/** The creative fields that need review when they change (A7). */
export interface AdCreativeInfo {
  banners: AdBannerInfo[];
  video: AdVideoInfo | null;
  /** Native ads (NAT-01); null for the other formats. */
  native: AdNativeInfo | null;
  landingUrl: string;
  landingDomain: string;
}

export interface AdInfo extends AdCreativeInfo {
  id: string;
  campaignId: string;
  name: string;
  format: AdFormat;
  status: AdStatus;
  altText: string | null;
  categorySlug: string;
  /** Adds `adsp_cid` to the landing URL on clicks (CNV-02). */
  appendClickId: boolean;
  policyAcceptedAt: string | null;
  review: {
    decision: 'approved' | 'rejected';
    reason: AdRejectionReason | null;
    note: string | null;
    at: string;
  } | null;
  /** Edits to an approved ad, waiting for review. The approved version keeps running. */
  pendingChange: (AdCreativeInfo & { categorySlug: string; submittedAt: string }) | null;
  adminHold: { action: 'pause' | 'archive'; reason: string; at: string } | null;
  /** Who paused the ad (plan 13 D11); null when it is not paused. */
  pausedBy: AdPausedBy | null;
  submittedAt: string | null;
  createdAt: string;
  updatedAt: string;
}
