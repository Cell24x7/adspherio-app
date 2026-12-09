/**
 * Downloads the MaxMind GeoLite2 City database to GEOIP_DB_PATH (GEO-02).
 *   Local:      pnpm --filter @adspherio/api geo:download-ip
 *   Production: node dist/geoip-download.js   (the worker also refreshes it every Wednesday)
 */
import './instrument';

import { logger } from '@/lib/logger';
import { downloadGeoipDatabase } from '@/modules/geo/geoip.download';

try {
  await downloadGeoipDatabase();
} catch (error) {
  logger.error({ err: error }, 'GeoLite2 download failed');
  process.exitCode = 1;
}
