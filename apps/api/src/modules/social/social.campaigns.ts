/**
 * Social campaigns from the advertiser's side (M15, plan 17 S6, S7): create a Meta or Google
 * draft, change its channel fields, the checks before it is sent for review, and our admins'
 * review of a Google search campaign's text ad. Budget, dates and targeting use the usual
 * campaign update; status changes use the usual campaign actions (pushed by `moveCampaign`).
 */
import {
  AdFormat,
  CampaignChannel,
  CampaignStatus,
  GoogleCampaignType,
  PlacementType,
  PricingModel,
  SOCIAL_CHANNEL_LABELS,
  SocialChannel,
  type CampaignDetail,
  type CampaignInfo,
  type CreateSocialCampaignRequest,
  type SocialStatus,
  type UpdateSocialSettingsRequest,
  createSocialCampaignRequestSchema,
  updateSocialSettingsRequestSchema,
} from '@adspherio/shared';
import { Types } from 'mongoose';

import { env } from '@/config/env';
import { badRequest, conflict, notFound } from '@/lib/errors';
import type { RequestContext } from '@/lib/requestContext';
import { audit } from '@/modules/audit/audit.service';
import { CampaignModel, type Campaign } from '@/modules/campaigns/campaign.model';
import {
  loadCampaign,
  moveCampaign,
  ownCampaign,
  toCampaignDetail,
  toCampaignInfo,
} from '@/modules/campaigns/campaign.service';
import { FINAL_STATUSES, isSubmitted, runningStatusFor } from '@/modules/campaigns/campaign.status';
import { notify, notifyAdmins } from '@/modules/notifications/notification.service';
import { getSettings } from '@/modules/settings/settings.service';
import { UserModel } from '@/modules/users/user.model';

import { connectedChannels } from './connection.service';
import { isLaunched, isSocialCampaign } from './social.info';
import { onCampaignEdited } from './social.push';
import { socialActive } from './social.switch';

type CampaignDoc = Campaign & { createdAt: Date; updatedAt: Date };
const oid = (id: string) => new Types.ObjectId(id);

/** What the advertiser's social screens need (404 while off, by the route guard). */
export async function socialStatus(): Promise<SocialStatus> {
  const [settings, connected] = await Promise.all([getSettings('business'), connectedChannels()]);
  const active = env.SOCIAL_ADS_ENABLED && settings.socialAdsEnabled;
  return {
    envEnabled: env.SOCIAL_ADS_ENABLED,
    settingEnabled: settings.socialAdsEnabled,
    active,
    providerMode: env.SOCIAL_PROVIDER_MODE,
    channels: [SocialChannel.Meta, SocialChannel.Google].map((channel) => ({
      channel,
      connected: connected.includes(channel),
    })),
    feeBps: settings.socialServiceFeeBps,
  };
}

async function assertChannelReady(channel: SocialChannel): Promise<void> {
  if (!(await socialActive())) throw notFound();
  if (!(await connectedChannels()).includes(channel))
    throw conflict(`${SOCIAL_CHANNEL_LABELS[channel]} campaigns are not available yet`);
}

/** Creates a Meta or Google draft (S6). There is no bid: the channel's auction sets the price. */
export async function createSocialCampaign(
  advertiserId: string,
  input: CreateSocialCampaignRequest,
  ctx: RequestContext,
  now = new Date(),
): Promise<CampaignInfo> {
  const body = createSocialCampaignRequestSchema.parse(input);
  await assertChannelReady(body.channel);
  const format =
    body.channel === SocialChannel.Meta
      ? body.format
      : body.google.campaignType === GoogleCampaignType.Video
        ? AdFormat.Video
        : AdFormat.Banner;
  const campaign = await CampaignModel.create({
    advertiserId: oid(advertiserId),
    name: body.name,
    channel: body.channel,
    social: body.channel === SocialChannel.Meta ? { meta: body.meta } : { google: body.google },
    format,
    // Nominal: social campaigns are not priced per event by Adspherio.
    pricingModel: PricingModel.Cpm,
    placement: { type: PlacementType.All },
    wizardStep:
      body.channel === SocialChannel.Google &&
      body.google.campaignType === GoogleCampaignType.Search
        ? 'budget'
        : 'ads',
    statusHistory: [{ status: CampaignStatus.Draft, at: now, by: oid(advertiserId) }],
  });
  await audit(ctx, {
    action: 'campaign.create',
    targetType: 'campaign',
    targetId: campaign._id,
    after: { name: body.name, channel: body.channel, format },
  });
  return toCampaignInfo(campaign.toObject());
}

