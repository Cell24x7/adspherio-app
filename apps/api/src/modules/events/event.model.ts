import {
  DeviceType,
  EventType,
  INTEREST_NONE,
  INTEREST_SLUGS,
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
    /**
     * The visitor's IP differs from the one the ad was served to (plan 14 review M3). Not invalid
     * (phones change networks, browsers switch between IPv6 and IPv4), but never billed.
     */
    ipMismatch: { type: Boolean },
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
    /**
     * Where the location came from (plan 15 R9): `device` when an app shared its rounded location
     * and the nearest pincode was used; missing = from the IP address.
     */
    geoSource: { type: String, enum: ['ip', 'device'] },
    /** Apps (plan 15 F4): the SDK saw root or jailbreak signals. A flag, not invalid by default. */
    rooted: { type: Boolean },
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
    /**
     * Conversion tracking (CNV-02, plan 12 C1, C4): on a click, the id added to the landing URL;
     * on a conversion, the id of the click it came from.
     */
    clickId: { type: String, maxlength: 32 },
    /** Conversions only: the goal and the value (INR, micros). */
    goalId: { type: Schema.Types.ObjectId, ref: 'ConversionGoal' },
    valueMicros: microsField(),
    /** Conversions only: the value sent was above `conversionMaxValuePaise` and was cut to it. */
    valueCapped: { type: Boolean },
    /**
     * A/B test (ABT-02, plan 13 D7): the experiment and epoch the ad was served in, from the signed
     * token, on every event of the impression. Conversions copy them from their click.
     */
    experimentId: { type: Schema.Types.ObjectId, ref: 'Experiment' },
    experimentEpoch: { type: Number, min: 1 },
    /**
     * Interest of the page (INT-02, plan 14 I10), from the token's `n`: the first campaign interest
     * the page had, else the page's primary interest, else `none`. Belongs to the page and the
     * impression, never to the visitor (I13). Conversions copy it from their click.
     */
    interest: { type: String, enum: [...INTEREST_SLUGS, INTEREST_NONE] },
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
// Partial, not sparse: a sparse compound index still holds every event that has any of its fields
// (each event has `type` and `at`). Queries must say the field exists or compare it with a value
// (security review M2, migration 20261212-003).
eventSchema.index(
  { invalidReason: 1, at: -1 },
  {
    name: 'invalidReason_1_at_-1_partial',
    partialFilterExpression: { invalidReason: { $exists: true } },
  },
);
eventSchema.index({ ipHash: 1, at: -1 });
// Conversions find their click by the click id (CNV-02).
eventSchema.index(
  { clickId: 1, type: 1 },
  { name: 'clickId_1_type_1_partial', partialFilterExpression: { clickId: { $exists: true } } },
);
// A/B test converted clicks are counted from the raw conversions of an epoch (plan 13 D7, D8).
eventSchema.index(
  { experimentId: 1, experimentEpoch: 1, type: 1 },
  {
    name: 'experimentId_1_experimentEpoch_1_type_1_partial',
    partialFilterExpression: { experimentId: { $exists: true } },
  },
);
// Billing batches claim billed events that have no batch yet.
eventSchema.index({ billable: 1, billingBatchId: 1, at: 1 });
eventSchema.index({ billingBatchId: 1, campaignId: 1 }, { sparse: true });

export type AdEvent = InferSchemaType<typeof eventSchema> & { _id: Types.ObjectId };
export const EventModel = model('Event', eventSchema);
