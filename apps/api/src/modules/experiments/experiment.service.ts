/**
 * A/B tests for advertisers and admins (ABT-01, plan 13 D1–D5, D11). Advertisers only see and
 * change their own; experiments of other advertisers are reported as not found. Every status
 * change is audit logged and tells the ad server (the snapshot carries the running experiment).
 */
import {
  AdFormat,
  AdStatus,
  CampaignStatus,
  ConversionGoalStatus,
  EXPERIMENT_LIST_LIMIT,
  EXPERIMENT_MAX_PER_CAMPAIGN,
  EXPERIMENT_VARIANT_LABELS,
  ExperimentGoal,
  ExperimentStatus,
  ExperimentStopReason,
  OPEN_EXPERIMENT_STATUSES,
  type AdPausedBy,
  type CreateExperimentRequest,
  type ExperimentDto,
  type ExperimentResultDto,
  type UpdateExperimentRequest,
} from '@adspherio/shared';
import { Types, trusted } from 'mongoose';

import { badRequest, conflict, notFound } from '@/lib/errors';
import type { RequestContext } from '@/lib/requestContext';
import { AdModel, type Ad } from '@/modules/ads/ad.model';
import { audit } from '@/modules/audit/audit.service';
import { CampaignModel } from '@/modules/campaigns/campaign.model';
import { ownCampaign } from '@/modules/campaigns/campaign.service';
import { ConversionGoalModel } from '@/modules/conversions/conversionGoal.model';
import { publishServingChanged } from '@/modules/serving/changes';

import { pauseLosers, stopExperiment } from './experiment.lifecycle';
import { ExperimentModel, type Experiment } from './experiment.model';
import { evaluateEpoch, toResultsDto } from './experiment.results';

const oid = (id: string) => new Types.ObjectId(id);
const iso = (date: Date | null | undefined) => (date ? date.toISOString() : null);
const isOpen = (status: ExperimentStatus) =>
  (OPEN_EXPERIMENT_STATUSES as readonly string[]).includes(status);
const by = (ctx: RequestContext) => (ctx.actorId ? { by: oid(ctx.actorId) } : {});

/** Campaigns that can no longer run a test (D3). */
const ENDED_CAMPAIGN: readonly CampaignStatus[] = [
  CampaignStatus.Completed,
  CampaignStatus.Stopped,
  CampaignStatus.Rejected,
];

// ---------------------------------------------------------------------------------------------
// Responses
// ---------------------------------------------------------------------------------------------

type StoredResult = NonNullable<Experiment['result']>;

function resultDto(result: StoredResult): ExperimentResultDto {
  return {
    epoch: result.epoch,
    at: result.at.toISOString(),
    minimumReached: result.minimumReached,
    progress: result.progress,
    alpha: result.alpha,
    variants: result.variants.map((variant) => ({
      label: variant.label,
      adId: variant.adId.toString(),
      impressions: variant.impressions,
      trials: variant.trials,
      successes: variant.successes,
      rate: variant.rate ?? null,
      upliftVsA: variant.upliftVsA ?? null,
    })),
    leaderAdId: result.leaderAdId?.toString() ?? null,
    comparisons: result.comparisons.map((comparison) => ({
      label: comparison.label,
      adId: comparison.adId.toString(),
      z: comparison.z,
      pValue: comparison.pValue,
      uplift: comparison.uplift ?? null,
      confidencePercent: comparison.confidencePercent ?? null,
      significant: comparison.significant,
    })),
    leaderSignificant: result.leaderSignificant,
    winnerAdId: result.winnerAdId?.toString() ?? null,
  };
}

