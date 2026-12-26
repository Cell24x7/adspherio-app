/**
 * Advertiser campaigns (CMP-01, CMP-02, CMP-04; plan 06 A1–A4, A10, A15, A22).
 * Campaigns of other advertisers are reported as not found.
 */
import {
  AdFormat,
  AdStatus,
  CampaignStatus,
  ConversionGoalStatus,
  DEFAULT_CHANNELS,
  DEFAULT_VIDEO_PLACEMENTS,
  LEGACY_CHANNELS,
  SOCIAL_CHANNELS,
  ExperimentStopReason,
  GeoLevel,
  PlacementType,
  SiteStatus,
  VideoPlacement,
  buildPageMeta,
  campaignBudgetSchema,
  campaignPlacementSchema,
  campaignTargetingSchema,
  floorBidPaise,
  formatINR,
  isInterestSlug,
  paise,
  type CampaignBasics,
  type CampaignBudget,
  type CampaignDetail,
  type CampaignInfo,
  type CampaignPlacement,
  type CampaignTargeting,
  type FieldError,
  type GeoRule,
  type PageMeta,
  type UpdateCampaignRequest,
  type InventoryChannel,
} from '@adspherio/shared';
import { Types, trusted, type Model, type QueryFilter } from 'mongoose';
import type { z } from 'zod';

import { env } from '@/config/env';
import { badRequest, conflict, notFound } from '@/lib/errors';
import type { RequestContext } from '@/lib/requestContext';
import { AdModel } from '@/modules/ads/ad.model';
import { CampaignPlacementModel } from '@/modules/placements/placement.model';
import { queueAiReviews } from '@/modules/ai/reviewQueue';
import { audit } from '@/modules/audit/audit.service';
import { CategoryModel } from '@/modules/categories/category.model';
import { ConversionGoalModel } from '@/modules/conversions/conversionGoal.model';
import { stopExperimentsOfCampaign } from '@/modules/experiments/experiment.lifecycle';
import { assertValidGeoRules } from '@/modules/geo/geo.rules';
import { notify, notifyAdmins } from '@/modules/notifications/notification.service';
import { getSettings } from '@/modules/settings/settings.service';
import { SiteModel } from '@/modules/sites/site.model';
import { UserModel } from '@/modules/users/user.model';
import { channelOf, isSocialCampaign, toSocialCampaignInfo } from '@/modules/social/social.info';

import { StatsDailyModel } from '@/modules/stats/statsDaily.model';
import { CampaignModel, type Campaign } from './campaign.model';
import { FINAL_STATUSES, assertMove, isSubmitted, runningStatusFor } from './campaign.status';

type CampaignDoc = Campaign & { createdAt: Date; updatedAt: Date };
type StoredGeoRule = Campaign['targeting']['geoInclude'][number];

const escapeRegex = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const iso = (date: Date | null | undefined) => (date ? date.toISOString() : null);
const oid = (id: string) => new Types.ObjectId(id);

// ---------------------------------------------------------------------------------------------
// Conversions
// ---------------------------------------------------------------------------------------------

export function geoRuleToStored(rule: GeoRule) {
  return rule.level === GeoLevel.Radius
    ? {
        level: rule.level,
        label: rule.label,
        center: { type: 'Point' as const, coordinates: [rule.center.lng, rule.center.lat] },
        radiusKm: rule.radiusKm,
      }
    : { level: rule.level, code: rule.code, label: rule.label };
}

export function geoRuleFromStored(rule: StoredGeoRule): GeoRule {
  if (rule.level === GeoLevel.Radius) {
    const [lng = 0, lat = 0] = rule.center?.coordinates ?? [];
    return {
      level: 'radius',
      label: rule.label ?? '',
      center: { lat, lng },
      radiusKm: rule.radiusKm ?? 1,
    };
  }
  return { level: rule.level, code: rule.code ?? '', label: rule.label ?? rule.code ?? '' };
}

type AdCounts = CampaignInfo['ads'];
const EMPTY_COUNTS: AdCounts = { total: 0, approved: 0, pendingReview: 0, rejected: 0, draft: 0 };

async function adCountsFor(campaignIds: Types.ObjectId[]): Promise<Map<string, AdCounts>> {
  const rows = await AdModel.aggregate<{ _id: { c: Types.ObjectId; s: string }; n: number }>([
    {
      $match: {
        campaignId: trusted({ $in: campaignIds }),
        status: trusted({ $ne: AdStatus.Archived }),
      },
    },
    { $group: { _id: { c: '$campaignId', s: '$status' }, n: { $sum: 1 } } },
  ]);
  const map = new Map<string, AdCounts>();
  for (const row of rows) {
    const key = row._id.c.toString();
    const counts = map.get(key) ?? { ...EMPTY_COUNTS };
    counts.total += row.n;
    if (row._id.s === AdStatus.Approved || row._id.s === AdStatus.Paused) counts.approved += row.n;
    if (row._id.s === AdStatus.PendingReview) counts.pendingReview += row.n;
    if (row._id.s === AdStatus.Rejected) counts.rejected += row.n;
    if (row._id.s === AdStatus.Draft) counts.draft += row.n;
    map.set(key, counts);
  }
  return map;
}

/** Where a campaign may show (plan 15 R18); none stored (before M13) = websites only. */
export function channelsOf(campaign: Pick<CampaignDoc, 'placement'>): InventoryChannel[] {
  const stored = (campaign.placement.channels as InventoryChannel[] | undefined) ?? [];
  return stored.length > 0 ? [...stored] : [...LEGACY_CHANNELS];
}

