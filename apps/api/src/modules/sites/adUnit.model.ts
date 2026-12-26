import {
  APP_RULES,
  AUTO_AD_POSITIONS,
  AdFormat,
  AdUnitStatus,
  INSTREAM_RULES,
  INTEREST_SLUGS,
  InstreamPosition,
  NATIVE_UNIT_RULES,
  NativeLabel,
  NativeLayout,
  NoFillBehavior,
  PlacementLabel,
  VideoPlacement,
} from '@adspherio/shared';
import { Schema, model, type InferSchemaType, type Types } from 'mongoose';

import { sizeSchema } from '@/db/fields';

import { publishOnWrite } from '@/modules/serving/changes';

/** Native unit settings (NAT-02, plan 14 N7). `css` is only ever the sanitised output (N8). */
const nativeUnitSchema = new Schema(
  {
    layout: { type: String, enum: Object.values(NativeLayout), required: true },
    count: {
      type: Number,
      required: true,
      min: NATIVE_UNIT_RULES.minCount,
      max: NATIVE_UNIT_RULES.maxCount,
    },
    label: { type: String, enum: Object.values(NativeLabel), required: true },
    title: { type: String, trim: true, maxlength: NATIVE_UNIT_RULES.titleMax },
    css: { type: String, maxlength: NATIVE_UNIT_RULES.cssMax },
  },
  { _id: false },
);

/**
 * Video unit settings (VST-01, plan 14 V1). Missing on a video unit = outstream (no backfill).
 * In-stream units have a position, the skip time (missing = cannot be skipped) and the longest ad.
 */
const videoUnitSchema = new Schema(
  {
    placement: { type: String, enum: Object.values(VideoPlacement), required: true },
    position: { type: String, enum: Object.values(InstreamPosition) },
    skipAfterSeconds: {
      type: Number,
      min: INSTREAM_RULES.minSkipAfterSeconds,
      max: INSTREAM_RULES.maxSkipAfterSeconds,
    },
    maxDurationSeconds: {
      type: Number,
      min: INSTREAM_RULES.minMaxDurationSeconds,
      max: INSTREAM_RULES.maxMaxDurationSeconds,
    },
  },
  { _id: false },
);

/**
 * An ad slot on a site (PUB-04). `publicId` goes into the tag's `data-unit` attribute.
 * Banner units list one size, or several for responsive slots.
 */
const adUnitSchema = new Schema(
  {
    siteId: { type: Schema.Types.ObjectId, ref: 'Site', required: true },
    publisherId: { type: Schema.Types.ObjectId, ref: 'User', required: true },
    publicId: { type: String, required: true, match: /^[A-Za-z0-9_-]{8,24}$/ },
    name: { type: String, required: true, trim: true, maxlength: 100 },
    format: { type: String, enum: Object.values(AdFormat), required: true },
    sizes: { type: [sizeSchema], default: [] },
    placement: { type: String, enum: Object.values(PlacementLabel), required: true },
    noFill: {
      type: new Schema(
        {
          behavior: { type: String, enum: Object.values(NoFillBehavior), required: true },
          /** Publisher's own HTML for `fallback_html` (sanitised and sandboxed by the tag). */
          fallbackHtml: { type: String, maxlength: 10_000 },
        },
        { _id: false },
      ),
      default: () => ({ behavior: NoFillBehavior.Collapse }),
    },
    /** Native units only (NAT-02). */
    native: { type: nativeUnitSchema },
    /** Video units only (VST-01); missing = outstream. */
    video: { type: videoUnitSchema },
    /**
     * App units only (plan 15 U3): a full-screen unit, at most one every `minIntervalSeconds`.
     * Banner interstitials list the four app-only sizes; video interstitials have none.
     */
    interstitial: {
      type: new Schema(
        {
          minIntervalSeconds: {
            type: Number,
            required: true,
            min: APP_RULES.interstitialMinIntervalSeconds,
            max: APP_RULES.interstitialMaxIntervalSeconds,
          },
        },
        { _id: false },
      ),
    },
    /**
     * Auto ads (plan 19): a space the site script places by itself; publishers never paste its
     * code. Missing on units the publisher made and placed.
     */
    auto: {
      type: new Schema(
        {
          position: { type: String, enum: AUTO_AD_POSITIONS, required: true },
          paragraph: { type: Number, min: 1, max: 50 },
          selector: { type: String, maxlength: 200 },
        },
        { _id: false },
      ),
    },
    /** Hand-set interests (plan 14 I4, I7): win over the site's list and the page match. */
    interests: { type: [{ type: String, enum: INTEREST_SLUGS }], default: [] },
    status: {
      type: String,
      enum: Object.values(AdUnitStatus),
      required: true,
      default: AdUnitStatus.Active,
    },
    lastImpressionAt: { type: Date },
  },
  { collection: 'adUnits', timestamps: true },
);

adUnitSchema.index({ publicId: 1 }, { unique: true });
adUnitSchema.index({ siteId: 1, status: 1, createdAt: -1 });
adUnitSchema.index({ publisherId: 1, createdAt: -1 });

export type AdUnit = InferSchemaType<typeof adUnitSchema> & { _id: Types.ObjectId };
// Serving snapshot rebuilds on every write (SRV-03).
publishOnWrite(adUnitSchema);

export const AdUnitModel = model('AdUnit', adUnitSchema);
