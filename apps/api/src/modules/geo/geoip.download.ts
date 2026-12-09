/**
 * Downloads the MaxMind GeoLite2 City database (GEO-02). Needs a free MaxMind account:
 * MAXMIND_LICENSE_KEY (and MAXMIND_ACCOUNT_ID for the newer download URL), plus GEOIP_DB_PATH.
 * The file is written next to the old one and then renamed, so readers never see half a file.
 */
import { mkdir, rename, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';

import { env } from '@/config/env';
import { readTarGzEntry } from '@/lib/archive';
import { logger } from '@/lib/logger';

export async function downloadGeoipDatabase(): Promise<{ bytes: number } | null> {
  const key = env.MAXMIND_LICENSE_KEY;
  const path = env.GEOIP_DB_PATH;
  if (!key || !path) {
    logger.info('MAXMIND_LICENSE_KEY or GEOIP_DB_PATH not set: GeoLite2 download skipped');
    return null;
  }
  const account = env.MAXMIND_ACCOUNT_ID;
  const url = account
    ? 'https://download.maxmind.com/geoip/databases/GeoLite2-City/download?suffix=tar.gz'
    : `https://download.maxmind.com/app/geoip_download?edition_id=GeoLite2-City&suffix=tar.gz&license_key=${encodeURIComponent(key)}`;
  const res = await fetch(url, {
    headers: account
      ? { Authorization: `Basic ${Buffer.from(`${account}:${key}`).toString('base64')}` }
      : {},
    signal: AbortSignal.timeout(5 * 60_000),
  });
  // The URL may hold the key: never log it.
  if (!res.ok) throw new Error(`GeoLite2 download failed with HTTP ${res.status.toString()}`);
  const mmdb = readTarGzEntry(Buffer.from(await res.arrayBuffer()), (name) =>
    name.endsWith('GeoLite2-City.mmdb'),
  );
  if (!mmdb) throw new Error('GeoLite2-City.mmdb not found in the download');
  await mkdir(dirname(path), { recursive: true });
  const tmp = `${path}.download`;
  await writeFile(tmp, mmdb);
  await rename(tmp, path);
  logger.info({ bytes: mmdb.length, path }, 'GeoLite2 database updated');
  return { bytes: mmdb.length };
}
