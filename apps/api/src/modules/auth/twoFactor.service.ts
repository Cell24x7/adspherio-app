/**
 * Two-factor login with an authenticator app (AUTH-04, decision L8).
 * TOTP: SHA-1, 6 digits, 30-second steps, ±1 step allowed, a step is never accepted twice.
 * Backup codes: 10 codes of 10 characters, shown once, stored as keyed hashes, each works once.
 */
import { randomInt } from 'node:crypto';

import { Role } from '@adspherio/shared';
import { Secret, TOTP } from 'otpauth';
import QRCode from 'qrcode';

import { blindIndex, decryptField, encryptField } from '@/lib/crypto';
import { badRequest, conflict, forbidden, unauthorized } from '@/lib/errors';
import { verifyPassword } from '@/lib/password';
import { LIMITS, consume } from '@/lib/rateLimit';
import type { RequestContext } from '@/lib/requestContext';
import { verifyChallengeToken } from '@/lib/tokens';
import { audit } from '@/modules/audit/audit.service';
import { notify } from '@/modules/notifications/notification.service';
import { UserModel } from '@/modules/users/user.model';

import { getMe, revokeAllSessions, startSession, type SessionTokens } from './auth.service';

const ISSUER = 'Adspherio';
const PERIOD_SECONDS = 30;
const BACKUP_CODE_COUNT = 10;
/** No 0/O or 1/I, so codes are easy to read and type. */
const BACKUP_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

function totpFor(secretBase32: string, label: string): TOTP {
  return new TOTP({
    issuer: ISSUER,
    label,
    algorithm: 'SHA1',
    digits: 6,
    period: PERIOD_SECONDS,
    secret: Secret.fromBase32(secretBase32),
  });
}

/** The time step the code belongs to, or null. Accepts the previous, current and next step. */
export function matchTotpStep(secretBase32: string, code: string, now = Date.now()): number | null {
  const delta = totpFor(secretBase32, 'check').validate({ token: code, timestamp: now, window: 1 });
  if (delta === null) return null;
  return Math.floor(now / 1_000 / PERIOD_SECONDS) + delta;
}

export function generateBackupCodes(): string[] {
  return Array.from({ length: BACKUP_CODE_COUNT }, () =>
    Array.from({ length: 10 }, () => BACKUP_ALPHABET[randomInt(BACKUP_ALPHABET.length)]).join(''),
  );
}

const hashBackupCode = (code: string) =>
  blindIndex('backup-code', code.replace(/[\s-]/g, '').toUpperCase());
/** Shown to the user as ABCDE-FGHJK. */
const formatBackupCode = (code: string) => `${code.slice(0, 5)}-${code.slice(5)}`;

async function loadWithSecret(userId: string) {
  const user = await UserModel.findById(userId).select(
    '+twoFactor +passwordHash email name role status',
  );
  if (!user) throw unauthorized();
  return user;
}

/** Step 1 of turning 2FA on: a new secret (not active until confirmed with a code). */
export async function startSetup(userId: string) {
  const user = await loadWithSecret(userId);
  if (user.twoFactor?.enabled) throw conflict('Two-factor login is already on');
  const secret = new Secret({ size: 20 }).base32;
  await UserModel.updateOne(
    { _id: user._id },
    { $set: { 'twoFactor.enabled': false, 'twoFactor.secretEnc': encryptField(secret) } },
  );
  const otpauthUrl = totpFor(secret, user.email).toString();
  return {
    otpauthUrl,
    qrCodeDataUrl: await QRCode.toDataURL(otpauthUrl, { margin: 1, width: 240 }),
    secret,
  };
}

async function checkCode(
  user: Awaited<ReturnType<typeof loadWithSecret>>,
  code: string,
  now = Date.now(),
): Promise<void> {
  await consume(
    LIMITS.twoFactorPerUser,
    user._id.toString(),
    'Too many codes tried. Please wait a few minutes',
  );
  const secretEnc = user.twoFactor?.secretEnc;
  if (!secretEnc) throw badRequest('Start the two-factor setup first');
  const step = matchTotpStep(decryptField(secretEnc), code, now);
  if (step === null || step <= (user.twoFactor?.lastUsedStep ?? -1)) {
    throw badRequest('This code is not correct or was already used', [
      { path: 'code', message: 'Code not correct' },
    ]);
  }
  await UserModel.updateOne({ _id: user._id }, { $set: { 'twoFactor.lastUsedStep': step } });
}

async function storeNewBackupCodes(userId: unknown): Promise<string[]> {
  const codes = generateBackupCodes();
  await UserModel.updateOne(
    { _id: userId },
    { $set: { 'twoFactor.backupCodeHashes': codes.map(hashBackupCode) } },
  );
  return codes.map(formatBackupCode);
}

