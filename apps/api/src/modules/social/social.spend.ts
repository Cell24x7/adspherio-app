/**
 * Hourly spend pull (M15, plan 17 S9, S11, SOC-04). For every launched social campaign, today's
 * and yesterday's numbers are read from the channel and stored in `socialStatsDaily` (the
 * channel's day totals replace ours). Then each campaign's day is charged from the wallet: what
 * the channel reported, in whole paise, plus the service fee, minus what is already in the
 * ledger for that day. Ledger keys are `social:<day>:<channel>:<campaign>:<IST hour>:spend|fee`,
 * so a run repeated in the same hour charges nothing twice. Afterwards: the total budget, the
 * wallet check (low wallet → paused on the channel) and the Redis wallet counter of the ad server.
 */
import {
  LedgerEntryType,
  MICROS_PER_PAISE,
  SOCIAL_CHANNELS,
  SOCIAL_CHANNEL_LABELS,
  istDayKey,
  istHour,
  paise,
  percentOf,
  type SocialChannel,
} from '@adspherio/shared';
import { trusted, type Model, type Types } from 'mongoose';

import { logger } from '@/lib/logger';
import { SYSTEM_CONTEXT } from '@/lib/requestContext';
import { audit } from '@/modules/audit/audit.service';
import { onBudgetFinished } from '@/modules/campaigns/campaign.jobs';
import { CampaignModel } from '@/modules/campaigns/campaign.model';
import { FINAL_STATUSES } from '@/modules/campaigns/campaign.status';
import { inTransaction, spendFromWallet } from '@/modules/wallet/ledger.service';
import { LedgerEntryModel } from '@/modules/wallet/ledgerEntry.model';

import { callChannel, markJobRun } from './connection.service';
import type { ChannelInsightRow } from './providers';
import { channelDailyOf, pushUpdate, type SocialCampaignDoc } from './social.push';
import { SocialStatsDailyModel } from './socialStatsDaily.model';
import { socialActive } from './social.switch';
import { chargeKeyPrefix, checkSocialWallet } from './social.wallet';

const DAY_MS = 86_400_000;

/** Fee on a spend in micros, rounded half up (BigInt: no overflow). */
export function feeMicrosOf(spendMicros: number, feeBps: number): number {
  return Number((BigInt(spendMicros) * BigInt(feeBps) + 5_000n) / 10_000n);
}

/** Paise already charged for one campaign's day, by ledger type (positive numbers). */
export async function chargedForDay(
  campaignId: Types.ObjectId,
  channel: SocialChannel,
  date: string,
): Promise<{ spendPaise: number; feePaise: number }> {
  const rows = await (LedgerEntryModel as unknown as Model<never>).aggregate<{
    _id: string;
    paise: number;
  }>([
    { $match: { idempotencyKey: { $regex: `^${chargeKeyPrefix(date, channel, campaignId)}` } } },
    { $group: { _id: '$type', paise: { $sum: '$amountPaise' } } },
  ]);
  const of = (type: string) => -(rows.find((row) => row._id === type)?.paise ?? 0);
  return {
    spendPaise: of(LedgerEntryType.ChannelSpendDebit),
    feePaise: of(LedgerEntryType.ServiceFeeDebit),
  };
}

/** Stores the channel's day totals of one campaign (replacing the older pull). */
async function storeRows(campaign: SocialCampaignDoc, rows: ChannelInsightRow[], now: Date) {
  const feeBps = campaign.social?.feeBps ?? 0;
  for (const row of rows)
    await SocialStatsDailyModel.updateOne(
      { date: row.date, campaignId: campaign._id, placement: row.placement },
      {
        $set: {
          advertiserId: campaign.advertiserId,
          channel: campaign.channel,
          impressions: row.impressions,
          clicks: row.clicks,
          spendMicros: row.spendMicros,
          feeBps,
          feeMicros: feeMicrosOf(row.spendMicros, feeBps),
          conversions: row.conversions,
          pulledAt: now,
        },
      },
      { upsert: true },
    );
}

export interface ChargeResult {
  spendPaise: number;
  feePaise: number;
  /** What the wallet actually paid (less when it ran out). */
  chargedPaise: number;
}

