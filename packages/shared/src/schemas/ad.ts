/**
 * Ad (creative) requests and responses (CRE-01..03, REV-01, ADM-04; plan 06 A5–A9).
 */
import { z } from 'zod';

import { AD_SIZES } from '../constants/adSizes';
import { AdFormat, AdRejectionReasonSchema, AdStatusSchema } from '../enums/ad';
import type { AdRejectionReason, AdStatus } from '../enums/ad';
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

export const videoAdRequestSchema = z.strictObject({
  format: z.literal(AdFormat.Video),
  ...common,
  altText: z.string().trim().max(150).optional(),
  videoKey: fileKey,
  skippable: z.boolean(),
  ctaText: z.string().trim().min(2).max(30).optional(),
  /** Shown when the video cannot play. */
  companionBanner: bannerInputSchema.optional(),
});

export const adRequestSchema = z.discriminatedUnion('format', [
  bannerAdRequestSchema,
  videoAdRequestSchema,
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
  format: z.enum([AdFormat.Banner, AdFormat.Video]).optional(),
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

/** The creative fields that need review when they change (A7). */
export interface AdCreativeInfo {
  banners: AdBannerInfo[];
  video: AdVideoInfo | null;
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
  submittedAt: string | null;
  createdAt: string;
  updatedAt: string;
}
