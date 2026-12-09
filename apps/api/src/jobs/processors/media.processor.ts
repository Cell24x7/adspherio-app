import type { Job } from 'bullmq';

import { mediaJobSchema } from '../queues';

/** Handles `media.processVideo` jobs (CRE-02). */
export async function processMediaJob(job: Job): Promise<unknown> {
  const data = mediaJobSchema.parse(job.data);
  const { processVideo } = await import('@/modules/ads/media.service');
  return processVideo(data);
}
