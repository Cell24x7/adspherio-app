/**
 * Admin user management (ADM-02) and the admin team (AUTH-06). Every action is audit logged.
 */
import {
  ACCOUNT_REJECTION_REASON_LABELS,
  AccountStatus,
  CampaignStatus,
  Role,
  buildPageMeta,
  endOfIstDay,
  startOfIstDay,
  type AccountRejectionReason,
  type AdminUserListItem,
  type PageMeta,
} from '@adspherio/shared';
import { Types, trusted, type QueryFilter } from 'mongoose';

import { env } from '@/config/env';
import { badRequest, conflict, forbidden, notFound } from '@/lib/errors';
import { hashPassword } from '@/lib/password';
import type { RequestContext } from '@/lib/requestContext';
import { createOpaqueToken } from '@/lib/tokens';
import { AdvertiserProfileModel } from '@/modules/accounts/advertiserProfile.model';
import { PublisherProfileModel } from '@/modules/accounts/publisherProfile.model';
import { getAdvertiserProfile, getPublisherProfile } from '@/modules/accounts/profile.service';
import { audit } from '@/modules/audit/audit.service';
import {
  LINK_TTL,
  adminResendVerification,
  createLinkToken,
  redeemLinkToken,
  revokeAllSessions,
} from '@/modules/auth/auth.service';
import { SessionModel } from '@/modules/auth/session.model';
import { adminReset } from '@/modules/auth/twoFactor.service';
import { CampaignModel } from '@/modules/campaigns/campaign.model';
import { PublisherEarningModel } from '@/modules/earnings/publisherEarning.model';
import { sendEmail } from '@/modules/email/email.service';
import { KycModel } from '@/modules/kyc/kyc.model';
import { notify } from '@/modules/notifications/notification.service';
import { SiteModel } from '@/modules/sites/site.model';
import { UserModel, type User } from '@/modules/users/user.model';
import { LedgerEntryModel } from '@/modules/wallet/ledgerEntry.model';
import { WalletModel } from '@/modules/wallet/wallet.model';

import { AdminNoteModel } from './adminNote.model';

const SUSPENSION_REASON = 'account_suspended';
/** Campaign statuses that are paused by a suspension (and restored on reactivation). */
const RUNNING_CAMPAIGN_STATUSES: readonly CampaignStatus[] = [
  CampaignStatus.Scheduled,
  CampaignStatus.Active,
  CampaignStatus.PausedInsufficientFunds,
  CampaignStatus.DailyBudgetReached,
];

const escapeRegex = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

// ---------------------------------------------------------------------------------------------
// Lists and export
// ---------------------------------------------------------------------------------------------

export interface UserListFilter {
  role: Role;
  status?: AccountStatus | undefined;
  q?: string | undefined;
  from?: string | undefined;
  to?: string | undefined;
  sort?: string | undefined;
}

const SORTABLE = new Set(['createdAt', 'lastLoginAt', 'name', 'email', 'status']);

async function buildFilter(filter: UserListFilter): Promise<QueryFilter<User>> {
  const query: QueryFilter<User> = { role: filter.role };
  if (filter.status) query.status = filter.status;
  if (filter.from || filter.to) {
    query.createdAt = trusted({
      ...(filter.from ? { $gte: startOfIstDay(new Date(`${filter.from}T12:00:00+05:30`)) } : {}),
      ...(filter.to ? { $lte: endOfIstDay(new Date(`${filter.to}T12:00:00+05:30`)) } : {}),
    });
  }
  if (filter.q) {
    const pattern = new RegExp(escapeRegex(filter.q), 'i');
    const profileModel =
      filter.role === Role.Publisher ? PublisherProfileModel : AdvertiserProfileModel;
    const nameField = filter.role === Role.Publisher ? 'displayName' : 'businessName';
    const matchingProfiles =
      filter.role === Role.Admin
        ? []
        : await (profileModel as typeof AdvertiserProfileModel)
            .find({ [nameField]: trusted({ $regex: pattern }) })
            .select('userId')
            .limit(500)
            .lean();
    query.$or = [
      { email: trusted({ $regex: pattern }) },
      { name: trusted({ $regex: pattern }) },
      ...(matchingProfiles.length
        ? [{ _id: trusted({ $in: matchingProfiles.map((p) => p.userId) }) }]
        : []),
    ];
  }
  return query;
}

