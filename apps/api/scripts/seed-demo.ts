/**
 * Adds demo data to the LOCAL database (DB-03). Run the migrations first.
 *   pnpm --filter @adspherio/api db:seed:demo
 */
import { env } from '@/config/env';
import { connectDb, disconnectDb } from '@/lib/db';
import { logger } from '@/lib/logger';
import { DEMO_EMAILS, DEMO_PASSWORD, seedDemo } from '@/seeds/demo';
import { SeedRefusedError } from '@/seeds/superAdmin';

try {
  await connectDb(env.MONGODB_URI, 3);
  const summary = await seedDemo();
  logger.info(summary, 'demo data added');
  logger.info(
    { logins: Object.values(DEMO_EMAILS), password: DEMO_PASSWORD },
    'demo logins (local only)',
  );
  await disconnectDb();
} catch (error) {
  if (error instanceof SeedRefusedError) logger.warn(error.message);
  else logger.error({ err: error }, 'demo seed failed');
  await disconnectDb().catch(() => undefined);
  process.exitCode = 1;
}
