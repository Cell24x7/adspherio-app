import {
  AI_POLICY_CATEGORY_KEYS,
  AdFormat,
  AdPausedBy,
  AiReviewVerdict,
  AdRejectionReason,
  AdStatus,
  NATIVE_CTA_KEYS,
  NATIVE_TEXT_LIMITS,
} from '@adspherio/shared';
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

/** A checked, re-encoded native image and its small copy for serving (plan 14 N4). */
const nativeImageSchema = new Schema(
  {
    file: { type: storedFileSchema, required: true },
    size: { type: sizeSchema, required: true },
    /** 600×314 (main), 300×300 (square) or 96×96 (logo), under creatives/images/native/. */
    small: { type: storedFileSchema, required: true },
  },
  { _id: false },
);

/** Native creative (NAT-01, plan 14 N2). The headline is the image's alt text. */
const nativeCreativeSchema = new Schema(
  {
    headline: {
      type: String,
      required: true,
      trim: true,
      maxlength: NATIVE_TEXT_LIMITS.headline.max * 2,
    },
    body: { type: String, required: true, trim: true, maxlength: NATIVE_TEXT_LIMITS.body.max * 2 },
    brandName: {
      type: String,
      required: true,
      trim: true,
      maxlength: NATIVE_TEXT_LIMITS.brandName.max * 2,
    },
    ctaKey: { type: String, enum: NATIVE_CTA_KEYS, required: true },
    image: { type: nativeImageSchema, required: true },
    squareImage: { type: nativeImageSchema },
    logo: { type: nativeImageSchema, required: true },
  },
  { _id: false },
);

/** Creative edits to an approved ad, waiting for review (CRE-03, plan 06 A7). */
const pendingChangeSchema = new Schema(
  {
    banners: { type: [bannerCreativeSchema], default: [] },
    video: { type: videoCreativeSchema },
    native: { type: nativeCreativeSchema },
    landingUrl: { type: String, required: true, maxlength: 2_000 },
    landingDomain: { type: String, required: true, lowercase: true },
    categorySlug: { type: String, required: true },
    submittedAt: { type: Date, required: true },
  },
  { _id: false },
);

/**
 * The AI review note (AIA-04, plan 16 A11) on the version waiting for review: the ad itself, or
 * its pending change. `revision` identifies that exact version (an edit while it waits keeps
 * `submittedAt`, so the time alone cannot); a note whose revision no longer matches is about an
 * older version. Written by the `ai.review` job, only a hint for the
 * reviewer; never shown to the advertiser.
 */
const aiReviewSchema = new Schema(
  {
    verdict: { type: String, enum: Object.values(AiReviewVerdict), required: true },
    flags: {
      type: [
        new Schema(
          {
            category: { type: String, enum: AI_POLICY_CATEGORY_KEYS, required: true },
            reason: { type: String, required: true, maxlength: 300 },
            source: { type: String, enum: ['ai', 'rule'], required: true },
          },
          { _id: false },
        ),
      ],
      default: [],
    },
    summary: { type: String, maxlength: 400 },
    testMode: { type: Boolean, required: true },
    model: { type: String, maxlength: 80 },
    promptVersion: { type: String, maxlength: 40 },
    /** True when the note is about a pending change of an approved ad. */
    change: { type: Boolean, required: true },
    forSubmittedAt: { type: Date, required: true },
    /**
     * The review revision of that version (a hash of its texts, landing URL, category and
     * creative files): the note is current only while the version in review has the same one.
     * Notes made before it existed have none and count as about an older version.
     */
    revision: { type: String, maxlength: 64 },
    at: { type: Date, required: true },
  },
  { _id: false },
);

/**
 * One ad inside a campaign (CRE-01..03, NAT-01). A banner ad has one image per size; a video ad
 * has the video, its poster and an optional companion banner; a native ad has its texts, image,
 * optional square image and logo. Every ad is reviewed before it runs (REV-01).
 */
const adSchema = new Schema(
  {
    campaignId: { type: Schema.Types.ObjectId, ref: 'Campaign', required: true },
    advertiserId: { type: Schema.Types.ObjectId, ref: 'User', required: true },
    name: { type: String, required: true, trim: true, maxlength: 120 },
    format: { type: String, enum: Object.values(AdFormat), required: true },
    banners: { type: [bannerCreativeSchema], default: [] },
    video: { type: videoCreativeSchema },
    native: { type: nativeCreativeSchema },
    landingUrl: { type: String, required: true, maxlength: 2_000 },
    /** Landing URL host, for publisher domain blocks (PUB-05). */
    landingDomain: { type: String, required: true, lowercase: true },
    altText: { type: String, trim: true, maxlength: 150 },
    categorySlug: { type: String, required: true },
    policyAcceptedAt: { type: Date },
    policyVersion: { type: String, maxlength: 20 },
    /** Adds `adsp_cid` to the landing URL on clicks (CNV-02). Not a creative field: no review. */
    appendClickId: { type: Boolean, required: true, default: true },
    status: {
      type: String,
      enum: Object.values(AdStatus),
      required: true,
      default: AdStatus.Draft,
    },
    statusHistory: { type: [statusChangeSchema], default: [] },
    /** Who paused the ad (plan 13 D11); removed when it runs again. */
    pausedBy: { type: String, enum: Object.values(AdPausedBy) },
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
    aiReview: { type: aiReviewSchema },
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
