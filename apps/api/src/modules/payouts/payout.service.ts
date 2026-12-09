/**
 * Monthly publisher payouts (PAY-04, plan 10 P5). Phase 1: an admin pays by bank or UPI by hand
 * and records the UTR. Earnings rows are linked to the payout while it is open; a rejected or
 * failed payout unlinks them, so the money goes back to the available balance.
 */
import {
  EarningStage,
  KycStatus,
  PayoutMethod,
  PayoutStatus,
  formatINR,
  istDayKey,
  istMonthKey,
  paise,
  toIST,
  type PayoutBatchInfo,
  type PayoutInfo,
} from '@adspherio/shared';
import { Types, trusted, type Model } from 'mongoose';

import { badRequest, conflict, notFound } from '@/lib/errors';
import { decryptField } from '@/lib/crypto';
import { logger } from '@/lib/logger';
import { SYSTEM_CONTEXT, type RequestContext } from '@/lib/requestContext';
import { PublisherProfileModel } from '@/modules/accounts/publisherProfile.model';
import { audit } from '@/modules/audit/audit.service';
import { PublisherEarningModel } from '@/modules/earnings/publisherEarning.model';
import { KycModel } from '@/modules/kyc/kyc.model';
import { notify, notifyAdmins } from '@/modules/notifications/notification.service';
import { getSettings } from '@/modules/settings/settings.service';
import { UserModel } from '@/modules/users/user.model';

import { PayoutModel, type Payout } from './payout.model';
import { PayoutBatchModel } from './payoutBatch.model';

const oid = (id: string | Types.ObjectId) => new Types.ObjectId(id.toString());
const rupees = (amount: number) => formatINR(paise(amount));

/** Which status changes an admin may make (anything else is refused with 409). */
const MOVES: Record<string, readonly string[]> = {
  [PayoutStatus.Pending]: [PayoutStatus.Approved, PayoutStatus.OnHold, PayoutStatus.Rejected],
  [PayoutStatus.OnHold]: [PayoutStatus.Approved, PayoutStatus.Rejected],
  [PayoutStatus.Approved]: [
    PayoutStatus.Processing,
    PayoutStatus.OnHold,
    PayoutStatus.Paid,
    PayoutStatus.Failed,
  ],
  [PayoutStatus.Processing]: [PayoutStatus.Paid, PayoutStatus.Failed],
  [PayoutStatus.Paid]: [],
  [PayoutStatus.Failed]: [],
  [PayoutStatus.Rejected]: [],
};

/** Creates the month's payouts (job on the payout day, or an admin). Safe to run twice. */
export async function createMonthlyPayouts(
  month: string,
  ctx: RequestContext = SYSTEM_CONTEXT,
): Promise<PayoutBatchInfo> {
  const business = await getSettings('business');
  const tdsBps = business.tdsBps ?? 0;
  const batch =
    (await PayoutBatchModel.findOne({ month })) ??
    (await PayoutBatchModel.create({
      month,
      status: 'draft',
      tdsNotSet: business.tdsBps === null,
      ...(ctx.actorId ? { createdBy: oid(ctx.actorId) } : {}),
    }));

  const candidates = await (PublisherEarningModel as unknown as Model<never>).aggregate<{
    _id: Types.ObjectId;
    gross: number;
  }>([
    { $match: { stage: EarningStage.Available, payoutId: { $exists: false } } },
    { $group: { _id: '$publisherId', gross: { $sum: { $ifNull: ['$finalEarningPaise', 0] } } } },
    { $match: { gross: { $gte: Math.max(1, business.payoutThresholdPaise) } } },
  ]);
  let created = 0;
  for (const candidate of candidates) {
    const [kyc, profile, user, existing] = await Promise.all([
      KycModel.findOne({ userId: candidate._id }).lean(),
      PublisherProfileModel.findOne({ userId: candidate._id }).select('earningsHold').lean(),
      UserModel.findById(candidate._id).select('status').lean(),
      PayoutModel.exists({ publisherId: candidate._id, month }),
    ]);
    if (
      existing ||
      kyc?.status !== KycStatus.Approved ||
      profile?.earningsHold ||
      user?.status !== 'active'
    )
      continue; // carried forward to a later month
    const method = kyc.preferredMethod ?? (kyc.bank ? PayoutMethod.BankTransfer : PayoutMethod.Upi);
    const destination =
      method === PayoutMethod.BankTransfer && kyc.bank
        ? {
            masked: `${kyc.bank.bankName ?? kyc.bank.ifsc.slice(0, 4)} ••••${kyc.bank.accountLast4}`,
            ifsc: kyc.bank.ifsc,
          }
        : kyc.upi
          ? { masked: kyc.upi.masked }
          : null;
    if (!destination) continue;
    const tds = Math.floor((candidate.gross * tdsBps) / 10_000);
    const payout = await PayoutModel.create({
      publisherId: candidate._id,
      payoutBatchId: batch._id,
      month,
      grossPaise: candidate.gross,
      tdsPaise: tds,
      netPaise: candidate.gross - tds,
      method,
      destination,
      status: PayoutStatus.Pending,
      statusHistory: [{ status: PayoutStatus.Pending, at: new Date() }],
    });
    await PublisherEarningModel.updateMany(
      {
        publisherId: candidate._id,
        stage: EarningStage.Available,
        payoutId: trusted({ $exists: false }),
      },
      { $set: { payoutId: payout._id } },
    );
    created += 1;
  }
  await refreshBatchTotals(batch._id);
  if (created > 0) {
    await audit(ctx, {
      action: 'payout.batch_create',
      targetType: 'payout_batch',
      targetId: batch._id,
      after: { month, created },
    });
    logger.info({ month, created }, 'payouts created');
    const totals = await PayoutBatchModel.findById(batch._id).lean();
    await notifyAdmins('admin.payouts_ready', {
      month,
      count: totals?.payoutCount ?? created,
      net: rupees(totals?.totalNetPaise ?? 0),
    });
  }
  return toBatchInfo((await PayoutBatchModel.findById(batch._id).lean())!);
}

