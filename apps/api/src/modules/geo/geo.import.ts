/**
 * Location master data import from GeoNames (GEO-01, plan 06 A12). Licence: CC BY 4.0
 * ("Location data © GeoNames, geonames.org"). Runs again safely: every row is an upsert.
 *
 * Files (downloaded from download.geonames.org, or read from a folder):
 * - admin1CodesASCII.txt → states and regions of every country (India keeps INDIAN_STATES codes)
 * - cities15000.zip      → cities with 15,000+ people, whole world
 * - cities1000.zip       → Indian places with 1,000+ people
 * - IN.zip (postal)      → Indian pincodes, grouped into one centre point per pincode
 */
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';

import { INDIAN_STATES } from '@adspherio/shared';

import { readZipEntry } from '@/lib/archive';
import { logger } from '@/lib/logger';

import { GeoCityModel } from './geoCity.model';
import { GeoPincodeModel } from './geoPincode.model';
import { GeoStateModel } from './geoState.model';

export const GEONAMES_BASE = 'https://download.geonames.org/export';

/** GeoNames admin1 code of each Indian state or UT → our INDIAN_STATES code. */
export const GEONAMES_IN_ADMIN1: Readonly<Record<string, string>> = {
  '01': 'AN',
  '02': 'AP',
  '03': 'AS',
  '05': 'CH',
  '07': 'DL',
  '09': 'GJ',
  '10': 'HR',
  '11': 'HP',
  '12': 'JK',
  '13': 'KL',
  '14': 'LD',
  '16': 'MH',
  '17': 'MN',
  '18': 'ML',
  '19': 'KA',
  '20': 'NL',
  '21': 'OD',
  '22': 'PY',
  '23': 'PB',
  '24': 'RJ',
  '25': 'TN',
  '26': 'TR',
  '28': 'WB',
  '29': 'SK',
  '30': 'AR',
  '31': 'MZ',
  '33': 'GA',
  '34': 'BR',
  '35': 'MP',
  '36': 'UP',
  '37': 'CG',
  '38': 'JH',
  '39': 'UK',
  '40': 'TG',
  '41': 'LA',
  '52': 'DH',
};

const IN_STATE_CODES = new Set<string>(INDIAN_STATES.map((state) => state.code));

/** Feature codes that are not real places to target (sections, historical, abandoned, destroyed). */
const SKIPPED_FEATURES = new Set(['PPLX', 'PPLH', 'PPLQ', 'PPLW', 'PPLCH']);

export interface StateRow {
  countryCode: string;
  code: string;
  name: string;
}

export interface CityRow {
  code: string;
  countryCode: string;
  stateCode: string;
  name: string;
  nameLower: string;
  lat: number;
  lng: number;
  population: number;
}

export interface PincodeRow {
  pincode: string;
  stateCode: string;
  district: string | null;
  officeName: string;
  lat: number | null;
  lng: number | null;
  cityCode: string | null;
}

const lines = (text: string) => text.split('\n').filter((line) => line && !line.startsWith('#'));
const ascii = (text: string) => text.normalize('NFKD').replace(/[̀-ͯ]/g, '').toLowerCase().trim();

/** States of every country except India (India's come from INDIAN_STATES in migration 003). */
export function parseAdmin1(text: string): StateRow[] {
  const rows: StateRow[] = [];
  for (const line of lines(text)) {
    const [id = '', name = '', asciiName = ''] = line.split('\t');
    const [countryCode = '', code = ''] = id.split('.');
    if (countryCode === 'IN' || !/^[A-Z]{2}$/.test(countryCode) || !code) continue;
    const stateCode = code.toUpperCase();
    if (!/^[A-Z0-9]{1,10}$/.test(stateCode)) continue;
    rows.push({ countryCode, code: stateCode, name: (name || asciiName).slice(0, 100) });
  }
  return rows;
}

/** State code of a GeoNames admin1 value: our code for India, the admin1 code elsewhere. */
export function stateCodeFor(countryCode: string, admin1: string): string | null {
  if (countryCode === 'IN') return GEONAMES_IN_ADMIN1[admin1] ?? null;
  const code = admin1.toUpperCase();
  return /^[A-Z0-9]{1,10}$/.test(code) ? code : null;
}

/** Cities from a GeoNames `cities*.txt` file. `onlyCountry` keeps one country. */
export function parseCities(text: string, onlyCountry?: string): CityRow[] {
  const rows: CityRow[] = [];
  for (const line of lines(text)) {
    const f = line.split('\t');
    const [id, name, asciiName, , lat, lng, featureClass, featureCode, countryCode, , admin1] = f;
    const population = Number(f[14] ?? 0);
    if (
      !id ||
      !name ||
      !countryCode ||
      featureClass !== 'P' ||
      SKIPPED_FEATURES.has(featureCode ?? '')
    )
      continue;
    if (onlyCountry && countryCode !== onlyCountry) continue;
    const stateCode = stateCodeFor(countryCode, admin1 ?? '');
    if (!stateCode) continue;
    rows.push({
      code: `gn-${id}`,
      countryCode,
      stateCode,
      name: name.slice(0, 100),
      nameLower: ascii(asciiName || name).slice(0, 100),
      lat: Number(lat),
      lng: Number(lng),
      population: Number.isFinite(population) ? population : 0,
    });
  }
  return rows;
}

