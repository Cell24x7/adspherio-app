/**
 * Answering one SDK ad request (APP-03, plan 15 R1–R13, R17, R22, F2–F5). The order of checks
 * (R5): parse → the public test app (R11) → known app and unit of kind `app` → `appsEnabled` →
 * signature → bundle → count the request → traffic checks → emulator → per-IP limit → per-install
 * limit and install churn → self-traffic → test mode → not approved → location → visitor →
 * interests → `pickAds` → answer. Like `decide()` it reads only the snapshot and Redis.
 *
 * Only setup reasons reach the SDK (R22); every other "no" is `no_fill`. Every reason is counted
 * in `app_requests_total{platform,reason}` by the route.
 */
import {
  APP_INTERSTITIAL_SIZES,
  APP_RULES,
  DeviceType,
  OperatingSystem,
  TEST_APP_ID,
  roundCoordinate,
  sdkAdRequestSchema,
  testUnitKind,
  type SdkAdRequest,
  type SdkAdResponse,
  type SdkErrorCode,
  type SdkFill,
  type TestUnitKind,
} from '@adspherio/shared';
import type { Redis } from 'ioredis';

import { hashIp } from '@/lib/crypto';
import { lookupIp } from '@/lib/geoip';
import { getRedis } from '@/lib/redis';
import { distanceKm } from '@/modules/geo/geo.import';
import { nearestPincode } from '@/modules/geo/nearestPincode';
import { resolveInterests } from '@/modules/interests/resolve';
import { appPersonKey } from '@/modules/targeting/frequencyCap';
import { parseLanguages } from '@/modules/targeting/language';

import { VIEWABLE_MS, creativeOf, nativeCardOf, paidToken, type TokenBase } from './answers';
import { checkSdkSignature } from './appSignature';
import {
  countInstallRequest,
  countIpInstall,
  countIpRequest,
  countServe,
  countUnitServe,
} from './counters';
import { trafficBlock, type Visitor } from './eligibility';
import type { VisitorLocation } from './geoMatch';
import { pickAds, type PickedAd } from './pick';
import {
  getSnapshot,
  type ServingSnapshot,
  type SnapAd,
  type SnapRendition,
  type SnapSite,
  type SnapUnit,
} from './snapshot';
import { newImpressionId, signAdToken } from './token';
import { adServerUrl, clickUrlFor } from './urls';
import { TEST_VIDEO } from './vast';

/** Setup reasons the SDK may see (R22); every other reason is `no_fill`. */
const SDK_REASONS: ReadonlySet<string> = new Set<SdkErrorCode>([
  'bad_request',
  'unknown_app',
  'unknown_unit',
  'not_app_unit',
  'app_mismatch',
  'bad_signature',
  'clock_skew',
  'site_not_approved',
  'apps_disabled',
  'error',
]);

/** The SDK's view of a reason (R22). */
export const sdkReason = (reason: string): SdkErrorCode =>
  SDK_REASONS.has(reason) ? (reason as SdkErrorCode) : 'no_fill';

/** The signed call as the route received it (R4: the exact bytes). */
export interface AppCall {
  body: Buffer;
  method: string;
  path: string;
  headers: {
    app: string | undefined;
    timestamp: string | undefined;
    signature: string | undefined;
  };
  ip: string;
  userAgent: string;
}

export interface AppDecision {
  /** HTTP status: 400 for a bad request, 401 for signature problems, else 200. */
  status: number;
  body: SdkAdResponse;
  /** The reason on the server (counted and logged), or null for an ad. */
  reason: string | null;
  /** For the SDK version counter (R20) and metrics. */
  platform: 'android' | 'ios' | 'unknown';
  sdkVersion: string | null;
  /** The app's database id once it is known and the call is signed. */
  siteId: string | null;
}

const MIN_VISIBLE = APP_RULES.minVisiblePercent;

// ---------------------------------------------------------------------------------------------
// Pieces
// ---------------------------------------------------------------------------------------------

