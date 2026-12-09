/** Account settings of the logged-in user (AUTH-07). */
import type { Me, SessionInfo } from '@adspherio/shared';
import { Types, trusted } from 'mongoose';

import { env } from '@/config/env';
import { badRequest, conflict, notFound, unauthorized } from '@/lib/errors';
import { verifyPassword } from '@/lib/password';
import { LIMITS, consume } from '@/lib/rateLimit';
import type { RequestContext } from '@/lib/requestContext';
import { audit } from '@/modules/audit/audit.service';
import { LINK_TTL, createLinkToken, getMe, redeemLinkToken } from '@/modules/auth/auth.service';
import { SessionModel } from '@/modules/auth/session.model';
import { sendEmail } from '@/modules/email/email.service';
import { notificationTime, notify } from '@/modules/notifications/notification.service';
import { PublisherEarningModel } from '@/modules/earnings/publisherEarning.model';
import { UserModel } from '@/modules/users/user.model';
import { WalletModel } from '@/modules/wallet/wallet.model';

export async function updateMe(
  userId: string,
  input: { name?: string | undefined; phone?: string | undefined },
  ctx: RequestContext,
): Promise<Me> {
  const before = await UserModel.findById(userId).select('name phone').lean();
  if (!before) throw notFound();
  const set: Record<string, string> = {};
  if (input.name !== undefined) set.name = input.name;
  if (input.phone !== undefined) set.phone = input.phone;
  await UserModel.updateOne({ _id: userId }, { $set: set });
  await audit(ctx, {
    action: 'user.update_profile',
    targetType: 'user',
    targetId: before._id,
    before: { name: before.name, phone: before.phone },
    after: { name: set.name ?? before.name, phone: set.phone ?? before.phone },
  });
  return getMe(userId);
}

/** Starts an email change: the new address gets a confirm link; the old one keeps working. */
export async function requestEmailChange(
  userId: string,
  input: { newEmail: string; password: string },
  ctx: RequestContext,
): Promise<void> {
  const user = await UserModel.findById(userId).select('+passwordHash name email');
  if (!user) throw unauthorized();
  if (!(await verifyPassword(user.passwordHash, input.password))) {
    throw badRequest('Your password is not correct', [
      { path: 'password', message: 'Your password is not correct' },
    ]);
  }
  if (input.newEmail === user.email) {
    throw badRequest('This is already your email', [
      { path: 'newEmail', message: 'This is already your email' },
    ]);
  }
  const taken = await UserModel.exists({
    _id: trusted({ $ne: user._id }),
    $or: [{ email: input.newEmail }, { pendingEmail: input.newEmail }],
  });
  if (taken) {
    throw conflict('This email is already used by another account');
  }
  await consume(
    LIMITS.emailLinkPerEmailMinute,
    input.newEmail,
    'Please wait a minute before asking again',
  );
  await consume(LIMITS.emailLinkPerEmailHour, input.newEmail, 'Please wait before asking again');
  await UserModel.updateOne({ _id: user._id }, { $set: { pendingEmail: input.newEmail } });
  const token = await createLinkToken(user._id, 'email_change', { newEmail: input.newEmail });
  await sendEmail({
    template: 'email_change',
    to: input.newEmail,
    props: {
      name: user.name,
      newEmail: input.newEmail,
      confirmUrl: `${env.WEB_APP_URL}/confirm-email?token=${encodeURIComponent(token)}`,
      expiresInHours: LINK_TTL.email_change / 60,
    },
    related: { type: 'user', id: user._id },
  });
  await audit(ctx, {
    action: 'user.request_email_change',
    targetType: 'user',
    targetId: user._id,
    after: { pendingEmail: input.newEmail },
  });
}

