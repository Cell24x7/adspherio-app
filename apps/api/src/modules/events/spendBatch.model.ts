import { Schema, model, type InferSchemaType } from 'mongoose';

/**
 * One billing batch (TRK-03, plan 07 G11). The id is written on every event it claims. `done` is
 * set in the same transaction as the wallet debits and earnings, so a batch run twice changes
 * nothing.
 */
const spendBatchSchema = new Schema(
  {
    _id: { type: String, required: true },
    status: { type: String, enum: ['claimed', 'done'], required: true, default: 'claimed' },
    /** Events up to this time were claimed. */
    cutoff: { type: Date, required: true },
    events: { type: Number, required: true, default: 0 },
    /** Totals, for checks. */
    chargedPaise: { type: Number, required: true, default: 0 },
    campaigns: { type: Number, required: true, default: 0 },
    /** Charged micros of the claimed events (TRK-05 checks these against the debits). */
    eventMicros: { type: Number, required: true, default: 0 },
    /** Charges the wallets could not pay (over-delivery, never billed). */
    shortfallMicros: { type: Number, required: true, default: 0 },
    doneAt: { type: Date },
  },
  { collection: 'spendBatches', timestamps: true, _id: false },
);

spendBatchSchema.index({ status: 1, createdAt: 1 });
spendBatchSchema.index({ createdAt: 1 }, { expireAfterSeconds: 90 * 86_400 });

export type SpendBatch = InferSchemaType<typeof spendBatchSchema>;
export const SpendBatchModel = model('SpendBatch', spendBatchSchema);
