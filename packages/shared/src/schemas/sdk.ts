/**
 * The SDK ↔ ad server contract, version 1 (SDK-01, plan 15 C1–C5, R1–R4, R14, R21, R22). These Zod
 * schemas are the source of truth: the API parses with them, and
 * `packages/shared/scripts/export-sdk-contract.ts` writes them to `sdks/contract/v1` as JSON
 * Schema for the Android and iOS SDKs (a test fails when the committed files drift).
 *
 * Every schema here is plain data (no transforms), so it can be exported as JSON Schema. Unknown
 * fields in requests are ignored, so a newer SDK can add optional fields without breaking.
 */
import { z } from 'zod';

import { APP_RULES, SDK_CONTRACT_VERSION } from '../constants/apps';

// ---------------------------------------------------------------------------------------------
// Paths, headers and signing (R1, R4)
// ---------------------------------------------------------------------------------------------

export const SDK_PATHS = {
  init: '/ad/v1/app/init',
  request: '/ad/v1/app/request',
  events: '/ad/v1/app/events',
  /** Clicks open this in the browser with the ad's `clickUrl` (K6, S6): never called by the SDK. */
  click: '/ad/v1/click',
} as const;

/** Request headers of every signed call (R4). */
export const SDK_HEADERS = {
  /** The app's public id (the same as `app.id` / `app` in the body). */
  app: 'X-Adspherio-App',
  /** Milliseconds since 1970 on the phone, corrected by the offset learned from `serverTime`. */
  timestamp: 'X-Adspherio-Ts',
  /** base64url (no padding) of HMAC-SHA256(app key as UTF-8 bytes, the signing string). */
  signature: 'X-Adspherio-Sig',
} as const;

/**
 * The text that is signed (R4): `ts`, the method, the path (no query string) and the lowercase
 * hex SHA-256 of the exact body bytes, joined with `\n`.
 */
export function sdkSigningString(
  timestampMs: number | string,
  method: string,
  path: string,
  bodySha256Hex: string,
): string {
  return `${String(timestampMs)}\n${method.toUpperCase()}\n${path}\n${bodySha256Hex.toLowerCase()}`;
}

/**
 * Rounds a coordinate to `APP_RULES.locationDecimals` decimals (about 1 km), half away from zero.
 * The SDK rounds before sending and the server rounds again (R9). Both SDKs must give the same
 * result for every case in `vectors/location-rounding.json`.
 */
export function roundCoordinate(value: number, decimals: number = APP_RULES.locationDecimals) {
  const factor = 10 ** decimals;
  const rounded = Math.round(Math.abs(value) * factor) / factor;
  return value < 0 ? -rounded : rounded;
}

/** The SDKs' User-Agent (C5). `isbot` passes both, and the ad server reads the OS and device type. */
export function sdkUserAgent(input: {
  platform: 'android' | 'ios';
  sdkVersion: string;
  osVersion: string;
  deviceType: 'phone' | 'tablet';
}): string {
  if (input.platform === 'android')
    return `AdspherioSDK/${input.sdkVersion} (Linux; Android ${input.osVersion}; ${
      input.deviceType === 'tablet' ? 'Tablet' : 'Mobile'
    })`;
  const version = input.osVersion.replace(/\./g, '_');
  return input.deviceType === 'tablet'
    ? `AdspherioSDK/${input.sdkVersion} (iPad; CPU OS ${version} like Mac OS X)`
    : `AdspherioSDK/${input.sdkVersion} (iPhone; CPU iPhone OS ${version} like Mac OS X)`;
}

/**
 * When a viewability measurement fires (R12), from samples taken while the ad is attached: each
 * sample's state holds until the next one. The ad is viewable at the first sample time `t` with
 * `t - start >= requiredMs`, where `start` is the first sample of an unbroken run of samples
 * that are in the foreground with at least `minPercent` visible. Null when it never fires. The
 * SDKs sample every 100 ms; `vectors/viewability.json` holds the cases both must pass.
 */
