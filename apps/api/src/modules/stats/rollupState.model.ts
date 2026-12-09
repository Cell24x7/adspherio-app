import { Schema, model } from 'mongoose';

/**
 * Where the rollup job has got to (TRK-04, plan 09 R1). Events up to `watermark` are in the
 * rollups. One document per job (`_id: 'events'`).
 */
const rollupStateSchema = new Schema(
  {
    _id: { type: String, required: true },
    watermark: { type: Date, required: true },
    lastRunAt: { type: Date },
    lastEvents: { type: Number, default: 0 },
  },
  { collection: 'rollupState', versionKey: false, _id: false },
);

export const RollupStateModel = model('RollupState', rollupStateSchema);
