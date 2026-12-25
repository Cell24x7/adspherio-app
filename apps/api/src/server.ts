// Must be the first import: starts Sentry before anything else loads.
import './instrument';

import type { Server } from 'node:http';

import type { Worker } from 'bullmq';

import { createApp } from '@/app';
import { env } from '@/config/env';
import { MigrationLockedError } from '@/db/migrator';
import { migrateUp } from '@/db/runMigrations';
import { processors } from '@/jobs/processors';
import { QUEUE, closeQueues, getQueue } from '@/jobs/queues';
import { registerSchedules } from '@/jobs/scheduler';
import { closeWorkers, startWorkers } from '@/jobs/workers';
import { connectDb, disconnectDb } from '@/lib/db';
import { closeEmailProvider } from '@/lib/email';
import { logger } from '@/lib/logger';
import { startQueueMetrics } from '@/lib/metrics';
import {
  checkEvictionPolicy,
  closeRedis,
  getBullConnection,
  getRedis,
  pingRedis,
} from '@/lib/redis';
import { flushSentry, setSentryService } from '@/lib/sentry';
import { registerReadinessCheck } from '@/modules/health/health.service';
import { closeServingSubscriber, subscribeServingChanges } from '@/modules/serving/changes';
import { getSnapshot } from '@/modules/serving/snapshot';

setSentryService('api');

const SHUTDOWN_TIMEOUT_MS = 10_000;
let stopQueueMetrics: (() => void) | undefined;
let server: Server | undefined;
let workers: Worker[] = [];
let shuttingDown = false;

async function shutdown(signal: string): Promise<void> {
  if (shuttingDown) return;
  shuttingDown = true;
  logger.info({ signal }, 'shutting down');
  const force = setTimeout(() => {
    logger.error('shutdown timed out, forcing exit');
    process.exit(1);
  }, SHUTDOWN_TIMEOUT_MS);
  force.unref();

  try {
    if (server) {
      const closing = new Promise<void>((resolve, reject) => {
        server?.close((error) => (error ? reject(error) : resolve()));
      });
      server.closeIdleConnections();
      await closing;
      logger.info('http server closed');
    }
    stopQueueMetrics?.();
    await closeWorkers(workers);
    await closeServingSubscriber();
    await closeQueues();
    await closeRedis();
    await closeEmailProvider();
    await disconnectDb();
    await flushSentry();
    logger.info('shutdown complete');
    process.exit(0);
  } catch (error) {
    logger.error({ err: error }, 'shutdown failed');
    process.exit(1);
  }
}

/**
 * Brings the database up to date before serving, so a deploy needs no separate migrate step
 * (Render's pre-deploy `migrate.js` then finds nothing to do). The migrator's lock keeps two
 * processes from running the same migration; a failure is logged and the API still starts.
 */
async function migrateOnStart(): Promise<void> {
  try {
    await migrateUp();
  } catch (error) {
    if (error instanceof MigrationLockedError) {
      logger.warn({ err: error }, 'another process is migrating; starting without waiting');
      return;
    }
    logger.error({ err: error }, 'migrations on start failed; run `node dist/migrate.js`');
  }
}

/**
 * Runs the background jobs (queued emails, spend batch, schedules) in this process, so a server
 * that only starts the API still sends emails. A failure is logged and the API still starts.
 */
async function startWorkersInApi(): Promise<void> {
  try {
    workers = startWorkers({ connection: getBullConnection(), definitions: processors });
    await registerSchedules();
    logger.info({ queues: processors.map((p) => p.queue) }, 'workers started inside the api');
  } catch (error) {
    logger.error({ err: error }, 'workers inside the api failed to start');
  }
}

async function start(): Promise<void> {
  await connectDb();
  if (env.API_ROLE !== 'ads') await migrateOnStart();
  registerReadinessCheck('redis', () => pingRedis());
  void checkEvictionPolicy(getRedis());
  stopQueueMetrics = startQueueMetrics(Object.values(QUEUE).map((name) => getQueue(name)));
  // Ad server (plan 07 G2): listen for changes from other processes, and warm the snapshot.
  if (env.API_ROLE !== 'app') {
    subscribeServingChanges();
    getSnapshot().catch((error: unknown) =>
      logger.error({ err: error }, 'serving snapshot failed'),
    );
  }
  if (env.RUN_WORKERS_IN_API ?? env.API_ROLE === 'all') await startWorkersInApi();
  const app = createApp();
  server = app.listen(env.PORT, () => {
    logger.info(
      { port: env.PORT, appEnv: env.APP_ENV, role: env.API_ROLE },
      `api listening on :${env.PORT}`,
    );
  });
}

process.on('SIGTERM', () => void shutdown('SIGTERM'));
process.on('SIGINT', () => void shutdown('SIGINT'));
/** Logs, gives Sentry 2 s to send the error, then exits (the host restarts the process). */
function crash(error: unknown, message: string): void {
  logger.fatal({ err: error }, message);
  void flushSentry().finally(() => process.exit(1));
}

process.on('unhandledRejection', (reason) => crash(reason, 'unhandled promise rejection'));
process.on('uncaughtException', (error) => crash(error, 'uncaught exception'));

start().catch((error: unknown) => crash(error, 'api failed to start'));
