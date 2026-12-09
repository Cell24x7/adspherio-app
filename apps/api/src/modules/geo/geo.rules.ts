/**
 * Location rules of a campaign (GEO-03, plan 06 A15): every place must exist in the master data,
 * and an exclude rule may not cover an include rule (country > state > city > pincode).
 * Radius rules are not checked for overlap.
 */
import { GeoLevel, geoRuleKey, type FieldError, type GeoRule } from '@adspherio/shared';
import { trusted } from 'mongoose';

import { badRequest } from '@/lib/errors';

import { GeoCityModel } from './geoCity.model';
import { GeoCountryModel } from './geoCountry.model';
import { GeoPincodeModel } from './geoPincode.model';
import { GeoStateModel } from './geoState.model';

/** Where a place sits in the hierarchy, for the overlap check. */
interface Place {
  country: string;
  state?: string;
  city?: string;
}

type Located = GeoRule & { place?: Place };

const splitState = (code: string) => {
  const [country, ...rest] = code.split('-');
  return { country: country!, state: rest.join('-') };
};

async function locate(rules: GeoRule[]): Promise<{ located: Located[]; unknown: GeoRule[] }> {
  const codes = (level: GeoLevel) =>
    rules.flatMap((rule) => (rule.level === level && 'code' in rule ? [rule.code] : []));
  const countryCodes = codes(GeoLevel.Country);
  const stateCodes = codes(GeoLevel.State).map(splitState);
  const cityCodes = codes(GeoLevel.City);
  const pincodes = codes(GeoLevel.Pincode);

  const [countries, states, cities, pins] = await Promise.all([
    countryCodes.length
      ? GeoCountryModel.find({ code: trusted({ $in: countryCodes }), active: true })
          .select('code')
          .lean()
      : [],
    stateCodes.length
      ? GeoStateModel.find({
          $or: stateCodes.map(({ country, state }) => ({ countryCode: country, code: state })),
          active: true,
        })
          .select('countryCode code')
          .lean()
      : [],
    cityCodes.length
      ? GeoCityModel.find({ code: trusted({ $in: cityCodes }), active: true })
          .select('code countryCode stateCode')
          .lean()
      : [],
    pincodes.length
      ? GeoPincodeModel.find({ pincode: trusted({ $in: pincodes }), active: true })
          .select('pincode stateCode cityCode')
          .lean()
      : [],
  ]);

  const countrySet = new Set(countries.map((row) => row.code));
  const stateSet = new Set(states.map((row) => `${row.countryCode}-${row.code}`));
  const cityByCode = new Map(cities.map((row) => [row.code, row]));
  const pinByCode = new Map(pins.map((row) => [row.pincode, row]));

  const located: Located[] = [];
  const unknown: GeoRule[] = [];
  for (const rule of rules) {
    switch (rule.level) {
      case GeoLevel.Country:
        if (countrySet.has(rule.code)) located.push({ ...rule, place: { country: rule.code } });
        else unknown.push(rule);
        break;
      case GeoLevel.State: {
        if (!stateSet.has(rule.code)) {
          unknown.push(rule);
          break;
        }
        const { country, state } = splitState(rule.code);
        located.push({ ...rule, place: { country, state } });
        break;
      }
      case GeoLevel.City: {
        const city = cityByCode.get(rule.code);
        if (!city) unknown.push(rule);
        else
          located.push({
            ...rule,
            place: { country: city.countryCode, state: city.stateCode, city: city.code },
          });
        break;
      }
      case GeoLevel.Pincode: {
        const pin = pinByCode.get(rule.code);
        if (!pin) unknown.push(rule);
        else
          located.push({
            ...rule,
            place: {
              country: 'IN',
              state: pin.stateCode,
              ...(pin.cityCode ? { city: pin.cityCode } : {}),
            },
          });
        break;
      }
      case GeoLevel.Radius:
        located.push(rule);
        break;
    }
  }
  return { located, unknown };
}

/** True when excluding `exclude` removes all of `include`. */
export function covers(exclude: Located, include: Located): boolean {
  if (geoRuleKey(exclude) === geoRuleKey(include)) return true;
  if (!exclude.place || !include.place || exclude.level === GeoLevel.Radius) return false;
  const ex = exclude.place;
  const inc = include.place;
  switch (exclude.level) {
    case GeoLevel.Country:
      return include.level !== GeoLevel.Country && inc.country === ex.country;
    case GeoLevel.State:
      return (
        (include.level === GeoLevel.City || include.level === GeoLevel.Pincode) &&
        inc.country === ex.country &&
        inc.state === ex.state
      );
    case GeoLevel.City:
      return include.level === GeoLevel.Pincode && inc.city === ex.city;
    default:
      return false;
  }
}

/**
 * Checks a campaign's include and exclude lists. Throws 400 with field errors such as
 * `targeting.geoExclude.0`.
 */
export async function assertValidGeoRules(include: GeoRule[], exclude: GeoRule[]): Promise<void> {
  const { located, unknown } = await locate([...include, ...exclude]);
  const errors: FieldError[] = [];
  for (const rule of unknown) {
    const inInclude = include.indexOf(rule);
    const path =
      inInclude >= 0
        ? `targeting.geoInclude.${inInclude.toString()}`
        : `targeting.geoExclude.${exclude.indexOf(rule).toString()}`;
    errors.push({ path, message: `${rule.label} is not a known place` });
  }
  if (errors.length > 0) throw badRequest('Some places are not known', errors);

  const includes = located.slice(0, include.length);
  const excludes = located.slice(include.length);
  excludes.forEach((ex, exIndex) => {
    for (const inc of includes) {
      if (covers(ex, inc)) {
        errors.push({
          path: `targeting.geoExclude.${exIndex.toString()}`,
          message: `Excluding ${ex.label} removes ${inc.label}, which you included`,
        });
        break;
      }
    }
  });
  if (errors.length > 0) throw badRequest('Excluded places cancel included places', errors);
}