async function refreshBatchTotals(batchId: Types.ObjectId): Promise<void> {
  const [row] = await (PayoutModel as unknown as Model<never>).aggregate<{
    count: number;
    net: number;
    tds: number;
  }>([
    {
      $match: {
        payoutBatchId: batchId,
        status: { $nin: [PayoutStatus.Rejected, PayoutStatus.Failed] },
      },
    },
    {
      $group: {
        _id: null,
        count: { $sum: 1 },
        net: { $sum: '$netPaise' },
        tds: { $sum: '$tdsPaise' },
      },
    },
  ]);
  const open = await PayoutModel.countDocuments({
    payoutBatchId: batchId,
    status: trusted({
      $in: [
        PayoutStatus.Pending,
        PayoutStatus.Approved,
        PayoutStatus.Processing,
        PayoutStatus.OnHold,
      ],
    }),
  });
  await PayoutBatchModel.updateOne(
    { _id: batchId },
    {
      $set: {
        payoutCount: row?.count ?? 0,
        totalNetPaise: row?.net ?? 0,
        totalTdsPaise: row?.tds ?? 0,
        ...(open === 0 && (row?.count ?? 0) > 0
          ? { status: 'completed', completedAt: new Date() }
          : {}),
      },
    },
  );
}

/** Daily job: on the payout day, make this month's payouts. */
export async function payoutDayJob(now = new Date()): Promise<PayoutBatchInfo | null> {
  const business = await getSettings('business');
  if (toIST(now).day !== business.payoutDayOfMonth) return null;
  return createMonthlyPayouts(istMonthKey(now));
}

async function loadPayout(id: string): Promise<Payout> {
  if (!Types.ObjectId.isValid(id)) throw notFound('Payout not found');
  const payout = await PayoutModel.findById(id).lean<Payout>();
  if (!payout) throw notFound('Payout not found');
  return payout;
}

async function move(
  payout: Payout,
  to: PayoutStatus,
  ctx: RequestContext,
  set: Record<string, unknown> = {},
  note?: string,
): Promise<void> {
  if (!MOVES[payout.status]?.includes(to))
    throw conflict(
      `This payout is ${payout.status.replace('_', ' ')}, so it cannot become ${to.replace('_', ' ')}`,
    );
  const result = await PayoutModel.updateOne(
    { _id: payout._id, status: payout.status },
    {
      $set: { status: to, ...set },
      $push: {
        statusHistory: {
          status: to,
          at: new Date(),
          ...(ctx.actorId ? { by: oid(ctx.actorId) } : {}),
          ...(note ? { note } : {}),
        },
      },
    },
  );
  if (result.modifiedCount !== 1)
    throw conflict('This payout changed in the meantime. Reload and try again');
  await audit(ctx, {
    action: `payout.${to}`,
    targetType: 'payout',
    targetId: payout._id,
    before: { status: payout.status },
    after: { status: to },
    ...(note ? { note } : {}),
  });
}

/** Earnings go back to the available balance (rejected or failed payout). */
async function unlinkEarnings(payout: Payout): Promise<void> {
  await PublisherEarningModel.updateMany({ payoutId: payout._id }, { $unset: { payoutId: 1 } });
}

