import {
  AdFormat,
  CampaignStatus,
  VideoPlacement,
  DeliveryPacing,
  DeviceType,
  GeoLevel,
  INTEREST_SLUGS,
  InventoryChannel,
  OperatingSystem,
  PlacementType,
  PricingModel,
} from '@adspherio/shared';
import { Schema, model, type InferSchemaType, type Types } from 'mongoose';

import { geoPointSchema, microsField, paiseField, statusChangeSchema } from '@/db/fields';

import { publishOnWrite } from '@/modules/serving/changes';

/**
 * One location rule (GEO-03). Country / state / city / pincode rules point at the geo master
 * data by `code`; radius rules have a centre and 1–50 km.
 */
const geoRuleSchema = new Schema(
  {
    level: { type: String, enum: Object.values(GeoLevel), required: true },
    /** `IN`, `IN-MH`, `gn-<geonameid>` or a pincode (plan 06 A12). Empty for radius rules. */
    code: { type: String, maxlength: 40 },
    /** Label shown in the chips, for example "Pune, Maharashtra". */
    label: { type: String, maxlength: 200 },
    center: { type: geoPointSchema },
    radiusKm: { type: Number, min: 1, max: 50 },
  },
  { _id: false },
);

/** Weekly delivery window (TGT-03), in IST. Days: 0 = Sunday … 6 = Saturday. */
const dayPartSchema = new Schema(
  {
    days: { type: [Number], required: true },
    startMinute: { type: Number, required: true, min: 0, max: 1_439 },
    endMinute: { type: Number, required: true, min: 1, max: 1_440 },
  },
  { _id: false },
);

/**
 * Advertiser campaign (CMP-01, CMP-02). Budgets and the bid are in paise. The bid is per pricing
 * unit: per 1,000 impressions (CPM), per click (CPC) or per view (CPV). `spentPaise` is a cache;
 * the truth is the ledger and the stats rollups. Bid, budgets and the start date may be empty
 * while the campaign is a draft; submit checks them (plan 06 A3).
 */
const campaignSchema = new Schema(
  {
    advertiserId: { type: Schema.Types.ObjectId, ref: 'User', required: true },
    name: { type: String, required: true, trim: true, maxlength: 120 },
    format: { type: String, enum: Object.values(AdFormat), required: true },
    pricingModel: { type: String, enum: Object.values(PricingModel), required: true },
    bidPaise: paiseField({ min: 1 }),
    totalBudgetPaise: paiseField({ min: 1 }),
    dailyBudgetPaise: paiseField({ min: 1 }),
    spentPaise: paiseField({ required: true, default: 0 }),
    /** Billed spend below one paisa, carried to the next billing batch (TRK-03). */
    spendCarryMicros: microsField({ required: true, default: 0 }),
    pacing: {
      type: String,
      enum: Object.values(DeliveryPacing),
      required: true,
      default: DeliveryPacing.Even,
    },
    schedule: {
      type: new Schema(
        {
          startAt: { type: Date },
          /** Empty = runs until the budget ends or it is stopped. */
          endAt: { type: Date },
        },
        { _id: false },
      ),
      required: true,
      default: () => ({}),
    },
    placement: {
      type: new Schema(
        {
          type: { type: String, enum: Object.values(PlacementType), required: true },
          categorySlugs: { type: [String], default: [] },
          siteIds: { type: [{ type: Schema.Types.ObjectId, ref: 'Site' }], default: [] },
          /** Site categories this campaign never runs on (REV-03). */
          excludedCategorySlugs: { type: [String], default: [] },
          /**
           * Video campaigns (VST-01, plan 14 V2): outstream, instream or both. Missing (campaigns
           * saved before VST-01) = both.
           */
          videoPlacements: {
            type: [{ type: String, enum: Object.values(VideoPlacement) }],
            default: undefined,
          },
          /**
           * Websites, apps or both (plan 15 R18). Missing (campaigns saved before M13) = websites
           * only, so running campaigns never move into apps unasked.
           */
          channels: {
            type: [{ type: String, enum: Object.values(InventoryChannel) }],
            default: undefined,
          },
        },
        { _id: false },
      ),
      required: true,
      default: () => ({ type: PlacementType.All }),
    },
    targeting: {
      type: new Schema(
        {
          geoInclude: { type: [geoRuleSchema], default: [] },
          geoExclude: { type: [geoRuleSchema], default: [] },
          /** Empty list = all devices / systems / languages. */
          devices: { type: [{ type: String, enum: Object.values(DeviceType) }], default: [] },
          os: { type: [{ type: String, enum: Object.values(OperatingSystem) }], default: [] },
          languages: { type: [String], default: [] },
          /** Empty = always (TGT-03). */
          dayParts: { type: [dayPartSchema], default: [] },
          frequencyCap: {
            type: new Schema(
              {
                count: { type: Number, required: true, min: 1, max: 100 },
                periodHours: { type: Number, required: true, min: 1, max: 720 },
              },
              { _id: false },
            ),
          },
          /** Interests, include only (INT-02, plan 14 I8). Empty = every page. */
          interests: { type: [{ type: String, enum: INTEREST_SLUGS }], default: [] },
        },
        { _id: false },
      ),
      required: true,
      default: () => ({}),
    },
    /** Conversion goals this campaign reports on (CNV-04): the advertiser's own active goals. */
    conversionGoalIds: {
      type: [{ type: Schema.Types.ObjectId, ref: 'ConversionGoal' }],
      default: [],
    },
    status: {
      type: String,
      enum: Object.values(CampaignStatus),
      required: true,
      default: CampaignStatus.Draft,
    },
    statusHistory: { type: [statusChangeSchema], default: [] },
    /** Wizard step the advertiser last saved (CMP-02 drafts). */
    wizardStep: {
      type: String,
      enum: ['basics', 'ads', 'budget', 'placement', 'targeting', 'review'],
      required: true,
      default: 'basics',
    },
    /** Set while an admin has paused the campaign (ADM-04). */
    adminHold: {
      type: new Schema(
        {
          reason: { type: String, required: true, maxlength: 500 },
          at: { type: Date, required: true },
          by: { type: Schema.Types.ObjectId, ref: 'User' },
        },
        { _id: false },
      ),
    },
    submittedAt: { type: Date },
    completedAt: { type: Date },
  },
  { collection: 'campaigns', timestamps: true },
);

campaignSchema.index({ advertiserId: 1, status: 1, createdAt: -1 });
campaignSchema.index({ advertiserId: 1, createdAt: -1 });
// Ad server loads the serving set; the scheduler finds campaigns to start or end.
campaignSchema.index({ status: 1, 'schedule.startAt': 1 });
campaignSchema.index({ status: 1, 'schedule.endAt': 1 });

export type Campaign = InferSchemaType<typeof campaignSchema> & { _id: Types.ObjectId };
// Serving snapshot rebuilds on every write (SRV-03).
publishOnWrite(campaignSchema);

export const CampaignModel = model('Campaign', campaignSchema);
