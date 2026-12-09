import { z } from 'zod';

import { paginationQuerySchema } from './pagination';

export const NotificationLevelSchema = z.enum(['info', 'success', 'warning', 'error']);

/** One in-app notification (NTF-02). */
export const notificationSchema = z.object({
  id: z.string(),
  type: z.string(),
  level: NotificationLevelSchema,
  title: z.string(),
  body: z.string().nullable(),
  link: z.string().nullable(),
  readAt: z.string().nullable(),
  createdAt: z.string(),
});
export type NotificationItem = z.infer<typeof notificationSchema>;

export const notificationListQuerySchema = paginationQuerySchema
  .pick({ page: true, limit: true })
  .extend({ unread: z.enum(['true', 'false']).optional() });

/** A notification type the user can switch email on or off for (account settings). */
export const notificationTypeInfoSchema = z.object({
  type: z.string(),
  label: z.string(),
  category: z.enum(['security', 'money', 'account', 'campaigns', 'publishing', 'payouts']),
  /** Security and money emails cannot be turned off. */
  emailRequired: z.boolean(),
  emailEnabled: z.boolean(),
});
export type NotificationTypeInfo = z.infer<typeof notificationTypeInfoSchema>;
