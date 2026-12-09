/**
 * Publisher earnings stages (PAY-01, plan 10 P3):
 *   estimated (live) → finalised (month ended + earningsHoldDays) → available → paid
 *   and on_hold while the publisher's earnings are held (fraud review).
 */
import {
  EarningStage,
  KycStatus,
  MICROS_PER_PAISE,
  istDayKey,
  istMonthKey,
  type PublisherBalances,
} from '@adspherio/shared';
import { Types, trusted, type Model } from 'mongoose';

import { logger } from '@/lib/logger';
import { PublisherProfileModel } from '@/modules/accounts/publisherProfile.model';
import { KycModel } from '@/modules/kyc/kyc.model';
import { getSettings } from '@/modules/settings/settings.service';

import { PublisherEarningModel } from './publisherEarning.model';

const DAY = 86_400_000;

/** First IST day of the month after `month` (YYYY-MM), as an instant. */
function startOfNextMonth(month: string): Date {
  const [year, mm] = month.split('-').map(Number) as [number, number];
  const next =
    mm === 12 ? `${String(year + 1)}-01` : `${String(year)}-${String(mm + 1).padStart(2, '0')}`;
  return new Date(`${next}-01T00:00:00+05:30`);
}

/** The months whose estimated earnings may be finalised now. */
export async function finalisableMonths(now: Date): Promise<string[]> {
  const { earningsHoldDays } = await getSettings('business');
  const months = (
    await PublisherEarningModel.distinct('month', {
      stage: EarningStage.Estimated,
      month: trusted({ $lt: istMonthKey(now) }),
    })
  ).map(String);
  return months
    .filter((month) => now.getTime() >= startOfNextMonth(month).getTime() + earningsHoldDays * DAY)
    .sort();
}

/** Daily job (02:00 IST): finalise every month past its hold period. Returns rows finalised. */
export async function finaliseEarnings(now = new Date()): Promise<number> {
  const months = await finalisableMonths(now);
  if (months.length === 0) return 0;
  const held = (
    await PublisherProfileModel.find({ earningsHold: trusted({ $exists: true, $ne: null }) })
      .select('userId')
      .lean()
  ).map((profile) => profile.userId);
  const finalPaise = {
    $max: [
      0,
      {
        $floor: {
          $divide: [
            { $subtract: ['$estimatedEarningMicros', '$invalidDeductionMicros'] },
            MICROS_PER_PAISE,
          ],
        },
      },
    ],
  };
  let rows = 0;
  for (const [stage, publishers] of [
    [EarningStage.Available, trusted({ $nin: held })],
    [EarningStage.OnHold, trusted({ $in: held })],
  ] as const) {
    const filter = {
      stage: EarningStage.Estimated,
      month: trusted({ $in: months }),
      publisherId: publishers,
    };
    const result = await PublisherEarningModel.updateMany(
      filter as never,
      [{ $set: { finalEarningPaise: finalPaise, stage, finalisedAt: now } }],
      { updatePipeline: true },
    );
    rows += result.modifiedCount;
  }
  logger.info({ months, rows }, 'earnings finalised');
  return rows;
}

/** A hold is set or released (FRD-06, ADM-02): move finalised earnings not yet in a payout. */
export async function applyEarningsHold(
  publisherId: Types.ObjectId | string,
  hold: boolean,
): Promise<number> {
  const result = await PublisherEarningModel.updateMany(
    {
      publisherId: new Types.ObjectId(publisherId.toString()),
      stage: hold ? EarningStage.Available : EarningStage.OnHold,
      payoutId: trusted({ $exists: false }),
    },
    { $set: { stage: hold ? EarningStage.OnHold : EarningStage.Available } },
  );
  return result.modifiedCount;
}

/** Balance cards (PUB-06) and the payouts page. */
export async function publisherBalances(
  publisherId: string,
  now = new Date(),
): Promise<PublisherBalances> {
  const id = new Types.ObjectId(publisherId);
  const rows = await (PublisherEarningModel as unknown as Model<never>).aggregate<{
    _id: { stage: string; inPayout: boolean };
    estimated: number;
    deducted: number;
    final: number;
  }>([
    { $match: { publisherId: id } },
    {
      $group: {
        _id: { stage: '$stage', inPayout: { $ne: [{ $type: '$payoutId' }, 'missing'] } },
        estimated: { $sum: '$estimatedEarningMicros' },
        deducted: { $sum: '$invalidDeductionMicros' },
        final: { $sum: { $ifNull: ['$finalEarningPaise', 0] } },
      },
    },
  ]);
  const sum = (stage: string, inPayout?: boolean) =>
    rows
      .filter(
        (row) =>
          row._id.stage === stage && (inPayout === undefined || row._id.inPayout === inPayout),
      )
      .reduce(
        (total, row) =>
          total +
          (stage === EarningStage.Estimated
            ? Math.max(0, Math.floor((row.estimated - row.deducted) / MICROS_PER_PAISE))
            : row.final),
        0,
      );
  const [business, profile, kyc] = await Promise.all([
    getSettings('business'),
    PublisherProfileModel.findOne({ userId: id }).select('earningsHold').lean(),
    KycModel.findOne({ userId: id }).select('status').lean(),
  ]);
  void now;
  return {
    pendingPaise: sum(EarningStage.Estimated) + sum(EarningStage.Finalised),
    availablePaise: sum(EarningStage.Available, false),
    inPayoutPaise: sum(EarningStage.Available, true),
    onHoldPaise: sum(EarningStage.OnHold),
    paidPaise: sum(EarningStage.Paid),
    thresholdPaise: business.payoutThresholdPaise,
    nextPayoutDay: business.payoutDayOfMonth,
    kycStatus: kyc?.status ?? KycStatus.NotSubmitted,
    earningsHold: Boolean(profile?.earningsHold),
  };
}

/** Monthly statement rows (PAY-05): one per site per day of a month. */
export async function monthRows(publisherId: string, month: string) {
  return PublisherEarningModel.find({ publisherId: new Types.ObjectId(publisherId), month })
    .sort({ date: 1 })
    .lean();
}

export const todayKey = (now = new Date()) => istDayKey(now);
