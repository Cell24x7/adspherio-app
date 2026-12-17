/**
 * Pure mapping from Adspherio campaigns to Meta and Google (M15, plan 17 S6, S8). No I/O: the
 * live adapters (Batch 2) and the fake provider both use these, and they are unit-tested.
 *
 * Location keys differ per channel (Meta region and city keys, Google geo target constants), so
 * the caller passes a `TargetResolver`. The default one passes our own codes through, which is
 * what the fake provider stores; Batch 2 adds resolvers backed by the channels' look-up tables.
 * Anything a channel cannot express is listed in `unmapped` (shown to admins, never silently
 * widened without a note).
 */
import {
  CampaignStatus,
  GeoLevel,
  MetaPlacement,
  type AudienceGender,
  type GeoRule,
  type MetaPlacement as MetaPlacementValue,
  type SocialChannel,
} from '@adspherio/shared';

// ---------------------------------------------------------------------------------------------
// Inputs
// ---------------------------------------------------------------------------------------------

export interface TargetingInput {
  geoInclude: GeoRule[];
  geoExclude: GeoRule[];
  devices: string[];
  os: string[];
  languages: string[];
  dayParts: { days: number[]; startMinute: number; endMinute: number }[];
  frequencyCap: { count: number; periodHours: number } | null;
  interests: string[];
}

/** A location rule with a code (everything but radius). */
export type CodedGeoRule = Exclude<GeoRule, { level: 'radius' }>;
type CodedRule = CodedGeoRule;

/** Channel keys for our location codes and languages; null = the channel has no such place. */
export interface TargetResolver {
  location(rule: CodedRule): string | null;
  language(code: string): string | null;
}

/** Our own codes, unchanged (pincodes as Meta writes zips: `IN:411001`). Used by the fake. */
export const PASS_THROUGH_RESOLVER: TargetResolver = {
  location: (rule) => (rule.level === GeoLevel.Pincode ? `IN:${rule.code}` : rule.code),
  language: (code) => code,
};

/** The key a resolved table is indexed by: `level:code`. */
export const geoRuleLookupKey = (rule: Pick<CodedRule, 'level' | 'code'>) =>
  `${rule.level}:${rule.code}`;

/** A resolver over tables the live adapters filled from the channel's look-ups (Batch 2). */
export function tableResolver(
  locations: ReadonlyMap<string, string | null>,
  languages: ReadonlyMap<string, string | null>,
): TargetResolver {
  return {
    location: (rule) => locations.get(geoRuleLookupKey(rule)) ?? null,
    language: (code) => languages.get(code) ?? null,
  };
}

/** Every coded location rule of the targeting (included and excluded), each once. */
export function codedRulesOf(targeting: Pick<TargetingInput, 'geoInclude' | 'geoExclude'>) {
  const seen = new Map<string, CodedRule>();
  for (const rule of [...targeting.geoInclude, ...targeting.geoExclude])
    if (rule.level !== GeoLevel.Radius) seen.set(geoRuleLookupKey(rule), rule);
  // The default (no rule = all of India) needs the country too.
  const india: CodedRule = { level: GeoLevel.Country, code: 'IN', label: 'India' };
  seen.set(geoRuleLookupKey(india), seen.get(geoRuleLookupKey(india)) ?? india);
  return [...seen.values()];
}

// ---------------------------------------------------------------------------------------------
// Meta
// ---------------------------------------------------------------------------------------------

export interface MetaGeoLocations {
  countries?: string[];
  regions?: { key: string }[];
  cities?: { key: string }[];
  zips?: { key: string }[];
  custom_locations?: {
    latitude: number;
    longitude: number;
    radius: number;
    distance_unit: 'kilometer';
  }[];
}

