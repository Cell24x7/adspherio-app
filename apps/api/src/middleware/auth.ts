/**
 * Login and access control (AUTH-05, decisions L4, L5, L8).
 *
 * Every router declares who may use it with `authorize({ roles })`:
 *   router.use(authorize({ roles: ['advertiser'] }))            // active advertisers only
 *   router.use(authorize({ roles: ['admin'] }))                 // admins with 2FA on
 *   router.get('/me', authorize({ roles: ALL_ROLES, active: false }), …)  // any status
 *
 * Ownership: load records with the owner in the filter (`{ _id, advertiserId: req.auth.userId }`)
 * or call `assertOwner`. A record of another user is reported as "not found", never "forbidden",
 * so ids of other users' data cannot be probed.
 */
import { AccountStatus, Role } from '@adspherio/shared';
import type { Request, RequestHandler } from 'express';
import type { Types } from 'mongoose';

import { env } from '@/config/env';
import {
  accountNotActive,
  forbidden,
  notFound,
  twoFactorSetupRequired,
  unauthorized,
} from '@/lib/errors';
import { LIMITS, consume } from '@/lib/rateLimit';
import { verifyAccessToken } from '@/lib/tokens';
import { SessionModel } from '@/modules/auth/session.model';
import { UserModel } from '@/modules/users/user.model';

export const ALL_ROLES = Object.values(Role);

export interface AuthContext {
  userId: string;
  sessionId: string;
  role: Role;
  status: AccountStatus;
  isSuperAdmin: boolean;
  twoFactorEnabled: boolean;
}

export interface AuthorizeOptions {
  roles: readonly Role[];
  /** Require `status: active` (default true). Status screens and settings use false. */
  active?: boolean;
  /** Admins may use this route before 2FA is set up (2FA setup, /me, logout). Default false. */
  allowWithoutTwoFactor?: boolean;
  /** Only the super admin (AUTH-06). */
  superAdmin?: boolean;
}

function bearerToken(req: Request): string | undefined {
  const header = req.headers.authorization;
  if (!header?.startsWith('Bearer ')) return undefined;
  return header.slice(7).trim() || undefined;
}

/** Checks the access token, the session and the user. Sets `req.auth`. */
export async function authenticate(req: Request): Promise<AuthContext> {
  const token = bearerToken(req);
  if (!token) throw unauthorized();
  const claims = await verifyAccessToken(token);
  if (!claims) throw unauthorized('Your session has expired. Please log in again');

  const [user, session] = await Promise.all([
    UserModel.findById(claims.userId)
      .select('role status isSuperAdmin passwordChangedAt twoFactor.enabled')
      .lean(),
    SessionModel.findById(claims.sessionId).select('userId revokedAt expiresAt').lean(),
  ]);
  const now = Date.now();
  if (
    !user ||
    !session ||
    !session.userId.equals(user._id) ||
    session.revokedAt ||
    session.expiresAt.getTime() <= now
  ) {
    throw unauthorized('Your session has ended. Please log in again');
  }
  // A password change ends every older access token. `iat` has whole seconds, so a token from the
  // same second still passes here; its session was revoked by the change, which is checked above.
  if (user.passwordChangedAt && user.passwordChangedAt.getTime() > claims.issuedAt * 1_000 + 999) {
    throw unauthorized('Your password was changed. Please log in again');
  }
  const context: AuthContext = {
    userId: user._id.toString(),
    sessionId: claims.sessionId,
    role: user.role,
    status: user.status,
    isSuperAdmin: user.isSuperAdmin === true,
    twoFactorEnabled: user.twoFactor?.enabled === true,
  };
  req.auth = context;
  return context;
}

/** Checks role, status, 2FA and super-admin rules for an already authenticated request. */
export function checkAccess(auth: AuthContext, options: AuthorizeOptions): void {
  if (!options.roles.includes(auth.role)) throw forbidden();
  if (
    !env.DISABLE_2FA &&
    auth.role === Role.Admin &&
    !auth.twoFactorEnabled &&
    !options.allowWithoutTwoFactor
  ) {
    throw twoFactorSetupRequired();
  }
  if ((options.active ?? true) && auth.status !== AccountStatus.Active) {
    throw accountNotActive(
      auth.status === AccountStatus.Suspended
        ? 'Your account is suspended'
        : 'Your account is not active yet',
    );
  }
  if (options.superAdmin && !auth.isSuperAdmin) throw forbidden('Only the super admin can do this');
}

/** Middleware: logged in + the rules above. */
export function authorize(options: AuthorizeOptions): RequestHandler {
  return (req, _res, next) => {
    const run = async () => {
      const auth = req.auth ?? (await authenticate(req));
      checkAccess(auth, options);
      await consume(LIMITS.apiPerUser, auth.userId);
    };
    run().then(() => next(), next);
  };
}

/** The logged-in user of a route behind `authorize` (throws if used without it). */
export function authOf(req: Request): AuthContext {
  if (!req.auth) throw new Error('authOf() used on a route without authorize()');
  return req.auth;
}

/** Throws 404 unless the record belongs to the user (see the file comment). */
export function assertOwner(
  ownerId: Types.ObjectId | string | null | undefined,
  auth: Pick<AuthContext, 'userId'>,
): void {
  if (!ownerId || ownerId.toString() !== auth.userId) throw notFound();
}
