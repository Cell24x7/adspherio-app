/**
 * Switching Instagram, Facebook and Google ads off (plan 17 security fixes H2). Turning the
 * `socialAdsEnabled` setting off, or disconnecting a channel, first pauses every running social
 * campaign (on that channel) through the channel, so nothing keeps spending money Adspherio can no
 * longer manage. The advertiser is told and can restart the campaign once the channel is back.
 */
import {
  CampaignStatus,
  ChannelCampaignStatus,
  SOCIAL_CHANNELS,
  SOCIAL_CHANNEL_LABELS,
  type SocialChannel,
} from '@adspherio/shared';
import { trusted } from 'mongoose';

import { logger } from '@/lib/logger';
import type { RequestContext } from '@/lib/requestContext';
import { CampaignModel } from '@/modules/campaigns/campaign.model';
import { moveCampaign } from '@/modules/campaigns/campaign.service';
import { notify } from '@/modules/notifications/notification.service';

/** Statuses in which a social campaign runs, or would run, on the channel. */
const RUNNING = [
  CampaignStatus.Active,
  CampaignStatus.Scheduled,
  CampaignStatus.DailyBudgetReached,
  CampaignStatus.PausedInsufficientFunds,
];

/**
 * Pauses every running social campaign (of one channel, or all). Each move pushes the pause to
 * the channel (`onCampaignMoved`); a failed push stays pending for the sync. Returns how many
 * were paused.
 */
export async function pauseSocialCampaigns(
  input: { channel?: SocialChannel; why: 'social_switched_off' | 'channel_disconnected' },
  ctx: RequestContext,
  now = new Date(),
): Promise<number> {
  const rows = await CampaignModel.find({
    channel: input.channel ?? trusted({ $in: SOCIAL_CHANNELS }),
    status: trusted({ $in: RUNNING }),
  })
    .select('_id status name channel advertiserId')
    .lean();
  let paused = 0;
  for (const campaign of rows) {
    try {
      const moved = await moveCampaign(campaign, CampaignStatus.Paused, ctx, {
        now,
        reason: input.why,
      });
      if (!moved) continue;
      paused += 1;
      await notify(campaign.advertiserId, 'campaigns.social_paused', {
        campaignName: campaign.name,
        campaignId: campaign._id.toString(),
        channel: SOCIAL_CHANNEL_LABELS[campaign.channel as SocialChannel],
        why: 'switched_off',
      });
    } catch (error) {
      logger.error(
        { campaignId: campaign._id.toString(), err: error },
        'social switch-off: pause failed',
      );
    }
  }
  return paused;
}

/** Launched campaigns still running on the channel (as far as we know). */
export async function stillRunningOn(channel: SocialChannel): Promise<number> {
  return CampaignModel.countDocuments({
    channel,
    'social.externalIds.campaignId': trusted({ $exists: true }),
    'social.channelStatus': ChannelCampaignStatus.Active,
  });
}

/** Called after the business settings were saved: the setting went from on to off. */
export async function onSocialSettingChanged(
  before: boolean,
  after: boolean,
  ctx: RequestContext,
): Promise<void> {
  if (!before || after) return;
  const paused = await pauseSocialCampaigns({ why: 'social_switched_off' }, ctx);
  logger.info({ paused }, 'social ads switched off: running campaigns paused');
}
