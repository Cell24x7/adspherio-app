import mongoose from 'mongoose';

import { logger } from '@/lib/logger';
import { MIGRATIONS } from '@/migrations';
import { ALL_MODELS } from '@/models';

import { Migrator, ensureIndexes } from './migrator';

/** Migrator on the current Mongoose connection (connect first). */
export function createMigrator(): Migrator {
  const db = mongoose.connection.db;
  if (!db) throw new Error('No database connection');
  return new Migrator(db, mongoose.connection.getClient(), MIGRATIONS);
}

/** `migrate up`: creates missing indexes for every model, then runs pending migrations. */
export async function migrateUp(): Promise<{ indexesCreated: number; ran: string[] }> {
  const reports = await ensureIndexes(ALL_MODELS);
  const indexesCreated = reports.reduce((sum, report) => sum + report.created.length, 0);
  logger.info({ collections: reports.length, indexesCreated }, 'indexes ensured');
  const ran = await createMigrator().up();
  logger.info({ ran }, ran.length ? 'migrations applied' : 'nothing to migrate');
  return { indexesCreated, ran };
}
