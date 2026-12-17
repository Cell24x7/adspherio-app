/**
 * Billing batches (TRK-03, plan 07 G11) and the wallet rules after them (WAL-05, G12).
 * Every minute:
 * 1. claim billed events without a batch (up to a cutoff) with a new batch id
 * 2. per campaign: sum the micros, add the carried remainder, debit whole paise from the wallet
 *    (idempotency key `spend:<batch>:<campaign>`), keep the new remainder
 * 3. add gross revenue and the publisher's share to `publisherEarnings` per site per IST day
 * 2 and 3 run in one transaction with the batch being marked done, so a batch run twice changes
 * nothing. Afterwards: reset the Redis wallet counters, pause the campaigns of empty wallets and
 * send low-balance alerts.
 */
import {
  CampaignStatus,
  MICROS_PER_PAISE,
  SOCIAL_CHANNELS,
  formatINR,
  istDayKey,
  istMonthKey,
  micros,
  paise,
  splitRevenue,
} from '@adspherio/shared';
import type { ClientSession } from 'mongoose';
import { Types, trusted } from 'mongoose';

import { env } from '@/config/env';
import { logger } from '@/lib/logger';
import { SYSTEM_CONTEXT } from '@/lib/requestContext';
import { PublisherProfileModel } from '@/modules/accounts/publisherProfile.model';
import { CampaignModel } from '@/modules/campaigns/campaign.model';
import { moveCampaign } from '@/modules/campaigns/campaign.service';
import { runningStatusFor } from '@/modules/campaigns/campaign.status';
import { PublisherEarningModel } from '@/modules/earnings/publisherEarning.model';
import { notify } from '@/modules/notifications/notification.service';
import { publishServingChanged } from '@/modules/serving/changes';
import { counterKeys, resetWalletCounter } from '@/modules/serving/counters';
import { getSettings } from '@/modules/settings/settings.service';
import { availableOf, inTransaction, spendFromWallet } from '@/modules/wallet/ledger.service';
import { WalletModel } from '@/modules/wallet/wallet.model';
import { getRedis } from '@/lib/redis';

import { EventModel } from './event.model';
import { SpendBatchModel } from './spendBatch.model';

/** Events newer than this are left for the next batch (they may still be arriving). */
const SETTLE_MS = 5_000;

interface CampaignSum {
  _id: Types.ObjectId;
  advertiserId: Types.ObjectId;
  micros: number;
  events: number;
}

interface SiteDaySum {
  _id: {
    campaignId: Types.ObjectId;
    siteId: Types.ObjectId;
    publisherId: Types.ObjectId;
    day: string;
  };
  micros: number;
}

export interface SpendBatchResult {
  batchId: string | null;
  events: number;
  chargedPaise: number;
  campaigns: number;
}

/** Claims unbilled events up to `cutoff` for a new batch. Returns the id, or null when none. */
async function claim(cutoff: Date): Promise<{ batchId: string; events: number } | null> {
  const pending = await SpendBatchModel.findOne({ status: 'claimed' })
    .sort({ createdAt: 1 })
    .lean();
  if (pending) {
    // An earlier run claimed events but did not finish: finish that batch first.
    return { batchId: pending._id, events: pending.events };
  }
  const batchId = new Types.ObjectId().toHexString();
  await SpendBatchModel.create({ _id: batchId, status: 'claimed', cutoff });
  const claimed = await EventModel.updateMany(
    {
      billable: true,
      billingBatchId: trusted({ $exists: false }),
      at: trusted({ $lte: cutoff }),
    },
    { $set: { billingBatchId: batchId } },
  );
  if (claimed.modifiedCount === 0) {
    await SpendBatchModel.deleteOne({ _id: batchId });
    return null;
  }
  await SpendBatchModel.updateOne({ _id: batchId }, { $set: { events: claimed.modifiedCount } });
  return { batchId, events: claimed.modifiedCount };
}

async function commissionFor(
  publisherIds: Types.ObjectId[],
  defaultBps: number,
): Promise<Map<string, number>> {
  const profiles = await PublisherProfileModel.find({
    userId: trusted({ $in: publisherIds }),
    commissionBpsOverride: trusted({ $exists: true }),
  })
    .select('userId commissionBpsOverride')
    .lean();
  const map = new Map(publisherIds.map((id) => [id.toString(), defaultBps]));
  for (const profile of profiles)
    if (typeof profile.commissionBpsOverride === 'number')
      map.set(profile.userId.toString(), profile.commissionBpsOverride);
  return map;
}

