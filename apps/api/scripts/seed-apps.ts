/**
 * Adds the SDK sample apps to an existing LOCAL database that was seeded before M13 (plan 15 D9).
 * Idempotent: a second run does nothing. Never touches users, logins or 2FA.
 *   pnpm --filter @adspherio/api db:seed:apps
 */
import { env } from '@/config/env';
import { connectDb, disconnectDb } from '@/lib/db';
import { logger } from '@/lib/logger';
import { seedDemoApps } from '@/seeds/demo';
import { SeedRefusedError } from '@/seeds/superAdmin';

try {
  if (env.APP_ENV !== 'local') {
    throw new SeedRefusedError('The demo apps are for local development only (APP_ENV=local).');
  }
  await connectDb(env.MONGODB_URI, 3);
  const result = await seedDemoApps();
  if (result.added)
    logger.info({ settingsChanged: result.settingsChanged }, 'demo apps added (local only)');
  else logger.info('the demo apps exist already: nothing changed');
  // The fixed local keys of the SDK sample apps: local demo values, not secrets.
  for (const app of result.apps) logger.info(app, 'demo app for the SDK samples (local only)');
  await disconnectDb();
} catch (error) {
  if (error instanceof SeedRefusedError) logger.warn(error.message);
  else logger.error({ err: error }, 'demo apps seed failed');
  await disconnectDb().catch(() => undefined);
  process.exitCode = 1;
}
