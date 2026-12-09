/** M8 (plan 10): refunds, KYC, payouts and the finance centre. Money in paise. */
import { z } from 'zod';

import {
  KycStatusSchema,
  PayoutMethodSchema,
  PayoutStatusSchema,
  RefundStatusSchema,
} from '../enums/money';
import { paginationQuerySchema } from './pagination';

const objectId = z.string().regex(/^[a-f0-9]{24}$/);
const reason = z.string().trim().min(5, 'Give a reason (at least 5 characters)').max(1_000);

// --- WAL-06: refunds ---

export const refundRequestSchema = z.strictObject({
  amountPaise: z.number().int().min(100, 'At least ₹1').max(1_000_000_000_00),
  reason: z.string().trim().min(10, 'Tell us why (at least 10 characters)').max(1_000),
});
export type RefundRequest = z.input<typeof refundRequestSchema>;

export const REFUND_METHODS = ['razorpay', 'manual_bank'] as const;
export const refundApproveSchema = z.strictObject({ method: z.enum(REFUND_METHODS) });
export const refundRejectSchema = z.strictObject({ reason });
export const refundCompleteSchema = z.strictObject({
  reference: z.string().trim().min(4, 'Enter the UTR or bank reference').max(100),
});
export const refundListQuerySchema = paginationQuerySchema
  .pick({ page: true, limit: true })
  .extend({
    status: RefundStatusSchema.optional(),
    advertiserId: objectId.optional(),
  });

export interface RefundInfo {
  id: string;
  advertiser: { id: string; name: string; email: string; businessName: string | null } | null;
  amountPaise: number;
  reason: string;
  status: z.infer<typeof RefundStatusSchema>;
  method: (typeof REFUND_METHODS)[number] | null;
  allocations: {
    paymentOrderId: string;
    receipt: string | null;
    amountPaise: number;
    status: string;
  }[];
  manualReference: string | null;
  rejectionReason: string | null;
  creditNotes: { id: string; number: string }[];
  createdAt: string;
  reviewedAt: string | null;
  completedAt: string | null;
}

// --- PAY-02, PAY-03: KYC and payout method ---

export const PAN_PATTERN = /^[A-Z]{5}[0-9]{4}[A-Z]$/;
export const IFSC_PATTERN = /^[A-Z]{4}0[A-Z0-9]{6}$/;
export const UPI_PATTERN = /^[a-zA-Z0-9._-]{2,256}@[a-zA-Z][a-zA-Z0-9.-]{1,64}$/;

const upper = z.string().trim().toUpperCase();

export const kycSubmitSchema = z
  .strictObject({
    panNumber: upper.regex(PAN_PATTERN, 'PAN looks like ABCDE1234F'),
    panName: z.string().trim().min(2, 'Name as on the PAN card').max(100),
    gstin: upper.regex(/^[0-9A-Z]{15}$/, 'GSTIN has 15 letters and digits').optional(),
    bank: z
      .strictObject({
        holderName: z.string().trim().min(2).max(100),
        accountNumber: z
          .string()
          .trim()
          .regex(/^\d{9,18}$/, 'Account numbers have 9 to 18 digits'),
        accountNumberAgain: z.string().trim(),
        ifsc: upper.regex(IFSC_PATTERN, 'IFSC looks like HDFC0001234'),
      })
      .refine((bank) => bank.accountNumber === bank.accountNumberAgain, {
        path: ['accountNumberAgain'],
        message: 'The account numbers do not match',
      })
      .optional(),
    upiId: z.string().trim().regex(UPI_PATTERN, 'UPI IDs look like name@bank').optional(),
    preferredMethod: PayoutMethodSchema,
    /** Storage keys from the upload flow (purpose kyc_document). */
    documents: z
      .array(
        z.strictObject({
          type: z.enum(['pan_card', 'cancelled_cheque', 'gst_certificate', 'other']),
          fileKey: z.string().min(5).max(300),
        }),
      )
      .max(6)
      .default([]),
  })
  .refine((value) => value.bank || value.upiId, {
    path: ['bank'],
    message: 'Add a bank account or a UPI ID',
  })
  .refine(
    (value) =>
      value.preferredMethod === 'bank_transfer' ? Boolean(value.bank) : Boolean(value.upiId),
    {
      path: ['preferredMethod'],
      message: 'Add the details for the method you choose',
    },
  );
export type KycSubmitRequest = z.input<typeof kycSubmitSchema>;

