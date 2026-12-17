/** Advertiser wallet screens (WAL-03) and admin adjustments (WAL-07). */
import { randomUUID } from 'node:crypto';

import {
  CampaignStatus,
  LEDGER_ENTRY_LABELS,
  LedgerEntryType,
  buildPageMeta,
  endOfIstDay,
  formatINR,
  paise,
  startOfIstDay,
  type LedgerItem,
  type PageMeta,
  type WalletAdjustmentRequest,
  type WalletSummary,
} from '@adspherio/shared';
import { Types, trusted, type QueryFilter } from 'mongoose';

import { badRequest, notFound } from '@/lib/errors';
import type { RequestContext } from '@/lib/requestContext';
import { CSV_BOM, csvCell } from '@/modules/admin/adminUsers.service';
import { audit } from '@/modules/audit/audit.service';
import { CampaignModel } from '@/modules/campaigns/campaign.model';
import { UserModel } from '@/modules/users/user.model';

import { LedgerEntryModel, type LedgerEntry } from './ledgerEntry.model';
import { availableOf, postLedgerEntries, type LedgerLine } from './ledger.service';
import { WalletModel } from './wallet.model';

const id = (value: string | Types.ObjectId) => new Types.ObjectId(value.toString());

export async function walletSummary(advertiserId: string): Promise<WalletSummary> {
  const [wallet, campaigns] = await Promise.all([
    WalletModel.findOne({ advertiserId: id(advertiserId) }).lean(),
    CampaignModel.find({
      advertiserId: id(advertiserId),
      status: trusted({ $in: [CampaignStatus.Active, CampaignStatus.Scheduled] }),
    })
      .select('dailyBudgetPaise')
      .lean(),
  ]);
  const balances = {
    paidPaise: wallet?.paidPaise ?? 0,
    promoPaise: wallet?.promoPaise ?? 0,
    heldPaise: wallet?.heldPaise ?? 0,
  };
  const available = availableOf(balances);
  const { socialRefundReservePaise } = await import('@/modules/social/social.wallet');
  const socialReserve = await socialRefundReservePaise(advertiserId);
  const dailyTotal = campaigns.reduce((sum, campaign) => sum + (campaign.dailyBudgetPaise ?? 0), 0);
  return {
    availablePaise: available,
    ...balances,
    // Less what social campaigns keep back (plan 17 security fixes M5), as the refund checks.
    refundablePaise: Math.max(0, balances.paidPaise - balances.heldPaise - socialReserve),
    reservedTodayPaise: Math.min(dailyTotal, available),
    lowBalanceAlertPaise: wallet?.lowBalanceAlertPaise ?? null,
  };
}

export async function setLowBalanceAlert(
  advertiserId: string,
  amount: number | null,
  ctx: RequestContext,
): Promise<WalletSummary> {
  await WalletModel.updateOne(
    { advertiserId: id(advertiserId) },
    amount === null
      ? {
          $unset: { lowBalanceAlertPaise: 1, lowBalanceNotifiedAt: 1 },
          $setOnInsert: { advertiserId: id(advertiserId) },
        }
      : {
          $set: { lowBalanceAlertPaise: amount },
          $unset: { lowBalanceNotifiedAt: 1 },
          $setOnInsert: { advertiserId: id(advertiserId) },
        },
    { upsert: true },
  );
  await audit(ctx, {
    action: 'wallet.set_alert',
    targetType: 'wallet',
    targetId: advertiserId,
    after: { lowBalanceAlertPaise: amount },
  });
  return walletSummary(advertiserId);
}

export interface LedgerFilter {
  type?: LedgerEntryType | undefined;
  from?: string | undefined;
  to?: string | undefined;
}

function ledgerQuery(advertiserId: string, filter: LedgerFilter): QueryFilter<LedgerEntry> {
  const query: QueryFilter<LedgerEntry> = { advertiserId: id(advertiserId) };
  if (filter.type) query.type = filter.type;
  if (filter.from || filter.to) {
    query.createdAt = trusted({
      ...(filter.from ? { $gte: startOfIstDay(new Date(`${filter.from}T12:00:00+05:30`)) } : {}),
      ...(filter.to ? { $lte: endOfIstDay(new Date(`${filter.to}T12:00:00+05:30`)) } : {}),
    });
  }
  return query;
}

function toItem(entry: LedgerEntry & { createdAt: Date }): LedgerItem {
  const after = entry.balanceAfter;
  return {
    id: entry._id.toString(),
    type: entry.type,
    bucket: entry.bucket,
    amountPaise: entry.amountPaise,
    balanceAfterPaise: after.paidPaise + after.promoPaise - after.heldPaise,
    description: entry.description,
    createdAt: entry.createdAt.toISOString(),
  };
}

