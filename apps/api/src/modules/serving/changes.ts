/**
 * "Serving data changed" signal (SRV-03, plan 07 G2). Models call `publishOnWrite`, so every write
 * to campaigns, ads, sites, units, blocklists or wallets tells all processes to rebuild their
 * serving snapshot. Kept apart from the snapshot so models can import it without a cycle.
 */
import type { Redis } from 'ioredis';
import type { Schema } from 'mongoose';

import { env } from '@/config/env';
import { logger } from '@/lib/logger';
import { createRedis, getRedis } from '@/lib/redis';

export const SERVING_CHANNEL = 'adspherio:serving:changed';

const listeners = new Set<() => void>();

/** Called in this process whenever serving data changes (here or in another process). */
export function onServingChanged(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

const notifyLocal = () => {
  for (const listener of listeners) listener();
};

let publishTimer: NodeJS.Timeout | null = null;

/** Marks this process stale at once and tells the others (debounced 300 ms). Never throws. */
export function publishServingChanged(): void {
  notifyLocal();
  // Tests run in one process: the local signal is enough, and no Redis connection is left open.
  if (publishTimer || env.APP_ENV === 'test') return;
  publishTimer = setTimeout(() => {
    publishTimer = null;
    getRedis()
      .publish(SERVING_CHANNEL, String(Date.now()))
      .catch(() => undefined);
  }, 300);
  publishTimer.unref();
}

let subscriber: Redis | null = null;

/** API processes listen for changes made by the others (worker, other API instances). */
export function subscribeServingChanges(): void {
  if (subscriber) return;
  subscriber = createRedis('app');
  subscriber.subscribe(SERVING_CHANNEL).catch((error: unknown) => {
    logger.warn({ err: error }, 'serving change subscription failed');
  });
  subscriber.on('message', notifyLocal);
}

export async function closeServingSubscriber(): Promise<void> {
  const client = subscriber;
  subscriber = null;
  if (client) await client.quit().catch(() => client.disconnect());
}

/** Adds "publish on write" to a schema. */
export function publishOnWrite(schema: Schema): void {
  const hook = () => publishServingChanged();
  schema.post('save', hook);
  schema.post(['updateOne', 'updateMany', 'findOneAndUpdate', 'deleteOne', 'deleteMany'], hook);
  schema.post('insertMany', hook);
}
