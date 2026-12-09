/**
 * Finance centre lists (ADM-07, plan 10 P7): payments and top-ups, the ledger of all wallets and
 * the daily reconciliation results. Each can be exported as CSV (audit logged). Invoices, refunds,
 * KYC and payouts have their own services.
 */
import {
  buildPageMeta,
  type FinanceLedgerItem,
  type FinancePaymentItem,
  type ReconciliationItem,
  type financeListQuerySchema,
} from '@adspherio/shared';
import { Types, trusted } from 'mongoose';
import type { z } from 'zod';

import { AdvertiserProfileModel } from '@/modules/accounts/advertiserProfile.model';
import { PaymentOrderModel } from '@/modules/payments/paymentOrder.model';
import { ReconciliationModel } from '@/modules/stats/reconciliation.model';
import { UserModel } from '@/modules/users/user.model';
import { LedgerEntryModel } from '@/modules/wallet/ledgerEntry.model';

type Query = z.output<typeof financeListQuerySchema>;
const EXPORT_ROWS = 20_000;

const dayStart = (date: string) => new Date(`${date}T00:00:00+05:30`);
const dayEnd = (date: string) => new Date(dayStart(date).getTime() + 86_400_000);

function dateRange(query: Query): Record<string, unknown> | null {
  if (!query.from && !query.to) return null;
  return {
    ...(query.from ? { $gte: dayStart(query.from) } : {}),
    ...(query.to ? { $lt: dayEnd(query.to) } : {}),
  };
}

async function advertisersOf(ids: Types.ObjectId[]) {
  const [users, profiles] = await Promise.all([
    UserModel.find({ _id: trusted({ $in: ids }) })
      .select('name')
      .lean(),
    AdvertiserProfileModel.find({ userId: trusted({ $in: ids }) })
      .select('userId businessName')
      .lean(),
  ]);
  return (id: Types.ObjectId) => {
    const user = users.find((row) => row._id.equals(id));
    if (!user) return null;
    return {
      id: id.toString(),
      name: user.name,
      businessName: profiles.find((row) => row.userId.equals(id))?.businessName ?? null,
    };
  };
}

