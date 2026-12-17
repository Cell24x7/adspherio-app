/**
 * Our changes go to the channel at once (M15, plan 17 S8): launch, pause, resume, stop, budget,
 * end date and targeting. `moveCampaign` calls `onCampaignMoved` after every status change of a
 * social campaign, so every path (advertiser, admin, schedule, wallet) pushes the same way.
 *
 * A push that fails never fails the change on our side: the campaign is marked `pendingPush`
 * (with a short reason) and the 15-minute sync tries again. Every push and failure is audited.
 */
import {
  AdStatus,
  CampaignStatus,
  ChannelCampaignStatus,
  ChannelReviewStatus,
  GoogleCampaignType,
  MICROS_PER_PAISE,
  SOCIAL_CHANNEL_LABELS,
  channelBudgetPaise,
  type SocialChannel,
} from '@adspherio/shared';
import { trusted, type Types } from 'mongoose';

import { logger } from '@/lib/logger';
import { SYSTEM_CONTEXT, type RequestContext } from '@/lib/requestContext';
import { publicUrl } from '@/lib/storage';
import { AdModel } from '@/modules/ads/ad.model';
import { audit } from '@/modules/audit/audit.service';
import { CampaignModel, type Campaign } from '@/modules/campaigns/campaign.model';
import { geoRuleFromStored } from '@/modules/campaigns/campaign.service';
import { getSettings } from '@/modules/settings/settings.service';

import { callChannel, ensureChildAccount, shortReason, toChannelError } from './connection.service';
import {
  PASS_THROUGH_RESOLVER,
  codedRulesOf,
  desiredChannelState,
  toGoogleCriteria,
  toMetaTargeting,
  type TargetResolver,
  type TargetingInput,
} from './mapping';
import {
  ChannelError,
  providerFor,
  type ChannelCampaignIds,
  type ChannelCampaignSpec,
  type CreativeInput,
} from './providers';
import { isLaunched, isSocialCampaign } from './social.info';
import { socialActive } from './social.switch';
import { pauseForFunds, walletCovers } from './social.wallet';

export type SocialCampaignDoc = Campaign & { createdAt: Date; updatedAt: Date };

const toMicros = (paise: number) => paise * MICROS_PER_PAISE;

/** The tag that finds our campaign on the channel again (security fixes M7). */
export const channelReferenceOf = (campaignId: Types.ObjectId | string) =>
  `adsp-${campaignId.toString()}`;

/** The campaign's name on the channel: ours with the reference tag. */
export const channelNameOf = (campaign: Pick<Campaign, '_id' | 'name'>) =>
  `${campaign.name} · ${channelReferenceOf(campaign._id)}`;

export function targetingOf(campaign: Pick<Campaign, 'targeting'>): TargetingInput {
  const t = campaign.targeting;
  return {
    geoInclude: t.geoInclude.map(geoRuleFromStored),
    geoExclude: t.geoExclude.map(geoRuleFromStored),
    devices: [...t.devices],
    os: [...t.os],
    languages: [...t.languages],
    dayParts: t.dayParts.map((part) => ({
      days: [...part.days],
      startMinute: part.startMinute,
      endMinute: part.endMinute,
    })),
    frequencyCap: t.frequencyCap
      ? { count: t.frequencyCap.count, periodHours: t.frequencyCap.periodHours }
      : null,
    interests: [...(t.interests ?? [])],
  };
}

/**
 * The channel's keys for the campaign's places and languages. Live adapters look them up
 * (Batch 2); the fake keeps our own codes.
 */
async function resolverFor(
  campaign: SocialCampaignDoc,
  channel: SocialChannel,
  accountExternalId: string,
): Promise<TargetResolver> {
  if (!providerFor(channel).resolveTargets) return PASS_THROUGH_RESOLVER;
  const targeting = targetingOf(campaign);
  return callChannel(channel, 'resolveTargets', (provider, call) =>
    provider.resolveTargets
      ? provider.resolveTargets(call, accountExternalId, {
          locations: codedRulesOf(targeting),
          languages: targeting.languages,
        })
      : Promise.resolve(PASS_THROUGH_RESOLVER),
  );
}

/**
 * The channel fields of a campaign as the provider wants them, and what could not be mapped.
 * The ad text and keywords are the ones our admins approved (security fixes M6, L4); campaigns
 * approved before that was stored use their current text (it cannot change after submit).
 */
