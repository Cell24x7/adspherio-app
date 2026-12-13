/**
 * The nearest pincode to a rounded device location (plan 15 R9). The centres of `geoPincodes` are
 * kept in memory in a 0.1° grid (about 11 km), loaded on first use and refreshed once a day in
 * the background, so the ad server never queries MongoDB per request. A point gets the pincode
 * whose centre is nearest within 10 km, or nothing.
 */
import { APP_RULES } from '@adspherio/shared';

import { trusted } from 'mongoose';

import { logger } from '@/lib/logger';

import { distanceKm } from './geo.import';
import { GeoPincodeModel } from './geoPincode.model';

export interface PincodePlace {
  pincode: string;
  stateCode: string;
  cityCode: string | null;
  lat: number;
  lng: number;
}

const CELL = 0.1;
const REFRESH_MS = 24 * 60 * 60_000;

interface Index {
  loadedAt: number;
  cells: Map<string, PincodePlace[]>;
  byPincode: Map<string, PincodePlace>;
}

let index: Index | null = null;
let loading: Promise<Index> | null = null;

const cellKey = (latCell: number, lngCell: number) => `${String(latCell)}:${String(lngCell)}`;
const cellOf = (value: number) => Math.floor(value / CELL);

async function load(): Promise<Index> {
  const cells = new Map<string, PincodePlace[]>();
  const byPincode = new Map<string, PincodePlace>();
  const cursor = GeoPincodeModel.find({
    active: true,
    'location.coordinates.1': trusted({ $exists: true }),
  })
    .select('pincode stateCode cityCode location')
    .lean()
    .cursor();
  for await (const row of cursor) {
    const [lng, lat] = row.location?.coordinates ?? [];
    if (typeof lat !== 'number' || typeof lng !== 'number') continue;
    const place: PincodePlace = {
      pincode: row.pincode,
      stateCode: row.stateCode,
      cityCode: row.cityCode ?? null,
      lat,
      lng,
    };
    const key = cellKey(cellOf(lat), cellOf(lng));
    const list = cells.get(key) ?? [];
    list.push(place);
    cells.set(key, list);
    byPincode.set(place.pincode, place);
  }
  return { loadedAt: Date.now(), cells, byPincode };
}

async function getIndex(): Promise<Index> {
  if (index && Date.now() - index.loadedAt < REFRESH_MS) return index;
  loading ??= load()
    .then((next) => {
      index = next;
      return next;
    })
    .finally(() => {
      loading = null;
    });
  // A stale index is used while the new one loads.
  if (index) {
    loading.catch((error: unknown) => logger.error({ err: error }, 'pincode index failed'));
    return index;
  }
  return loading;
}

/** The pincode whose centre is nearest to the point, within `maxKm` (10 km), or null. */
export async function nearestPincode(
  lat: number,
  lng: number,
  maxKm: number = APP_RULES.nearestPincodeMaxKm,
): Promise<PincodePlace | null> {
  const { cells } = await getIndex();
  const latCell = cellOf(lat);
  const lngCell = cellOf(lng);
  // 0.1° of latitude is about 11 km; of longitude, less. Two cells each way cover 10 km in India.
  const reach = 2;
  let best: PincodePlace | null = null;
  let bestKm = Infinity;
  for (let dLat = -reach; dLat <= reach; dLat++)
    for (let dLng = -reach; dLng <= reach; dLng++)
      for (const place of cells.get(cellKey(latCell + dLat, lngCell + dLng)) ?? []) {
        const km = distanceKm(lat, lng, place.lat, place.lng);
        if (km < bestKm) {
          best = place;
          bestKm = km;
        }
      }
  return best && bestKm <= maxKm ? best : null;
}

/** A pincode's state and city from the index (events from device locations, R9). */
export async function pincodePlace(pincode: string): Promise<PincodePlace | null> {
  return (await getIndex()).byPincode.get(pincode) ?? null;
}

/** Tests: forget the index, so the next call loads it again. */
export function resetPincodeIndexForTests(): void {
  index = null;
  loading = null;
}
