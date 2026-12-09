import { Schema, model, type InferSchemaType } from 'mongoose';

export const SETTING_KEYS = ['business', 'company', 'fraud'] as const;
export type SettingKey = (typeof SETTING_KEYS)[number];

/**
 * Admin-editable rules (ADM-05), one document per group:
 * - `business`: commission, GST, minimums, floor prices, payout rules (DEFAULT_SETTINGS)
 * - `company`: seller details printed on invoices (WAL-04)
 * - `fraud`: invalid-traffic thresholds (FRD)
 * `values` is checked by a Zod schema per key in the settings service; every change bumps
 * `version` and writes a settingsHistory row in the same transaction.
 */
const settingSchema = new Schema(
  {
    _id: { type: String, enum: SETTING_KEYS, required: true },
    values: { type: Schema.Types.Mixed, required: true },
    version: { type: Number, required: true, default: 1, min: 1 },
    updatedBy: { type: Schema.Types.ObjectId, ref: 'User' },
  },
  { collection: 'settings', timestamps: true, minimize: false },
);

export type Setting = InferSchemaType<typeof settingSchema>;
export const SettingModel = model('Setting', settingSchema);
