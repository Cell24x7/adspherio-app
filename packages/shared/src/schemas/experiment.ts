/**
 * A/B testing (ABT-01..04, plan 13): starting and changing an experiment, and what the API returns
 * about it (the live numbers and the stored result).
 */
import { z } from 'zod';

import {
  EXPERIMENT_DEFAULT_MIN_IMPRESSIONS,
  EXPERIMENT_MAX_IMPRESSIONS,
  EXPERIMENT_MAX_VARIANTS,
  EXPERIMENT_MIN_IMPRESSIONS,
  EXPERIMENT_MIN_VARIANTS,
  type ExperimentVariantLabel,
} from '../constants/experiments';
import type { AdPausedBy, AdStatus } from '../enums/ad';
import {
  ExperimentGoal,
  ExperimentGoalSchema,
  type ExperimentApplySkipReason,
  type ExperimentStatus,
  type ExperimentStopReason,
} from '../enums/experiment';
import { objectIdSchema } from './common';

const experimentNameSchema = z.string().trim().min(2, 'Enter a name for the test').max(80);
const minImpressionsSchema = z
  .number()
  .int()
  .min(EXPERIMENT_MIN_IMPRESSIONS, `At least ${EXPERIMENT_MIN_IMPRESSIONS.toString()} impressions`)
  .max(EXPERIMENT_MAX_IMPRESSIONS, `At most ${EXPERIMENT_MAX_IMPRESSIONS.toString()} impressions`);

/** `POST /advertiser/campaigns/:id/experiments` (plan 13 D1, D3). */
export const createExperimentRequestSchema = z
  .strictObject({
    name: experimentNameSchema,
    /** The ads to compare, in label order (A, B, C). */
    adIds: z
      .array(objectIdSchema)
      .min(EXPERIMENT_MIN_VARIANTS, `Choose ${EXPERIMENT_MIN_VARIANTS.toString()} or 3 ads`)
      .max(EXPERIMENT_MAX_VARIANTS, `Choose at most ${EXPERIMENT_MAX_VARIANTS.toString()} ads`)
      .refine((ids) => new Set(ids.map((id) => id.toLowerCase())).size === ids.length, {
        message: 'Choose each ad once',
      }),
    goal: ExperimentGoalSchema,
    /** Only for `conversion_rate`: one of the campaign's conversion goals. */
    conversionGoalId: objectIdSchema.optional(),
    minImpressions: minImpressionsSchema.default(EXPERIMENT_DEFAULT_MIN_IMPRESSIONS),
    /** Pause the losing ads when a winner is found. */
    autoApply: z.boolean().default(true),
  })
  .superRefine((value, ctx) => {
    if (value.goal === ExperimentGoal.ConversionRate && !value.conversionGoalId)
      ctx.addIssue({
        code: 'custom',
        path: ['conversionGoalId'],
        message: 'Choose the conversion goal to compare',
      });
    if (value.goal !== ExperimentGoal.ConversionRate && value.conversionGoalId)
      ctx.addIssue({
        code: 'custom',
        path: ['conversionGoalId'],
        message: 'A conversion goal is only used with the conversion rate goal',
      });
  });
export type CreateExperimentRequest = z.infer<typeof createExperimentRequestSchema>;

/** `PATCH /advertiser/experiments/:id`: the name, the minimum sample and auto-apply. */
export const updateExperimentRequestSchema = z
  .strictObject({
    name: experimentNameSchema.optional(),
    minImpressions: minImpressionsSchema.optional(),
    autoApply: z.boolean().optional(),
  })
  .refine((value) => Object.values(value).some((item) => item !== undefined), {
    message: 'Nothing to change',
  });
export type UpdateExperimentRequest = z.infer<typeof updateExperimentRequestSchema>;

/** One ad of an experiment. */
export interface ExperimentVariantDto {
  label: ExperimentVariantLabel;
  adId: string;
  adName: string;
  adStatus: AdStatus;
  /** Set when the ad is paused: `experiment` for an ad that lost this or another test. */
  pausedBy: AdPausedBy | null;
}

/** One variant's numbers in an epoch (plan 13 D9). */
export interface ExperimentVariantResultDto {
  label: ExperimentVariantLabel;
  adId: string;
  impressions: number;
  /** Impressions (CTR), video starts (view rate) or clicks (conversion rate). */
  trials: number;
  /** Clicks, video views or converted clicks. */
  successes: number;
  /** successes ÷ trials; null with no trials. */
  rate: number | null;
  /** (rate − rate of A) ÷ rate of A; null for A itself or when A has no rate. */
  upliftVsA: number | null;
}

/** The leader against one other variant (plan 13 D10, D13). */
export interface ExperimentComparisonDto {
  /** The other variant. */
  label: ExperimentVariantLabel;
  adId: string;
  /** Two-proportion z score, leader minus the other. */
  z: number;
  /** Two-sided p-value. */
  pValue: number;
  /** (leader rate − other rate) ÷ other rate; null when the other rate is 0. */
  uplift: number | null;
  /** (1 − p) × 100, at most 99.9; null before the minimum sample. */
  confidencePercent: number | null;
  /** p below the corrected significance level. */
  significant: boolean;
}

/** The numbers of the current epoch, as the hourly check sees them. */
export interface ExperimentResultsDto {
  epoch: number;
  /** When these numbers were computed. */
  at: string;
  /** Every variant has the minimum sample. */
  minimumReached: boolean;
  /** 0–1: how far the smallest variant is to the minimum sample (progress bar). */
  progress: number;
  /** Significance level per comparison after the Bonferroni correction. */
  alpha: number;
  variants: ExperimentVariantResultDto[];
  /** The variant with the best rate, when there is a single best one. */
  leaderAdId: string | null;
  /** The leader against each other variant. */
  comparisons: ExperimentComparisonDto[];
  /** The leader beats every other variant (it still has to stay ahead for 24 hours). */
  leaderSignificant: boolean;
}

/** What the experiment ended with (`winner_found` or `no_winner`), stored with the numbers used. */
export interface ExperimentResultDto extends ExperimentResultsDto {
  winnerAdId: string | null;
}

export interface ExperimentDto {
  id: string;
  campaignId: string;
  name: string;
  goal: ExperimentGoal;
  conversionGoalId: string | null;
  minImpressions: number;
  autoApply: boolean;
  status: ExperimentStatus;
  variants: ExperimentVariantDto[];
  /** Starts at 1; a creative change or a variant running again starts a new epoch (D4). */
  epoch: number;
  epochStartedAt: string;
  startedAt: string;
  endedAt: string | null;
  stopReason: ExperimentStopReason | null;
  /** The current significant leader and since when (the 24-hour rule). */
  leader: { adId: string; since: string } | null;
  /** When the losing ads were paused (automatically or with "Apply winner"). */
  appliedAt: string | null;
  /**
   * Why auto-apply did not pause the losing ads (the winner can still be applied by hand once the
   * reason is gone). Optional: added after the first release of this DTO.
   */
  applySkipReason?: ExperimentApplySkipReason | null;
  /**
   * When traffic of this experiment's epoch was last reversed as invalid (fraud review). A decided
   * result may rest on traffic that was later found invalid. Optional: added later.
   */
  trafficReversedAt?: string | null;
  /** Since when no variant could be shown (the campaign is not delivering); stopped after 24 h. */
  noServableSince?: string | null;
  /** Final numbers, once a winner was found or the test ended without one. */
  result: ExperimentResultDto | null;
  /** Live numbers of the current epoch, while the experiment is open. */
  live: ExperimentResultsDto | null;
  createdAt: string;
}
