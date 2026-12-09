import {
  DeviceType,
  EventType,
  InvalidTrafficReason,
  OperatingSystem,
  PricingModel,
} from '@adspherio/shared';
import { Schema, model, type InferSchemaType, type Types } from 'mongoose';

import { microsField } from '@/db/fields';

/**
 * Raw ad events: requests, impressions, clicks and video events (TRK-01). Written in batches by
 * the tracking pipeline and deleted by MongoDB at `expiresAt` (raw event retention, decision E5).
 * Hourly and daily totals in statsHourly / statsDaily are kept forever.
 * Privacy (SEC-02): no raw IP; `ipHash` and `uaHash` are keyed hashes.
 */
const eventSchema = new Schema(
  {
    type: { type: String, enum: Object.values(EventType), required: true },
    at: { type: Date, required: true },
    /** Id from the signed serve token; links an impression with its clicks and video events. */
    impressionId: { type: String, required: true, maxlength: 64 },
    /** Set only on billable events: `<impressionId>:<type>`. Unique, so one event bills once. */
    dedupeKey: { type: String, maxlength: 100 },
    advertiserId: { type: Schema.Types.ObjectId, ref: 'User' },
    campaignId: { type: Schema.Types.ObjectId, ref: 'Campaign' },
    adId: { type: Schema.Types.ObjectId, ref: 'Ad' },
    publisherId: { type: Schema.Types.ObjectId, ref: 'User', required: true },
    siteId: { type: Schema.Types.ObjectId, ref: 'Site', required: true },
    adUnitId: { type: Schema.Types.ObjectId, ref: 'AdUnit', required: true },
    pricingModel: { type: String, enum: Object.values(PricingModel) },
    billable: { type: Boolean, required: true, default: false },
    /** Advertiser cost of this event (0 when not billable). */
    costMicros: microsField({ required: true, default: 0 }),
    /** Invalid traffic (FRD): stored for reports, never billed. */
    invalidReason: { type: String, enum: Object.values(InvalidTrafficReason) },
    geo: {
      type: new Schema(
        {
          countryCode: { type: String, maxlength: 2 },
          stateCode: { type: String, maxlength: 10 },
          cityCode: { type: String, maxlength: 60 },
          pincode: { type: String, maxlength: 6 },
        },
        { _id: false },
      ),
      default: undefined,
    },
    device: { type: String, enum: Object.values(DeviceType) },
    os: { type: String, enum: Object.values(OperatingSystem) },
    language: { type: String, maxlength: 5 },
    ipHash: { type: String },
    uaHash: { type: String },
    /** Page URL host where the ad was shown (domain mismatch check, FRD). */
    pageDomain: { type: String, maxlength: 253 },
    /** Billing batch that charged this event (TRK-03); empty = not billed yet. */
    billingBatchId: { type: String, maxlength: 40 },
    /** Set when an admin reverses the charge (FRD-05). */
    reversedAt: { type: Date },
    expiresAt: { type: Date, required: true },
  },
  { collection: 'events', versionKey: false },
);

eventSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });
eventSchema.index({ dedupeKey: 1 }, { unique: true, sparse: true });
eventSchema.index({ impressionId: 1, type: 1 });
eventSchema.index({ campaignId: 1, at: -1 });
eventSchema.index({ siteId: 1, at: -1 });
eventSchema.index({ adUnitId: 1, at: -1 });
eventSchema.index({ invalidReason: 1, at: -1 }, { sparse: true });
eventSchema.index({ ipHash: 1, at: -1 });
// Billing batches claim billed events that have no batch yet.
eventSchema.index({ billable: 1, billingBatchId: 1, at: 1 });
eventSchema.index({ billingBatchId: 1, campaignId: 1 }, { sparse: true });

export type AdEvent = InferSchemaType<typeof eventSchema> & { _id: Types.ObjectId };
export const EventModel = model('Event', eventSchema);
