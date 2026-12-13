/**
 * Builds the files of the SDK contract v1 (SDK-01, plan 15 C2, C3) from the Zod schemas in
 * `src/schemas/sdk.ts`: JSON Schemas and test vectors under `sdks/contract/v1`. The export script
 * writes them; `sdkContract.test.ts` builds them again and fails when the committed files differ.
 * `openapi.yaml` is written by hand and only `$ref`s the schema files.
 */
import { createHash, createHmac } from 'node:crypto';

import { format } from 'prettier';
import { z } from 'zod';

import { APP_RULES, SDK_CONTRACT_VERSION } from '../src/constants/apps';
import {
  SDK_AD_ERROR_CODES,
  SDK_CONTRACT_SCHEMAS,
  SDK_ERROR_CODES,
  SDK_EVENT_TYPES,
  SDK_HEADERS,
  SDK_PATHS,
  roundCoordinate,
  sdkSigningString,
  sdkUserAgent,
  viewableAtMs,
} from '../src/schemas/sdk';

/** Where the files go, from the repository root. */
export const CONTRACT_DIR = 'sdks/contract/v1';

/** A key for the signature vectors: not a real key (low entropy on purpose). */
export const VECTOR_KEY = 'testkeytestkeytestkeytestkeytestkeytestkey'; // gitleaks:allow -- vector key

const INSTALL = '3f1c2a7e-9b4d-4c1e-8f2a-6d5b4c3a2e1f';
const device = {
  os: 'android',
  osVersion: '14',
  type: 'phone',
  screen: { w: 411, h: 914 },
  orientation: 'portrait',
  lang: ['en-IN', 'hi-IN'],
  conn: 'wifi',
  emu: false,
  root: false,
} as const;
const app = { id: 'Ab3dEf6hIj9k', bundle: 'com.example.cricket', version: '4.2.0' };
const sdk = { platform: 'android', version: '1.0.0' } as const;
const SERVER_TIME = 1_765_000_000_000;
const TOKEN = 'eyJpIjoiZXhhbXBsZSJ9.c2lnbmF0dXJlLW9mLWV4YW1wbGU'; // gitleaks:allow
const CLICK = `https://ads.adspherio.com/ad/v1/click?t=${TOKEN}`;
const rules = (viewableMs: number) => ({
  viewableMs,
  minVisiblePercent: APP_RULES.minVisiblePercent,
  cpvViewSeconds: 10,
});
const filled = {
  fill: true,
  kind: 'paid',
  expiresInSeconds: APP_RULES.adExpirySeconds,
  serverTime: SERVER_TIME,
} as const;

const requests = {
  valid: [
    {
      name: 'banner',
      body: {
        v: 1,
        app,
        unit: 'Unit12345678',
        sdk,
        device,
        install: INSTALL,
        slot: { w: 320, h: 50 },
      },
    },
    {
      name: 'native with count, location and test mode',
      body: {
        v: 1,
        app,
        unit: 'Unit12345678',
        sdk: { platform: 'ios', version: '1.0.0' },
        device: {
          ...device,
          os: 'ios',
          osVersion: '18.2',
          type: 'tablet',
          orientation: 'landscape',
        },
        install: INSTALL,
        count: 2,
        loc: { lat: 19.08, lng: 72.88, ageS: 120 },
        test: true,
      },
    },
    {
      name: 'public test ids',
      body: {
        v: 1,
        app: { ...app, id: 'adsp-test-app' },
        unit: 'adsp-test-interstitial',
        sdk,
        device,
        install: INSTALL,
      },
    },
  ],
  invalid: [
    {
      name: 'wrong contract version',
      body: { v: 2, app, unit: 'Unit12345678', sdk, device, install: INSTALL },
    },
    {
      name: 'install is not a UUID v4',
      body: { v: 1, app, unit: 'Unit12345678', sdk, device, install: 'abc' },
    },
    {
      name: 'more than 4 native ads',
      body: { v: 1, app, unit: 'Unit12345678', sdk, device, install: INSTALL, count: 5 },
    },
    {
      name: 'device type is not phone or tablet',
      body: {
        v: 1,
        app,
        unit: 'Unit12345678',
        sdk,
        device: { ...device, type: 'tv' },
        install: INSTALL,
      },
    },
    { name: 'unit missing', body: { v: 1, app, sdk, device, install: INSTALL } },
  ],
};

