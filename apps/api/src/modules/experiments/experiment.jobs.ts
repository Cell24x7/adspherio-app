/**
 * Hourly A/B test check (ABT-03, plan 13 D5, D9–D11, D13), job `experiments.check`. Each running
 * experiment is read fresh just before it is checked (security review M1):
 * 1. no variant servable for 24 hours in a row → `stopped` (`no_servable_variant`, review L1)
 * 2. every variant must be servable (approved, not held); otherwise the leader streak restarts
 * 3. the current epoch is evaluated: the best rate against each other ad (z-test, Bonferroni)
 * 4. a significant leader is remembered (`leaderSince`); it wins once it has stayed the
 *    significant leader for 24 hours in a row, so a chance peak at one check never wins. An hour
 *    in which no variant got a new trial (campaign paused, out of budget) does not count: the
 *    streak start moves forward by that hour (review L8)
 * 5. 30 days of running time (pauses not counted) without a winner → `no_winner`
 * A decision stores the numbers used and is conditional on everything it was made with (epoch,
 * leader, streak start, auto-apply, minimum sample). Auto-apply and the notification follow from
 * the stored document (`followUpExperiment`); the job finishes any follow-up a crash left.
 */
import {
  AdStatus,
  EXPERIMENT_LEADER_HOURS,
  EXPERIMENT_MAX_DAYS,
  EXPERIMENT_NO_SERVABLE_STOP_HOURS,
  ExperimentStatus,
  ExperimentStopReason,
} from '@adspherio/shared';
import { Types, trusted } from 'mongoose';

import { logger } from '@/lib/logger';
import { SYSTEM_CONTEXT } from '@/lib/requestContext';
import { AdModel } from '@/modules/ads/ad.model';
import { audit } from '@/modules/audit/audit.service';
import { publishServingChanged } from '@/modules/serving/changes';

import { followUpExperiment, stopExperiment } from './experiment.lifecycle';
import { ExperimentModel, type Experiment } from './experiment.model';
import { evaluateEpoch } from './experiment.results';
import type { Evaluation } from './experiment.stats';

const HOUR_MS = 3_600_000;
const DAY_MS = 86_400_000;

/** Running time without pauses. */
export const runningMs = (experiment: Experiment, now: Date) =>
  now.getTime() -
  experiment.startedAt.getTime() -
  experiment.pausedMs -
  (experiment.pausedAt ? now.getTime() - experiment.pausedAt.getTime() : 0);

/** The stored form of an evaluation (D11): the numbers used, with ids as ObjectIds. */
function storedResult(
  evaluation: Evaluation,
  epoch: number,
  at: Date,
  winnerAdId: Types.ObjectId | null,
) {
  return {
    at,
    epoch,
    minimumReached: evaluation.minimumReached,
    progress: evaluation.progress,
    alpha: evaluation.alpha,
    variants: evaluation.variants.map((variant) => ({
      ...variant,
      adId: new Types.ObjectId(variant.adId),
    })),
    ...(evaluation.leaderAdId ? { leaderAdId: new Types.ObjectId(evaluation.leaderAdId) } : {}),
    comparisons: evaluation.comparisons.map((comparison) => ({
      ...comparison,
      adId: new Types.ObjectId(comparison.adId),
    })),
    leaderSignificant: evaluation.leaderSignificant,
    ...(winnerAdId ? { winnerAdId } : {}),
  };
}

/** How many variants the ad server can show (approved, not held). */
async function servableVariants(experiment: Experiment): Promise<number> {
  return AdModel.countDocuments({
    _id: trusted({ $in: experiment.variants.map((variant) => variant.adId) }),
    status: AdStatus.Approved,
    adminHold: trusted({ $exists: false }),
  });
}

/**
 * Declares the winner (D10, D11). The update only matches when the experiment still has exactly
 * the values this decision was made with (review M1): a pause and resume, a new epoch, or a change
 * of auto-apply or the minimum sample in the meantime leaves it running for the next check.
 */