/** Experiments as DTOs; open ones get the live numbers of their current epoch. */
export async function toExperimentDtos(
  experiments: Experiment[],
  now = new Date(),
): Promise<ExperimentDto[]> {
  const adIds = [
    ...new Set(experiments.flatMap((item) => item.variants.map((v) => v.adId.toString()))),
  ].map(oid);
  const ads = await AdModel.find({ _id: trusted({ $in: adIds }) })
    .select('name status pausedBy')
    .lean<Pick<Ad, '_id' | 'name' | 'status' | 'pausedBy'>[]>();
  const adById = new Map(ads.map((ad) => [ad._id.toString(), ad]));
  return Promise.all(
    experiments.map(async (experiment): Promise<ExperimentDto> => {
      const live = isOpen(experiment.status)
        ? toResultsDto(await evaluateEpoch(experiment), experiment.epoch, now)
        : null;
      return {
        id: experiment._id.toString(),
        campaignId: experiment.campaignId.toString(),
        name: experiment.name,
        goal: experiment.goal,
        conversionGoalId: experiment.conversionGoalId?.toString() ?? null,
        minImpressions: experiment.minImpressions,
        autoApply: experiment.autoApply,
        status: experiment.status,
        variants: experiment.variants.map((variant) => {
          const ad = adById.get(variant.adId.toString());
          return {
            label: variant.label,
            adId: variant.adId.toString(),
            adName: ad?.name ?? 'Deleted ad',
            adStatus: ad?.status ?? AdStatus.Archived,
            pausedBy:
              ad?.status === AdStatus.Paused
                ? ((ad.pausedBy as AdPausedBy | undefined) ?? null)
                : null,
          };
        }),
        epoch: experiment.epoch,
        epochStartedAt: experiment.epochStartedAt.toISOString(),
        startedAt: experiment.startedAt.toISOString(),
        endedAt: iso(experiment.endedAt),
        stopReason: experiment.stopReason ?? null,
        leader:
          experiment.leaderAdId && experiment.leaderSince
            ? {
                adId: experiment.leaderAdId.toString(),
                since: experiment.leaderSince.toISOString(),
              }
            : null,
        appliedAt: iso(experiment.appliedAt),
        applySkipReason: experiment.applySkipReason ?? null,
        trafficReversedAt: iso(experiment.trafficReversedAt),
        noServableSince: iso(experiment.noServableSince),
        result: experiment.result ? resultDto(experiment.result) : null,
        live,
        createdAt: experiment.createdAt.toISOString(),
      };
    }),
  );
}

async function toDto(experiment: Experiment): Promise<ExperimentDto> {
  return (await toExperimentDtos([experiment]))[0]!;
}

// ---------------------------------------------------------------------------------------------
// Loading
// ---------------------------------------------------------------------------------------------

export async function ownExperiment(
  advertiserId: string,
  experimentId: string,
): Promise<Experiment> {
  if (!Types.ObjectId.isValid(experimentId)) throw notFound('A/B test not found');
  const experiment = await ExperimentModel.findOne({
    _id: oid(experimentId),
    advertiserId: oid(advertiserId),
  }).lean<Experiment>();
  if (!experiment) throw notFound('A/B test not found');
  return experiment;
}

const reload = async (id: Types.ObjectId) =>
  (await ExperimentModel.findById(id).lean<Experiment>())!;

export async function listExperiments(
  advertiserId: string,
  campaignId: string,
): Promise<ExperimentDto[]> {
  const campaign = await ownCampaign(advertiserId, campaignId);
  // The newest ones only (review L7): each open one is evaluated live.
  const experiments = await ExperimentModel.find({ campaignId: campaign._id })
    .sort({ createdAt: -1 })
    .limit(EXPERIMENT_LIST_LIMIT)
    .lean<Experiment[]>();
  return toExperimentDtos(experiments);
}

/** Admin campaign detail: the same experiments, read only (D12). */
export async function listExperimentsForAdmin(campaignId: string): Promise<ExperimentDto[]> {
  if (!(await CampaignModel.exists({ _id: oid(campaignId) }))) throw notFound('Campaign not found');
  const experiments = await ExperimentModel.find({ campaignId: oid(campaignId) })
    .sort({ createdAt: -1 })
    .limit(EXPERIMENT_LIST_LIMIT)
    .lean<Experiment[]>();
  return toExperimentDtos(experiments);
}

