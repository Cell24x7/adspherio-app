/**
 * Signup, email verification, login, sessions and passwords (AUTH-01, AUTH-02, AUTH-03).
 * Decisions L1–L9 in docs/plans/03-login-and-accounts-plan.md.
 */
import { randomUUID } from 'node:crypto';

import {
  AccountStatus,
  PRIVACY_VERSION,
  TERMS_VERSION,
  Role,
  type AccessTokenResponse,
  type SignupAttribution,
  type Me,
} from '@adspherio/shared';
import { Types, trusted } from 'mongoose';

import { env } from '@/config/env';
import { badRequest, rateLimited, unauthorized } from '@/lib/errors';
import { logger } from '@/lib/logger';
import { hashPassword, needsRehash, verifyPassword } from '@/lib/password';
import { LIMITS, consume, resetLimit } from '@/lib/rateLimit';
import { deviceLabel, type RequestContext } from '@/lib/requestContext';
import {
  createOpaqueToken,
  hashOpaqueToken,
  signAccessToken,
  signChallengeToken,
} from '@/lib/tokens';
import { audit } from '@/modules/audit/audit.service';
import { getSettings } from '@/modules/settings/settings.service';
import { sendEmail } from '@/modules/email/email.service';
import { notificationTime, notify } from '@/modules/notifications/notification.service';
import { UserModel, type User } from '@/modules/users/user.model';
import { toMe } from '@/modules/users/user.dto';

import { AuthTokenModel, type AuthTokenPurpose } from './authToken.model';
import { SessionModel, type Session } from './session.model';

export const SESSION_TTL_DAYS = 30;
export const ROTATION_GRACE_MS = 20_000;
export const MAX_FAILED_LOGINS = 5;
export const LOCKOUT_MINUTES = 15;
export const LINK_TTL = {
  email_verify: 24 * 60,
  password_reset: 60,
  email_change: 24 * 60,
  admin_invite: 7 * 24 * 60,
} as const satisfies Record<AuthTokenPurpose, number>;

const DAY_MS = 24 * 60 * 60 * 1_000;
const GENERIC_LOGIN_ERROR = 'Invalid email or password';

/** A valid argon2id hash of a random password, used so unknown emails take as long as real ones. */
let dummyHash: Promise<string> | undefined;
function dummyPasswordHash(): Promise<string> {
  dummyHash ??= hashPassword(randomUUID());
  return dummyHash;
}

/** What a successful login or refresh gives the controller: the body and the cookie value. */
export interface SessionTokens extends AccessTokenResponse {
  refreshToken: string;
  refreshExpiresAt: Date;
}

// ---------------------------------------------------------------------------------------------
// Email links
// ---------------------------------------------------------------------------------------------

/** Creates a single-use link token (old unused tokens of the same purpose stop working). */
export async function createLinkToken(
  userId: Types.ObjectId,
  purpose: AuthTokenPurpose,
  extra: { newEmail?: string } = {},
  now = new Date(),
): Promise<string> {
  await AuthTokenModel.updateMany({ userId, purpose, usedAt: null }, { $set: { usedAt: now } });
  const { token, hash } = createOpaqueToken();
  await AuthTokenModel.create({
    userId,
    purpose,
    tokenHash: hash,
    expiresAt: new Date(now.getTime() + LINK_TTL[purpose] * 60_000),
    ...extra,
  });
  return token;
}

/** Marks a link token as used and returns it, or throws "link invalid or expired". */
export async function redeemLinkToken(token: string, purpose: AuthTokenPurpose, now = new Date()) {
  const row = await AuthTokenModel.findOneAndUpdate(
    { tokenHash: hashOpaqueToken(token), purpose, usedAt: null, expiresAt: trusted({ $gt: now }) },
    { $set: { usedAt: now } },
    { new: true },
  ).lean();
  if (!row) throw unauthorized('This link is invalid or has expired. Please ask for a new one');
  return row;
}

const webLink = (path: string, token: string) =>
  `${env.WEB_APP_URL}${path}?token=${encodeURIComponent(token)}`;

