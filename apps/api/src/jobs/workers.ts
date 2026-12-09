import { UnrecoverableError, Worker, type ConnectionOptions, type Job } from 'bullmq';

import { logger } from '@/lib/logger';
import { captureJobFailure } from '@/lib/sentry';

import type { ProcessorDefinition } from './processors';
import { QUEUE_PREFIX } from './queues';

export interface StartWorkersOptions {
  connection: ConnectionOptions;
  definitions: readonly ProcessorDefinition[];
  prefix?: string;
}

/** True when BullMQ will not retry this job again. */
export function isFinalFailure(job: Job, error: Error): boolean {
  return error instanceof UnrecoverableError || job.attemptsMade >= (job.opts.attempts ?? 1);
}

function jobContext(job: Job) {
  return { jobId: job.id, queue: job.queueName, name: job.name, attempt: job.attemptsStarted };
}

/** Starts one BullMQ worker per processor definition and logs every job's lifecycle. */
export function startWorkers({
  connection,
  definitions,
  prefix = QUEUE_PREFIX,
}: StartWorkersOptions): Worker[] {
  return definitions.map(({ queue, concurrency, process }) => {
    const worker = new Worker(queue, process, { connection, prefix, concurrency });

    worker.on('active', (job) => logger.info(jobContext(job), 'job started'));
    worker.on('completed', (job) => logger.info(jobContext(job), 'job completed'));
    worker.on('failed', (job, error) => {
      if (!job) {
        logger.error({ err: error, queue }, 'job failed');
        return;
      }
      const final = isFinalFailure(job, error);
      const context = { ...jobContext(job), maxAttempts: job.opts.attempts ?? 1, final };
      if (final) {
        logger.error({ ...context, err: error }, 'job failed permanently');
        captureJobFailure(error, job);
      } else {
        logger.warn({ ...context, err: error }, 'job failed, will retry');
      }
    });
    worker.on('error', (error) => logger.error({ err: error, queue }, 'worker error'));

    logger.info({ queue, concurrency }, 'worker ready');
    return worker;
  });
}

/** Waits for running jobs to finish, then closes every worker. */
export async function closeWorkers(workers: readonly Worker[]): Promise<void> {
  await Promise.all(workers.map((worker) => worker.close()));
}
