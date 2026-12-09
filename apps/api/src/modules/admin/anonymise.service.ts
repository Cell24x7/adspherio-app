/**
 * SEC-02 (DPDP Act 2023): an admin removes a closed account's personal data on request. What the
 * law makes us keep (invoices, credit notes, the ledger, payouts, TDS records and the audit log)
 * stays; everything else that names or reaches the person is wiped. See docs/data-retention.md.
 */
import { randomBytes } from 'node:crypto';

import { AccountStatus, PayoutStatus, RefundStatus, Role } from '@adspherio/shared';
import { Types, trusted } from 'mongoose';

import { badRequest, conflict, forbidden, notFound } from '@/lib/errors';
import { logger } from '@/lib/logger';
import { hashPassword } from '@/lib/password';
import type { RequestContext } from '@/lib/requestContext';
import { deleteObject } from '@/lib/storage';
import { AdvertiserProfileModel } from '@/modules/accounts/advertiserProfile.model';
import { PublisherProfileModel } from '@/modules/accounts/publisherProfile.model';
import { audit } from '@/modules/audit/audit.service';
import { revokeAllSessions } from '@/modules/auth/auth.service';
import { AuthTokenModel } from '@/modules/auth/authToken.model';
import { publisherBalances } from '@/modules/earnings/earnings.service';
import { KycModel } from '@/modules/kyc/kyc.model';
import { NotificationModel } from '@/modules/notifications/notification.model';
import { PayoutModel } from '@/modules/payouts/payout.model';
import { RefundModel } from '@/modules/refunds/refund.model';
import { UserModel } from '@/modules/users/user.model';
import { WalletModel } from '@/modules/wallet/wallet.model';

export const ANONYMISED_NAME = 'Deleted user';
const NO_PHONE = '+910000000000';
const OPEN_PAYOUTS = [
  PayoutStatus.Pending,
  PayoutStatus.Approved,
  PayoutStatus.Processing,
  PayoutStatus.OnHold,
  PayoutStatus.Failed,
];

export interface AnonymiseResult {
  userId: string;
  deletedFiles: number;
  deletedNotifications: number;
}

/** Wipes the personal data of a suspended or rejected customer account. Cannot be undone. */
export async function anonymiseUser(
  userId: string,
  reason: string,
  ctx: RequestContext,
  now = new Date(),
): Promise<AnonymiseResult> {
  if (!Types.ObjectId.isValid(userId)) throw notFound('User not found');
  const user = await UserModel.findById(userId).select('role status email anonymisedAt').lean();
  if (!user) throw notFound('User not found');
  if (ctx.actorId && user._id.toString() === ctx.actorId)
    throw forbidden('You cannot do this to your own account');
  if (user.role === Role.Admin) throw badRequest('Admin accounts cannot be anonymised');
  if (user.anonymisedAt) throw conflict('This account is already anonymised');
  if (user.status !== AccountStatus.Suspended && user.status !== AccountStatus.Rejected)
    throw badRequest('Suspend the account first');

  // Money that belongs to the person must be settled first.
  if (user.role === Role.Advertiser) {
    const wallet = await WalletModel.findOne({ advertiserId: user._id }).lean();
    if ((wallet?.paidPaise ?? 0) > 0)
      throw badRequest('Refund the paid balance (or correct it) before anonymising');
    if (
      await RefundModel.exists({
        advertiserId: user._id,
        status: trusted({
          $in: [RefundStatus.Requested, RefundStatus.Approved, RefundStatus.Processing],
        }),
      })
    )
      throw badRequest('Finish the open refund first');
  } else {
    const balances = await publisherBalances(user._id.toString(), now);
    if (
      balances.pendingPaise +
        balances.availablePaise +
        balances.inPayoutPaise +
        balances.onHoldPaise >
      0
    )
      throw badRequest('Pay out or deduct the unpaid earnings before anonymising');
    if (await PayoutModel.exists({ publisherId: user._id, status: trusted({ $in: OPEN_PAYOUTS }) }))
      throw badRequest('Finish the open payout first');
  }

  const id = user._id.toString();
  await UserModel.updateOne(
    { _id: user._id },
    {
      $set: {
        name: ANONYMISED_NAME,
        email: `deleted-${id}@anonymised.invalid`,
        // Nobody knows this password; the account can never be signed into again.
        passwordHash: await hashPassword(randomBytes(32).toString('base64url')),
        anonymisedAt: now,
      },
      $unset: {
        phone: 1,
        pendingEmail: 1,
        twoFactor: 1,
        signupAttribution: 1,
        emailOptOuts: 1,
        lockedUntil: 1,
      },
    },
  );
  await revokeAllSessions(user._id, 'account_anonymised');
  await AuthTokenModel.deleteMany({ userId: user._id });
  const deletedNotifications = (await NotificationModel.deleteMany({ userId: user._id }))
    .deletedCount;

  let deletedFiles = 0;
  if (user.role === Role.Advertiser) {
    // Invoices keep their own copy of the buyer, so the profile keeps only the tax identity.
    await AdvertiserProfileModel.updateOne(
      { userId: user._id },
      { $set: { contactPerson: ANONYMISED_NAME, phone: NO_PHONE }, $unset: { website: 1 } },
    );
  } else {
    await PublisherProfileModel.updateOne({ userId: user._id }, { $set: { phone: NO_PHONE } });
    const kyc = await KycModel.findOne({ userId: user._id }).lean();
    for (const doc of kyc?.documents ?? []) {
      try {
        await deleteObject('private', doc.file.key);
        deletedFiles += 1;
      } catch (error) {
        logger.warn({ err: error, key: doc.file.key }, 'anonymise: KYC file not deleted');
      }
    }
    // The PAN stays (encrypted) for TDS records; bank and UPI details and the files go.
    await KycModel.updateOne(
      { userId: user._id },
      { $set: { documents: [] }, $unset: { bank: 1, upi: 1, preferredMethod: 1 } },
    );
  }

  await audit(ctx, {
    action: 'user.anonymise',
    targetType: 'user',
    targetId: user._id,
    before: { status: user.status },
    after: { anonymised: true, deletedFiles, deletedNotifications },
    note: reason,
  });
  return { userId: id, deletedFiles, deletedNotifications };
}