/** Both limits for sending a link to one address (1 a minute, 5 an hour) plus the IP limit. */
async function limitLinkEmails(email: string, ctx: RequestContext): Promise<void> {
  const message = 'Please wait a little before asking for another email';
  await consume(LIMITS.emailLinkPerIp, ctx.ip, message);
  await consume(LIMITS.emailLinkPerEmailMinute, email, message);
  await consume(LIMITS.emailLinkPerEmailHour, email, message);
}

async function sendVerificationEmail(user: Pick<User, '_id' | 'name' | 'email'>): Promise<void> {
  const token = await createLinkToken(user._id, 'email_verify');
  await sendEmail({
    template: 'verify_email',
    to: user.email,
    props: {
      name: user.name,
      verifyUrl: webLink('/verify-email', token),
      expiresInHours: LINK_TTL.email_verify / 60,
    },
    related: { type: 'user', id: user._id },
  });
}

// ---------------------------------------------------------------------------------------------
// AUTH-01: signup and verification
// ---------------------------------------------------------------------------------------------

export interface SignupInput {
  role: 'advertiser' | 'publisher';
  name: string;
  email: string;
  phone: string;
  password: string;
  /** UTM tags and landing page from the website (plan 08). */
  attribution?: SignupAttribution | undefined;
}

/** Only the values that were given; undefined when there are none. */
function attributionToStore(input: SignupAttribution | undefined): SignupAttribution | undefined {
  if (!input) return undefined;
  const entries = Object.entries(input).filter(([, value]) => typeof value === 'string' && value);
  return entries.length > 0 ? Object.fromEntries(entries) : undefined;
}

/** Whether new advertisers and publishers must confirm their email (business setting). */
async function emailVerificationRequired(): Promise<boolean> {
  return (await getSettings('business')).emailVerificationRequired;
}

/**
 * Creates the account (`pending_email`) and emails the verification link; with email verification
 * switched off it starts at `pending_profile` and no link is sent. If the email is already
 * registered, the owner gets an "account exists" email instead and the answer is the same, so the
 * signup form cannot be used to find out who has an account.
 */
export async function signup(
  input: SignupInput,
  ctx: RequestContext,
  now = new Date(),
): Promise<void> {
  await consume(LIMITS.signupPerIp, ctx.ip, 'Too many signups from this network. Try again later');
  const existing = await UserModel.findOne({ email: input.email }).select('name email').lean();
  if (existing) {
    await limitLinkEmails(input.email, ctx);
    await sendEmail({
      template: 'account_exists',
      to: existing.email,
      props: {
        name: existing.name,
        loginUrl: `${env.WEB_APP_URL}/login`,
        resetUrl: `${env.WEB_APP_URL}/forgot-password`,
      },
      related: { type: 'user', id: existing._id },
    });
    return;
  }

  const accepted = { at: now, ipHash: ctx.ipHash };
  const verify = await emailVerificationRequired();
  const signupAttribution = attributionToStore(input.attribution);
  let user;
  try {
    user = await UserModel.create({
      email: input.email,
      passwordHash: await hashPassword(input.password),
      passwordChangedAt: now,
      role: input.role,
      status: verify ? AccountStatus.PendingEmail : AccountStatus.PendingProfile,
      name: input.name,
      phone: input.phone,
      termsAccepted: { version: TERMS_VERSION, ...accepted },
      privacyAccepted: { version: PRIVACY_VERSION, ...accepted },
      ...(signupAttribution ? { signupAttribution } : {}),
    });
  } catch (error) {
    // Two signups with the same email at the same moment: treat the second like "exists".
    if ((error as { code?: number }).code === 11000) return;
    throw error;
  }
  await audit(
    { ...ctx, actorId: user._id.toString(), actorRole: user.role },
    {
      action: 'user.signup',
      targetType: 'user',
      targetId: user._id,
      after: { email: user.email, role: user.role, termsVersion: TERMS_VERSION },
    },
  );
  if (verify) await sendVerificationEmail(user);
}