/** The interstitial size for the device (U4): phone or tablet, portrait or landscape. */
export function interstitialSize(device: SdkAdRequest['device']): {
  width: number;
  height: number;
} {
  const [phonePortrait, phoneLandscape, tabletPortrait, tabletLandscape] =
    APP_INTERSTITIAL_SIZES.map((key) => {
      const [width, height] = key.split('x').map(Number) as [number, number];
      return { width, height };
    }) as [
      { width: number; height: number },
      { width: number; height: number },
      { width: number; height: number },
      { width: number; height: number },
    ];
  const landscape = device.orientation === 'landscape';
  if (device.type === 'tablet') return landscape ? tabletLandscape : tabletPortrait;
  return landscape ? phoneLandscape : phonePortrait;
}

/** The video file for apps (R17): an H.264 MP4; on `cellular` the smallest one. */
export function appRendition(
  renditions: readonly SnapRendition[],
  conn: SdkAdRequest['device']['conn'],
): SnapRendition | null {
  const mp4 = renditions.filter(
    (file) => file.mime === 'video/mp4' && file.codec === 'h264' && file.url,
  );
  if (mp4.length === 0) return null;
  if (conn !== 'cellular') return mp4[0]!;
  return [...mp4].sort((a, b) => (a.bytes || Infinity) - (b.bytes || Infinity))[0]!;
}

/** The visitor's device from what the SDK sent (R6). */
const deviceOf = (device: SdkAdRequest['device']) => ({
  device: device.type === 'tablet' ? DeviceType.Tablet : DeviceType.Mobile,
  os: device.os === 'ios' ? OperatingSystem.Ios : OperatingSystem.Android,
});

const locationKeys = {
  last: (siteId: string, person: string) => `al:${siteId}:${person}`,
  jumps: (siteId: string, person: string) => `alj:${siteId}:${person}`,
  ignored: (siteId: string, person: string) => `ali:${siteId}:${person}`,
};
const DAY_SECONDS = 86_400;

/**
 * The device location to use (R9, F5), or null to use the IP's. Only when the publisher shares
 * location and the SDK sent a fix at most 30 minutes old. The point is rounded again (2
 * decimals). A jump over 300 km/h and 50 km is ignored for that request; three in 24 hours and
 * the install's device location is ignored for 24 hours.
 */
export async function deviceLocation(
  site: SnapSite,
  person: string,
  loc: SdkAdRequest['loc'],
  now: Date,
  redis: Redis = getRedis(),
): Promise<{ lat: number; lng: number } | null> {
  if (!site.app?.shareLocation || !loc) return null;
  if (loc.ageS > APP_RULES.locationMaxAgeSeconds) return null;
  const lat = roundCoordinate(loc.lat);
  const lng = roundCoordinate(loc.lng);
  if (await redis.exists(locationKeys.ignored(site.id, person))) return null;
  const fixAt = now.getTime() - loc.ageS * 1_000;
  const lastKey = locationKeys.last(site.id, person);
  const last = await redis.get(lastKey);
  await redis.set(lastKey, `${String(lat)},${String(lng)},${String(fixAt)}`, 'EX', DAY_SECONDS);
  if (last) {
    const [lastLat, lastLng, lastAt] = last.split(',').map(Number) as [number, number, number];
    const km = distanceKm(lastLat, lastLng, lat, lng);
    const hours = Math.max(Math.abs(fixAt - lastAt), 1_000) / 3_600_000;
    if (km > APP_RULES.jumpMinKm && km / hours > APP_RULES.jumpMaxKmPerHour) {
      const jumpsKey = locationKeys.jumps(site.id, person);
      const [[, jumps]] = (await redis
        .multi()
        .incr(jumpsKey)
        .expire(jumpsKey, DAY_SECONDS, 'NX')
        .exec()) as [[Error | null, number]];
      if (jumps >= APP_RULES.jumpsBeforeIgnore)
        await redis.set(locationKeys.ignored(site.id, person), '1', 'EX', DAY_SECONDS);
      return null;
    }
  }
  return { lat, lng };
}

const noFill = (reason: string, now: Date, status = 200) => ({
  status,
  reason,
  body: { fill: false as const, reason: sdkReason(reason), serverTime: now.getTime() },
});

/** Test images (PNG: the SDKs draw images natively and cannot draw SVG). */
const testImage = (name: string) => `${adServerUrl()}/ad/v1/house/${name}.png?test=1`;

