import {
  buildPageMeta,
  formatIST,
  type NotificationItem,
  type NotificationTypeInfo,
  type PageMeta,
  type Role,
} from '@adspherio/shared';
import { Types } from 'mongoose';

import { env } from '@/config/env';
import { notFound } from '@/lib/errors';
import { logger } from '@/lib/logger';
import { sendEmail } from '@/modules/email/email.service';
import { UserModel } from '@/modules/users/user.model';

import { NotificationModel, type Notification } from './notification.model';
import {
  NOTIFICATION_TYPES,
  isNotificationType,
  type NotificationData,
  type NotificationType,
} from './notification.types';

export interface NotifyOptions {
  /** Send the email to this address instead of the user's (for example the old email). */
  emailTo?: string;
  /** Skip the in-app row (email only). */
  emailOnly?: boolean;
  /** Skip the email (a richer email, such as the payment receipt, is sent separately). */
  inAppOnly?: boolean;
  related?: { type: string; id: Types.ObjectId | string };
}

/** IST time for notification texts, for example "7 Dec 2026, 7:15 pm". */
export const notificationTime = (date = new Date()): string => formatIST(date, 'datetime');

/**
 * The one way to notify a user (NTF-01): writes the in-app notification and queues the email if
 * the type is required or the user did not switch it off. Never throws: the action that caused
 * the notification has already happened, so a failure here is logged instead.
 */
export async function notify<T extends NotificationType>(
  userId: Types.ObjectId | string,
  type: T,
  data: NotificationData<T>,
  options: NotifyOptions = {},
): Promise<void> {
  try {
    const definition = NOTIFICATION_TYPES[type];
    const built = (
      definition.build as (input: NotificationData<T>) => ReturnType<typeof definition.build>
    )(data);
    const user = await UserModel.findById(userId).select('email name emailOptOuts isHouse').lean();
    if (!user) return;

    if (!options.emailOnly) {
      await NotificationModel.create({
        userId: user._id,
        type,
        level: built.level,
        title: built.title,
        body: built.body,
        ...(built.link ? { link: built.link } : {}),
        ...(options.related
          ? { relatedType: options.related.type, relatedId: options.related.id }
          : {}),
      });
    }

    // The house account has no mailbox (house ads): its notifications stay in the app.
    const emailOn =
      !options.inAppOnly &&
      !user.isHouse &&
      (definition.emailRequired || !user.emailOptOuts?.includes(type));
    if (!emailOn) return;
    await sendEmail({
      template: 'notification',
      to: options.emailTo ?? user.email,
      props: {
        name: user.name,
        title: built.title,
        paragraphs: built.email.paragraphs,
        ...(built.email.details ? { details: built.email.details } : {}),
        ...(built.email.notice ? { notice: built.email.notice } : {}),
        ...(built.email.ctaLabel && built.link
          ? { cta: { label: built.email.ctaLabel, url: `${env.WEB_APP_URL}${built.link}` } }
          : {}),
      },
      related: options.related ?? { type: 'user', id: user._id },
    });
  } catch (error) {
    logger.error({ err: error, type, userId: userId.toString() }, 'notification failed');
  }
}

/** Notifies every active admin (for example a new account waiting for approval). */
export async function notifyAdmins<T extends NotificationType>(
  type: T,
  data: NotificationData<T>,
): Promise<void> {
  const admins = await UserModel.find({ role: 'admin', status: 'active' }).select('_id').lean();
  await Promise.all(admins.map((admin) => notify(admin._id, type, data)));
}

function toItem(row: Notification): NotificationItem {
  return {
    id: row._id.toString(),
    type: row.type,
    level: row.level,
    title: row.title,
    body: row.body ?? null,
    link: row.link ?? null,
    readAt: row.readAt?.toISOString() ?? null,
    createdAt: row.createdAt.toISOString(),
  };
}

export async function listNotifications(
  userId: string,
  query: { page: number; limit: number; unread?: 'true' | 'false' | undefined },
): Promise<{ items: NotificationItem[]; meta: PageMeta }> {
  const filter = {
    userId: new Types.ObjectId(userId),
    ...(query.unread === 'true' ? { readAt: null } : {}),
  };
  const [rows, total] = await Promise.all([
    NotificationModel.find(filter)
      .sort({ createdAt: -1 })
      .skip((query.page - 1) * query.limit)
      .limit(query.limit)
      .lean(),
    NotificationModel.countDocuments(filter),
  ]);
  return { items: rows.map(toItem), meta: buildPageMeta(query.page, query.limit, total) };
}

export function unreadCount(userId: string): Promise<number> {
  return NotificationModel.countDocuments({ userId: new Types.ObjectId(userId), readAt: null });
}

export async function markRead(userId: string, id: string): Promise<void> {
  const result = await NotificationModel.updateOne(
    { _id: id, userId: new Types.ObjectId(userId) },
    { $set: { readAt: new Date() } },
  );
  if (!result.matchedCount) throw notFound('Notification not found');
}

export async function markAllRead(userId: string): Promise<number> {
  const result = await NotificationModel.updateMany(
    { userId: new Types.ObjectId(userId), readAt: null },
    { $set: { readAt: new Date() } },
  );
  return result.modifiedCount;
}

/** The types a role can receive, with the user's email choices (account settings). */
export async function listPreferences(userId: string, role: Role): Promise<NotificationTypeInfo[]> {
  const user = await UserModel.findById(userId).select('emailOptOuts').lean();
  return Object.entries(NOTIFICATION_TYPES)
    .filter(([, definition]) => (definition.audience as readonly string[]).includes(role))
    .map(([type, definition]) => ({
      type,
      label: definition.label,
      category: definition.category,
      emailRequired: definition.emailRequired,
      emailEnabled: definition.emailRequired || !user?.emailOptOuts?.includes(type),
    }));
}

/** Saves email on/off choices. Unknown types and required types are ignored. */
export async function updatePreferences(
  userId: string,
  prefs: Record<string, boolean>,
): Promise<void> {
  const user = await UserModel.findById(userId).select('emailOptOuts').lean();
  if (!user) throw notFound();
  const optOuts = new Set(user.emailOptOuts ?? []);
  for (const [type, enabled] of Object.entries(prefs)) {
    if (!isNotificationType(type) || NOTIFICATION_TYPES[type].emailRequired) continue;
    if (enabled) optOuts.delete(type);
    else optOuts.add(type);
  }
  await UserModel.updateOne({ _id: userId }, { $set: { emailOptOuts: [...optOuts].sort() } });
}
