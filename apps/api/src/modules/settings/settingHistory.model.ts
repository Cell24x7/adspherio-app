import { Schema, model, type InferSchemaType, type Types } from 'mongoose';

import { makeImmutable } from '@/db/fields';

import { SETTING_KEYS } from './setting.model';

/** One row per settings change (who, when, the values before and after). Never edited. */
const settingHistorySchema = new Schema(
  {
    key: { type: String, enum: SETTING_KEYS, required: true },
    version: { type: Number, required: true, min: 1 },
    before: { type: Schema.Types.Mixed },
    after: { type: Schema.Types.Mixed, required: true },
    changedBy: { type: Schema.Types.ObjectId, ref: 'User' },
    note: { type: String, maxlength: 2_000 },
  },
  {
    collection: 'settingsHistory',
    timestamps: { createdAt: true, updatedAt: false },
    minimize: false,
  },
);

settingHistorySchema.index({ key: 1, version: -1 }, { unique: true });
makeImmutable(settingHistorySchema, 'settingsHistory');

export type SettingHistory = InferSchemaType<typeof settingHistorySchema> & { _id: Types.ObjectId };
export const SettingHistoryModel = model('SettingHistory', settingHistorySchema);