/** Debits, carries and earnings of one claimed batch, in one transaction. */
async function settle(
  batchId: string,
  now: Date,
): Promise<{ chargedPaise: number; advertisers: string[] }> {
  const business = await getSettings('business');
  const campaigns = await EventModel.aggregate<CampaignSum>([
    { $match: { billingBatchId: batchId, billable: true } },
    {
      $group: {
        _id: '$campaignId',
        advertiserId: { $first: '$advertiserId' },
        micros: { $sum: '$costMicros' },
        events: { $sum: 1 },
      },
    },
  ]);
  const siteDays = await EventModel.aggregate<SiteDaySum>([
    { $match: { billingBatchId: batchId, billable: true } },
    {
      $group: {
        _id: {
          campaignId: '$campaignId',
          siteId: '$siteId',
          publisherId: '$publisherId',
          day: { $dateToString: { date: '$at', format: '%Y-%m-%d', timezone: 'Asia/Kolkata' } },
        },
        micros: { $sum: '$costMicros' },
      },
    },
  ]);
  const commission = await commissionFor(
    [...new Set(siteDays.map((row) => row._id.publisherId.toString()))].map(
      (id) => new Types.ObjectId(id),
    ),
    business.commissionBps,
  );

  let chargedPaise = 0;
  await inTransaction(async (session: ClientSession) => {
    const batch = await SpendBatchModel.findById(batchId).session(session);
    if (!batch || batch.status === 'done') return;
    chargedPaise = 0;
    let eventMicros = 0;
    let shortfallMicros = 0;
    // Part of each campaign's wanted spend that the wallet could pay (normally 1).
    const paidShare = new Map<string, number>();
    for (const row of campaigns) {
      const campaign = await CampaignModel.findById(row._id)
        .select('spendCarryMicros name')
        .session(session)
        .lean();
      const carry = campaign?.spendCarryMicros ?? 0;
      const totalMicros = row.micros + carry;
      const wantPaise = Math.floor(totalMicros / MICROS_PER_PAISE);
      let paid = 0;
      if (wantPaise > 0) {
        const result = await spendFromWallet(
          row.advertiserId,
          {
            amountPaise: wantPaise,
            idempotencyKey: `spend:${batchId}:${row._id.toString()}`,
            description: `Ad spend: ${campaign?.name ?? 'campaign'}`,
            reference: { type: 'spend_batch', id: new Types.ObjectId(batchId) },
          },
          { session },
        );
        paid = result.chargedPaise;
      }
      chargedPaise += paid;
      eventMicros += row.micros;
      // What the wallet could not pay is not carried: it was over-delivery.
      const newCarry = paid === wantPaise ? totalMicros - wantPaise * MICROS_PER_PAISE : 0;
      shortfallMicros += totalMicros - paid * MICROS_PER_PAISE - newCarry;
      paidShare.set(
        row._id.toString(),
        totalMicros > 0 ? Math.min(1, (paid * MICROS_PER_PAISE + newCarry) / totalMicros) : 1,
      );
      await CampaignModel.updateOne(
        { _id: row._id },
        { $inc: { spentPaise: paid }, $set: { spendCarryMicros: newCarry } },
        { session },
      );
    }

    // Publisher earnings per site per IST day.
    const perSiteDay = new Map<
      string,
      { siteId: Types.ObjectId; publisherId: Types.ObjectId; day: string; micros: number }
    >();
    for (const row of siteDays) {
      const share = paidShare.get(row._id.campaignId.toString()) ?? 1;
      const micros = Math.floor(row.micros * share);
      const key = `${row._id.siteId.toString()}:${row._id.day}`;
      const entry = perSiteDay.get(key) ?? {
        siteId: row._id.siteId,
        publisherId: row._id.publisherId,
        day: row._id.day,
        micros: 0,
      };
      entry.micros += micros;
      perSiteDay.set(key, entry);
    }
    for (const entry of perSiteDay.values()) {
      if (entry.micros <= 0) continue;
      const bps = commission.get(entry.publisherId.toString()) ?? business.commissionBps;
      const { publisherMicros } = splitRevenue(micros(entry.micros), bps);
      await PublisherEarningModel.updateOne(
        { siteId: entry.siteId, date: entry.day },
        {
          $inc: { grossRevenueMicros: entry.micros, estimatedEarningMicros: publisherMicros },
          $setOnInsert: {
            publisherId: entry.publisherId,
            month: entry.day.slice(0, 7),
            commissionBps: bps,
            stage: 'estimated',
          },
        },
        { upsert: true, session },
      );
    }

    batch.set({
      status: 'done',
      doneAt: now,
      chargedPaise,
      campaigns: campaigns.length,
      eventMicros,
      shortfallMicros,
    });
    await batch.save({ session });
  });
  return {
    chargedPaise,
    advertisers: [...new Set(campaigns.map((row) => row.advertiserId.toString()))],
  };
}

/** Billed micros of an advertiser that no batch has taken yet. */
async function unbilledMicros(advertiserId: string): Promise<number> {
  const [row] = await EventModel.aggregate<{ micros: number }>([
    {
      $match: {
        advertiserId: new Types.ObjectId(advertiserId),
        billable: true,
        billingBatchId: { $exists: false },
      },
    },
    { $group: { _id: null, micros: { $sum: '$costMicros' } } },
  ]);
  return row?.micros ?? 0;
}

/**
 * WAL-05 after a batch: reset the Redis wallet value, pause the campaigns of an empty wallet,
 * and send the low-balance alert once (reset when the balance goes back above the level).
 */