/** Ad text fields: fixed once our review has seen them (change = duplicate, S7). */
const META_TEXT = ['primaryText', 'headline', 'callToAction'] as const;
const GOOGLE_TEXT = ['headlines', 'descriptions', 'finalUrl'] as const;

const same = (a: unknown, b: unknown) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);

type GoogleFields = NonNullable<NonNullable<Campaign['social']>['google']>;
type Keyword = { text: string; matchType: GoogleFields['keywords'][number]['matchType'] };
const plainKeywords = (keywords: readonly Keyword[]): Keyword[] =>
  keywords.map((keyword) => ({ text: keyword.text, matchType: keyword.matchType }));

/** The Google text and keywords as our admins approve them (security fixes L4). */
function googleApprovedText(google: GoogleFields) {
  return {
    keywords: plainKeywords(google.keywords),
    headlines: [...google.headlines],
    descriptions: [...google.descriptions],
    ...(google.finalUrl ? { finalUrl: google.finalUrl } : {}),
  };
}

/** A search campaign our admins approved: its keywords then change only through a review (L4). */
function approvedSearch(campaign: CampaignDoc): boolean {
  return (
    campaign.social?.google?.campaignType === GoogleCampaignType.Search &&
    isSubmitted(campaign.status) &&
    campaign.status !== CampaignStatus.PendingReview &&
    campaign.status !== CampaignStatus.Rejected
  );
}

