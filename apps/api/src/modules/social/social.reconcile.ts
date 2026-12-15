/**
 * Daily reconciliation of Instagram, Facebook and Google money (M15, plan 17 S10). Added to the
 * day's row of the admin finance report (`reconciliations`) by `reconcileDay`. Per connected
 * channel:
 * - `social_<channel>_pulled_vs_channel`: our pulled spend against what the channel bills
 *   Adspherio's child accounts for the day (`readAccountSpend`)
 * - `social_<channel>_charged_vs_pulled`: the spend charged to wallets against the pulled spend
 *   (whole paise per campaign)
 * Differences above ₹1 fail the check, and the admins are told (the usual mismatch alert).
 */
import { LedgerEntryType, MICROS_PER_PAISE, type SocialChannel } from '@adspherio/shared';
import type { Model, Types } from 'mongoose';

import { logger } from '@/lib/logger';
import type { ReconcileCheck } from '@/modules/stats/reconcile.service';
import { LedgerEntryModel } from '@/modules/wallet/ledgerEntry.model';

import { callChannel, connectedChannels } from './connection.service';
import { SocialAccountModel } from './socialAccount.model';
import { SocialStatsDailyModel } from './socialStatsDaily.model';
import { socialActive } from './social.switch';
import { chargeKeyPrefix } from './social.wallet';

/** ₹1: the largest difference that still reconciles. */
export const SOCIAL_TOLERANCE_PAISE = 100;

const asModel = (model: unknown) => model as Model<never>;

async function pulledFor(channel: SocialChannel, date: string) {
  const rows = await asModel(SocialStatsDailyModel).aggregate<{
    _id: Types.ObjectId;
    micros: number;
  }>([
    { $match: { channel, date } },
    { $group: { _id: '$campaignId', micros: { $sum: '$spendMicros' } } },
  ]);
  return {
    micros: rows.reduce((sum, row) => sum + row.micros, 0),
    /** What the hourly charge aims at: whole paise per campaign. */
    chargeablePaise: rows.reduce((sum, row) => sum + Math.floor(row.micros / MICROS_PER_PAISE), 0),
  };
}

async function chargedFor(channel: SocialChannel, date: string): Promise<number> {
  const [row] = await asModel(LedgerEntryModel).aggregate<{ paise: number }>([
    {
      $match: {
        type: LedgerEntryType.ChannelSpendDebit,
        idempotencyKey: { $regex: `^${chargeKeyPrefix(date, channel)}` },
      },
    },
    { $group: { _id: null, paise: { $sum: '$amountPaise' } } },
  ]);
  return -(row?.paise ?? 0);
}

const check = (name: string, expected: number, actual: number): ReconcileCheck => ({
  name,
  expected,
  actual,
  tolerance: SOCIAL_TOLERANCE_PAISE,
  unit: 'paise',
  ok: Math.abs(expected - actual) <= SOCIAL_TOLERANCE_PAISE,
});

/** The social checks of one IST day; none while the feature is off. */
export async function socialReconcileChecks(date: string): Promise<ReconcileCheck[]> {
  if (!(await socialActive())) return [];
  const checks: ReconcileCheck[] = [];
  for (const channel of await connectedChannels()) {
    const pulled = await pulledFor(channel, date);
    const accounts = await SocialAccountModel.find({ channel }).select('externalId').lean();
    let billedMicros = 0;
    try {
      for (const account of accounts)
        billedMicros += await callChannel(channel, 'readAccountSpend', (provider, call) =>
          provider.readAccountSpend(call, account.externalId, date),
        );
      checks.push(
        check(
          `social_${channel}_pulled_vs_channel`,
          Math.round(billedMicros / MICROS_PER_PAISE),
          Math.round(pulled.micros / MICROS_PER_PAISE),
        ),
      );
    } catch (error) {
      logger.error({ channel, date, err: error }, 'social reconciliation: channel unreachable');
      checks.push({
        ...check(`social_${channel}_channel_unreachable`, 0, 0),
        ok: false,
      });
    }
    checks.push(
      check(
        `social_${channel}_charged_vs_pulled`,
        pulled.chargeablePaise,
        await chargedFor(channel, date),
      ),
    );
  }
  return checks;
}