export function viewableAtMs(
  samples: readonly { tMs: number; visiblePercent: number; foreground: boolean }[],
  requiredMs: number,
  minPercent: number = APP_RULES.minVisiblePercent,
): number | null {
  let start: number | null = null;
  for (const sample of samples) {
    const counts = sample.foreground && sample.visiblePercent >= minPercent;
    if (!counts) {
      start = null;
      continue;
    }
    start ??= sample.tMs;
    if (sample.tMs - start >= requiredMs) return sample.tMs;
  }
  return null;
}

// ---------------------------------------------------------------------------------------------
// Shared parts
// ---------------------------------------------------------------------------------------------

const contractVersion = z.literal(SDK_CONTRACT_VERSION);
/** Public ids of apps and units (or the test ids, R11). */
const publicId = z
  .string()
  .min(4)
  .max(40)
  .regex(/^[A-Za-z0-9_-]+$/);
const versionText = z
  .string()
  .min(1)
  .max(32)
  .regex(/^[0-9A-Za-z.+_-]+$/);
const dimension = z.number().int().min(1).max(10_000);

export const sdkPlatformSchema = z.enum(['android', 'ios']);
export type SdkPlatform = z.infer<typeof sdkPlatformSchema>;

export const sdkAppSchema = z.object({
  /** The app's public id from the panel (or `adsp-test-app`). */
  id: publicId,
  /** Android: the package name. iOS: the bundle id. Must match the store's (R5). */
  bundle: z
    .string()
    .min(1)
    .max(255)
    .regex(/^[A-Za-z0-9._-]+$/),
  /** The host app's own version name (shown in no report; for support only). */
  version: z.string().max(64),
});

export const sdkInfoSchema = z.object({
  platform: sdkPlatformSchema,
  version: versionText,
});

/**
 * What the SDK knows about the device (R2, F7). No device model, maker, advertising id or app
 * list, ever.
 */
export const sdkDeviceSchema = z.object({
  os: sdkPlatformSchema,
  osVersion: z.string().min(1).max(32),
  type: z.enum(['phone', 'tablet']),
  /** Screen size in dp (Android) or points (iOS). */
  screen: z.object({ w: dimension, h: dimension }),
  orientation: z.enum(['portrait', 'landscape']),
  /** BCP-47 language tags in order of preference, at most 10. */
  lang: z.array(z.string().min(1).max(35)).max(10),
  /** Only to pick the video file (R17); never stored. */
  conn: z.enum(['wifi', 'cellular', 'unknown']),
  /** Emulator or simulator signals (F2). */
  emu: z.boolean(),
  /** Rooted or jailbroken signals (F4). */
  root: z.boolean(),
});
export type SdkDevice = z.infer<typeof sdkDeviceSchema>;

/** A random UUID v4 made once per install and kept in a file excluded from backup (K8, S7). */
const installId = z.uuidv4();

/**
 * Reasons the SDK may see (R22). Setup problems are named; every other "no" (traffic checks,
 * limits, budgets, no eligible ad) is `no_fill`, so a bot learns nothing from the answer.
 */
export const SDK_ERROR_CODES = [
  'bad_request',
  'unknown_app',
  'unknown_unit',
  'not_app_unit',
  'app_mismatch',
  'bad_signature',
  'clock_skew',
  'site_not_approved',
  'apps_disabled',
  'no_fill',
  'error',
] as const;
export const sdkErrorCodeSchema = z.enum(SDK_ERROR_CODES);
export type SdkErrorCode = z.infer<typeof sdkErrorCodeSchema>;

/** Error codes of the public SDK API, the same on Android and iOS (C4). */
export const SDK_AD_ERROR_CODES = [
  'no_fill',
  'network',
  'timeout',
  'invalid_request',
  'not_initialized',
  'bad_unit',
  'app_not_approved',
  'too_soon',
  'expired',
  'app_not_foreground',
  'internal',
] as const;

