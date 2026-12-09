import { Schema } from 'mongoose';

import { countField, microsField } from '@/db/fields';

/** Counters kept in every rollup row (TRK-04). Money in micros (per row values stay small). */
export const statsMetricsDefinition = {
  requests: countField(),
  impressions: countField(),
  viewableImpressions: countField(),
  clicks: countField(),
  videoStarts: countField(),
  videoQ25: countField(),
  videoQ50: countField(),
  videoQ75: countField(),
  videoCompletes: countField(),
  videoViews: countField(),
  invalidImpressions: countField(),
  invalidClicks: countField(),
  spendMicros: microsField({ required: true, default: 0 }),
  publisherRevenueMicros: microsField({ required: true, default: 0 }),
} as const;

/**
 * Dimensions of a rollup row. adId fixes campaign and advertiser; adUnitId fixes site and
 * publisher. They are copied in so reports filter without joins.
 */
export const statsDimensionsDefinition = {
  advertiserId: { type: Schema.Types.ObjectId, ref: 'User', required: true },
  campaignId: { type: Schema.Types.ObjectId, ref: 'Campaign', required: true },
  adId: { type: Schema.Types.ObjectId, ref: 'Ad', required: true },
  publisherId: { type: Schema.Types.ObjectId, ref: 'User', required: true },
  siteId: { type: Schema.Types.ObjectId, ref: 'Site', required: true },
  adUnitId: { type: Schema.Types.ObjectId, ref: 'AdUnit', required: true },
  /** `ZZ` when the location is unknown. */
  countryCode: { type: String, required: true, default: 'ZZ' },
  /** Empty string when unknown (keeps the unique key simple). */
  stateCode: { type: String, required: true, default: '' },
  device: { type: String, required: true, default: 'other' },
} as const;
