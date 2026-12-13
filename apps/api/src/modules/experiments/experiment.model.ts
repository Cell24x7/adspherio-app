import {
  EXPERIMENT_DEFAULT_MIN_IMPRESSIONS,
  EXPERIMENT_MAX_IMPRESSIONS,
  EXPERIMENT_MIN_IMPRESSIONS,
  EXPERIMENT_VARIANT_LABELS,
  ExperimentApplySkipReason,
  ExperimentGoal,
  ExperimentStatus,
  ExperimentStopReason,
  OPEN_EXPERIMENT_STATUSES,
} from '@adspherio/shared';
import { Schema, model, type InferSchemaType, type Types } from 'mongoose';

import { statusChangeSchema } from '@/db/fields';

const variantSchema = new Schema(
  {
    label: { type: String, enum: EXPERIMENT_VARIANT_LABELS, required: true },
    adId: { type: Schema.Types.ObjectId, ref: 'Ad', required: true },
  },
  { _id: false },
);

const variantResultSchema = new Schema(
  {
    label: { type: String, enum: EXPERIMENT_VARIANT_LABELS, required: true },
    adId: { type: Schema.Types.ObjectId, ref: 'Ad', required: true },
    impressions: { type: Number, required: true, min: 0 },
    trials: { type: Number, required: true, min: 0 },
    successes: { type: Number, required: true, min: 0 },
    /** A ratio, not money: stored as a plain number. */
    rate: { type: Number, min: 0, max: 1 },
    upliftVsA: { type: Number },
  },
  { _id: false },
);

const comparisonSchema = new Schema(
  {
    label: { type: String, enum: EXPERIMENT_VARIANT_LABELS, required: true },
    adId: { type: Schema.Types.ObjectId, ref: 'Ad', required: true },
    z: { type: Number, required: true },
    pValue: { type: Number, required: true, min: 0, max: 1 },
    uplift: { type: Number },
    confidencePercent: { type: Number, min: 0, max: 100 },
    significant: { type: Boolean, required: true },
  },
  { _id: false },
);

/** The numbers the decision was made with (plan 13 D11), so the screen can explain it. */
const resultSchema = new Schema(
  {
    at: { type: Date, required: true },
    epoch: { type: Number, required: true, min: 1 },
    minimumReached: { type: Boolean, required: true },
    progress: { type: Number, required: true, min: 0, max: 1 },
    alpha: { type: Number, required: true },
    variants: { type: [variantResultSchema], default: [] },
    leaderAdId: { type: Schema.Types.ObjectId, ref: 'Ad' },
    comparisons: { type: [comparisonSchema], default: [] },
    leaderSignificant: { type: Boolean, required: true },
    winnerAdId: { type: Schema.Types.ObjectId, ref: 'Ad' },
  },
  { _id: false },
);

/**
 * An A/B test on a campaign (ABT-01, plan 13 D1, D2, D4): 2 or 3 of its ads share its traffic
 * evenly until one is better with 95% confidence. Numbers are kept per `epoch`: a creative change
 * or a variant running again starts a new one, and only the current epoch is compared.
 */
const experimentSchema = new Schema(
  {
    advertiserId: { type: Schema.Types.ObjectId, ref: 'User', required: true },
    campaignId: { type: Schema.Types.ObjectId, ref: 'Campaign', required: true },
    name: { type: String, required: true, trim: true, maxlength: 80 },
    variants: {
      type: [variantSchema],
      required: true,
      validate: {
        validator: (value: unknown[]) => value.length >= 2 && value.length <= 3,
        message: 'An experiment has 2 or 3 variants',
      },
    },
    goal: { type: String, enum: Object.values(ExperimentGoal), required: true },
    /** Only for `conversion_rate`. */
    conversionGoalId: { type: Schema.Types.ObjectId, ref: 'ConversionGoal' },
    minImpressions: {
      type: Number,
      required: true,
      min: EXPERIMENT_MIN_IMPRESSIONS,
      max: EXPERIMENT_MAX_IMPRESSIONS,
      default: EXPERIMENT_DEFAULT_MIN_IMPRESSIONS,
      validate: { validator: Number.isInteger, message: 'Whole impressions only' },
    },
    autoApply: { type: Boolean, required: true, default: true },
    status: {
      type: String,
      enum: Object.values(ExperimentStatus),
      required: true,
      default: ExperimentStatus.Running,
    },
    statusHistory: { type: [statusChangeSchema], default: [] },
    epoch: { type: Number, required: true, min: 1, default: 1 },
    epochStartedAt: { type: Date, required: true },
    startedAt: { type: Date, required: true },
    endedAt: { type: Date },
    /** Pauses do not count towards the 30-day limit (D5). */
    pausedAt: { type: Date },
    pausedMs: { type: Number, required: true, min: 0, default: 0 },
    /** The current significant leader and since when (the 24-hour rule, D10). */
    leaderAdId: { type: Schema.Types.ObjectId, ref: 'Ad' },
    leaderSince: { type: Date },
    lastCheckedAt: { type: Date },
    /**
     * Trials per variant (label order) at the last check, and of which epoch: an hour in which no
     * variant got a new trial does not count towards the 24 hours (review L8).
     */
    lastTrials: { type: [Number], default: undefined },
    lastTrialsEpoch: { type: Number, min: 1 },
    /** Since when no variant could be shown; stopped after 24 hours in a row (review L1). */
    noServableSince: { type: Date },
    /** Traffic of the current (or decided) epoch was reversed as invalid at this time (L4). */
    trafficReversedAt: { type: Date },
    result: { type: resultSchema },
    stopReason: { type: String, enum: Object.values(ExperimentStopReason) },
    /** The variant whose rejection or removal stopped the experiment (for the notification). */
    stopAdId: { type: Schema.Types.ObjectId, ref: 'Ad' },
    /** When the losing ads were paused. */
    appliedAt: { type: Date },
    /** Why auto-apply did not pause the losing ads (L2, L4). */
    applySkipReason: { type: String, enum: Object.values(ExperimentApplySkipReason) },
    /**
     * Set in the same write as a decision or an automatic stop; cleared once auto-apply (if any)
     * and the notification are done. The hourly job finishes what a crash left (review L3).
     */
    pendingFollowUp: { type: Boolean },
  },
  { collection: 'experiments', timestamps: true },
);

experimentSchema.index({ campaignId: 1, status: 1 });
experimentSchema.index({ advertiserId: 1, createdAt: -1 });
// The hourly winner check reads the running ones.
experimentSchema.index({ status: 1, startedAt: 1 });
// One open (running or paused) experiment per campaign (D2).
experimentSchema.index(
  { campaignId: 1 },
  {
    unique: true,
    name: 'campaignId_open_unique',
    partialFilterExpression: { status: { $in: [...OPEN_EXPERIMENT_STATUSES] } },
  },
);

export type Experiment = InferSchemaType<typeof experimentSchema> & {
  _id: Types.ObjectId;
  createdAt: Date;
  updatedAt: Date;
};
export const ExperimentModel = model('Experiment', experimentSchema);
