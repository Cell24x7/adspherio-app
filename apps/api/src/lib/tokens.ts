/**
 * Login tokens (AUTH-02, decisions L1, L2, L7, L8).
 * - Access token: JWT HS256, 15 minutes, `sub` = user id, `sid` = session id.
 * - Opaque tokens (refresh cookie, email links): 32 random bytes; only the SHA-256 hash is stored.
 * - 2FA challenge: JWT, 5 minutes, issued after the password step.
 */
import { createHash, randomBytes } from 'node:crypto';

import { SignJWT, errors as joseErrors, jwtVerify } from 'jose';

import { env } from '@/config/env';

export const ACCESS_TOKEN_TTL_SECONDS = 15 * 60;
export const CHALLENGE_TOKEN_TTL_SECONDS = 5 * 60;
const ISSUER = 'adspherio-api';
const ACCESS_AUDIENCE = 'adspherio-web';
const CHALLENGE_AUDIENCE = 'adspherio-2fa';

let cachedKey: Uint8Array | undefined;
function signingKey(): Uint8Array {
  cachedKey ??= new TextEncoder().encode(env.JWT_ACCESS_SECRET);
  return cachedKey;
}

export interface AccessClaims {
  userId: string;
  sessionId: string;
  role: string;
  /** Issued at, seconds. */
  issuedAt: number;
}

export async function signAccessToken(
  input: { userId: string; sessionId: string; role: string },
  now = new Date(),
): Promise<{ token: string; expiresAt: Date }> {
  const iat = Math.floor(now.getTime() / 1_000);
  const exp = iat + ACCESS_TOKEN_TTL_SECONDS;
  const token = await new SignJWT({ sid: input.sessionId, role: input.role })
    .setProtectedHeader({ alg: 'HS256', typ: 'JWT' })
    .setSubject(input.userId)
    .setIssuer(ISSUER)
    .setAudience(ACCESS_AUDIENCE)
    .setIssuedAt(iat)
    .setExpirationTime(exp)
    .sign(signingKey());
  return { token, expiresAt: new Date(exp * 1_000) };
}

/** Returns the claims, or null for a missing, expired, forged or malformed token. */
export async function verifyAccessToken(
  token: string,
  now = new Date(),
): Promise<AccessClaims | null> {
  try {
    const { payload } = await jwtVerify(token, signingKey(), {
      issuer: ISSUER,
      audience: ACCESS_AUDIENCE,
      algorithms: ['HS256'],
      currentDate: now,
    });
    if (
      typeof payload.sub !== 'string' ||
      typeof payload.sid !== 'string' ||
      typeof payload.iat !== 'number'
    ) {
      return null;
    }
    return {
      userId: payload.sub,
      sessionId: payload.sid,
      role: typeof payload.role === 'string' ? payload.role : '',
      issuedAt: payload.iat,
    };
  } catch (error) {
    if (error instanceof joseErrors.JOSEError) return null;
    throw error;
  }
}

/** Short-lived token proving the password step passed; the 2FA step trades it for a session. */
export async function signChallengeToken(userId: string, now = new Date()): Promise<string> {
  const iat = Math.floor(now.getTime() / 1_000);
  return new SignJWT({ purpose: '2fa' })
    .setProtectedHeader({ alg: 'HS256', typ: 'JWT' })
    .setSubject(userId)
    .setIssuer(ISSUER)
    .setAudience(CHALLENGE_AUDIENCE)
    .setIssuedAt(iat)
    .setExpirationTime(iat + CHALLENGE_TOKEN_TTL_SECONDS)
    .sign(signingKey());
}

export async function verifyChallengeToken(
  token: string,
  now = new Date(),
): Promise<string | null> {
  try {
    const { payload } = await jwtVerify(token, signingKey(), {
      issuer: ISSUER,
      audience: CHALLENGE_AUDIENCE,
      algorithms: ['HS256'],
      currentDate: now,
    });
    return payload.purpose === '2fa' && typeof payload.sub === 'string' ? payload.sub : null;
  } catch (error) {
    if (error instanceof joseErrors.JOSEError) return null;
    throw error;
  }
}

/** New random token for a cookie or an email link, and the hash to store. */
export function createOpaqueToken(): { token: string; hash: string } {
  const token = randomBytes(32).toString('base64url');
  return { token, hash: hashOpaqueToken(token) };
}

export function hashOpaqueToken(token: string): string {
  return createHash('sha256').update(token).digest('base64url');
}
