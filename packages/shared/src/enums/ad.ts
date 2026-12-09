import { z } from 'zod';

/** Ad formats. Native and interstitial are added in Phase 2. */
export const AdFormat = {
  Banner: 'banner',
  Video: 'video',
} as const;
export type AdFormat = (typeof AdFormat)[keyof typeof AdFormat];
export const AdFormatSchema = z.enum(AdFormat);

/** What the advertiser pays for. */
export const PricingModel = {
  Cpm: 'cpm',
  Cpc: 'cpc',
  Cpv: 'cpv',
} as const;
export type PricingModel = (typeof PricingModel)[keyof typeof PricingModel];
export const PricingModelSchema = z.enum(PricingModel);

/** Pricing models allowed for each ad format. */
export const PRICING_MODELS_BY_FORMAT = {
  [AdFormat.Banner]: [PricingModel.Cpm, PricingModel.Cpc],
  [AdFormat.Video]: [PricingModel.Cpm, PricingModel.Cpv],
} as const satisfies Record<AdFormat, readonly PricingModel[]>;

/** True when `model` can be used with `format` (banner: CPM/CPC, video: CPM/CPV). */
export function isPricingModelAllowed(format: AdFormat, model: PricingModel): boolean {
  return (PRICING_MODELS_BY_FORMAT[format] as readonly PricingModel[]).includes(model);
}

/** Ad (creative) status, including review state. */
export const AdStatus = {
  Draft: 'draft',
  PendingReview: 'pending_review',
  Approved: 'approved',
  Rejected: 'rejected',
  Paused: 'paused',
  Archived: 'archived',
} as const;
export type AdStatus = (typeof AdStatus)[keyof typeof AdStatus];
export const AdStatusSchema = z.enum(AdStatus);

/** Reasons a reviewer can give when rejecting an ad. */
export const AdRejectionReason = {
  Misleading: 'misleading',
  ProhibitedContent: 'prohibited_content',
  BrokenLink: 'broken_link',
  LowQuality: 'low_quality',
  WrongCategory: 'wrong_category',
  Other: 'other',
} as const;
export type AdRejectionReason = (typeof AdRejectionReason)[keyof typeof AdRejectionReason];
export const AdRejectionReasonSchema = z.enum(AdRejectionReason);
