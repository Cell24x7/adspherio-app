import type { Job } from 'bullmq';

import { QUEUE, type QueueName } from '../queues';

import { processBillingJob } from './billing.processor';
import { processEmailJob } from './email.processor';
import { processEventsJob } from './events.processor';
import { processMediaJob } from './media.processor';
import { processSystemJob } from './system.processor';

export interface ProcessorDefinition {
  queue: QueueName;
  /** How many jobs of this queue one worker process runs at the same time. */
  concurrency: number;
  process: (job: Job) => Promise<unknown>;
}

/** Every queue the worker process consumes, with its concurrency. */
export const processors: readonly ProcessorDefinition[] = [
  { queue: QUEUE.system, concurrency: 1, process: (job) => processSystemJob(job) },
  { queue: QUEUE.email, concurrency: 5, process: processEmailJob },
  { queue: QUEUE.billing, concurrency: 2, process: processBillingJob },
  // ffmpeg is CPU heavy: one video at a time per worker process.
  { queue: QUEUE.media, concurrency: 1, process: processMediaJob },
  // Ad events: short jobs, mostly Redis; charges are atomic in a Lua script.
  { queue: QUEUE.events, concurrency: 10, process: processEventsJob },
];
