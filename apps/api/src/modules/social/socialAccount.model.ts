import { SocialAccountStatus, SocialChannel } from '@adspherio/shared';
import { Schema, model, type InferSchemaType, type Types } from 'mongoose';

/**
 * An advertiser's child ad account under Adspherio's manager account (M15, plan 17 S5): one per
 * advertiser and channel, created with their first social campaign; named after the business,
 * currency INR, time zone Asia/Kolkata.
 */
const socialAccountSchema = new Schema(
  {
    advertiserId: { type: Schema.Types.ObjectId, ref: 'User', required: true },
    channel: { type: String, enum: Object.values(SocialChannel), required: true },
    /** Ad account id (Meta `act_…`) or customer id (Google). */
    externalId: { type: String, required: true, maxlength: 100 },
    name: { type: String, required: true, maxlength: 200 },
    currency: { type: String, required: true, default: 'INR' },
    timeZone: { type: String, required: true, default: 'Asia/Kolkata' },
    status: {
      type: String,
      enum: Object.values(SocialAccountStatus),
      required: true,
      default: SocialAccountStatus.Active,
    },
  },
  { collection: 'socialAccounts', timestamps: true },
);

socialAccountSchema.index({ advertiserId: 1, channel: 1 }, { unique: true });
socialAccountSchema.index({ channel: 1, externalId: 1 }, { unique: true });

export type SocialAccount = InferSchemaType<typeof socialAccountSchema> & { _id: Types.ObjectId };
export const SocialAccountModel = model('SocialAccount', socialAccountSchema);