/** Every answer carries the server's clock (ms), so the SDK can keep its offset (R4). */
const serverTime = z.number().int().min(0);

// ---------------------------------------------------------------------------------------------
// POST /ad/v1/app/init (R21)
// ---------------------------------------------------------------------------------------------

export const sdkInitRequestSchema = z.object({
  v: contractVersion,
  app: sdkAppSchema,
  sdk: sdkInfoSchema,
  device: sdkDeviceSchema,
  install: installId,
});
export type SdkInitRequest = z.infer<typeof sdkInitRequestSchema>;

export const sdkInitOkSchema = z.object({
  ok: z.literal(true),
  v: contractVersion,
  serverTime,
  /** The publisher turned on location sharing (R9); the SDK still needs the app's permission. */
  locationEnabled: z.boolean(),
  /** The app is not approved yet: only test ads show (`site_not_approved` otherwise). */
  testOnly: z.boolean(),
  /** Send queued events at least this often (C6). */
  eventsFlushSeconds: z.number().int().min(1),
  /** Call init again after this (R21). */
  refreshSeconds: z.number().int().min(60),
  /** This SDK version is older than the latest (`update`) or than the minimum (`unsupported`). */
  minSdkWarning: z.enum(['none', 'update', 'unsupported']),
});

export const sdkErrorSchema = z.object({
  ok: z.literal(false),
  reason: sdkErrorCodeSchema,
  serverTime,
});
export type SdkError = z.infer<typeof sdkErrorSchema>;

export const sdkInitResponseSchema = z.discriminatedUnion('ok', [sdkInitOkSchema, sdkErrorSchema]);
export type SdkInitResponse = z.infer<typeof sdkInitResponseSchema>;

// ---------------------------------------------------------------------------------------------
// POST /ad/v1/app/request (R2, R3)
// ---------------------------------------------------------------------------------------------

export const sdkAdRequestSchema = z.object({
  v: contractVersion,
  app: sdkAppSchema,
  /** The unit's public id (or a test unit id, R11). */
  unit: publicId,
  sdk: sdkInfoSchema,
  device: sdkDeviceSchema,
  install: installId,
  /** The space the banner has, in dp/pt (banners only). */
  slot: z.object({ w: dimension, h: dimension }).optional(),
  /** Native: how many ads to load, at most the unit's count. */
  count: z.number().int().min(1).max(APP_RULES.maxNativeCount).optional(),
  /**
   * Rounded device location (R9), only when init said `locationEnabled` and the app already holds
   * the location permission. `ageS` = seconds since the fix.
   */
  loc: z
    .object({
      lat: z.number().min(-90).max(90),
      lng: z.number().min(-180).max(180),
      ageS: z.number().int().min(0).max(86_400),
    })
    .optional(),
  /** The SDK's test mode: test creatives, never billed (R11). */
  test: z.boolean().optional(),
});
export type SdkAdRequest = z.infer<typeof sdkAdRequestSchema>;

export const sdkBannerSchema = z.object({
  url: z.string(),
  width: z.number().int(),
  height: z.number().int(),
  alt: z.string(),
});

/** Always an H.264 MP4 (R17); on `cellular` the smallest one. */
export const sdkVideoSchema = z.object({
  url: z.string(),
  mime: z.literal('video/mp4'),
  width: z.number().int(),
  height: z.number().int(),
  durationMs: z.number().int(),
  posterUrl: z.string().nullable(),
  skippable: z.boolean(),
  skipAfterSeconds: z.number().int(),
  ctaText: z.string().nullable(),
});

/** One native ad (U5): tracked and billed on its own, with its own token and click URL. */
export const sdkNativeAdSchema = z.object({
  token: z.string(),
  clickUrl: z.string(),
  headline: z.string(),
  body: z.string(),
  brandName: z.string(),
  ctaLabel: z.string(),
  /** 1200×628 and its 600×314 copy. */
  imageUrl: z.string(),
  imageSmallUrl: z.string(),
  squareUrl: z.string().nullable(),
  /** 96×96. */
  logoUrl: z.string(),
});

