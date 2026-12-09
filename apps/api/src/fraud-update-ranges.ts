/**
 * Loads cloud providers' IP ranges into the blocklist (FRD-02).
 *   Local:      pnpm --filter @adspherio/api fraud:update-ranges
 *   Production: node dist/fraud-update-ranges.js   (the worker also runs it every Thursday)
 */
import './instrument';

import { env } from '@/config/env';
import { connectDb, disconnectDb } from '@/lib/db';
import { logger } from '@/lib/logger';
import { updateDatacenterRanges } from '@/modules/fraud/datacenter';

try {
  await connectDb(env.MONGODB_URI, 3);
  const results = await updateDatacenterRanges();
  for (const row of results) {
    // eslint-disable-next-line no-console -- a command-line summary
    console.log(
      `${row.provider.padEnd(14)} ${row.error ? `failed: ${row.error}` : `${row.ranges.toString()} ranges, ${row.turnedOff.toString()} turned off`}`,
    );
  }
} catch (error) {
  logger.error({ err: error }, 'data-centre range update failed');
  process.exitCode = 1;
} finally {
  await disconnectDb();
}
