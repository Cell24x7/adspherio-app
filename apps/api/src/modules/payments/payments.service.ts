/**
 * Wallet top-ups (WAL-02, plan 04 M3–M5).
 *
 * create order → Checkout → verify the return (or the webhook) → capturePayment():
 * one transaction credits the wallet, writes the invoice and marks the order captured. A second
 * capture of the same payment (page return + webhook, or a retried webhook) does nothing.
 */
import { randomBytes } from 'node:crypto';

import {
  LedgerEntryType,
  PaymentStatus,
  calculateGst,
  formatINR,
  paise,
  type Checkout,
  type PaymentOrderInfo,
  type TopupQuote,
} from '@adspherio/shared';
import mongoose, { Types, trusted } from 'mongoose';

import { env } from '@/config/env';
import { enqueueBilling } from '@/jobs/queues';
import { badRequest, notFound, unauthorized } from '@/lib/errors';
import { logger } from '@/lib/logger';
import type { RequestContext } from '@/lib/requestContext';
import { AdvertiserProfileModel } from '@/modules/accounts/advertiserProfile.model';
import { audit } from '@/modules/audit/audit.service';
import {
  createInvoiceForPayment,
  gstCodeOf,
  invoiceReadyCompany,
} from '@/modules/billing/invoice.service';
import { InvoiceModel } from '@/modules/billing/invoice.model';
import { notify } from '@/modules/notifications/notification.service';
import { getSettings } from '@/modules/settings/settings.service';
import { UserModel } from '@/modules/users/user.model';
import { postLedgerEntries } from '@/modules/wallet/ledger.service';

import { getGateway, type GatewayPayment } from './gateway';
import { PaymentOrderModel, type PaymentOrder } from './paymentOrder.model';
import { WebhookEventModel } from './webhookEvent.model';

const id = (value: string | Types.ObjectId) => new Types.ObjectId(value.toString());

/** Credit + GST for an advertiser, with the min/max checks (shown before paying). */
export async function quoteTopup(
  advertiserId: string,
  creditPaise: number,
): Promise<TopupQuote & { supplierGstCode: string; customerGstCode: string }> {
  const [business, company, profile] = await Promise.all([
    getSettings('business'),
    invoiceReadyCompany(),
    AdvertiserProfileModel.findOne({ userId: id(advertiserId) })
      .select('address.stateCode')
      .lean(),
  ]);
  if (!profile) throw badRequest('Complete your business profile before adding funds');
  if (creditPaise < business.minTopupPaise) {
    throw badRequest(`The minimum top-up is ${formatINR(paise(business.minTopupPaise))}`, [
      { path: 'creditPaise', message: `At least ${formatINR(paise(business.minTopupPaise))}` },
    ]);
  }
  if (creditPaise > business.maxTopupPaise) {
    throw badRequest(`The maximum top-up is ${formatINR(paise(business.maxTopupPaise))}`, [
      { path: 'creditPaise', message: `At most ${formatINR(paise(business.maxTopupPaise))}` },
    ]);
  }
  const supplierGstCode = gstCodeOf(company.stateCode);
  const customerGstCode = gstCodeOf(profile.address.stateCode);
  const gst = calculateGst({
    taxablePaise: paise(creditPaise),
    rateBps: business.gstRateBps,
    supplierStateGstCode: supplierGstCode,
    customerStateGstCode: customerGstCode,
  });
  return {
    creditPaise,
    taxablePaise: gst.taxablePaise,
    cgstPaise: gst.cgstPaise,
    sgstPaise: gst.sgstPaise,
    igstPaise: gst.igstPaise,
    gstPaise: gst.totalTaxPaise,
    totalPaise: gst.grandTotalPaise,
    gstRateBps: business.gstRateBps,
    type: gst.type,
    supplierGstCode,
    customerGstCode,
  };
}

