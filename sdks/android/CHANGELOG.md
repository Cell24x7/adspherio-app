# Changelog

All notable changes to the Adspherio Android SDK. The format is
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and the SDK follows
[semantic versioning](https://semver.org/). The iOS SDK keeps the same version numbers.

## [Unreleased]

## [1.0.0] - not released yet

### Added

- `Adspherio.initialize(context, appId, appKey, config)`, test mode and the public test ids.
- `BannerView` (320×50, 320×100, 300×250, 728×90), `InterstitialAd` (image and video),
  `NativeAdLoader`, `NativeAd`, `NativeAdView` with the required `AdLabelView`, and `VideoAdView`.
- Signed requests (contract v1), an offline event queue, IAB mobile viewability, clicks in Custom
  Tabs (only real taps count).
- No advertising id (GAID), no `AD_ID` permission and no WebView.
- Android 5.0 (API 21) or later, no runtime dependency but the Kotlin standard library, release AAR
  under 150 KB.