/** Where a video campaign may play (plan 14 V2); none stored (before VST-01) = both. */
export function videoPlacementsOf(campaign: Pick<CampaignDoc, 'placement'>): VideoPlacement[] {
  const stored = (campaign.placement.videoPlacements as VideoPlacement[] | undefined) ?? [];
  return stored.length > 0 ? [...stored] : [...DEFAULT_VIDEO_PLACEMENTS];
}

export function toCampaignInfo(
  campaign: CampaignDoc,
  counts: AdCounts = EMPTY_COUNTS,
): CampaignInfo {
  const t = campaign.targeting;
  return {
    id: campaign._id.toString(),
    name: campaign.name,
    channel: channelOf(campaign),
    social: toSocialCampaignInfo(campaign),
    format: campaign.format,
    pricingModel: campaign.pricingModel,
    bidPaise: campaign.bidPaise ?? null,
    totalBudgetPaise: campaign.totalBudgetPaise ?? null,
    dailyBudgetPaise: campaign.dailyBudgetPaise ?? null,
    spentPaise: campaign.spentPaise,
    pacing: campaign.pacing,
    startAt: iso(campaign.schedule.startAt),
    endAt: iso(campaign.schedule.endAt),
    placement: {
      type: campaign.placement.type,
      categorySlugs: campaign.placement.categorySlugs,
      siteIds: campaign.placement.siteIds.map(String),
      excludedCategorySlugs: campaign.placement.excludedCategorySlugs,
      videoPlacements: videoPlacementsOf(campaign),
      channels: channelsOf(campaign),
      channelsSet: ((campaign.placement.channels as unknown[] | undefined)?.length ?? 0) > 0,
    },
    targeting: {
      geoInclude: t.geoInclude.map(geoRuleFromStored),
      geoExclude: t.geoExclude.map(geoRuleFromStored),
      devices: t.devices,
      os: t.os,
      languages: t.languages,
      dayParts: t.dayParts.map((part) => ({
        days: part.days,
        startMinute: part.startMinute,
        endMinute: part.endMinute,
      })),
      frequencyCap: t.frequencyCap
        ? {
            count: t.frequencyCap.count,
            periodHours: t.frequencyCap.periodHours === 168 ? 168 : 24,
          }
        : null,
      // Campaigns saved before INT-02 have no list.
      interests: (t.interests ?? []).filter(isInterestSlug),
    },
    // Campaigns saved before CNV-04 have no list (lean reads skip defaults).
    conversionGoalIds:
      (campaign.conversionGoalIds as Types.ObjectId[] | undefined)?.map(String) ?? [],
    status: campaign.status,
    wizardStep: campaign.wizardStep,
    adminHold: campaign.adminHold
      ? { reason: campaign.adminHold.reason, at: campaign.adminHold.at.toISOString() }
      : null,
    ads: counts,
    submittedAt: iso(campaign.submittedAt),
    completedAt: iso(campaign.completedAt),
    createdAt: campaign.createdAt.toISOString(),
    updatedAt: campaign.updatedAt.toISOString(),
  };
}

export async function toCampaignDetail(campaign: CampaignDoc): Promise<CampaignDetail> {
  const counts = (await adCountsFor([campaign._id])).get(campaign._id.toString());
  const adminIds = new Set(
    (
      await UserModel.find({
        _id: trusted({
          $in: campaign.statusHistory.flatMap((entry) => (entry.by ? [entry.by] : [])),
        }),
        role: 'admin',
      })
        .select('_id')
        .lean()
    ).map((user) => user._id.toString()),
  );
  return {
    ...toCampaignInfo(campaign, counts),
    statusHistory: campaign.statusHistory.map((entry) => ({
      status: entry.status,
      at: entry.at.toISOString(),
      reason: entry.reason ?? null,
      note: entry.note ?? null,
      byAdmin: entry.by ? adminIds.has(entry.by.toString()) : false,
    })),
  };
}

// ---------------------------------------------------------------------------------------------
// Loading
// ---------------------------------------------------------------------------------------------

export async function ownCampaign(advertiserId: string, campaignId: string): Promise<CampaignDoc> {
  if (!Types.ObjectId.isValid(campaignId)) throw notFound('Campaign not found');
  const campaign = await CampaignModel.findOne({
    _id: oid(campaignId),
    advertiserId: oid(advertiserId),
  }).lean<CampaignDoc>();
  if (!campaign) throw notFound('Campaign not found');
  return campaign;
}

export async function loadCampaign(campaignId: string): Promise<CampaignDoc> {
  if (!Types.ObjectId.isValid(campaignId)) throw notFound('Campaign not found');
  const campaign = await CampaignModel.findById(campaignId).lean<CampaignDoc>();
  if (!campaign) throw notFound('Campaign not found');
  return campaign;
}

export interface CampaignListFilter {
  page: number;
  limit: number;
  status?: string | undefined;
  format?: string | undefined;
  q?: string | undefined;
  advertiserId?: string | undefined;
  /** `name`, `-createdAt`, `spentPaise`… (CMP-03). Default: newest first. */
  sort?: string | undefined;
}

export function campaignQuery(filter: CampaignListFilter): QueryFilter<Campaign> {
  const query: QueryFilter<Campaign> = {};
  if (filter.advertiserId) query.advertiserId = oid(filter.advertiserId);
  if (filter.status) query.status = filter.status as CampaignStatus;
  if (filter.format) query.format = filter.format as Campaign['format'];
  if (filter.q) query.name = trusted({ $regex: new RegExp(escapeRegex(filter.q), 'i') });
  return query;
}

const CAMPAIGN_SORTS = new Set(['createdAt', 'name', 'spentPaise', 'status', 'startAt']);