/** Makes the gateway order and our payment order; returns what Checkout needs. */
export async function createTopup(
  advertiserId: string,
  creditPaise: number,
  ctx: RequestContext,
): Promise<Checkout> {
  const quote = await quoteTopup(advertiserId, creditPaise);
  const user = await UserModel.findById(advertiserId).select('name email phone').lean();
  if (!user) throw unauthorized();
  const gateway = getGateway();
  const receipt = `tp_${Date.now().toString(36)}_${randomBytes(4).toString('hex')}`;
  const order = await gateway.createOrder({
    amountPaise: quote.totalPaise,
    receipt,
    notes: { advertiserId, purpose: 'wallet_topup' },
  });
  await PaymentOrderModel.create({
    advertiserId: id(advertiserId),
    receipt,
    razorpayOrderId: order.id,
    provider: gateway.name,
    status: PaymentStatus.Created,
    statusHistory: [{ status: PaymentStatus.Created, at: new Date(), by: id(advertiserId) }],
    creditPaise: quote.creditPaise,
    gstPaise: quote.gstPaise,
    totalPaise: quote.totalPaise,
    gst: {
      rateBps: quote.gstRateBps,
      type: quote.type,
      cgstPaise: quote.cgstPaise,
      sgstPaise: quote.sgstPaise,
      igstPaise: quote.igstPaise,
      supplierGstCode: quote.supplierGstCode,
      customerGstCode: quote.customerGstCode,
    },
  });
  await audit(ctx, {
    action: 'payment.create_order',
    targetType: 'paymentOrder',
    after: { orderId: order.id, creditPaise: quote.creditPaise, totalPaise: quote.totalPaise },
  });
  const { supplierGstCode: _s, customerGstCode: _c, ...publicQuote } = quote;
  return {
    orderId: order.id,
    provider: gateway.name,
    keyId: gateway.keyId,
    amountPaise: quote.totalPaise,
    currency: 'INR',
    name: 'Adspherio',
    description: `Wallet top-up of ${formatINR(paise(quote.creditPaise))} + GST`,
    prefill: { name: user.name, email: user.email, contact: user.phone ?? null },
    quote: publicQuote,
  };
}

export interface ConfirmedPayment {
  orderId: string;
  paymentId: string;
  amountPaise: number;
  method: string | null;
}

/**
 * Credits the wallet for a captured payment, exactly once (plan 04, M5). Returns the order id.
 * A wrong amount is never credited: it is logged and the order is marked failed for a person to check.
 */
export async function capturePayment(
  payment: ConfirmedPayment,
  ctx: RequestContext,
  now = new Date(),
): Promise<{ credited: boolean; invoiceId: string | null }> {
  const session = await mongoose.startSession();
  let credited = false;
  let invoiceId: string | null = null;
  try {
    await session.withTransaction(async () => {
      credited = false;
      const order = await PaymentOrderModel.findOne({ razorpayOrderId: payment.orderId }).session(
        session,
      );
      if (!order) throw notFound('Payment order not found');
      if (order.status === PaymentStatus.Captured) {
        invoiceId = order.invoiceId?.toString() ?? null;
        return;
      }
      if (payment.amountPaise !== order.totalPaise) {
        logger.error(
          { orderId: payment.orderId, expected: order.totalPaise, got: payment.amountPaise },
          'payment amount does not match the order',
        );
        order.set({
          status: PaymentStatus.Failed,
          failureReason: `Amount mismatch: paid ${payment.amountPaise}, expected ${order.totalPaise}. Check by hand.`,
        });
        order.statusHistory.push({
          status: PaymentStatus.Failed,
          at: now,
          reason: 'amount_mismatch',
        });
        await order.save({ session });
        return;
      }
      const ledger = await postLedgerEntries(
        order.advertiserId,
        [
          {
            type: LedgerEntryType.TopupCredit,
            bucket: 'paid',
            amountPaise: order.creditPaise,
            idempotencyKey: `payment:${payment.paymentId}`,
            description: `Wallet top-up (${order.receipt})`,
            reference: { type: 'payment_order', id: order._id },
          },
        ],
        { session },
      );
      const invoice = await createInvoiceForPayment(order, now, session);
      order.set({
        status: PaymentStatus.Captured,
        razorpayPaymentId: payment.paymentId,
        method: payment.method ?? undefined,
        capturedAt: now,
        ledgerEntryId: ledger.entries[0]?._id,
        invoiceId: invoice._id,
      });
      order.set('failureReason', undefined);
      order.statusHistory.push({ status: PaymentStatus.Captured, at: now });
      await order.save({ session });
      credited = ledger.posted;
      invoiceId = invoice._id.toString();
    });
  } finally {
    await session.endSession();
  }

  if (credited && invoiceId) {
    const order = await PaymentOrderModel.findOne({ razorpayOrderId: payment.orderId })
      .select('advertiserId creditPaise')
      .lean();
    await audit(
      { ...ctx, actorRole: ctx.actorRole },
      {
        action: 'wallet.topup',
        targetType: 'paymentOrder',
        after: {
          orderId: payment.orderId,
          paymentId: payment.paymentId,
          creditPaise: order?.creditPaise,
        },
      },
    );
    if (order) {
      await notify(
        order.advertiserId,
        'money.topup_success',
        { amount: formatINR(paise(order.creditPaise)) },
        { inAppOnly: true },
      );
    }
    if (order) {
      // WAL-05: campaigns paused for an empty wallet run again.
      const { onWalletChanged } = await import('@/modules/events/spend.service');
      await onWalletChanged(order.advertiserId.toString());
    }
    await enqueueBilling({ documentId: invoiceId, kind: 'invoice' }).catch((error: unknown) => {
      // The invoice is saved; its PDF and email can be sent again from the admin side.
      logger.error({ err: error, invoiceId }, 'could not queue the invoice email');
    });
  }
  return { credited, invoiceId };
}

