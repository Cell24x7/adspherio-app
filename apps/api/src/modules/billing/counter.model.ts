import { Schema, model, type InferSchemaType } from 'mongoose';

/**
 * Gap-free number series (WAL-04). `_id` names the series, for example `invoice:2026-27` or
 * `credit_note:2026-27`. Incremented with `$inc` inside the same transaction that writes the
 * invoice, so an aborted payment never uses up a number.
 */
const counterSchema = new Schema(
  {
    _id: { type: String, required: true },
    seq: { type: Number, required: true, default: 0, min: 0 },
  },
  { collection: 'counters', timestamps: { createdAt: false, updatedAt: true } },
);

export type Counter = InferSchemaType<typeof counterSchema>;
export const CounterModel = model('Counter', counterSchema);