const responses = {
  banner: {
    ...filled,
    format: 'banner',
    token: TOKEN,
    clickUrl: CLICK,
    banner: {
      url: 'https://cdn.adspherio.com/creatives/a.png',
      width: 320,
      height: 50,
      alt: 'Diwali sale',
    },
    rules: rules(1_000),
  },
  interstitialImage: {
    ...filled,
    format: 'banner',
    token: TOKEN,
    clickUrl: CLICK,
    banner: { url: 'https://cdn.adspherio.com/creatives/b.png', width: 320, height: 480, alt: '' },
    rules: rules(1_000),
    interstitial: { closeAfterMs: APP_RULES.interstitialImageCloseAfterMs, minIntervalSeconds: 60 },
  },
  interstitialVideo: {
    ...filled,
    format: 'video',
    token: TOKEN,
    clickUrl: CLICK,
    video: {
      url: 'https://cdn.adspherio.com/creatives/c-720p.mp4',
      mime: 'video/mp4',
      width: 1280,
      height: 720,
      durationMs: 15_000,
      posterUrl: 'https://cdn.adspherio.com/creatives/c.jpg',
      skippable: true,
      skipAfterSeconds: 5,
      ctaText: 'Shop now',
    },
    rules: rules(2_000),
    interstitial: { closeAfterMs: 5_000, minIntervalSeconds: 60 },
  },
  native2: {
    ...filled,
    format: 'native',
    token: null,
    clickUrl: null,
    native: {
      label: 'sponsored',
      ads: [1, 2].map((n) => ({
        token: `${TOKEN}${String(n)}`,
        clickUrl: `${CLICK}${String(n)}`,
        headline: `Headline ${String(n)}`,
        body: 'Hand-woven sarees, up to 40% off.',
        brandName: 'Shree Fashion',
        ctaLabel: 'Shop now',
        imageUrl: `https://cdn.adspherio.com/native/${String(n)}-1200x628.jpg`,
        imageSmallUrl: `https://cdn.adspherio.com/native/${String(n)}-600x314.jpg`,
        squareUrl: null,
        logoUrl: 'https://cdn.adspherio.com/native/logo-96.png',
      })),
    },
    rules: rules(1_000),
  },
  video: {
    ...filled,
    format: 'video',
    token: TOKEN,
    clickUrl: CLICK,
    video: {
      url: 'https://cdn.adspherio.com/creatives/d.mp4',
      mime: 'video/mp4',
      width: 640,
      height: 360,
      durationMs: 10_000,
      posterUrl: null,
      skippable: false,
      skipAfterSeconds: 0,
      ctaText: null,
    },
    rules: rules(2_000),
  },
  noFill: { fill: false, reason: 'no_fill', serverTime: SERVER_TIME },
  clockSkew: { fill: false, reason: 'clock_skew', serverTime: SERVER_TIME },
};

function signatureCase(name: string, method: string, path: string, body: string, ts: number) {
  const bodySha256 = createHash('sha256').update(body).digest('hex');
  const signingString = sdkSigningString(ts, method, path, bodySha256);
  return {
    name,
    key: VECTOR_KEY,
    timestampMs: String(ts),
    method,
    path,
    body,
    bodySha256,
    signingString,
    signature: createHmac('sha256', Buffer.from(VECTOR_KEY, 'utf8'))
      .update(signingString)
      .digest('base64url'),
  };
}

const signatures = {
  algorithm:
    'base64url(HMAC-SHA256(key as UTF-8 bytes, ts + "\\n" + METHOD + "\\n" + path + "\\n" + lowercase hex SHA-256 of the body bytes)), no padding',
  headers: SDK_HEADERS,
  maxClockSkewMs: APP_RULES.maxClockSkewMs,
  cases: [
    signatureCase(
      'init',
      'POST',
      SDK_PATHS.init,
      JSON.stringify({ v: 1, app, sdk, device, install: INSTALL }),
      SERVER_TIME,
    ),
    signatureCase(
      'request',
      'POST',
      SDK_PATHS.request,
      JSON.stringify(requests.valid[0]!.body),
      SERVER_TIME + 1_234,
    ),
    signatureCase(
      'events with non-ASCII text',
      'POST',
      SDK_PATHS.events,
      JSON.stringify({
        v: 1,
        app: app.id,
        bundle: app.bundle,
        install: INSTALL,
        sdk,
        emu: false,
        root: false,
        e: [{ t: TOKEN, y: 'rendered' }],
        note: 'ऐप ₹',
      }),
      SERVER_TIME + 60_000,
    ),
    signatureCase('empty body', 'POST', SDK_PATHS.events, '', SERVER_TIME),
  ],
};

