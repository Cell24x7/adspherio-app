import { z } from 'zod';

/** Publisher website status. */
export const SiteStatus = {
  PendingVerification: 'pending_verification',
  Verified: 'verified',
  PendingApproval: 'pending_approval',
  Approved: 'approved',
  Rejected: 'rejected',
  Blocked: 'blocked',
} as const;
export type SiteStatus = (typeof SiteStatus)[keyof typeof SiteStatus];
export const SiteStatusSchema = z.enum(SiteStatus);

/**
 * How a publisher proves they own a website or an app. Apps use only `app_ads_txt` (plan 15 P7):
 * our line in app-ads.txt on the developer website listed in the store.
 */
export const VerificationMethod = {
  MetaTag: 'meta_tag',
  HtmlFile: 'html_file',
  DnsTxt: 'dns_txt',
  AppAdsTxt: 'app_ads_txt',
} as const;
export type VerificationMethod = (typeof VerificationMethod)[keyof typeof VerificationMethod];
export const VerificationMethodSchema = z.enum(VerificationMethod);

/** The methods a website can use (every one but app-ads.txt). */
export const WEB_VERIFICATION_METHODS = [
  VerificationMethod.MetaTag,
  VerificationMethod.HtmlFile,
  VerificationMethod.DnsTxt,
] as const;
export const WebVerificationMethodSchema = z.enum(WEB_VERIFICATION_METHODS);

/**
 * What a `sites` document is (plan 15 P1): a website, or a mobile app. Events, rollups, earnings
 * and reports key on the site id for both. Documents saved before M13 are websites.
 */
export const SiteKind = {
  Web: 'web',
  App: 'app',
} as const;
export type SiteKind = (typeof SiteKind)[keyof typeof SiteKind];
export const SiteKindSchema = z.enum(SiteKind);

/** Store of a publisher app (plan 15 P2, P3): the Android and iOS versions are two apps. */
export const AppPlatform = {
  Android: 'android',
  Ios: 'ios',
} as const;
export type AppPlatform = (typeof AppPlatform)[keyof typeof AppPlatform];
export const AppPlatformSchema = z.enum(AppPlatform);

/** What the last store lookup found (plan 15 P2, P9, P13). */
export const AppStoreStatus = {
  Live: 'live',
  NotFound: 'not_found',
  /** The store page could not be read: the publisher typed the name (P9). */
  Unknown: 'unknown',
} as const;
export type AppStoreStatus = (typeof AppStoreStatus)[keyof typeof AppStoreStatus];
export const AppStoreStatusSchema = z.enum(AppStoreStatus);

/** Reasons an admin can give when rejecting a website. */
export const SiteRejectionReason = {
  LowQualityContent: 'low_quality_content',
  PolicyViolation: 'policy_violation',
  NotEnoughContent: 'not_enough_content',
  OwnershipIssue: 'ownership_issue',
  Other: 'other',
} as const;
export type SiteRejectionReason = (typeof SiteRejectionReason)[keyof typeof SiteRejectionReason];
export const SiteRejectionReasonSchema = z.enum(SiteRejectionReason);
