/**
 * Daily reconciliation (TRK-05, plan 09 R12). For one IST day (default: yesterday):
 * 1. billed events = wallet spend debits, per spend batch finished that day (the difference
 *    allowed is the carried micros below one paisa and the charges wallets could not pay)
 * 2. wallet charges = publisher earnings + platform commission (gross revenue of that day's
 *    events against the billed event micros of that day)
 * 3. captured payments = top-up credits in the ledger
 * 4. Instagram, Facebook and Google spend against the channels and the wallets (plan 17 S10)
 * The result is stored; a mismatch notifies the admins.
 */
import { LedgerEntryType, MICROS_PER_PAISE, istDayKey, startOfIstDay } from '@adspherio/shared';
import { Types, trusted, type Model } from 'mongoose';

import { logger } from '@/lib/logger';
import { PublisherEarningModel } from '@/modules/earnings/publisherEarning.model';
import { EventModel } from '@/modules/events/event.model';
import { SpendBatchModel } from '@/modules/events/spendBatch.model';
import { notifyAdmins } from '@/modules/notifications/notification.service';
import { PaymentOrderModel } from '@/modules/payments/paymentOrder.model';
import { LedgerEntryModel } from '@/modules/wallet/ledgerEntry.model';

import { ReconciliationModel } from './reconciliation.model';

/** Sum of one field over the matching documents (aggregation: filters are not sanitized). */
async function total(
  model: Model<never>,
  match: Record<string, unknown>,
  field: string,
): Promise<number> {
  const [row] = await model.aggregate<{ total: number }>([
    { $match: match },
    { $group: { _id: null, total: { $sum: `$${field}` } } },
  ]);
  return row?.total ?? 0;
}

const asModel = (model: unknown) => model as Model<never>;

export interface ReconcileCheck {
  name: string;
  expected: number;
  actual: number;
  tolerance: number;
  unit: 'micros' | 'paise';
  ok: boolean;
}

export async function reconcileDay(
  day: Date = new Date(Date.now() - 86_400_000),
): Promise<{ date: string; ok: boolean; checks: ReconcileCheck[] }> {
  const start = startOfIstDay(day);
  const end = new Date(start.getTime() + 86_400_000);
  const date = istDayKey(start);
  const inDay = { $gte: start, $lt: end };

  // 1. Billed events = wallet debits (batches finished that day).
  const batches = await SpendBatchModel.find({ status: 'done', doneAt: trusted(inDay) })
    .select('_id campaigns shortfallMicros')
    .lean();
  const batchIds = batches.map((batch) => batch._id);
  const eventMicros = await total(
    asModel(EventModel),
    { billingBatchId: { $in: batchIds } },
    'costMicros',
  );
  const debitPaise = -(await total(
    asModel(LedgerEntryModel),
    {
      type: LedgerEntryType.SpendDebit,
      'reference.type': 'spend_batch',
      'reference.id': { $in: batchIds.map((id) => new Types.ObjectId(id)) },
    },
    'amountPaise',
  ));
  const shortfall = batches.reduce((sum, batch) => sum + (batch.shortfallMicros ?? 0), 0);
  const carryRoom = batches.reduce((sum, batch) => sum + batch.campaigns, 0) * MICROS_PER_PAISE;

  // 2. Wallet charges = publisher earnings + commission (gross revenue of that day).
  const dayEventMicros = await total(
    asModel(EventModel),
    { at: inDay, billable: true, billingBatchId: { $exists: true } },
    'costMicros',
  );
  const grossMicros = await total(asModel(PublisherEarningModel), { date }, 'grossRevenueMicros');
  const siteDays = await PublisherEarningModel.countDocuments({ date });

  // 3. Captured payments = top-up credits.
  const capturedPaise = await total(
    asModel(PaymentOrderModel),
    { status: 'captured', capturedAt: inDay },
    'creditPaise',
  );
  const creditedPaise = await total(
    asModel(LedgerEntryModel),
    { type: LedgerEntryType.TopupCredit, createdAt: inDay },
    'amountPaise',
  );

  const check = (
    name: string,
    expected: number,
    actual: number,
    tolerance: number,
    unit: 'micros' | 'paise',
  ): ReconcileCheck => ({
    name,
    expected,
    actual,
    tolerance,
    unit,
    ok: Math.abs(expected - actual) <= tolerance,
  });
  const checks = [
    check(
      'billed_events_vs_wallet_debits',
      eventMicros,
      debitPaise * MICROS_PER_PAISE,
      carryRoom + shortfall,
      'micros',
    ),
    check(
      'wallet_charges_vs_earnings_and_commission',
      dayEventMicros,
      grossMicros,
      siteDays * MICROS_PER_PAISE + shortfall,
      'micros',
    ),
    check('payments_vs_topup_credits', capturedPaise, creditedPaise, 0, 'paise'),
    // Instagram, Facebook and Google (plan 17 S10); none while that feature is off.
    ...(await (await import('@/modules/social/social.reconcile')).socialReconcileChecks(date)),
  ];
  const ok = checks.every((item) => item.ok);
  await ReconciliationModel.updateOne({ date }, { $set: { checks, ok } }, { upsert: true });
  if (!ok) {
    logger.error({ date, checks }, 'reconciliation mismatch');
    await notifyAdmins('admin.reconciliation_mismatch', {
      date,
      failed: checks
        .filter((item) => !item.ok)
        .map((item) => item.name.replace(/_/g, ' '))
        .join(', '),
    });
  } else logger.info({ date }, 'reconciliation ok');
  return { date, ok, checks };
}
