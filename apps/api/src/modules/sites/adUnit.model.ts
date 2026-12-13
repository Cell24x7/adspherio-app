import {
  AdFormat,
  AdUnitStatus,
  INTEREST_SLUGS,
  NATIVE_UNIT_RULES,
  NativeLabel,
  NativeLayout,
  NoFillBehavior,
  PlacementLabel,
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
