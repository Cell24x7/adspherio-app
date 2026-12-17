import { SOCIAL_HOLD_REASONS, SocialChannel } from '@adspherio/shared';
import { Schema, model, type InferSchemaType, type Types } from 'mongoose';

import { paiseField } from '@/db/fields';

/**
 * A day's Instagram, Facebook or Google charge held for an admin's review instead of being
 * taken from the wallet (plan 17 security fixes M3, L6): the channel reported more than twice the
 * campaign's channel daily budget, or the charge would pass the campaign's total budget. What
 * fits under the limit is charged; the rest waits here. One per campaign and day.
 *
 * - `open`: waiting. Admins are told when it is opened (and when it grows from approved).
 * - `approved`: an admin approved spend up to `approvedSpendPaise`; the next pull charges it.
 * - `dismissed`: never charged beyond the limit (Adspherio absorbs it or recovers it from the
 *   channel).
 */
const socialChargeHoldSchema = new Schema(
  {
    date: { type: String, required: true, match: /^\d{4}-\d{2}-\d{2}$/ },
    campaignId: { type: Schema.Types.ObjectId, ref: 'Campaign', required: true },
    advertiserId: { type: Schema.Types.ObjectId, ref: 'User', required: true },
    channel: { type: String, enum: Object.values(SocialChannel), required: true },
    reason: { type: String, enum: SOCIAL_HOLD_REASONS, required: true },
    /** The day's spend the channel reported (whole paise, without the fee). */
    wantedSpendPaise: paiseField({ required: true }),
    /** The most that could be charged without a review (spend, without the fee). */
    limitSpendPaise: paiseField({ required: true }),
    /** Spend + fee not charged. */
    heldPaise: paiseField({ required: true }),
    status: {
      type: String,
      enum: ['open', 'approved', 'dismissed'],
      required: true,
      default: 'open',
    },
    /** Spend an admin approved for the day (charged by the next pull). */
    approvedSpendPaise: paiseField(),
    note: { type: String, maxlength: 500 },
    decidedBy: { type: Schema.Types.ObjectId, ref: 'User' },
    decidedAt: { type: Date },
  },
  { collection: 'socialChargeHolds', timestamps: true },
);

socialChargeHoldSchema.index({ campaignId: 1, date: 1 }, { unique: true });
socialChargeHoldSchema.index({ status: 1, channel: 1 });

export type SocialChargeHold = InferSchemaType<typeof socialChargeHoldSchema> & {
  _id: Types.ObjectId;
  createdAt: Date;
  updatedAt: Date;
};
export const SocialChargeHoldModel = model('SocialChargeHold', socialChargeHoldSchema);