export function channelPartsOf(
  campaign: SocialCampaignDoc,
  resolver: TargetResolver = PASS_THROUGH_RESOLVER,
): {
  meta?: ChannelCampaignSpec['meta'];
  google?: ChannelCampaignSpec['google'];
  unmapped: string[];
  /** Places (included or excluded) the channel has no key for: the push is refused (M8). */
  unmappedPlaces: string[];
} {
  const social = campaign.social!;
  const approved = social.approvedText;
  const targeting = targetingOf(campaign);
  if (campaign.channel === 'meta' && social.meta) {
    const text = approved?.meta ?? social.meta;
    const { spec, unmapped, unmappedPlaces } = toMetaTargeting(
      targeting,
      {
        placements: [...social.meta.placements],
        ageMin: social.meta.ageMin,
        ageMax: social.meta.ageMax,
        genders: [...social.meta.genders],
      },
      resolver,
    );
    return {
      meta: {
        objective: social.meta.objective,
        targeting: spec,
        primaryText: text.primaryText,
        headline: text.headline,
        callToAction: text.callToAction,
      },
      unmapped,
      unmappedPlaces,
    };
  }
  const google = social.google!;
  const text = approved?.google ?? google;
  const { criteria, unmapped, unmappedPlaces } = toGoogleCriteria(
    targeting,
    {
      genders: [...google.genders],
      withAudience: google.campaignType !== GoogleCampaignType.Search,
    },
    resolver,
  );
  return {
    google: {
      campaignType: google.campaignType,
      criteria,
      keywords: text.keywords.map((keyword) => ({
        text: keyword.text,
        matchType: keyword.matchType,
      })),
      headlines: [...text.headlines],
      descriptions: [...text.descriptions],
      finalUrl: text.finalUrl ?? null,
      genders: [...google.genders],
    },
    unmapped,
    unmappedPlaces,
  };
}

/**
 * Refuses a launch or update when a place the advertiser chose cannot be targeted on the channel
 * (security fixes M8): never wider targeting than asked. The reason is shown to the advertiser.
 */
function assertPlacesMapped(campaign: Pick<Campaign, 'channel'>, places: string[]): void {
  if (places.length === 0) return;
  const label = SOCIAL_CHANNEL_LABELS[campaign.channel as SocialChannel];
  throw new ChannelError(
    'invalid',
    `${label} cannot target ${[...new Set(places)].slice(0, 5).join(', ')}. Change the places of the campaign to send it.`,
  );
}

const idsOf = (campaign: SocialCampaignDoc): ChannelCampaignIds => ({
  campaignId: campaign.social!.externalIds!.campaignId!,
  adSetId: campaign.social!.externalIds!.adSetId ?? '',
  adIds: [...(campaign.social!.externalIds!.adIds ?? [])],
});
const accountOf = (campaign: SocialCampaignDoc) => campaign.social!.externalIds!.accountId!;

/** The daily budget the channel gets (S9): the wallet budget less the fee. */
export const channelDailyOf = (
  campaign: Pick<Campaign, 'dailyBudgetPaise' | 'social'>,
  feeBps: number,
) => channelBudgetPaise(campaign.dailyBudgetPaise ?? 0, feeBps);

/** Approved Adspherio ads → creatives to upload (S7). Banners: the largest size. */
async function creativesOf(
  campaign: SocialCampaignDoc,
): Promise<(CreativeInput & { landingUrl: string })[]> {
  const ads = await AdModel.find({ campaignId: campaign._id, status: AdStatus.Approved }).lean();
  const out: (CreativeInput & { landingUrl: string })[] = [];
  for (const ad of ads) {
    if (ad.video) {
      const file = ad.video.transcoded ?? ad.video.file;
      out.push({
        kind: 'video',
        url: file.url ?? publicUrl(file.key),
        name: ad.name,
        landingUrl: ad.landingUrl,
      });
      continue;
    }
    const banner = [...ad.banners].sort(
      (a, b) => b.size.width * b.size.height - a.size.width * a.size.height,
    )[0];
    if (banner)
      out.push({
        kind: 'image',
        url: banner.file.url ?? publicUrl(banner.file.key),
        name: ad.name,
        landingUrl: ad.landingUrl,
      });
  }
  return out;
}

