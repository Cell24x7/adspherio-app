import { AdFormat, AdRejectionReason, AdStatus } from '@adspherio/shared';
import { Schema, model, type InferSchemaType, type Types } from 'mongoose';

import { sizeSchema, statusChangeSchema, storedFileSchema } from '@/db/fields';

import { publishOnWrite } from '@/modules/serving/changes';

const bannerCreativeSchema = new Schema(
  {
    /** Standard size key, for example `300x250`. */
    sizeKey: { type: String, required: true },
    size: { type: sizeSchema, required: true },
    file: { type: storedFileSchema, required: true },
  },
  { _id: false },
);

/** Video creative (CRE-02). `processing` is set by the media job (plan 06 A6). */
const videoCreativeSchema = new Schema(
  {
    file: { type: storedFileSchema, required: true },
    durationMs: { type: Number, min: 0 },
    size: { type: sizeSchema },
    aspectRatio: { type: String, enum: ['16:9', '9:16', '1:1'] },
    codec: { type: String, maxlength: 30 },
    poster: { type: storedFileSchema },
    /** 720p H.264 copy made by the video job (CRE-02, optional). */
    transcoded: { type: storedFileSchema },
    processing: {
      type: String,
      enum: ['pending', 'ready', 'failed'],
      required: true,
      default: 'pending',
    },
    processingError: { type: String, maxlength: 500 },
    skippable: { type: Boolean, required: true, default: true },
    skipAfterSeconds: { type: Number, min: 0, max: 60 },
    ctaText: { type: String, trim: true, maxlength: 30 },
    companionBanner: { type: bannerCreativeSchema },
  },
  { _id: false },
);

/** Creative edits to an approved ad, waiting for review (CRE-03, plan 06 A7). */
const pendingChangeSchema = new Schema(
  {
    banners: { type: [bannerCreativeSchema], default: [] },
    video: { type: videoCreativeSchema },
    landingUrl: { type: String, required: true, maxlength: 2_000 },
    landingDomain: { type: String, required: true, lowercase: true },
    categorySlug: { type: String, required: true },
    submittedAt: { type: Date, required: true },
  },
  { _id: false },
);

/**
 * One ad inside a campaign (CRE-01..03). A banner ad has one image per size; a video ad has the
 * video, its poster and an optional companion banner. Every ad is reviewed before it runs (REV-01).
 */
const adSchema = new Schema(
  {
    campaignId: { type: Schema.Types.ObjectId, ref: 'Campaign', required: true },
    advertiserId: { type: Schema.Types.ObjectId, ref: 'User', required: true },
    name: { type: String, required: true, trim: true, maxlength: 120 },
    format: { type: String, enum: Object.values(AdFormat), required: true },
    banners: { type: [bannerCreativeSchema], default: [] },
    video: { type: videoCreativeSchema },
    landingUrl: { type: String, required: true, maxlength: 2_000 },
    /** Landing URL host, for publisher domain blocks (PUB-05). */
    landingDomain: { type: String, required: true, lowercase: true },
    altText: { type: String, trim: true, maxlength: 150 },
    categorySlug: { type: String, required: true },
    policyAcceptedAt: { type: Date },
    policyVersion: { type: String, maxlength: 20 },
    status: {
      type: String,
      enum: Object.values(AdStatus),
      required: true,
      default: AdStatus.Draft,
    },
    statusHistory: { type: [statusChangeSchema], default: [] },
    review: {
      type: new Schema(
        {
          reviewedBy: { type: Schema.Types.ObjectId, ref: 'User', required: true },
          reviewedAt: { type: Date, required: true },
          decision: { type: String, enum: ['approved', 'rejected'], required: true },
          reason: { type: String, enum: Object.values(AdRejectionReason) },
          note: { type: String, maxlength: 2_000 },
        },
        { _id: false },
      ),
    },
    submittedAt: { type: Date },
    pendingChange: { type: pendingChangeSchema },
    /** Admin pause or removal (ADM-04). The advertiser cannot undo it. */
    adminHold: {
      type: new Schema(
        {
          action: { type: String, enum: ['pause', 'archive'], required: true },
          reason: { type: String, required: true, maxlength: 500 },
          at: { type: Date, required: true },
          by: { type: Schema.Types.ObjectId, ref: 'User' },
        },
        { _id: false },
      ),
    },
  },
  { collection: 'ads', timestamps: true },
);

adSchema.index({ campaignId: 1, status: 1 });
adSchema.index({ advertiserId: 1, createdAt: -1 });
// Review queue: oldest first (REV-01).
adSchema.index({ status: 1, submittedAt: 1 });
adSchema.index({ 'pendingChange.submittedAt': 1 }, { sparse: true });

export type Ad = InferSchemaType<typeof adSchema> & { _id: Types.ObjectId };
// Serving snapshot rebuilds on every write (SRV-03).
publishOnWrite(adSchema);

export const AdModel = model('Ad', adSchema);
