/**
 * Advertiser refunds (WAL-06, plan 10 P1–P2). The amount is held while waiting; on completion the
 * paid credit is debited, the hold released, and a credit note issued per invoice. Razorpay
 * refunds return the credit plus its GST to the original payments (newest first).
 */
import {
  LedgerEntryType,
  PaymentStatus,
  RefundStatus,
  calculateGst,
  formatINR,
  paise,
  type RefundInfo,
} from '@adspherio/shared';
import { Types, trusted } from 'mongoose';

import { enqueueBilling } from '@/jobs/queues';
import { badRequest, conflict, notFound } from '@/lib/errors';
import { logger } from '@/lib/logger';
import type { RequestContext } from '@/lib/requestContext';
import { AdvertiserProfileModel } from '@/modules/accounts/advertiserProfile.model';
import { audit } from '@/modules/audit/audit.service';
import { CreditNoteModel } from '@/modules/billing/creditNote.model';
import { InvoiceModel } from '@/modules/billing/invoice.model';
import { issueCreditNote } from '@/modules/billing/invoice.service';
import { onWalletChanged } from '@/modules/events/spend.service';
import { notify, notifyAdmins } from '@/modules/notifications/notification.service';
import { getGateway } from '@/modules/payments/gateway';
import { PaymentOrderModel } from '@/modules/payments/paymentOrder.model';
import { UserModel } from '@/modules/users/user.model';
import { inTransaction, postLedgerEntries } from '@/modules/wallet/ledger.service';
import { WalletModel } from '@/modules/wallet/wallet.model';

import { RefundModel, type Refund } from './refund.model';

const OPEN: RefundStatus[] = [
  RefundStatus.Requested,
  RefundStatus.Approved,
  RefundStatus.Processing,
];
const oid = (id: string | Types.ObjectId) => new Types.ObjectId(id.toString());
const rupees = (amount: number) => formatINR(paise(amount));

function history(status: string, ctx: RequestContext, note?: string) {
  return {
    status,
    at: new Date(),
    ...(ctx.actorId ? { by: oid(ctx.actorId) } : {}),
    ...(note ? { note } : {}),
  };
}

async function load(id: string): Promise<Refund> {
  if (!Types.ObjectId.isValid(id)) throw notFound('Refund not found');
  const refund = await RefundModel.findById(id).lean<Refund>();
  if (!refund) throw notFound('Refund not found');
  return refund;
}

/** WAL-06: the advertiser asks for unused paid credit back. */
export async function requestRefund(
  advertiserId: string,
  input: { amountPaise: number; reason: string },
  ctx: RequestContext,
): Promise<RefundInfo> {
  const id = oid(advertiserId);
  if (await RefundModel.exists({ advertiserId: id, status: trusted({ $in: OPEN }) }))
    throw conflict('You already have a refund in progress');
  const wallet = await WalletModel.findOne({ advertiserId: id }).lean();
  // Plan 17 security fixes M5: paid credit kept for Instagram, Facebook and Google spend that is
  // reserved for today or not pulled yet cannot be refunded.
  const { socialRefundReservePaise } = await import('@/modules/social/social.wallet');
  const refundable = wallet
    ? wallet.paidPaise - wallet.heldPaise - (await socialRefundReservePaise(id))
    : 0;
  if (input.amountPaise > refundable)
    throw badRequest(`You can get back at most ${rupees(Math.max(0, refundable))}`, [
      { path: 'amountPaise', message: 'More than your refundable balance' },
    ]);

  const refundId = new Types.ObjectId();
  const posted = await postLedgerEntries(id, [
    {
      type: LedgerEntryType.RefundHold,
      bucket: 'held',
      amountPaise: input.amountPaise,
      idempotencyKey: `refund:${refundId.toString()}:hold`,
      description: 'Refund requested (on hold)',
      reference: { type: 'refund', id: refundId },
      ...(ctx.actorId ? { createdBy: ctx.actorId } : {}),
    },
  ]);
  await RefundModel.create({
    _id: refundId,
    advertiserId: id,
    amountPaise: input.amountPaise,
    reason: input.reason,
    status: RefundStatus.Requested,
    statusHistory: [history(RefundStatus.Requested, ctx)],
    holdLedgerEntryId: posted.entries[0]?._id,
  });
  await audit(ctx, {
    action: 'refund.request',
    targetType: 'refund',
    targetId: refundId,
    after: { amountPaise: input.amountPaise },
    note: input.reason,
  });
  await notify(id, 'money.refund_requested', { amount: rupees(input.amountPaise) });
  const user = await UserModel.findById(id).select('name').lean();
  await notifyAdmins('admin.refund_requested', {
    advertiser: user?.name ?? 'An advertiser',
    amount: rupees(input.amountPaise),
  });
  await onWalletChanged(advertiserId);
  return toInfo(await load(refundId.toString()));
}

