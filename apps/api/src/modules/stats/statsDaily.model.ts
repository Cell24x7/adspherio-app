import { Schema, model, type InferSchemaType, type Types } from 'mongoose';

import { statsDimensionsDefinition, statsMetricsDefinition } from './statsFields';

/**
 * Daily rollup (TRK-04). `date` is the IST day as `YYYY-MM-DD`, so "today" matches what Indian
 * users see. Adds city and OS to the hourly dimensions. Kept forever.
 */
const statsDailySchema = new Schema(
  {
    date: { type: String, required: true, match: /^\d{4}-\d{2}-\d{2}$/ },
    ...statsDimensionsDefinition,
    cityCode: { type: String, required: true, default: '' },
    os: { type: String, required: true, default: 'other' },
    ...statsMetricsDefinition,
  },
  {
    collection: 'statsDaily',
    versionKey: false,
    timestamps: { createdAt: false, updatedAt: true },
  },
);

statsDailySchema.index(
  { date: 1, adId: 1, adUnitId: 1, countryCode: 1, stateCode: 1, cityCode: 1, device: 1, os: 1 },
  { unique: true },
);
statsDailySchema.index({ advertiserId: 1, date: -1 });
statsDailySchema.index({ campaignId: 1, date: -1 });
statsDailySchema.index({ publisherId: 1, date: -1 });
statsDailySchema.index({ siteId: 1, date: -1 });
statsDailySchema.index({ date: -1 });

export type StatsDaily = InferSchemaType<typeof statsDailySchema> & { _id: Types.ObjectId };
export const StatsDailyModel = model('StatsDaily', statsDailySchema);