/** Impressions, clicks and views since the start, for a page of campaigns (CMP-03). */
async function performanceFor(ids: Types.ObjectId[]) {
  const rows = await (StatsDailyModel as unknown as Model<never>).aggregate<{
    _id: Types.ObjectId;
    impressions: number;
    viewableImpressions: number;
    clicks: number;
    videoViews: number;
  }>([
    { $match: { campaignId: { $in: ids } } },
    {
      $group: {
        _id: '$campaignId',
        impressions: { $sum: '$impressions' },
        viewableImpressions: { $sum: '$viewableImpressions' },
        clicks: { $sum: '$clicks' },
        videoViews: { $sum: '$videoViews' },
      },
    },
  ]);
  return new Map(
    rows.map((row) => {
      const shown = row.viewableImpressions || row.impressions;
      return [
        row._id.toString(),
        {
          impressions: row.impressions,
          viewableImpressions: row.viewableImpressions,
          clicks: row.clicks,
          videoViews: row.videoViews,
          ctr: shown > 0 ? row.clicks / shown : null,
        },
      ];
    }),
  );
}

export async function listCampaigns(
  filter: CampaignListFilter,
): Promise<{ items: CampaignInfo[]; meta: PageMeta }> {
  const query = campaignQuery(filter);
  const sortKey = filter.sort?.replace(/^-/, '');
  const sortField = sortKey && CAMPAIGN_SORTS.has(sortKey) ? sortKey : 'createdAt';
  const direction = !filter.sort || filter.sort.startsWith('-') ? -1 : 1;
  const [rows, total] = await Promise.all([
    CampaignModel.find(query)
      .sort({ [sortField === 'startAt' ? 'schedule.startAt' : sortField]: direction, _id: -1 })
      .skip((filter.page - 1) * filter.limit)
      .limit(filter.limit)
      .lean<CampaignDoc[]>(),
    CampaignModel.countDocuments(query),
  ]);
  const counts = await adCountsFor(rows.map((row) => row._id));
  const performance = await performanceFor(rows.map((row) => row._id));
  return {
    items: rows.map((row) => ({
      ...toCampaignInfo(row, counts.get(row._id.toString())),
      performance: performance.get(row._id.toString()) ?? {
        impressions: 0,
        viewableImpressions: 0,
        clicks: 0,
        videoViews: 0,
        ctr: null,
      },
    })),
    meta: buildPageMeta(filter.page, filter.limit, total),
  };
}

// ---------------------------------------------------------------------------------------------
// Checks
// ---------------------------------------------------------------------------------------------

/**
 * Native ads switched off (plan 14 S7): no new native campaigns, and no draft turned native.
 * Existing native campaigns can still be edited (they do not serve while the switch is off).
 */
export async function assertNativeAllowed(
  format: Campaign['format'],
  path = 'basics.format',
): Promise<void> {
  if (format !== AdFormat.Native) return;
  if (!(await getSettings('business')).nativeAdsEnabled)
    throw badRequest('Native ads are not available right now', [
      { path, message: 'Choose banner or video' },
    ]);
}

/**
 * In-stream video switched off (plan 14 S7): a campaign cannot newly add the `instream`
 * placement. Keeping a list that already has it is allowed, so the rest can still be edited.
 */
async function assertVideoPlacementsAllowed(
  next: readonly VideoPlacement[],
  current: readonly VideoPlacement[],
): Promise<void> {
  if (!next.includes(VideoPlacement.Instream) || current.includes(VideoPlacement.Instream)) return;
  if ((await getSettings('business')).instreamVideoEnabled) return;
  throw badRequest("Video in publishers' players is not available right now", [
    { path: 'placement.videoPlacements', message: 'Choose video in the page (outstream)' },
  ]);
}

/** Where a new video campaign may play: both, or outstream only while in-stream is off (S7). */
async function newVideoPlacements(
  wanted: readonly VideoPlacement[] = DEFAULT_VIDEO_PLACEMENTS,
): Promise<VideoPlacement[]> {
  if ((await getSettings('business')).instreamVideoEnabled) return [...wanted];
  const allowed = wanted.filter((placement) => placement !== VideoPlacement.Instream);
  return allowed.length > 0 ? allowed : [VideoPlacement.Outstream];
}

async function assertBid(input: {
  format: Campaign['format'];
  pricingModel: Campaign['pricingModel'];
  bidPaise: number;
}) {
  const settings = await getSettings('business');
  const floor = floorBidPaise(input.format, input.pricingModel, settings);
  if (input.bidPaise < floor)
    throw badRequest('The bid is below the minimum', [
      { path: 'basics.bidPaise', message: `The minimum bid is ${formatINR(paise(floor))}` },
    ]);
}

type Budget = z.output<typeof campaignBudgetSchema>;

async function assertBudget(
  budget: Budget,
  campaign: CampaignDoc | null,
  now: Date,
): Promise<void> {
  const settings = await getSettings('business');
  const errors: FieldError[] = [];
  if (budget.totalBudgetPaise < settings.minCampaignBudgetPaise)
    errors.push({
      path: 'budget.totalBudgetPaise',
      message: `The total budget must be at least ${formatINR(paise(settings.minCampaignBudgetPaise))}`,
    });
  if (budget.dailyBudgetPaise < settings.minDailyBudgetPaise)
    errors.push({
      path: 'budget.dailyBudgetPaise',
      message: `The daily budget must be at least ${formatINR(paise(settings.minDailyBudgetPaise))}`,
    });
  if (campaign && budget.totalBudgetPaise < campaign.spentPaise)
    errors.push({
      path: 'budget.totalBudgetPaise',
      message: `The total budget cannot be less than what is already spent (${formatINR(paise(campaign.spentPaise))})`,
    });

  const startAt = new Date(budget.startAt);
  const endAt = budget.endAt ? new Date(budget.endAt) : null;
  const oldStart = campaign?.schedule.startAt ?? null;
  const startChanged = !oldStart || oldStart.getTime() !== startAt.getTime();
  if (campaign && isSubmitted(campaign.status) && startChanged) {
    const started =
      (oldStart && oldStart <= now) ||
      ![CampaignStatus.PendingReview, CampaignStatus.Rejected, CampaignStatus.Scheduled].includes(
        campaign.status as never,
      );
    if (started)
      errors.push({
        path: 'budget.startAt',
        message: 'The start cannot change after the campaign has started',
      });
  }
  const oldEnd = campaign?.schedule.endAt?.getTime() ?? null;
  if (endAt && endAt.getTime() !== oldEnd && endAt <= now)
    errors.push({ path: 'budget.endAt', message: 'The end must be in the future' });
  if (errors.length > 0) throw badRequest('Check the budget and dates', errors);
}