const csvCell = (value: string | number | null) => {
  if (value === null) return '';
  const text = String(value);
  const safe = typeof value === 'string' && /^[=+\-@]/.test(text) ? `'${text}` : text;
  return /[",\n]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
};
export const toCsv = (header: string[], rows: (string | number | null)[][]) =>
  `\uFEFF${[header, ...rows].map((row) => row.map(csvCell).join(',')).join('\r\n')}\r\n`;
const rupees = (value: number) => (value / 100).toFixed(2);

export async function listPayments(query: Query) {
  const filter: Record<string, unknown> = {};
  const range = dateRange(query);
  if (range) filter.createdAt = trusted(range);
  if (query.status) filter.status = query.status;
  if (query.advertiserId) filter.advertiserId = new Types.ObjectId(query.advertiserId);
  if (query.q)
    filter.receipt = trusted({
      $regex: query.q.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'),
      $options: 'i',
    });
  const limit = query.format === 'csv' ? EXPORT_ROWS : query.limit;
  const skip = query.format === 'csv' ? 0 : (query.page - 1) * query.limit;
  const [rows, total] = await Promise.all([
    PaymentOrderModel.find(filter).sort({ createdAt: -1 }).skip(skip).limit(limit).lean(),
    PaymentOrderModel.countDocuments(filter),
  ]);
  const advertiser = await advertisersOf(rows.map((row) => row.advertiserId));
  const items: FinancePaymentItem[] = rows.map((row) => ({
    id: row._id.toString(),
    receipt: row.receipt,
    advertiser: advertiser(row.advertiserId),
    status: row.status,
    creditPaise: row.creditPaise,
    gstPaise: row.gstPaise,
    totalPaise: row.totalPaise,
    refundedPaise: row.refundedPaise ?? 0,
    method: row.method ?? null,
    razorpayPaymentId: row.razorpayPaymentId ?? null,
    createdAt: (row as { createdAt?: Date }).createdAt?.toISOString() ?? '',
    capturedAt: row.capturedAt?.toISOString() ?? null,
  }));
  return { items, meta: buildPageMeta(query.page, query.limit, total) };
}

export function paymentsCsv(items: FinancePaymentItem[]): string {
  return toCsv(
    [
      'Created',
      'Receipt',
      'Advertiser',
      'Status',
      'Credit (INR)',
      'GST (INR)',
      'Total (INR)',
      'Refunded credit (INR)',
      'Method',
      'Razorpay payment',
      'Captured',
    ],
    items.map((row) => [
      row.createdAt,
      row.receipt,
      row.advertiser?.businessName ?? row.advertiser?.name ?? '',
      row.status,
      rupees(row.creditPaise),
      rupees(row.gstPaise),
      rupees(row.totalPaise),
      rupees(row.refundedPaise),
      row.method,
      row.razorpayPaymentId,
      row.capturedAt,
    ]),
  );
}

export async function listLedger(query: Query) {
  const filter: Record<string, unknown> = {};
  const range = dateRange(query);
  if (range) filter.createdAt = trusted(range);
  if (query.type) filter.type = query.type;
  if (query.advertiserId) filter.advertiserId = new Types.ObjectId(query.advertiserId);
  const limit = query.format === 'csv' ? EXPORT_ROWS : query.limit;
  const skip = query.format === 'csv' ? 0 : (query.page - 1) * query.limit;
  const [rows, total] = await Promise.all([
    LedgerEntryModel.find(filter).sort({ createdAt: -1, _id: -1 }).skip(skip).limit(limit).lean(),
    LedgerEntryModel.countDocuments(filter),
  ]);
  const advertiser = await advertisersOf(rows.map((row) => row.advertiserId));
  const items: FinanceLedgerItem[] = rows.map((row) => ({
    id: row._id.toString(),
    advertiser: advertiser(row.advertiserId),
    type: row.type,
    bucket: row.bucket,
    amountPaise: row.amountPaise,
    balanceAfterPaise: row.balanceAfter
      ? row.balanceAfter.paidPaise + row.balanceAfter.promoPaise - row.balanceAfter.heldPaise
      : null,
    description: row.description,
    createdAt: (row as { createdAt?: Date }).createdAt?.toISOString() ?? '',
  }));
  return { items, meta: buildPageMeta(query.page, query.limit, total) };
}

export function ledgerCsv(items: FinanceLedgerItem[]): string {
  return toCsv(
    [
      'When',
      'Advertiser',
      'Type',
      'Bucket',
      'Amount (INR)',
      'Available after (INR)',
      'Description',
    ],
    items.map((row) => [
      row.createdAt,
      row.advertiser?.businessName ?? row.advertiser?.name ?? '',
      row.type,
      row.bucket,
      rupees(row.amountPaise),
      row.balanceAfterPaise === null ? null : rupees(row.balanceAfterPaise),
      row.description,
    ]),
  );
}

export async function listReconciliations(query: Query) {
  const filter: Record<string, unknown> = {};
  if (query.from || query.to)
    filter.date = trusted({
      ...(query.from ? { $gte: query.from } : {}),
      ...(query.to ? { $lte: query.to } : {}),
    });
  if (query.status === 'failed') filter.ok = false;
  const [rows, total] = await Promise.all([
    ReconciliationModel.find(filter)
      .sort({ date: -1 })
      .skip((query.page - 1) * query.limit)
      .limit(query.limit)
      .lean(),
    ReconciliationModel.countDocuments(filter),
  ]);
  const items: ReconciliationItem[] = rows.map((row) => ({
    date: row.date,
    ok: row.ok,
    checks: row.checks.map((check) => ({
      name: check.name,
      expected: check.expected,
      actual: check.actual,
      tolerance: check.tolerance,
      unit: check.unit,
      ok: check.ok,
    })),
  }));
  return { items, meta: buildPageMeta(query.page, query.limit, total) };
}
