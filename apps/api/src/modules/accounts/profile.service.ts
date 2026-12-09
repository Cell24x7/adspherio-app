/**
 * Advertiser and publisher profiles (ACC-01, ACC-02, ACC-03).
 * Save as often as needed; "submit" sends the account for approval:
 * pending_profile / rejected → pending_approval. Approved (active) users can keep their details
 * up to date without a new review.
 */
import {
  AccountStatus,
  Role,
  type AdvertiserProfile,
  type AdvertiserProfileRequest,
  type PublisherProfile,
  type PublisherProfileRequest,
} from '@adspherio/shared';
import { badRequest, forbidden, unauthorized } from '@/lib/errors';
import type { RequestContext } from '@/lib/requestContext';
import { newSellerId } from '@/lib/ids';
import { audit } from '@/modules/audit/audit.service';
import { notify, notifyAdmins } from '@/modules/notifications/notification.service';
import { UserModel } from '@/modules/users/user.model';

import { AdvertiserProfileModel } from './advertiserProfile.model';
import { PublisherProfileModel } from './publisherProfile.model';

const EDITABLE_STATUSES: readonly AccountStatus[] = [
  AccountStatus.PendingProfile,
  AccountStatus.PendingApproval,
  AccountStatus.Rejected,
  AccountStatus.Active,
];
const SUBMITTABLE_STATUSES: readonly AccountStatus[] = [
  AccountStatus.PendingProfile,
  AccountStatus.Rejected,
];

type AddressRow = {
  line1: string;
  line2?: string | null;
  city: string;
  stateCode: string;
  pincode: string;
};
const addressOut = (address: AddressRow) => ({
  line1: address.line1,
  line2: address.line2 ?? null,
  city: address.city,
  stateCode: address.stateCode,
  pincode: address.pincode,
});

async function loadUser(userId: string, role: Role) {
  const user = await UserModel.findById(userId).select('role status name').lean();
  if (!user) throw unauthorized();
  if (user.role !== role) throw forbidden();
  return user;
}

function assertEditable(status: AccountStatus): void {
  if (status === AccountStatus.PendingEmail) throw forbidden('Verify your email first');
  if (!EDITABLE_STATUSES.includes(status))
    throw forbidden('Your account cannot be edited right now');
}

// --- Advertiser ---

export async function getAdvertiserProfile(userId: string): Promise<AdvertiserProfile | null> {
  const row = await AdvertiserProfileModel.findOne({ userId }).lean();
  if (!row) return null;
  return {
    businessName: row.businessName,
    contactPerson: row.contactPerson,
    phone: row.phone,
    address: addressOut(row.address),
    website: row.website ?? null,
    industry: row.industry ?? '',
    gstin: row.gstin ?? null,
    submittedAt: row.submittedAt?.toISOString() ?? null,
  };
}

export async function saveAdvertiserProfile(
  userId: string,
  input: AdvertiserProfileRequest & { phone: string },
  ctx: RequestContext,
): Promise<AdvertiserProfile> {
  const user = await loadUser(userId, Role.Advertiser);
  assertEditable(user.status);
  const before = await AdvertiserProfileModel.findOne({ userId }).lean();
  const unset: Record<string, 1> = {};
  if (!input.website) unset.website = 1;
  if (!input.gstin) unset.gstin = 1;
  await AdvertiserProfileModel.updateOne(
    { userId },
    {
      $set: {
        businessName: input.businessName,
        contactPerson: input.contactPerson,
        phone: input.phone,
        address: { ...input.address, countryCode: 'IN' },
        industry: input.industry,
        ...(input.website ? { website: input.website } : {}),
        ...(input.gstin ? { gstin: input.gstin } : {}),
      },
      ...(Object.keys(unset).length ? { $unset: unset } : {}),
    },
    { upsert: true, runValidators: true },
  );
  const after = await getAdvertiserProfile(userId);
  await audit(ctx, {
    action: before ? 'profile.update' : 'profile.create',
    targetType: 'advertiserProfile',
    targetId: user._id,
    before: before ? toPlain(before) : null,
    after: after,
  });
  return after!;
}

// --- Publisher ---

export async function getPublisherProfile(userId: string): Promise<PublisherProfile | null> {
  const row = await PublisherProfileModel.findOne({ userId }).lean();
  if (!row) return null;
  return {
    publisherType: row.publisherType,
    displayName: row.displayName,
    phone: row.phone,
    address: addressOut(row.address),
    submittedAt: row.submittedAt?.toISOString() ?? null,
  };
}

export async function savePublisherProfile(
  userId: string,
  input: PublisherProfileRequest & { phone: string },
  ctx: RequestContext,
): Promise<PublisherProfile> {
  const user = await loadUser(userId, Role.Publisher);
  assertEditable(user.status);
  const before = await PublisherProfileModel.findOne({ userId }).lean();
  await PublisherProfileModel.updateOne(
    { userId },
    {
      $set: {
        publisherType: input.publisherType,
        displayName: input.displayName,
        phone: input.phone,
        address: { ...input.address, countryCode: 'IN' },
      },
      // The ads.txt seller id is made once, with the profile (PUB-02).
      $setOnInsert: { sellerId: newSellerId() },
    },
    { upsert: true, runValidators: true },
  );
  const after = await getPublisherProfile(userId);
  await audit(ctx, {
    action: before ? 'profile.update' : 'profile.create',
    targetType: 'publisherProfile',
    targetId: user._id,
    before: before ? toPlain(before) : null,
    after: after,
  });
  return after!;
}

/** Profile fields only (no ids or timestamps), for the audit diff. */
function toPlain(row: { address: AddressRow } & Record<string, unknown>): Record<string, unknown> {
  const { _id: _id, userId: _userId, __v: _v, createdAt: _c, updatedAt: _u, ...rest } = row;
  return { ...rest, address: addressOut(row.address) };
}

// --- Submit for approval (both roles) ---

export async function submitForApproval(
  userId: string,
  role: 'advertiser' | 'publisher',
  ctx: RequestContext,
): Promise<void> {
  const user = await loadUser(userId, role);
  if (!SUBMITTABLE_STATUSES.includes(user.status)) {
    throw badRequest(
      user.status === AccountStatus.PendingApproval
        ? 'Your profile is already waiting for approval'
        : 'Your account cannot be submitted right now',
    );
  }
  const Model = role === Role.Advertiser ? AdvertiserProfileModel : PublisherProfileModel;
  const now = new Date();
  const updated = await (Model as typeof AdvertiserProfileModel).updateOne(
    { userId },
    { $set: { submittedAt: now } },
  );
  if (!updated.matchedCount) throw badRequest('Fill in and save your profile first');
  await UserModel.updateOne({ _id: user._id }, { $set: { status: AccountStatus.PendingApproval } });
  await audit(ctx, {
    action: user.status === AccountStatus.Rejected ? 'user.resubmit' : 'user.submit',
    targetType: 'user',
    targetId: user._id,
    before: { status: user.status },
    after: { status: AccountStatus.PendingApproval },
  });
  await notify(user._id, 'account.under_review', { role });
  await notifyAdmins('admin.approval_needed', {
    name: user.name,
    role,
    userId: user._id.toString(),
  });
}
