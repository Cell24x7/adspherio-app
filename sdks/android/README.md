# Adspherio Android SDK

Banner, interstitial, native and video ads for Android apps (Android 5.0, API 21, or later). No
runtime dependency but the Kotlin standard library, no advertising id (GAID), no `AD_ID`
permission and no WebView. The design and the server contract are in
[docs/sdk/design.md](../../docs/sdk/design.md); what the SDK collects is in
[docs/sdk/privacy.md](../../docs/sdk/privacy.md).

## Install

Gradle (Kotlin DSL), from Maven Central:

```kotlin
dependencies {
    implementation("com.adspherio:sdk:1.0.0")
}
```

## Use

```kotlin
import com.adspherio.sdk.Adspherio

// Once, in Application.onCreate. The public test app always fills with test ads and needs no key.
Adspherio.initialize(this, Adspherio.TestIds.APP, "")

// Banner
val banner = BannerView(context, Adspherio.TestIds.BANNER, AdSize.BANNER_320x50)
banner.listener = object : AdListener { override fun onLoaded() { /* … */ } }
banner.load()
// … in onDestroy:
banner.destroy()

// Interstitial: at natural breaks, not in the first 10 seconds after the app opens
InterstitialAd.load(context, Adspherio.TestIds.INTERSTITIAL, object : InterstitialAdListener {
    override fun onLoaded(ad: InterstitialAd) { ad.show(activity) }
})

// Native: lay the ad out in your own views inside a NativeAdView with an AdLabelView
NativeAdLoader(context, Adspherio.TestIds.NATIVE).load(2, object : NativeAdLoadListener {
    override fun onLoaded(ads: List<NativeAd>) { /* nativeAdView.setNativeAd(ads[0]) */ }
})

// Video
val video = VideoAdView(context, Adspherio.TestIds.VIDEO)
video.load()
```

Replace the test ids with your app id, app key and unit ids from the publisher panel.
`AdspherioConfig(testMode = true)` shows test ads for your own units (never billed).

## Develop

Run from `sdks/android` (JDK 21; the Android SDK path in `local.properties`, git-ignored).

| What                                       | Command                                                                                            |
| ------------------------------------------ | -------------------------------------------------------------------------------------------------- |
| Unit tests (Robolectric, contract vectors) | `./gradlew :adspherio:testDebugUnitTest`                                                           |
| Instrumented tests (emulator or device)    | `./gradlew :adspherio:connectedDebugAndroidTest`                                                   |
| Public API check                           | `./gradlew :adspherio:apiCheck` (after a deliberate change: `:adspherio:apiDump`, commit the file) |
| Lint                                       | `./gradlew :adspherio:lint :sample:lint`                                                           |
| Release AAR size (< 150 KB)                | `./gradlew :adspherio:checkAarSize`                                                                |
| Publish to `~/.m2` (to try it in an app)   | `./gradlew :adspherio:publishToMavenLocal`                                                         |
| Sample app                                 | `./gradlew :sample:installDebug`                                                                   |
| R8 release smoke test                      | `./gradlew :sample:assembleRelease && scripts/smoke-release-sample.sh`                             |

Releases go through the manual **SDK release** workflow ([docs/sdk/release.md](../../docs/sdk/release.md)).
Update the version in `adspherio/build.gradle.kts`, this changelog and `SDK_VERSIONS` in
`packages/shared` together, and keep it in step with the iOS SDK.

### Sample app

The sample uses the public test ids by default. To use the local demo app, copy
`sample/adspherio.local.properties.example` to `sample/adspherio.local.properties` (git-ignored,
never committed) and fill in the Android app id, key and units that
`pnpm --filter @adspherio/api db:seed:demo` (or `db:seed:apps` on a database seeded before the
apps) prints. The emulator reaches the local API at `http://10.0.2.2:4000`; turn off emulator
blocking only locally (the demo seeds do).
