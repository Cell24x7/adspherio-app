import { EarningStage } from '@adspherio/shared';
import { Schema, model, type InferSchemaType, type Types } from 'mongoose';

import { bpsField, microsField, paiseField } from '@/db/fields';

/**
 * Publisher earnings per site per IST day (PAY-01). Estimated during the day from the rollups;
 * finalised after the invalid-traffic review, then included in the month's payout.
 */
const publisherEarningSchema = new Schema(
  {
    publisherId: { type: Schema.Types.ObjectId, ref: 'User', required: true },
    siteId: { type: Schema.Types.ObjectId, ref: 'Site', required: true },
    date: { type: String, required: true, match: /^\d{4}-\d{2}-\d{2}$/ },
    /** `YYYY-MM` (IST), the payout month. */
    month: { type: String, required: true, match: /^\d{4}-\d{2}$/ },
    /** Valid advertiser spend on this site that day. */
    grossRevenueMicros: microsField({ required: true, default: 0 }),
    /** Commission used for this row (settings or the publisher override). */
    commissionBps: bpsField({ required: true }),
    estimatedEarningMicros: microsField({ required: true, default: 0 }),
    /** Removed after review (invalid traffic found later). */
    invalidDeductionMicros: microsField({ required: true, default: 0 }),
    /** Set when finalised, rounded down to whole paise. */
    finalEarningPaise: paiseField(),
    stage: {
      type: String,
      enum: Object.values(EarningStage),
      required: true,
      default: EarningStage.Estimated,
    },
    finalisedAt: { type: Date },
    payoutId: { type: Schema.Types.ObjectId, ref: 'Payout' },
  },
  { collection: 'publisherEarnings', timestamps: true },
);

publisherEarningSchema.index({ siteId: 1, date: 1 }, { unique: true });
publisherEarningSchema.index({ publisherId: 1, month: 1 });
publisherEarningSchema.index({ publisherId: 1, stage: 1, date: 1 });
publisherEarningSchema.index({ month: 1, stage: 1 });
publisherEarningSchema.index({ payoutId: 1 }, { sparse: true });

export type PublisherEarning = InferSchemaType<typeof publisherEarningSchema> & {
  _id: Types.ObjectId;
};
export const PublisherEarningModel = model('PublisherEarning', publisherEarningSchema);