const locationRounding = {
  decimals: APP_RULES.locationDecimals,
  rule: 'round half away from zero: sign(x) * round(abs(x) * 100) / 100',
  cases: (
    [
      [19.07283, 72.88261],
      [28.65195, 77.23149],
      [12.975, 77.595],
      [12.344999, 77.005001],
      [-33.86785, 151.20732],
      [0.005, -0.005],
      [22.5, 88.3],
    ] as const
  ).map(([lat, lng]) => ({
    in: { lat, lng },
    out: { lat: roundCoordinate(lat), lng: roundCoordinate(lng) },
  })),
};

const userAgents = (
  [
    ['android', '1.0.0', '14', 'phone'],
    ['android', '1.0.0', '5.0', 'tablet'],
    ['ios', '1.0.0', '18.2', 'phone'],
    ['ios', '1.0.0', '15.0', 'tablet'],
  ] as const
).map(([platform, sdkVersion, osVersion, deviceType]) => ({
  platform,
  sdkVersion,
  osVersion,
  deviceType,
  userAgent: sdkUserAgent({ platform, sdkVersion, osVersion, deviceType }),
}));

/** Samples every 100 ms: `visible[i]` percent at `i * 100` ms. */
const repeat = (percent: number, count: number): number[] =>
  Array.from({ length: count }, () => percent);
const samples = (visible: number[], background: number[] = []) =>
  visible.map((percent, index) => ({
    tMs: index * 100,
    visiblePercent: percent,
    foreground: !background.includes(index),
  }));

const viewabilityCases = [
  { name: 'banner fully visible', requiredMs: 1_000, samples: samples(repeat(100, 15)) },
  { name: 'banner at exactly 50%', requiredMs: 1_000, samples: samples(repeat(50, 12)) },
  { name: 'banner at 49%', requiredMs: 1_000, samples: samples(repeat(49, 20)) },
  {
    name: 'banner scrolled away and back',
    requiredMs: 1_000,
    samples: samples([...repeat(100, 8), 20, ...repeat(100, 12)]),
  },
  {
    name: 'banner while the app goes to the background',
    requiredMs: 1_000,
    samples: samples(repeat(100, 25), [5, 6]),
  },
  { name: 'video 2 seconds', requiredMs: 2_000, samples: samples(repeat(80, 25)) },
  { name: 'video only 1.5 seconds', requiredMs: 2_000, samples: samples(repeat(100, 16)) },
].map((item) => ({
  ...item,
  minPercent: APP_RULES.minVisiblePercent,
  viewableAtMs: viewableAtMs(item.samples, item.requiredMs),
}));

const viewability = {
  rule: 'viewable at the first sample t with t - start >= requiredMs, where start is the first sample of an unbroken run of foreground samples with at least minPercent visible',
  cases: viewabilityCases,
};

const errorCodes = {
  contractVersion: SDK_CONTRACT_VERSION,
  serverReasons: SDK_ERROR_CODES,
  adErrors: SDK_AD_ERROR_CODES,
  eventTypes: SDK_EVENT_TYPES,
  paths: SDK_PATHS,
};

/** The JSON Schema of one contract schema, with an id and title. */
function jsonSchema(name: string, schema: z.ZodType): Record<string, unknown> {
  const generated = z.toJSONSchema(schema, {
    target: 'draft-2020-12',
    unrepresentable: 'throw',
    // Unknown fields are allowed both ways: SDKs and the server ignore them (forward compatible).
    io: 'input',
  });
  return {
    $id: `https://adspherio.com/sdk/contract/v1/${name}.schema.json`,
    title: `Adspherio SDK contract v1: ${name}`,
    ...generated,
  };
}

const json = (value: unknown) =>
  format(JSON.stringify(value, null, 2), { parser: 'json', printWidth: 100 });

/** Every generated file: path from the repository root → content. */
export async function buildSdkContractFiles(): Promise<Map<string, string>> {
  const files = new Map<string, string>();
  for (const [name, schema] of Object.entries(SDK_CONTRACT_SCHEMAS))
    files.set(`${CONTRACT_DIR}/${name}.schema.json`, await json(jsonSchema(name, schema)));
  const vectors = {
    'requests.json': requests,
    'responses.json': responses,
    'signatures.json': signatures,
    'location-rounding.json': locationRounding,
    'user-agent.json': userAgents,
    'viewability.json': viewability,
    'contract.json': errorCodes,
  };
  for (const [name, value] of Object.entries(vectors))
    files.set(`${CONTRACT_DIR}/vectors/${name}`, await json(value));
  return files;
}