type Placement = z.output<typeof campaignPlacementSchema>;

async function assertPlacement(placement: Placement): Promise<void> {
  const errors: FieldError[] = [];
  const slugs = [...new Set([...placement.categorySlugs, ...placement.excludedCategorySlugs])];
  if (slugs.length > 0) {
    const found = new Set(
      (
        await CategoryModel.find({ slug: trusted({ $in: slugs }) })
          .select('slug')
          .lean()
      ).map((row) => row.slug),
    );
    const missing = slugs.filter((slug) => !found.has(slug));
    if (missing.length > 0)
      errors.push({
        path: 'placement.categorySlugs',
        message: `Unknown category: ${missing.join(', ')}`,
      });
  }
  if (placement.type === PlacementType.Sites) {
    const count = await SiteModel.countDocuments({
      _id: trusted({ $in: placement.siteIds.map(oid) }),
      status: SiteStatus.Approved,
    });
    if (count !== placement.siteIds.length)
      errors.push({
        path: 'placement.siteIds',
        message: 'Some chosen sites are no longer available',
      });
  }
  if (errors.length > 0) throw badRequest('Check the placement', errors);
}

type Targeting = z.output<typeof campaignTargetingSchema>;

async function assertTargeting(targeting: Targeting): Promise<void> {
  await assertValidGeoRules(targeting.geoInclude, targeting.geoExclude);
}

/**
 * While `interestTargetingEnabled` is off (plan 14 S7), a campaign cannot save a new interest
 * list. Clearing the list, or saving the targeting with the list it already has, is allowed, so
 * other targeting can still be edited.
 */
async function assertInterestsAllowed(
  next: readonly string[],
  current: readonly string[],
): Promise<void> {
  if (next.length === 0) return;
  const unchanged =
    next.length === current.length && next.every((interest) => current.includes(interest));
  if (unchanged) return;
  if ((await getSettings('business')).interestTargetingEnabled) return;
  throw badRequest('Interest targeting is turned off for now', [
    { path: 'targeting.interests', message: 'Interest targeting is turned off for now' },
  ]);
}

const toStoredTargeting = (targeting: Targeting) => ({
  geoInclude: targeting.geoInclude.map(geoRuleToStored),
  geoExclude: targeting.geoExclude.map(geoRuleToStored),
  devices: targeting.devices,
  os: targeting.os,
  languages: targeting.languages,
  dayParts: targeting.dayParts,
  ...(targeting.frequencyCap ? { frequencyCap: targeting.frequencyCap } : {}),
  interests: targeting.interests,
});

const toStoredPlacement = (
  placement: Placement,
  videoPlacements: readonly VideoPlacement[],
  channels: readonly InventoryChannel[],
) => ({
  type: placement.type,
  categorySlugs: placement.type === PlacementType.Categories ? placement.categorySlugs : [],
  siteIds: placement.type === PlacementType.Sites ? placement.siteIds.map(oid) : [],
  excludedCategorySlugs: placement.excludedCategorySlugs,
  videoPlacements: [...videoPlacements],
  channels: [...channels],
});

// ---------------------------------------------------------------------------------------------
// Status changes
// ---------------------------------------------------------------------------------------------

interface MoveOptions {
  reason?: string;
  note?: string;
  set?: Record<string, unknown>;
  unset?: Record<string, 1>;
  now?: Date;
  /**
   * The change came from the channel itself (plan 17 S8: the channel's state wins), so it is not
   * pushed back to Meta or Google.
   */
  fromChannel?: boolean;
}

/** Moves a campaign to `to` if nobody changed its status meanwhile. Returns false on a race. */
export async function moveCampaign(
  campaign: Pick<CampaignDoc, '_id' | 'status'>,
  to: CampaignStatus,
  ctx: RequestContext,
  options: MoveOptions = {},
): Promise<boolean> {
  assertMove(campaign.status, to);
  const now = options.now ?? new Date();
  const result = await CampaignModel.updateOne(
    { _id: campaign._id, status: campaign.status },
    {
      $set: {
        status: to,
        ...(to === CampaignStatus.Completed ? { completedAt: now } : {}),
        ...options.set,
      },
      ...(options.unset ? { $unset: options.unset } : {}),
      $push: {
        statusHistory: {
          status: to,
          at: now,
          ...(ctx.actorId ? { by: oid(ctx.actorId) } : {}),
          ...(options.reason ? { reason: options.reason } : {}),
          ...(options.note ? { note: options.note } : {}),
        },
      },
    },
  );
  const moved = result.modifiedCount === 1;
  // A/B test (plan 13 D5): a campaign that completes or stops ends its open test.
  if (moved && (to === CampaignStatus.Completed || to === CampaignStatus.Stopped))
    await stopExperimentsOfCampaign(
      campaign._id,
      to === CampaignStatus.Completed
        ? ExperimentStopReason.CampaignCompleted
        : ExperimentStopReason.CampaignStopped,
      ctx,
      now,
    );
  // Instagram, Facebook and Google (plan 17 S8): every status change is pushed at once, with
  // either switch on or off (security fixes H1, H2): a pause is sent even while the feature is
  // off, anything else is kept as `pendingPush` until it is on again.
  const social =
    moved &&
    !options.fromChannel &&
    ('channel' in campaign && typeof campaign.channel === 'string'
      ? isSocialCampaign(campaign as Pick<CampaignDoc, 'channel'>)
      : Boolean(
          await CampaignModel.exists({
            _id: campaign._id,
            channel: trusted({ $in: SOCIAL_CHANNELS }),
          }),
        ));
  if (social) {
    const { onCampaignMoved } = await import('@/modules/social/social.push');
    await onCampaignMoved(campaign._id, to, ctx, now);
  }
  return moved;
}

