/**
 * A/B testing rules (ABT-01..03, plan 13 D1, D5, D9, D10, D13). The API enforces them; the web app
 * shows them on the start form.
 */
import type { ExperimentGoal, ExperimentStatus } from '../enums/experiment';

/** An experiment compares 2 or 3 ads, labelled A, B and C in the order chosen. */
export const EXPERIMENT_MIN_VARIANTS = 2;
export const EXPERIMENT_MAX_VARIANTS = 3;
export const EXPERIMENT_VARIANT_LABELS = ['A', 'B', 'C'] as const;
export type ExperimentVariantLabel = (typeof EXPERIMENT_VARIANT_LABELS)[number];

/** Impressions every variant needs in the current epoch before a winner can be picked. */
export const EXPERIMENT_MIN_IMPRESSIONS = 500;
export const EXPERIMENT_MAX_IMPRESSIONS = 100_000;
export const EXPERIMENT_DEFAULT_MIN_IMPRESSIONS = 1_000;
/** `conversion_rate` also needs this many clicks per variant (each click is one trial). */
export const EXPERIMENT_MIN_CLICKS_FOR_CONVERSION_RATE = 100;

/** Significance level before the Bonferroni correction (95% confidence). */
export const EXPERIMENT_SIGNIFICANCE = 0.05;
/** The same leader must be significant at every hourly check for this long (D10). */
export const EXPERIMENT_LEADER_HOURS = 24;
/** Running this long without a winner ends the experiment as `no_winner` (D5). */
export const EXPERIMENT_MAX_DAYS = 30;
/** While no variant can be shown for this long, the experiment is stopped (review L1). */
export const EXPERIMENT_NO_SERVABLE_STOP_HOURS = 24;
/** Auto-apply waits when traffic of the epoch was reversed as invalid this recently (review L4). */
export const EXPERIMENT_REVERSAL_APPLY_HOLD_HOURS = 24;
/** Experiments kept per campaign (ended ones included); the list shows the newest this many. */
export const EXPERIMENT_MAX_PER_CAMPAIGN = 50;
export const EXPERIMENT_LIST_LIMIT = 50;
/** Confidence is shown as (1 − p) × 100, never above this (D13). */
export const EXPERIMENT_MAX_CONFIDENCE_PERCENT = 99.9;

/** Statuses that count as open: one per campaign (D2). */
export const OPEN_EXPERIMENT_STATUSES: readonly ExperimentStatus[] = ['running', 'paused'];

/** What one success is called in plain words, per goal. */
export const EXPERIMENT_GOAL_NOUNS: Record<ExperimentGoal, string> = {
  ctr: 'clicks',
  view_rate: 'video views',
  conversion_rate: 'conversions',
};

/**
 * The plain sentence of plan 13 D12, for the screen and the notification: "Ad B gets 23% more
 * clicks than Ad A. We are 97% sure this is not chance." `uplift` is a ratio (0.23 = 23%).
 */
export function experimentSentence(input: {
  goal: ExperimentGoal;
  leaderLabel: string;
  otherLabel: string;
  uplift: number | null;
  confidencePercent: number | null;
}): string {
  const noun = EXPERIMENT_GOAL_NOUNS[input.goal];
  const more =
    input.uplift === null
      ? `Ad ${input.leaderLabel} gets more ${noun} than Ad ${input.otherLabel}.`
      : `Ad ${input.leaderLabel} gets ${Math.round(input.uplift * 100).toString()}% more ${noun} than Ad ${input.otherLabel}.`;
  if (input.confidencePercent === null) return more;
  const sure = Number.isInteger(input.confidencePercent)
    ? input.confidencePercent.toString()
    : input.confidencePercent.toFixed(1);
  return `${more} We are ${sure}% sure this is not chance.`;
}