export async function getExperiment(
  advertiserId: string,
  experimentId: string,
): Promise<ExperimentDto> {
  return toDto(await ownExperiment(advertiserId, experimentId));
}

// ---------------------------------------------------------------------------------------------
// Starting (D3)
// ---------------------------------------------------------------------------------------------

type VariantAd = Pick<Ad, '_id' | 'name' | 'status' | 'format' | 'banners' | 'video' | 'adminHold'>;

/** Banner sizes as a stable key ("300x250,728x90"), to compare variants. */
const sizesKey = (ad: VariantAd) =>
  [...new Set(ad.banners.map((banner) => banner.sizeKey))].sort().join(',');

export async function startExperiment(
  advertiserId: string,
  campaignId: string,
  input: CreateExperimentRequest,
  ctx: RequestContext,
  now = new Date(),
): Promise<ExperimentDto> {
  const campaign = await ownCampaign(advertiserId, campaignId);
  if (ENDED_CAMPAIGN.includes(campaign.status))
    throw conflict('This campaign is not running, so it cannot have an A/B test');
  if (campaign.status === CampaignStatus.Draft)
    throw conflict('Submit the campaign and get its ads approved before starting an A/B test');
  if (
    await ExperimentModel.exists({
      campaignId: campaign._id,
      status: trusted({ $in: [...OPEN_EXPERIMENT_STATUSES] }),
    })
  )
    throw conflict('This campaign already has an A/B test. Stop it before starting another.');
  if (
    (await ExperimentModel.countDocuments({ campaignId: campaign._id })) >=
    EXPERIMENT_MAX_PER_CAMPAIGN
  )
    throw conflict(
      `A campaign can have at most ${EXPERIMENT_MAX_PER_CAMPAIGN.toString()} A/B tests. Copy the campaign to test more.`,
    );

  const found = await AdModel.find({
    _id: trusted({ $in: input.adIds.map(oid) }),
    campaignId: campaign._id,
  })
    .select('name status format banners video adminHold')
    .lean<VariantAd[]>();
  const byId = new Map(found.map((ad) => [ad._id.toString(), ad]));
  const variants: VariantAd[] = [];
  for (const [index, id] of input.adIds.entries()) {
    const ad = byId.get(id.toLowerCase());
    const path = `adIds.${index.toString()}`;
    if (!ad)
      throw badRequest('Choose ads of this campaign', [
        { path, message: 'This ad is not in the campaign' },
      ]);
    const runnable =
      ad.status === AdStatus.Approved &&
      !ad.adminHold &&
      (ad.format !== AdFormat.Video || ad.video?.processing === 'ready');
    if (!runnable)
      throw badRequest('Every ad in the test must be approved and running', [
        { path, message: `"${ad.name}" is not running` },
      ]);
    variants.push(ad);
  }

  // Same format and the same sizes, so each variant can show wherever the others can.
  const first = variants[0]!;
  for (const [index, ad] of variants.entries()) {
    const path = `adIds.${index.toString()}`;
    if (ad.format !== first.format || ad.format !== campaign.format)
      throw badRequest('The ads must have the same format', [
        { path, message: 'A different format' },
      ]);
    if (ad.format === AdFormat.Banner && sizesKey(ad) !== sizesKey(first))
      throw badRequest('The banner ads must have the same sizes', [
        { path, message: `Sizes ${sizesKey(ad)} instead of ${sizesKey(first)}` },
      ]);
  }

  if (input.goal === ExperimentGoal.ViewRate && campaign.format !== AdFormat.Video)
    throw badRequest('View rate can only be tested in a video campaign', [
      { path: 'goal', message: 'Choose CTR or conversion rate' },
    ]);
  let conversionGoalId: Types.ObjectId | undefined;
  if (input.goal === ExperimentGoal.ConversionRate) {
    const goalId = input.conversionGoalId!;
    const onCampaign = campaign.conversionGoalIds.map(String).includes(goalId.toLowerCase());
    const active =
      onCampaign &&
      (await ConversionGoalModel.exists({
        _id: oid(goalId),
        advertiserId: oid(advertiserId),
        status: ConversionGoalStatus.Active,
      }));
    if (!active)
      throw badRequest('Choose an active conversion goal of this campaign', [
        { path: 'conversionGoalId', message: 'Add the goal to the campaign first' },
      ]);
    conversionGoalId = oid(goalId);
  }

  let experiment: Experiment;
  try {
    const doc = await ExperimentModel.create({
      advertiserId: oid(advertiserId),
      campaignId: campaign._id,
      name: input.name,
      variants: variants.map((ad, index) => ({
        label: EXPERIMENT_VARIANT_LABELS[index],
        adId: ad._id,
      })),
      goal: input.goal,
      ...(conversionGoalId ? { conversionGoalId } : {}),
      minImpressions: input.minImpressions,
      autoApply: input.autoApply,
      status: ExperimentStatus.Running,
      statusHistory: [{ status: ExperimentStatus.Running, at: now, ...by(ctx) }],
      epoch: 1,
      epochStartedAt: now,
      startedAt: now,
    });
    experiment = doc.toObject();
  } catch (error) {
    // Two starts at once: the partial unique index keeps one open experiment (D2).
    if ((error as { code?: number }).code === 11000)
      throw conflict('This campaign already has an A/B test. Stop it before starting another.');
    throw error;
  }
  await audit(ctx, {
    action: 'experiment.start',
    targetType: 'experiment',
    targetId: experiment._id,
    after: {
      campaignId: campaign._id.toString(),
      name: input.name,
      goal: input.goal,
      adIds: variants.map((ad) => ad._id.toString()),
      minImpressions: input.minImpressions,
      autoApply: input.autoApply,
    },
  });
  publishServingChanged();
  return toDto(experiment);
}