/** Confirms the email: `pending_email` → `pending_profile`. Returns the user's email. */
export async function verifyEmail(
  token: string,
  ctx: RequestContext,
  now = new Date(),
): Promise<{ email: string }> {
  await consume(LIMITS.tokenRedeemPerIp, ctx.ip);
  const row = await redeemLinkToken(token, 'email_verify', now);
  const user = await UserModel.findById(row.userId)
    .select('email status emailVerifiedAt role')
    .lean();
  if (!user) throw unauthorized('This link is invalid or has expired. Please ask for a new one');
  const update: Record<string, unknown> = { emailVerifiedAt: user.emailVerifiedAt ?? now };
  if (user.status === AccountStatus.PendingEmail) update.status = AccountStatus.PendingProfile;
  await UserModel.updateOne({ _id: user._id }, { $set: update });
  await audit(
    { ...ctx, actorId: user._id.toString(), actorRole: user.role },
    {
      action: 'user.verify_email',
      targetType: 'user',
      targetId: user._id,
      before: { status: user.status },
      after: { status: update.status ?? user.status },
    },
  );
  // NTF-03: welcome once, the first time the email is confirmed.
  if (!user.emailVerifiedAt && (user.role === 'advertiser' || user.role === 'publisher')) {
    const full = await UserModel.findById(user._id).select('name').lean();
    await notify(user._id, 'account.welcome', { name: full?.name ?? 'there', role: user.role });
  }
  return { email: user.email };
}

/** Sends a new verification link if the account exists and is not verified. Same answer either way. */
export async function resendVerification(email: string, ctx: RequestContext): Promise<void> {
  await limitLinkEmails(email, ctx);
  const user = await UserModel.findOne({ email }).select('name email emailVerifiedAt').lean();
  if (!user || user.emailVerifiedAt) return;
  await sendVerificationEmail(user);
}

/** Admin action (ADM-02): resend the verification email. */
export async function adminResendVerification(userId: Types.ObjectId | string): Promise<boolean> {
  const user = await UserModel.findById(userId).select('name email emailVerifiedAt').lean();
  if (!user || user.emailVerifiedAt) return false;
  await sendVerificationEmail(user);
  return true;
}

// ---------------------------------------------------------------------------------------------
// AUTH-02: login and sessions
// ---------------------------------------------------------------------------------------------

/** Creates a session (new device login) and returns the tokens. */
export async function startSession(
  user: Pick<User, '_id' | 'role'> & { name: string; email: string },
  ctx: RequestContext,
  now = new Date(),
): Promise<SessionTokens> {
  const label = deviceLabel(ctx.userAgent);
  const [knownDevice, anyEarlier] = await Promise.all([
    SessionModel.exists({ userId: user._id, deviceLabel: label }),
    SessionModel.exists({ userId: user._id }),
  ]);
  const tokens = await createSessionRow(
    {
      userId: user._id,
      role: user.role,
      familyId: randomUUID(),
      familyStartedAt: now,
      userAgent: ctx.userAgent,
      deviceLabel: label,
      ipHash: ctx.ipHash,
    },
    now,
  );
  await UserModel.updateOne(
    { _id: user._id },
    { $set: { lastLoginAt: now, failedLoginCount: 0 }, $unset: { lockedUntil: 1 } },
  );
  // Decision L9: the very first login sends no alert.
  if (anyEarlier && !knownDevice) {
    await notify(user._id, 'security.new_login', { device: label, time: notificationTime(now) });
  }
  return tokens;
}

