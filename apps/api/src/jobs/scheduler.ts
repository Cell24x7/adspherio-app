import type { Queue } from 'bullmq';

import { logger } from '@/lib/logger';

import { QUEUE, SYSTEM_JOB, getQueue } from './queues';

/** Every repeating job. Later tasks add the daily budget reset, campaign start/end, rollups... */
export const SCHEDULES = [
  {
    id: SYSTEM_JOB.heartbeat,
    queue: QUEUE.system,
    pattern: '*/5 * * * *', // every 5 minutes
    jobName: SYSTEM_JOB.heartbeat,
    data: {},
  },
  {
    id: SYSTEM_JOB.sitesReverify,
    queue: QUEUE.system,
    pattern: '0 3 * * 1', // Mondays 03:00 IST
    jobName: SYSTEM_JOB.sitesReverify,
    data: {},
  },
  {
    id: SYSTEM_JOB.campaignsTick,
    queue: QUEUE.system,
    pattern: '* * * * *', // every minute
    jobName: SYSTEM_JOB.campaignsTick,
    data: {},
  },
  {
    id: SYSTEM_JOB.campaignsDailyReset,
    queue: QUEUE.system,
    pattern: '0 0 * * *', // 00:00 IST
    jobName: SYSTEM_JOB.campaignsDailyReset,
    data: {},
  },
  {
    id: SYSTEM_JOB.geoipRefresh,
    queue: QUEUE.system,
    pattern: '0 4 * * 3', // Wednesdays 04:00 IST (MaxMind publishes on Tuesdays)
    jobName: SYSTEM_JOB.geoipRefresh,
    data: {},
  },
  {
    id: SYSTEM_JOB.billingSpend,
    queue: QUEUE.system,
    pattern: '* * * * *', // every minute
    jobName: SYSTEM_JOB.billingSpend,
    data: {},
  },
  {
    id: SYSTEM_JOB.fraudCtrAlerts,
    queue: QUEUE.system,
    pattern: '15 * * * *', // hourly, at :15
    jobName: SYSTEM_JOB.fraudCtrAlerts,
    data: {},
  },
  {
    id: SYSTEM_JOB.fraudUpdateRanges,
    queue: QUEUE.system,
    pattern: '0 5 * * 4', // Thursdays 05:00 IST
    jobName: SYSTEM_JOB.fraudUpdateRanges,
    data: {},
  },
  {
    id: SYSTEM_JOB.statsRollup,
    queue: QUEUE.system,
    pattern: '* * * * *', // every minute
    jobName: SYSTEM_JOB.statsRollup,
    data: {},
  },
  {
    id: SYSTEM_JOB.reconcileDaily,
    queue: QUEUE.system,
    pattern: '30 1 * * *', // 01:30 IST
    jobName: SYSTEM_JOB.reconcileDaily,
    data: {},
  },
  {
    id: SYSTEM_JOB.earningsFinalise,
    queue: QUEUE.system,
    pattern: '0 2 * * *', // 02:00 IST
    jobName: SYSTEM_JOB.earningsFinalise,
    data: {},
  },
  {
    id: SYSTEM_JOB.payoutsDay,
    queue: QUEUE.system,
    pattern: '0 3 * * *', // 03:00 IST; does something only on the payout day
    jobName: SYSTEM_JOB.payoutsDay,
    data: {},
  },
  {
    // Hourly at :20, after the minute rollups. Each run is its own job (one job id per hour).
    id: SYSTEM_JOB.experimentsCheck,
    queue: QUEUE.system,
    pattern: '20 * * * *',
    jobName: SYSTEM_JOB.experimentsCheck,
    data: {},
  },
  // Instagram, Facebook and Google (plan 17). Each does nothing while the feature is off (S2).
  {
    id: SYSTEM_JOB.socialSync,
    queue: QUEUE.system,
    pattern: '*/15 * * * *', // every 15 minutes
    jobName: SYSTEM_JOB.socialSync,
    data: {},
  },
  {
    id: SYSTEM_JOB.socialSpend,
    queue: QUEUE.system,
    pattern: '10 * * * *', // hourly, at :10
    jobName: SYSTEM_JOB.socialSpend,
    data: {},
  },
  {
    id: SYSTEM_JOB.socialTokens,
    queue: QUEUE.system,
    pattern: '40 * * * *', // hourly, at :40
    jobName: SYSTEM_JOB.socialTokens,
    data: {},
  },
  {
    id: SYSTEM_JOB.reportsSchedules,
    queue: QUEUE.system,
    pattern: '0 8 * * *', // 08:00 IST
    jobName: SYSTEM_JOB.reportsSchedules,
    data: {},
  },
] as const;

export const SCHEDULER_TZ = 'Asia/Kolkata';

/**
 * Registers (or updates) every schedule. `upsertJobScheduler` is idempotent, so calling this at
 * every worker start never creates duplicates.
 */
export async function registerSchedules(
  queueFor: (name: (typeof SCHEDULES)[number]['queue']) => Queue = getQueue,
): Promise<void> {
  for (const schedule of SCHEDULES) {
    await queueFor(schedule.queue).upsertJobScheduler(
      schedule.id,
      { pattern: schedule.pattern, tz: SCHEDULER_TZ },
      { name: schedule.jobName, data: schedule.data },
    );
    logger.info(
      { id: schedule.id, pattern: schedule.pattern, tz: SCHEDULER_TZ },
      'schedule registered',
    );
  }
}