export async function declareWinner(
  experiment: Experiment,
  evaluation: Evaluation,
  now: Date,
): Promise<boolean> {
  if (!evaluation.leaderAdId || !experiment.leaderAdId || !experiment.leaderSince) return false;
  const winnerAdId = new Types.ObjectId(evaluation.leaderAdId);
  if (!experiment.leaderAdId.equals(winnerAdId)) return false;
  const decided = await ExperimentModel.findOneAndUpdate(
    {
      _id: experiment._id,
      status: ExperimentStatus.Running,
      epoch: experiment.epoch,
      leaderAdId: experiment.leaderAdId,
      leaderSince: experiment.leaderSince,
      autoApply: experiment.autoApply,
      minImpressions: experiment.minImpressions,
    },
    {
      $set: {
        status: ExperimentStatus.WinnerFound,
        endedAt: now,
        lastCheckedAt: now,
        result: storedResult(evaluation, experiment.epoch, now, winnerAdId),
        pendingFollowUp: true,
      },
      $unset: { noServableSince: 1 },
      $push: {
        statusHistory: { status: ExperimentStatus.WinnerFound, at: now, reason: 'significant' },
      },
    },
    { returnDocument: 'after' },
  ).lean<Experiment>();
  if (!decided) return false;
  await audit(SYSTEM_CONTEXT, {
    action: 'experiment.winner_found',
    targetType: 'experiment',
    targetId: experiment._id,
    before: { status: experiment.status },
    after: {
      status: ExperimentStatus.WinnerFound,
      winnerAdId: winnerAdId.toString(),
      epoch: decided.epoch,
      autoApply: decided.autoApply,
    },
  });
  publishServingChanged();
  // Auto-apply and the notification follow from the stored document, not from this copy.
  await followUpExperiment(decided._id, now);
  return true;
}

async function declareNoWinner(
  experiment: Experiment,
  evaluation: Evaluation,
  now: Date,
): Promise<boolean> {
  const result = await ExperimentModel.updateOne(
    { _id: experiment._id, status: ExperimentStatus.Running, epoch: experiment.epoch },
    {
      $set: {
        status: ExperimentStatus.NoWinner,
        endedAt: now,
        lastCheckedAt: now,
        result: storedResult(evaluation, experiment.epoch, now, null),
        pendingFollowUp: true,
      },
      $unset: { leaderAdId: 1, leaderSince: 1, noServableSince: 1 },
      $push: {
        statusHistory: { status: ExperimentStatus.NoWinner, at: now, reason: 'time_limit' },
      },
    },
  );
  if (result.modifiedCount !== 1) return false;
  await audit(SYSTEM_CONTEXT, {
    action: 'experiment.no_winner',
    targetType: 'experiment',
    targetId: experiment._id,
    before: { status: experiment.status },
    after: { status: ExperimentStatus.NoWinner, epoch: experiment.epoch },
  });
  publishServingChanged();
  await followUpExperiment(experiment._id, now);
  return true;
}

export type CheckOutcome = 'winner_found' | 'no_winner' | 'stopped' | 'leading' | 'waiting';

/**
 * Checks one running experiment, read fresh from the database (review M1): the copy the caller
 * holds may be an hour old by the time its turn comes.
 */