/** Spreads the amount over captured payments, newest first (P2). Pure planning, no writes. */
async function allocate(refund: Refund) {
  const orders = await PaymentOrderModel.find({
    advertiserId: refund.advertiserId,
    status: trusted({ $in: [PaymentStatus.Captured, PaymentStatus.PartiallyRefunded] }),
  })
    .sort({ capturedAt: -1, _id: -1 })
    .lean();
  let left = refund.amountPaise;
  const parts: { paymentOrderId: Types.ObjectId; amountPaise: number; status: 'pending' }[] = [];
  for (const order of orders) {
    if (left <= 0) break;
    const room = order.creditPaise - (order.refundedPaise ?? 0);
    if (room <= 0) continue;
    const take = Math.min(room, left);
    parts.push({ paymentOrderId: order._id, amountPaise: take, status: 'pending' });
    left -= take;
  }
  return { parts, uncovered: left };
}

/** Admin: approve with a method. Razorpay refunds start at once; manual ones wait for a UTR. */
export async function approveRefund(
  id: string,
  method: 'razorpay' | 'manual_bank',
  ctx: RequestContext,
): Promise<RefundInfo> {
  const refund = await load(id);
  if (refund.status !== RefundStatus.Requested)
    throw conflict('Only a requested refund can be approved');
  const { parts, uncovered } = await allocate(refund);
  if (method === 'razorpay' && uncovered > 0)
    throw badRequest(
      `${rupees(uncovered)} of this refund was not paid through Razorpay. Refund it by bank transfer instead`,
    );
  const moved = await RefundModel.updateOne(
    { _id: refund._id, status: RefundStatus.Requested },
    {
      $set: {
        status: RefundStatus.Processing,
        method,
        allocations: parts,
        reviewedAt: new Date(),
        ...(ctx.actorId ? { reviewedBy: oid(ctx.actorId) } : {}),
      },
      $push: {
        statusHistory: {
          $each: [history(RefundStatus.Approved, ctx), history(RefundStatus.Processing, ctx)],
        },
      },
    },
  );
  if (moved.modifiedCount !== 1)
    throw conflict('This refund changed in the meantime. Reload and try again');
  await notify(refund.advertiserId, 'money.refund_approved', {
    amount: rupees(refund.amountPaise),
    method,
  });
  await audit(ctx, {
    action: 'refund.approve',
    targetType: 'refund',
    targetId: refund._id,
    before: { status: refund.status },
    after: { status: RefundStatus.Processing, method },
  });

  if (method === 'razorpay') {
    const gateway = getGateway();
    for (const [index, part] of parts.entries()) {
      const order = await PaymentOrderModel.findById(part.paymentOrderId).lean();
      const invoice = await InvoiceModel.findOne({ paymentOrderId: part.paymentOrderId }).lean();
      if (!order?.razorpayPaymentId || !invoice) {
        await failRefund(id, 'A payment of this refund has no Razorpay payment or invoice', ctx);
        return toInfo(await load(id));
      }
      // The credit note reverses the GST too, so the payer gets credit + GST back.
      const gst = calculateGst({
        taxablePaise: paise(part.amountPaise),
        rateBps: invoice.gstRateBps,
        supplierStateGstCode: invoice.seller.gstStateCode,
        ...(invoice.buyer.gstStateCode ? { customerStateGstCode: invoice.buyer.gstStateCode } : {}),
      });
      try {
        const result = await gateway.refund(order.razorpayPaymentId, gst.grandTotalPaise, {
          refund: refund._id.toString(),
        });
        await RefundModel.updateOne(
          { _id: refund._id },
          {
            $set: {
              [`allocations.${String(index)}.razorpayRefundId`]: result.id,
              [`allocations.${String(index)}.status`]:
                result.status === 'processed' ? 'processed' : 'pending',
            },
          },
        );
        if (result.status === 'failed') throw new Error('Razorpay refused the refund');
      } catch (error) {
        logger.error({ err: error, refundId: id }, 'razorpay refund failed');
        await failRefund(
          id,
          error instanceof Error ? error.message : 'Razorpay refund failed',
          ctx,
        );
        return toInfo(await load(id));
      }
    }
    await completeIfDone(id, ctx);
  }
  return toInfo(await load(id));
}

