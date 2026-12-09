/**
 * Loaded before everything else so Sentry can instrument Express, HTTP, Mongo and Redis:
 *   node --enable-source-maps --import ./dist/instrument.js dist/server.js   (and dist/worker.js)
 * server.ts and worker.ts also import it first, so it works without --import (e.g. `pnpm dev`).
 */
import { env } from '@/config/env';
import { initSentry } from '@/lib/sentry';

initSentry({ dsn: env.SENTRY_DSN, environment: env.APP_ENV, release: env.GIT_SHA });
