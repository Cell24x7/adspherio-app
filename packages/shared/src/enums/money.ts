import { z } from 'zod';

/** Wallet ledger entry types. Entries are never edited or deleted. */
export const LedgerEntryType = {
  TopupCredit: 'topup_credit',
  PromoCredit: 'promo_credit',
  SpendDebit: 'spend_debit',
  IvtReversalCredit: 'ivt_reversal_credit',
  RefundHold: 'refund_hold',
  RefundHoldRelease: 'refund_hold_release',
  RefundDebit: 'refund_debit',
  AdjustmentCredit: 'adjustment_credit',
  AdjustmentDebit: 'adjustment_debit',
  /** Instagram, Facebook or Google spend charged from the wallet (M15, plan 17 S9). */
  ChannelSpendDebit: 'channel_spend_debit',
  /** Adspherio's service fee on that spend (`socialServiceFeeBps`, plan 17 S9). */
  ServiceFeeDebit: 'service_fee_debit',
  /**
   * Instagram, Facebook or Google spend given back when the channel's final number for a day is
   * lower than what was charged (plan 17 security fixes M4). Credits the paid bucket.
   */
  ChannelSpendCorrection: 'channel_spend_correction',
  /** The service fee on that difference, given back with it. */
  ServiceFeeCorrection: 'service_fee_correction',
} as const;
export type LedgerEntryType = (typeof LedgerEntryType)[keyof typeof LedgerEntryType];
export const LedgerEntryTypeSchema = z.enum(LedgerEntryType);

/** Payment gateway order/payment status. */
export const PaymentStatus = {
  Created: 'created',
  Pending: 'pending',
  Captured: 'captured',
  Failed: 'failed',
  Refunded: 'refunded',
  PartiallyRefunded: 'partially_refunded',
} as const;
export type PaymentStatus = (typeof PaymentStatus)[keyof typeof PaymentStatus];
export const PaymentStatusSchema = z.enum(PaymentStatus);

/** Advertiser refund request status. */
export const RefundStatus = {
  Requested: 'requested',
  Approved: 'approved',
  Processing: 'processing',
  Completed: 'completed',
  Rejected: 'rejected',
  Failed: 'failed',
} as const;
export type RefundStatus = (typeof RefundStatus)[keyof typeof RefundStatus];
export const RefundStatusSchema = z.enum(RefundStatus);

/** Publisher KYC status. */
export const KycStatus = {
  NotSubmitted: 'not_submitted',
  PendingReview: 'pending_review',
  Approved: 'approved',
  Rejected: 'rejected',
} as const;
export type KycStatus = (typeof KycStatus)[keyof typeof KycStatus];
export const KycStatusSchema = z.enum(KycStatus);

/** How a publisher is paid. */
export const PayoutMethod = {
  BankTransfer: 'bank_transfer',
  Upi: 'upi',
} as const;
export type PayoutMethod = (typeof PayoutMethod)[keyof typeof PayoutMethod];
export const PayoutMethodSchema = z.enum(PayoutMethod);

/** Publisher payout status. */
export const PayoutStatus = {
  Pending: 'pending',
  Approved: 'approved',
  Processing: 'processing',
  Paid: 'paid',
  Failed: 'failed',
  OnHold: 'on_hold',
  Rejected: 'rejected',
} as const;
export type PayoutStatus = (typeof PayoutStatus)[keyof typeof PayoutStatus];
export const PayoutStatusSchema = z.enum(PayoutStatus);

/** Stage of a publisher earning. */
export const EarningStage = {
  Estimated: 'estimated',
  Finalised: 'finalised',
  Available: 'available',
  Paid: 'paid',
  OnHold: 'on_hold',
} as const;
export type EarningStage = (typeof EarningStage)[keyof typeof EarningStage];
export const EarningStageSchema = z.enum(EarningStage);