export async function checkExperiment(
  target: Pick<Experiment, '_id'> | Types.ObjectId,
  now: Date,
): Promise<CheckOutcome> {
  const id = target instanceof Types.ObjectId ? target : target._id;
  const experiment = await ExperimentModel.findOne({
    _id: id,
    status: ExperimentStatus.Running,
  }).lean<Experiment>();
  if (!experiment) return 'waiting';
  const running = {
    _id: experiment._id,
    status: ExperimentStatus.Running,
    epoch: experiment.epoch,
  };

  // L1: with no variant servable the campaign delivers nothing; after 24 hours the test stops.
  const servableCount = await servableVariants(experiment);
  if (servableCount === 0) {
    const since = experiment.noServableSince ?? now;
    if (now.getTime() - since.getTime() >= EXPERIMENT_NO_SERVABLE_STOP_HOURS * HOUR_MS) {
      if (
        await stopExperiment(
          experiment,
          ExperimentStopReason.NoServableVariant,
          SYSTEM_CONTEXT,
          now,
        )
      )
        return 'stopped';
      return 'waiting';
    }
  }
  const servable = servableCount === experiment.variants.length;

  const evaluation = await evaluateEpoch(experiment);
  const trials = evaluation.variants.map((variant) => variant.trials);
  // L8: new evidence = some variant got a trial since the last check of this epoch.
  const previous = experiment.lastTrialsEpoch === experiment.epoch ? experiment.lastTrials : null;
  const newEvidence = !previous || trials.some((count, index) => count > (previous[index] ?? 0));
  const set: Record<string, unknown> = {
    lastCheckedAt: now,
    lastTrials: trials,
    lastTrialsEpoch: experiment.epoch,
  };
  const unset: Record<string, 1> = {};
  if (servableCount === 0) {
    if (!experiment.noServableSince) set.noServableSince = now;
  } else if (experiment.noServableSince) unset.noServableSince = 1;

  let outcome: CheckOutcome = 'waiting';
  if (servable && evaluation.leaderSignificant && evaluation.leaderAdId) {
    const leader = new Types.ObjectId(evaluation.leaderAdId);
    let since =
      experiment.leaderAdId?.equals(leader) && experiment.leaderSince
        ? experiment.leaderSince
        : null;
    if (since && !newEvidence && experiment.lastCheckedAt) {
      // An hour without data: the streak start moves forward by it, never past now.
      const idle = Math.max(0, now.getTime() - experiment.lastCheckedAt.getTime());
      since = new Date(Math.min(now.getTime(), since.getTime() + idle));
    }
    if (
      since &&
      since.getTime() === experiment.leaderSince?.getTime() &&
      now.getTime() - since.getTime() >= EXPERIMENT_LEADER_HOURS * HOUR_MS
    ) {
      if (await declareWinner(experiment, evaluation, now)) return 'winner_found';
      // Something changed meanwhile (a pause, a setting): the next check decides again.
      return 'waiting';
    }
    if (!since) {
      set.leaderAdId = leader;
      set.leaderSince = now;
    } else if (since.getTime() !== experiment.leaderSince?.getTime()) set.leaderSince = since;
    outcome = 'leading';
  } else {
    // No significant leader at this check (or a variant cannot run): the streak starts again.
    unset.leaderAdId = 1;
    unset.leaderSince = 1;
  }
  await ExperimentModel.updateOne(running, {
    $set: set,
    ...(Object.keys(unset).length ? { $unset: unset } : {}),
  });
  if (runningMs(experiment, now) >= EXPERIMENT_MAX_DAYS * DAY_MS) {
    if (await declareNoWinner(experiment, evaluation, now)) return 'no_winner';
  }
  return outcome;
}

/** One run of the hourly job over every running experiment, then any follow-up left pending. */
export async function checkExperiments(now = new Date()): Promise<Record<CheckOutcome, number>> {
  const counts: Record<CheckOutcome, number> = {
    winner_found: 0,
    no_winner: 0,
    stopped: 0,
    leading: 0,
    waiting: 0,
  };
  // Only the ids: each experiment is read again just before its check (M1).
  const running = await ExperimentModel.find({ status: ExperimentStatus.Running })
    .sort({ startedAt: 1 })
    .select('_id')
    .lean<{ _id: Types.ObjectId }[]>();
  for (const { _id } of running) {
    try {
      counts[await checkExperiment(_id, now)] += 1;
    } catch (error) {
      // One broken experiment must not stop the others.
      logger.error({ err: error, experimentId: _id.toString() }, 'experiment check failed');
    }
  }
  // L3: an auto-apply or a notification that a crash cut short is finished now.
  const pending = await ExperimentModel.find({ pendingFollowUp: true })
    .select('_id')
    .lean<{ _id: Types.ObjectId }[]>();
  for (const { _id } of pending) {
    try {
      await followUpExperiment(_id, now);
    } catch (error) {
      logger.error({ err: error, experimentId: _id.toString() }, 'experiment follow-up failed');
    }
  }
  return counts;
}
