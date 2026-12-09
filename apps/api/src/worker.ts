/**
 * Background worker process: runs queued jobs and registers repeating schedules.
 * Started next to the API (`pnpm dev` runs both; production runs `pnpm start:worker`).
 */
// Must be the first import: starts Sentry before anything else loads.
import './instrument';

import type { Worker } from 'bullmq';

import { connectDb, disconnectDb } from '@/lib/db';
import { closeEmailProvider } from '@/lib/email';
import { useLoggerFor } from '@/lib/logger';
import { checkEvictionPolicy, closeRedis, getBullConnection, getRedis } from '@/lib/redis';
import { flushSentry, setSentryService } from '@/lib/sentry';

import { processors } from './jobs/processors';
import { closeQueues } from './jobs/queues';
import { registerSchedules } from './jobs/scheduler';
import { closeWorkers, startWorkers } from './jobs/workers';

const logger = useLoggerFor('worker');
setSentryService('worker');
const SHUTDOWN_TIMEOUT_MS = 10_000;
let workers: Worker[] = [];
let shuttingDown = false;

async function shutdown(signal: string): Promise<void> {
  if (shuttingDown) return;
  shuttingDown = true;
  logger.info({ signal }, 'worker shutting down (waiting for running jobs)');
  const force = setTimeout(() => {
    logger.error('worker shutdown timed out, forcing exit');
    process.exit(1);
  }, SHUTDOWN_TIMEOUT_MS);
  force.unref();

  try {
    await closeWorkers(workers);
    await closeQueues();
    await closeRedis();
    await closeEmailProvider();
    await flushSentry();
    await disconnectDb();
    logger.info('worker shutdown complete');
    process.exit(0);
  } catch (error) {
    logger.error({ err: error }, 'worker shutdown failed');
    process.exit(1);
  }
}

async function start(): Promise<void> {
  await connectDb();
  await checkEvictionPolicy(getRedis());
  workers = startWorkers({ connection: getBullConnection(), definitions: processors });
  await registerSchedules();
  logger.info({ queues: processors.map((p) => p.queue) }, 'worker started');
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

start().catch((error: unknown) => crash(error, 'worker failed to start'));
