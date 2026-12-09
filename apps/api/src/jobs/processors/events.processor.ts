import { UnrecoverableError, type Job } from 'bullmq';

import { eventsJobSchema } from '../queues';

/** One batch of ad events from the tag or a click redirect (TRK-02). */
export async function processEventsJob(job: Job): Promise<unknown> {
  const parsed = eventsJobSchema.safeParse(job.data);
  if (!parsed.success) throw new UnrecoverableError('invalid events job');
  const { processEvents } = await import('@/modules/events/event.processor');
  return processEvents(parsed.data);
}
