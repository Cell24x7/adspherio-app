import { RefundStatus } from '@adspherio/shared';
import { Schema, model, type InferSchemaType, type Types } from 'mongoose';

import { paiseField, statusChangeSchema } from '@/db/fields';

/**
 * Refund of unused paid balance (WAL-06). The amount is held in the wallet (`refund_hold`) while
 * waiting. It is paid back to the original Razorpay payments (split across them if needed) or by
 * manual bank transfer with a reference.
 */
const refundSchema = new Schema(
  {
    advertiserId: { type: Schema.Types.ObjectId, ref: 'User', required: true },
    amountPaise: paiseField({ required: true, min: 1 }),
    reason: { type: String, required: true, maxlength: 1_000 },
    status: {
      type: String,
      enum: Object.values(RefundStatus),
      required: true,
      default: RefundStatus.Requested,
    },
    statusHistory: { type: [statusChangeSchema], default: [] },
    method: { type: String, enum: ['razorpay', 'manual_bank'] },
    allocations: {
      type: [
        new Schema(
          {
            paymentOrderId: { type: Schema.Types.ObjectId, ref: 'PaymentOrder', required: true },
            amountPaise: paiseField({ required: true, min: 1 }),
            razorpayRefundId: { type: String },
            status: { type: String, enum: ['pending', 'processed', 'failed'], required: true },
          },
          { _id: false },
        ),
      ],
      default: [],
    },
    /** UTR or bank reference for a manual refund. */
    manualReference: { type: String, maxlength: 100 },
    rejectionReason: { type: String, maxlength: 1_000 },
    reviewedBy: { type: Schema.Types.ObjectId, ref: 'User' },
    reviewedAt: { type: Date },
    holdLedgerEntryId: { type: Schema.Types.ObjectId, ref: 'LedgerEntry' },
    debitLedgerEntryId: { type: Schema.Types.ObjectId, ref: 'LedgerEntry' },
    creditNoteIds: { type: [{ type: Schema.Types.ObjectId, ref: 'CreditNote' }], default: [] },
    completedAt: { type: Date },
  },
  { collection: 'refunds', timestamps: true },
);

refundSchema.index({ advertiserId: 1, createdAt: -1 });
refundSchema.index({ status: 1, createdAt: 1 });
refundSchema.index({ 'allocations.razorpayRefundId': 1 }, { sparse: true });

export type Refund = InferSchemaType<typeof refundSchema> & { _id: Types.ObjectId };
export const RefundModel = model('Refund', refundSchema);
