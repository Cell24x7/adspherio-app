/**
 * Publisher apps and the SDK contract (M13, plan 15). Shared by the API, the web app, the contract
 * export (sdks/contract) and, through that, both SDKs.
 */
import { AppPlatform } from '../enums/site';

/** Version of the SDK ↔ server contract (plan 15 C1, D3). A breaking change is `/ad/v2/app/*`. */
export const SDK_CONTRACT_VERSION = 1 as const;

/** Rules of app units, the SDK and the app ad server (plan 15 U3, R4, R8, R9, R12, R13, C6). */
export const APP_RULES = {
  /** Interstitial units: "at most one every N seconds", set by the publisher (U3). */
  interstitialMinIntervalSeconds: 30,
  interstitialMaxIntervalSeconds: 3_600,
  interstitialDefaultIntervalSeconds: 60,
  /** The close button of an image interstitial shows after this (R13). */
  interstitialImageCloseAfterMs: 2_000,
  /** The close button of a video interstitial: the ad's skip time, never later than this. */
  interstitialVideoMaxCloseAfterMs: 15_000,
  /** No interstitial within this long of the app opening (Google Play: no ads at app launch). */
  interstitialLaunchGraceSeconds: 10,
  /** App tokens live an hour (R8), so a preloaded ad can be shown later. */
  tokenTtlSeconds: 3_600,
  /** The SDK drops a loaded ad after this (R8): `expiresInSeconds` in every answer. */
  adExpirySeconds: 3_300,
  /** A request is accepted when its time is within this of the server's (R4). */
  maxClockSkewMs: 10 * 60_000,
  /** Active keys per app (R4): the old one stays until revoked, as released apps carry it. */
  maxActiveKeys: 2,
  /** IAB mobile viewability (R12): 50% of the pixels, 1 s (banner, native) or 2 s (video). */
  minVisiblePercent: 50,
  /** Device location older than this is ignored (R9). */
  locationMaxAgeSeconds: 30 * 60,
  /** Device location is rounded to this many decimals (about 1 km) on the phone and the server. */
  locationDecimals: 2,
  /** The nearest pincode centre must be within this of the point (R9). */
  nearestPincodeMaxKm: 10,
  /** Impossible jumps (F5): faster than this and further than `jumpMinKm`. */
  jumpMaxKmPerHour: 300,
  jumpMinKm: 50,
  /** Three jumps in 24 hours: device location ignored for that install for 24 hours (F5). */
  jumpsBeforeIgnore: 3,
  /** The SDK sends its events at least this often (C6). */
  eventsFlushSeconds: 2,
  /** The SDK calls init once per app start and then every hour (R21). */
  initRefreshSeconds: 3_600,
  /** Most native ads in one app answer (U5). */
  maxNativeCount: 4,
  /** Most events in one `/app/events` batch (R14). */
  maxEventsPerBatch: 20,
} as const;

/** App id and unit ids that always fill with test ads and are never billed (plan 15 R11). */
export const TEST_APP_ID = 'adsp-test-app';
export const TEST_UNIT_IDS = {
  banner: 'adsp-test-banner',
  interstitial: 'adsp-test-interstitial',
  native: 'adsp-test-native',
  video: 'adsp-test-video',
} as const;
export type TestUnitKind = keyof typeof TEST_UNIT_IDS;
const TEST_UNIT_KINDS = new Map<string, TestUnitKind>(
  Object.entries(TEST_UNIT_IDS).map(([kind, id]) => [id, kind as TestUnitKind]),
);
/** The kind of a public test unit id, or undefined. */
export const testUnitKind = (unitId: string): TestUnitKind | undefined =>
  TEST_UNIT_KINDS.get(unitId);

/**
 * Newest SDK release and the oldest one still supported, per platform (plan 15 R20, D4). Updated
 * on every release. Older versions are never refused; the panel warns about them.
 */
export const SDK_VERSIONS = {
  android: { latest: '1.0.0', minSupported: '1.0.0' },
  ios: { latest: '1.0.0', minSupported: '1.0.0' },
} as const satisfies Record<AppPlatform, { latest: string; minSupported: string }>;

