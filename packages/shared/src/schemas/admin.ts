import { z } from 'zod';

import { AccountRejectionReasonSchema, AccountStatusSchema } from '../enums/account';
import { RoleSchema } from '../enums/roles';
import { isoDateSchema } from './common';
import { paginationQuerySchema } from './pagination';

// --- ADM-02: user management ---

export const adminUserListQuerySchema = paginationQuerySchema.extend({
  role: RoleSchema,
  status: AccountStatusSchema.optional(),
  /** Signup date range (IST days, inclusive). */
  from: isoDateSchema.optional(),
  to: isoDateSchema.optional(),
});
export type AdminUserListQuery = z.input<typeof adminUserListQuerySchema>;

export const adminUserListItemSchema = z.object({
  id: z.string(),
  name: z.string(),
  email: z.string(),
  role: RoleSchema,
  status: AccountStatusSchema,
  /** Business name (advertiser) or display name (publisher). */
  organisation: z.string().nullable(),
  isSuperAdmin: z.boolean(),
  twoFactorEnabled: z.boolean(),
  createdAt: z.string(),
  lastLoginAt: z.string().nullable(),
});
export type AdminUserListItem = z.infer<typeof adminUserListItemSchema>;

export const rejectUserRequestSchema = z.strictObject({
  reason: AccountRejectionReasonSchema,
  note: z.string().trim().max(2_000).optional(),
});
export type RejectUserRequest = z.input<typeof rejectUserRequestSchema>;

export const suspendUserRequestSchema = z.strictObject({
  reason: z.string().trim().min(5, 'Give a reason (at least 5 characters)').max(2_000),
});
export type SuspendUserRequest = z.input<typeof suspendUserRequestSchema>;

/** SEC-02: removing a closed account's personal data cannot be undone, so the admin types a word. */
export const ANONYMISE_CONFIRM_WORD = 'ANONYMISE';
export const anonymiseUserRequestSchema = z.strictObject({
  reason: z.string().trim().min(5, 'Give a reason (at least 5 characters)').max(2_000),
  confirm: z.literal(ANONYMISE_CONFIRM_WORD, {
    error: `Type ${ANONYMISE_CONFIRM_WORD} to confirm`,
  }),
});
export type AnonymiseUserRequest = z.input<typeof anonymiseUserRequestSchema>;

export const addAdminNoteRequestSchema = z.strictObject({
  text: z.string().trim().min(1, 'Write a note').max(5_000),
});

export const ACCOUNT_REJECTION_REASON_LABELS = {
  incomplete_details: 'Some details are missing',
  invalid_details: 'Some details could not be verified',
  policy_violation: 'The business does not meet our policies',
  other: 'Other',
} as const;

// --- ADM-08: audit log ---

export const auditLogQuerySchema = paginationQuerySchema.pick({ page: true, limit: true }).extend({
  actorId: z
    .string()
    .regex(/^[a-f\d]{24}$/i)
    .optional(),
  targetId: z
    .string()
    .regex(/^[a-f\d]{24}$/i)
    .optional(),
  targetType: z.string().trim().max(40).optional(),
  action: z.string().trim().max(80).optional(),
  from: isoDateSchema.optional(),
  to: isoDateSchema.optional(),
});
export type AuditLogQuery = z.input<typeof auditLogQuerySchema>;

export const auditLogItemSchema = z.object({
  id: z.string(),
  action: z.string(),
  actor: z.object({ id: z.string(), name: z.string(), email: z.string() }).nullable(),
  actorRole: z.string(),
  targetType: z.string(),
  targetId: z.string().nullable(),
  changes: z.object({ before: z.unknown().optional(), after: z.unknown().optional() }).nullable(),
  note: z.string().nullable(),
  requestId: z.string().nullable(),
  createdAt: z.string(),
});
export type AuditLogItem = z.infer<typeof auditLogItemSchema>;
