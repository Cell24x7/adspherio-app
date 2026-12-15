/**
 * The social jobs (M15, plan 17 S2, S4, S8, S9): each does nothing unless both switches are on.
 * Called by the `system` queue processor.
 */
import { logger } from '@/lib/logger';

import { refreshAllTokens } from './connection.service';
import { pullSocialSpend } from './social.spend';
import { socialActive } from './social.switch';
import { syncSocialCampaigns } from './social.sync';

export type SocialJob = 'sync' | 'spend' | 'tokens';

export async function runSocialJob(job: SocialJob, now = new Date()): Promise<unknown> {
  if (!(await socialActive())) return { skipped: true };
  const result =
    job === 'sync'
      ? await syncSocialCampaigns(now)
      : job === 'spend'
        ? await pullSocialSpend(now)
        : await refreshAllTokens(now);
  logger.info({ job, result }, 'social job done');
  return result;
}