export async function afterSpend(advertiserId: string, now = new Date()): Promise<void> {
  const wallet = await WalletModel.findOne({
    advertiserId: new Types.ObjectId(advertiserId),
  }).lean();
  if (!wallet) return;
  const available = availableOf(wallet);
  await resetWalletCounter(advertiserId, available, await unbilledMicros(advertiserId));

  if (available <= 0) {
    const running = await CampaignModel.find({
      advertiserId: wallet.advertiserId,
      status: CampaignStatus.Active,
    })
      .select('_id status')
      .lean();
    let paused = 0;
    for (const campaign of running) {
      if (
        await moveCampaign(campaign, CampaignStatus.PausedInsufficientFunds, SYSTEM_CONTEXT, {
          now,
          reason: 'wallet_empty',
        })
      )
        paused += 1;
    }
    if (paused > 0) {
      publishServingChanged();
      await notify(wallet.advertiserId, 'money.wallet_empty', { pausedCount: paused });
    }
  }

  const level = wallet.lowBalanceAlertPaise;
  if (typeof level === 'number' && level > 0) {
    if (available < level && !wallet.lowBalanceNotifiedAt) {
      await WalletModel.updateOne({ _id: wallet._id }, { $set: { lowBalanceNotifiedAt: now } });
      await notify(wallet.advertiserId, 'money.low_balance', {
        balance: formatINR(paise(Math.max(0, available))),
        threshold: formatINR(paise(level)),
      });
    } else if (available >= level && wallet.lowBalanceNotifiedAt) {
      await WalletModel.updateOne({ _id: wallet._id }, { $unset: { lowBalanceNotifiedAt: 1 } });
    }
  }
}

/**
 * WAL-05: after money comes in (top-up captured, admin credit, reversal), campaigns paused for an
 * empty wallet run again (`active`, `scheduled` or `completed` by their dates).
 */
export async function resumeAfterTopup(advertiserId: string, now = new Date()): Promise<number> {
  const id = new Types.ObjectId(advertiserId);
  const wallet = await WalletModel.findOne({ advertiserId: id }).lean();
  // The Redis value is loaded again from MongoDB at the next ad request.
  await getRedis()
    .del(counterKeys.wallet(advertiserId))
    .catch(() => 0);
  if (!wallet || availableOf(wallet) <= 0) return 0;
  const paused = await CampaignModel.find({
    advertiserId: id,
    status: CampaignStatus.PausedInsufficientFunds,
    // Social campaigns need their whole daily budget covered (plan 17 S9): resumed below.
    channel: trusted({ $nin: SOCIAL_CHANNELS }),
  })
    .select('_id status schedule')
    .lean();
  let resumed = 0;
  for (const campaign of paused) {
    if (
      await moveCampaign(campaign, runningStatusFor(campaign.schedule, now), SYSTEM_CONTEXT, {
        now,
        reason: 'wallet_topped_up',
      })
    )
      resumed += 1;
  }
  if (resumed > 0) publishServingChanged();
  return resumed;
}

/**
 * Any balance change outside billing (top-up captured, admin credit or debit, reversal credit):
 * resume campaigns paused for an empty wallet, then run the usual wallet checks. Never throws.
 */
export async function onWalletChanged(advertiserId: string, now = new Date()): Promise<void> {
  try {
    await resumeAfterTopup(advertiserId, now);
    // Plan 17 S9 and security fixes M5: social campaigns follow every balance change, both ways
    // (a refund hold or an admin debit can leave too little for today's reservations).
    const { checkSocialWallet, resumeSocialAfterTopup } =
      await import('@/modules/social/social.wallet');
    if (env.SOCIAL_ADS_ENABLED) await resumeSocialAfterTopup(advertiserId, now);
    await checkSocialWallet(advertiserId, now);
    await afterSpend(advertiserId, now);
  } catch (error) {
    logger.error({ err: error, advertiserId }, 'wallet change follow-up failed');
  }
}

/** One billing run (the `billing.spend` job, every minute). */
export async function runSpendBatch(now = new Date()): Promise<SpendBatchResult> {
  const claimed = await claim(new Date(now.getTime() - SETTLE_MS));
  if (!claimed) return { batchId: null, events: 0, chargedPaise: 0, campaigns: 0 };
  const { chargedPaise, advertisers } = await settle(claimed.batchId, now);
  for (const advertiserId of advertisers) {
    try {
      await afterSpend(advertiserId, now);
    } catch (error) {
      logger.error({ err: error, advertiserId }, 'after-spend checks failed');
    }
  }
  const batch = await SpendBatchModel.findById(claimed.batchId).lean();
  logger.info(
    {
      batchId: claimed.batchId,
      events: claimed.events,
      chargedPaise,
      day: istDayKey(now),
      month: istMonthKey(now),
    },
    'spend batch done',
  );
  return {
    batchId: claimed.batchId,
    events: claimed.events,
    chargedPaise,
    campaigns: batch?.campaigns ?? 0,
  };
}