function sortOf(sort: string | undefined): Record<string, 1 | -1> {
  const field = sort?.replace(/^-/, '');
  if (!field || !SORTABLE.has(field)) return { createdAt: -1 };
  return { [field]: sort!.startsWith('-') ? -1 : 1, _id: -1 };
}

async function organisations(role: Role, userIds: Types.ObjectId[]): Promise<Map<string, string>> {
  if (role === Role.Admin || !userIds.length) return new Map();
  if (role === Role.Advertiser) {
    const rows = await AdvertiserProfileModel.find({ userId: trusted({ $in: userIds }) })
      .select('userId businessName')
      .lean();
    return new Map(rows.map((row) => [row.userId.toString(), row.businessName]));
  }
  const rows = await PublisherProfileModel.find({ userId: trusted({ $in: userIds }) })
    .select('userId displayName')
    .lean();
  return new Map(rows.map((row) => [row.userId.toString(), row.displayName]));
}

type UserListRow = Pick<
  User,
  '_id' | 'name' | 'email' | 'role' | 'status' | 'isSuperAdmin' | 'lastLoginAt'
> & {
  createdAt: Date;
  twoFactor?: { enabled?: boolean | null } | null;
};

function toListItem(user: UserListRow, organisation: string | undefined): AdminUserListItem {
  return {
    id: user._id.toString(),
    name: user.name,
    email: user.email,
    role: user.role,
    status: user.status,
    organisation: organisation ?? null,
    isSuperAdmin: user.isSuperAdmin === true,
    twoFactorEnabled: user.twoFactor?.enabled === true,
    createdAt: user.createdAt.toISOString(),
    lastLoginAt: user.lastLoginAt?.toISOString() ?? null,
  };
}

export async function listUsers(
  filter: UserListFilter & { page: number; limit: number },
): Promise<{ items: AdminUserListItem[]; meta: PageMeta }> {
  const query = await buildFilter(filter);
  const [rows, total] = await Promise.all([
    UserModel.find(query)
      .select('name email role status isSuperAdmin lastLoginAt createdAt twoFactor.enabled')
      .sort(sortOf(filter.sort))
      .skip((filter.page - 1) * filter.limit)
      .limit(filter.limit)
      .lean<UserListRow[]>(),
    UserModel.countDocuments(query),
  ]);
  const orgs = await organisations(
    filter.role,
    rows.map((row) => row._id),
  );
  return {
    items: rows.map((row) => toListItem(row, orgs.get(row._id.toString()))),
    meta: buildPageMeta(filter.page, filter.limit, total),
  };
}

export const EXPORT_LIMIT = 10_000;
/** Byte-order mark so Excel opens the CSV as UTF-8 (₹, Hindi names). */
export const CSV_BOM = '\uFEFF';

/** One CSV cell: quoted, and guarded against spreadsheet formula injection. */
export function csvCell(value: string | number | boolean | null | undefined): string {
  let text = value === null || value === undefined ? '' : String(value);
  if (/^[=+\-@\t\r]/.test(text)) text = `'${text}`;
  return `"${text.replace(/"/g, '""')}"`;
}

export async function exportUsersCsv(filter: UserListFilter, ctx: RequestContext): Promise<string> {
  const query = await buildFilter(filter);
  const rows = await UserModel.find(query)
    .select('name email role status isSuperAdmin lastLoginAt createdAt phone twoFactor.enabled')
    .sort(sortOf(filter.sort))
    .limit(EXPORT_LIMIT)
    .lean<(UserListRow & { phone?: string | null })[]>();
  const orgs = await organisations(
    filter.role,
    rows.map((row) => row._id),
  );
  const header = [
    'id',
    'name',
    'email',
    'phone',
    'organisation',
    'role',
    'status',
    'two_factor',
    'signed_up',
    'last_login',
  ];
  const lines = rows.map((row) =>
    [
      row._id.toString(),
      row.name,
      row.email,
      row.phone ?? '',
      orgs.get(row._id.toString()) ?? '',
      row.role,
      row.status,
      row.twoFactor?.enabled ? 'yes' : 'no',
      row.createdAt.toISOString(),
      row.lastLoginAt?.toISOString() ?? '',
    ]
      .map(csvCell)
      .join(','),
  );
  await audit(ctx, {
    action: 'user.export',
    targetType: 'user',
    note: `${rows.length} ${filter.role} rows`,
  });
  return `${CSV_BOM}${[header.map(csvCell).join(','), ...lines].join('\r\n')}\r\n`;
}