const notifyStarted = (campaign: Pick<CampaignDoc, '_id' | 'name' | 'advertiserId'>) =>
  notify(campaign.advertiserId, 'campaigns.started', {
    campaignName: campaign.name,
    campaignId: campaign._id.toString(),
  });

/**
 * The campaign follows its ads (A2): while in review or rejected, it starts once an ad is approved,
 * goes back to review when an ad is sent again, and is rejected when no ad is left to approve.
 */
export async function syncCampaignWithAds(
  campaignId: Types.ObjectId,
  ctx: RequestContext,
  now = new Date(),
): Promise<void> {
  const campaign = await CampaignModel.findById(campaignId).lean<CampaignDoc>();
  if (!campaign) return;
  if (
    campaign.status !== CampaignStatus.PendingReview &&
    campaign.status !== CampaignStatus.Rejected
  )
    return;
  const counts = (await adCountsFor([campaign._id])).get(campaign._id.toString()) ?? EMPTY_COUNTS;
  let next: CampaignStatus;
  if (counts.approved > 0) next = runningStatusFor(campaign.schedule, now);
  else if (counts.pendingReview > 0) next = CampaignStatus.PendingReview;
  else next = CampaignStatus.Rejected;
  if (next === campaign.status) return;
  const moved = await moveCampaign(campaign, next, ctx, {
    now,
    ...(next === CampaignStatus.Completed ? { reason: 'end_date' } : {}),
  });
  if (moved && next === CampaignStatus.Active) await notifyStarted(campaign);
}

// ---------------------------------------------------------------------------------------------
// Advertiser actions
// ---------------------------------------------------------------------------------------------

export async function createCampaign(
  advertiserId: string,
  basics: CampaignBasics & { bidPaise: number },
  ctx: RequestContext,
  now = new Date(),
): Promise<CampaignInfo> {
  await assertNativeAllowed(basics.format);
  await assertBid(basics);
  const campaign = await CampaignModel.create({
    advertiserId: oid(advertiserId),
    name: basics.name,
    format: basics.format,
    pricingModel: basics.pricingModel,
    bidPaise: basics.bidPaise,
    // Stored for every new campaign, so the in-stream switch (S7) applies to it from the start.
    placement: {
      type: PlacementType.All,
      videoPlacements: await newVideoPlacements(),
      // New campaigns show on websites and apps (plan 15 R18); older ones stay on websites.
      channels: [...DEFAULT_CHANNELS],
    },
    wizardStep: 'ads',
    statusHistory: [{ status: CampaignStatus.Draft, at: now, by: oid(advertiserId) }],
  });
  await audit(ctx, {
    action: 'campaign.create',
    targetType: 'campaign',
    targetId: campaign._id,
    after: { name: basics.name, format: basics.format, pricingModel: basics.pricingModel },
  });
  return toCampaignInfo(campaign.toObject());
}

