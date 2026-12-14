# Changelog

All notable changes to the Adspherio iOS SDK. The format is
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and the SDK follows
[semantic versioning](https://semver.org/). The Android SDK keeps the same version numbers.

## [Unreleased]

## [1.0.0] - not released yet

### Added

- `Adspherio.initialize(appId:appKey:config:)`, test mode and the public test ids.
- `BannerView` (320×50, 320×100, 300×250, 728×90), `InterstitialAd` (image and video),
  `NativeAdLoader`, `NativeAd`, `NativeAdView` with the required `AdLabelView`, and `VideoAdView`.
- SwiftUI: `AdspherioBanner`, `AdspherioVideo` and `AdspherioNativeContainer`.
- Signed requests (contract v1), an offline event queue, IAB mobile viewability, clicks in
  `SFSafariViewController`.
- `PrivacyInfo.xcprivacy`: no tracking; no IDFA, IDFV or ATT prompt.
- iOS 15 or later, Swift 6, no third-party dependencies.
