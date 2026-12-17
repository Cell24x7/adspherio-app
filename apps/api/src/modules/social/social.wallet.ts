/**
 * One wallet for all channels (M15, plan 17 S9, SOC-04). Adspherio pays Meta and Google first,
 * so a running social campaign reserves what is left of its daily budget for today (the budget
 * includes the service fee): it may only run while the wallet covers every reservation.
 *
 * - launching or resuming needs: available − other reservations ≥ this campaign's reservation
 * - after each hourly spend pull: available < all reservations → every running social campaign of
 *   the advertiser is paused on the channel (`paused_insufficient_funds`)
 * - after a top-up: paused social campaigns run again, oldest first, while the wallet covers them
 * - after any other balance change (refund hold, admin debit): the same check as after spend
 *
 * Only paid credit counts (security fixes L6): promotional credit is for Adspherio campaigns.
 */
import {
  CampaignStatus,
  ChannelCampaignStatus,
  SOCIAL_CHANNEL_LABELS,
  SOCIAL_CHANNELS,
  istDayKey,
  type SocialChannel,
} from '@adspherio/shared';
import { Types, trusted, type Model } from 'mongoose';

import { SYSTEM_CONTEXT } from '@/lib/requestContext';
import { CampaignModel, type Campaign } from '@/modules/campaigns/campaign.model';
import { moveCampaign } from '@/modules/campaigns/campaign.service';
import { runningStatusFor } from '@/modules/campaigns/campaign.status';
import { notify } from '@/modules/notifications/notification.service';
import { LedgerEntryModel } from '@/modules/wallet/ledgerEntry.model';
import { WalletModel } from '@/modules/wallet/wallet.model';

import { socialActive } from './social.switch';

const oid = (id: string | Types.ObjectId) => new Types.ObjectId(id.toString());

/** Ledger key prefix of one day's social charges (spend and fee), optionally of one campaign. */
export const chargeKeyPrefix = (
  date: string,
  channel?: SocialChannel,
  campaignId?: Types.ObjectId | string,
) =>
  `social:${date}:${channel ? `${channel}:` : ''}${channel && campaignId ? `${campaignId.toString()}:` : ''}`;

/** Paise charged today (spend + fee) per campaign, from the ledger. */
export async function chargedToday(
  advertiserId: Types.ObjectId | string,
  campaignIds: Types.ObjectId[],
  now: Date,
): Promise<Map<string, number>> {
  if (campaignIds.length === 0) return new Map();
  const rows = await (LedgerEntryModel as unknown as Model<never>).aggregate<{
    _id: Types.ObjectId;
    paise: number;
  }>([
    {
      $match: {
        advertiserId: oid(advertiserId),
        'reference.type': 'social_spend',
        'reference.id': { $in: campaignIds },
        idempotencyKey: { $regex: `^${chargeKeyPrefix(istDayKey(now))}` },
      },
    },
    { $group: { _id: '$reference.id', paise: { $sum: '$amountPaise' } } },
  ]);
  return new Map(rows.map((row) => [row._id.toString(), -row.paise]));
}

type Reservable = Pick<Campaign, '_id' | 'dailyBudgetPaise'>;

const remainingOf = (campaign: Reservable, charged: Map<string, number>) =>
  Math.max(0, (campaign.dailyBudgetPaise ?? 0) - (charged.get(campaign._id.toString()) ?? 0));

async function runningSocial(advertiserId: Types.ObjectId | string) {
  return CampaignModel.find({
    advertiserId: oid(advertiserId),
    channel: trusted({ $in: SOCIAL_CHANNELS }),
    status: CampaignStatus.Active,
  })
    .select('_id status name channel dailyBudgetPaise schedule advertiserId')
    .lean();
}

/**
 * What social spend may use: paid credit that is not held. Promotional credit never pays for
 * Instagram, Facebook or Google (plan 17 security fixes L6): Adspherio pays the channels in cash.
 */
async function availableFor(advertiserId: Types.ObjectId | string): Promise<number> {
  const wallet = await WalletModel.findOne({ advertiserId: oid(advertiserId) }).lean();
  return wallet ? Math.max(0, wallet.paidPaise - wallet.heldPaise) : 0;
}

/**
 * Paid credit that must stay in the wallet for social campaigns, so a refund cannot take it
 * (security fixes M5): today's reservations plus what the channels may have spent and we have
 * not pulled yet, estimated as one daily budget of every campaign running on its channel.
 */