/** Changes the channel fields of a social campaign and pushes them to the channel (S8). */
export async function updateSocialSettings(
  advertiserId: string,
  campaignId: string,
  input: UpdateSocialSettingsRequest,
  ctx: RequestContext,
  now = new Date(),
): Promise<CampaignDetail> {
  const body = updateSocialSettingsRequestSchema.parse(input);
  const campaign = await ownCampaign(advertiserId, campaignId);
  if (!isSocialCampaign(campaign) || !campaign.social) throw notFound('Campaign not found');
  if (FINAL_STATUSES.includes(campaign.status))
    throw conflict('This campaign has ended and cannot be changed. Duplicate it instead.');
  const submitted = isSubmitted(campaign.status);
  let set: Record<string, unknown>;
  let before: unknown;
  let resubmit = false;
  let keywordsToReview = false;
  if ('meta' in body) {
    if (campaign.channel !== SocialChannel.Meta || !campaign.social.meta)
      throw badRequest('This is not an Instagram and Facebook campaign');
    const current = campaign.social.meta;
    if (submitted) {
      if (META_TEXT.some((field) => !same(current[field], body.meta[field])))
        throw badRequest(
          'The ad text cannot change after review. Duplicate the campaign instead.',
          [{ path: 'meta.primaryText', message: 'Fixed after submit' }],
        );
      if (isLaunched(campaign.social) && current.objective !== body.meta.objective)
        throw badRequest('The objective cannot change once the campaign runs', [
          { path: 'meta.objective', message: 'Fixed after launch' },
        ]);
    }
    set = { 'social.meta': body.meta };
    before = current;
  } else {
    if (campaign.channel !== SocialChannel.Google || !campaign.social.google)
      throw badRequest('This is not a Google campaign');
    const current = campaign.social.google;
    if (current.campaignType !== body.google.campaignType)
      throw badRequest('The campaign type cannot change. Make a new campaign instead.', [
        { path: 'google.campaignType', message: 'Fixed' },
      ]);
    const textChanged = GOOGLE_TEXT.some((field) => !same(current[field], body.google[field]));
    // A rejected search text can be fixed and goes back to our review.
    if (textChanged && submitted && campaign.status !== CampaignStatus.Rejected)
      throw badRequest('The ad text cannot change after review. Duplicate the campaign instead.', [
        { path: 'google.headlines', message: 'Fixed after submit' },
      ]);
    resubmit = textChanged && campaign.status === CampaignStatus.Rejected;
    set = { 'social.google': body.google };
    before = current;
    // Security fixes L4: keywords changed after our approval wait for review; the channel keeps
    // the approved ones (`approvedText`) meanwhile. Changed back to those, nothing waits.
    if (approvedSearch(campaign)) {
      const approved = campaign.social.approvedText;
      const approvedKeywords = approved?.google?.keywords ?? current.keywords;
      const pending = !same(plainKeywords(approvedKeywords), plainKeywords(body.google.keywords));
      set['social.textReviewPending'] = pending;
      if (pending && !approved?.google)
        set['social.approvedText'] = {
          ...(approved?.meta ? { meta: approved.meta } : {}),
          google: googleApprovedText(current),
          at: approved?.at ?? now,
        };
      keywordsToReview = pending && !campaign.social.textReviewPending;
    }
  }
  await CampaignModel.updateOne({ _id: campaign._id }, { $set: set });
  if (resubmit || keywordsToReview) {
    if (resubmit)
      await moveCampaign(campaign, CampaignStatus.PendingReview, ctx, {
        now,
        reason: 'text_changed',
      });
    const advertiser = await UserModel.findById(advertiserId).select('name').lean();
    await notifyAdmins('admin.ad_review_needed', {
      count: 1,
      advertiser: advertiser?.name ?? 'An advertiser',
    });
  }
  if (submitted)
    await audit(ctx, {
      action: 'campaign.update',
      targetType: 'campaign',
      targetId: campaign._id,
      before: { social: before as Record<string, unknown> },
      after: { social: Object.values(set)[0] as Record<string, unknown> },
      ...(keywordsToReview ? { note: 'keywords wait for review' } : {}),
    });
  await onCampaignEdited(campaign._id, ctx, now);
  return toCampaignDetail(await loadCampaign(campaignId));
}

/** Checks before a social campaign is sent for review (S2, S6). */
export async function assertSocialSubmittable(campaign: CampaignDoc): Promise<void> {
  if (!isSocialCampaign(campaign) || !campaign.social) return;
  await assertChannelReady(campaign.channel);
  if (campaign.channel === CampaignChannel.Meta && !campaign.social.meta)
    throw badRequest('Set up the Instagram and Facebook fields first');
  if (campaign.channel === CampaignChannel.Google && !campaign.social.google)
    throw badRequest('Set up the Google fields first');
}

/**
 * Our admins' review of a Google search campaign's text ad (S7); approve starts it. A running
 * campaign whose keywords changed (L4) is reviewed here too: approve sends the new keywords,
 * reject puts the approved ones back.
 */