/** Where the SDKs are published (plan 15 D5, D6), for the code snippets. */
export const SDK_DISTRIBUTION = {
  mavenArtifact: 'com.adspherio:sdk',
  swiftPackageUrl: 'https://github.com/adspherio/adspherio-ios',
  podName: 'Adspherio',
} as const;

/** Compares two `1.2.3` versions: negative when a is older. Unreadable parts count as 0. */
export function compareSdkVersions(a: string, b: string): number {
  const parts = (value: string) =>
    value
      .split(/[.-]/)
      .slice(0, 3)
      .map((part) => Number(part) || 0);
  const [x, y] = [parts(a), parts(b)];
  for (let index = 0; index < 3; index++) {
    const diff = (x[index] ?? 0) - (y[index] ?? 0);
    if (diff !== 0) return diff;
  }
  return 0;
}

/** `none`, `update` (older than the latest) or `unsupported` (older than the minimum). */
export function sdkVersionWarning(
  platform: AppPlatform,
  version: string,
): 'none' | 'update' | 'unsupported' {
  const rules = SDK_VERSIONS[platform];
  if (compareSdkVersions(version, rules.minSupported) < 0) return 'unsupported';
  if (compareSdkVersions(version, rules.latest) < 0) return 'update';
  return 'none';
}

export const APP_PLATFORM_LABELS = { android: 'Android', ios: 'iOS' } as const;

/** "Name (Android)" or "Name (iOS)": apps in reports and lists (plan 15 R19). */
export const appLabel = (name: string, platform: AppPlatform) =>
  `${name} (${APP_PLATFORM_LABELS[platform]})`;

// ---------------------------------------------------------------------------------------------
// Store links (plan 15 P6)
// ---------------------------------------------------------------------------------------------

export interface StoreRef {
  platform: AppPlatform;
  /** Android: the package name. iOS: the numeric App Store id. */
  storeId: string;
}

/** Java package names: at least two parts, each starting with a letter. */
const PACKAGE_NAME = /^[A-Za-z][A-Za-z0-9_]*(\.[A-Za-z][A-Za-z0-9_]*)+$/;
const APP_STORE_ID = /^\d{6,12}$/;

/**
 * Reads a store link or id: a Google Play link (`…/details?id=com.example.app`), an App Store
 * link (`…/app/name/id123456789`), a bare package name or a bare numeric App Store id (with or
 * without `id`). Null when it is none of these.
 */
