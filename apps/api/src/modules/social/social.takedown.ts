/**
 * Ad takedowns on Instagram, Facebook and Google (M15 security fixes M6). A social campaign's
 * creatives are uploaded once, at launch, and run under Adspherio's own Page and accounts, so an
 * ad that Adspherio pauses or removes (a policy takedown) must stop on the channel too: the whole
 * campaign is held (`paused_by_admin`), which pauses it on the channel at once, even while the
 * feature is switched off. Single ads cannot yet be paused on the channel one by one, so the
 * advertiser pauses the campaign instead (see `assertAdChangeAllowed`).
 */
import { CampaignStatus } from '@adspherio/shared';
import type { Types } from 'mongoose';

import { conflict } from '@/lib/errors';
import type { RequestContext } from '@/lib/requestContext';
import { CampaignModel } from '@/modules/campaigns/campaign.model';
import { moveCampaign } from '@/modules/campaigns/campaign.service';
import { canMove } from '@/modules/campaigns/campaign.status';

import { isLaunched, isSocialCampaign } from './social.info';

async function launchedSocial(campaignId: Types.ObjectId | string) {
  const campaign = await CampaignModel.findById(campaignId)
    .select('status channel social.externalIds')
    .lean();
  if (!campaign || !isSocialCampaign(campaign) || !isLaunched(campaign.social)) return null;
  return campaign;
}

/** After an admin paused or removed an ad: its launched social campaign is held. */
export async function holdSocialCampaignForAd(
  campaignId: Types.ObjectId,
  ctx: RequestContext,
  now = new Date(),
): Promise<void> {
  const campaign = await launchedSocial(campaignId);
  if (!campaign || !canMove(campaign.status, CampaignStatus.PausedByAdmin)) return;
  await moveCampaign(campaign, CampaignStatus.PausedByAdmin, ctx, {
    now,
    reason: 'ad_held_by_admin',
  });
}

/**
 * An advertiser may not pause one ad of a launched social campaign: it would keep running on the
 * channel. Removing it is allowed only together with the campaign (pause or stop it first).
 */
export async function assertAdChangeAllowed(campaignId: Types.ObjectId): Promise<void> {
  const campaign = await launchedSocial(campaignId);
  if (!campaign) return;
  if (campaign.status === CampaignStatus.Paused || campaign.status === CampaignStatus.Stopped)
    return;
  throw conflict(
    'Ads of a running Instagram, Facebook or Google campaign cannot be paused or removed one by one yet. Pause the campaign first.',
  );
}