/** Saves wizard steps of a draft, or edits a submitted campaign (CMP-04, A4). */
export async function updateCampaign(
  advertiserId: string,
  campaignId: string,
  input: UpdateCampaignRequest,
  ctx: RequestContext,
  now = new Date(),
): Promise<CampaignDetail> {
  const campaign = await ownCampaign(advertiserId, campaignId);
  if (FINAL_STATUSES.includes(campaign.status))
    throw conflict('This campaign has ended and cannot be changed. Duplicate it instead.');
  const submitted = isSubmitted(campaign.status);
  const set: Record<string, unknown> = {};

  if (input.basics && isSocialCampaign(campaign)) {
    // Social campaigns have no bid and keep their format (plan 17 S6): only the name changes.
    set.name = input.basics.name;
  } else if (input.basics) {
    const basics = input.basics as CampaignBasics & { bidPaise: number };
    if (
      submitted &&
      (basics.format !== campaign.format || basics.pricingModel !== campaign.pricingModel)
    )
      throw badRequest(
        'The format and pricing cannot change after submitting. Duplicate the campaign instead.',
        [{ path: 'basics.format', message: 'Fixed after submit' }],
      );
    if (basics.format !== campaign.format) await assertNativeAllowed(basics.format);
    await assertBid(basics);
    if (basics.format !== campaign.format) {
      const ads = await AdModel.countDocuments({
        campaignId: campaign._id,
        status: trusted({ $ne: AdStatus.Archived }),
      });
      if (ads > 0)
        throw badRequest('Remove the ads first: they are made for the other format', [
          { path: 'basics.format', message: 'This campaign already has ads' },
        ]);
    }
    Object.assign(set, {
      name: basics.name,
      format: basics.format,
      pricingModel: basics.pricingModel,
      bidPaise: basics.bidPaise,
    });
  }
  if (input.budget) {
    const budget = campaignBudgetSchema.parse(input.budget satisfies CampaignBudget);
    await assertBudget(budget, campaign, now);
    Object.assign(set, {
      totalBudgetPaise: budget.totalBudgetPaise,
      dailyBudgetPaise: budget.dailyBudgetPaise,
      pacing: budget.pacing,
      'schedule.startAt': new Date(budget.startAt),
      'schedule.endAt': budget.endAt ? new Date(budget.endAt) : null,
    });
  }
  if (input.placement) {
    const placement = campaignPlacementSchema.parse(input.placement satisfies CampaignPlacement);
    await assertPlacement(placement);
    // Left out = unchanged (plan 14 V2), so an older client never adds or drops in-stream.
    const current = videoPlacementsOf(campaign);
    const videoPlacements = placement.videoPlacements ?? current;
    await assertVideoPlacementsAllowed(videoPlacements, current);
    // Websites, apps or both (plan 15 R18): left out = unchanged; no new review needed.
    set.placement = toStoredPlacement(
      placement,
      videoPlacements,
      placement.channels ?? channelsOf(campaign),
    );
  }
  if (input.targeting) {
    const targeting = campaignTargetingSchema.parse(input.targeting satisfies CampaignTargeting);
    await assertTargeting(targeting);
    await assertInterestsAllowed(targeting.interests, campaign.targeting.interests ?? []);
    set.targeting = toStoredTargeting(targeting);
  }
  if (input.conversionGoalIds) {
    await assertGoals(advertiserId, input.conversionGoalIds);
    set.conversionGoalIds = input.conversionGoalIds.map(oid);
  }
  if (input.wizardStep && !submitted) set.wizardStep = input.wizardStep;

  if (Object.keys(set).length > 0) {
    const unset: Record<string, 1> = {};
    if (set['schedule.endAt'] === null) {
      delete set['schedule.endAt'];
      unset['schedule.endAt'] = 1;
    }
    await CampaignModel.updateOne(
      { _id: campaign._id },
      { $set: set, ...(Object.keys(unset).length ? { $unset: unset } : {}) },
    );
    if (submitted) {
      const changed = Object.keys(set).filter((key) => key !== 'wizardStep');
      await audit(ctx, {
        action: 'campaign.update',
        targetType: 'campaign',
        targetId: campaign._id,
        before: Object.fromEntries(changed.map((key) => [key, valueAt(campaign, key)])),
        after: Object.fromEntries(changed.map((key) => [key, set[key]])),
      });
    }
    // Plan 17 S8: name, budget, dates and targeting of a social campaign go to the channel at once.
    if (isSocialCampaign(campaign) && env.SOCIAL_ADS_ENABLED) {
      const { onCampaignEdited } = await import('@/modules/social/social.push');
      await onCampaignEdited(campaign._id, ctx, now);
    }
  }
  return toCampaignDetail(await loadCampaign(campaignId));
}

/** Every goal must be an active goal of this advertiser (CNV-04). */
async function assertGoals(advertiserId: string, goalIds: string[]): Promise<void> {
  if (goalIds.length === 0) return;
  const found = await ConversionGoalModel.countDocuments({
    _id: trusted({ $in: goalIds.map(oid) }),
    advertiserId: oid(advertiserId),
    status: ConversionGoalStatus.Active,
  });
  if (found !== new Set(goalIds).size)
    throw badRequest('Choose your own active conversion goals', [
      { path: 'conversionGoalIds', message: 'Use active goals of this account' },
    ]);
}

function valueAt(campaign: CampaignDoc, path: string): unknown {
  return path
    .split('.')
    .reduce<unknown>(
      (value, key) =>
        value && typeof value === 'object' ? (value as Record<string, unknown>)[key] : undefined,
      campaign,
    );
}

