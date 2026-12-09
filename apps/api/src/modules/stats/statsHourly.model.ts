import { Schema, model, type InferSchemaType, type Types } from 'mongoose';

import { statsDimensionsDefinition, statsMetricsDefinition } from './statsFields';

/** Hourly rollup (TRK-04). `hour` is the UTC start of the hour. Kept forever. */
const statsHourlySchema = new Schema(
  {
    hour: { type: Date, required: true },
    ...statsDimensionsDefinition,
    ...statsMetricsDefinition,
  },
  {
    collection: 'statsHourly',
    versionKey: false,
    timestamps: { createdAt: false, updatedAt: true },
  },
);

statsHourlySchema.index(
  { hour: 1, adId: 1, adUnitId: 1, countryCode: 1, stateCode: 1, device: 1 },
  { unique: true },
);
statsHourlySchema.index({ advertiserId: 1, hour: -1 });
statsHourlySchema.index({ campaignId: 1, hour: -1 });
statsHourlySchema.index({ publisherId: 1, hour: -1 });
statsHourlySchema.index({ siteId: 1, hour: -1 });

export type StatsHourly = InferSchemaType<typeof statsHourlySchema> & { _id: Types.ObjectId };
export const StatsHourlyModel = model('StatsHourly', statsHourlySchema);