async function markPushFailed(
  campaign: Pick<Campaign, '_id'>,
  operation: string,
  error: unknown,
  ctx: RequestContext,
): Promise<void> {
  const channelError = toChannelError(error);
  const reason = shortReason(channelError);
  await CampaignModel.updateOne(
    { _id: campaign._id },
    // Only a refusal the advertiser can act on is shown to them (never codes like `auth`).
    channelError.code === 'invalid'
      ? {
          $set: {
            'social.pendingPush': true,
            'social.lastPushError': reason,
            'social.syncProblem': channelError.message.slice(0, 300),
          },
        }
      : {
          $set: { 'social.pendingPush': true, 'social.lastPushError': reason },
          $unset: { 'social.syncProblem': 1 },
        },
  );
  logger.warn(
    { campaignId: campaign._id.toString(), operation, code: channelError.code },
    'social push failed',
  );
  await audit(ctx, {
    action: 'social.push_failed',
    targetType: 'campaign',
    targetId: campaign._id,
    after: { operation, error: channelError.code },
    note: reason,
  });
}

async function markPushed(
  campaign: Pick<Campaign, '_id'>,
  set: Record<string, unknown>,
  ctx: RequestContext,
  operation: string,
  after: Record<string, unknown>,
  now: Date,
  options: { keepPending?: boolean } = {},
): Promise<void> {
  await CampaignModel.updateOne(
    { _id: campaign._id },
    {
      $set: {
        ...set,
        ...(options.keepPending ? {} : { 'social.pendingPush': false }),
        'social.lastPushAt': now,
      },
      $unset: {
        'social.lastPushError': 1,
        'social.syncProblem': 1,
        ...(operation === 'launch' ? { 'social.createAttemptedAt': 1 } : {}),
      },
    },
  );
  await audit(ctx, {
    action: 'social.push',
    targetType: 'campaign',
    targetId: campaign._id,
    after: { operation, ...after },
  });
}

// ---------------------------------------------------------------------------------------------
// Launch (S5, S6, S7)
// ---------------------------------------------------------------------------------------------

/**
 * Creates the campaign on the channel once (security fixes M7). The create is never retried on
 * a timeout (the channel may have made it); a launch after a failed or lost create first looks
 * the campaign up by its reference tag: a whole one is used, a half-made one is removed.
 */
async function createOnce(
  campaign: SocialCampaignDoc,
  accountId: string,
  spec: ChannelCampaignSpec,
  now: Date,
): Promise<ChannelCampaignIds> {
  const channel = campaign.channel as SocialChannel;
  if (campaign.social?.createAttemptedAt) {
    const found = await callChannel(channel, 'findCampaign', (provider, call) =>
      provider.findCampaign(call, accountId, spec.reference),
    );
    if (found?.complete) {
      // The earlier answer was lost: use that campaign, in the state we want now.
      await callChannel(channel, 'setStatus', (provider, call) =>
        provider.setStatus(call, accountId, found.ids, spec.status),
      );
      return found.ids;
    }
    if (found)
      await callChannel(channel, 'stopCampaign', (provider, call) =>
        provider.stopCampaign(call, accountId, found.ids),
      );
  }
  await CampaignModel.updateOne(
    { _id: campaign._id },
    { $set: { 'social.createAttemptedAt': now } },
  );
  return callChannel(
    channel,
    'createCampaign',
    (provider, call) => provider.createCampaign(call, accountId, spec),
    { retry: false },
  );
}

/**
 * Creates the campaign on the channel: the child account (first social campaign), the creatives
 * and the campaign with its ad set and ads. Claimed with `launchedAt`, so it runs once.
 */