/** Marks a not-yet-captured order as failed (gateway said so). */
export async function failPayment(
  orderId: string,
  reason: string,
  paymentId?: string,
  now = new Date(),
): Promise<void> {
  const order = await PaymentOrderModel.findOneAndUpdate(
    {
      razorpayOrderId: orderId,
      status: trusted({
        $nin: [PaymentStatus.Captured, PaymentStatus.Refunded, PaymentStatus.PartiallyRefunded],
      }),
    },
    {
      $set: {
        status: PaymentStatus.Failed,
        failureReason: reason.slice(0, 500),
        ...(paymentId ? { razorpayPaymentId: paymentId } : {}),
      },
      $push: { statusHistory: { status: PaymentStatus.Failed, at: now, reason: 'gateway' } },
    },
    { new: true },
  ).lean();
  if (order)
    await notify(order.advertiserId, 'money.payment_failed', {
      amount: formatINR(paise(order.totalPaise)),
      reason,
    });
}

/** Checkout return (Razorpay): signature, then the payment itself is fetched and checked. */
export async function verifyCheckout(
  advertiserId: string,
  body: { razorpay_order_id: string; razorpay_payment_id: string; razorpay_signature: string },
  ctx: RequestContext,
): Promise<PaymentOrderInfo> {
  const gateway = getGateway();
  const order = await PaymentOrderModel.findOne({
    razorpayOrderId: body.razorpay_order_id,
    advertiserId: id(advertiserId),
  }).lean();
  if (!order) throw notFound('Payment order not found');
  if (
    !gateway.verifyCheckoutSignature(
      body.razorpay_order_id,
      body.razorpay_payment_id,
      body.razorpay_signature,
    )
  ) {
    await audit(ctx, {
      action: 'payment.bad_signature',
      targetType: 'paymentOrder',
      targetId: order._id,
    });
    throw badRequest('The payment could not be verified');
  }
  let payment: GatewayPayment = await gateway.fetchPayment(body.razorpay_payment_id);
  if (payment.orderId !== body.razorpay_order_id)
    throw badRequest('The payment does not belong to this order');
  if (payment.status === 'authorized')
    payment = await gateway.capture(payment.id, order.totalPaise);
  if (payment.status === 'captured') {
    await capturePayment(
      {
        orderId: payment.orderId,
        paymentId: payment.id,
        amountPaise: payment.amountPaise,
        method: payment.method,
      },
      ctx,
    );
  } else if (payment.status === 'failed') {
    await failPayment(payment.orderId, payment.errorDescription ?? 'Payment failed', payment.id);
  }
  return getOrder(advertiserId, body.razorpay_order_id);
}

/** Local test gateway: "Pay" or "Fail" from the web app's test dialog (plan 04, M4). */
export async function completeTestPayment(
  advertiserId: string,
  orderId: string,
  outcome: 'success' | 'fail',
  ctx: RequestContext,
): Promise<PaymentOrderInfo> {
  if (env.PAYMENTS_PROVIDER !== 'test' || (env.APP_ENV !== 'local' && env.APP_ENV !== 'test'))
    throw notFound();
  const order = await PaymentOrderModel.findOne({
    razorpayOrderId: orderId,
    advertiserId: id(advertiserId),
    provider: 'test',
  }).lean();
  if (!order) throw notFound('Payment order not found');
  const paymentId = `pay_test_${randomBytes(9).toString('base64url')}`;
  if (outcome === 'success')
    await capturePayment(
      { orderId, paymentId, amountPaise: order.totalPaise, method: 'test' },
      ctx,
    );
  else await failPayment(orderId, 'Test payment failed on purpose', paymentId);
  return getOrder(advertiserId, orderId);
}