export async function socialRefundReservePaise(
  advertiserId: Types.ObjectId | string,
  now = new Date(),
): Promise<number> {
  const [reserved, exposed] = await Promise.all([
    socialReservedPaise(advertiserId, now),
    CampaignModel.find({
      advertiserId: oid(advertiserId),
      channel: trusted({ $in: SOCIAL_CHANNELS }),
      'social.externalIds.campaignId': trusted({ $exists: true }),
      'social.channelStatus': ChannelCampaignStatus.Active,
    })
      .select('dailyBudgetPaise')
      .lean(),
  ]);
  return reserved + exposed.reduce((sum, campaign) => sum + (campaign.dailyBudgetPaise ?? 0), 0);
}

/** Today's reservations of the advertiser's running social campaigns (one may be left out). */
export async function socialReservedPaise(
  advertiserId: Types.ObjectId | string,
  now = new Date(),
  except?: Types.ObjectId,
): Promise<number> {
  const running = (await runningSocial(advertiserId)).filter(
    (campaign) => !except || !campaign._id.equals(except),
  );
  const charged = await chargedToday(
    advertiserId,
    running.map((campaign) => campaign._id),
    now,
  );
  return running.reduce((sum, campaign) => sum + remainingOf(campaign, charged), 0);
}

/** Can the wallet carry this campaign's reservation on top of the others? */
export async function walletCovers(
  campaign: Reservable & Pick<Campaign, 'advertiserId'>,
  now = new Date(),
): Promise<boolean> {
  const [available, others, charged] = await Promise.all([
    availableFor(campaign.advertiserId),
    socialReservedPaise(campaign.advertiserId, now, campaign._id),
    chargedToday(campaign.advertiserId, [campaign._id], now),
  ]);
  return available - others >= remainingOf(campaign, charged) && available > 0;
}

const notifyWalletPause = (campaign: {
  _id: Types.ObjectId;
  name: string;
  channel: string;
  advertiserId: Types.ObjectId;
}) =>
  notify(campaign.advertiserId, 'campaigns.social_paused', {
    campaignName: campaign.name,
    campaignId: campaign._id.toString(),
    channel: SOCIAL_CHANNEL_LABELS[campaign.channel as SocialChannel],
    why: 'wallet',
  });

/** Moves a running social campaign to "paused for low balance" (the push follows the move). */
export async function pauseForFunds(
  campaign: Pick<Campaign, '_id' | 'status' | 'name' | 'channel' | 'advertiserId'>,
  now = new Date(),
): Promise<boolean> {
  const moved = await moveCampaign(
    campaign,
    CampaignStatus.PausedInsufficientFunds,
    SYSTEM_CONTEXT,
    {
      now,
      reason: 'wallet_low',
    },
  );
  if (moved) await notifyWalletPause(campaign);
  return moved;
}

/** After spend is charged: pause every running social campaign when the wallet cannot carry them. */
export async function checkSocialWallet(
  advertiserId: Types.ObjectId | string,
  now = new Date(),
): Promise<number> {
  const running = await runningSocial(advertiserId);
  if (running.length === 0) return 0;
  const [available, charged] = await Promise.all([
    availableFor(advertiserId),
    chargedToday(
      advertiserId,
      running.map((campaign) => campaign._id),
      now,
    ),
  ]);
  const needed = running.reduce((sum, campaign) => sum + remainingOf(campaign, charged), 0);
  if (available >= needed && available > 0) return 0;
  let paused = 0;
  for (const campaign of running) if (await pauseForFunds(campaign, now)) paused += 1;
  return paused;
}

/** After a top-up (WAL-05): social campaigns paused for funds run again while the wallet covers them. */
export async function resumeSocialAfterTopup(
  advertiserId: string,
  now = new Date(),
): Promise<number> {
  if (!(await socialActive())) return 0;
  const paused = await CampaignModel.find({
    advertiserId: oid(advertiserId),
    channel: trusted({ $in: SOCIAL_CHANNELS }),
    status: CampaignStatus.PausedInsufficientFunds,
  })
    .sort({ createdAt: 1 })
    .select('_id status dailyBudgetPaise schedule')
    .lean();
  if (paused.length === 0) return 0;
  const available = await availableFor(advertiserId);
  let reserved = await socialReservedPaise(advertiserId, now);
  const charged = await chargedToday(
    advertiserId,
    paused.map((campaign) => campaign._id),
    now,
  );
  let resumed = 0;
  for (const campaign of paused) {
    const need = remainingOf(campaign, charged);
    if (available - reserved < need || available <= 0) continue;
    if (
      await moveCampaign(campaign, runningStatusFor(campaign.schedule, now), SYSTEM_CONTEXT, {
        now,
        reason: 'wallet_topped_up',
      })
    ) {
      reserved += need;
      resumed += 1;
    }
  }
  return resumed;
}