// ---------------------------------------------------------------------------------------------
// Detail
// ---------------------------------------------------------------------------------------------

export async function getUserDetail(userId: string) {
  if (!Types.ObjectId.isValid(userId)) throw notFound('User not found');
  const user = await UserModel.findById(userId)
    .select('+twoFactor')
    .lean<User & { createdAt: Date }>();
  if (!user) throw notFound('User not found');
  const id = user._id;

  const [notes, sessions] = await Promise.all([
    AdminNoteModel.find({ userId: id })
      .sort({ createdAt: -1 })
      .limit(100)
      .populate<{ authorId: { name: string; email: string } | null }>('authorId', 'name email')
      .lean(),
    SessionModel.find({ userId: id }).sort({ createdAt: -1 }).limit(20).lean(),
  ]);

  const base = {
    user: {
      id: id.toString(),
      name: user.name,
      email: user.email,
      phone: user.phone ?? null,
      role: user.role,
      status: user.status,
      isSuperAdmin: user.isSuperAdmin === true,
      emailVerified: Boolean(user.emailVerifiedAt),
      twoFactorEnabled: user.twoFactor?.enabled === true,
      createdAt: user.createdAt.toISOString(),
      lastLoginAt: user.lastLoginAt?.toISOString() ?? null,
      termsAccepted: user.termsAccepted
        ? { version: user.termsAccepted.version, at: user.termsAccepted.at.toISOString() }
        : null,
      /** UTM tags and landing page from the signup (plan 08), or null. */
      signupAttribution: user.signupAttribution
        ? Object.fromEntries(
            Object.entries(user.signupAttribution).filter(
              (entry): entry is [string, string] => typeof entry[1] === 'string' && entry[1] !== '',
            ),
          )
        : null,
      rejection: user.rejection
        ? {
            reason: user.rejection.reason,
            note: user.rejection.note ?? null,
            at: user.rejection.at.toISOString(),
          }
        : null,
      suspension: user.suspension
        ? { reason: user.suspension.reason, at: user.suspension.at.toISOString() }
        : null,
      /** SEC-02: set once the personal data is removed; nothing more can be done to the account. */
      anonymisedAt: user.anonymisedAt?.toISOString() ?? null,
    },
    notes: notes.map((note) => ({
      id: note._id.toString(),
      text: note.text,
      author: note.authorId ? { name: note.authorId.name, email: note.authorId.email } : null,
      createdAt: note.createdAt.toISOString(),
    })),
    loginHistory: sessions.map((session) => ({
      id: session._id.toString(),
      deviceLabel: session.deviceLabel ?? 'Unknown device',
      location: session.location ?? null,
      startedAt: (session.familyStartedAt ?? session.createdAt).toISOString(),
      lastUsedAt: session.lastUsedAt.toISOString(),
      endedAt: session.revokedAt?.toISOString() ?? null,
      endReason: session.revokedReason ?? null,
    })),
  };

  if (user.role === Role.Advertiser) {
    const [profile, wallet, ledger, campaigns] = await Promise.all([
      getAdvertiserProfile(id.toString()),
      WalletModel.findOne({ advertiserId: id }).lean(),
      LedgerEntryModel.find({ advertiserId: id }).sort({ createdAt: -1 }).limit(20).lean(),
      CampaignModel.find({ advertiserId: id })
        .sort({ createdAt: -1 })
        .limit(50)
        .select('name status format pricingModel spentPaise totalBudgetPaise createdAt')
        .lean(),
    ]);
    return {
      ...base,
      advertiser: {
        profile,
        wallet: wallet
          ? {
              paidPaise: wallet.paidPaise,
              promoPaise: wallet.promoPaise,
              heldPaise: wallet.heldPaise,
              availablePaise: wallet.paidPaise + wallet.promoPaise - wallet.heldPaise,
            }
          : null,
        ledger: ledger.map((entry) => ({
          id: entry._id.toString(),
          type: entry.type,
          bucket: entry.bucket,
          amountPaise: entry.amountPaise,
          description: entry.description,
          createdAt: entry.createdAt.toISOString(),
        })),
        campaigns: campaigns.map((campaign) => ({
          id: campaign._id.toString(),
          name: campaign.name,
          status: campaign.status,
          format: campaign.format,
          pricingModel: campaign.pricingModel,
          spentPaise: campaign.spentPaise,
          totalBudgetPaise: campaign.totalBudgetPaise,
        })),
      },
    };
  }

  if (user.role === Role.Publisher) {
    const [profile, sites, earnings, kyc] = await Promise.all([
      getPublisherProfile(id.toString()),
      SiteModel.find({ publisherId: id })
        .sort({ createdAt: -1 })
        .select('domain name status createdAt')
        .lean(),
      PublisherEarningModel.aggregate<{ _id: string; estimatedMicros: number; finalPaise: number }>(
        [
          { $match: { publisherId: id } },
          {
            $group: {
              _id: '$stage',
              estimatedMicros: { $sum: '$estimatedEarningMicros' },
              finalPaise: { $sum: { $ifNull: ['$finalEarningPaise', 0] } },
            },
          },
        ],
      ),
      KycModel.findOne({ userId: id })
        .select('status pan.last4 bank.accountLast4 bank.ifsc upi.masked submittedAt')
        .lean(),
    ]);
    const holdProfile = await PublisherProfileModel.findOne({ userId: id })
      .select('earningsHold')
      .lean();
    return {
      ...base,
      publisher: {
        profile,
        earningsHold: holdProfile?.earningsHold
          ? {
              reason: holdProfile.earningsHold.reason,
              at: holdProfile.earningsHold.at.toISOString(),
            }
          : null,
        sites: sites.map((site) => ({
          id: site._id.toString(),
          domain: site.domain,
          name: site.name,
          status: site.status,
        })),
        earnings: earnings.map((row) => ({
          stage: row._id,
          estimatedMicros: row.estimatedMicros,
          finalPaise: row.finalPaise,
        })),
        // Masked only. Opening full KYC details (PAY-02) is logged separately (SEC-02).
        kyc: kyc
          ? {
              status: kyc.status,
              panLast4: kyc.pan?.last4 ?? null,
              bankLast4: kyc.bank?.accountLast4 ?? null,
              ifsc: kyc.bank?.ifsc ?? null,
              upiMasked: kyc.upi?.masked ?? null,
              submittedAt: kyc.submittedAt?.toISOString() ?? null,
            }
          : null,
      },
    };
  }
  return base;
}