export async function reviewSearchText(
  campaignId: string,
  input: { decision: 'approve' } | { decision: 'reject'; reason: string },
  ctx: RequestContext,
  now = new Date(),
): Promise<CampaignDetail> {
  const campaign = await loadCampaign(campaignId);
  if (
    !isSocialCampaign(campaign) ||
    campaign.social?.google?.campaignType !== GoogleCampaignType.Search
  )
    throw notFound('Campaign not found');
  if (campaign.status !== CampaignStatus.PendingReview) {
    if (campaign.social.textReviewPending && approvedSearch(campaign))
      return reviewKeywords(campaign, input, ctx, now);
    throw conflict('This campaign is not waiting for review');
  }
  if (input.decision === 'approve') {
    // What is approved now is what the channel gets, whatever changes later (M6, L4).
    const approved = await CampaignModel.updateOne(
      { _id: campaign._id, status: CampaignStatus.PendingReview, updatedAt: campaign.updatedAt },
      {
        $set: {
          'social.approvedText': {
            ...(campaign.social.approvedText?.meta
              ? { meta: campaign.social.approvedText.meta }
              : {}),
            google: googleApprovedText(campaign.social.google),
            at: now,
          },
          'social.textReviewPending': false,
        },
      },
    );
    if (approved.modifiedCount === 0)
      throw conflict('The campaign changed meanwhile. Reload and try again.');
  }
  const next =
    input.decision === 'approve'
      ? runningStatusFor(campaign.schedule, now)
      : CampaignStatus.Rejected;
  const moved = await moveCampaign(campaign, next, ctx, {
    now,
    ...(input.decision === 'reject' ? { reason: 'text_rejected', note: input.reason } : {}),
  });
  if (!moved) throw conflict('The campaign changed meanwhile. Reload and try again.');
  await audit(ctx, {
    action: input.decision === 'approve' ? 'campaign.text_approve' : 'campaign.text_reject',
    targetType: 'campaign',
    targetId: campaign._id,
    before: { status: campaign.status },
    after: { status: next },
    ...(input.decision === 'reject' ? { note: input.reason } : {}),
  });
  if (input.decision === 'reject')
    await notify(campaign.advertiserId, 'campaigns.ad_rejected', {
      adName: 'Search ad text',
      campaignName: campaign.name,
      campaignId: campaign._id.toString(),
      reason: input.reason,
    });
  else if (next === CampaignStatus.Active)
    await notify(campaign.advertiserId, 'campaigns.started', {
      campaignName: campaign.name,
      campaignId: campaign._id.toString(),
    });
  return toCampaignDetail(await loadCampaign(campaignId));
}

/** Approves or rejects keywords changed after the text was approved (security fixes L4). */
async function reviewKeywords(
  campaign: CampaignDoc,
  input: { decision: 'approve' } | { decision: 'reject'; reason: string },
  ctx: RequestContext,
  now: Date,
): Promise<CampaignDetail> {
  const social = campaign.social!;
  const google = social.google!;
  const approved = social.approvedText?.google;
  const before = plainKeywords(approved?.keywords ?? []);
  const after = plainKeywords(google.keywords);
  const update =
    input.decision === 'approve'
      ? {
          'social.approvedText.google': googleApprovedText(google),
          'social.approvedText.at': now,
          'social.textReviewPending': false,
        }
      : { 'social.google.keywords': before, 'social.textReviewPending': false };
  // Only while the keywords reviewed are still the ones waiting.
  const done = await CampaignModel.updateOne(
    {
      _id: campaign._id,
      'social.textReviewPending': true,
      updatedAt: campaign.updatedAt,
    },
    { $set: update },
  );
  if (done.modifiedCount === 0)
    throw conflict('The campaign changed meanwhile. Reload and try again.');
  await audit(ctx, {
    action: input.decision === 'approve' ? 'campaign.keywords_approve' : 'campaign.keywords_reject',
    targetType: 'campaign',
    targetId: campaign._id,
    before: { keywords: before },
    after: { keywords: input.decision === 'approve' ? after : before },
    ...(input.decision === 'reject' ? { note: input.reason } : {}),
  });
  if (input.decision === 'approve') await onCampaignEdited(campaign._id, ctx, now);
  else
    await notify(campaign.advertiserId, 'campaigns.ad_rejected', {
      adName: 'Search keywords',
      campaignName: campaign.name,
      campaignId: campaign._id.toString(),
      reason: input.reason,
    });
  return toCampaignDetail(await loadCampaign(campaign._id.toString()));
}