/** The ad set `targeting` of the Marketing API. */
export interface MetaTargetingSpec {
  geo_locations: MetaGeoLocations;
  excluded_geo_locations?: MetaGeoLocations;
  age_min: number;
  age_max: number;
  /** 1 = men, 2 = women; left out = everyone. */
  genders?: number[];
  publisher_platforms: ('instagram' | 'facebook')[];
  instagram_positions?: ('stream' | 'story' | 'reels')[];
  facebook_positions?: 'feed'[];
  device_platforms?: ('mobile' | 'desktop')[];
  user_os?: ('Android' | 'iOS')[];
  locales?: string[];
}

export interface MetaAudience {
  placements: MetaPlacementValue[];
  ageMin: number;
  ageMax: number;
  genders: AudienceGender[];
}

const META_POSITIONS: Record<
  MetaPlacementValue,
  { platform: 'instagram' | 'facebook'; position: string }
> = {
  [MetaPlacement.InstagramFeed]: { platform: 'instagram', position: 'stream' },
  [MetaPlacement.InstagramStories]: { platform: 'instagram', position: 'story' },
  [MetaPlacement.InstagramReels]: { platform: 'instagram', position: 'reels' },
  [MetaPlacement.FacebookFeed]: { platform: 'facebook', position: 'feed' },
};

const GENDER_CODE: Record<AudienceGender, number> = { male: 1, female: 2 };

const uniq = <T>(list: T[]) => [...new Set(list)];

function metaGeo(
  rules: GeoRule[],
  resolver: TargetResolver,
  unmapped: string[],
  places: string[],
): MetaGeoLocations {
  const geo: MetaGeoLocations = {};
  for (const rule of rules) {
    if (rule.level === GeoLevel.Radius) {
      (geo.custom_locations ??= []).push({
        latitude: rule.center.lat,
        longitude: rule.center.lng,
        radius: rule.radiusKm,
        distance_unit: 'kilometer',
      });
      continue;
    }
    const key = resolver.location(rule);
    if (!key) {
      unmapped.push(`location:${rule.label}`);
      places.push(rule.label);
      continue;
    }
    if (rule.level === GeoLevel.Country) (geo.countries ??= []).push(key);
    else if (rule.level === GeoLevel.State) (geo.regions ??= []).push({ key });
    else if (rule.level === GeoLevel.City) (geo.cities ??= []).push({ key });
    else (geo.zips ??= []).push({ key });
  }
  return geo;
}

const isEmptyGeo = (geo: MetaGeoLocations) => Object.keys(geo).length === 0;

/** Adspherio targeting + the Meta fields → the ad set targeting spec (S6). */
export function toMetaTargeting(
  targeting: TargetingInput,
  audience: MetaAudience,
  resolver: TargetResolver = PASS_THROUGH_RESOLVER,
): { spec: MetaTargetingSpec; unmapped: string[]; unmappedPlaces: string[] } {
  const unmapped: string[] = [];
  const unmappedPlaces: string[] = [];
  const included = metaGeo(targeting.geoInclude, resolver, unmapped, unmappedPlaces);
  const excluded = metaGeo(targeting.geoExclude, resolver, unmapped, unmappedPlaces);
  const positions = audience.placements.map((placement) => META_POSITIONS[placement]);
  const spec: MetaTargetingSpec = {
    // No location rule = all of India, as on Adspherio. Never wider than the places the
    // advertiser chose (security fixes M8): unmapped places are refused by the caller.
    geo_locations: targeting.geoInclude.length === 0 ? { countries: ['IN'] } : included,
    age_min: audience.ageMin,
    age_max: audience.ageMax,
    publisher_platforms: uniq(positions.map((item) => item.platform)),
  };
  if (!isEmptyGeo(excluded)) spec.excluded_geo_locations = excluded;
  if (audience.genders.length === 1) spec.genders = audience.genders.map((g) => GENDER_CODE[g]);
  const instagram = positions.filter((item) => item.platform === 'instagram');
  if (instagram.length)
    spec.instagram_positions = uniq(instagram.map((item) => item.position)) as NonNullable<
      MetaTargetingSpec['instagram_positions']
    >;
  if (positions.some((item) => item.platform === 'facebook')) spec.facebook_positions = ['feed'];

  const devices = uniq(
    targeting.devices.flatMap((device): ('mobile' | 'desktop')[] =>
      device === 'mobile' || device === 'tablet'
        ? ['mobile']
        : device === 'desktop'
          ? ['desktop']
          : [],
    ),
  );
  if (devices.length) spec.device_platforms = devices;
  if (targeting.os.length) {
    const mobile = targeting.os.filter((os) => os === 'android' || os === 'ios');
    // Meta can only narrow to mobile systems: with a desktop system in the list, keep all.
    if (mobile.length === targeting.os.length)
      spec.user_os = uniq(mobile.map((os) => (os === 'ios' ? 'iOS' : 'Android')));
    else unmapped.push(`os:${targeting.os.join(',')}`);
  }
  if (targeting.languages.length) {
    const locales = targeting.languages.map((code) => {
      const key = resolver.language(code);
      if (!key) unmapped.push(`language:${code}`);
      return key;
    });
    const found = locales.filter((key): key is string => key !== null);
    if (found.length) spec.locales = found;
  }
  // Ad set schedules need a lifetime budget; interests and caps are Adspherio's own.
  if (targeting.dayParts.length) unmapped.push('dayParts');
  if (targeting.interests.length) unmapped.push('interests');
  if (targeting.frequencyCap) unmapped.push('frequencyCap');
  return { spec, unmapped, unmappedPlaces };
}

