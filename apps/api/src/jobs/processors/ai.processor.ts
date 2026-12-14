import type { Job } from 'bullmq';

import { aiReviewJobSchema } from '../queues';

/** Handles `ai.review` jobs (AIA-04): the AI note on an ad waiting for review. */
export async function processAiJob(job: Job): Promise<unknown> {
  const data = aiReviewJobSchema.parse(job.data);
  const { runAiReview } = await import('@/modules/ai/review.service');
  return runAiReview(data.adId);
}
