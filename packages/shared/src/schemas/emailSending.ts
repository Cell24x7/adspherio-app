import { z } from 'zod';

import { emailSchema, httpsUrlSchema } from './common';

/**
 * Email sending through the MailFlow API (Admin → Platform settings → Email sending). The API key
 * is kept encrypted in the database, so no server setting is needed; it is never sent back.
 */
export const MAILFLOW_DEFAULT_API_URL = 'https://mail.veloxaio.com/api/v1/send';

export const emailSendingRequestSchema = z.strictObject({
  apiUrl: httpsUrlSchema.default(MAILFLOW_DEFAULT_API_URL),
  /** Required the first time; left out, the saved key is kept. */
  apiKey: z.string().trim().min(10, 'Paste the whole API key').max(500).optional(),
  fromName: z.string().trim().min(1, 'Write the sender name').max(100),
  fromEmail: emailSchema,
});
export type EmailSendingRequest = z.input<typeof emailSendingRequestSchema>;

export const emailSendingInfoSchema = z.object({
  /** True when emails go out through MailFlow. False: the server's own email setup is used. */
  configured: z.boolean(),
  apiUrl: z.string(),
  fromName: z.string().nullable(),
  fromEmail: z.string().nullable(),
  /** Last 4 characters of the saved key, to tell keys apart. Never the key itself. */
  keyLast4: z.string().nullable(),
  updatedAt: z.string().nullable(),
});
export type EmailSendingInfo = z.infer<typeof emailSendingInfoSchema>;

export const emailSendingTestResultSchema = z.object({ to: z.string() });
export type EmailSendingTestResult = z.infer<typeof emailSendingTestResultSchema>;