/**
 * Charges one campaign's day: the channel's spend (whole paise) and the fee on it, less what the
 * ledger already has. A smaller number from the channel than charged is left for reconciliation.
 */
export async function chargeCampaignDay(
  campaign: SocialCampaignDoc,
  date: string,
  now = new Date(),
): Promise<ChargeResult> {
  const channel = campaign.channel as SocialChannel;
  const feeBps = campaign.social?.feeBps ?? 0;
  const [row] = await (SocialStatsDailyModel as unknown as Model<never>).aggregate<{
    micros: number;
  }>([
    { $match: { date, campaignId: campaign._id } },
    { $group: { _id: null, micros: { $sum: '$spendMicros' } } },
  ]);
  const spendTarget = Math.floor((row?.micros ?? 0) / MICROS_PER_PAISE);
  const feeTarget = percentOf(paise(spendTarget), feeBps, 'round');
  const charged = await chargedForDay(campaign._id, channel, date);
  const spendDelta = spendTarget - charged.spendPaise;
  const feeDelta = feeTarget - charged.feePaise;
  const none = { spendPaise: 0, feePaise: 0, chargedPaise: 0 };
  if (spendDelta <= 0 && feeDelta <= 0) return none;

  const hour = `${istDayKey(now)}T${String(istHour(now)).padStart(2, '0')}`;
  const key = `${chargeKeyPrefix(date, channel, campaign._id)}${hour}`;
  const label = SOCIAL_CHANNEL_LABELS[channel];
  const reference = { type: 'social_spend' as const, id: campaign._id };
  let result = none;
  let posted = false;
  await inTransaction(async (session) => {
    const spend =
      spendDelta > 0
        ? await spendFromWallet(
            campaign.advertiserId,
            {
              amountPaise: spendDelta,
              idempotencyKey: `${key}:spend`,
              description: `${label} ad spend: ${campaign.name} (${date})`,
              reference,
              type: LedgerEntryType.ChannelSpendDebit,
            },
            { session },
          )
        : null;
    const fee =
      feeDelta > 0
        ? await spendFromWallet(
            campaign.advertiserId,
            {
              amountPaise: feeDelta,
              idempotencyKey: `${key}:fee`,
              description: `Service fee on ${label} spend: ${campaign.name} (${date})`,
              reference,
              type: LedgerEntryType.ServiceFeeDebit,
            },
            { session },
          )
        : null;
    posted = Boolean(spend?.posted || fee?.posted);
    result = {
      spendPaise: spend?.chargedPaise ?? 0,
      feePaise: fee?.chargedPaise ?? 0,
      chargedPaise: (spend?.chargedPaise ?? 0) + (fee?.chargedPaise ?? 0),
    };
    if (posted && result.chargedPaise > 0)
      await CampaignModel.updateOne(
        { _id: campaign._id },
        { $inc: { spentPaise: result.chargedPaise } },
        { session },
      );
  });
  if (!posted) return none;
  await audit(SYSTEM_CONTEXT, {
    action: 'social.spend_charge',
    targetType: 'campaign',
    targetId: campaign._id,
    after: {
      date,
      channel,
      spendPaise: result.spendPaise,
      feePaise: result.feePaise,
      wantedPaise: Math.max(0, spendDelta) + Math.max(0, feeDelta),
      feeBps,
    },
  });
  return result;
}

/**
 * Total budget (S9): used up → completed (and stopped on the channel); otherwise the channel's
 * daily budget never lets the rest of the total be passed today.
 */
async function enforceTotal(campaignId: Types.ObjectId, date: string, now: Date) {
  const campaign = await CampaignModel.findById(campaignId).lean<SocialCampaignDoc>();
  if (!campaign?.totalBudgetPaise || FINAL_STATUSES.includes(campaign.status)) return;
  if (campaign.spentPaise >= campaign.totalBudgetPaise) {
    await onBudgetFinished(campaign._id.toString(), now);
    return;
  }
  if (date !== istDayKey(now) || !campaign.dailyBudgetPaise) return;
  const charged = await chargedForDay(campaign._id, campaign.channel as SocialChannel, date);
  const leftToday =
    campaign.totalBudgetPaise - campaign.spentPaise + charged.spendPaise + charged.feePaise;
  if (leftToday >= campaign.dailyBudgetPaise) return;
  const capped = channelDailyOf(
    { ...campaign, dailyBudgetPaise: leftToday },
    campaign.social?.feeBps ?? 0,
  );
  if (capped === campaign.social?.channelDailyBudgetPaise) return;
  try {
    await pushUpdate(campaign, SYSTEM_CONTEXT, now, capped);
  } catch (error) {
    logger.warn(
      { campaignId: campaign._id.toString(), err: error },
      'social total cap push failed',
    );
  }
}