/** Step 2: the first code proves the app is set up; 2FA turns on and backup codes are returned once. */
export async function confirmSetup(
  userId: string,
  code: string,
  ctx: RequestContext,
): Promise<string[]> {
  const user = await loadWithSecret(userId);
  if (user.twoFactor?.enabled) throw conflict('Two-factor login is already on');
  await checkCode(user, code);
  await UserModel.updateOne(
    { _id: user._id },
    { $set: { 'twoFactor.enabled': true, 'twoFactor.enabledAt': new Date() } },
  );
  const codes = await storeNewBackupCodes(user._id);
  await audit(ctx, { action: 'user.2fa_enable', targetType: 'user', targetId: user._id });
  await notify(user._id, 'security.two_factor_enabled', {});
  return codes;
}

/** Turns 2FA off (password + code). Admins cannot: it is required for them. */
export async function disable(
  userId: string,
  input: { password: string; code: string },
  ctx: RequestContext,
): Promise<void> {
  const user = await loadWithSecret(userId);
  if (user.role === Role.Admin) throw forbidden('Two-factor login is required for admin accounts');
  if (!user.twoFactor?.enabled) throw badRequest('Two-factor login is not on');
  if (!(await verifyPassword(user.passwordHash, input.password))) {
    throw badRequest('Your password is not correct', [
      { path: 'password', message: 'Your password is not correct' },
    ]);
  }
  await checkCode(user, input.code);
  await UserModel.updateOne({ _id: user._id }, { $set: { twoFactor: { enabled: false } } });
  await audit(ctx, { action: 'user.2fa_disable', targetType: 'user', targetId: user._id });
  await notify(user._id, 'security.two_factor_disabled', {});
}

/** New backup codes (the old ones stop working). Needs a current code. */
export async function regenerateBackupCodes(
  userId: string,
  code: string,
  ctx: RequestContext,
): Promise<string[]> {
  const user = await loadWithSecret(userId);
  if (!user.twoFactor?.enabled) throw badRequest('Two-factor login is not on');
  await checkCode(user, code);
  const codes = await storeNewBackupCodes(user._id);
  await audit(ctx, { action: 'user.2fa_backup_codes', targetType: 'user', targetId: user._id });
  return codes;
}

/** Second login step: trades the challenge token + a code (or backup code) for a session. */
export async function completeLogin(
  input: { challengeToken: string; code?: string; backupCode?: string },
  ctx: RequestContext,
  now = new Date(),
): Promise<{ tokens: SessionTokens; user: Awaited<ReturnType<typeof getMe>> }> {
  const userId = await verifyChallengeToken(input.challengeToken, now);
  if (!userId) throw unauthorized('The login step expired. Please log in again');
  const user = await loadWithSecret(userId);
  if (!user.twoFactor?.enabled) throw unauthorized('Please log in again');

  if (input.code) {
    await checkCode(user, input.code, now.getTime());
  } else if (input.backupCode) {
    await consume(
      LIMITS.twoFactorPerUser,
      user._id.toString(),
      'Too many codes tried. Please wait a few minutes',
    );
    const hash = hashBackupCode(input.backupCode);
    const result = await UserModel.updateOne(
      { _id: user._id, 'twoFactor.backupCodeHashes': hash },
      { $pull: { 'twoFactor.backupCodeHashes': hash } },
    );
    if (!result.modifiedCount) {
      throw badRequest('This backup code is not correct or was already used', [
        { path: 'backupCode', message: 'Code not correct' },
      ]);
    }
    await audit(
      { ...ctx, actorId: user._id.toString(), actorRole: user.role },
      { action: 'user.2fa_backup_code_used', targetType: 'user', targetId: user._id },
    );
  } else {
    throw badRequest('Enter a code');
  }
  const tokens = await startSession(user, ctx, now);
  return { tokens, user: await getMe(user._id) };
}

/** Admin action (ADM-02): removes 2FA so the user can set it up again; logs them out. */
export async function adminReset(targetId: string, ctx: RequestContext): Promise<void> {
  const user = await UserModel.findById(targetId).select('+twoFactor role');
  if (!user) throw badRequest('User not found');
  await UserModel.updateOne({ _id: user._id }, { $set: { twoFactor: { enabled: false } } });
  await revokeAllSessions(user._id, 'admin');
  await audit(ctx, {
    action: 'user.2fa_reset',
    targetType: 'user',
    targetId: user._id,
    before: { twoFactorEnabled: user.twoFactor?.enabled ?? false },
    after: { twoFactorEnabled: false },
  });
  await notify(user._id, 'security.two_factor_reset', {});
}