async function createSessionRow(
  input: {
    userId: Types.ObjectId;
    role: string;
    familyId: string;
    familyStartedAt: Date;
    userAgent?: string;
    deviceLabel?: string;
    ipHash?: string;
    location?: string;
    actingAdminId?: Types.ObjectId;
    returnFamilyId?: string;
  },
  now: Date,
): Promise<SessionTokens> {
  const { token: refreshToken, hash } = createOpaqueToken();
  const refreshExpiresAt = new Date(now.getTime() + SESSION_TTL_DAYS * DAY_MS);
  const session = await SessionModel.create({
    userId: input.userId,
    refreshTokenHash: hash,
    familyId: input.familyId,
    familyStartedAt: input.familyStartedAt,
    ...(input.userAgent ? { userAgent: input.userAgent } : {}),
    ...(input.deviceLabel ? { deviceLabel: input.deviceLabel } : {}),
    ...(input.ipHash ? { ipHash: input.ipHash } : {}),
    ...(input.location ? { location: input.location } : {}),
    ...(input.actingAdminId ? { actingAdminId: input.actingAdminId } : {}),
    ...(input.returnFamilyId ? { returnFamilyId: input.returnFamilyId } : {}),
    lastUsedAt: now,
    expiresAt: refreshExpiresAt,
  });
  const access = await signAccessToken(
    { userId: input.userId.toString(), sessionId: session._id.toString(), role: input.role },
    now,
  );
  return {
    accessToken: access.token,
    expiresAt: access.expiresAt.toISOString(),
    refreshToken,
    refreshExpiresAt,
  };
}

/**
 * House ads: a session on the house account for the super admin, linked to the family of their
 * own login so they can come back without logging in again. Their own session stays valid.
 */
export async function startHouseSession(
  houseId: Types.ObjectId,
  admin: { userId: string; sessionId: string },
  ctx: RequestContext,
  now = new Date(),
): Promise<SessionTokens> {
  const adminSession = await SessionModel.findOne({
    _id: admin.sessionId,
    userId: admin.userId,
    revokedAt: null,
    expiresAt: trusted({ $gt: now }),
  })
    .select('familyId')
    .lean();
  if (!adminSession) throw unauthorized('Your session has ended. Please log in again');
  return createSessionRow(
    {
      userId: houseId,
      role: Role.Advertiser,
      familyId: randomUUID(),
      familyStartedAt: now,
      userAgent: ctx.userAgent,
      deviceLabel: deviceLabel(ctx.userAgent),
      ipHash: ctx.ipHash,
      actingAdminId: new Types.ObjectId(admin.userId),
      returnFamilyId: adminSession.familyId,
    },
    now,
  );
}

/**
 * "Back to Super Admin": ends the house session and continues the admin's own login (same
 * family, so their 2FA step still counts). Refused if that login has ended meanwhile.
 */
export async function returnToAdmin(
  sessionId: string,
  ctx: RequestContext,
  now = new Date(),
): Promise<SessionTokens> {
  const house = Types.ObjectId.isValid(sessionId)
    ? await SessionModel.findById(sessionId).select('familyId actingAdminId returnFamilyId').lean()
    : null;
  if (!house?.returnFamilyId || !house.actingAdminId)
    throw badRequest('This session did not come from the Super Admin panel');
  await revokeFamily(house.familyId, 'logout', now);

  const admin = await UserModel.findById(house.actingAdminId)
    .select('role isSuperAdmin status')
    .lean();
  const live = await SessionModel.findOne({
    familyId: house.returnFamilyId,
    userId: house.actingAdminId,
    revokedAt: null,
    expiresAt: trusted({ $gt: now }),
  })
    .sort({ createdAt: -1 })
    .lean();
  if (!admin?.isSuperAdmin || admin.status !== AccountStatus.Active || !live)
    throw unauthorized('Your Super Admin session has ended. Please log in again');
  const rotated = await SessionModel.updateOne(
    { _id: live._id, revokedAt: null },
    { $set: { revokedAt: now, revokedReason: 'rotated' } },
  );
  if (!rotated.modifiedCount)
    throw unauthorized('Your Super Admin session has ended. Please log in again');
  await audit(
    { ...ctx, actorId: house.actingAdminId.toString(), actorRole: Role.Admin, isSuperAdmin: true },
    { action: 'house.session_end', targetType: 'user', targetId: house.actingAdminId },
  );
  return createSessionRow(
    {
      userId: house.actingAdminId,
      role: admin.role,
      familyId: live.familyId,
      familyStartedAt: live.familyStartedAt,
      ...(live.userAgent ? { userAgent: live.userAgent } : {}),
      ...(live.deviceLabel ? { deviceLabel: live.deviceLabel } : {}),
      ipHash: ctx.ipHash,
      ...(live.location ? { location: live.location } : {}),
    },
    now,
  );
}