interface WebhookPayload {
  event?: string;
  payload?: {
    payment?: {
      entity?: {
        id: string;
        order_id: string;
        amount: number;
        status: string;
        method?: string;
        error_description?: string;
      };
    };
    refund?: { entity?: { id: string; payment_id: string; amount: number } };
  };
}

/**
 * Razorpay webhook (plan 04, M3): signature over the raw body, then each event id is handled
 * once. Unknown events are acknowledged and ignored.
 */
export async function handleWebhook(
  rawBody: Buffer,
  signature: string | undefined,
  eventId: string | undefined,
  ctx: RequestContext,
): Promise<{ handled: boolean }> {
  const gateway = getGateway();
  if (!signature || !gateway.verifyWebhookSignature(rawBody, signature))
    throw unauthorized('Bad webhook signature');
  const payload = JSON.parse(rawBody.toString('utf8')) as WebhookPayload;
  const event = payload.event ?? 'unknown';
  const dedupeId =
    eventId ??
    `${event}:${payload.payload?.payment?.entity?.id ?? payload.payload?.refund?.entity?.id ?? 'none'}`;
  try {
    await WebhookEventModel.create({ provider: 'razorpay', eventId: dedupeId, type: event });
  } catch (error) {
    if ((error as { code?: number }).code === 11000) return { handled: false };
    throw error;
  }
  const webhookCtx: RequestContext = { ...ctx, actorRole: 'system' };
  try {
    const payment = payload.payload?.payment?.entity;
    if (event === 'payment.captured' && payment) {
      await capturePayment(
        {
          orderId: payment.order_id,
          paymentId: payment.id,
          amountPaise: payment.amount,
          method: payment.method ?? null,
        },
        webhookCtx,
      );
    } else if (event === 'payment.failed' && payment) {
      await failPayment(
        payment.order_id,
        payment.error_description ?? 'Payment failed',
        payment.id,
      );
    } else if (
      (event === 'refund.processed' || event === 'refund.failed') &&
      payload.payload?.refund?.entity
    ) {
      // WAL-06: a Razorpay refund finished.
      const { onGatewayRefund } = await import('@/modules/refunds/refund.service');
      await onGatewayRefund(
        payload.payload.refund.entity.id,
        event === 'refund.processed' ? 'processed' : 'failed',
        webhookCtx,
      );
    }
    await WebhookEventModel.updateOne(
      { provider: 'razorpay', eventId: dedupeId },
      { $set: { processedAt: new Date() } },
    );
  } catch (error) {
    // Let Razorpay retry: forget the event so the next delivery is processed.
    await WebhookEventModel.deleteOne({ provider: 'razorpay', eventId: dedupeId });
    throw error;
  }
  return { handled: true };
}

function toInfo(
  order: PaymentOrder & { createdAt: Date },
  invoiceNumber: string | null,
): PaymentOrderInfo {
  return {
    id: order._id.toString(),
    orderId: order.razorpayOrderId,
    status: order.status,
    creditPaise: order.creditPaise,
    gstPaise: order.gstPaise,
    totalPaise: order.totalPaise,
    method: order.method ?? null,
    failureReason: order.failureReason ?? null,
    invoiceId: order.invoiceId?.toString() ?? null,
    invoiceNumber,
    createdAt: order.createdAt.toISOString(),
    capturedAt: order.capturedAt?.toISOString() ?? null,
  };
}

export async function getOrder(advertiserId: string, orderId: string): Promise<PaymentOrderInfo> {
  const order = await PaymentOrderModel.findOne({
    razorpayOrderId: orderId,
    advertiserId: id(advertiserId),
  }).lean<PaymentOrder & { createdAt: Date }>();
  if (!order) throw notFound('Payment order not found');
  const invoice = order.invoiceId
    ? await InvoiceModel.findById(order.invoiceId).select('number').lean()
    : null;
  return toInfo(order, invoice?.number ?? null);
}
