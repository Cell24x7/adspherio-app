/**
 * Asks for AI review notes when ads go to review (AIA-04, plan 16 A11): new ads, fixed ads,
 * changes to approved ads, and ads whose video became ready. Only while `aiEnabled` is on. Never
 * throws: a missing note must not stop an ad from reaching the review queue.
 */
import type { Types } from 'mongoose';

import { enqueueAiReview } from '@/jobs/queues';
import { logger } from '@/lib/logger';
import { getSettings } from '@/modules/settings/settings.service';

export async function queueAiReviews(adIds: readonly (string | Types.ObjectId)[]): Promise<void> {
  if (adIds.length === 0) return;
  try {
    if (!(await getSettings('business')).aiEnabled) return;
    for (const adId of adIds) await enqueueAiReview({ adId: String(adId) });
  } catch (error) {
    logger.warn({ err: error, ads: adIds.length }, 'AI review notes could not be queued');
  }
}
