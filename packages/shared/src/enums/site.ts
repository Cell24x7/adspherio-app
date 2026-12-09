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

/** How a publisher proves they own a website. */
export const VerificationMethod = {
  MetaTag: 'meta_tag',
  HtmlFile: 'html_file',
  DnsTxt: 'dns_txt',
} as const;
export type VerificationMethod = (typeof VerificationMethod)[keyof typeof VerificationMethod];
export const VerificationMethodSchema = z.enum(VerificationMethod);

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
