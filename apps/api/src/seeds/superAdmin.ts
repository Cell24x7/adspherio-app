import {
  AccountStatus,
  Role,
  emailSchema,
  passwordSchema,
  personNameSchema,
} from '@adspherio/shared';

import { hashPassword } from '@/lib/password';
import { AuditLogModel } from '@/modules/audit/auditLog.model';
import { UserModel } from '@/modules/users/user.model';

export interface SuperAdminInput {
  email: string;
  password: string;
  name?: string;
}

export class SeedRefusedError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'SeedRefusedError';
  }
}

/**
 * Creates the first super admin (DB-03, decision E10). Never part of public signup. Refuses when a
 * super admin or a user with the email already exists, so it is safe to run twice.
 * The account has no 2FA yet: AUTH-04 forces 2FA setup at the first login.
 */
export async function seedSuperAdmin(
  input: SuperAdminInput,
): Promise<{ id: string; email: string }> {
  const email = emailSchema.parse(input.email);
  const passwordCheck = passwordSchema.safeParse(input.password);
  if (!passwordCheck.success) {
    throw new SeedRefusedError(passwordCheck.error.issues.map((issue) => issue.message).join('; '));
  }
  const name = personNameSchema.parse(input.name ?? 'Super Admin');

  const existingSuperAdmin = await UserModel.exists({ isSuperAdmin: true });
  if (existingSuperAdmin) {
    throw new SeedRefusedError(
      'A super admin already exists. Invite more admins from the panel (AUTH-06).',
    );
  }
  if (await UserModel.exists({ email })) {
    throw new SeedRefusedError(`A user with ${email} already exists.`);
  }

  const now = new Date();
  const user = await UserModel.create({
    email,
    emailVerifiedAt: now,
    passwordHash: await hashPassword(input.password),
    passwordChangedAt: now,
    role: Role.Admin,
    isSuperAdmin: true,
    status: AccountStatus.Active,
    name,
    approvedAt: now,
  });
  await AuditLogModel.create({
    actorRole: 'system',
    action: 'admin.seed_super_admin',
    targetType: 'user',
    targetId: user._id,
    note: 'Created with db:seed:admin',
  });
  return { id: user._id.toString(), email };
}
