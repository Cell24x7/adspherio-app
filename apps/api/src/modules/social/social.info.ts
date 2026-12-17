/**
 * The social part of a campaign for API answers (plan 17 S6–S8). Kept apart from the services so
 * the campaign module can use it without importing the channel code.
 */
import {
  CampaignChannel,
  ChannelCampaignStatus,
  ChannelReviewStatus,
  isSocialChannel,
  type SocialCampaignInfo,
} from '@adspherio/shared';

import type { Campaign } from '@/modules/campaigns/campaign.model';

type SocialPart = NonNullable<Campaign['social']>;

export const isSocialCampaign = (
  campaign: Pick<Campaign, 'channel'>,
): campaign is Pick<Campaign, 'channel'> & { channel: 'meta' | 'google' } =>
  isSocialChannel(campaign.channel);

export const channelOf = (campaign: Pick<Campaign, 'channel'>) =>
  (campaign.channel as Campaign['channel'] | undefined) ?? CampaignChannel.Adspherio;

/** Launched = the campaign exists on the channel. */
export const isLaunched = (social: SocialPart | null | undefined): boolean =>
  Boolean(social?.externalIds?.campaignId);

export function toSocialCampaignInfo(
  campaign: Pick<Campaign, 'channel' | 'social'>,
): SocialCampaignInfo | null {
  const social = campaign.social;
  if (!isSocialCampaign(campaign) || !social) return null;
  const meta = social.meta;
  const google = social.google;
  return {
    channel: campaign.channel,
    meta: meta
      ? {
          objective: meta.objective,
          placements: [...meta.placements],
          ageMin: meta.ageMin,
          ageMax: meta.ageMax,
          genders: [...meta.genders],
          primaryText: meta.primaryText,
          headline: meta.headline,
          callToAction: meta.callToAction,
        }
      : null,
    google: google
      ? {
          campaignType: google.campaignType,
          keywords: google.keywords.map((keyword) => ({
            text: keyword.text,
            matchType: keyword.matchType,
          })),
          headlines: [...google.headlines],
          descriptions: [...google.descriptions],
          finalUrl: google.finalUrl ?? null,
          genders: [...google.genders],
        }
      : null,
    feeBps: social.feeBps ?? null,
    channelDailyBudgetPaise: social.channelDailyBudgetPaise ?? null,
    launched: isLaunched(social),
    channelStatus: social.channelStatus ?? ChannelCampaignStatus.NotLaunched,
    review: {
      status: social.review?.status ?? ChannelReviewStatus.NotSubmitted,
      reason: social.review?.reason ?? null,
      at: social.review?.at?.toISOString() ?? null,
    },
    lastSyncAt: social.lastSyncAt?.toISOString() ?? null,
    syncPending: social.pendingPush ?? false,
    textReviewPending: social.textReviewPending ?? false,
    approvedKeywords:
      social.textReviewPending && social.approvedText?.google
        ? social.approvedText.google.keywords.map((keyword) => ({
            text: keyword.text,
            matchType: keyword.matchType,
          }))
        : null,
    syncProblem: social.syncProblem ?? null,
  };
}