// ---------------------------------------------------------------------------------------------
// Changes
// ---------------------------------------------------------------------------------------------

export async function updateExperiment(
  advertiserId: string,
  experimentId: string,
  input: UpdateExperimentRequest,
  ctx: RequestContext,
): Promise<ExperimentDto> {
  const experiment = await ownExperiment(advertiserId, experimentId);
  const set: Record<string, unknown> = {};
  if (input.name !== undefined) set.name = input.name;
  if (input.minImpressions !== undefined || input.autoApply !== undefined) {
    if (!isOpen(experiment.status))
      throw conflict('This A/B test has ended: only its name can change');
    if (input.minImpressions !== undefined) set.minImpressions = input.minImpressions;
    if (input.autoApply !== undefined) set.autoApply = input.autoApply;
  }
  // The sample and auto-apply only change while the test is open: the hourly check may end it
  // between the read above and this write (review L5).
  const settingsChange = 'minImpressions' in set || 'autoApply' in set;
  const result = await ExperimentModel.updateOne(
    {
      _id: experiment._id,
      ...(settingsChange ? { status: trusted({ $in: [...OPEN_EXPERIMENT_STATUSES] }) } : {}),
    },
    { $set: set },
  );
  if (result.matchedCount !== 1)
    throw conflict('This A/B test has ended meanwhile: only its name can change. Reload the page.');
  await audit(ctx, {
    action: 'experiment.update',
    targetType: 'experiment',
    targetId: experiment._id,
    before: Object.fromEntries(
      Object.keys(set).map((key) => [key, experiment[key as keyof Experiment]]),
    ),
    after: set,
  });
  return toDto(await reload(experiment._id));
}

