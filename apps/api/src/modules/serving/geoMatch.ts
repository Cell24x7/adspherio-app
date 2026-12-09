/**
 * Location matching for the ad server (GEO-04, plan 07 G4). Rules are compiled once per serving
 * snapshot; the check itself does no I/O.
 */
import { distanceKm } from '@/modules/geo/geo.import';

export interface VisitorLocation {
  countryCode: string | null;
  stateCode: string | null;
  cityCode: string | null;
  pincode: string | null;
  lat: number | null;
  lng: number | null;
}

interface StoredRule {
  level: string;
  code?: string | null;
  center?: { coordinates: number[] } | null;
  radiusKm?: number | null;
}

export interface CompiledGeo {
  /** Empty = everywhere. */
  include: CompiledRule[];
  exclude: CompiledRule[];
}

type CompiledRule =
  | { level: 'country'; code: string }
  | { level: 'state'; country: string; state: string }
  | { level: 'city'; code: string }
  | { level: 'pincode'; code: string }
  | { level: 'radius'; lat: number; lng: number; km: number };

/** Pincode → city code, so a city rule matches a visitor known only by pincode. */
export type PincodeCities = ReadonlyMap<string, string>;

function compileRule(rule: StoredRule): CompiledRule | null {
  switch (rule.level) {
    case 'country':
      return rule.code ? { level: 'country', code: rule.code } : null;
    case 'state': {
      const [country, ...rest] = (rule.code ?? '').split('-');
      return country && rest.length ? { level: 'state', country, state: rest.join('-') } : null;
    }
    case 'city':
      return rule.code ? { level: 'city', code: rule.code } : null;
    case 'pincode':
      return rule.code ? { level: 'pincode', code: rule.code } : null;
    case 'radius': {
      const [lng, lat] = rule.center?.coordinates ?? [];
      return lat !== undefined && lng !== undefined && rule.radiusKm
        ? { level: 'radius', lat, lng, km: rule.radiusKm }
        : null;
    }
    default:
      return null;
  }
}

export function compileGeo(include: StoredRule[], exclude: StoredRule[]): CompiledGeo {
  const compile = (rules: StoredRule[]) =>
    rules.map(compileRule).filter((rule): rule is CompiledRule => rule !== null);
  return { include: compile(include), exclude: compile(exclude) };
}

function ruleMatches(
  rule: CompiledRule,
  v: VisitorLocation,
  pincodeCities: PincodeCities,
): boolean {
  switch (rule.level) {
    case 'country':
      return v.countryCode === rule.code;
    case 'state':
      return v.countryCode === rule.country && v.stateCode === rule.state;
    case 'city':
      return (
        v.cityCode === rule.code ||
        (v.pincode !== null && pincodeCities.get(v.pincode) === rule.code)
      );
    case 'pincode':
      return v.pincode === rule.code;
    case 'radius':
      return (
        v.lat !== null && v.lng !== null && distanceKm(rule.lat, rule.lng, v.lat, v.lng) <= rule.km
      );
  }
}

/**
 * True when the visitor may see the campaign. Exclude rules win. An unknown location matches only
 * campaigns without include rules (an exclude rule cannot exclude what is unknown).
 */
export function matchesGeo(
  geo: CompiledGeo,
  visitor: VisitorLocation,
  pincodeCities: PincodeCities = new Map(),
): boolean {
  if (geo.exclude.some((rule) => ruleMatches(rule, visitor, pincodeCities))) return false;
  if (geo.include.length === 0) return true;
  return geo.include.some((rule) => ruleMatches(rule, visitor, pincodeCities));
}