/** Finishes an email change from the link. Works without being logged in. */
export async function confirmEmailChange(
  token: string,
  ctx: RequestContext,
  now = new Date(),
): Promise<{ email: string }> {
  await consume(LIMITS.tokenRedeemPerIp, ctx.ip);
  const row = await redeemLinkToken(token, 'email_change', now);
  const user = await UserModel.findById(row.userId).select('email pendingEmail role').lean();
  if (!user || !row.newEmail || user.pendingEmail !== row.newEmail) {
    throw unauthorized('This link is invalid or has expired. Please ask for a new one');
  }
  if (await UserModel.exists({ _id: trusted({ $ne: user._id }), email: row.newEmail })) {
    throw conflict('This email is already used by another account');
  }
  const oldEmail = user.email;
  await UserModel.updateOne(
    { _id: user._id },
    { $set: { email: row.newEmail, emailVerifiedAt: now }, $unset: { pendingEmail: 1 } },
  );
  await audit(
    { ...ctx, actorId: user._id.toString(), actorRole: user.role },
    {
      action: 'user.change_email',
      targetType: 'user',
      targetId: user._id,
      before: { email: oldEmail },
      after: { email: row.newEmail },
    },
  );
  // Tell the OLD address (decision: security emails are always sent).
  await notify(
    user._id,
    'security.email_changed',
    { newEmail: row.newEmail, time: notificationTime(now) },
    { emailTo: oldEmail },
  );
  return { email: row.newEmail };
}

/** Cancels a pending email change. */
export async function cancelEmailChange(userId: string, ctx: RequestContext): Promise<void> {
  await UserModel.updateOne({ _id: userId }, { $unset: { pendingEmail: 1 } });
  await audit(ctx, { action: 'user.cancel_email_change', targetType: 'user', targetId: userId });
}

/** Active logins (one row per device), newest first. */
export async function listSessions(
  userId: string,
  currentSessionId: string,
  now = new Date(),
): Promise<SessionInfo[]> {
  const currentFamily = (await SessionModel.findById(currentSessionId).select('familyId').lean())
    ?.familyId;
  const rows = await SessionModel.find({
    userId: new Types.ObjectId(userId),
    revokedAt: null,
    expiresAt: trusted({ $gt: now }),
  })
    .sort({ lastUsedAt: -1 })
    .lean();
  return rows.map((row) => ({
    id: row._id.toString(),
    deviceLabel: row.deviceLabel ?? 'Unknown device',
    location: row.location ?? null,
    createdAt: (row.familyStartedAt ?? row.createdAt).toISOString(),
    lastUsedAt: row.lastUsedAt.toISOString(),
    current: row.familyId === currentFamily,
  }));
}

/** "Log out this device" from the sessions list. */
export async function revokeSession(
  userId: string,
  sessionId: string,
  ctx: RequestContext,
  now = new Date(),
): Promise<void> {
  const session = await SessionModel.findOne({
    _id: sessionId,
    userId: new Types.ObjectId(userId),
    revokedAt: null,
  })
    .select('familyId')
    .lean();
  if (!session) throw notFound('Session not found');
  await SessionModel.updateMany(
    { familyId: session.familyId, revokedAt: null },
    { $set: { revokedAt: now, revokedReason: 'logout' } },
  );
  await audit(ctx, { action: 'session.revoke', targetType: 'session', targetId: session._id });
}

/**
 * Numbers for the panel top bar (UI-03): the advertiser's spendable balance, or the publisher's
 * earnings that are pending and available. WAL and PAY replace the reads with their services.
 */
export async function getSummary(
  userId: string,
  role: string,
): Promise<{
  wallet?: { availablePaise: number };
  earnings?: { pendingPaise: number; availablePaise: number };
}> {
  const id = new Types.ObjectId(userId);
  if (role === 'advertiser') {
    const wallet = await WalletModel.findOne({ advertiserId: id })
      .select('paidPaise promoPaise heldPaise')
      .lean();
    return {
      wallet: {
        availablePaise: wallet ? wallet.paidPaise + wallet.promoPaise - wallet.heldPaise : 0,
      },
    };
  }
  if (role === 'publisher') {
    const rows = await PublisherEarningModel.aggregate<{
      _id: string;
      micros: number;
      paise: number;
    }>([
      {
        $match: {
          publisherId: id,
          stage: { $in: ['estimated', 'finalised', 'available', 'on_hold'] },
        },
      },
      {
        $group: {
          _id: '$stage',
          micros: { $sum: '$estimatedEarningMicros' },
          paise: { $sum: { $ifNull: ['$finalEarningPaise', 0] } },
        },
      },
    ]);
    const pendingMicros = rows
      .filter((row) => row._id !== 'available')
      .reduce((sum, row) => sum + row.micros, 0);
    const available = rows.find((row) => row._id === 'available')?.paise ?? 0;
    return {
      earnings: { pendingPaise: Math.floor(pendingMicros / 10_000), availablePaise: available },
    };
  }
  return {};
}
