/**
 * IP address → location with MaxMind GeoLite2 City (GEO-02, plan 06 A14).
 * "This product includes GeoLite2 data created by MaxMind, available from https://www.maxmind.com".
 *
 * Without a database file every lookup returns an empty location, which the ad server treats as
 * "unknown" (it only matches campaigns without location rules).
 */
import { existsSync } from 'node:fs';

import maxmind, { type CityResponse } from 'maxmind';

import { env } from '@/config/env';
import { logger } from '@/lib/logger';
import { GeoCityModel } from '@/modules/geo/geoCity.model';

export interface IpLocation {
  countryCode: string | null;
  /** Our state code (INDIAN_STATES for India). Only set for India. */
  stateCode: string | null;
  /** Our city code (`gn-<id>`), matched by name. */
  cityCode: string | null;
  pincode: string | null;
  lat: number | null;
  lng: number | null;
  /** How far off the point may be, in km. */
  accuracyKm: number | null;
}

export const UNKNOWN_LOCATION: IpLocation = {
  countryCode: null,
  stateCode: null,
  cityCode: null,
  pincode: null,
  lat: null,
  lng: null,
  accuracyKm: null,
};

/** MaxMind uses ISO 3166-2 codes; a few Indian ones differ from ours (older and newer forms). */
const IN_ISO_TO_OURS: Readonly<Record<string, string>> = {
  UT: 'UK',
  UL: 'UK',
  CT: 'CG',
  OR: 'OD',
  TS: 'TG',
  DN: 'DH',
  DD: 'DH',
};

export interface CityReader {
  get: (ip: string) => CityResponse | null;
}

let reader: CityReader | null = null;
let opened = false;

/** Opens the database once (and reloads it when the file is replaced). Safe to call often. */
export async function initGeoip(): Promise<void> {
  if (opened) return;
  opened = true;
  const path = env.GEOIP_DB_PATH;
  if (!path || !existsSync(path)) {
    logger.warn({ path: path ?? null }, 'GeoLite2 database not found: IP locations are unknown');
    return;
  }
  reader = await maxmind.open<CityResponse>(path, {
    watchForUpdates: true,
    watchForUpdatesNonPersistent: true,
    cache: { max: 50_000 },
  });
  logger.info({ path }, 'GeoLite2 database loaded');
}

/** Tests: use a fake reader (or `null` for none). */
export function setGeoipReaderForTests(fake: CityReader | null): void {
  reader = fake;
  opened = true;
  cityIndex = null;
}

// City names → our codes, loaded once a day.
let cityIndex: { byState: Map<string, string>; byCountry: Map<string, string>; at: number } | null =
  null;
const DAY_MS = 86_400_000;
const norm = (text: string) => text.normalize('NFKD').replace(/[̀-ͯ]/g, '').toLowerCase().trim();

async function cities() {
  if (cityIndex && Date.now() - cityIndex.at < DAY_MS) return cityIndex;
  const rows = await GeoCityModel.find({ active: true })
    .select('code countryCode stateCode nameLower population')
    .sort({ population: 1 })
    .lean();
  const byState = new Map<string, string>();
  const byCountry = new Map<string, string>();
  // Sorted by population ascending, so the biggest city with a name wins.
  for (const row of rows) {
    byState.set(`${row.countryCode}|${row.stateCode}|${row.nameLower}`, row.code);
    byCountry.set(`${row.countryCode}|${row.nameLower}`, row.code);
  }
  cityIndex = { byState, byCountry, at: Date.now() };
  return cityIndex;
}

/** Maps a MaxMind record to our master data codes. */
export async function toIpLocation(record: CityResponse | null): Promise<IpLocation> {
  if (!record?.country?.iso_code) return UNKNOWN_LOCATION;
  const countryCode = record.country.iso_code;
  const iso = record.subdivisions?.[0]?.iso_code?.toUpperCase();
  const stateCode = countryCode === 'IN' && iso ? (IN_ISO_TO_OURS[iso] ?? iso) : null;
  const cityName = record.city?.names.en;
  let cityCode: string | null = null;
  if (cityName) {
    const index = await cities();
    const name = norm(cityName);
    cityCode =
      (stateCode ? index.byState.get(`${countryCode}|${stateCode}|${name}`) : undefined) ??
      index.byCountry.get(`${countryCode}|${name}`) ??
      null;
  }
  return {
    countryCode,
    stateCode,
    cityCode,
    pincode: record.postal?.code ?? null,
    lat: record.location?.latitude ?? null,
    lng: record.location?.longitude ?? null,
    accuracyKm: record.location?.accuracy_radius ?? null,
  };
}

/** Location of an IPv4 or IPv6 address. Never throws. */
export async function lookupIp(ip: string): Promise<IpLocation> {
  await initGeoip();
  if (!reader || !maxmind.validate(ip)) return UNKNOWN_LOCATION;
  try {
    return await toIpLocation(reader.get(ip));
  } catch (error) {
    logger.warn({ err: error }, 'IP lookup failed');
    return UNKNOWN_LOCATION;
  }
}