export const payoutMethodSchema = z.strictObject({ preferredMethod: PayoutMethodSchema });
export const kycRejectSchema = z.strictObject({ reason });
export const kycListQuerySchema = paginationQuerySchema.pick({ page: true, limit: true }).extend({
  status: KycStatusSchema.optional(),
});

export interface KycInfo {
  status: z.infer<typeof KycStatusSchema>;
  pan: { last4: string; name: string } | null;
  gstin: string | null;
  bank: { accountLast4: string; ifsc: string; holderName: string; bankName: string | null } | null;
  upi: { masked: string } | null;
  preferredMethod: z.infer<typeof PayoutMethodSchema> | null;
  documents: { type: string; uploadedAt: string }[];
  submittedAt: string | null;
  reviewedAt: string | null;
  rejectionNote: string | null;
}

export interface AdminKycItem extends KycInfo {
  userId: string;
  publisher: { name: string; email: string; displayName: string | null };
  /** Another account with the same PAN (blind index match). */
  samePanElsewhere: boolean;
}

export interface IfscInfo {
  ifsc: string;
  bank: string;
  branch: string;
  city: string | null;
}

// --- PAY-04, PAY-05: payouts ---

export const payoutListQuerySchema = paginationQuerySchema
  .pick({ page: true, limit: true })
  .extend({
    status: PayoutStatusSchema.optional(),
    month: z
      .string()
      .regex(/^\d{4}-\d{2}$/)
      .optional(),
    publisherId: objectId.optional(),
  });
export const payoutHoldSchema = z.strictObject({ reason });
export const payoutRejectSchema = z.strictObject({ reason });
export const payoutPaidSchema = z.strictObject({
  utr: z.string().trim().min(6, 'Enter the UTR or UPI reference').max(50),
  paidAt: z.iso.datetime().optional(),
});
export const payoutFailedSchema = z.strictObject({ reason });
export const payoutBatchCreateSchema = z.strictObject({
  month: z.string().regex(/^\d{4}-\d{2}$/),
});

export interface PayoutInfo {
  id: string;
  publisher: { id: string; name: string; email: string; displayName: string | null } | null;
  month: string;
  grossPaise: number;
  tdsPaise: number;
  netPaise: number;
  method: z.infer<typeof PayoutMethodSchema>;
  destination: string;
  status: z.infer<typeof PayoutStatusSchema>;
  utr: string | null;
  paidAt: string | null;
  failureReason: string | null;
  /** Earnings months the payout covers. */
  periods: string[];
  createdAt: string;
}

export interface PayoutBatchInfo {
  id: string;
  month: string;
  status: string;
  payoutCount: number;
  totalNetPaise: number;
  totalTdsPaise: number;
  /** TDS rate was not set in settings when the batch was made. */
  tdsNotSet: boolean;
  createdAt: string;
}

export interface PublisherBalances {
  /** Estimated (this month and months still in their hold period). */
  pendingPaise: number;
  /** Final and not yet in a payout. */
  availablePaise: number;
  /** In a payout that is not paid yet. */
  inPayoutPaise: number;
  onHoldPaise: number;
  paidPaise: number;
  thresholdPaise: number;
  nextPayoutDay: number;
  kycStatus: z.infer<typeof KycStatusSchema>;
  earningsHold: boolean;
}

// --- ADM-07: finance centre ---

export const financeListQuerySchema = paginationQuerySchema
  .pick({ page: true, limit: true, q: true })
  .extend({
    from: z
      .string()
      .regex(/^\d{4}-\d{2}-\d{2}$/)
      .optional(),
    to: z
      .string()
      .regex(/^\d{4}-\d{2}-\d{2}$/)
      .optional(),
    status: z.string().trim().max(40).optional(),
    type: z.string().trim().max(40).optional(),
    advertiserId: objectId.optional(),
    format: z.enum(['json', 'csv']).default('json'),
  });

export interface FinancePaymentItem {
  id: string;
  receipt: string;
  advertiser: { id: string; name: string; businessName: string | null } | null;
  status: string;
  creditPaise: number;
  gstPaise: number;
  totalPaise: number;
  refundedPaise: number;
  method: string | null;
  razorpayPaymentId: string | null;
  createdAt: string;
  capturedAt: string | null;
}

export interface FinanceLedgerItem {
  id: string;
  advertiser: { id: string; name: string; businessName: string | null } | null;
  type: string;
  bucket: string;
  amountPaise: number;
  balanceAfterPaise: number | null;
  description: string;
  createdAt: string;
}

export interface ReconciliationItem {
  date: string;
  ok: boolean;
  checks: {
    name: string;
    expected: number;
    actual: number;
    tolerance: number;
    unit: string;
    ok: boolean;
  }[];
}
