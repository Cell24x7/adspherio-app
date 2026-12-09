/**
 * Database migrations CLI (DB-03).
 *   up (default)   create missing indexes, then run pending migrations
 *   down [steps]   roll back the last migration(s) (default 1)
 *   status         list migrations as applied or pending
 *   create <name>  write a new migration file and list it (local only)
 *
 * Render runs `node dist/migrate.js` as the pre-deploy command, before a release gets traffic.
 * Locally: `pnpm --filter @adspherio/api db:migrate [command]`.
 */
import './instrument';

import { env } from '@/config/env';
import { connectDb, disconnectDb } from '@/lib/db';
import { logger } from '@/lib/logger';
import { flushSentry } from '@/lib/sentry';
import { createMigrator, migrateUp } from '@/db/runMigrations';

async function main(argv: string[]): Promise<void> {
  const [command = 'up', argument] = argv;
  if (command === 'create') {
    if (env.APP_ENV !== 'local') throw new Error('create only works locally');
    const { createMigrationFile } = await import('@/db/createMigration');
    const file = await createMigrationFile(argument ?? '');
    logger.info({ file }, 'migration created');
    return;
  }

  await connectDb(env.MONGODB_URI, 5);
  const migrator = createMigrator();

  switch (command) {
    case 'up':
      await migrateUp();
      break;
    case 'down': {
      const steps = argument ? Number(argument) : 1;
      if (!Number.isInteger(steps) || steps < 1)
        throw new Error('down needs a whole number of steps');
      const rolledBack = await migrator.down(steps);
      logger.info({ rolledBack }, 'migrations rolled back');
      break;
    }
    case 'status': {
      for (const item of await migrator.status()) {
        logger.info(
          { migration: item.name, appliedAt: item.appliedAt?.toISOString() ?? 'PENDING' },
          'migration status',
        );
      }
      break;
    }
    default:
      throw new Error(
        `Unknown command "${command}". Use up, down [steps], status or create <name>.`,
      );
  }
}

main(process.argv.slice(2))
  .then(async () => {
    await disconnectDb();
    process.exit(0);
  })
  .catch(async (error: unknown) => {
    logger.error({ err: error }, 'migration failed');
    await flushSentry();
    await disconnectDb().catch(() => undefined);
    process.exit(1);
  });