/** Admin: manual bank refunds are completed with the bank reference. */
export async function completeManualRefund(
  id: string,
  reference: string,
  ctx: RequestContext,
): Promise<RefundInfo> {
  const refund = await load(id);
  if (refund.status !== RefundStatus.Processing || refund.method !== 'manual_bank')
    throw conflict('Only a manual refund in processing can be completed');
  await RefundModel.updateOne(
    { _id: refund._id },
    { $set: { manualReference: reference, 'allocations.$[].status': 'processed' } },
  );
  await complete(refund._id, ctx);
  return toInfo(await load(id));
}

/** Completes the refund once every Razorpay part has been processed. */
async function completeIfDone(id: string, ctx: RequestContext): Promise<void> {
  const refund = await load(id);
  if (refund.status !== RefundStatus.Processing) return;
  if (refund.allocations.every((part) => part.status === 'processed'))
    await complete(refund._id, ctx);
}

/** Ledger debit and hold release, credit notes and payment totals, in one transaction. */
async function complete(refundId: Types.ObjectId, ctx: RequestContext): Promise<void> {
  const now = new Date();
  const creditNoteIds: Types.ObjectId[] = [];
  let advertiserId = '';
  await inTransaction(async (session) => {
    creditNoteIds.length = 0;
    const refund = await RefundModel.findById(refundId).session(session).lean<Refund>();
    if (!refund || refund.status !== RefundStatus.Processing) return;
    advertiserId = refund.advertiserId.toString();
    await postLedgerEntries(
      refund.advertiserId,
      [
        {
          type: LedgerEntryType.RefundDebit,
          bucket: 'paid',
          amountPaise: -refund.amountPaise,
          idempotencyKey: `refund:${refundId.toString()}:debit`,
          description: 'Refund paid',
          reference: { type: 'refund', id: refundId },
        },
        {
          type: LedgerEntryType.RefundHoldRelease,
          bucket: 'held',
          amountPaise: -refund.amountPaise,
          idempotencyKey: `refund:${refundId.toString()}:release`,
          description: 'Refund hold released',
          reference: { type: 'refund', id: refundId },
        },
      ],
      { session },
    );
    for (const part of refund.allocations) {
      const invoice = await InvoiceModel.findOne({ paymentOrderId: part.paymentOrderId })
        .session(session)
        .lean();
      if (invoice) {
        const note = await issueCreditNote(
          {
            invoiceId: invoice._id,
            refundId,
            taxablePaise: part.amountPaise,
            reason: refund.reason.slice(0, 300),
          },
          now,
          session,
        );
        creditNoteIds.push(note._id);
      }
      const order = await PaymentOrderModel.findById(part.paymentOrderId).session(session);
      if (order) {
        order.refundedPaise = (order.refundedPaise ?? 0) + part.amountPaise;
        order.status =
          order.refundedPaise >= order.creditPaise
            ? PaymentStatus.Refunded
            : PaymentStatus.PartiallyRefunded;
        await order.save({ session });
      }
    }
    await RefundModel.updateOne(
      { _id: refundId },
      {
        $set: { status: RefundStatus.Completed, completedAt: now, creditNoteIds },
        $push: { statusHistory: history(RefundStatus.Completed, ctx) },
      },
      { session },
    );
  });
  if (!advertiserId) return;
  for (const noteId of creditNoteIds) {
    await enqueueBilling({ documentId: noteId.toString(), kind: 'credit_note' }).catch(
      (error: unknown) => logger.error({ err: error }, 'could not queue the credit note email'),
    );
  }
  const refund = await load(refundId.toString());
  await audit(ctx, {
    action: 'refund.complete',
    targetType: 'refund',
    targetId: refundId,
    after: { status: 'completed' },
  });
  await notify(advertiserId, 'money.refund_completed', { amount: rupees(refund.amountPaise) });
  await onWalletChanged(advertiserId);
}

