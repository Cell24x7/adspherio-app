import { AiReviewVerdict } from '@adspherio/shared';
import { Schema, model, type InferSchemaType, type Types } from 'mongoose';

import { AI_USAGE_TTL_DAYS } from './aiUsage.model';

/**
 * A reviewer's decision on an ad that had a current AI note (plan 16 A11): approve + `looks_ok`
 * or reject + `needs_attention` is agreement. The admin AI page shows the rate per IST week.
 * No personal data; kept as long as the usage log (180 days).
 */
const aiReviewOutcomeSchema = new Schema(
  {
    adId: { type: Schema.Types.ObjectId, ref: 'Ad', required: true },
    verdict: { type: String, enum: Object.values(AiReviewVerdict), required: true },
    decision: { type: String, enum: ['approved', 'rejected'], required: true },
    agreed: { type: Boolean, required: true },
    /** The note was made in test mode (sample answers): left out of the rate. */
    testMode: { type: Boolean, required: true },
    /** True for a change to an approved ad. */
    change: { type: Boolean, required: true },
    decidedAt: { type: Date, required: true },
    /** IST Monday of the decision's week, YYYY-MM-DD. */
    week: { type: String, required: true, match: /^\d{4}-\d{2}-\d{2}$/ },
    expiresAt: { type: Date, required: true },
  },
  { collection: 'aiReviewOutcomes', versionKey: false },
);

aiReviewOutcomeSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });
aiReviewOutcomeSchema.index({ week: 1 });

export type AiReviewOutcome = InferSchemaType<typeof aiReviewOutcomeSchema> & {
  _id: Types.ObjectId;
};
export const AiReviewOutcomeModel = model('AiReviewOutcome', aiReviewOutcomeSchema);
export { AI_USAGE_TTL_DAYS as AI_REVIEW_OUTCOME_TTL_DAYS };
