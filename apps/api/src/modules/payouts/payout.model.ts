import { PayoutMethod, PayoutStatus } from '@adspherio/shared';
import { Schema, model, type InferSchemaType, type Types } from 'mongoose';

import { paiseField, statusChangeSchema, storedFileSchema } from '@/db/fields';

/**
 * Monthly payout to one publisher (PAY-03, PAY-04). Phase 1: the admin pays by bank or UPI by
 * hand and records the UTR. The destination is a masked copy taken from KYC at creation.
 */
const payoutSchema = new Schema(
  {
    publisherId: { type: Schema.Types.ObjectId, ref: 'User', required: true },
    payoutBatchId: { type: Schema.Types.ObjectId, ref: 'PayoutBatch' },
    /** Earnings month, `YYYY-MM`. */
    month: { type: String, required: true, match: /^\d{4}-\d{2}$/ },
    grossPaise: paiseField({ required: true }),
    /** TDS withheld (rate: confirm with the CA). */
    tdsPaise: paiseField({ required: true, default: 0 }),
    netPaise: paiseField({ required: true }),
    method: { type: String, enum: Object.values(PayoutMethod), required: true },
    destination: {
      type: new Schema(
        {
          /** For example `HDFC ••••1234` or `ra****@okicici`. */
          masked: { type: String, required: true, maxlength: 100 },
          ifsc: { type: String, uppercase: true },
        },
        { _id: false },
      ),
      required: true,
    },
    status: {
      type: String,
      enum: Object.values(PayoutStatus),
      required: true,
      default: PayoutStatus.Pending,
    },
    statusHistory: { type: [statusChangeSchema], default: [] },
    utr: { type: String, trim: true, maxlength: 50 },
    paidAt: { type: Date },
    failureReason: { type: String, maxlength: 1_000 },
    /** Payout statement PDF (PAY-05), private bucket. */
    statement: { type: storedFileSchema },
  },
  { collection: 'payouts', timestamps: true },
);

payoutSchema.index({ publisherId: 1, month: 1 }, { unique: true });
payoutSchema.index({ publisherId: 1, createdAt: -1 });
payoutSchema.index({ status: 1, createdAt: 1 });
payoutSchema.index({ payoutBatchId: 1 }, { sparse: true });

export type Payout = InferSchemaType<typeof payoutSchema> & { _id: Types.ObjectId };
export const PayoutModel = model('Payout', payoutSchema);