async function releaseHold(refund: Refund, key: string): Promise<void> {
  await postLedgerEntries(refund.advertiserId, [
    {
      type: LedgerEntryType.RefundHoldRelease,
      bucket: 'held',
      amountPaise: -refund.amountPaise,
      idempotencyKey: `refund:${refund._id.toString()}:${key}`,
      description: 'Refund hold released',
      reference: { type: 'refund', id: refund._id },
    },
  ]);
}

export async function rejectRefund(
  id: string,
  reason: string,
  ctx: RequestContext,
): Promise<RefundInfo> {
  const refund = await load(id);
  if (refund.status !== RefundStatus.Requested)
    throw conflict('Only a requested refund can be rejected');
  const moved = await RefundModel.updateOne(
    { _id: refund._id, status: RefundStatus.Requested },
    {
      $set: {
        status: RefundStatus.Rejected,
        rejectionReason: reason,
        reviewedAt: new Date(),
        ...(ctx.actorId ? { reviewedBy: oid(ctx.actorId) } : {}),
      },
      $push: { statusHistory: history(RefundStatus.Rejected, ctx, reason) },
    },
  );
  if (moved.modifiedCount !== 1)
    throw conflict('This refund changed in the meantime. Reload and try again');
  await releaseHold(refund, 'release');
  await audit(ctx, {
    action: 'refund.reject',
    targetType: 'refund',
    targetId: refund._id,
    note: reason,
  });
  await notify(refund.advertiserId, 'money.refund_rejected', {
    amount: rupees(refund.amountPaise),
    reason,
  });
  await onWalletChanged(refund.advertiserId.toString());
  return toInfo(await load(id));
}

/** A refund that cannot be paid: the money goes back to the wallet. */
export async function failRefund(id: string, reason: string, ctx: RequestContext): Promise<void> {
  const refund = await load(id);
  if (refund.status !== RefundStatus.Processing) return;
  if (
    refund.allocations.some((part) => part.status === 'processed') &&
    refund.method === 'razorpay'
  ) {
    // Part of it already went back to the payer: an admin must settle the rest by hand.
    logger.error({ refundId: id }, 'refund failed after a part was processed');
  }
  await RefundModel.updateOne(
    { _id: refund._id, status: RefundStatus.Processing },
    {
      $set: { status: RefundStatus.Failed },
      $push: { statusHistory: history(RefundStatus.Failed, ctx, reason) },
    },
  );
  await releaseHold(refund, 'release');
  await audit(ctx, {
    action: 'refund.fail',
    targetType: 'refund',
    targetId: refund._id,
    note: reason,
  });
  await notify(refund.advertiserId, 'money.refund_failed', { amount: rupees(refund.amountPaise) });
  await onWalletChanged(refund.advertiserId.toString());
}

