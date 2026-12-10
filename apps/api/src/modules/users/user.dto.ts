import { AccountStatus, Role, type Me } from '@adspherio/shared';

import { env } from '@/config/env';

import type { User } from './user.model';

type UserRow = Omit<User, 'twoFactor'> & {
  twoFactor?: { enabled?: boolean | null } | null;
  createdAt?: Date;
};

/** The API shape of the logged-in user (never includes hashes or secrets). */
export function toMe(user: UserRow): Me {
  const twoFactorEnabled = user.twoFactor?.enabled === true;
  return {
    id: user._id.toString(),
    email: user.email,
    name: user.name,
    phone: user.phone ?? null,
    role: user.role,
    status: user.status,
    isSuperAdmin: user.isSuperAdmin === true,
    emailVerified: Boolean(user.emailVerifiedAt),
    pendingEmail: user.pendingEmail ?? null,
    twoFactorEnabled,
    twoFactorSetupRequired: !env.DISABLE_2FA && user.role === Role.Admin && !twoFactorEnabled,
    rejection:
      user.status === AccountStatus.Rejected && user.rejection
        ? {
            reason: user.rejection.reason,
            note: user.rejection.note ?? null,
            at: user.rejection.at.toISOString(),
          }
        : null,
    suspension:
      user.status === AccountStatus.Suspended && user.suspension
        ? { reason: user.suspension.reason, at: user.suspension.at.toISOString() }
        : null,
    createdAt: (user.createdAt ?? new Date(0)).toISOString(),
  };
}
