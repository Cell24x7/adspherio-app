/**
 * Hourly spend pull (M15, plan 17 S9, S11, SOC-04; security fixes H2, M1, M3, M4, L6).
 *
 * For every launched social campaign whose spend is not settled, every IST day since its last
 * fully charged day (`social.chargedThrough`, at most 35 days back) is read from the channel and
 * stored in `socialStatsDaily` (the channel's day totals replace ours). This runs with either
 * switch off too: money already spent on the channel is always charged.
 *
 * Each campaign's day is then charged from the wallet's paid credit (never promotional credit,
 * L6): what the channel reported, in whole paise, plus the service fee, minus what the ledger
 * already has. It is worked out inside the ledger transaction, so two pulls at the same time
 * cannot both charge the same difference (M1). Ledger keys are
 * `social:<day>:<channel>:<campaign>:<IST hour>:spend|fee`, so a run repeated in the same hour
 * charges nothing twice.
 *
 * - The channel's numbers are checked first (M3): whole, non-negative and in INR, else nothing of
 *   that campaign's day is stored or charged and the admins are told.
 * - A day above 2× the channel daily budget, or past the campaign's total budget, is charged up to
 *   that limit; the rest is held for an admin's review (`socialChargeHolds`, M3, L6).
 * - A final number below what was charged gives the difference back (`…:correction`, M4).
 *
 * Afterwards: the total budget, the wallet check (low wallet → paused on the channel) and the
 * Redis wallet counter of the ad server.
 */
import {
  CampaignStatus,
  LedgerEntryType,
  MICROS_PER_PAISE,
  SOCIAL_CHANNELS,
  SOCIAL_CHANNEL_LABELS,
  formatINR,
  istDayKey,
  istHour,
  paise,
  percentOf,
  type SocialChannel,
  type SocialHoldReason,
} from '@adspherio/shared';
import { trusted, type ClientSession, type Model, type Types } from 'mongoose';

import { logger } from '@/lib/logger';
import { SYSTEM_CONTEXT } from '@/lib/requestContext';
import { audit } from '@/modules/audit/audit.service';
import { onBudgetFinished } from '@/modules/campaigns/campaign.jobs';
import { CampaignModel } from '@/modules/campaigns/campaign.model';
import { FINAL_STATUSES } from '@/modules/campaigns/campaign.status';
import { notifyAdmins } from '@/modules/notifications/notification.service';
import { inTransaction, postLedgerEntries, spendFromWallet } from '@/modules/wallet/ledger.service';
import { LedgerEntryModel } from '@/modules/wallet/ledgerEntry.model';

import { alertAdmins, callChannel, markJobRun } from './connection.service';
import { channelInsightRowSchema, type ChannelInsightRow } from './providers';
import { channelDailyOf, pushUpdate, type SocialCampaignDoc } from './social.push';
import { SocialChargeHoldModel } from './socialChargeHold.model';
import { SocialStatsDailyModel } from './socialStatsDaily.model';
import { chargeKeyPrefix, checkSocialWallet } from './social.wallet';

const DAY_MS = 86_400_000;
/** The most days one pull reads back (Meta and Google keep day numbers longer than that). */
export const MAX_PULL_DAYS = 35;
/** A day is final (and `chargedThrough` may pass it) once it is this many days old. */
const FINAL_AFTER_DAYS = 2;
/** More than this many times the channel daily budget in a day is held for review (M3). */
const DAILY_CAP_FACTOR = 2;

/** The IST day `days` after (or before) `day`. */
export function shiftDay(day: string, days: number): string {
  return istDayKey(new Date(Date.parse(`${day}T12:00:00+05:30`) + days * DAY_MS));
}

/** Fee on a spend in micros, rounded half up (BigInt: no overflow). */
export function feeMicrosOf(spendMicros: number, feeBps: number): number {
  return Number((BigInt(spendMicros) * BigInt(feeBps) + 5_000n) / 10_000n);
}

/**
 * Paise already charged for one campaign's day (positive numbers), net of corrections. Pass the
 * ledger transaction's session to read inside it.
 */
