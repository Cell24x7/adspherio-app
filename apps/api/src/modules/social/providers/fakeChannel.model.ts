import { SocialChannel } from '@adspherio/shared';
import { Schema, model, type InferSchemaType, type Types } from 'mongoose';

/**
 * State of the fake channel provider (plan 17 S3): pretend ad accounts, campaigns and creatives,
 * plus the controls tests set (failures to return, account spend differences). Kept in MongoDB so
 * the API and the worker see the same fake Meta and Google. Used only when
 * SOCIAL_PROVIDER_MODE=fake (local, tests, e2e).
 */
const socialFakeObjectSchema = new Schema(
  {
    channel: { type: String, enum: [...Object.values(SocialChannel), 'any'], required: true },
    kind: {
      type: String,
      enum: ['account', 'campaign', 'creative', 'control', 'counter'],
      required: true,
    },
    externalId: { type: String, required: true, maxlength: 100 },
    /** Owning ad account (campaigns and creatives). */
    accountId: { type: String, maxlength: 100 },
    data: { type: Schema.Types.Mixed, required: true, default: () => ({}) },
  },
  { collection: 'socialFakeObjects', timestamps: true, minimize: false },
);

socialFakeObjectSchema.index({ channel: 1, kind: 1, externalId: 1 }, { unique: true });
socialFakeObjectSchema.index({ kind: 1, accountId: 1 });

export type SocialFakeObject = InferSchemaType<typeof socialFakeObjectSchema> & {
  _id: Types.ObjectId;
};
export const SocialFakeObjectModel = model('SocialFakeObject', socialFakeObjectSchema);