export async function launchCampaign(
  campaignId: Types.ObjectId,
  status: 'active' | 'paused',
  ctx: RequestContext = SYSTEM_CONTEXT,
  now = new Date(),
): Promise<boolean> {
  const claimed = await CampaignModel.findOneAndUpdate(
    {
      _id: campaignId,
      'social.launchedAt': trusted({ $exists: false }),
      'social.externalIds.campaignId': trusted({ $exists: false }),
    },
    { $set: { 'social.launchedAt': now } },
    { new: true },
  ).lean<SocialCampaignDoc>();
  if (!claimed || !isSocialCampaign(claimed) || !claimed.social) return false;
  const channel: SocialChannel = claimed.channel;
  try {
    const feeBps = claimed.social.feeBps ?? (await getSettings('business')).socialServiceFeeBps;
    const account = await ensureChildAccount(claimed.advertiserId, channel, ctx);
    const creatives = await creativesOf(claimed);
    const search =
      channel === 'google' && claimed.social.google?.campaignType === GoogleCampaignType.Search;
    if (!search && creatives.length === 0)
      throw new ChannelError('invalid', 'no approved ad to send');
    const uploaded: ChannelCampaignSpec['creatives'] = [];
    for (const creative of creatives) {
      const { externalId } = await callChannel(channel, 'uploadCreative', (provider, call) =>
        provider.uploadCreative(call, account.externalId, {
          kind: creative.kind,
          url: creative.url,
          name: creative.name,
        }),
      );
      uploaded.push({ externalId, landingUrl: creative.landingUrl, name: creative.name });
    }
    const channelDaily = channelDailyOf(claimed, feeBps);
    const resolver = await resolverFor(claimed, channel, account.externalId);
    const { unmapped, unmappedPlaces, ...parts } = channelPartsOf(claimed, resolver);
    assertPlacesMapped(claimed, unmappedPlaces);
    const reference = channelReferenceOf(claimed._id);
    const spec: ChannelCampaignSpec = {
      name: channelNameOf(claimed),
      reference,
      status,
      dailyBudgetMicros: toMicros(channelDaily),
      startAt: claimed.schedule.startAt ?? null,
      endAt: claimed.schedule.endAt ?? null,
      creatives: uploaded,
      ...parts,
    };
    const ids = await createOnce(claimed, account.externalId, spec, now);
    await markPushed(
      claimed,
      {
        'social.feeBps': feeBps,
        'social.accountId': account._id,
        'social.externalIds': {
          accountId: account.externalId,
          campaignId: ids.campaignId,
          adSetId: ids.adSetId,
          adIds: ids.adIds,
          creativeIds: uploaded.map((creative) => creative.externalId),
        },
        'social.channelStatus': status,
        'social.channelDailyBudgetPaise': channelDaily,
        'social.review': { status: ChannelReviewStatus.Pending, at: now },
      },
      ctx,
      'launch',
      {
        channel,
        externalCampaignId: ids.campaignId,
        status,
        channelDailyBudgetPaise: channelDaily,
        feeBps,
        ...(unmapped.length ? { unmapped } : {}),
      },
      now,
    );
    return true;
  } catch (error) {
    // Not launched: free the claim so the sync can try again.
    await CampaignModel.updateOne({ _id: claimed._id }, { $unset: { 'social.launchedAt': 1 } });
    await markPushFailed(claimed, 'launch', error, ctx);
    return false;
  }
}

// ---------------------------------------------------------------------------------------------
// Status and updates (S8)
// ---------------------------------------------------------------------------------------------

/** Sends our status to the channel (active, paused or stopped). Throws a channel error. */
export async function pushStatus(
  campaign: SocialCampaignDoc,
  ctx: RequestContext = SYSTEM_CONTEXT,
  now = new Date(),
  options: { keepPending?: boolean } = {},
): Promise<void> {
  const channel = campaign.channel as SocialChannel;
  const want = desiredChannelState(campaign.status);
  if (want === 'stopped') {
    await callChannel(channel, 'stopCampaign', (provider, call) =>
      provider.stopCampaign(call, accountOf(campaign), idsOf(campaign)),
    );
  } else {
    await callChannel(channel, 'setStatus', (provider, call) =>
      provider.setStatus(call, accountOf(campaign), idsOf(campaign), want),
    );
  }
  const channelStatus =
    want === 'stopped' ? ChannelCampaignStatus.Removed : (want as ChannelCampaignStatus);
  await markPushed(
    campaign,
    { 'social.channelStatus': channelStatus },
    ctx,
    'status',
    { status: campaign.status, channelStatus },
    now,
    options,
  );
}

/** Sends name, budget, end date and targeting to the channel. Throws a channel error. */
export async function pushUpdate(
  campaign: SocialCampaignDoc,
  ctx: RequestContext = SYSTEM_CONTEXT,
  now = new Date(),
  dailyPaiseOverride?: number,
): Promise<void> {
  const channel = campaign.channel as SocialChannel;
  const feeBps = campaign.social!.feeBps ?? 0;
  const channelDaily = dailyPaiseOverride ?? channelDailyOf(campaign, feeBps);
  const resolver = await resolverFor(campaign, channel, accountOf(campaign));
  const { unmapped, unmappedPlaces, ...parts } = channelPartsOf(campaign, resolver);
  assertPlacesMapped(campaign, unmappedPlaces);
  await callChannel(channel, 'updateCampaign', (provider, call) =>
    provider.updateCampaign(call, accountOf(campaign), idsOf(campaign), {
      name: channelNameOf(campaign),
      dailyBudgetMicros: toMicros(channelDaily),
      endAt: campaign.schedule.endAt ?? null,
      ...parts,
    }),
  );
  await markPushed(
    campaign,
    { 'social.channelDailyBudgetPaise': channelDaily },
    ctx,
    'update',
    {
      channelDailyBudgetPaise: channelDaily,
      endAt: campaign.schedule.endAt?.toISOString() ?? null,
      ...(unmapped.length ? { unmapped } : {}),
    },
    now,
  );
}

