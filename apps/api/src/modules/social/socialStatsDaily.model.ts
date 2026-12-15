import { SocialChannel, SocialPlacementChannel } from '@adspherio/shared';
import { Schema, model, type InferSchemaType, type Types } from 'mongoose';

import { bpsField, countField, microsField } from '@/db/fields';

/**
 * Instagram, Facebook and Google numbers per IST day × campaign × placement channel (M15, plan
 * 17 S11), pulled hourly from the channel. The channel's day totals replace the stored ones on
 * every pull (they are cumulative). `spendMicros` is what the channel charged Adspherio;
 * `feeMicros` is the service fee on it. Reports show spend + fee as the advertiser's spend.
 * Kept forever.
 */
const socialStatsDailySchema = new Schema(
  {
    date: { type: String, required: true, match: /^\d{4}-\d{2}-\d{2}$/ },
    advertiserId: { type: Schema.Types.ObjectId, ref: 'User', required: true },
    campaignId: { type: Schema.Types.ObjectId, ref: 'Campaign', required: true },
    channel: { type: String, enum: Object.values(SocialChannel), required: true },
    /** `instagram`, `facebook` (Meta) or `google`. */
    placement: { type: String, enum: Object.values(SocialPlacementChannel), required: true },
    impressions: countField(),
    clicks: countField(),
    spendMicros: microsField({ required: true, default: 0 }),
    feeBps: bpsField({ required: true, default: 0 }),
    feeMicros: microsField({ required: true, default: 0 }),
    /** Conversions the channel reports (where available). */
    conversions: countField(),
    pulledAt: { type: Date, required: true },
  },
  { collection: 'socialStatsDaily', timestamps: true },
);

socialStatsDailySchema.index({ date: 1, campaignId: 1, placement: 1 }, { unique: true });
socialStatsDailySchema.index({ advertiserId: 1, date: 1 });
socialStatsDailySchema.index({ campaignId: 1, date: 1 });
socialStatsDailySchema.index({ channel: 1, date: 1 });

export type SocialStatsDaily = InferSchemaType<typeof socialStatsDailySchema> & {
  _id: Types.ObjectId;
};
export const SocialStatsDailyModel = model('SocialStatsDaily', socialStatsDailySchema);