/**
 * Test answers (R11): every format, `k: 'test'`, never billed. Used for the SDK's test mode and
 * the public test ids, also before approval.
 */
function testAnswer(
  kind: TestUnitKind,
  request: SdkAdRequest,
  base: TokenBase,
  options: {
    sizes: { width: number; height: number }[];
    nativeCount: number;
    nativeLabel: 'sponsored' | 'ad';
    interstitialMinInterval: number | null;
    cpvViewSeconds: number;
  },
  now: Date,
): SdkFill {
  const common = {
    fill: true as const,
    kind: 'test' as const,
    expiresInSeconds: APP_RULES.adExpirySeconds,
    serverTime: now.getTime(),
  };
  const token = (z: string, format: 'banner' | 'video' | 'native') =>
    signAdToken({
      ...base,
      f: format,
      i: newImpressionId(),
      c: '',
      a: '',
      v: '',
      m: 'cpm',
      b: 0,
      k: 'test',
      z,
    });
  if (kind === 'native') {
    const ads = Array.from({ length: options.nativeCount }, () => {
      const t = token('native:in_feed', 'native');
      return {
        token: t,
        clickUrl: clickUrlFor(t),
        headline: 'Test ad: your native unit works',
        body: 'Adspherio native ads will show here, in your app’s own views.',
        brandName: 'Adspherio',
        ctaLabel: 'Learn more',
        imageUrl: testImage('native'),
        imageSmallUrl: testImage('native'),
        squareUrl: null,
        logoUrl: testImage('native-logo'),
      };
    });
    return {
      ...common,
      format: 'native',
      token: null,
      clickUrl: null,
      native: { label: options.nativeLabel, ads },
      rules: { viewableMs: VIEWABLE_MS.native, minVisiblePercent: MIN_VISIBLE, cpvViewSeconds: 0 },
    };
  }
  const interstitial =
    kind === 'interstitial' || options.interstitialMinInterval !== null
      ? (options.interstitialMinInterval ?? APP_RULES.interstitialDefaultIntervalSeconds)
      : null;
  if (kind === 'video') {
    const t = token(interstitial !== null ? 'interstitial:video' : 'test:video', 'video');
    return {
      ...common,
      format: 'video',
      token: t,
      clickUrl: clickUrlFor(t),
      video: {
        url: `${adServerUrl()}/ad/v1/test-ad/test-ad.mp4`,
        mime: 'video/mp4',
        width: TEST_VIDEO.width,
        height: TEST_VIDEO.height,
        durationMs: TEST_VIDEO.durationMs,
        posterUrl: null,
        skippable: true,
        skipAfterSeconds: 5,
        ctaText: 'Learn more',
      },
      rules: {
        viewableMs: VIEWABLE_MS.video,
        minVisiblePercent: MIN_VISIBLE,
        cpvViewSeconds: options.cpvViewSeconds,
      },
      ...(interstitial !== null
        ? { interstitial: { closeAfterMs: 5_000, minIntervalSeconds: interstitial } }
        : {}),
    };
  }
  const size =
    kind === 'interstitial'
      ? interstitialSize(request.device)
      : ([...options.sizes]
          .filter((item) => !request.slot || item.width <= request.slot.w)
          .sort((a, b) => b.width * b.height - a.width * a.height)[0] ??
        options.sizes[0] ?? { width: 320, height: 50 });
  const key = `${String(size.width)}x${String(size.height)}`;
  const t = token(interstitial !== null ? `interstitial:${key}` : key, 'banner');
  return {
    ...common,
    format: 'banner',
    token: t,
    clickUrl: clickUrlFor(t),
    banner: { url: testImage(key), width: size.width, height: size.height, alt: 'Test ad' },
    rules: { viewableMs: VIEWABLE_MS.banner, minVisiblePercent: MIN_VISIBLE, cpvViewSeconds: 0 },
    ...(interstitial !== null
      ? {
          interstitial: {
            closeAfterMs: APP_RULES.interstitialImageCloseAfterMs,
            minIntervalSeconds: interstitial,
          },
        }
      : {}),
  };
}

/** The test kind of a real unit. */
const testKindOf = (unit: SnapUnit): TestUnitKind =>
  unit.format === 'native'
    ? 'native'
    : unit.format === 'video'
      ? 'video'
      : unit.interstitial
        ? 'interstitial'
        : 'banner';

