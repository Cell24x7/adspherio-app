import { Schema, model, type InferSchemaType } from 'mongoose';

/** Result of one daily money check (TRK-05, plan 09 R12). One row per IST day; kept forever. */
const checkSchema = new Schema(
  {
    name: { type: String, required: true },
    expected: { type: Number, required: true },
    actual: { type: Number, required: true },
    /** Allowed difference (rounding carries, over-delivery). */
    tolerance: { type: Number, required: true },
    unit: { type: String, enum: ['micros', 'paise'], required: true },
    ok: { type: Boolean, required: true },
  },
  { _id: false },
);

const reconciliationSchema = new Schema(
  {
    date: { type: String, required: true, match: /^\d{4}-\d{2}-\d{2}$/ },
    checks: { type: [checkSchema], default: [] },
    ok: { type: Boolean, required: true },
  },
  { collection: 'reconciliations', timestamps: true },
);

reconciliationSchema.index({ date: 1 }, { unique: true });

export type Reconciliation = InferSchemaType<typeof reconciliationSchema>;
export const ReconciliationModel = model('Reconciliation', reconciliationSchema);