// ---------------------------------------------------------------------------------------------
// Actions
// ---------------------------------------------------------------------------------------------

async function loadTarget(userId: string, ctx: RequestContext) {
  if (!Types.ObjectId.isValid(userId)) throw notFound('User not found');
  const user = await UserModel.findById(userId).select(
    'role status name email isSuperAdmin suspension rejection anonymisedAt',
  );
  if (!user) throw notFound('User not found');
  if (user.anonymisedAt) throw badRequest('This account is anonymised and cannot be changed');
  if (ctx.actorId && user._id.toString() === ctx.actorId)
    throw forbidden('You cannot do this to your own account');
  return user;
}

function assertCustomer(user: { role: Role }): void {
  if (user.role === Role.Admin) throw badRequest('Use the admin team page for admin accounts');
}

export async function approveUser(userId: string, ctx: RequestContext): Promise<void> {
  const user = await loadTarget(userId, ctx);
  assertCustomer(user);
  if (user.status !== AccountStatus.PendingApproval)
    throw badRequest('Only accounts waiting for approval can be approved');
  await UserModel.updateOne(
    { _id: user._id, status: AccountStatus.PendingApproval },
    {
      $set: {
        status: AccountStatus.Active,
        approvedAt: new Date(),
        ...(ctx.actorId ? { approvedBy: ctx.actorId } : {}),
      },
      $unset: { rejection: 1 },
    },
  );
  const profileModel =
    user.role === Role.Advertiser ? AdvertiserProfileModel : PublisherProfileModel;
  await (profileModel as typeof AdvertiserProfileModel).updateOne(
    { userId: user._id },
    { $set: { reviewedAt: new Date(), ...(ctx.actorId ? { reviewedBy: ctx.actorId } : {}) } },
  );
  await audit(ctx, {
    action: 'user.approve',
    targetType: 'user',
    targetId: user._id,
    before: { status: user.status },
    after: { status: AccountStatus.Active },
  });
  await notify(user._id, 'account.approved', { role: user.role });
}