export async function listLedger(
  advertiserId: string,
  filter: LedgerFilter & { page: number; limit: number },
): Promise<{ items: LedgerItem[]; meta: PageMeta }> {
  const query = ledgerQuery(advertiserId, filter);
  const [rows, total] = await Promise.all([
    LedgerEntryModel.find(query)
      .sort({ createdAt: -1, _id: -1 })
      .skip((filter.page - 1) * filter.limit)
      .limit(filter.limit)
      .lean<(LedgerEntry & { createdAt: Date })[]>(),
    LedgerEntryModel.countDocuments(query),
  ]);
  return { items: rows.map(toItem), meta: buildPageMeta(filter.page, filter.limit, total) };
}

const rupees = (paise: number) => (paise / 100).toFixed(2);

/** Transaction history as CSV (WAL-03), newest first, max 20,000 rows. */
export async function ledgerCsv(advertiserId: string, filter: LedgerFilter): Promise<string> {
  const rows = await LedgerEntryModel.find(ledgerQuery(advertiserId, filter))
    .sort({ createdAt: -1, _id: -1 })
    .limit(20_000)
    .lean<(LedgerEntry & { createdAt: Date })[]>();
  const header = [
    'date_utc',
    'type',
    'description',
    'bucket',
    'amount_inr',
    'balance_after_inr',
    'entry_id',
  ];
  const lines = rows.map((row) => {
    const item = toItem(row);
    return [
      item.createdAt,
      LEDGER_ENTRY_LABELS[item.type],
      item.description,
      item.bucket,
      rupees(item.amountPaise),
      rupees(item.balanceAfterPaise),
      item.id,
    ]
      .map(csvCell)
      .join(',');
  });
  return `${CSV_BOM}${[header.map(csvCell).join(','), ...lines].join('\r\n')}\r\n`;
}

/**
 * Admin credit or debit (WAL-07, plan 04 M11). Promotional and goodwill credits go to the promo
 * bucket (not refundable, no GST invoice); corrections choose the bucket and direction.
 */
export async function adjustWallet(
  advertiserId: string,
  input: WalletAdjustmentRequest & { bucket: 'paid' | 'promo' },
  ctx: RequestContext,
  idempotencyKey: string = randomUUID(),
): Promise<WalletSummary> {
  if (!Types.ObjectId.isValid(advertiserId)) throw notFound('Advertiser not found');
  const user = await UserModel.findById(advertiserId).select('role').lean();
  if (!user || user.role !== 'advertiser') throw notFound('Advertiser not found');
  const credit = input.direction === 'credit';
  if (input.kind !== 'correction' && !credit)
    throw badRequest('Promotional and goodwill adjustments can only add credit');
  const bucket = input.kind === 'correction' ? input.bucket : 'promo';
  const type =
    input.kind === 'promotional'
      ? LedgerEntryType.PromoCredit
      : credit
        ? LedgerEntryType.AdjustmentCredit
        : LedgerEntryType.AdjustmentDebit;
  const label = {
    promotional: 'Promotional credit',
    goodwill: 'Goodwill credit',
    correction: credit ? 'Correction (credit)' : 'Correction (debit)',
  }[input.kind];
  const line: LedgerLine = {
    type,
    bucket,
    amountPaise: credit ? input.amountPaise : -input.amountPaise,
    idempotencyKey: `adjust:${idempotencyKey}`,
    description: `${label}: ${input.reason}`,
    reference: { type: 'adjustment', id: new Types.ObjectId() },
    ...(ctx.actorId ? { createdBy: ctx.actorId } : {}),
  };
  const before = await walletSummary(advertiserId);
  const result = await postLedgerEntries(advertiserId, [line]);
  // A repeated request (same Idempotency-Key) changed nothing, so nothing is audited again.
  if (!result.posted) return walletSummary(advertiserId);
  await audit(ctx, {
    action: 'wallet.adjust',
    targetType: 'user',
    targetId: advertiserId,
    before: { paidPaise: before.paidPaise, promoPaise: before.promoPaise },
    after: {
      ...result.balances,
      kind: input.kind,
      direction: input.direction,
      bucket,
      amountPaise: input.amountPaise,
    },
    note: input.reason,
  });
  // NTF-03: the advertiser is told about every admin adjustment.
  const { notify } = await import('@/modules/notifications/notification.service');
  await notify(advertiserId, 'money.wallet_adjusted', {
    amount: formatINR(paise(input.amountPaise)),
    direction: input.direction,
    reason: input.reason,
  });
  // WAL-05: a credit can resume paused campaigns; a debit can empty the wallet.
  const { onWalletChanged } = await import('@/modules/events/spend.service');
  await onWalletChanged(advertiserId.toString());
  return walletSummary(advertiserId);
}