/** Razorpay webhook `refund.processed` / `refund.failed` (or an admin "check again"). */
export async function onGatewayRefund(
  razorpayRefundId: string,
  status: 'processed' | 'failed',
  ctx: RequestContext,
): Promise<void> {
  const refund = await RefundModel.findOne({
    'allocations.razorpayRefundId': razorpayRefundId,
  }).lean<Refund>();
  if (!refund) return;
  if (status === 'failed') {
    await failRefund(refund._id.toString(), 'Razorpay could not complete the refund', ctx);
    return;
  }
  await RefundModel.updateOne(
    { _id: refund._id, 'allocations.razorpayRefundId': razorpayRefundId },
    { $set: { 'allocations.$.status': 'processed' } },
  );
  await completeIfDone(refund._id.toString(), ctx);
}

/** Admin: ask Razorpay again for refunds still pending (a missed webhook). */
export async function refreshRefund(id: string, ctx: RequestContext): Promise<RefundInfo> {
  const refund = await load(id);
  const gateway = getGateway();
  for (const part of refund.allocations) {
    if (part.status !== 'pending' || !part.razorpayRefundId) continue;
    const result = await gateway.fetchRefund(part.razorpayRefundId);
    if (result.status === 'processed' || result.status === 'failed')
      await onGatewayRefund(part.razorpayRefundId, result.status, ctx);
  }
  return toInfo(await load(id));
}

// --- Lists ---

export async function toInfo(refund: Refund): Promise<RefundInfo> {
  const [user, profile, orders, notes] = await Promise.all([
    UserModel.findById(refund.advertiserId).select('name email').lean(),
    AdvertiserProfileModel.findOne({ userId: refund.advertiserId }).select('businessName').lean(),
    PaymentOrderModel.find({
      _id: trusted({ $in: refund.allocations.map((part) => part.paymentOrderId) }),
    })
      .select('receipt')
      .lean(),
    CreditNoteModel.find({ _id: trusted({ $in: refund.creditNoteIds }) })
      .select('number')
      .lean(),
  ]);
  const at = (value: Date | null | undefined) => value?.toISOString() ?? null;
  return {
    id: refund._id.toString(),
    advertiser: user
      ? {
          id: user._id.toString(),
          name: user.name,
          email: user.email,
          businessName: profile?.businessName ?? null,
        }
      : null,
    amountPaise: refund.amountPaise,
    reason: refund.reason,
    status: refund.status,
    method: refund.method ?? null,
    allocations: refund.allocations.map((part) => ({
      paymentOrderId: part.paymentOrderId.toString(),
      receipt: orders.find((order) => order._id.equals(part.paymentOrderId))?.receipt ?? null,
      amountPaise: part.amountPaise,
      status: part.status,
    })),
    manualReference: refund.manualReference ?? null,
    rejectionReason: refund.rejectionReason ?? null,
    creditNotes: notes.map((note) => ({ id: note._id.toString(), number: note.number })),
    createdAt:
      (refund as { createdAt?: Date }).createdAt?.toISOString() ?? new Date().toISOString(),
    reviewedAt: at(refund.reviewedAt),
    completedAt: at(refund.completedAt),
  };
}

export async function listRefunds(filter: {
  page: number;
  limit: number;
  status?: string | undefined;
  advertiserId?: string | undefined;
}) {
  const query: Record<string, unknown> = {};
  if (filter.status) query.status = filter.status;
  if (filter.advertiserId) query.advertiserId = oid(filter.advertiserId);
  const [rows, total] = await Promise.all([
    RefundModel.find(query)
      .sort({ createdAt: -1 })
      .skip((filter.page - 1) * filter.limit)
      .limit(filter.limit)
      .lean<Refund[]>(),
    RefundModel.countDocuments(query),
  ]);
  return { items: await Promise.all(rows.map(toInfo)), total };
}
