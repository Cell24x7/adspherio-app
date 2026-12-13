import { z } from 'zod';

/**
 * A/B test status (ABT-01, plan 13 D2). `running` and `paused` are open: a campaign has at most
 * one open experiment. The other three are final.
 */
export const ExperimentStatus = {
  Running: 'running',
  Paused: 'paused',
  WinnerFound: 'winner_found',
  NoWinner: 'no_winner',
  Stopped: 'stopped',
} as const;
export type ExperimentStatus = (typeof ExperimentStatus)[keyof typeof ExperimentStatus];
export const ExperimentStatusSchema = z.enum(ExperimentStatus);

/** What an A/B test compares (plan 13 D1, D9). */
export const ExperimentGoal = {
  /** Clicks ÷ impressions. */
  Ctr: 'ctr',
  /** Video views ÷ video starts (video campaigns only). */
  ViewRate: 'view_rate',
  /** Clicks with a conversion of the chosen goal ÷ clicks. */
  ConversionRate: 'conversion_rate',
} as const;
export type ExperimentGoal = (typeof ExperimentGoal)[keyof typeof ExperimentGoal];
export const ExperimentGoalSchema = z.enum(ExperimentGoal);

/** Why an experiment was stopped (plan 13 D5). */
export const ExperimentStopReason = {
  /** The advertiser stopped it. */
  Advertiser: 'advertiser',
  VariantRejected: 'variant_rejected',
  VariantArchived: 'variant_archived',
  CampaignCompleted: 'campaign_completed',
  CampaignStopped: 'campaign_stopped',
  /** No variant could be shown for 24 hours in a row, so the campaign was not delivering. */
  NoServableVariant: 'no_servable_variant',
} as const;
export type ExperimentStopReason = (typeof ExperimentStopReason)[keyof typeof ExperimentStopReason];
export const ExperimentStopReasonSchema = z.enum(ExperimentStopReason);

/**
 * Why auto-apply did not pause the losing ads (security review L2, L4). The advertiser can still
 * apply the winner by hand once the reason is gone.
 */
export const ExperimentApplySkipReason = {
  /** The winning ad was paused, on hold or removed when the winner was found. */
  WinnerNotRunning: 'winner_not_running',
  /** Some traffic of the epoch was reversed as invalid within the last 24 hours. */
  TrafficReversed: 'traffic_reversed',
} as const;
export type ExperimentApplySkipReason =
  (typeof ExperimentApplySkipReason)[keyof typeof ExperimentApplySkipReason];
export const ExperimentApplySkipReasonSchema = z.enum(ExperimentApplySkipReason);