// ---------------------------------------------------------------------------------------------
// Google
// ---------------------------------------------------------------------------------------------

export type GoogleMinute = 'ZERO' | 'FIFTEEN' | 'THIRTY' | 'FORTY_FIVE';
export type GoogleDay =
  'SUNDAY' | 'MONDAY' | 'TUESDAY' | 'WEDNESDAY' | 'THURSDAY' | 'FRIDAY' | 'SATURDAY';

/** Campaign criteria of the Google Ads API (location, proximity, language, device, schedule). */
export type GoogleCriterion =
  | { type: 'LOCATION'; geoTargetConstant: string; negative: boolean }
  | {
      type: 'PROXIMITY';
      latitudeMicroDegrees: number;
      longitudeMicroDegrees: number;
      radiusKm: number;
    }
  | { type: 'LANGUAGE'; languageConstant: string }
  | { type: 'DEVICE'; device: 'MOBILE' | 'TABLET' | 'DESKTOP' }
  | {
      type: 'AD_SCHEDULE';
      dayOfWeek: GoogleDay;
      startHour: number;
      startMinute: GoogleMinute;
      endHour: number;
      endMinute: GoogleMinute;
    }
  | { type: 'GENDER'; gender: 'MALE' | 'FEMALE' };

const GOOGLE_DAYS: GoogleDay[] = [
  'SUNDAY',
  'MONDAY',
  'TUESDAY',
  'WEDNESDAY',
  'THURSDAY',
  'FRIDAY',
  'SATURDAY',
];
const QUARTERS: GoogleMinute[] = ['ZERO', 'FIFTEEN', 'THIRTY', 'FORTY_FIVE'];

/** Minutes of the day → Google's hour and quarter (start rounded down, end rounded up). */
export function toGoogleTime(
  minute: number,
  round: 'down' | 'up',
): { hour: number; minute: GoogleMinute } {
  const quarters = round === 'down' ? Math.floor(minute / 15) : Math.ceil(minute / 15);
  const capped = Math.min(quarters, 96);
  return { hour: Math.floor(capped / 4), minute: QUARTERS[capped % 4]! };
}

const microDegrees = (degrees: number) => Math.round(degrees * 1_000_000);