/** Grid of Indian cities by half-degree cell, for the nearest-city search. */
function cityGrid(cities: CityRow[]) {
  const grid = new Map<string, CityRow[]>();
  const cell = (lat: number, lng: number) =>
    `${Math.floor(lat * 2).toString()}:${Math.floor(lng * 2).toString()}`;
  for (const city of cities) {
    const key = cell(city.lat, city.lng);
    grid.set(key, [...(grid.get(key) ?? []), city]);
  }
  return { grid, cell };
}

/** Distance in km between two points (haversine). */
export function distanceKm(aLat: number, aLng: number, bLat: number, bLng: number): number {
  const rad = Math.PI / 180;
  const dLat = (bLat - aLat) * rad;
  const dLng = (bLng - aLng) * rad;
  const h =
    Math.sin(dLat / 2) ** 2 + Math.cos(aLat * rad) * Math.cos(bLat * rad) * Math.sin(dLng / 2) ** 2;
  return 2 * 6371 * Math.asin(Math.sqrt(h));
}

/**
 * Pincodes from the GeoNames India postal file. Each pincode has many post offices: the centre is
 * their average, the name the first office, and the city the nearest one within 25 km (cities
 * with 15,000+ people are preferred, so a pincode inside Pune maps to Pune, not a suburb).
 */
export function parsePincodes(text: string, cities: CityRow[]): PincodeRow[] {
  const groups = new Map<
    string,
    { offices: string[]; state: string; district: string; lats: number[]; lngs: number[] }
  >();
  for (const line of lines(text)) {
    // country, postal code, place, state name, state code, district, district code, …, lat, lng
    const [country, pincode, place, , admin1, district, , , , lat, lng] = line.split('\t');
    if (country !== 'IN' || !pincode || !/^[1-9]\d{5}$/.test(pincode)) continue;
    const state = GEONAMES_IN_ADMIN1[admin1 ?? ''];
    if (!state) continue;
    const group = groups.get(pincode) ?? {
      offices: [],
      state,
      district: district ?? '',
      lats: [],
      lngs: [],
    };
    if (place) group.offices.push(place);
    const latNum = Number(lat);
    const lngNum = Number(lng);
    // Some rows have swapped or missing points: keep only points inside India's bounding box.
    if (lat && lng && latNum >= 6 && latNum <= 38 && lngNum >= 68 && lngNum <= 98) {
      group.lats.push(latNum);
      group.lngs.push(lngNum);
    }
    groups.set(pincode, group);
  }

  const big = cities.filter((city) => city.countryCode === 'IN' && city.population >= 15_000);
  const { grid, cell } = cityGrid(big);
  const nearest = (lat: number, lng: number): string | null => {
    let best: { code: string; km: number } | null = null;
    const [baseLat, baseLng] = [Math.floor(lat * 2), Math.floor(lng * 2)];
    for (let dLat = -1; dLat <= 1; dLat++)
      for (let dLng = -1; dLng <= 1; dLng++)
        for (const city of grid.get(
          `${(baseLat + dLat).toString()}:${(baseLng + dLng).toString()}`,
        ) ?? []) {
          const km = distanceKm(lat, lng, city.lat, city.lng);
          if (km <= 25 && (!best || km < best.km)) best = { code: city.code, km };
        }
    void cell;
    return best?.code ?? null;
  };

  return [...groups.entries()].map(([pincode, group]) => {
    const lat = group.lats.length
      ? group.lats.reduce((a, b) => a + b, 0) / group.lats.length
      : null;
    const lng = group.lngs.length
      ? group.lngs.reduce((a, b) => a + b, 0) / group.lngs.length
      : null;
    return {
      pincode,
      stateCode: group.state,
      district: group.district ? group.district.slice(0, 100) : null,
      officeName: (group.offices[0] ?? pincode).slice(0, 150),
      lat: lat === null ? null : Number(lat.toFixed(5)),
      lng: lng === null ? null : Number(lng.toFixed(5)),
      cityCode: lat !== null && lng !== null ? nearest(lat, lng) : null,
    };
  });
}

// ---------------------------------------------------------------------------------------------
// Writing
// ---------------------------------------------------------------------------------------------

async function inBatches<T>(rows: T[], write: (batch: T[]) => Promise<unknown>, size = 1_000) {
  for (let i = 0; i < rows.length; i += size) await write(rows.slice(i, i + size));
}