/** When the close button of a video interstitial shows (R13): the skip time, at most 15 s. */
const videoCloseAfterMs = (video: NonNullable<SnapAd['video']>) =>
  Math.min(
    video.skippable ? video.skipAfterSeconds * 1_000 : APP_RULES.interstitialVideoMaxCloseAfterMs,
    APP_RULES.interstitialVideoMaxCloseAfterMs,
  );

// ---------------------------------------------------------------------------------------------
// The decision
// ---------------------------------------------------------------------------------------------

/**
 * Answers one `/ad/v1/app/request`. `random` is injectable for tests. Errors in Redis or the
 * snapshot are left to the caller, which answers `error`.
 */
export async function decideApp(
  call: AppCall,
  now = new Date(),
  random: () => number = Math.random,
): Promise<AppDecision> {
  const unknown = { platform: 'unknown' as const, sdkVersion: null, siteId: null };
  let json: unknown;
  try {
    json = JSON.parse(call.body.toString('utf8'));
  } catch {
    return { ...noFill('bad_request', now, 400), ...unknown };
  }
  const parsed = sdkAdRequestSchema.safeParse(json);
  if (!parsed.success) return { ...noFill('bad_request', now, 400), ...unknown };
  const request = parsed.data;
  const who = { platform: request.sdk.platform, sdkVersion: request.sdk.version, siteId: null };
  if (call.headers.app !== undefined && call.headers.app !== request.app.id)
    return { ...noFill('bad_request', now, 400), ...who };

  const snapshot = await getSnapshot();
  const ipHash = hashIp(call.ip);
  const baseOf = (site: SnapSite | null, unit: SnapUnit | null, person: string): TokenBase => ({
    i: newImpressionId(),
    u: unit?.id ?? '',
    s: site?.id ?? '',
    p: site?.publisherId ?? '',
    t: now.getTime(),
    h: ipHash.slice(0, 12),
    f: unit?.format ?? 'banner',
    q: person,
    l: APP_RULES.tokenTtlSeconds,
    ch: 'app',
  });

  // 1. The public test app (R11): always fills, needs no key, never billed.
  if (request.app.id === TEST_APP_ID) {
    const kind = testUnitKind(request.unit);
    if (!kind) return { ...noFill('unknown_unit', now), ...who };
    // Unsigned and public, so limited per IP like paid requests (security review L5).
    if ((await countIpRequest(ipHash, now)) > snapshot.fraud.maxAdRequestsPerIpPerMinute)
      return { ...noFill('ip_rate_limit', now), ...who };
    const person = appPersonKey(TEST_APP_ID, request.install);
    return {
      status: 200,
      reason: null,
      ...who,
      body: testAnswer(
        kind,
        request,
        baseOf(null, null, person),
        {
          sizes: [{ width: 320, height: 50 }],
          nativeCount: Math.min(request.count ?? 1, APP_RULES.maxNativeCount),
          nativeLabel: 'sponsored',
          interstitialMinInterval:
            kind === 'interstitial' ? APP_RULES.interstitialMinIntervalSeconds : null,
          cpvViewSeconds: snapshot.business.cpvViewSeconds,
        },
        now,
      ),
    };
  }

  // 2. Known app and unit; app units only (web units: `not_app_unit`).
  const site = snapshot.sites.get(request.app.id);
  if (!site) return { ...noFill('unknown_app', now), ...who };
  const unit = snapshot.units.get(request.unit);
  if (!unit || unit.siteId !== site.id) return { ...noFill('unknown_unit', now), ...who };
  if (site.kind !== 'app' || !site.app) return { ...noFill('not_app_unit', now), ...who };
  // 3. Apps switched off (P15).
  if (!snapshot.business.appsEnabled) return { ...noFill('apps_disabled', now), ...who };
  // 4. The signature (R4): 401 with the server's time, so the SDK can fix its clock and retry.
  const signature = checkSdkSignature(
    site.app.keys,
    { timestamp: call.headers.timestamp, signature: call.headers.signature },
    call.method,
    call.path,
    call.body,
    now.getTime(),
  );
  if (signature !== 'ok') return { ...noFill(signature, now, 401), ...who };
  const signed = { ...who, siteId: site.id };
  // 5. The bundle must be the store's (R5); replaces the web domain check.
  if (!site.app.bundleId || request.app.bundle !== site.app.bundleId)
    return { ...noFill('app_mismatch', now), ...signed };

  await countServe('request', now);
  // 6. Traffic checks (G13), the emulator rule (F2) and the limits (F3).
  const block = trafficBlock(snapshot, {
    ip: call.ip,
    userAgent: call.userAgent,
    webdriver: false,
    headless: false,
  });
  if (block) return { ...noFill(block, now), ...signed };
  if (request.device.emu && snapshot.fraud.blockEmulators && !request.test)
    return { ...noFill('emulator', now), ...signed };
  if ((await countIpRequest(ipHash, now)) > snapshot.fraud.maxAdRequestsPerIpPerMinute)
    return { ...noFill('ip_rate_limit', now), ...signed };
  const person = appPersonKey(site.id, request.install);
  if ((await countInstallRequest(person, now)) > snapshot.fraud.maxAdRequestsPerInstallPerMinute)
    return { ...noFill('install_rate_limit', now), ...signed };
  if ((await countIpInstall(ipHash, person, now)) > snapshot.fraud.maxNewInstallsPerIpPerHour)
    return { ...noFill('install_churn', now), ...signed };

  const selfTraffic = snapshot.publisherIpHashes.get(site.publisherId)?.has(ipHash) === true;
  const base: TokenBase = {
    ...baseOf(site, unit, person),
    ...(selfTraffic ? { o: 1 as const } : {}),
  };
  const native = unit.format === 'native' ? unit.native : null;
  if (unit.format === 'native' && (!native || !snapshot.business.nativeAdsEnabled))
    return { ...noFill(native ? 'native_disabled' : 'no_native_settings', now), ...signed };
  const nativeCount = native ? Math.min(request.count ?? native.count, native.count) : 1;

  // 7. Test mode (R11): test creatives for every format, also before approval.
  if (request.test)
    return {
      status: 200,
      reason: null,
      ...signed,
      body: testAnswer(
        testKindOf(unit),
        request,
        base,
        {
          sizes: unit.sizes,
          nativeCount,
          nativeLabel: native?.label ?? 'sponsored',
          interstitialMinInterval: unit.interstitial?.minIntervalSeconds ?? null,
          cpvViewSeconds: snapshot.business.cpvViewSeconds,
        },
        now,
      ),
    };
  // 8. Before approval only test ads show.
  if (site.testOnly) return { ...noFill('site_not_approved', now), ...signed };
  const unitRef = { unitId: unit.id, siteId: site.id, publisherId: site.publisherId };
  await countUnitServe('request', unitRef, now);

  // 9. Location (R9, F5), the visitor (R6) and the interests (R10).
  const point = await deviceLocation(site, person, request.loc, now);
  const ipLocation = await lookupIp(call.ip);
  let location: VisitorLocation = ipLocation;
  let devicePincode: string | null = null;
  if (point) {
    const place = await nearestPincode(point.lat, point.lng);
    devicePincode = place?.pincode ?? null;
    location = place
      ? {
          countryCode: 'IN',
          stateCode: place.stateCode,
          cityCode: place.cityCode,
          pincode: place.pincode,
          lat: point.lat,
          lng: point.lng,
        }
      : { ...ipLocation, lat: point.lat, lng: point.lng };
  }
  const page = resolveInterests({
    unitInterests: unit.interests,
    siteInterests: site.interests,
    primaryCategory: site.primaryCategory,
    secondaryCategory: site.secondaryCategory,
    pageMatches: [],
  });
  const interestRule = snapshot.business.interestTargetingEnabled;
  const visitor: Visitor = {
    location,
    device: deviceOf(request.device),
    languages: parseLanguages(request.device.lang, undefined),
    interests: page.interests,
  };

  // 10. Interstitial images: one size for this device (U4), on a copy of the unit.
  const interstitialImage = unit.interstitial && unit.format === 'banner';
  const pickUnit: SnapUnit = interstitialImage
    ? { ...unit, sizes: [interstitialSize(request.device)] }
    : unit;
  const slotWidth = !unit.interstitial && request.slot ? request.slot.w : null;
  const { picks, eligible } = await pickAds(
    { snapshot, site, unit: pickUnit, visitor, person, slotWidth, now, random, interestRule },
    nativeCount,
  );
  if (picks.length === 0)
    return { ...noFill(eligible === 0 ? 'no_eligible_ads' : 'no_budget', now), ...signed };

  const tokenBase: TokenBase = { ...base, ...(devicePincode ? { g: devicePincode } : {}) };
  const answer = buildPaidAnswer(snapshot, pickUnit, unit, picks, tokenBase, request, page, now);
  if (!answer)
    return { ...noFill(unit.format === 'video' ? 'no_video_file' : 'no_size', now), ...signed };
  await countServe('filled', now);
  await countUnitServe('filled', unitRef, now);
  return { status: 200, reason: null, ...signed, body: answer };
}

