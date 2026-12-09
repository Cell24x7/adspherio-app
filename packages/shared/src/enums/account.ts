import { z } from 'zod';

/** Account lifecycle status. */
export const AccountStatus = {
  PendingEmail: 'pending_email',
  PendingProfile: 'pending_profile',
  PendingApproval: 'pending_approval',
  Active: 'active',
  Rejected: 'rejected',
  Suspended: 'suspended',
} as const;
export type AccountStatus = (typeof AccountStatus)[keyof typeof AccountStatus];
export const AccountStatusSchema = z.enum(AccountStatus);

/** Publisher legal type. */
export const PublisherType = {
  Individual: 'individual',
  Business: 'business',
} as const;
export type PublisherType = (typeof PublisherType)[keyof typeof PublisherType];
export const PublisherTypeSchema = z.enum(PublisherType);

/** Reasons an admin can give when rejecting an account. */
export const AccountRejectionReason = {
  IncompleteDetails: 'incomplete_details',
  InvalidDetails: 'invalid_details',
  PolicyViolation: 'policy_violation',
  Other: 'other',
} as const;
export type AccountRejectionReason =
  (typeof AccountRejectionReason)[keyof typeof AccountRejectionReason];
export const AccountRejectionReasonSchema = z.enum(AccountRejectionReason);
