import { Redis, type RedisOptions } from 'ioredis';

import { env } from '@/config/env';
import { logger } from '@/lib/logger';

/**
 * - `app`: cache, counters and rate limits (later tasks). Fails fast (3 retries per command).
 * - `bullmq`: shared by every BullMQ queue and worker. BullMQ requires `maxRetriesPerRequest: null`,
 *   so commands wait for a reconnect instead of failing a job.
 */
export type RedisPurpose = 'app' | 'bullmq';

const ERROR_LOG_INTERVAL_MS = 10_000;

/** Creates a new ioredis connection. Connection errors are logged at most once every 10 s. */
export function createRedis(purpose: RedisPurpose, url: string = env.REDIS_URL): Redis {
  const options: RedisOptions = {
    connectionName: `adspherio:${purpose}`,
    maxRetriesPerRequest: purpose === 'bullmq' ? null : 3,
    // Reconnect forever, backing off up to 5 s.
    retryStrategy: (times) => Math.min(times * 200, 5_000),
  };
  const client = new Redis(url, options);
  let lastErrorLog = 0;
  client.on('error', (error) => {
    const now = Date.now();
    if (now - lastErrorLog < ERROR_LOG_INTERVAL_MS) return;
    lastErrorLog = now;
    logger.warn({ err: error, purpose }, 'redis connection error');
  });
  client.on('ready', () => logger.info({ purpose }, 'redis connected'));
  return client;
}

let appRedis: Redis | undefined;
let bullRedis: Redis | undefined;

/** The app's Redis connection (created on first use). */
export function getRedis(): Redis {
  appRedis ??= createRedis('app');
  return appRedis;
}

/** The connection shared by BullMQ queues and workers (created on first use). */
export function getBullConnection(): Redis {
  bullRedis ??= createRedis('bullmq');
  return bullRedis;
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** True when Redis answers PING within 2 seconds. */
export async function pingRedis(client: Redis = getRedis()): Promise<boolean> {
  if (client.status !== 'ready') return false;
  try {
    const reply = await Promise.race([
      client.ping(),
      sleep(2_000).then(() => {
        throw new Error('ping timeout');
      }),
    ]);
    return reply === 'PONG';
  } catch {
    return false;
  }
}

/**
 * BullMQ can lose jobs if Redis evicts keys, so warn when `maxmemory-policy` is not `noeviction`.
 * Never throws: some managed Redis services do not allow `CONFIG GET`.
 */
export async function checkEvictionPolicy(client: Redis = getRedis()): Promise<string | undefined> {
  try {
    const reply = await client.config('GET', 'maxmemory-policy');
    const policy = reply[1];
    if (policy !== 'noeviction') {
      logger.warn(
        { policy },
        'WARNING: Redis maxmemory-policy is not "noeviction"; queued jobs can be lost. Set it to noeviction.',
      );
    }
    return policy;
  } catch (error) {
    logger.warn(
      { err: error },
      'could not read Redis maxmemory-policy; make sure it is "noeviction"',
    );
    return undefined;
  }
}

/** Closes every Redis connection this module created. */
export async function closeRedis(): Promise<void> {
  const clients = [appRedis, bullRedis].filter((client): client is Redis => client !== undefined);
  appRedis = undefined;
  bullRedis = undefined;
  await Promise.all(
    clients.map(async (client) => {
      try {
        await client.quit();
      } catch {
        client.disconnect();
      }
    }),
  );
}