export async function approvePayout(id: string, ctx: RequestContext): Promise<PayoutInfo> {
  await move(await loadPayout(id), PayoutStatus.Approved, ctx);
  return payoutInfo(id);
}

export async function holdPayout(
  id: string,
  reason: string,
  ctx: RequestContext,
): Promise<PayoutInfo> {
  const payout = await loadPayout(id);
  await move(payout, PayoutStatus.OnHold, ctx, {}, reason);
  await notify(payout.publisherId, 'payouts.on_hold', { amount: rupees(payout.netPaise), reason });
  return payoutInfo(id);
}

export async function rejectPayout(
  id: string,
  reason: string,
  ctx: RequestContext,
): Promise<PayoutInfo> {
  const payout = await loadPayout(id);
  await move(payout, PayoutStatus.Rejected, ctx, { failureReason: reason }, reason);
  await unlinkEarnings(payout);
  if (payout.payoutBatchId) await refreshBatchTotals(payout.payoutBatchId);
  return payoutInfo(id);
}

export async function markPaid(
  id: string,
  utr: string,
  paidAt: Date,
  ctx: RequestContext,
): Promise<PayoutInfo> {
  const payout = await loadPayout(id);
  await move(payout, PayoutStatus.Paid, ctx, { utr, paidAt });
  await PublisherEarningModel.updateMany(
    { payoutId: payout._id },
    { $set: { stage: EarningStage.Paid } },
  );
  if (payout.payoutBatchId) await refreshBatchTotals(payout.payoutBatchId);
  await notify(payout.publisherId, 'payouts.paid', {
    amount: rupees(payout.netPaise),
    utr,
    month: payout.month,
  });
  return payoutInfo(id);
}

export async function markFailed(
  id: string,
  reason: string,
  ctx: RequestContext,
): Promise<PayoutInfo> {
  const payout = await loadPayout(id);
  await move(payout, PayoutStatus.Failed, ctx, { failureReason: reason }, reason);
  await unlinkEarnings(payout);
  if (payout.payoutBatchId) await refreshBatchTotals(payout.payoutBatchId);
  await notify(payout.publisherId, 'payouts.failed', { amount: rupees(payout.netPaise), reason });
  return payoutInfo(id);
}