export function parseStoreUrl(input: string): StoreRef | null {
  const value = input.trim();
  if (!value || value.length > 500) return null;
  if (APP_STORE_ID.test(value)) return { platform: AppPlatform.Ios, storeId: value };
  if (/^id\d{6,12}$/i.test(value)) return { platform: AppPlatform.Ios, storeId: value.slice(2) };
  if (PACKAGE_NAME.test(value) && value.length <= 150 && !/\.(com|in|org|net)\/?$/.test(value))
    return { platform: AppPlatform.Android, storeId: value };
  let url: URL;
  try {
    url = new URL(/^[a-z]+:\/\//i.test(value) ? value : `https://${value}`);
  } catch {
    return null;
  }
  const host = url.hostname.toLowerCase();
  if (host === 'play.google.com' || host === 'market.android.com') {
    const id = url.searchParams.get('id') ?? '';
    return PACKAGE_NAME.test(id) && id.length <= 150
      ? { platform: AppPlatform.Android, storeId: id }
      : null;
  }
  if (url.protocol === 'market:') {
    const id = url.searchParams.get('id') ?? '';
    return PACKAGE_NAME.test(id) ? { platform: AppPlatform.Android, storeId: id } : null;
  }
  if (host === 'apps.apple.com' || host === 'itunes.apple.com') {
    const match = /\/id(\d{6,12})(?:$|[/?#])/.exec(`${url.pathname}/`);
    const id = match?.[1] ?? url.searchParams.get('id') ?? '';
    return APP_STORE_ID.test(id) ? { platform: AppPlatform.Ios, storeId: id } : null;
  }
  return null;
}

/** The public store page of an app. */
export function storeUrlOf(ref: StoreRef): string {
  return ref.platform === AppPlatform.Android
    ? `https://play.google.com/store/apps/details?id=${encodeURIComponent(ref.storeId)}`
    : `https://apps.apple.com/app/id${ref.storeId}`;
}

// ---------------------------------------------------------------------------------------------
// Store genres → our categories (plan 15 P8, P12)
// ---------------------------------------------------------------------------------------------

/**
 * Store genres (Google Play genre ids like `GAME_PUZZLE` and App Store genre names like
 * `Health & Fitness`) → a suggested primary category, which the publisher confirms. Every game
 * genre is `games`. Unknown genres suggest nothing.
 */
export const STORE_GENRE_CATEGORIES: Readonly<Record<string, string>> = {
  // Google Play
  ART_AND_DESIGN: 'lifestyle',
  AUTO_AND_VEHICLES: 'automobile',
  BEAUTY: 'lifestyle',
  BOOKS_AND_REFERENCE: 'education',
  BUSINESS: 'business',
  COMICS: 'entertainment',
  COMMUNICATION: 'technology',
  DATING: 'dating',
  EDUCATION: 'education',
  ENTERTAINMENT: 'entertainment',
  EVENTS: 'entertainment',
  FINANCE: 'finance',
  FOOD_AND_DRINK: 'food',
  HEALTH_AND_FITNESS: 'health-medicine',
  HOUSE_AND_HOME: 'real-estate',
  LIBRARIES_AND_DEMO: 'technology',
  LIFESTYLE: 'lifestyle',
  MAPS_AND_NAVIGATION: 'travel',
  MEDICAL: 'health-medicine',
  MUSIC_AND_AUDIO: 'music',
  NEWS_AND_MAGAZINES: 'news',
  PARENTING: 'lifestyle',
  PERSONALIZATION: 'technology',
  PHOTOGRAPHY: 'technology',
  PRODUCTIVITY: 'technology',
  SHOPPING: 'shopping',
  SOCIAL: 'entertainment',
  SPORTS: 'sports',
  TOOLS: 'technology',
  TRAVEL_AND_LOCAL: 'travel',
  VIDEO_PLAYERS: 'movies-tv',
  WEATHER: 'news',
  // App Store
  Books: 'education',
  Business: 'business',
  Education: 'education',
  Entertainment: 'entertainment',
  Finance: 'finance',
  'Food & Drink': 'food',
  Games: 'games',
  'Graphics & Design': 'technology',
  'Health & Fitness': 'health-medicine',
  Lifestyle: 'lifestyle',
  Medical: 'health-medicine',
  Music: 'music',
  Navigation: 'travel',
  News: 'news',
  'Photo & Video': 'technology',
  Productivity: 'technology',
  Reference: 'education',
  Shopping: 'shopping',
  'Social Networking': 'entertainment',
  Sports: 'sports',
  Travel: 'travel',
  Utilities: 'technology',
  Weather: 'news',
  'Developer Tools': 'technology',
  Magazines: 'news',
  'Magazines & Newspapers': 'news',
};

/** Suggested category for a store genre (id or name), or null. */
export function categoryForStoreGenre(genre: string | null | undefined): string | null {
  if (!genre) return null;
  const value = genre.trim();
  if (/^GAME(_|$)/.test(value)) return 'games';
  return STORE_GENRE_CATEGORIES[value] ?? null;
}

/**
 * Store genres of apps made for children (plan 15 P8): Google Play's Kids and Family genres and
 * the App Store's Kids category. Such apps are not accepted in Phase 2.
 */
export function isChildrenGenre(genre: string | null | undefined): boolean {
  if (!genre) return false;
  const value = genre.trim();
  return /^(FAMILY|KIDS)(_|$)/i.test(value) || /\b(kids|family)\b/i.test(value);
}

/** The category apps cannot choose (P8). */
export const CHILDREN_CATEGORY = 'kids-family';