/** Checks a whole draft and sends its ads for review (CMP-02 step 6). */
export async function submitCampaign(
  advertiserId: string,
  campaignId: string,
  ctx: RequestContext,
  now = new Date(),
): Promise<CampaignDetail> {
  const campaign = await ownCampaign(advertiserId, campaignId);
  if (campaign.status !== CampaignStatus.Draft)
    throw conflict('Only draft campaigns can be submitted');
  const social = isSocialCampaign(campaign);
  if (social) {
    const { assertSocialSubmittable } = await import('@/modules/social/social.campaigns');
    await assertSocialSubmittable(campaign);
  }

  const errors: FieldError[] = [];
  if (!social && !campaign.bidPaise)
    errors.push({ path: 'basics.bidPaise', message: 'Enter a bid' });
  if (!campaign.totalBudgetPaise || !campaign.dailyBudgetPaise || !campaign.schedule.startAt)
    errors.push({ path: 'budget', message: 'Set the budget and start date' });
  if (errors.length > 0) throw badRequest('The campaign is not complete', errors);

  if (!social)
    await assertBid({
      format: campaign.format,
      pricingModel: campaign.pricingModel,
      bidPaise: campaign.bidPaise!,
    });
  await assertBudget(
    {
      totalBudgetPaise: campaign.totalBudgetPaise!,
      dailyBudgetPaise: campaign.dailyBudgetPaise!,
      pacing: campaign.pacing,
      startAt: campaign.schedule.startAt!.toISOString(),
      endAt: iso(campaign.schedule.endAt),
    },
    null,
    now,
  );
  if (campaign.schedule.endAt && campaign.schedule.endAt <= now)
    throw badRequest('The end date has passed', [
      { path: 'budget.endAt', message: 'Choose a later end' },
    ]);
  if (campaign.dailyBudgetPaise! > campaign.totalBudgetPaise!)
    throw badRequest('Check the budget', [
      {
        path: 'budget.dailyBudgetPaise',
        message: 'The daily budget cannot be more than the total budget',
      },
    ]);
  const info = toCampaignInfo(campaign);
  await assertPlacement(campaignPlacementSchema.parse(info.placement));
  await assertTargeting(campaignTargetingSchema.parse(info.targeting));

  const ads = await AdModel.find({ campaignId: campaign._id, status: AdStatus.Draft }).lean();
  // A Google search campaign's ad is its text (plan 17 S7): our admins review it on the campaign.
  const textOnly = social && campaign.social?.google?.campaignType === 'search';
  if (textOnly) return submitSearchCampaign(campaign, advertiserId, ctx, now);
  if (ads.length === 0)
    throw badRequest('Add at least one ad', [{ path: 'ads', message: 'Add at least one ad' }]);
  for (const ad of ads) {
    if (!ad.policyAcceptedAt)
      throw badRequest(`Accept the ad policy for "${ad.name}"`, [
        { path: 'ads', message: 'Policy not accepted' },
      ]);
    if (ad.video && ad.video.processing !== 'ready')
      throw badRequest(
        ad.video.processing === 'failed'
          ? `The video of "${ad.name}" could not be used. Upload another video.`
          : `The video of "${ad.name}" is still being checked. Try again in a minute.`,
        [{ path: 'ads', message: 'Video not ready' }],
      );
  }

  await AdModel.updateMany(
    { campaignId: campaign._id, status: AdStatus.Draft },
    {
      $set: { status: AdStatus.PendingReview, submittedAt: now },
      $push: { statusHistory: { status: AdStatus.PendingReview, at: now, by: oid(advertiserId) } },
    },
  );
  const moved = await moveCampaign(campaign, CampaignStatus.PendingReview, ctx, {
    now,
    set: { submittedAt: now, wizardStep: 'review' },
  });
  if (!moved) throw conflict('The campaign changed meanwhile. Reload and try again.');
  await audit(ctx, {
    action: 'campaign.submit',
    targetType: 'campaign',
    targetId: campaign._id,
    before: { status: campaign.status },
    after: { status: CampaignStatus.PendingReview, ads: ads.length },
  });
  const advertiser = await UserModel.findById(advertiserId).select('name').lean();
  await notifyAdmins('admin.ad_review_needed', {
    count: ads.length,
    advertiser: advertiser?.name ?? 'An advertiser',
  });
  await queueAiReviews(ads.map((ad) => ad._id));
  return toCampaignDetail(await loadCampaign(campaignId));
}

/** Sends a Google search campaign for our review of its text ad (plan 17 S7). */
async function submitSearchCampaign(
  campaign: CampaignDoc,
  advertiserId: string,
  ctx: RequestContext,
  now: Date,
): Promise<CampaignDetail> {
  const moved = await moveCampaign(campaign, CampaignStatus.PendingReview, ctx, {
    now,
    set: { submittedAt: now, wizardStep: 'review' },
  });
  if (!moved) throw conflict('The campaign changed meanwhile. Reload and try again.');
  await audit(ctx, {
    action: 'campaign.submit',
    targetType: 'campaign',
    targetId: campaign._id,
    before: { status: campaign.status },
    after: { status: CampaignStatus.PendingReview, ads: 0, channel: campaign.channel },
  });
  const advertiser = await UserModel.findById(advertiserId).select('name').lean();
  await notifyAdmins('admin.ad_review_needed', {
    count: 1,
    advertiser: advertiser?.name ?? 'An advertiser',
  });
  return toCampaignDetail(await loadCampaign(campaign._id.toString()));
}

const PAUSABLE: CampaignStatus[] = [
  CampaignStatus.Scheduled,
  CampaignStatus.Active,
  CampaignStatus.DailyBudgetReached,
  CampaignStatus.PausedInsufficientFunds,
];

export async function pauseCampaign(
  advertiserId: string,
  campaignId: string,
  ctx: RequestContext,
  now = new Date(),
): Promise<CampaignDetail> {
  const campaign = await ownCampaign(advertiserId, campaignId);
  if (!PAUSABLE.includes(campaign.status))
    throw conflict('Only scheduled or running campaigns can be paused');
  if (!(await moveCampaign(campaign, CampaignStatus.Paused, ctx, { now })))
    throw conflict('The campaign changed meanwhile. Reload and try again.');
  await audit(ctx, {
    action: 'campaign.pause',
    targetType: 'campaign',
    targetId: campaign._id,
    before: { status: campaign.status },
    after: { status: CampaignStatus.Paused },
  });
  return toCampaignDetail(await loadCampaign(campaignId));
}

export async function resumeCampaign(
  advertiserId: string,
  campaignId: string,
  ctx: RequestContext,
  now = new Date(),
): Promise<CampaignDetail> {
  const campaign = await ownCampaign(advertiserId, campaignId);
  if (campaign.status === CampaignStatus.PausedByAdmin)
    throw conflict('Adspherio paused this campaign. Contact support to resume it.');
  if (campaign.status !== CampaignStatus.Paused) throw conflict('This campaign is not paused');
  if (isSocialCampaign(campaign)) {
    // Plan 17 security fixes H2: while the channel is switched off or disconnected, a social
    // campaign cannot start spending again.
    const { socialActive } = await import('@/modules/social/social.switch');
    const { connectedChannels } = await import('@/modules/social/connection.service');
    if (!(await socialActive()) || !(await connectedChannels()).includes(campaign.channel))
      throw conflict(
        'Instagram, Facebook and Google ads are paused on Adspherio for now. Try again later.',
      );
  }
  const next = runningStatusFor(campaign.schedule, now);
  if (!(await moveCampaign(campaign, next, ctx, { now })))
    throw conflict('The campaign changed meanwhile. Reload and try again.');
  await audit(ctx, {
    action: 'campaign.resume',
    targetType: 'campaign',
    targetId: campaign._id,
    before: { status: campaign.status },
    after: { status: next },
  });
  return toCampaignDetail(await loadCampaign(campaignId));
}