const csvCell = (value: string | number) => {
  const text = String(value);
  return /[",\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
};

/**
 * Bank upload file for the approved payouts of a month: full account numbers (decrypted), so the
 * export is audit logged. The payouts move to `processing`.
 */
export async function exportBankFile(
  month: string,
  ctx: RequestContext,
): Promise<{ csv: string; count: number }> {
  const payouts = await PayoutModel.find({ month, status: PayoutStatus.Approved }).lean<Payout[]>();
  if (payouts.length === 0)
    throw badRequest('There are no approved payouts to export for this month');
  const lines = [
    [
      'Payout ID',
      'Beneficiary',
      'Method',
      'Account number',
      'IFSC',
      'UPI ID',
      'Amount (INR)',
      'Narration',
    ].join(','),
  ];
  for (const payout of payouts) {
    const kyc = await KycModel.findOne({ userId: payout.publisherId }).lean();
    const name = kyc?.bank?.holderName ?? kyc?.pan?.name ?? '';
    const bank = payout.method === PayoutMethod.BankTransfer && kyc?.bank;
    lines.push(
      [
        payout._id.toString(),
        name,
        payout.method === PayoutMethod.BankTransfer ? 'NEFT' : 'UPI',
        bank ? decryptField(kyc.bank!.accountNumberEnc) : '',
        bank ? kyc.bank!.ifsc : '',
        payout.method === PayoutMethod.Upi && kyc?.upi ? decryptField(kyc.upi.idEnc) : '',
        (payout.netPaise / 100).toFixed(2),
        `Adspherio payout ${payout.month}`,
      ]
        .map(csvCell)
        .join(','),
    );
    await move(payout, PayoutStatus.Processing, ctx);
  }
  const batch = await PayoutBatchModel.findOne({ month });
  if (batch && batch.status === 'draft') {
    batch.set({
      status: 'processing',
      approvedAt: new Date(),
      ...(ctx.actorId ? { approvedBy: oid(ctx.actorId) } : {}),
    });
    await batch.save();
  }
  await audit(ctx, {
    action: 'payout.bank_export',
    targetType: 'payout_batch',
    ...(batch ? { targetId: batch._id } : {}),
    after: { month, count: payouts.length },
  });
  return { csv: `${lines.join('\r\n')}\r\n`, count: payouts.length };
}

// --- Lists ---

export async function payoutInfo(id: string): Promise<PayoutInfo> {
  return toPayoutInfo(await loadPayout(id));
}

async function toPayoutInfo(payout: Payout): Promise<PayoutInfo> {
  const [user, profile, periods] = await Promise.all([
    UserModel.findById(payout.publisherId).select('name email').lean(),
    PublisherProfileModel.findOne({ userId: payout.publisherId }).select('displayName').lean(),
    PublisherEarningModel.distinct('month', { payoutId: payout._id }),
  ]);
  return {
    id: payout._id.toString(),
    publisher: user
      ? {
          id: user._id.toString(),
          name: user.name,
          email: user.email,
          displayName: profile?.displayName ?? null,
        }
      : null,
    month: payout.month,
    grossPaise: payout.grossPaise,
    tdsPaise: payout.tdsPaise,
    netPaise: payout.netPaise,
    method: payout.method,
    destination: payout.destination.masked,
    status: payout.status,
    utr: payout.utr ?? null,
    paidAt: payout.paidAt?.toISOString() ?? null,
    failureReason: payout.failureReason ?? null,
    periods: periods.map(String).sort(),
    createdAt:
      (payout as { createdAt?: Date }).createdAt?.toISOString() ?? new Date().toISOString(),
  };
}

export async function listPayouts(filter: {
  page: number;
  limit: number;
  status?: string | undefined;
  month?: string | undefined;
  publisherId?: string | undefined;
}) {
  const query: Record<string, unknown> = {};
  if (filter.status) query.status = filter.status;
  if (filter.month) query.month = filter.month;
  if (filter.publisherId) query.publisherId = oid(filter.publisherId);
  const [rows, total] = await Promise.all([
    PayoutModel.find(query)
      .sort({ createdAt: -1, _id: -1 })
      .skip((filter.page - 1) * filter.limit)
      .limit(filter.limit)
      .lean<Payout[]>(),
    PayoutModel.countDocuments(query),
  ]);
  return { items: await Promise.all(rows.map(toPayoutInfo)), total };
}

export function toBatchInfo(batch: {
  _id: Types.ObjectId;
  month: string;
  status: string;
  payoutCount: number;
  totalNetPaise: number;
  totalTdsPaise: number;
  tdsNotSet?: boolean | null;
  createdAt?: Date;
}): PayoutBatchInfo {
  return {
    id: batch._id.toString(),
    month: batch.month,
    status: batch.status,
    payoutCount: batch.payoutCount,
    totalNetPaise: batch.totalNetPaise,
    totalTdsPaise: batch.totalTdsPaise,
    tdsNotSet: batch.tdsNotSet === true,
    createdAt: batch.createdAt?.toISOString() ?? new Date().toISOString(),
  };
}

export async function listBatches(): Promise<PayoutBatchInfo[]> {
  const rows = await PayoutBatchModel.find().sort({ month: -1 }).limit(24).lean();
  return rows.map(toBatchInfo);
}

/** PAY-05: the yearly TDS summary (financial year April–March), as CSV. */
export async function tdsSummaryCsv(publisherId: string, financialYear: string): Promise<string> {
  const [start] = financialYear.split('-').map(Number) as [number, number];
  const payouts = await PayoutModel.find({
    publisherId: oid(publisherId),
    status: PayoutStatus.Paid,
    paidAt: trusted({
      $gte: new Date(`${String(start)}-04-01T00:00:00+05:30`),
      $lt: new Date(`${String(start + 1)}-04-01T00:00:00+05:30`),
    }),
  })
    .sort({ paidAt: 1 })
    .lean<Payout[]>();
  const lines = ['Paid on (IST),Payout month,Gross (INR),TDS (INR),Net (INR),UTR'];
  let gross = 0;
  let tds = 0;
  let net = 0;
  for (const payout of payouts) {
    gross += payout.grossPaise;
    tds += payout.tdsPaise;
    net += payout.netPaise;
    lines.push(
      [
        payout.paidAt ? istDayKey(payout.paidAt) : '',
        payout.month,
        (payout.grossPaise / 100).toFixed(2),
        (payout.tdsPaise / 100).toFixed(2),
        (payout.netPaise / 100).toFixed(2),
        payout.utr ?? '',
      ].join(','),
    );
  }
  lines.push(
    [
      'Total',
      `FY ${financialYear}`,
      (gross / 100).toFixed(2),
      (tds / 100).toFixed(2),
      (net / 100).toFixed(2),
      '',
    ].join(','),
  );
  return `\uFEFF${lines.join('\r\n')}\r\n`;
}