export type LoginResult =
  | { step: 'done'; tokens: SessionTokens; user: Me }
  | { step: 'two_factor'; challengeToken: string };

/**
 * Password step (decision L6). Wrong password, unknown email and locked account all look the same
 * to the caller, except that a lock reports when to try again.
 */
export async function login(
  input: { email: string; password: string },
  ctx: RequestContext,
  now = new Date(),
): Promise<LoginResult> {
  await consume(LIMITS.loginPerIp, ctx.ip, 'Too many login attempts. Please try again later');
  await consume(
    LIMITS.loginPerEmail,
    input.email,
    'Too many login attempts. Please try again later',
  );

  const user = await UserModel.findOne({ email: input.email }).select('+passwordHash +twoFactor');
  // The house account is opened only from the super admin's panel, never with a password.
  if (!user || user.isHouse) {
    await verifyPassword(await dummyPasswordHash(), input.password);
    throw unauthorized(GENERIC_LOGIN_ERROR);
  }
  if (user.lockedUntil && user.lockedUntil > now) {
    const minutes = Math.ceil((user.lockedUntil.getTime() - now.getTime()) / 60_000);
    throw rateLimited(
      `Too many wrong passwords. Try again in ${minutes} minute${minutes === 1 ? '' : 's'}, or reset your password`,
      (user.lockedUntil.getTime() - now.getTime()) / 1_000,
    );
  }

  if (!(await verifyPassword(user.passwordHash, input.password))) {
    const failed = (user.failedLoginCount ?? 0) + 1;
    if (failed >= MAX_FAILED_LOGINS) {
      await UserModel.updateOne(
        { _id: user._id },
        {
          $set: {
            failedLoginCount: 0,
            lockedUntil: new Date(now.getTime() + LOCKOUT_MINUTES * 60_000),
          },
        },
      );
      await audit(
        { ...ctx, actorRole: 'system' },
        { action: 'user.locked', targetType: 'user', targetId: user._id },
      );
      await notify(user._id, 'security.account_locked', { minutes: LOCKOUT_MINUTES });
    } else {
      await UserModel.updateOne({ _id: user._id }, { $set: { failedLoginCount: failed } });
    }
    throw unauthorized(GENERIC_LOGIN_ERROR);
  }

  await resetLimit(LIMITS.loginPerEmail, input.email);
  if (needsRehash(user.passwordHash)) {
    await UserModel.updateOne(
      { _id: user._id },
      { $set: { passwordHash: await hashPassword(input.password) } },
    );
  }

  if (user.twoFactor?.enabled) {
    await UserModel.updateOne({ _id: user._id }, { $set: { failedLoginCount: 0 } });
    return {
      step: 'two_factor',
      challengeToken: await signChallengeToken(user._id.toString(), now),
    };
  }
  const tokens = await startSession(user, ctx, now);
  return { step: 'done', tokens, user: await getMe(user._id) };
}

/** The logged-in user as the API shows it. */
export async function getMe(userId: Types.ObjectId | string): Promise<Me> {
  const user = await UserModel.findById(userId).select('+twoFactor').lean();
  if (!user) throw unauthorized();
  // Email verification switched off: an advertiser or publisher still waiting for the link moves
  // on to the profile step (admin invites keep waiting for their invite link).
  if (
    user.status === AccountStatus.PendingEmail &&
    (user.role === Role.Advertiser || user.role === Role.Publisher) &&
    !(await emailVerificationRequired())
  ) {
    await UserModel.updateOne(
      { _id: user._id, status: AccountStatus.PendingEmail },
      { $set: { status: AccountStatus.PendingProfile } },
    );
    return toMe({ ...user, status: AccountStatus.PendingProfile });
  }
  return toMe(user);
}