export async function stopCampaign(
  advertiserId: string,
  campaignId: string,
  ctx: RequestContext,
  now = new Date(),
): Promise<CampaignDetail> {
  const campaign = await ownCampaign(advertiserId, campaignId);
  if (campaign.status === CampaignStatus.Draft)
    throw conflict('Delete the draft instead of stopping it');
  if (!(await moveCampaign(campaign, CampaignStatus.Stopped, ctx, { now })))
    throw conflict('The campaign changed meanwhile. Reload and try again.');
  // Ads waiting for review are no longer needed.
  await AdModel.updateMany(
    { campaignId: campaign._id, status: AdStatus.PendingReview },
    {
      $set: { status: AdStatus.Draft },
      $unset: { submittedAt: 1 },
      $push: { statusHistory: { status: AdStatus.Draft, at: now, reason: 'campaign_stopped' } },
    },
  );
  await AdModel.updateMany({ campaignId: campaign._id }, { $unset: { pendingChange: 1 } });
  await audit(ctx, {
    action: 'campaign.stop',
    targetType: 'campaign',
    targetId: campaign._id,
    before: { status: campaign.status },
    after: { status: CampaignStatus.Stopped },
  });
  return toCampaignDetail(await loadCampaign(campaignId));
}

export async function deleteDraft(
  advertiserId: string,
  campaignId: string,
  ctx: RequestContext,
): Promise<void> {
  const campaign = await ownCampaign(advertiserId, campaignId);
  if (campaign.status !== CampaignStatus.Draft)
    throw conflict('Only drafts can be deleted. Stop the campaign instead.');
  await AdModel.deleteMany({ campaignId: campaign._id });
  await CampaignModel.deleteOne({ _id: campaign._id, status: CampaignStatus.Draft });
  // Its placement rules (plan 18) would otherwise keep holding shares of sites.
  await CampaignPlacementModel.deleteOne({ campaignId: campaign._id });
  await audit(ctx, {
    action: 'campaign.delete_draft',
    targetType: 'campaign',
    targetId: campaign._id,
    before: { name: campaign.name },
  });
}

/** Copies the setup and the ads (as drafts) into a new draft (CMP-04). */
export async function duplicateCampaign(
  advertiserId: string,
  campaignId: string,
  ctx: RequestContext,
  now = new Date(),
): Promise<CampaignInfo> {
  const source = await ownCampaign(advertiserId, campaignId);
  await assertNativeAllowed(source.format, 'format');
  if (isSocialCampaign(source)) {
    const { socialActive } = await import('@/modules/social/social.switch');
    if (!(await socialActive()))
      throw conflict('Instagram, Facebook and Google campaigns are not available right now');
  }
  const startAt =
    source.schedule.startAt && source.schedule.startAt > now ? source.schedule.startAt : undefined;
  const endAt =
    source.schedule.endAt && source.schedule.endAt > now ? source.schedule.endAt : undefined;
  const copy = await CampaignModel.create({
    advertiserId: source.advertiserId,
    name: `Copy of ${source.name}`.slice(0, 120),
    // A social copy keeps its channel fields, never the channel ids or state (plan 17 S6).
    channel: channelOf(source),
    ...(isSocialCampaign(source) && source.social
      ? {
          social: {
            ...(source.social.meta ? { meta: source.social.meta } : {}),
            ...(source.social.google ? { google: source.social.google } : {}),
          },
        }
      : {}),
    format: source.format,
    pricingModel: source.pricingModel,
    bidPaise: source.bidPaise,
    totalBudgetPaise: source.totalBudgetPaise,
    dailyBudgetPaise: source.dailyBudgetPaise,
    pacing: source.pacing,
    schedule: { ...(startAt ? { startAt } : {}), ...(endAt ? { endAt } : {}) },
    // A copy is a new campaign: while in-stream is off (S7) it gets outstream only.
    placement: {
      ...source.placement,
      videoPlacements: await newVideoPlacements(videoPlacementsOf(source)),
    },
    targeting: source.targeting,
    conversionGoalIds: source.conversionGoalIds,
    wizardStep: 'basics',
    statusHistory: [
      { status: CampaignStatus.Draft, at: now, by: oid(advertiserId), reason: 'duplicated' },
    ],
  });
  const ads = await AdModel.find({
    campaignId: source._id,
    status: trusted({ $ne: AdStatus.Archived }),
  }).lean();
  if (ads.length > 0) {
    await AdModel.insertMany(
      ads.map((ad) => ({
        campaignId: copy._id,
        advertiserId: ad.advertiserId,
        name: ad.name,
        format: ad.format,
        banners: ad.banners,
        ...(ad.video ? { video: ad.video } : {}),
        ...(ad.native ? { native: ad.native } : {}),
        landingUrl: ad.landingUrl,
        landingDomain: ad.landingDomain,
        ...(ad.altText ? { altText: ad.altText } : {}),
        categorySlug: ad.categorySlug,
        ...(ad.policyAcceptedAt
          ? { policyAcceptedAt: ad.policyAcceptedAt, policyVersion: ad.policyVersion }
          : {}),
        status: AdStatus.Draft,
        statusHistory: [{ status: AdStatus.Draft, at: now, reason: 'duplicated' }],
      })),
    );
  }
  await audit(ctx, {
    action: 'campaign.duplicate',
    targetType: 'campaign',
    targetId: copy._id,
    after: { from: source._id.toString(), ads: ads.length },
  });
  const counts = (await adCountsFor([copy._id])).get(copy._id.toString());
  return toCampaignInfo(copy.toObject(), counts);
}
