# Adspherio SDK design (Android and iOS)

**Covers:** SDK-01 (plan 15 C1–C12, K1–K13, S1–S11, R1–R22). The contract is version 1.
**Status:** contract and server done (M13 Batch 1); the Android SDK is Batch 2, the iOS SDK Batch 3.

The source of truth for every request and answer is `packages/shared/src/schemas/sdk.ts`. Its JSON
Schemas, an OpenAPI file and test vectors are in [`sdks/contract/v1`](../../sdks/contract/v1).
Run `pnpm --filter @adspherio/shared sdk:contract` after changing the contract and commit the
files; a test fails when they drift.

## 1. Principles

- **No third-party dependencies, no WebView.** Android: `HttpURLConnection`, `org.json`,
  `MediaPlayer` on a `TextureView`. iOS: `URLSession` (ephemeral), Codable, CryptoKit, `AVPlayer`.
  Creatives are drawn natively (images and MP4 video), so there is no HTML or JavaScript.
- **No advertising id, ever.** No GAID, IDFA or IDFV, no `AD_ID` permission, no ATT prompt, no
  device model or maker, no contacts, files or app list (F7). See [privacy.md](privacy.md).
- **Size budgets:** Android AAR under 150 KB, iOS arm64 binary under 300 KB (checked in CI).
- **Minimum OS:** Android minSdk 21, iOS 15.
- **Same API on both platforms** (C4), so the docs read the same.

## 2. Public API (C4, K3, S2)

| Concept      | Android (Kotlin)                                                           | iOS (Swift)                                                          |
| ------------ | -------------------------------------------------------------------------- | -------------------------------------------------------------------- |
| Start        | `Adspherio.initialize(context, appId, appKey, AdspherioConfig())`          | `Adspherio.initialize(appId:appKey:config:)`                         |
| Banner       | `BannerView(context, unitId, AdSize.BANNER_320x50)`, `load()`, `destroy()` | `BannerView(unitId:size:)`, `load()`                                 |
| Interstitial | `InterstitialAd.load(context, unitId, listener)` → `show(activity)`        | `InterstitialAd.load(unitId:delegate:)` → `show(from:)`              |
| Native       | `NativeAdLoader(context, unitId).load(count, listener)` → `NativeAd`       | `NativeAdLoader(unitId:).load(count:)` → `NativeAd`                  |
| Native view  | `NativeAdView` with a required `AdLabelView`, then `setNativeAd(ad)`       | `NativeAdView` with a required `AdLabelView`                         |
| Video        | `VideoAdView(context, unitId)`                                             | `VideoAdView(unitId:)`                                               |
| Callbacks    | `onLoaded`, `onFailed(AdError)`, `onShown`, `onClicked`, `onClosed`        | `adLoaded`, `adFailed(_:error:)`, `adShown`, `adClicked`, `adClosed` |
| SwiftUI      | –                                                                          | `AdspherioBanner`, `AdspherioVideo`, `AdspherioNativeContainer`      |

`AdError` codes (both platforms): `no_fill`, `network`, `timeout`, `invalid_request`,
`not_initialized`, `bad_unit`, `app_not_approved`, `too_soon`, `expired`, `app_not_foreground`,
`internal` (`SDK_AD_ERROR_CODES`).

`NativeAd` gives `headline`, `body`, `brandName`, `callToAction`, `image`, `logo` and `label`. The
`AdLabelView` is required: the SDK writes "Sponsored" or "Ad" in it, and a native ad whose label is
not visible never becomes viewable.

## 3. The calls (R1–R4, R14, R21)

| Call                      | When                                                                                                 | Answer                                                                                              |
| ------------------------- | ---------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------- |
| `POST /ad/v1/app/init`    | once per app start, then every hour                                                                  | server time, `locationEnabled`, `testOnly`, `eventsFlushSeconds`, `refreshSeconds`, `minSdkWarning` |
| `POST /ad/v1/app/request` | every `load()`                                                                                       | an ad (`fill: true`) or `fill: false` with a reason                                                 |
| `POST /ad/v1/app/events`  | queued events, at least every 2 s                                                                    | always `204`                                                                                        |
| `GET /ad/v1/click?t=`     | a real tap: opened in the browser (Custom Tabs protocol on Android, `SFSafariViewController` on iOS) | redirect to the landing page                                                                        |

Ad loads wait for init (up to 3 s). Requests use `Content-Type: application/json`.

### Signing (R4)

Every call carries:

- `X-Adspherio-App`: the app's public id
- `X-Adspherio-Ts`: milliseconds since 1970, corrected by the offset learned from `serverTime`
- `X-Adspherio-Sig`: base64url (no padding) of HMAC-SHA256 with the **app key's UTF-8 bytes** as
  the key, over `ts + "\n" + METHOD + "\n" + path + "\n" + hex(sha256(body bytes))`

