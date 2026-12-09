/**
 * Location search for the targeting screen (GEO-01, plan 06 A13). Results carry the rule code
 * and label that campaigns store (see `geoRuleSchema`).
 */
import { trusted } from 'mongoose';

import { GeoCityModel } from './geoCity.model';
import { GeoCountryModel } from './geoCountry.model';
import { GeoPincodeModel } from './geoPincode.model';
import { GeoStateModel } from './geoState.model';

export interface GeoOption {
  level: 'country' | 'state' | 'city' | 'pincode';
  code: string;
  label: string;
  /** Extra line in the list, for example the state of a city. */
  detail: string | null;
  lat: number | null;
  lng: number | null;
}

const LIMIT = 20;
const escapeRegex = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const prefix = (q: string) =>
  trusted({
    $regex: new RegExp(
      `^${escapeRegex(q.normalize('NFKD').replace(/[̀-ͯ]/g, '').toLowerCase().trim())}`,
    ),
  });
const point = (location: { coordinates: number[] } | null | undefined) => ({
  lat: location?.coordinates[1] ?? null,
  lng: location?.coordinates[0] ?? null,
});

async function stateNames(keys: { countryCode: string; stateCode: string }[]) {
  if (keys.length === 0) return new Map<string, string>();
  const rows = await GeoStateModel.find({
    $or: keys.map((key) => ({ countryCode: key.countryCode, code: key.stateCode })),
  })
    .select('countryCode code name')
    .lean();
  return new Map(rows.map((row) => [`${row.countryCode}-${row.code}`, row.name]));
}

export async function searchCountries(q: string | undefined): Promise<GeoOption[]> {
  const query = q
    ? { active: true, $or: [{ nameLower: prefix(q) }, { code: q.trim().toUpperCase() }] }
    : { active: true };
  const rows = await GeoCountryModel.find(query)
    .sort({ nameLower: 1 })
    .limit(q ? LIMIT : 300)
    .lean();
  // India first: most campaigns target it.
  rows.sort((a, b) => Number(b.code === 'IN') - Number(a.code === 'IN'));
  return rows.map((row) => ({
    level: 'country',
    code: row.code,
    label: row.name,
    detail: null,
    lat: null,
    lng: null,
  }));
}

export async function searchStates(country: string, q: string | undefined): Promise<GeoOption[]> {
  const rows = await GeoStateModel.find({
    countryCode: country,
    active: true,
    ...(q ? { nameLower: prefix(q) } : {}),
  })
    .sort({ nameLower: 1 })
    .limit(q ? LIMIT : 100)
    .lean();
  const countryName =
    (await GeoCountryModel.findOne({ code: country }).select('name').lean())?.name ?? country;
  return rows.map((row) => ({
    level: 'state',
    code: `${row.countryCode}-${row.code}`,
    label: row.name,
    detail: countryName,
    lat: null,
    lng: null,
  }));
}

export async function searchCities(input: {
  q: string;
  country?: string | undefined;
  state?: string | undefined;
}): Promise<GeoOption[]> {
  const rows = await GeoCityModel.find({
    active: true,
    nameLower: prefix(input.q),
    ...(input.country ? { countryCode: input.country } : {}),
    ...(input.state ? { stateCode: input.state } : {}),
  })
    .sort({ population: -1 })
    .limit(LIMIT)
    .lean();
  const states = await stateNames(
    rows.map((row) => ({ countryCode: row.countryCode, stateCode: row.stateCode })),
  );
  return rows.map((row) => {
    const stateName = states.get(`${row.countryCode}-${row.stateCode}`);
    return {
      level: 'city',
      code: row.code,
      label: stateName ? `${row.name}, ${stateName}` : row.name,
      detail:
        row.countryCode === 'IN'
          ? (stateName ?? null)
          : `${stateName ?? ''} ${row.countryCode}`.trim(),
      ...point(row.location),
    };
  });
}

function pincodeOption(
  row: {
    pincode: string;
    officeName?: string | null;
    district?: string | null;
    stateCode: string;
    location?: { coordinates: number[] } | null;
  },
  states: Map<string, string>,
): GeoOption {
  const where = [row.district, states.get(`IN-${row.stateCode}`)].filter(Boolean).join(', ');
  return {
    level: 'pincode',
    code: row.pincode,
    label: `${row.pincode}${row.district ? ` (${row.district})` : ''}`,
    detail: [row.officeName, where].filter(Boolean).join(' · ') || null,
    ...point(row.location),
  };
}

export async function searchPincodes(q: string): Promise<GeoOption[]> {
  const digits = q.replace(/\D/g, '').slice(0, 6);
  if (digits.length < 2) return [];
  const rows = await GeoPincodeModel.find({ active: true, pincode: prefix(digits) })
    .sort({ pincode: 1 })
    .limit(LIMIT)
    .lean();
  const states = await stateNames(
    rows.map((row) => ({ countryCode: 'IN', stateCode: row.stateCode })),
  );
  return rows.map((row) => pincodeOption(row, states));
}

/** Splits a pasted list of pincodes into known and unknown ones (GEO-03). */
export async function checkPincodes(
  pincodes: string[],
): Promise<{ valid: GeoOption[]; invalid: string[] }> {
  const unique = [...new Set(pincodes)];
  const rows = await GeoPincodeModel.find({
    active: true,
    pincode: trusted({ $in: unique }),
  }).lean();
  const states = await stateNames(
    [...new Set(rows.map((row) => row.stateCode))].map((stateCode) => ({
      countryCode: 'IN',
      stateCode,
    })),
  );
  const byCode = new Map(rows.map((row) => [row.pincode, row]));
  const valid: GeoOption[] = [];
  const invalid: string[] = [];
  for (const pincode of unique) {
    const row = byCode.get(pincode);
    if (row) valid.push(pincodeOption(row, states));
    else invalid.push(pincode);
  }
  return { valid, invalid };
}
