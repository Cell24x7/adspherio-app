import { SYSTEM_JOB, enqueueSystemJob, type SystemJobData } from '@/jobs/queues';

/** Returns the validated input unchanged (proves validation and the response format). */
export function echo<T>(input: T): T {
  return input;
}

/** Enqueues a `system.test` job (proves the queue, the worker and retries). */
export async function enqueueTestJob(
  data: SystemJobData<typeof SYSTEM_JOB.test>,
): Promise<{ jobId: string }> {
  return { jobId: await enqueueSystemJob(SYSTEM_JOB.test, data) };
}