The server accepts any active key of the app within ±10 minutes. A wrong time gets `401` with
`reason: clock_skew` and `serverTime`: the SDK sets its offset and retries once. `vectors/signatures.json`
holds cases both SDKs must pass. The key is inside the app and can be pulled out by someone who
unpacks it; it stops replaying an app id from traffic in a bot, not a determined attacker (the
fraud rules do the rest).

### Request (R2)

`v`, `app {id, bundle, version}`, `unit`, `sdk {platform, version}`, `device {os, osVersion, type:
phone|tablet, screen {w,h} in dp/pt, orientation, lang (≤10), conn: wifi|cellular|unknown, emu,
root}`, `install` (UUID v4), and optionally `slot {w,h}`, `count` (native, 1–4), `loc {lat, lng,
ageS}`, `test`.

### Answer (R3)

`fill`, `kind` (`paid` or `test`), `format` (`banner`, `video`, `native`), `token`, `clickUrl`,
`banner` / `video` / `native`, `rules {viewableMs, minVisiblePercent, cpvViewSeconds}`,
`interstitial {closeAfterMs, minIntervalSeconds}` on interstitial units, `expiresInSeconds` (3,300)
and `serverTime`. Native answers carry 1–4 ads, each with its own `token` and `clickUrl`. Videos are
always H.264 MP4 (the smallest on `cellular`).

Reasons the SDK may see (R22): `bad_request`, `unknown_app`, `unknown_unit`, `not_app_unit`,
`app_mismatch`, `bad_signature`, `clock_skew`, `site_not_approved`, `apps_disabled`, `error`.
Everything else is `no_fill`. HTTP status: `400` bad request, `401` signature or clock, else `200`.

### Events (R14)

Body: `v`, `app`, `bundle`, `install`, `sdk`, `emu`, `root`, `e: [{t, y, w?}]` (1–20). Types:
`rendered`, `viewable`, `video_start`, `video_q25/q50/q75`, `video_complete`, `video_view`,
`video_skip`, `video_mute`, `video_unmute`, `ad_close`. Clicks are never sent here.

## 4. Behaviour

- **Viewability (R12):** banner, native and image interstitials: 50% of the pixels on screen for 1
  continuous second while the app is in the foreground; video: 50% for 2 continuous seconds of
  play. Sampled every 100 ms (`viewableAtMs` in shared, `vectors/viewability.json`).
- **Interstitials (R13):** `show()` fails with `too_soon` before `minIntervalSeconds` since the
  app's last interstitial, with `app_not_foreground` in the background, with `expired` after 55
  minutes, and within 10 seconds of the app opening. The close button shows after 2 s for images,
  at the skip time (never later than 15 s) for video. The server also marks an interstitial shown
  too soon as invalid.
- **Retries and offline (C6):** ad request timeout 5 s, one retry on a network error, none on
  no-fill. Events: one queue per app, sent at 10 events, every 2 s, or when the app goes to the
  background; retried with backoff (2 s doubling to 5 min) on network errors, 5xx and 429; kept in
  a small file (at most 200) and dropped after 55 minutes.
- **Threading (C7):** public APIs on the main thread, callbacks on the main thread, network and
  files on background threads. Swift UI types are `@MainActor` (Swift 6).
- **Lifecycle (C8):** views stop measuring when detached or in the background; `destroy()`
  releases them. Banners do not refresh on their own.
- **Clicks (F6):** only real taps (touch down and up inside the view on Android, gesture
  recognisers on iOS), never programmatic clicks.
- **Transport (F9):** HTTPS only in release builds, no certificate pinning. Clear-text only in the
  sample apps for `10.0.2.2` and `localhost`.
- **User-Agent (C5):** `AdspherioSDK/<v> (Linux; Android <x>; Mobile|Tablet)` and
  `AdspherioSDK/<v> (iPhone; CPU iPhone OS <x_y> like Mac OS X)` / `(iPad; CPU OS <x_y> like Mac OS X)`.
  Never `okhttp/…`, which bot lists flag.

## 5. Test mode and test ids (R11)

`AdspherioConfig(testMode = true)` sends `test: true`: every format answers a test creative
(`kind: test`), never billed, also before the app is approved. Public test ids that always fill
without an account or key: app `adsp-test-app`, units `adsp-test-banner`, `adsp-test-interstitial`,
`adsp-test-native` and `adsp-test-video`. Test images are PNGs (`/ad/v1/house/<size>.png?test=1`)
and the test video is `/ad/v1/test-ad/test-ad.mp4`.

## 6. Versions (D3, R20)

The SDKs follow semver and start at 1.0.0 together. The contract is `v1`; a breaking change is
`/ad/v2/app/*` and v1 is served for at least 24 months after it. `SDK_VERSIONS` in shared holds the
latest and the oldest supported version per platform; the panel warns about older versions, which
are never refused.
