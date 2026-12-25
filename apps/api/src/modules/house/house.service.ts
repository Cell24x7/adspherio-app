/**
 * House ads: the super admin runs Adspherio's own campaigns from one built-in advertiser account.
 * They open it from the admin panel (no password, no separate login) and use the normal
 * advertiser screens. House campaigns spend promotional credit that the super admin adds, so
 * billing, serving and publisher earnings work exactly as for any advertiser; their ads are
 * approved automatically.
 */
import { randomBytes } from 'node:crypto';

import {
  AccountStatus,
  CampaignStatus,
  Role,
  type HouseAdsCreditRequest,
  type HouseAdsInfo,
} from '@adspherio/shared';
import { Types, trusted } from 'mongoose';

import { forbidden } from '@/lib/errors';
import { logger } from '@/lib/logger';
import { hashPassword } from '@/lib/password';
import type { RequestContext } from '@/lib/requestContext';
import { AdvertiserProfileModel } from '@/modules/accounts/advertiserProfile.model';
import { AdModel } from '@/modules/ads/ad.model';
import { audit } from '@/modules/audit/audit.service';
import { startHouseSession, type SessionTokens } from '@/modules/auth/auth.service';
import { CampaignModel } from '@/modules/campaigns/campaign.model';
import { UserModel } from '@/modules/users/user.model';
import { adjustWallet, walletSummary } from '@/modules/wallet/wallet.service';

export const HOUSE_NAME = 'Adspherio house ads';
/** Not a real mailbox (`.invalid` never resolves): the account gets no email and no password reset. */
export const HOUSE_EMAIL = 'house-ads@adspherio.invalid';

const RUNNING: readonly CampaignStatus[] = [
  CampaignStatus.Active,
  CampaignStatus.Scheduled,
  CampaignStatus.PendingReview,
];

/** The house account, created the first time it is needed. */
export async function ensureHouseAccount(now = new Date()): Promise<Types.ObjectId> {
  const existing = await UserModel.findOne({ isHouse: true }).select('_id').lean();
  if (existing) {
    await ensureProfile(existing._id);
    return existing._id;
  }
  try {
    const user = await UserModel.create({
      email: HOUSE_EMAIL,
      emailVerifiedAt: now,
      // A random password nobody knows; login refuses the house account anyway.
      passwordHash: await hashPassword(randomBytes(32).toString('base64url')),
      role: Role.Advertiser,
      isHouse: true,
      status: AccountStatus.Active,
      name: HOUSE_NAME,
      approvedAt: now,
    });
    await ensureProfile(user._id);
    logger.info({ userId: user._id.toString() }, 'house account created');
    return user._id;
  } catch (error) {
    // Two admins opened it at the same moment: use the one that won.
    const winner = await UserModel.findOne({ isHouse: true }).select('_id').lean();
    if (winner) return winner._id;
    throw error;
  }
}

async function ensureProfile(userId: Types.ObjectId): Promise<void> {
  await AdvertiserProfileModel.updateOne(
    { userId },
    {
      $setOnInsert: {
        userId,
        businessName: 'Adspherio',
        contactPerson: 'Adspherio',
        phone: '+910000000000',
        address: {
          line1: 'Adspherio',
          city: 'Jaipur',
          stateCode: 'RJ',
          pincode: '302001',
          countryCode: 'IN',
        },
      },
    },
    { upsert: true },
  );
}

export async function isHouseAccount(userId: Types.ObjectId | string): Promise<boolean> {
  return Boolean(await UserModel.exists({ _id: userId, isHouse: true }));
}

export async function getHouseAdsInfo(): Promise<HouseAdsInfo> {
  const id = await ensureHouseAccount();
  const [wallet, total, running] = await Promise.all([
    walletSummary(id.toString()),
    CampaignModel.countDocuments({ advertiserId: id }),
    CampaignModel.countDocuments({ advertiserId: id, status: trusted({ $in: RUNNING }) }),
  ]);
  return {
    advertiserId: id.toString(),
    name: HOUSE_NAME,
    wallet,
    campaigns: { total, running },
  };
}

/** Opens the house account for the super admin: tokens of a session on it. */
export async function openHouseAds(
  admin: { userId: string; sessionId: string; isSuperAdmin: boolean },
  ctx: RequestContext,
  now = new Date(),
): Promise<SessionTokens> {
  if (!admin.isSuperAdmin) throw forbidden('Only the super admin can run house ads');
  const id = await ensureHouseAccount(now);
  const tokens = await startHouseSession(id, admin, ctx, now);
  await audit(ctx, { action: 'house.session_start', targetType: 'user', targetId: id });
  return tokens;
}

/** Adds promotional credit to the house wallet (the ledger records it as an admin adjustment). */
export async function addHouseCredit(
  input: HouseAdsCreditRequest,
  ctx: RequestContext,
  idempotencyKey?: string,
): Promise<HouseAdsInfo> {
  const id = await ensureHouseAccount();
  await adjustWallet(
    id.toString(),
    {
      kind: 'promotional',
      direction: 'credit',
      bucket: 'promo',
      amountPaise: input.amountPaise,
      reason: `House ads: ${input.reason}`,
    },
    ctx,
    ...(idempotencyKey ? [idempotencyKey] : []),
  );
  return getHouseAdsInfo();
}

/**
 * House ads need no review: every ad of the house account waiting for review (new, or an edit
 * of an approved ad) is approved at once. Other advertisers are left alone.
 */
export async function approveHouseAds(
  advertiserId: Types.ObjectId | string,
  ctx: RequestContext,
  now = new Date(),
): Promise<number> {
  if (!(await isHouseAccount(advertiserId))) return 0;
  const { REVIEW_QUEUE_MATCH, approveAd } = await import('@/modules/ads/adminAds.service');
  const waiting = await AdModel.find({
    advertiserId: new Types.ObjectId(advertiserId.toString()),
    ...REVIEW_QUEUE_MATCH,
  })
    .select('_id')
    .lean();
  const reviewer: RequestContext = {
    ...ctx,
    actorId: advertiserId.toString(),
    actorRole: Role.Admin,
  };
  let approved = 0;
  for (const ad of waiting) {
    try {
      await approveAd(
        ad._id.toString(),
        { note: 'House ad: approved automatically' },
        reviewer,
        now,
      );
      approved += 1;
    } catch (error) {
      // A video still processing, or a change meanwhile: it is approved on its next submit.
      logger.warn({ err: error, adId: ad._id.toString() }, 'house ad not approved automatically');
    }
  }
  return approved;
}
