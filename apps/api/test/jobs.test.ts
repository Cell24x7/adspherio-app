import { randomUUID } from 'node:crypto';

import type { Queue, Worker } from 'bullmq';
import type { Redis } from 'ioredis';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ZodError } from 'zod';

import { env } from '@/config/env';
import { processSystemJob } from '@/jobs/processors/system.processor';
import {
  DEFAULT_JOB_OPTIONS,
  QUEUE,
  SYSTEM_JOB,
  createQueue,
  enqueueSystemJob,
} from '@/jobs/queues';
import { SCHEDULER_TZ, SCHEDULES, registerSchedules } from '@/jobs/scheduler';
import { closeWorkers, startWorkers } from '@/jobs/workers';
import { checkEvictionPolicy, createRedis, pingRedis } from '@/lib/redis';

import { isReachable, waitFor, warnSkipped } from './helpers/services';

const redisUp = await isReachable(env.REDIS_URL, 6379);
if (!redisUp) warnSkipped('Redis', env.REDIS_URL);

describe('default job options', () => {
  it('match the plan', () => {
    expect(DEFAULT_JOB_OPTIONS).toEqual({
      attempts: 5,
      backoff: { type: 'exponential', delay: 5_000 },
      removeOnComplete: { age: 86_400, count: 1_000 },
      removeOnFail: { age: 604_800 },
    });
  });
});

describe.skipIf(!redisUp)('jobs (real Redis)', () => {
  // A unique prefix per run keeps these tests away from dev data and from each other.
  const prefix = `test-${randomUUID()}`;
  let connection: Redis;
  let queue: Queue;
  let workers: Worker[];

  beforeAll(() => {
    connection = createRedis('bullmq');
    queue = createQueue(QUEUE.system, connection, prefix);
    workers = startWorkers({
      connection,
      prefix,
      definitions: [
        { queue: QUEUE.system, concurrency: 1, process: (job) => processSystemJob(job) },
      ],
    });
  });

  afterAll(async () => {
    await closeWorkers(workers);
    await queue.obliterate({ force: true });
    await queue.close();
    await connection.quit();
  });

  const waitForState = (id: string, state: 'completed' | 'failed') =>
    waitFor(async () => {
      if ((await queue.getJobState(id)) !== state) return undefined;
      return queue.getJob(id); // fetched after the state change, so it has the final values
    }, 15_000);

  it('processes an enqueued job', async () => {
    const id = await enqueueSystemJob(SYSTEM_JOB.test, { message: 'hello' }, undefined, queue);
    const job = await waitForState(id, 'completed');
    expect(job.returnvalue).toEqual({ ok: true });
    expect(job.attemptsMade).toBe(1);
  });

  it('retries a failing job with exponential backoff and fails after 5 attempts', async () => {
    const id = await enqueueSystemJob(
      SYSTEM_JOB.test,
      { fail: true },
      { backoff: { type: 'exponential', delay: 20 } }, // tiny backoff for the test
      queue,
    );
    const job = await waitForState(id, 'failed');
    expect(job.attemptsMade).toBe(5);
    expect(job.failedReason).toMatch(/asked to fail/);
    // Exponential: the gap before the last attempt (20 * 2^3 = 160 ms) is the largest.
    expect((job.finishedOn ?? 0) - job.timestamp).toBeGreaterThanOrEqual(20 + 40 + 80 + 160);
  });

  it('validates job data before enqueueing', async () => {
    await expect(
      enqueueSystemJob(SYSTEM_JOB.test, { fail: 'yes' } as never, undefined, queue),
    ).rejects.toBeInstanceOf(ZodError);
  });

  it('registering schedules twice leaves exactly one scheduler', async () => {
    await registerSchedules(() => queue);
    await registerSchedules(() => queue);
    const schedulers = await queue.getJobSchedulers();
    expect(schedulers).toHaveLength(SCHEDULES.length);
    expect(schedulers).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          key: SYSTEM_JOB.heartbeat,
          pattern: '*/5 * * * *',
          tz: SCHEDULER_TZ,
        }),
        expect.objectContaining({
          key: SYSTEM_JOB.sitesReverify,
          pattern: '0 3 * * 1',
          tz: SCHEDULER_TZ,
        }),
      ]),
    );
  });

  it('pings Redis and reads the eviction policy', async () => {
    const client = createRedis('app');
    await waitFor(async () => ((await pingRedis(client)) ? true : undefined));
    expect(await checkEvictionPolicy(client)).toBe('noeviction');
    await client.quit();
  });
});

describe('pingRedis', () => {
  it('is false when Redis is down', async () => {
    const client = createRedis('app', 'redis://127.0.0.1:1');
    expect(await pingRedis(client)).toBe(false);
    client.disconnect();
  });
});