/**
 * Trades a refresh token for new tokens and rotates it (decision L2). A rotated token used again
 * after the grace period means it was copied: the whole family (every rotation of that login)
 * is revoked and the user is told.
 */
export async function refresh(
  refreshToken: string,
  ctx: RequestContext,
  now = new Date(),
): Promise<SessionTokens> {
  await consume(LIMITS.refreshPerIp, ctx.ip);
  const session = await SessionModel.findOne({
    refreshTokenHash: hashOpaqueToken(refreshToken),
  }).lean();
  if (!session) throw unauthorized('Your session has ended. Please log in again');

  if (session.revokedAt) {
    const reused = session.revokedReason === 'rotated';
    if (reused && now.getTime() - session.revokedAt.getTime() > ROTATION_GRACE_MS) {
      await revokeFamily(session.familyId, 'token_reuse', now);
      await audit(
        { ...ctx, actorId: session.userId.toString(), actorRole: 'system' },
        {
          action: 'session.token_reuse',
          targetType: 'user',
          targetId: session.userId,
          note: 'Refresh token reused; all sessions of this login revoked',
        },
      );
      logger.warn({ userId: session.userId.toString() }, 'refresh token reuse detected');
    }
    throw unauthorized('Your session has ended. Please log in again');
  }
  if (session.expiresAt <= now) throw unauthorized('Your session has ended. Please log in again');

  const user = await UserModel.findById(session.userId).select('role').lean();
  if (!user) throw unauthorized();

  // Rotate: only one request can win (the filter includes `revokedAt: null`).
  const rotated = await SessionModel.updateOne(
    { _id: session._id, revokedAt: null },
    { $set: { revokedAt: now, revokedReason: 'rotated' } },
  );
  if (!rotated.modifiedCount) throw unauthorized('Your session has ended. Please log in again');

  return createSessionRow(
    {
      userId: session.userId,
      role: user.role,
      familyId: session.familyId,
      familyStartedAt:
        session.familyStartedAt ?? (session as Session & { createdAt: Date }).createdAt,
      ...(session.userAgent ? { userAgent: session.userAgent } : {}),
      ...(session.deviceLabel ? { deviceLabel: session.deviceLabel } : {}),
      ipHash: ctx.ipHash,
      ...(session.location ? { location: session.location } : {}),
      ...(session.actingAdminId ? { actingAdminId: session.actingAdminId } : {}),
      ...(session.returnFamilyId ? { returnFamilyId: session.returnFamilyId } : {}),
    },
    now,
  );
}

async function revokeFamily(
  familyId: string,
  reason: Session['revokedReason'],
  now: Date,
): Promise<void> {
  await SessionModel.updateMany(
    { familyId, revokedAt: null },
    { $set: { revokedAt: now, revokedReason: reason } },
  );
}

/** Logout of this device: by refresh cookie, or by the access token's session id. */
export async function logout(
  input: { refreshToken?: string | undefined; sessionId?: string | undefined },
  now = new Date(),
): Promise<void> {
  if (input.refreshToken) {
    const session = await SessionModel.findOne({
      refreshTokenHash: hashOpaqueToken(input.refreshToken),
    })
      .select('familyId')
      .lean();
    if (session) await revokeFamily(session.familyId, 'logout', now);
  }
  if (input.sessionId && Types.ObjectId.isValid(input.sessionId)) {
    const session = await SessionModel.findById(input.sessionId).select('familyId').lean();
    if (session) await revokeFamily(session.familyId, 'logout', now);
  }
}

/** Revokes every session of the user, optionally keeping the current login (its family). */
export async function revokeAllSessions(
  userId: Types.ObjectId | string,
  reason: NonNullable<Session['revokedReason']>,
  options: { keepSessionId?: string } = {},
  now = new Date(),
): Promise<number> {
  let keepFamily: string | undefined;
  if (options.keepSessionId) {
    keepFamily = (await SessionModel.findById(options.keepSessionId).select('familyId').lean())
      ?.familyId;
  }
  const result = await SessionModel.updateMany(
    {
      userId: new Types.ObjectId(userId.toString()),
      revokedAt: null,
      ...(keepFamily ? { familyId: trusted({ $ne: keepFamily }) } : {}),
    },
    { $set: { revokedAt: now, revokedReason: reason } },
  );
  return result.modifiedCount;
}

