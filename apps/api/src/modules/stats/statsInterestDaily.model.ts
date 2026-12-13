import { INTEREST_NONE, INTEREST_SLUGS } from '@adspherio/shared';
import { Schema, model, type InferSchemaType, type Types } from 'mongoose';

import { statsMetricsDefinition } from './statsFields';

/**
 * Per-interest daily totals (INT-02, plan 14 I11). Kept apart from `statsDaily`, where the interest
 * in the key would multiply the rows. Every event with an ad is counted here (events without an
 * interest as `none`), so the rows of a day add up to the `statsDaily` totals. The interest is the
 * page's, never the visitor's (I13). `requests` stays 0: requests are counted per unit.
 */
const statsInterestDailySchema = new Schema(
  {
    date: { type: String, required: true, match: /^\d{4}-\d{2}-\d{2}$/ },
    advertiserId: { type: Schema.Types.ObjectId, ref: 'User', required: true },
    campaignId: { type: Schema.Types.ObjectId, ref: 'Campaign', required: true },
    adId: { type: Schema.Types.ObjectId, ref: 'Ad', required: true },
    publisherId: { type: Schema.Types.ObjectId, ref: 'User', required: true },
    siteId: { type: Schema.Types.ObjectId, ref: 'Site', required: true },
    adUnitId: { type: Schema.Types.ObjectId, ref: 'AdUnit', required: true },
    interest: { type: String, required: true, enum: [...INTEREST_SLUGS, INTEREST_NONE] },
    ...statsMetricsDefinition,
  },
  {
    collection: 'statsInterestDaily',
    versionKey: false,
    timestamps: { createdAt: false, updatedAt: true },
  },
);

statsInterestDailySchema.index({ date: 1, adId: 1, adUnitId: 1, interest: 1 }, { unique: true });
statsInterestDailySchema.index({ advertiserId: 1, date: -1 });
statsInterestDailySchema.index({ campaignId: 1, date: -1 });
statsInterestDailySchema.index({ publisherId: 1, date: -1 });
statsInterestDailySchema.index({ siteId: 1, date: -1 });
// Estimated reach reads the interest share of the units in scope (plan 14 I12).
statsInterestDailySchema.index({ adUnitId: 1, date: -1 });

export type StatsInterestDaily = InferSchemaType<typeof statsInterestDailySchema> & {
  _id: Types.ObjectId;
};
export const StatsInterestDailyModel = model('StatsInterestDaily', statsInterestDailySchema);