export async function chargedForDay(
  campaignId: Types.ObjectId,
  channel: SocialChannel,
  date: string,
  session?: ClientSession,
): Promise<{ spendPaise: number; feePaise: number }> {
  const aggregate = (LedgerEntryModel as unknown as Model<never>).aggregate<{
    _id: string;
    paise: number;
  }>([
    { $match: { idempotencyKey: { $regex: `^${chargeKeyPrefix(date, channel, campaignId)}` } } },
    { $group: { _id: '$type', paise: { $sum: '$amountPaise' } } },
  ]);
  const rows = await (session ? aggregate.session(session) : aggregate);
  const sum = (type: string) => rows.find((row) => row._id === type)?.paise ?? 0;
  return {
    spendPaise: -(
      sum(LedgerEntryType.ChannelSpendDebit) + sum(LedgerEntryType.ChannelSpendCorrection)
    ),
    feePaise: -(sum(LedgerEntryType.ServiceFeeDebit) + sum(LedgerEntryType.ServiceFeeCorrection)),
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

/**
 * The channel's rows of one campaign and day, checked (M3). Returns why they are refused, or
 * null when they can be used.
 */
function refuseRows(rows: ChannelInsightRow[], date: string): string | null {
  for (const row of rows) {
    const parsed = channelInsightRowSchema.safeParse(row);
    if (!parsed.success) return 'a spend or count that is negative or not a whole number';
    if (row.date !== date) return 'numbers for another day';
    if (row.currency !== 'INR')
      return `an account currency of ${row.currency ?? 'unknown'} instead of INR`;
  }
  return null;
}

export interface ChargeResult {
  spendPaise: number;
  feePaise: number;
  /** What the wallet actually paid (less when it ran out). */
  chargedPaise: number;
  /** Given back because the channel's final number fell (M4). */
  correctedPaise: number;
  /** Spend + fee held for an admin's review (M3, L6). */
  heldPaise: number;
}

const NONE: ChargeResult = {
  spendPaise: 0,
  feePaise: 0,
  chargedPaise: 0,
  correctedPaise: 0,
  heldPaise: 0,
};

/** The most spend whose spend + fee fits in `room` paise. */
function spendFitting(room: number, feeBps: number): number {
  if (room <= 0) return 0;
  let spend = Number((BigInt(room) * 10_000n) / BigInt(10_000 + feeBps));
  while (spend > 0 && spend + percentOf(paise(spend), feeBps, 'round') > room) spend -= 1;
  return spend;
}

const HOLD_TEXT: Record<SocialHoldReason, string> = {
  over_daily_cap: `the channel reported more than ${String(DAILY_CAP_FACTOR)}× the daily budget`,
  over_total_budget: "it would pass the campaign's total budget",
};

/**
 * Charges (or corrects) one campaign's day. Everything is read and written in one ledger
 * transaction (M1): a pull running at the same moment waits for it or is retried with the new
 * numbers, so the day is never charged twice.
 */
export async function chargeCampaignDay(
  campaign: SocialCampaignDoc,
  date: string,
  now = new Date(),
): Promise<ChargeResult> {
  const channel = campaign.channel as SocialChannel;
  const feeBps = campaign.social?.feeBps ?? 0;
  const hour = `${istDayKey(now)}T${String(istHour(now)).padStart(2, '0')}`;
  const key = `${chargeKeyPrefix(date, channel, campaign._id)}${hour}`;
  const label = SOCIAL_CHANNEL_LABELS[channel];
  const reference = { type: 'social_spend' as const, id: campaign._id };
  let result = NONE;
  let posted = false;
  let held: { reason: SocialHoldReason; heldPaise: number; notify: boolean } | null = null;
  let wanted = { spend: 0, fee: 0 };

  await inTransaction(async (session) => {
    result = NONE;
    posted = false;
    held = null;
    const [row] = await (SocialStatsDailyModel as unknown as Model<never>)
      .aggregate<{ micros: number }>([
        { $match: { date, campaignId: campaign._id } },
        { $group: { _id: null, micros: { $sum: '$spendMicros' } } },
      ])
      .session(session);
    const reported = Math.floor((row?.micros ?? 0) / MICROS_PER_PAISE);
    const charged = await chargedForDay(campaign._id, channel, date, session);
    const fresh = await CampaignModel.findById(campaign._id)
      .select('spentPaise totalBudgetPaise social.channelDailyBudgetPaise')
      .session(session)
      .lean();
    const hold = await SocialChargeHoldModel.findOne({ campaignId: campaign._id, date })
      .session(session)
      .lean();

    // M4: the channel's final number is lower than what was charged: give the difference back.
    if (reported < charged.spendPaise) {
      const spendBack = charged.spendPaise - reported;
      const feeBack = Math.max(0, charged.feePaise - percentOf(paise(reported), feeBps, 'round'));
      const lines = [
        {
          type: LedgerEntryType.ChannelSpendCorrection,
          bucket: 'paid' as const,
          amountPaise: spendBack,
          idempotencyKey: `${key}:correction:spend`,
          description: `${label} spend corrected: ${campaign.name} (${date})`,
          reference,
        },
        ...(feeBack > 0
          ? [
              {
                type: LedgerEntryType.ServiceFeeCorrection,
                bucket: 'paid' as const,
                amountPaise: feeBack,
                idempotencyKey: `${key}:correction:fee`,
                description: `Service fee corrected: ${campaign.name} (${date})`,
                reference,
              },
            ]
          : []),
      ];
      const credit = await postLedgerEntries(campaign.advertiserId, lines, { session });
      if (!credit.posted) return;
      posted = true;
      result = { ...NONE, correctedPaise: spendBack + feeBack };
      await CampaignModel.updateOne(
        { _id: campaign._id },
        { $inc: { spentPaise: -(spendBack + feeBack) } },
        { session },
      );
      return;
    }

    // M3 and L6: the limits a day's charge may reach without an admin's review.
    let limit = Number.MAX_SAFE_INTEGER;
    let reason: SocialHoldReason | null = null;
    const channelDaily = fresh?.social?.channelDailyBudgetPaise ?? 0;
    if (channelDaily > 0 && reported > DAILY_CAP_FACTOR * channelDaily) {
      limit = DAILY_CAP_FACTOR * channelDaily;
      reason = 'over_daily_cap';
    }
    if (fresh?.totalBudgetPaise) {
      // What is left of the total, counting this day's charges as not yet made.
      const room =
        fresh.totalBudgetPaise - fresh.spentPaise + charged.spendPaise + charged.feePaise;
      const fits = Math.max(charged.spendPaise, spendFitting(room, feeBps));
      if (reported > fits && fits < limit) {
        limit = fits;
        reason = 'over_total_budget';
      }
    }
    if (hold?.status === 'approved' && hold.approvedSpendPaise)
      limit = Math.max(limit, hold.approvedSpendPaise);
    const target = Math.min(reported, limit);
    if (reported > target && reason) {
      const heldPaise =
        reported +
        percentOf(paise(reported), feeBps, 'round') -
        target -
        percentOf(paise(target), feeBps, 'round');
      const notify = !hold || hold.status === 'approved';
      await SocialChargeHoldModel.updateOne(
        { campaignId: campaign._id, date },
        {
          $set: {
            advertiserId: campaign.advertiserId,
            channel,
            reason,
            wantedSpendPaise: reported,
            limitSpendPaise: target,
            heldPaise,
            ...(hold?.status === 'dismissed' ? {} : { status: 'open' }),
          },
        },
        { upsert: true, session },
      );
      held = { reason, heldPaise, notify: notify && hold?.status !== 'dismissed' };
    }

    const feeTarget = percentOf(paise(target), feeBps, 'round');
    const spendDelta = target - charged.spendPaise;
    const feeDelta = feeTarget - charged.feePaise;
    wanted = { spend: Math.max(0, spendDelta), fee: Math.max(0, feeDelta) };
    if (spendDelta <= 0 && feeDelta <= 0) return;
    const take = (amountPaise: number, type: LedgerEntryType, suffix: string, text: string) =>
      spendFromWallet(
        campaign.advertiserId,
        {
          amountPaise,
          idempotencyKey: `${key}:${suffix}`,
          description: text,
          reference,
          type,
          usePromo: false,
        },
        { session },
      );
    const spend =
      spendDelta > 0
        ? await take(
            spendDelta,
            LedgerEntryType.ChannelSpendDebit,
            'spend',
            `${label} ad spend: ${campaign.name} (${date})`,
          )
        : null;
    const fee =
      feeDelta > 0
        ? await take(
            feeDelta,
            LedgerEntryType.ServiceFeeDebit,
            'fee',
            `Service fee on ${label} spend: ${campaign.name} (${date})`,
          )
        : null;
    posted = Boolean(spend?.posted || fee?.posted);
    // A repeated key (the same hour again) is answered with the earlier amount and
    // `posted: false`: only what was posted now counts as charged.
    const spendNow = spend?.posted ? spend.chargedPaise : 0;
    const feeNow = fee?.posted ? fee.chargedPaise : 0;
    result = { ...NONE, spendPaise: spendNow, feePaise: feeNow, chargedPaise: spendNow + feeNow };
    if (posted && result.chargedPaise > 0)
      await CampaignModel.updateOne(
        { _id: campaign._id },
        { $inc: { spentPaise: result.chargedPaise } },
        { session },
      );
  });

  const heldNow = held as { reason: SocialHoldReason; heldPaise: number; notify: boolean } | null;
  if (heldNow) {
    result = { ...result, heldPaise: heldNow.heldPaise };
    if (heldNow.notify) {
      await audit(SYSTEM_CONTEXT, {
        action: 'social.charge_held',
        targetType: 'campaign',
        targetId: campaign._id,
        after: { date, channel, reason: heldNow.reason, heldPaise: heldNow.heldPaise },
      });
      await notifyAdmins('admin.social_charge_held', {
        channel: label,
        campaignName: campaign.name,
        date,
        amount: formatINR(paise(heldNow.heldPaise)),
        reason: HOLD_TEXT[heldNow.reason],
      });
    }
  }
  if (!posted) return result;
  if (result.correctedPaise > 0)
    await audit(SYSTEM_CONTEXT, {
      action: 'social.spend_correction',
      targetType: 'campaign',
      targetId: campaign._id,
      after: { date, channel, correctedPaise: result.correctedPaise, feeBps },
    });
  else
    await audit(SYSTEM_CONTEXT, {
      action: 'social.spend_charge',
      targetType: 'campaign',
      targetId: campaign._id,
      after: {
        date,
        channel,
        spendPaise: result.spendPaise,
        feePaise: result.feePaise,
        wantedPaise: wanted.spend + wanted.fee,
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
  // Used up: spent reaches the total, or the day's charge was capped at what was left of it
  // (L6). The cap can leave a paisa or two unspent through the fee's rounding, so the hold is
  // the sign that the total is used.
  const totalHeld = await SocialChargeHoldModel.exists({
    campaignId,
    reason: 'over_total_budget',
    status: trusted({ $ne: 'dismissed' }),
  });
  if (campaign.spentPaise >= campaign.totalBudgetPaise || totalHeld) {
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
  correctedPaise: number;
  heldPaise: number;
  paused: number;
  errors: number;
}

/** The IST day a campaign stopped running (final campaigns), else null. */
function endDayOf(campaign: SocialCampaignDoc): string | null {
  if (!FINAL_STATUSES.includes(campaign.status)) return null;
  const at =
    campaign.completedAt ??
    [...campaign.statusHistory]
      .reverse()
      .find(
        (entry) =>
          entry.status === CampaignStatus.Completed || entry.status === CampaignStatus.Stopped,
      )?.at ??
    campaign.updatedAt;
  return istDayKey(at);
}

/** The days to read for a campaign: after its last fully charged day, at most 35 (H2). */
export function daysToPull(campaign: SocialCampaignDoc, now: Date): string[] {
  const today = istDayKey(now);
  const earliest = shiftDay(today, -(MAX_PULL_DAYS - 1));
  const launched = istDayKey(campaign.social?.launchedAt ?? campaign.createdAt);
  let from = campaign.social?.chargedThrough
    ? shiftDay(campaign.social.chargedThrough, 1)
    : launched;
  if (from < earliest) {
    logger.error(
      { campaignId: campaign._id.toString(), from, earliest },
      'social spend: days older than the pull window are not read',
    );
    from = earliest;
  }
  const days: string[] = [];
  for (let day = from; day <= today && days.length < MAX_PULL_DAYS; day = shiftDay(day, 1))
    days.push(day);
  return days;
}

/**
 * One hourly run (the `social.spend` job). Runs with either switch off too (H2): every launched
 * campaign whose spend is not settled is read and charged.
 */
export async function pullSocialSpend(now = new Date()): Promise<SpendPullResult> {
  const result: SpendPullResult = {
    campaigns: 0,
    chargedPaise: 0,
    correctedPaise: 0,
    heldPaise: 0,
    paused: 0,
    errors: 0,
  };
  const today = istDayKey(now);
  const finalBefore = shiftDay(today, -FINAL_AFTER_DAYS);
  const rows = await CampaignModel.find({
    channel: trusted({ $in: SOCIAL_CHANNELS }),
    'social.externalIds.campaignId': trusted({ $exists: true }),
    'social.spendSettled': trusted({ $ne: true }),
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
    const wantedDays = new Map(campaigns.map((campaign) => [campaign, daysToPull(campaign, now)]));
    const failed = new Map<SocialCampaignDoc, Set<string>>(
      campaigns.map((campaign) => [campaign, new Set()]),
    );
    const dates = [...new Set([...wantedDays.values()].flat())].sort();
    for (const date of dates) {
      const due = campaigns.filter((campaign) => wantedDays.get(campaign)!.includes(date));
      let insights: ChannelInsightRow[];
      try {
        insights = await callChannel(channel, 'readInsights', (provider, call) =>
          provider.readInsights(call, account, {
            campaignIds: due.map((campaign) => campaign.social!.externalIds!.campaignId!),
            date,
          }),
        );
      } catch (error) {
        result.errors += 1;
        for (const campaign of due) failed.get(campaign)!.add(date);
        logger.warn({ channel, date, err: error }, 'social spend pull failed');
        continue;
      }
      pulled.add(channel);
      for (const campaign of due) {
        const mine = insights.filter(
          (row) => row.campaignId === campaign.social!.externalIds!.campaignId,
        );
        const refused = refuseRows(mine, date);
        if (refused) {
          result.errors += 1;
          failed.get(campaign)!.add(date);
          logger.error(
            { campaignId: campaign._id.toString(), date, channel },
            `social spend refused: ${refused}`,
          );
          await alertAdmins(
            channel,
            `Spend for "${campaign.name}" on ${date} was not charged: the channel reported ${refused}.`,
            now,
          );
          continue;
        }
        try {
          await storeRows(campaign, mine, now);
          const charged = await chargeCampaignDay(campaign, date, now);
          result.chargedPaise += charged.chargedPaise;
          result.correctedPaise += charged.correctedPaise;
          result.heldPaise += charged.heldPaise;
          if (charged.chargedPaise > 0 || charged.heldPaise > 0)
            await enforceTotal(campaign._id, date, now);
          advertisers.add(campaign.advertiserId.toString());
        } catch (error) {
          result.errors += 1;
          failed.get(campaign)!.add(date);
          logger.error(
            { campaignId: campaign._id.toString(), date, err: error },
            'social spend charge failed',
          );
        }
      }
    }
    for (const campaign of campaigns)
      await advanceChargedThrough(
        campaign,
        wantedDays.get(campaign)!,
        failed.get(campaign)!,
        finalBefore,
      );
    result.campaigns += campaigns.length;
  }
  for (const advertiserId of advertisers)
    result.paused += await afterSocialSpend(advertiserId, now);
  for (const channel of pulled) await markJobRun(channel, 'lastSpendPullAt', now);
  return result;
}

/**
 * Moves `chargedThrough` to the last day read without a problem, in order and old enough to be
 * final; an ended campaign whose every day is charged is settled (no longer read).
 */
async function advanceChargedThrough(
  campaign: SocialCampaignDoc,
  days: string[],
  failed: Set<string>,
  finalBefore: string,
): Promise<void> {
  let through = campaign.social?.chargedThrough ?? null;
  for (const day of days) {
    if (failed.has(day) || day > finalBefore) break;
    through = day;
  }
  const endDay = endDayOf(campaign);
  const settled = Boolean(endDay && through && through >= endDay);
  if (through === (campaign.social?.chargedThrough ?? null) && !settled) return;
  await CampaignModel.updateOne(
    { _id: campaign._id },
    {
      $set: {
        ...(through ? { 'social.chargedThrough': through } : {}),
        ...(settled ? { 'social.spendSettled': true } : {}),
      },
    },
  );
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