async function loadSocial(campaignId: Types.ObjectId | string): Promise<SocialCampaignDoc | null> {
  const campaign = await CampaignModel.findById(campaignId).lean<SocialCampaignDoc>();
  return campaign && isSocialCampaign(campaign) && campaign.social ? campaign : null;
}

/**
 * Called by `moveCampaign` after a social campaign changed status (with either switch on or
 * off). Never throws: a failed push is kept for the sync. While a switch is off, pauses and stops
 * of a launched campaign still go to the channel at once (security fixes H2: nobody may keep
 * spending because the feature is off); anything that would start spending waits.
 */
export async function onCampaignMoved(
  campaignId: Types.ObjectId,
  to: CampaignStatus,
  ctx: RequestContext,
  now = new Date(),
): Promise<void> {
  const campaign = await loadSocial(campaignId);
  if (!campaign) return;
  try {
    if (!(await socialActive())) {
      if (isLaunched(campaign.social) && desiredChannelState(to) !== 'active') {
        await pushStatus(campaign, ctx, now, {
          keepPending: campaign.social?.pendingPush === true,
        });
        return;
      }
      await CampaignModel.updateOne(
        { _id: campaign._id },
        { $set: { 'social.pendingPush': true } },
      );
      return;
    }
    const covered = to !== CampaignStatus.Active || (await walletCovers(campaign, now));
    if (!isLaunched(campaign.social)) {
      if (to !== CampaignStatus.Active && to !== CampaignStatus.Scheduled) return;
      // S9: a campaign starts on the channel only while the wallet carries its daily budget.
      const launched = await launchCampaign(
        campaign._id,
        to === CampaignStatus.Active && covered ? 'active' : 'paused',
        ctx,
        now,
      );
      if (launched && !covered) await pauseForFunds(campaign, now);
      return;
    }
    if (!covered) {
      await pauseForFunds(campaign, now);
      return;
    }
    await pushStatus(campaign, ctx, now);
  } catch (error) {
    await markPushFailed(campaign, 'status', error, ctx);
  }
}

/** Called after budget, dates or targeting of a social campaign changed (S8). Never throws. */
export async function onCampaignEdited(
  campaignId: Types.ObjectId | string,
  ctx: RequestContext,
  now = new Date(),
): Promise<void> {
  const campaign = await loadSocial(campaignId);
  if (!campaign || !isLaunched(campaign.social)) return;
  try {
    if (!(await socialActive())) {
      await CampaignModel.updateOne(
        { _id: campaign._id },
        { $set: { 'social.pendingPush': true } },
      );
      return;
    }
    await pushUpdate(campaign, ctx, now);
  } catch (error) {
    await markPushFailed(campaign, 'update', error, ctx);
  }
}

/**
 * The sync's first step (S8): changes that could not be pushed before. Not launched yet →
 * launch; launched → update and status again.
 */
export async function retryPendingPushes(
  now = new Date(),
  options: { active?: boolean } = {},
): Promise<{ retried: number; failed: number }> {
  const active = options.active ?? true;
  const rows = await CampaignModel.find({ 'social.pendingPush': true })
    .select('_id')
    .limit(500)
    .lean();
  let retried = 0;
  let failed = 0;
  for (const row of rows) {
    const campaign = await loadSocial(row._id);
    if (!campaign) continue;
    // Switched off (H2): only pauses and stops of launched campaigns go out; the rest waits.
    if (
      !active &&
      (!isLaunched(campaign.social) || desiredChannelState(campaign.status) === 'active')
    )
      continue;
    retried += 1;
    try {
      if (!active) {
        await pushStatus(campaign, SYSTEM_CONTEXT, now, { keepPending: true });
        continue;
      }
      if (!isLaunched(campaign.social)) {
        if (
          campaign.status === CampaignStatus.Active ||
          campaign.status === CampaignStatus.Scheduled
        )
          await onCampaignMoved(campaign._id, campaign.status, SYSTEM_CONTEXT, now);
        else
          await CampaignModel.updateOne(
            { _id: campaign._id },
            { $set: { 'social.pendingPush': false } },
          );
      } else {
        if (
          campaign.status !== CampaignStatus.Completed &&
          campaign.status !== CampaignStatus.Stopped
        )
          await pushUpdate(campaign, SYSTEM_CONTEXT, now);
        await pushStatus(campaign, SYSTEM_CONTEXT, now);
      }
    } catch (error) {
      failed += 1;
      await markPushFailed(campaign, 'retry', error, SYSTEM_CONTEXT);
    }
  }
  return { retried, failed };
}
