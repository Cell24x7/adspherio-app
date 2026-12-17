import { z } from 'zod';

import { LedgerEntryTypeSchema, PaymentStatusSchema } from '../enums/money';
import { isoDateSchema, paiseSchema } from './common';
import { paginationQuerySchema } from './pagination';

/** Labels for the transaction history (WAL-03). */
export const LEDGER_ENTRY_LABELS = {
  topup_credit: 'Wallet top-up',
  promo_credit: 'Promotional credit',
  spend_debit: 'Ad spend',
  ivt_reversal_credit: 'Invalid traffic refund',
  refund_hold: 'Refund requested (on hold)',
  refund_hold_release: 'Refund hold released',
  refund_debit: 'Refund paid',
  adjustment_credit: 'Adjustment (credit)',
  adjustment_debit: 'Adjustment (debit)',
  channel_spend_debit: 'Instagram, Facebook or Google ad spend',
  service_fee_debit: 'Service fee',
  channel_spend_correction: 'Instagram, Facebook or Google spend corrected',
  service_fee_correction: 'Service fee corrected',
} as const;

export const walletSummarySchema = z.object({
  availablePaise: z.number(),
  paidPaise: z.number(),
  promoPaise: z.number(),
  heldPaise: z.number(),
  /** Paid credit that can be refunded (paid − held). */
  refundablePaise: z.number(),
  /** Most that running campaigns may spend today (shown only). */
  reservedTodayPaise: z.number(),
  lowBalanceAlertPaise: z.number().nullable(),
});
export type WalletSummary = z.infer<typeof walletSummarySchema>;

export const ledgerItemSchema = z.object({
  id: z.string(),
  type: LedgerEntryTypeSchema,
  bucket: z.enum(['paid', 'promo', 'held']),
  amountPaise: z.number(),
  balanceAfterPaise: z.number(),
  description: z.string(),
  createdAt: z.string(),
});
export type LedgerItem = z.infer<typeof ledgerItemSchema>;

export const ledgerQuerySchema = paginationQuerySchema.pick({ page: true, limit: true }).extend({
  type: LedgerEntryTypeSchema.optional(),
  from: isoDateSchema.optional(),
  to: isoDateSchema.optional(),
});
export type LedgerQuery = z.input<typeof ledgerQuerySchema>;

export const lowBalanceAlertRequestSchema = z.strictObject({
  /** Empty = no alert. */
  lowBalanceAlertPaise: paiseSchema.nullable(),
});

// --- WAL-02: top-ups ---

export const createTopupRequestSchema = z.strictObject({
  /** Wallet credit wanted (GST is added on top). */
  creditPaise: paiseSchema.min(100, 'Enter an amount'),
});
export type CreateTopupRequest = z.input<typeof createTopupRequestSchema>;

export const topupQuoteSchema = z.object({
  creditPaise: z.number(),
  taxablePaise: z.number(),
  cgstPaise: z.number(),
  sgstPaise: z.number(),
  igstPaise: z.number(),
  gstPaise: z.number(),
  totalPaise: z.number(),
  gstRateBps: z.number(),
  type: z.enum(['intra', 'inter']),
});
export type TopupQuote = z.infer<typeof topupQuoteSchema>;

export const checkoutSchema = z.object({
  orderId: z.string(),
  provider: z.enum(['razorpay', 'test']),
  /** Razorpay public key id (razorpay only). */
  keyId: z.string().nullable(),
  amountPaise: z.number(),
  currency: z.literal('INR'),
  name: z.string(),
  description: z.string(),
  prefill: z.object({ name: z.string(), email: z.string(), contact: z.string().nullable() }),
  quote: topupQuoteSchema,
});
export type Checkout = z.infer<typeof checkoutSchema>;

export const verifyPaymentRequestSchema = z.strictObject({
  razorpay_order_id: z.string().min(5).max(60),
  razorpay_payment_id: z.string().min(5).max(60),
  razorpay_signature: z.string().regex(/^[a-f0-9]{64}$/),
});

export const paymentOrderSchema = z.object({
  id: z.string(),
  orderId: z.string(),
  status: PaymentStatusSchema,
  creditPaise: z.number(),
  gstPaise: z.number(),
  totalPaise: z.number(),
  method: z.string().nullable(),
  failureReason: z.string().nullable(),
  invoiceId: z.string().nullable(),
  invoiceNumber: z.string().nullable(),
  createdAt: z.string(),
  capturedAt: z.string().nullable(),
});
export type PaymentOrderInfo = z.infer<typeof paymentOrderSchema>;

// --- WAL-04: invoices ---

export const invoiceItemSchema = z.object({
  id: z.string(),
  number: z.string(),
  issuedAt: z.string(),
  taxablePaise: z.number(),
  cgstPaise: z.number(),
  sgstPaise: z.number(),
  igstPaise: z.number(),
  totalPaise: z.number(),
  buyerName: z.string(),
  advertiserId: z.string(),
});
export type InvoiceItem = z.infer<typeof invoiceItemSchema>;

export const invoiceQuerySchema = paginationQuerySchema
  .pick({ page: true, limit: true, q: true })
  .extend({
    from: isoDateSchema.optional(),
    to: isoDateSchema.optional(),
  });

// --- WAL-07: admin adjustments ---

export const ADJUSTMENT_KINDS = ['promotional', 'goodwill', 'correction'] as const;
export const walletAdjustmentRequestSchema = z
  .strictObject({
    kind: z.enum(ADJUSTMENT_KINDS),
    direction: z.enum(['credit', 'debit']),
    /** Corrections choose the bucket; promotional and goodwill credits always go to promo. */
    bucket: z.enum(['paid', 'promo']).default('promo'),
    amountPaise: paiseSchema.min(1, 'Enter an amount'),
    reason: z.string().trim().min(5, 'Give a reason (at least 5 characters)').max(500),
  })
  .refine((value) => value.kind === 'correction' || value.direction === 'credit', {
    path: ['direction'],
    message: 'Promotional and goodwill adjustments can only add credit',
  });
export type WalletAdjustmentRequest = z.input<typeof walletAdjustmentRequestSchema>;
