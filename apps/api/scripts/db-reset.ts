/**
 * Wipes the LOCAL database and builds it again (DB-03):
 * drop → indexes + migrations → super admin → demo data.
 *   pnpm --filter @adspherio/api db:reset
 * Refuses unless APP_ENV=local and MONGODB_URI points at this machine.
 * Admin login: SEED_ADMIN_EMAIL / SEED_ADMIN_PASSWORD from .env, or admin@demo.adspherio.test with
 * the demo password.
 */
import mongoose from 'mongoose';

import { env } from '@/config/env';
import { migrateUp } from '@/db/runMigrations';
import { connectDb, disconnectDb } from '@/lib/db';
import { logger } from '@/lib/logger';
import { DEMO_PASSWORD, seedDemo } from '@/seeds/demo';
import { seedSuperAdmin } from '@/seeds/superAdmin';

const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '::1', '[::1]', 'mongo']);

function assertLocal(): void {
  const host = new URL(env.MONGODB_URI.replace(/^mongodb(\+srv)?:/, 'http:')).hostname;
  if (env.APP_ENV !== 'local' || !LOCAL_HOSTS.has(host)) {
    throw new Error(`db:reset only runs locally (APP_ENV=${env.APP_ENV}, host=${host}).`);
  }
}

try {
  assertLocal();
  await connectDb(env.MONGODB_URI, 3);
  const name = mongoose.connection.db!.databaseName;
  await mongoose.connection.dropDatabase();
  logger.info({ database: name }, 'local database dropped');

  await migrateUp();
  const admin = await seedSuperAdmin({
    email: env.SEED_ADMIN_EMAIL ?? 'admin@demo.adspherio.test',
    password: env.SEED_ADMIN_PASSWORD ?? DEMO_PASSWORD,
    name: 'Local Admin',
  });
  logger.info({ email: admin.email }, 'super admin created');
  const summary = await seedDemo();
  logger.info(summary, 'demo data added');
  await disconnectDb();
} catch (error) {
  logger.error({ err: error }, 'db:reset failed');
  await disconnectDb().catch(() => undefined);
  process.exitCode = 1;
}