export async function rejectUser(
  userId: string,
  input: { reason: AccountRejectionReason; note?: string | undefined },
  ctx: RequestContext,
): Promise<void> {
  const user = await loadTarget(userId, ctx);
  assertCustomer(user);
  if (user.status !== AccountStatus.PendingApproval)
    throw badRequest('Only accounts waiting for approval can be rejected');
  const rejection = {
    reason: input.reason,
    ...(input.note ? { note: input.note } : {}),
    at: new Date(),
    by: new Types.ObjectId(ctx.actorId),
  };
  await UserModel.updateOne(
    { _id: user._id },
    { $set: { status: AccountStatus.Rejected, rejection } },
  );
  await audit(ctx, {
    action: 'user.reject',
    targetType: 'user',
    targetId: user._id,
    before: { status: user.status },
    after: { status: AccountStatus.Rejected, reason: input.reason, note: input.note ?? null },
  });
  await notify(user._id, 'account.rejected', {
    reason: ACCOUNT_REJECTION_REASON_LABELS[input.reason],
    ...(input.note ? { note: input.note } : {}),
  });
}

/**
 * Suspends a customer (decision L12): logs them out, pauses an advertiser's running campaigns,
 * and holds a publisher's earnings. Reactivation undoes exactly these changes.
 */
export async function suspendUser(
  userId: string,
  reason: string,
  ctx: RequestContext,
  now = new Date(),
): Promise<void> {
  const user = await loadTarget(userId, ctx);
  assertCustomer(user);
  if (user.status === AccountStatus.Suspended)
    throw badRequest('This account is already suspended');
  await UserModel.updateOne(
    { _id: user._id },
    {
      $set: {
        status: AccountStatus.Suspended,
        suspension: {
          reason,
          at: now,
          by: new Types.ObjectId(ctx.actorId),
          previousStatus: user.status,
        },
      },
    },
  );
  let pausedCampaigns = 0;
  if (user.role === Role.Advertiser) {
    const campaigns = await CampaignModel.find({
      advertiserId: user._id,
      status: trusted({ $in: RUNNING_CAMPAIGN_STATUSES }),
    })
      .select('status')
      .lean();
    // M15 security fixes L3: Instagram, Facebook and Google campaigns follow at once.
    const { onCampaignMoved } = await import('@/modules/social/social.push');
    for (const campaign of campaigns) {
      const paused = await CampaignModel.updateOne(
        { _id: campaign._id, status: campaign.status },
        {
          $set: { status: CampaignStatus.PausedByAdmin },
          $push: {
            statusHistory: {
              status: CampaignStatus.PausedByAdmin,
              at: now,
              by: ctx.actorId,
              reason: SUSPENSION_REASON,
              note: `was ${campaign.status}`,
            },
          },
        },
      );
      if (paused.modifiedCount === 1)
        await onCampaignMoved(campaign._id, CampaignStatus.PausedByAdmin, ctx, now);
    }
    pausedCampaigns = campaigns.length;
  } else {
    await PublisherProfileModel.updateOne(
      { userId: user._id, earningsHold: null },
      { $set: { earningsHold: { reason: SUSPENSION_REASON, at: now, by: ctx.actorId } } },
    );
    // PAY-01: finalised earnings not yet paid out go on hold too.
    const { applyEarningsHold } = await import('@/modules/earnings/earnings.service');
    await applyEarningsHold(user._id, true);
  }
  await revokeAllSessions(user._id, 'account_suspended', {}, now);
  await audit(ctx, {
    action: 'user.suspend',
    targetType: 'user',
    targetId: user._id,
    before: { status: user.status },
    after: { status: AccountStatus.Suspended, reason, pausedCampaigns },
  });
  await notify(user._id, 'account.suspended', { reason });
}

