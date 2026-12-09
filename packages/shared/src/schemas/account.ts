import { z } from 'zod';

import { emailSchema, indianMobileSchema, personNameSchema } from './common';

// --- AUTH-07: account settings ---

export const updateMeRequestSchema = z
  .strictObject({ name: personNameSchema, phone: indianMobileSchema })
  .partial()
  .refine((value) => Object.keys(value).length > 0, 'Nothing to update');
export type UpdateMeRequest = z.input<typeof updateMeRequestSchema>;

export const changeEmailRequestSchema = z.strictObject({
  newEmail: emailSchema,
  password: z.string().min(1, 'Enter your password').max(128),
});
export type ChangeEmailRequest = z.input<typeof changeEmailRequestSchema>;

export const sessionSchema = z.object({
  id: z.string(),
  deviceLabel: z.string(),
  location: z.string().nullable(),
  createdAt: z.string(),
  lastUsedAt: z.string(),
  current: z.boolean(),
});
export type SessionInfo = z.infer<typeof sessionSchema>;

/** Email notification choices (NTF-01). Keys are notification types; missing = on. */
export const notificationPrefsSchema = z.record(
  z.string().regex(/^[a-z_]+\.[a-z_]+$/),
  z.boolean(),
);
export const updateNotificationPrefsRequestSchema = z.strictObject({
  prefs: notificationPrefsSchema,
});
