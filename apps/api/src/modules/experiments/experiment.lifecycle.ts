/**
 * Status changes of A/B tests that other modules trigger (ABT-01, plan 13 D4, D5, D11):
 * - a variant's creative changes, or a variant runs again after a pause → a new epoch
 * - a variant is rejected or removed, or the campaign completes or stops → `stopped`, and the
 *   advertiser is told
 * - applying a winner pauses the losing ads with `pausedBy: 'experiment'` (only while the winner
 *   itself runs), then records `appliedAt`, so a retry finishes an apply a crash cut short
 * - a decision or an automatic stop sets `pendingFollowUp`; `followUpExperiment` does the
 *   auto-apply and the notification and clears it, and the hourly job finishes what is left
 * - traffic of an epoch reversed as invalid flags the experiment (`trafficReversedAt`)
 * Kept apart from experiment.service so the ad and campaign services can call it without a cycle.
 */
import {
  AdPausedBy,
  AdStatus,
  EXPERIMENT_MAX_DAYS,
  EXPERIMENT_REVERSAL_APPLY_HOLD_HOURS,
  ExperimentApplySkipReason,
  ExperimentStatus,
  ExperimentStopReason,
  OPEN_EXPERIMENT_STATUSES,
  experimentSentence,
} from '@adspherio/shared';
import { Types, trusted } from 'mongoose';

import { SYSTEM_CONTEXT, type RequestContext } from '@/lib/requestContext';
import { AdModel } from '@/modules/ads/ad.model';
import { audit } from '@/modules/audit/audit.service';
import { CampaignModel } from '@/modules/campaigns/campaign.model';
import { notify } from '@/modules/notifications/notification.service';
import { publishServingChanged } from '@/modules/serving/changes';

import { ExperimentModel, type Experiment } from './experiment.model';

const openStatus = () => trusted({ $in: [...OPEN_EXPERIMENT_STATUSES] });
const by = (ctx: RequestContext) => (ctx.actorId ? { by: new Types.ObjectId(ctx.actorId) } : {});
const toId = (id: Types.ObjectId | string) =>
  typeof id === 'string' ? new Types.ObjectId(id) : id;
const HOUR_MS = 3_600_000;

/** Plain words for the "stopped" notification. */
function stopReasonText(reason: ExperimentStopReason, variant?: string): string {
  switch (reason) {
    case ExperimentStopReason.VariantRejected:
      return `${variant ?? 'One of its ads'} was rejected in review.`;
    case ExperimentStopReason.VariantArchived:
      return `${variant ?? 'One of its ads'} was removed.`;
    case ExperimentStopReason.CampaignCompleted:
      return 'The campaign has ended.';
    case ExperimentStopReason.CampaignStopped:
      return 'The campaign was stopped.';
    case ExperimentStopReason.NoServableVariant:
      return 'None of its ads could be shown for 24 hours, so the campaign was not delivering.';
    default:
      return 'It was stopped.';
  }
}

/**
 * Ends one open experiment as `stopped`. Returns false when it was no longer open. The advertiser
 * is told unless they stopped it themselves.
 */
export async function stopExperiment(
  experiment: Experiment,
  reason: ExperimentStopReason,
  ctx: RequestContext,
  now: Date,
  variantAdId?: Types.ObjectId,
): Promise<boolean> {
  const pausedFor = experiment.pausedAt ? now.getTime() - experiment.pausedAt.getTime() : 0;
  const tell = reason !== ExperimentStopReason.Advertiser;
  const result = await ExperimentModel.updateOne(
    { _id: experiment._id, status: experiment.status },
    {
      $set: {
        status: ExperimentStatus.Stopped,
        stopReason: reason,
        endedAt: now,
        pausedMs: (experiment.pausedMs ?? 0) + Math.max(0, pausedFor),
        ...(tell ? { pendingFollowUp: true } : {}),
        ...(variantAdId ? { stopAdId: variantAdId } : {}),
      },
      $unset: { pausedAt: 1, leaderAdId: 1, leaderSince: 1, noServableSince: 1 },
      $push: { statusHistory: { status: ExperimentStatus.Stopped, at: now, ...by(ctx), reason } },
    },
  );
  if (result.modifiedCount !== 1) return false;
  await audit(ctx, {
    action: 'experiment.stop',
    targetType: 'experiment',
    targetId: experiment._id,
    before: { status: experiment.status },
    after: { status: ExperimentStatus.Stopped, reason },
  });
  publishServingChanged();
  if (tell) await followUpExperiment(experiment._id, now);
  return true;
}

