import mongoose from 'mongoose';

import { env } from '@/config/env';
import { logger } from '@/lib/logger';

mongoose.set('strictQuery', true);
// Blocks `$` operator injection in query filters (e.g. { email: { $gt: '' } }).
mongoose.set('sanitizeFilter', true);
// Indexes are created automatically only locally and in tests; elsewhere by migrations (DB-02).
mongoose.set('autoIndex', env.APP_ENV === 'local' || env.APP_ENV === 'test');

let listenersAttached = false;

function attachListeners(): void {
  if (listenersAttached) return;
  listenersAttached = true;
  mongoose.connection.on('connected', () => logger.info('mongo connected'));
  mongoose.connection.on('disconnected', () => logger.warn('mongo disconnected'));
  mongoose.connection.on('reconnected', () => logger.info('mongo reconnected'));
  mongoose.connection.on('error', (error) => logger.error({ err: error }, 'mongo error'));
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Connects to MongoDB, retrying with exponential backoff (1 s doubling, capped at 30 s).
 * Throws after `maxAttempts` so the host can restart the process.
 */
export async function connectDb(uri: string = env.MONGODB_URI, maxAttempts = 10): Promise<void> {
  attachListeners();
  for (let attempt = 1; ; attempt++) {
    try {
      await mongoose.connect(uri, { serverSelectionTimeoutMS: 5_000 });
      return;
    } catch (error) {
      if (attempt >= maxAttempts) throw error;
      const delay = Math.min(1_000 * 2 ** (attempt - 1), 30_000);
      logger.warn({ err: error, attempt, nextRetryMs: delay }, 'mongo connect failed, retrying');
      await sleep(delay);
    }
  }
}

/** Closes the MongoDB connection. */
export async function disconnectDb(): Promise<void> {
  await mongoose.disconnect();
}

/** True when MongoDB answers a ping within 2 seconds. */
export async function pingDb(): Promise<boolean> {
  const db = mongoose.connection.db;
  if (mongoose.connection.readyState !== mongoose.ConnectionStates.connected || !db) return false;
  try {
    await Promise.race([
      db.admin().ping(),
      sleep(2_000).then(() => {
        throw new Error('ping timeout');
      }),
    ]);
    return true;
  } catch {
    return false;
  }
}