export interface SpendPullResult {
  campaigns: number;
  chargedPaise: number;
  paused: number;
  errors: number;
}

/** One hourly run (the `social.spend` job). Does nothing while switched off. */
export async function pullSocialSpend(now = new Date()): Promise<SpendPullResult> {
  const result: SpendPullResult = { campaigns: 0, chargedPaise: 0, paused: 0, errors: 0 };
  if (!(await socialActive())) return result;
  const days = [istDayKey(new Date(now.getTime() - DAY_MS)), istDayKey(now)];
  const rows = await CampaignModel.find({
    channel: trusted({ $in: SOCIAL_CHANNELS }),
    'social.externalIds.campaignId': trusted({ $exists: true }),
    $or: [
      { status: trusted({ $nin: FINAL_STATUSES }) },
      // Spend can still come in for a day or two after the end.
      { updatedAt: trusted({ $gte: new Date(now.getTime() - 2 * DAY_MS) }) },
    ],
  }).lean<SocialCampaignDoc[]>();

  const groups = new Map<string, SocialCampaignDoc[]>();
  for (const row of rows) {
    const key = `${row.channel}:${row.social!.externalIds!.accountId!}`;
    groups.set(key, [...(groups.get(key) ?? []), row]);
  }
  const advertisers = new Set<string>();
  const pulled = new Set<SocialChannel>();
  for (const [key, campaigns] of groups) {
    const [channel, account] = key.split(/:(.*)/s) as [SocialChannel, string];
    for (const date of days) {
      let insights: ChannelInsightRow[];
      try {
        insights = await callChannel(channel, 'readInsights', (provider, call) =>
          provider.readInsights(call, account, {
            campaignIds: campaigns.map((campaign) => campaign.social!.externalIds!.campaignId!),
            date,
          }),
        );
      } catch (error) {
        result.errors += 1;
        logger.warn({ channel, date, err: error }, 'social spend pull failed');
        continue;
      }
      pulled.add(channel);
      for (const campaign of campaigns) {
        const mine = insights.filter(
          (row) => row.campaignId === campaign.social!.externalIds!.campaignId,
        );
        try {
          await storeRows(campaign, mine, now);
          const charged = await chargeCampaignDay(campaign, date, now);
          result.chargedPaise += charged.chargedPaise;
          if (charged.chargedPaise > 0) await enforceTotal(campaign._id, date, now);
          advertisers.add(campaign.advertiserId.toString());
        } catch (error) {
          result.errors += 1;
          logger.error(
            { campaignId: campaign._id.toString(), date, err: error },
            'social spend charge failed',
          );
        }
      }
    }
    result.campaigns += campaigns.length;
  }
  for (const advertiserId of advertisers)
    result.paused += await afterSocialSpend(advertiserId, now);
  for (const channel of pulled) await markJobRun(channel, 'lastSpendPullAt', now);
  return result;
}

/**
 * After charging an advertiser: pause social campaigns the wallet no longer carries, then the
 * usual wallet follow-up (ad server wallet counter, empty-wallet pause, low-balance alert).
 */
export async function afterSocialSpend(advertiserId: string, now = new Date()): Promise<number> {
  let paused = 0;
  try {
    paused = await checkSocialWallet(advertiserId, now);
  } catch (error) {
    logger.error({ advertiserId, err: error }, 'social wallet check failed');
  }
  try {
    const { afterSpend } = await import('@/modules/events/spend.service');
    await afterSpend(advertiserId, now);
  } catch (error) {
    logger.error({ advertiserId, err: error }, 'after-spend checks failed (social)');
  }
  return paused;
}