/** D5: a variant was rejected or removed. */
export async function stopExperimentsOfAd(
  adId: Types.ObjectId | string,
  reason: typeof ExperimentStopReason.VariantRejected | typeof ExperimentStopReason.VariantArchived,
  ctx: RequestContext,
  now = new Date(),
): Promise<number> {
  const id = toId(adId);
  const open = await ExperimentModel.find({ 'variants.adId': id, status: openStatus() }).lean();
  let stopped = 0;
  for (const experiment of open)
    if (await stopExperiment(experiment, reason, ctx, now, id)) stopped += 1;
  return stopped;
}

/** D5: the campaign completed or was stopped. */
export async function stopExperimentsOfCampaign(
  campaignId: Types.ObjectId | string,
  reason:
    typeof ExperimentStopReason.CampaignCompleted | typeof ExperimentStopReason.CampaignStopped,
  ctx: RequestContext,
  now = new Date(),
): Promise<number> {
  const open = await ExperimentModel.find({
    campaignId: toId(campaignId),
    status: openStatus(),
  }).lean();
  let stopped = 0;
  for (const experiment of open)
    if (await stopExperiment(experiment, reason, ctx, now)) stopped += 1;
  return stopped;
}

/**
 * D4: a variant's creative changed, or it can run again after a pause or an admin hold. The open
 * experiments with this ad start a new epoch: old numbers stay but are no longer compared, and the
 * 24-hour leader streak starts again.
 */
export async function restartExperimentsOfAd(
  adId: Types.ObjectId | string,
  reason: 'creative_changed' | 'variant_running_again',
  ctx: RequestContext,
  now = new Date(),
): Promise<number> {
  const open = await ExperimentModel.find({ 'variants.adId': toId(adId), status: openStatus() })
    .select('_id epoch')
    .lean();
  let restarted = 0;
  for (const experiment of open) {
    const result = await ExperimentModel.updateOne(
      { _id: experiment._id, epoch: experiment.epoch, status: openStatus() },
      {
        $inc: { epoch: 1 },
        $set: { epochStartedAt: now },
        $unset: { leaderAdId: 1, leaderSince: 1 },
      },
    );
    if (result.modifiedCount !== 1) continue;
    restarted += 1;
    await audit(ctx, {
      action: 'experiment.restart',
      targetType: 'experiment',
      targetId: experiment._id,
      before: { epoch: experiment.epoch },
      after: { epoch: experiment.epoch + 1, reason, adId: toId(adId).toString() },
    });
  }
  // The token carries the epoch: the ad server must use the new one at once.
  if (restarted > 0) publishServingChanged();
  return restarted;
}

export type ApplyOutcome =
  | { applied: true; pausedAdIds: string[] }
  | { applied: false; reason: 'winner_not_running' | 'not_pending' };

/**
 * D11: pauses the losing ads of a decided experiment (`pausedBy: 'experiment'`), then records
 * when (security review L2, L3):
 * - only while the winning ad itself runs (approved, not held): otherwise pausing the others
 *   would leave the campaign with nothing to show
 * - each loser is paused with a conditional update, so running it again changes nothing twice;
 *   `appliedAt` is set last, so an apply a crash cut short can simply run again
 * Only running ads are paused; one the advertiser or an admin already paused stays as it is.
 */
export async function pauseLosers(
  experiment: Experiment,
  winnerAdId: Types.ObjectId,
  ctx: RequestContext,
  now: Date,
): Promise<ApplyOutcome> {
  const open = { _id: experiment._id, status: ExperimentStatus.WinnerFound };
  const unapplied = { ...open, appliedAt: trusted({ $exists: false }) };
  if (!(await ExperimentModel.exists(unapplied))) return { applied: false, reason: 'not_pending' };
  const winnerRuns = await AdModel.exists({
    _id: winnerAdId,
    status: AdStatus.Approved,
    adminHold: trusted({ $exists: false }),
  });
  if (!winnerRuns) return { applied: false, reason: 'winner_not_running' };

  const paused: string[] = [];
  for (const variant of experiment.variants) {
    if (variant.adId.equals(winnerAdId)) continue;
    const result = await AdModel.updateOne(
      { _id: variant.adId, status: AdStatus.Approved, adminHold: trusted({ $exists: false }) },
      {
        $set: { status: AdStatus.Paused, pausedBy: AdPausedBy.Experiment },
        $push: {
          statusHistory: {
            status: AdStatus.Paused,
            at: now,
            ...by(ctx),
            reason: 'experiment_loser',
          },
        },
      },
    );
    if (result.modifiedCount !== 1) continue;
    paused.push(variant.adId.toString());
    await audit(ctx, {
      action: 'ad.pause',
      targetType: 'ad',
      targetId: variant.adId,
      before: { status: AdStatus.Approved },
      after: {
        status: AdStatus.Paused,
        pausedBy: AdPausedBy.Experiment,
        experimentId: experiment._id.toString(),
      },
    });
  }
  if (paused.length > 0) publishServingChanged();
  const marked = await ExperimentModel.updateOne(unapplied, {
    $set: { appliedAt: now },
    $unset: { applySkipReason: 1 },
  });
  if (marked.modifiedCount !== 1) return { applied: false, reason: 'not_pending' };
  await audit(ctx, {
    action: 'experiment.apply',
    targetType: 'experiment',
    targetId: experiment._id,
    after: { winnerAdId: winnerAdId.toString(), pausedAdIds: paused },
  });
  return { applied: true, pausedAdIds: paused };
}