/** The answer of a paid pick (R3): banner, video or native cards, with the app rules. */
function buildPaidAnswer(
  snapshot: ServingSnapshot,
  pickUnit: SnapUnit,
  unit: SnapUnit,
  picks: PickedAd[],
  base: TokenBase,
  request: SdkAdRequest,
  page: ReturnType<typeof resolveInterests>,
  now: Date,
): SdkFill | null {
  const interestRule = snapshot.business.interestTargetingEnabled;
  const common = {
    fill: true as const,
    kind: 'paid' as const,
    expiresInSeconds: APP_RULES.adExpirySeconds,
    serverTime: now.getTime(),
  };
  const cpvViewSeconds = snapshot.business.cpvViewSeconds;
  if (unit.format === 'native' && unit.native) {
    const ads = picks.map((pick) =>
      nativeCardOf(
        pick,
        paidToken(base, pick, 'native:in_feed', newImpressionId(), page, interestRule),
      ),
    );
    return {
      ...common,
      format: 'native',
      token: null,
      clickUrl: null,
      native: { label: unit.native.label, ads },
      rules: { viewableMs: VIEWABLE_MS.native, minVisiblePercent: MIN_VISIBLE, cpvViewSeconds },
    };
  }
  const pick = picks[0]!;
  const interstitial = unit.interstitial;
  if (unit.format === 'video') {
    const video = pick.ad.video;
    const file = video ? appRendition(video.renditions, request.device.conn) : null;
    if (!video || !file) return null;
    const token = paidToken(
      base,
      pick,
      interstitial ? 'interstitial:video' : `${String(file.width)}x${String(file.height)}`,
      base.i,
      page,
      interestRule,
    );
    return {
      ...common,
      format: 'video',
      token,
      clickUrl: clickUrlFor(token),
      video: {
        url: file.url,
        mime: 'video/mp4',
        width: file.width || video.width,
        height: file.height || video.height,
        durationMs: video.durationMs,
        posterUrl: video.posterUrl,
        skippable: video.skippable,
        skipAfterSeconds: video.skipAfterSeconds,
        ctaText: video.ctaText,
      },
      rules: { viewableMs: VIEWABLE_MS.video, minVisiblePercent: MIN_VISIBLE, cpvViewSeconds },
      ...(interstitial
        ? {
            interstitial: {
              closeAfterMs: videoCloseAfterMs(video),
              minIntervalSeconds: interstitial.minIntervalSeconds,
            },
          }
        : {}),
    };
  }
  const slotWidth = !interstitial && request.slot ? request.slot.w : null;
  const creative = creativeOf(pick.ad, pickUnit, slotWidth);
  if (!creative || !('banner' in creative) || !creative.banner) return null;
  const token = paidToken(
    base,
    pick,
    interstitial ? `interstitial:${creative.size}` : creative.size,
    base.i,
    page,
    interestRule,
  );
  return {
    ...common,
    format: 'banner',
    token,
    clickUrl: clickUrlFor(token),
    banner: creative.banner,
    rules: { viewableMs: VIEWABLE_MS.banner, minVisiblePercent: MIN_VISIBLE, cpvViewSeconds },
    ...(interstitial
      ? {
          interstitial: {
            closeAfterMs: APP_RULES.interstitialImageCloseAfterMs,
            minIntervalSeconds: interstitial.minIntervalSeconds,
          },
        }
      : {}),
  };
}
