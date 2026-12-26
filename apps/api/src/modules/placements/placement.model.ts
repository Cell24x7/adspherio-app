import { PLACEMENT_SITE_MODES } from '@adspherio/shared';
import { Schema, model, type InferSchemaType, type Types } from 'mongoose';

import { publishOnWrite } from '@/modules/serving/changes';

/**
 * Placement rules of one campaign (plan 18), set by the super admin on top of the automatic
 * auction: where it may show (`sites`), the fixed share of a site's (or unit's) ad requests it
 * takes first (`shares`) and the most impressions a day (IST) it may get on a site (`caps`).
 * No document = everything automatic.
 */
const shareSchema = new Schema(
  {
    siteId: { type: Schema.Types.ObjectId, ref: 'Site', required: true },
    /** One ad unit of the site; null = every unit of it. */
    unitId: { type: Schema.Types.ObjectId, ref: 'AdUnit', default: null },
    /** Whole percent of the site's (or unit's) ad requests. */
    percent: { type: Number, required: true, min: 1, max: 100 },
  },
  { _id: false },
);

const capSchema = new Schema(
  {
    siteId: { type: Schema.Types.ObjectId, ref: 'Site', required: true },
    dailyImpressions: { type: Number, required: true, min: 1, max: 100_000_000 },
  },
  { _id: false },
);

const campaignPlacementSchema = new Schema(
  {
    campaignId: { type: Schema.Types.ObjectId, ref: 'Campaign', required: true },
    sites: {
      type: new Schema(
        {
          mode: { type: String, enum: PLACEMENT_SITE_MODES, required: true, default: 'all' },
          siteIds: { type: [{ type: Schema.Types.ObjectId, ref: 'Site' }], default: [] },
        },
        { _id: false },
      ),
      required: true,
      default: () => ({ mode: 'all', siteIds: [] }),
    },
    shares: { type: [shareSchema], default: [] },
    caps: { type: [capSchema], default: [] },
    note: { type: String, trim: true, maxlength: 500 },
    /** The admin who saved the rules last. */
    updatedBy: { type: Schema.Types.ObjectId, ref: 'User' },
  },
  { collection: 'campaignPlacements', timestamps: true },
);

campaignPlacementSchema.index({ campaignId: 1 }, { unique: true });
// The shares of a site (100% check, the site's placement card).
campaignPlacementSchema.index({ 'shares.siteId': 1 });

export type CampaignPlacement = InferSchemaType<typeof campaignPlacementSchema> & {
  _id: Types.ObjectId;
};
// Serving snapshot rebuilds on every write (SRV-03).
publishOnWrite(campaignPlacementSchema);

export const CampaignPlacementModel = model('CampaignPlacement', campaignPlacementSchema);