async function names(experiment: Experiment, adId?: Types.ObjectId) {
  const [campaign, ad] = await Promise.all([
    CampaignModel.findById(experiment.campaignId).select('name').lean(),
    adId ? AdModel.findById(adId).select('name').lean() : null,
  ]);
  return { campaignName: campaign?.name ?? 'your campaign', adName: ad?.name ?? null };
}

/** The notification of a decision or an automatic stop, built from the stored document. */
async function notifyOutcome(experiment: Experiment): Promise<void> {
  const base = {
    experimentName: experiment.name,
    campaignId: experiment.campaignId.toString(),
  };
  if (experiment.status === ExperimentStatus.WinnerFound && experiment.result?.winnerAdId) {
    const winnerAdId = experiment.result.winnerAdId;
    const winner = experiment.variants.find((variant) => variant.adId.equals(winnerAdId));
    // The sentence uses the closest other ad (the highest p-value), the most careful claim.
    const closest = [...experiment.result.comparisons].sort((a, b) => b.pValue - a.pValue)[0];
    const { campaignName, adName } = await names(experiment, winnerAdId);
    const label = winner?.label ?? 'A';
    await notify(experiment.advertiserId, 'experiment.winner_found', {
      ...base,
      campaignName,
      winnerLabel: label,
      winnerAdName: adName ?? 'the winning ad',
      sentence: experimentSentence({
        goal: experiment.goal,
        leaderLabel: label,
        otherLabel: closest?.label ?? 'A',
        uplift: closest?.uplift ?? null,
        confidencePercent: closest?.confidencePercent ?? null,
      }),
      applied: Boolean(experiment.appliedAt),
    });
  } else if (experiment.status === ExperimentStatus.NoWinner) {
    const { campaignName } = await names(experiment);
    await notify(experiment.advertiserId, 'experiment.no_winner', {
      ...base,
      campaignName,
      days: EXPERIMENT_MAX_DAYS,
    });
  } else if (
    experiment.status === ExperimentStatus.Stopped &&
    experiment.stopReason &&
    experiment.stopReason !== ExperimentStopReason.Advertiser
  ) {
    const stopAdId = experiment.stopAdId ?? undefined;
    const variant = stopAdId
      ? experiment.variants.find((item) => item.adId.equals(stopAdId))
      : undefined;
    const { campaignName, adName } = await names(experiment, variant?.adId);
    await notify(experiment.advertiserId, 'experiment.stopped', {
      ...base,
      campaignName,
      reason: stopReasonText(
        experiment.stopReason,
        variant ? `Ad ${variant.label}${adName ? ` (${adName})` : ''}` : undefined,
      ),
    });
  }
}

/** True when traffic of the experiment was reversed as invalid within the last 24 hours (L4). */
export const reversedRecently = (experiment: Experiment, now: Date) =>
  Boolean(
    experiment.trafficReversedAt &&
    now.getTime() - experiment.trafficReversedAt.getTime() <
      EXPERIMENT_REVERSAL_APPLY_HOLD_HOURS * HOUR_MS,
  );

/**
 * Finishes a decision or an automatic stop (review L3): with auto-apply the losing ads are paused
 * (unless the winner does not run or traffic was just reversed: then the reason is stored and the
 * advertiser can apply by hand), the advertiser is told, and `pendingFollowUp` is cleared. Safe to
 * run again: the hourly job calls it for anything a crash left pending.
 */
