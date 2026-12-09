/**
 * Imports location data from GeoNames (GEO-01). Safe to run again.
 *   Local:      pnpm --filter @adspherio/api geo:import            (downloads the files)
 *               pnpm --filter @adspherio/api geo:import --dir ./data/geonames
 *   Production: node dist/geo-import.js
 */
import './instrument';

import { parseArgs } from 'node:util';

import { env } from '@/config/env';
import { connectDb, disconnectDb } from '@/lib/db';
import { logger } from '@/lib/logger';
import { downloadSource, folderSource, importGeoData } from '@/modules/geo/geo.import';

const { values } = parseArgs({ options: { dir: { type: 'string' } } });

try {
  await connectDb(env.MONGODB_URI, 3);
  const summary = await importGeoData(values.dir ? folderSource(values.dir) : downloadSource);
  logger.info(summary, 'location data imported (GeoNames, CC BY 4.0)');
  await disconnectDb();
} catch (error) {
  logger.error({ err: error }, 'location import failed');
  await disconnectDb().catch(() => undefined);
  process.exitCode = 1;
}