// ---------------------------------------------------------------------------------------------
// AUTH-03: passwords
// ---------------------------------------------------------------------------------------------

/** Emails a reset link if the account exists. Same answer either way. */
export async function forgotPassword(email: string, ctx: RequestContext): Promise<void> {
  await limitLinkEmails(email, ctx);
  const user = await UserModel.findOne({ email }).select('name email isHouse').lean();
  if (!user || user.isHouse) return;
  const token = await createLinkToken(user._id, 'password_reset');
  await sendEmail({
    template: 'password_reset',
    to: user.email,
    props: {
      name: user.name,
      resetUrl: webLink('/reset-password', token),
      expiresInMinutes: LINK_TTL.password_reset,
    },
    related: { type: 'user', id: user._id },
  });
}

async function setPassword(
  userId: Types.ObjectId,
  password: string,
  now: Date,
  extra: Record<string, unknown> = {},
): Promise<void> {
  await UserModel.updateOne(
    { _id: userId },
    {
      $set: {
        passwordHash: await hashPassword(password),
        passwordChangedAt: now,
        failedLoginCount: 0,
        ...extra,
      },
      $unset: { lockedUntil: 1 },
    },
  );
}

/**
 * Sets a new password from a reset link and logs out every device. The link also proves the
 * email, so an unverified account becomes verified.
 */
export async function resetPassword(
  token: string,
  password: string,
  ctx: RequestContext,
  now = new Date(),
): Promise<void> {
  await consume(LIMITS.tokenRedeemPerIp, ctx.ip);
  const row = await redeemLinkToken(token, 'password_reset', now);
  const user = await UserModel.findById(row.userId).select('status emailVerifiedAt role').lean();
  if (!user) throw unauthorized('This link is invalid or has expired. Please ask for a new one');
  const extra: Record<string, unknown> = {};
  if (!user.emailVerifiedAt) extra.emailVerifiedAt = now;
  if (user.status === AccountStatus.PendingEmail) extra.status = AccountStatus.PendingProfile;
  await setPassword(user._id, password, now, extra);
  await AuthTokenModel.updateMany(
    { userId: user._id, purpose: 'password_reset', usedAt: null },
    { $set: { usedAt: now } },
  );
  await revokeAllSessions(user._id, 'password_changed', {}, now);
  await audit(
    { ...ctx, actorId: user._id.toString(), actorRole: user.role },
    {
      action: 'user.password_reset',
      targetType: 'user',
      targetId: user._id,
    },
  );
  await notify(user._id, 'security.password_changed', { time: notificationTime(now) });
}

/** Changes the password from settings (current one required). Other devices are logged out. */
export async function changePassword(
  auth: { userId: string; sessionId: string; role: Role },
  input: { currentPassword: string; newPassword: string },
  ctx: RequestContext,
  now = new Date(),
): Promise<SessionTokens> {
  const user = await UserModel.findById(auth.userId).select('+passwordHash role name email');
  if (!user) throw unauthorized();
  if (!(await verifyPassword(user.passwordHash, input.currentPassword))) {
    // 400, not 401: a 401 would make the web app try to refresh the session.
    throw badRequest('Your current password is not correct', [
      { path: 'currentPassword', message: 'Your current password is not correct' },
    ]);
  }
  await setPassword(user._id, input.newPassword, now);
  await revokeAllSessions(user._id, 'password_changed', {}, now);
  await audit(ctx, { action: 'user.password_change', targetType: 'user', targetId: user._id });
  await notify(user._id, 'security.password_changed', { time: notificationTime(now) });
  // Every older session and access token stops working; give this device a fresh session.
  return startSession(user, ctx, now);
}
