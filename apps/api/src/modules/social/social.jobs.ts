/**
 * The social jobs (M15, plan 17 S2, S4, S8, S9), called by the `system` queue processor.
 * With both switches on, every job runs. With either off (security fixes H2), campaigns already
 * launched on a channel are still looked after: their spend is pulled and charged (and a low
 * wallet pauses them) and tokens are kept fresh for that. The sync stays off, so nothing is
 * resumed or changed on the channel; pauses are sent when they happen (`onCampaignMoved`).
 */
import { SOCIAL_CHANNELS } from '@adspherio/shared';

import { trusted } from 'mongoose';
import { logger } from '@/lib/logger';
import { CampaignModel } from '@/modules/campaigns/campaign.model';

import { refreshAllTokens } from './connection.service';
import { pullSocialSpend } from './social.spend';
import { socialActive } from './social.switch';
import { syncSocialCampaigns } from './social.sync';

export type SocialJob = 'sync' | 'spend' | 'tokens';

/** True while a campaign exists on a channel and its spend is not settled yet. */
async function hasLaunchedCampaigns(): Promise<boolean> {
  return Boolean(
    await CampaignModel.exists({
      channel: trusted({ $in: SOCIAL_CHANNELS }),
      'social.externalIds.campaignId': trusted({ $exists: true }),
      'social.spendSettled': trusted({ $ne: true }),
    }),
  );
}

export async function runSocialJob(job: SocialJob, now = new Date()): Promise<unknown> {
  if (!(await socialActive()) && (job === 'sync' || !(await hasLaunchedCampaigns())))
    return { skipped: true };
  const result =
    job === 'sync'
      ? await syncSocialCampaigns(now)
      : job === 'spend'
        ? await pullSocialSpend(now)
        : await refreshAllTokens(now);
  logger.info({ job, result }, 'social job done');
  return result;
}