export async function followUpExperiment(
  experimentId: Types.ObjectId,
  now = new Date(),
): Promise<boolean> {
  let experiment = await ExperimentModel.findOne({
    _id: experimentId,
    pendingFollowUp: true,
  }).lean<Experiment>();
  if (!experiment) return false;
  const winnerAdId = experiment.result?.winnerAdId;
  if (
    experiment.status === ExperimentStatus.WinnerFound &&
    winnerAdId &&
    experiment.autoApply &&
    !experiment.appliedAt &&
    !experiment.applySkipReason
  ) {
    let skip: ExperimentApplySkipReason | null = null;
    if (reversedRecently(experiment, now)) skip = ExperimentApplySkipReason.TrafficReversed;
    else {
      const outcome = await pauseLosers(experiment, winnerAdId, SYSTEM_CONTEXT, now);
      if (!outcome.applied && outcome.reason === 'winner_not_running')
        skip = ExperimentApplySkipReason.WinnerNotRunning;
    }
    if (skip) {
      const recorded = await ExperimentModel.updateOne(
        { _id: experiment._id, appliedAt: trusted({ $exists: false }) },
        { $set: { applySkipReason: skip } },
      );
      if (recorded.modifiedCount === 1)
        await audit(SYSTEM_CONTEXT, {
          action: 'experiment.apply_skipped',
          targetType: 'experiment',
          targetId: experiment._id,
          after: { winnerAdId: winnerAdId.toString(), reason: skip },
        });
    }
    experiment = (await ExperimentModel.findById(experiment._id).lean<Experiment>())!;
  }
  await notifyOutcome(experiment);
  await ExperimentModel.updateOne(
    { _id: experiment._id, pendingFollowUp: true },
    { $unset: { pendingFollowUp: 1 } },
  );
  return true;
}

/** An (experiment, epoch) pair whose events were reversed as invalid. */
export interface ReversedEpoch {
  experimentId: Types.ObjectId;
  epoch: number;
}

/**
 * Invalid-traffic reversal (fraud review, security review L4): events of these epochs were found
 * invalid after they were counted. An open experiment in that epoch restarts its 24-hour leader
 * streak; a decided one (its result from that epoch) tells the advertiser that some traffic behind
 * the result was later found invalid. Both get `trafficReversedAt`, which holds auto-apply back for
 * 24 hours. Returns how many experiments were flagged.
 */
export async function flagReversedTraffic(
  epochs: readonly ReversedEpoch[],
  ctx: RequestContext,
  now = new Date(),
): Promise<number> {
  const byId = new Map<string, Set<number>>();
  for (const item of epochs) {
    const key = item.experimentId.toString();
    byId.set(key, (byId.get(key) ?? new Set()).add(item.epoch));
  }
  if (byId.size === 0) return 0;
  const experiments = await ExperimentModel.find({
    _id: trusted({ $in: [...byId.keys()].map((id) => new Types.ObjectId(id)) }),
  }).lean<Experiment[]>();
  let flagged = 0;
  for (const experiment of experiments) {
    const touched = byId.get(experiment._id.toString())!;
    const open = (OPEN_EXPERIMENT_STATUSES as readonly string[]).includes(experiment.status);
    const decided =
      (experiment.status === ExperimentStatus.WinnerFound ||
        experiment.status === ExperimentStatus.NoWinner) &&
      experiment.result !== undefined &&
      experiment.result !== null &&
      touched.has(experiment.result.epoch);
    if (open && touched.has(experiment.epoch)) {
      const result = await ExperimentModel.updateOne(
        { _id: experiment._id, epoch: experiment.epoch, status: openStatus() },
        { $set: { trafficReversedAt: now }, $unset: { leaderAdId: 1, leaderSince: 1 } },
      );
      if (result.modifiedCount !== 1) continue;
    } else if (decided) {
      const result = await ExperimentModel.updateOne(
        { _id: experiment._id, status: experiment.status },
        { $set: { trafficReversedAt: now } },
      );
      if (result.modifiedCount !== 1) continue;
      const { campaignName } = await names(experiment);
      await notify(experiment.advertiserId, 'experiment.traffic_reversed', {
        experimentName: experiment.name,
        campaignName,
        campaignId: experiment.campaignId.toString(),
        winnerFound: experiment.status === ExperimentStatus.WinnerFound,
      });
    } else continue;
    flagged += 1;
    await audit(ctx, {
      action: 'experiment.traffic_reversed',
      targetType: 'experiment',
      targetId: experiment._id,
      after: { epochs: [...touched], status: experiment.status },
    });
  }
  return flagged;
}