export async function saveStates(rows: StateRow[]): Promise<number> {
  await inBatches(rows, (batch) =>
    GeoStateModel.bulkWrite(
      batch.map((row) => ({
        updateOne: {
          filter: { countryCode: row.countryCode, code: row.code },
          update: {
            $set: { name: row.name, nameLower: ascii(row.name) },
            $setOnInsert: { type: 'region', active: true },
          },
          upsert: true,
        },
      })),
    ),
  );
  return rows.length;
}

export async function saveCities(rows: CityRow[]): Promise<number> {
  const valid = rows.filter((row) => row.countryCode !== 'IN' || IN_STATE_CODES.has(row.stateCode));
  await inBatches(valid, (batch) =>
    GeoCityModel.bulkWrite(
      batch.map((row) => ({
        updateOne: {
          filter: { code: row.code },
          update: {
            $set: {
              countryCode: row.countryCode,
              stateCode: row.stateCode,
              name: row.name,
              nameLower: row.nameLower,
              location: { type: 'Point', coordinates: [row.lng, row.lat] },
              population: row.population,
            },
            $setOnInsert: { active: true },
          },
          upsert: true,
        },
      })),
    ),
  );
  return valid.length;
}

export async function savePincodes(rows: PincodeRow[]): Promise<number> {
  await inBatches(rows, (batch) =>
    GeoPincodeModel.bulkWrite(
      batch.map((row) => ({
        updateOne: {
          filter: { pincode: row.pincode },
          update: {
            $set: {
              stateCode: row.stateCode,
              officeName: row.officeName,
              ...(row.district ? { district: row.district } : {}),
              ...(row.cityCode ? { cityCode: row.cityCode } : {}),
              ...(row.lat !== null && row.lng !== null
                ? { location: { type: 'Point', coordinates: [row.lng, row.lat] } }
                : {}),
            },
            $setOnInsert: { active: true },
          },
          upsert: true,
        },
      })),
    ),
  );
  return rows.length;
}

// ---------------------------------------------------------------------------------------------
// Files
// ---------------------------------------------------------------------------------------------

export const GEONAMES_FILES = {
  admin1: { url: `${GEONAMES_BASE}/dump/admin1CodesASCII.txt`, file: 'admin1CodesASCII.txt' },
  cities15000: { url: `${GEONAMES_BASE}/dump/cities15000.zip`, file: 'cities15000.zip' },
  cities1000: { url: `${GEONAMES_BASE}/dump/cities1000.zip`, file: 'cities1000.zip' },
  postalIN: { url: `${GEONAMES_BASE}/zip/IN.zip`, file: 'postal-IN.zip' },
} as const;

export type FileSource = (name: keyof typeof GEONAMES_FILES) => Promise<Buffer>;

/** Reads files from a folder (names as in GEONAMES_FILES). */
export const folderSource =
  (dir: string): FileSource =>
  (name) =>
    readFile(join(dir, GEONAMES_FILES[name].file));

/** Downloads files from GeoNames (https). */
export const downloadSource: FileSource = async (name) => {
  const res = await fetch(GEONAMES_FILES[name].url, {
    headers: { 'User-Agent': 'AdspherioGeoImport/1.0' },
    signal: AbortSignal.timeout(5 * 60_000),
  });
  if (!res.ok) throw new Error(`${GEONAMES_FILES[name].url} answered ${res.status.toString()}`);
  return Buffer.from(await res.arrayBuffer());
};

const zipText = (zip: Buffer, suffix: string) => {
  const entry = readZipEntry(zip, (name) => name.endsWith(suffix));
  if (!entry) throw new Error(`${suffix} not found in the archive`);
  return entry.toString('utf8');
};

export async function importGeoData(source: FileSource) {
  const started = Date.now();
  const states = parseAdmin1((await source('admin1')).toString('utf8'));
  const savedStates = await saveStates(states);
  logger.info({ states: savedStates }, 'geo import: states');

  const world = parseCities(zipText(await source('cities15000'), 'cities15000.txt'));
  const india = parseCities(zipText(await source('cities1000'), 'cities1000.txt'), 'IN');
  const byCode = new Map([...world, ...india].map((city) => [city.code, city]));
  const cities = [...byCode.values()];
  const savedCities = await saveCities(cities);
  logger.info({ cities: savedCities }, 'geo import: cities');

  const pincodes = parsePincodes(zipText(await source('postalIN'), 'IN.txt'), cities);
  const savedPincodes = await savePincodes(pincodes);
  logger.info({ pincodes: savedPincodes }, 'geo import: pincodes');
  return {
    states: savedStates,
    cities: savedCities,
    pincodes: savedPincodes,
    seconds: Math.round((Date.now() - started) / 1000),
  };
}