export const sdkRulesSchema = z.object({
  /** Continuous time on screen for `viewable` (R12): 1,000 (banner, native) or 2,000 (video). */
  viewableMs: z.number().int(),
  /** Share of the ad's pixels on screen (R12). */
  minVisiblePercent: z.number().int(),
  /** Seconds of real play for `video_view` (CPV). */
  cpvViewSeconds: z.number().int(),
});

export const sdkInterstitialSchema = z.object({
  /** When the close button shows (R13). */
  closeAfterMs: z.number().int(),
  /** `show()` fails with `too_soon` before this has passed since the app's last interstitial. */
  minIntervalSeconds: z.number().int(),
});

export const sdkFillSchema = z.object({
  fill: z.literal(true),
  kind: z.enum(['paid', 'test']),
  format: z.enum(['banner', 'video', 'native']),
  /** Banner and video: the token for events (native ads carry their own). */
  token: z.string().nullable(),
  /** Banner and video: opened in the browser on a real tap (F6). */
  clickUrl: z.string().nullable(),
  banner: sdkBannerSchema.optional(),
  video: sdkVideoSchema.optional(),
  native: z
    .object({
      /** The label the SDK writes in the required `AdLabelView`. */
      label: z.enum(['sponsored', 'ad']),
      ads: z.array(sdkNativeAdSchema).min(1).max(APP_RULES.maxNativeCount),
    })
    .optional(),
  rules: sdkRulesSchema,
  /** Interstitial units only. */
  interstitial: sdkInterstitialSchema.optional(),
  /** The SDK drops the ad after this (the token lives an hour, R8). */
  expiresInSeconds: z.number().int(),
  serverTime,
});
export type SdkFill = z.infer<typeof sdkFillSchema>;

export const sdkNoFillSchema = z.object({
  fill: z.literal(false),
  reason: sdkErrorCodeSchema,
  serverTime,
});
export type SdkNoFill = z.infer<typeof sdkNoFillSchema>;

export const sdkAdResponseSchema = z.discriminatedUnion('fill', [sdkFillSchema, sdkNoFillSchema]);
export type SdkAdResponse = z.infer<typeof sdkAdResponseSchema>;

// ---------------------------------------------------------------------------------------------
// POST /ad/v1/app/events (R14): answered 204 at once
// ---------------------------------------------------------------------------------------------

/** Events the SDK sends. Clicks are not here: they go through the browser (`clickUrl`). */
export const SDK_EVENT_TYPES = [
  'rendered',
  'viewable',
  'video_start',
  'video_q25',
  'video_q50',
  'video_q75',
  'video_complete',
  'video_view',
  'video_skip',
  'video_mute',
  'video_unmute',
  'ad_close',
] as const;

export const sdkEventsRequestSchema = z.object({
  v: contractVersion,
  app: publicId,
  bundle: sdkAppSchema.shape.bundle,
  install: installId,
  sdk: sdkInfoSchema,
  emu: z.boolean(),
  root: z.boolean(),
  e: z
    .array(
      z.object({
        /** The ad's (or native card's) token. */
        t: z.string().min(10).max(2_000),
        y: z.enum(SDK_EVENT_TYPES),
        /** Seconds watched (`video_view`). */
        w: z.number().min(0).max(3_600).optional(),
      }),
    )
    .min(1)
    .max(APP_RULES.maxEventsPerBatch),
});
export type SdkEventsRequest = z.infer<typeof sdkEventsRequestSchema>;

/** The schemas written to `sdks/contract/v1` (C2), by file name. */
export const SDK_CONTRACT_SCHEMAS = {
  'init-request': sdkInitRequestSchema,
  'init-response': sdkInitResponseSchema,
  'ad-request': sdkAdRequestSchema,
  'ad-response': sdkAdResponseSchema,
  'events-request': sdkEventsRequestSchema,
  'error-codes': sdkErrorCodeSchema,
} as const;