export async function reactivateUser(
  userId: string,
  ctx: RequestContext,
  now = new Date(),
): Promise<void> {
  const user = await loadTarget(userId, ctx);
  assertCustomer(user);
  if (user.status !== AccountStatus.Suspended) throw badRequest('This account is not suspended');
  const restoreTo = user.suspension?.previousStatus ?? AccountStatus.Active;
  await UserModel.updateOne(
    { _id: user._id },
    { $set: { status: restoreTo }, $unset: { suspension: 1 } },
  );
  let restoredCampaigns = 0;
  if (user.role === Role.Advertiser) {
    const campaigns = await CampaignModel.find({
      advertiserId: user._id,
      status: CampaignStatus.PausedByAdmin,
    })
      .select('status statusHistory')
      .lean();
    for (const campaign of campaigns) {
      const last = campaign.statusHistory.at(-1);
      const previous =
        last?.reason === SUSPENSION_REASON ? last.note?.replace(/^was /, '') : undefined;
      if (!previous || !Object.values(CampaignStatus).includes(previous as CampaignStatus))
        continue;
      const restored = await CampaignModel.updateOne(
        { _id: campaign._id, status: CampaignStatus.PausedByAdmin },
        {
          $set: { status: previous },
          $push: {
            statusHistory: {
              status: previous,
              at: now,
              by: ctx.actorId,
              reason: 'account_reactivated',
            },
          },
        },
      );
      // M15 security fixes L3: the channel follows (a resume waits for the wallet check there).
      if (restored.modifiedCount === 1) {
        const { onCampaignMoved } = await import('@/modules/social/social.push');
        await onCampaignMoved(campaign._id, previous as CampaignStatus, ctx, now);
      }
      restoredCampaigns++;
    }
  } else {
    const released = await PublisherProfileModel.updateOne(
      { userId: user._id, 'earningsHold.reason': SUSPENSION_REASON },
      { $unset: { earningsHold: 1 } },
    );
    if (released.modifiedCount === 1) {
      const { applyEarningsHold } = await import('@/modules/earnings/earnings.service');
      await applyEarningsHold(user._id, false);
    }
  }
  await audit(ctx, {
    action: 'user.reactivate',
    targetType: 'user',
    targetId: user._id,
    before: { status: AccountStatus.Suspended },
    after: { status: restoreTo, restoredCampaigns },
  });
  await notify(user._id, 'account.reactivated', {});
}

export async function resendVerification(userId: string, ctx: RequestContext): Promise<void> {
  const user = await loadTarget(userId, ctx);
  if (!(await adminResendVerification(user._id)))
    throw badRequest('This email is already verified');
  await audit(ctx, { action: 'user.resend_verification', targetType: 'user', targetId: user._id });
}

export async function resetTwoFactor(
  userId: string,
  ctx: RequestContext,
  actorIsSuperAdmin: boolean,
): Promise<void> {
  const user = await loadTarget(userId, ctx);
  if (user.role === Role.Admin && !actorIsSuperAdmin)
    throw forbidden('Only the super admin can reset an admin’s two-factor login');
  await adminReset(user._id.toString(), ctx);
}

export async function addNote(
  userId: string,
  text: string,
  ctx: RequestContext,
): Promise<{ id: string }> {
  if (!Types.ObjectId.isValid(userId) || !(await UserModel.exists({ _id: userId })))
    throw notFound('User not found');
  const note = await AdminNoteModel.create({ userId, authorId: ctx.actorId, text });
  await audit(ctx, {
    action: 'user.add_note',
    targetType: 'user',
    targetId: userId,
    after: { noteId: note._id.toString() },
  });
  return { id: note._id.toString() };
}

// ---------------------------------------------------------------------------------------------
// AUTH-06: admin team
// ---------------------------------------------------------------------------------------------

async function sendInvite(
  user: { _id: Types.ObjectId; name: string; email: string },
  invitedBy: string,
): Promise<void> {
  const token = await createLinkToken(user._id, 'admin_invite');
  await sendEmail({
    template: 'admin_invite',
    to: user.email,
    props: {
      name: user.name,
      invitedBy,
      acceptUrl: `${env.WEB_APP_URL}/accept-invite?token=${encodeURIComponent(token)}`,
      expiresInDays: LINK_TTL.admin_invite / (24 * 60),
    },
    related: { type: 'user', id: user._id },
  });
}

