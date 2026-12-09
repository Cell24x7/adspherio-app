import { Schema, model, type InferSchemaType, type Types } from 'mongoose';

import { countField } from '@/db/fields';

/**
 * Ad requests per unit per IST day (TRK-04, plan 09 R3). Requests carry no ad, so they cannot go
 * into the ad-keyed rollups; the ad server counts them in Redis and the rollup job copies them
 * here. Used for fill rate. Kept forever.
 */
const unitStatsDailySchema = new Schema(
  {
    date: { type: String, required: true, match: /^\d{4}-\d{2}-\d{2}$/ },
    adUnitId: { type: Schema.Types.ObjectId, ref: 'AdUnit', required: true },
    siteId: { type: Schema.Types.ObjectId, ref: 'Site', required: true },
    publisherId: { type: Schema.Types.ObjectId, ref: 'User', required: true },
    /** Requests from valid traffic on the right domain. */
    requests: countField(),
    /** Answered with a paid ad. */
    filled: countField(),
    /** Answered with a house ad. */
    house: countField(),
  },
  {
    collection: 'unitStatsDaily',
    versionKey: false,
    timestamps: { createdAt: false, updatedAt: true },
  },
);

unitStatsDailySchema.index({ date: 1, adUnitId: 1 }, { unique: true });
unitStatsDailySchema.index({ publisherId: 1, date: -1 });
unitStatsDailySchema.index({ siteId: 1, date: -1 });

export type UnitStatsDaily = InferSchemaType<typeof unitStatsDailySchema> & { _id: Types.ObjectId };
export const UnitStatsDailyModel = model('UnitStatsDaily', unitStatsDailySchema);
