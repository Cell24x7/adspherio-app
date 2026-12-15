import { LedgerEntryType } from '@adspherio/shared';
import { Schema, model, type InferSchemaType, type Types } from 'mongoose';

import { makeImmutable, paiseField } from '@/db/fields';

export const LEDGER_REFERENCE_TYPES = [
  'payment_order',
  'spend_batch',
  'ivt_reversal',
  'refund',
  'adjustment',
  /** Instagram, Facebook or Google spend and its service fee (plan 17 S9); id = the campaign. */
  'social_spend',
] as const;

/**
 * Wallet ledger (WAL-01). Never edited or deleted (decision E4): a mistake is fixed by a new
 * entry. `amountPaise` is signed (credit > 0, debit < 0) and changes one bucket: `paid`, `promo`
 * or `held`. `idempotencyKey` (for example `payment:<razorpayPaymentId>`) stops double entries.
 */
const ledgerEntrySchema = new Schema(
  {
    walletId: { type: Schema.Types.ObjectId, ref: 'Wallet', required: true },
    advertiserId: { type: Schema.Types.ObjectId, ref: 'User', required: true },
    type: { type: String, enum: Object.values(LedgerEntryType), required: true },
    bucket: { type: String, enum: ['paid', 'promo', 'held'], required: true },
    amountPaise: paiseField({ required: true, signed: true }),
    /** Wallet buckets right after this entry (for statements and the balance check). */
    balanceAfter: {
      type: new Schema(
        {
          paidPaise: paiseField({ required: true }),
          promoPaise: paiseField({ required: true }),
          heldPaise: paiseField({ required: true }),
        },
        { _id: false },
      ),
      required: true,
    },
    idempotencyKey: { type: String, required: true, maxlength: 200 },
    reference: {
      type: new Schema(
        {
          type: { type: String, enum: LEDGER_REFERENCE_TYPES, required: true },
          id: { type: Schema.Types.ObjectId, required: true },
        },
        { _id: false },
      ),
    },
    description: { type: String, required: true, maxlength: 300 },
    /** Admin who made a manual adjustment (WAL-07). Empty for system entries. */
    createdBy: { type: Schema.Types.ObjectId, ref: 'User' },
  },
  { collection: 'ledgerEntries', timestamps: { createdAt: true, updatedAt: false } },
);

ledgerEntrySchema.index({ idempotencyKey: 1 }, { unique: true });
ledgerEntrySchema.index({ advertiserId: 1, createdAt: -1 });
ledgerEntrySchema.index({ advertiserId: 1, type: 1, createdAt: -1 });
ledgerEntrySchema.index({ walletId: 1, createdAt: 1 });
ledgerEntrySchema.index({ 'reference.type': 1, 'reference.id': 1 });
makeImmutable(ledgerEntrySchema, 'ledgerEntries');

export type LedgerEntry = InferSchemaType<typeof ledgerEntrySchema> & { _id: Types.ObjectId };
export const LedgerEntryModel = model('LedgerEntry', ledgerEntrySchema);