/** Adspherio targeting → Google campaign criteria (S6). */
export function toGoogleCriteria(
  targeting: TargetingInput,
  audience: { genders: AudienceGender[]; withAudience: boolean },
  resolver: TargetResolver = PASS_THROUGH_RESOLVER,
): { criteria: GoogleCriterion[]; unmapped: string[]; unmappedPlaces: string[] } {
  const unmapped: string[] = [];
  const unmappedPlaces: string[] = [];
  const criteria: GoogleCriterion[] = [];
  const location = (rule: GeoRule, negative: boolean) => {
    if (rule.level === GeoLevel.Radius) {
      // Google cannot exclude a radius.
      if (negative) {
        unmapped.push(`exclude:${rule.label}`);
        unmappedPlaces.push(rule.label);
      } else
        criteria.push({
          type: 'PROXIMITY',
          latitudeMicroDegrees: microDegrees(rule.center.lat),
          longitudeMicroDegrees: microDegrees(rule.center.lng),
          radiusKm: rule.radiusKm,
        });
      return;
    }
    const key = resolver.location(rule);
    if (!key) {
      unmapped.push(`location:${rule.label}`);
      unmappedPlaces.push(rule.label);
    } else criteria.push({ type: 'LOCATION', geoTargetConstant: key, negative });
  };
  for (const rule of targeting.geoInclude) location(rule, false);
  // No location rule = all of India. Never as a stand-in for places that could not be mapped
  // (security fixes M8): those are refused by the caller.
  if (targeting.geoInclude.length === 0) {
    const india = resolver.location({ level: GeoLevel.Country, code: 'IN', label: 'India' });
    if (india) criteria.unshift({ type: 'LOCATION', geoTargetConstant: india, negative: false });
    else unmappedPlaces.push('India');
  }
  for (const rule of targeting.geoExclude) location(rule, true);

  for (const code of targeting.languages) {
    const key = resolver.language(code);
    if (key) criteria.push({ type: 'LANGUAGE', languageConstant: key });
    else unmapped.push(`language:${code}`);
  }
  const devices = uniq(
    targeting.devices.flatMap((device): ('MOBILE' | 'TABLET' | 'DESKTOP')[] =>
      device === 'mobile'
        ? ['MOBILE']
        : device === 'tablet'
          ? ['TABLET']
          : device === 'desktop'
            ? ['DESKTOP']
            : [],
    ),
  );
  for (const device of devices) criteria.push({ type: 'DEVICE', device });
  for (const part of targeting.dayParts) {
    const start = toGoogleTime(part.startMinute, 'down');
    const end = toGoogleTime(part.endMinute, 'up');
    for (const day of [...part.days].sort())
      criteria.push({
        type: 'AD_SCHEDULE',
        dayOfWeek: GOOGLE_DAYS[day]!,
        startHour: start.hour,
        startMinute: start.minute,
        endHour: end.hour,
        endMinute: end.minute,
      });
  }
  if (audience.withAudience && audience.genders.length === 1)
    criteria.push({ type: 'GENDER', gender: audience.genders[0] === 'male' ? 'MALE' : 'FEMALE' });
  if (targeting.os.length) unmapped.push('os');
  if (targeting.interests.length) unmapped.push('interests');
  if (targeting.frequencyCap) unmapped.push('frequencyCap');
  return { criteria, unmapped, unmappedPlaces };
}

// ---------------------------------------------------------------------------------------------
// Status (S8)
// ---------------------------------------------------------------------------------------------

/** What the channel should do for one of our statuses. */
export function desiredChannelState(status: CampaignStatus): 'active' | 'paused' | 'stopped' {
  if (status === CampaignStatus.Active) return 'active';
  if (status === CampaignStatus.Completed || status === CampaignStatus.Stopped) return 'stopped';
  return 'paused';
}

/** The report channel(s) a campaign's numbers land in. */
export function placementChannelsOf(
  channel: SocialChannel,
  placements: MetaPlacementValue[] = [],
): ('instagram' | 'facebook' | 'google')[] {
  if (channel === 'google') return ['google'];
  return uniq(placements.map((placement) => META_POSITIONS[placement].platform));
}