/** D2: the campaign serves all its ads as before and data stops counting. */
export async function pauseExperiment(
  advertiserId: string,
  experimentId: string,
  ctx: RequestContext,
  now = new Date(),
): Promise<ExperimentDto> {
  const experiment = await ownExperiment(advertiserId, experimentId);
  if (experiment.status !== ExperimentStatus.Running)
    throw conflict('This A/B test is not running');
  const result = await ExperimentModel.updateOne(
    { _id: experiment._id, status: ExperimentStatus.Running },
    {
      $set: { status: ExperimentStatus.Paused, pausedAt: now },
      // The 24-hour leader streak needs checks in a row: it starts again after the pause.
      $unset: { leaderAdId: 1, leaderSince: 1, noServableSince: 1 },
      $push: { statusHistory: { status: ExperimentStatus.Paused, at: now, ...by(ctx) } },
    },
  );
  if (result.modifiedCount !== 1)
    throw conflict('The A/B test changed meanwhile. Reload and try again.');
  await audit(ctx, {
    action: 'experiment.pause',
    targetType: 'experiment',
    targetId: experiment._id,
    before: { status: experiment.status },
    after: { status: ExperimentStatus.Paused },
  });
  publishServingChanged();
  return toDto(await reload(experiment._id));
}

/** D2: resume continues the same epoch. */
export async function resumeExperiment(
  advertiserId: string,
  experimentId: string,
  ctx: RequestContext,
  now = new Date(),
): Promise<ExperimentDto> {
  const experiment = await ownExperiment(advertiserId, experimentId);
  if (experiment.status !== ExperimentStatus.Paused) throw conflict('This A/B test is not paused');
  const pausedFor = experiment.pausedAt ? now.getTime() - experiment.pausedAt.getTime() : 0;
  const result = await ExperimentModel.updateOne(
    { _id: experiment._id, status: ExperimentStatus.Paused },
    {
      $set: {
        status: ExperimentStatus.Running,
        pausedMs: experiment.pausedMs + Math.max(0, pausedFor),
      },
      $unset: { pausedAt: 1 },
      $push: { statusHistory: { status: ExperimentStatus.Running, at: now, ...by(ctx) } },
    },
  );
  if (result.modifiedCount !== 1)
    throw conflict('The A/B test changed meanwhile. Reload and try again.');
  await audit(ctx, {
    action: 'experiment.resume',
    targetType: 'experiment',
    targetId: experiment._id,
    before: { status: experiment.status },
    after: { status: ExperimentStatus.Running },
  });
  publishServingChanged();
  return toDto(await reload(experiment._id));
}

export async function stopExperimentByAdvertiser(
  advertiserId: string,
  experimentId: string,
  ctx: RequestContext,
  now = new Date(),
): Promise<ExperimentDto> {
  const experiment = await ownExperiment(advertiserId, experimentId);
  if (!isOpen(experiment.status)) throw conflict('This A/B test has already ended');
  if (!(await stopExperiment(experiment, ExperimentStopReason.Advertiser, ctx, now)))
    throw conflict('The A/B test changed meanwhile. Reload and try again.');
  return toDto(await reload(experiment._id));
}

/**
 * D11: "Apply winner" when auto-apply was off or was skipped: pauses the losing ads. Only while
 * the winning ad runs (review L2). An apply that a crash cut short (losers paused, `appliedAt` not
 * yet set) can be run again (L3).
 */
export async function applyWinner(
  advertiserId: string,
  experimentId: string,
  ctx: RequestContext,
  now = new Date(),
): Promise<ExperimentDto> {
  const experiment = await ownExperiment(advertiserId, experimentId);
  const winner = experiment.result?.winnerAdId;
  if (experiment.status !== ExperimentStatus.WinnerFound || !winner)
    throw conflict('This A/B test has no winner to apply');
  if (experiment.appliedAt) throw conflict('The winner was already applied');
  const campaign = await CampaignModel.findById(experiment.campaignId).select('status').lean();
  if (!campaign || ENDED_CAMPAIGN.includes(campaign.status))
    throw conflict('This campaign has ended');
  const outcome = await pauseLosers(experiment, winner, ctx, now);
  if (!outcome.applied) {
    if (outcome.reason === 'winner_not_running') {
      const label =
        experiment.variants.find((variant) => variant.adId.equals(winner))?.label ?? 'A';
      throw conflict(
        `Ad ${label}, the winner, is not running (paused, on hold or removed), so the other ads were not paused. Resume it first.`,
      );
    }
    throw conflict('The winner was already applied');
  }
  return toDto(await reload(experiment._id));
}
