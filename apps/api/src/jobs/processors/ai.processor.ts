import type { Job } from 'bullmq';

import { aiReviewJobSchema } from '../queues';

/**
 * The most one review job may take: above two Claude API attempts of 60 s each (the SDK's one
 * retry) plus the landing page fetch (10 s overall), so a call that answers is never cut off;
 * a job stuck beyond it cannot hold one of the `ai` queue's two slots.
 */
export const AI_JOB_TIMEOUT_MS = 150_000;

export class AiJobTimeoutError extends Error {
  constructor() {
    super('The AI review job took too long');
    this.name = 'AiJobTimeoutError';
  }
}

/**
 * Runs `work` with a time limit: when `timeoutMs` passes, its signal is aborted (the Claude API
 * call stops) and the job fails with `AiJobTimeoutError` (BullMQ retries it once).
 */
export async function withJobTimeout<T>(
  work: (signal: AbortSignal) => Promise<T>,
  timeoutMs = AI_JOB_TIMEOUT_MS,
): Promise<T> {
  const controller = new AbortController();
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => {
      // The time limit's error first, so the race ends with it, then stop the work.
      reject(new AiJobTimeoutError());
      controller.abort();
    }, timeoutMs);
  });
  try {
    return await Promise.race([work(controller.signal), timeout]);
  } finally {
    clearTimeout(timer);
  }
}

/** Handles `ai.review` jobs (AIA-04): the AI note on an ad waiting for review. */
export async function processAiJob(job: Job): Promise<unknown> {
  const data = aiReviewJobSchema.parse(job.data);
  const { runAiReview } = await import('@/modules/ai/review.service');
  return withJobTimeout((signal) => runAiReview(data.adId, new Date(), { signal }));
}