/** Super admin invites an admin. The account waits (`pending_email`) until the invite is accepted. */
export async function inviteAdmin(
  input: { email: string; name: string },
  ctx: RequestContext,
): Promise<{ id: string }> {
  if (await UserModel.exists({ email: input.email }))
    throw conflict('An account with this email already exists');
  const inviter = await UserModel.findById(ctx.actorId).select('name').lean();
  const user = await UserModel.create({
    email: input.email,
    name: input.name,
    role: Role.Admin,
    status: AccountStatus.PendingEmail,
    // Unusable until the invite sets a real password.
    passwordHash: await hashPassword(createOpaqueToken().token),
    ...(ctx.actorId ? { invitedBy: ctx.actorId } : {}),
  });
  await sendInvite(user, inviter?.name ?? 'The Adspherio team');
  await audit(ctx, {
    action: 'admin.invite',
    targetType: 'user',
    targetId: user._id,
    after: { email: user.email, name: user.name },
  });
  return { id: user._id.toString() };
}

export async function resendInvite(userId: string, ctx: RequestContext): Promise<void> {
  const user = await loadTarget(userId, ctx);
  if (user.role !== Role.Admin || user.status !== AccountStatus.PendingEmail)
    throw badRequest('This admin has already accepted the invitation');
  const inviter = await UserModel.findById(ctx.actorId).select('name').lean();
  await sendInvite(user, inviter?.name ?? 'The Adspherio team');
  await audit(ctx, { action: 'admin.resend_invite', targetType: 'user', targetId: user._id });
}

/** Accepts an invite: sets the name and password. 2FA setup is forced at the first login. */
export async function acceptInvite(
  input: { token: string; name: string; password: string },
  ctx: RequestContext,
): Promise<{ email: string }> {
  const row = await redeemLinkToken(input.token, 'admin_invite');
  const user = await UserModel.findById(row.userId).select('role status email').lean();
  if (!user || user.role !== Role.Admin || user.status !== AccountStatus.PendingEmail) {
    throw badRequest('This invitation is no longer valid');
  }
  const now = new Date();
  await UserModel.updateOne(
    { _id: user._id },
    {
      $set: {
        name: input.name,
        passwordHash: await hashPassword(input.password),
        passwordChangedAt: now,
        emailVerifiedAt: now,
        status: AccountStatus.Active,
        approvedAt: now,
      },
    },
  );
  await audit(
    { ...ctx, actorId: user._id.toString(), actorRole: Role.Admin },
    { action: 'admin.accept_invite', targetType: 'user', targetId: user._id },
  );
  return { email: user.email };
}

/** Disables an admin (super admin only; never the super admin). Logs them out at once. */
export async function disableAdmin(
  userId: string,
  ctx: RequestContext,
  now = new Date(),
): Promise<void> {
  const user = await loadTarget(userId, ctx);
  if (user.role !== Role.Admin) throw badRequest('Not an admin account');
  if (user.isSuperAdmin) throw forbidden('The super admin cannot be disabled');
  if (user.status === AccountStatus.Suspended) throw badRequest('This admin is already disabled');
  await UserModel.updateOne(
    { _id: user._id },
    {
      $set: {
        status: AccountStatus.Suspended,
        suspension: {
          reason: 'Admin access disabled',
          at: now,
          by: new Types.ObjectId(ctx.actorId),
          previousStatus: user.status,
        },
      },
    },
  );
  await revokeAllSessions(user._id, 'admin_disabled', {}, now);
  await audit(ctx, {
    action: 'admin.disable',
    targetType: 'user',
    targetId: user._id,
    before: { status: user.status },
    after: { status: AccountStatus.Suspended },
  });
}

export async function enableAdmin(userId: string, ctx: RequestContext): Promise<void> {
  const user = await loadTarget(userId, ctx);
  if (user.role !== Role.Admin || user.status !== AccountStatus.Suspended)
    throw badRequest('This admin is not disabled');
  const restoreTo = user.suspension?.previousStatus ?? AccountStatus.Active;
  await UserModel.updateOne(
    { _id: user._id },
    { $set: { status: restoreTo }, $unset: { suspension: 1 } },
  );
  await audit(ctx, {
    action: 'admin.enable',
    targetType: 'user',
    targetId: user._id,
    before: { status: AccountStatus.Suspended },
    after: { status: restoreTo },
  });
}
