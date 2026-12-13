import { UnrecoverableError, type Job } from 'bullmq';

import { EVENTS_IMPRESSION_WAIT_MS, enqueueEvents, eventsJobSchema } from '../queues';

/**
 * One batch of ad events from the tag or a click redirect (TRK-02). Views whose impression is
 * not stored yet (it may be in a job running at the same time) are queued once more, a few
 * seconds later (plan 14 review M3).
 */
export async function processEventsJob(job: Job): Promise<unknown> {
  const parsed = eventsJobSchema.safeParse(job.data);
  if (!parsed.success) throw new UnrecoverableError('invalid events job');
  const { processEvents } = await import('@/modules/events/event.processor');
  const result = await processEvents(parsed.data);
  if (result.later) await enqueueEvents(result.later, undefined, EVENTS_IMPRESSION_WAIT_MS);
  return { ...result, later: result.later ? result.later.events.length : 0 };
}
