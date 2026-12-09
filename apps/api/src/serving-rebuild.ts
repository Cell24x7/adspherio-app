/**
 * Rebuilds the ad server's Redis counters from MongoDB (docs/runbooks/backup-and-restore.md).
 *   Local:      pnpm --filter @adspherio/api serving:rebuild
 *   Production: node dist/serving-rebuild.js   (in the API container, after Redis was lost)
 */
import './instrument';

import { env } from '@/config/env';
import { connectDb, disconnectDb } from '@/lib/db';
import { logger } from '@/lib/logger';
import { closeRedis } from '@/lib/redis';
import { rebuildServingCounters } from '@/modules/serving/rebuild';

try {
  await connectDb(env.MONGODB_URI, 3);
  const result = await rebuildServingCounters();
  // eslint-disable-next-line no-console -- a command-line summary
  console.log(
    `serving counters rebuilt: ${result.campaigns.toString()} campaigns, ${result.wallets.toString()} wallets`,
  );
} catch (error) {
  logger.error({ err: error }, 'serving rebuild failed');
  process.exitCode = 1;
} finally {
  await closeRedis();
  await disconnectDb();
}
