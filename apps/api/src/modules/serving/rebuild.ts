/**
 * Rebuilds the ad server's Redis counters from MongoDB (backup and restore runbook). Use it after
 * Redis was lost or restored from an old copy: the counters then match the ledger, the campaigns'
 * billed spend and the events no billing batch has taken yet, so no budget can be spent twice.
 * The serving snapshot itself lives in memory and is rebuilt from MongoDB on its own.
 */
import { CampaignStatus, MICROS_PER_PAISE } from '@adspherio/shared';
import type { Redis } from 'ioredis';
import { trusted, type Types } from 'mongoose';

import { getRedis } from '@/lib/redis';
import { CampaignModel } from '@/modules/campaigns/campaign.model';
import { EventModel } from '@/modules/events/event.model';
import { availableOf } from '@/modules/wallet/ledger.service';
import { WalletModel } from '@/modules/wallet/wallet.model';

import { publishServingChanged } from './changes';
import { counterKeys, ensureDayCounter } from './counters';

/** Campaigns that can still spend (or might be resumed). */
const LIVE = [
  CampaignStatus.Scheduled,
  CampaignStatus.Active,
  CampaignStatus.Paused,
  CampaignStatus.PausedByAdmin,
  CampaignStatus.PausedInsufficientFunds,
  CampaignStatus.DailyBudgetReached,
];

async function unbilledBy(
  field: 'campaignId' | 'advertiserId',
  ids: Types.ObjectId[],
): Promise<Map<string, number>> {
  if (ids.length === 0) return new Map();
  const rows = await EventModel.aggregate<{ _id: Types.ObjectId; micros: number }>([
    { $match: { [field]: { $in: ids }, billable: true, billingBatchId: { $exists: false } } },
    { $group: { _id: `$${field}`, micros: { $sum: '$costMicros' } } },
  ]);
  return new Map(rows.map((row) => [row._id.toString(), row.micros]));
}

export interface RebuildResult {
  campaigns: number;
  wallets: number;
}

export async function rebuildServingCounters(
  now = new Date(),
  redis: Redis = getRedis(),
): Promise<RebuildResult> {
  const campaigns = await CampaignModel.find({ status: trusted({ $in: LIVE }) })
    .select('advertiserId spentPaise')
    .lean();
  const campaignUnbilled = await unbilledBy(
    'campaignId',
    campaigns.map((c) => c._id),
  );
  for (const campaign of campaigns) {
    const id = campaign._id.toString();
    const total = (campaign.spentPaise ?? 0) * MICROS_PER_PAISE + (campaignUnbilled.get(id) ?? 0);
    await redis.set(counterKeys.total(id), total);
    // Today's spend is summed again from the stored events.
    await redis.del(counterKeys.day(id, now));
    await ensureDayCounter(id, now, redis);
  }

  const wallets = await WalletModel.find({}).lean();
  const walletUnbilled = await unbilledBy(
    'advertiserId',
    wallets.map((w) => w.advertiserId),
  );
  for (const wallet of wallets) {
    const id = wallet.advertiserId.toString();
    const left = availableOf(wallet) * MICROS_PER_PAISE - (walletUnbilled.get(id) ?? 0);
    await redis.set(counterKeys.wallet(id), Math.max(0, left));
  }
  publishServingChanged();
  return { campaigns: campaigns.length, wallets: wallets.length };
}
