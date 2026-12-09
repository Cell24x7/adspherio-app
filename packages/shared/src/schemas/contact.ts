import { z } from 'zod';

import { emailSchema, indianMobileSchema, personNameSchema } from './common';
import { paginationQuerySchema } from './pagination';

/** Contact form on adspherio.com (website plan C2). Values match the website's form. */
export const CONTACT_ROLES = ['advertiser', 'publisher', 'other'] as const;
export const CONTACT_TOPICS = [
  'general',
  'advertising',
  'publishing',
  'payments',
  'report_ad',
  'other',
] as const;
export const CONTACT_MESSAGE_STATUSES = ['new', 'handled'] as const;
export type ContactRole = (typeof CONTACT_ROLES)[number];
export type ContactTopic = (typeof CONTACT_TOPICS)[number];
export type ContactMessageStatus = (typeof CONTACT_MESSAGE_STATUSES)[number];

export const contactMessageRequestSchema = z.strictObject({
  name: personNameSchema,
  email: emailSchema,
  /** Optional; an empty value counts as not given. */
  phone: z.union([z.literal('').transform(() => undefined), indianMobileSchema]).optional(),
  role: z.enum(CONTACT_ROLES, { error: 'Choose one' }),
  topic: z.enum(CONTACT_TOPICS, { error: 'Choose a topic' }),
  message: z
    .string()
    .trim()
    .min(20, 'Write at least 20 characters so we can help')
    .max(2_000, 'Keep the message under 2,000 characters'),
  /** Spam trap: hidden from people. Any value means a bot. */
  website: z.string().max(500).optional(),
  /** Cloudflare Turnstile token (form posts send it as `cf-turnstile-response`). */
  turnstileToken: z.string().max(4_096).optional(),
  consent: z.literal(true, { error: 'Please agree so we can reply to you' }),
});
export type ContactMessageRequest = z.input<typeof contactMessageRequestSchema>;

export const contactMessageListQuerySchema = paginationQuerySchema
  .pick({ page: true, limit: true })
  .extend({ status: z.enum(CONTACT_MESSAGE_STATUSES).optional() });

/** One message in the admin list. */
export interface ContactMessageItem {
  id: string;
  name: string;
  email: string;
  phone: string | null;
  role: ContactRole;
  topic: ContactTopic;
  message: string;
  status: ContactMessageStatus;
  handledAt: string | null;
  handledBy: { name: string; email: string } | null;
  createdAt: string;
}
