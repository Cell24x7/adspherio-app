import { PublisherType } from '@adspherio/shared';
import { Schema, model, type InferSchemaType, type Types } from 'mongoose';

import { addressSchema, bpsField } from '@/db/fields';

/** Details of a publisher (ACC-02). One per publisher user. KYC is separate (PAY-02). */
const publisherProfileSchema = new Schema(
  {
    userId: { type: Schema.Types.ObjectId, ref: 'User', required: true },
    publisherType: { type: String, enum: Object.values(PublisherType), required: true },
    /** Seller account id in the publisher's ads.txt line (PUB-02). Random, never changes. */
    sellerId: { type: String, match: /^[a-z0-9]{12}$/ },
    /** Person's name or business name. */
    displayName: { type: String, required: true, trim: true, maxlength: 200 },
    phone: { type: String, required: true, trim: true, maxlength: 16 },
    address: { type: addressSchema, required: true },
    /** Overrides the platform commission for this publisher (ADM-05). Empty = settings value. */
    commissionBpsOverride: bpsField(),
    /** Admin hold on all earnings (FRD-06). */
    earningsHold: {
      type: new Schema(
        {
          reason: { type: String, required: true, maxlength: 2_000 },
          at: { type: Date, required: true },
          by: { type: Schema.Types.ObjectId, ref: 'User', required: true },
        },
        { _id: false },
      ),
    },
    submittedAt: { type: Date },
    reviewedAt: { type: Date },
    reviewedBy: { type: Schema.Types.ObjectId, ref: 'User' },
  },
  { collection: 'publisherProfiles', timestamps: true },
);

publisherProfileSchema.index({ userId: 1 }, { unique: true });
publisherProfileSchema.index({ sellerId: 1 }, { unique: true, sparse: true });
publisherProfileSchema.index({ displayName: 1 });

export type PublisherProfile = InferSchemaType<typeof publisherProfileSchema> & {
  _id: Types.ObjectId;
};
export const PublisherProfileModel = model('PublisherProfile', publisherProfileSchema);
