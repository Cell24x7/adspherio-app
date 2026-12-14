# Adspherio iOS SDK

Banner, interstitial, native and video ads for iOS apps (iOS 15 or later, Swift 6). No third-party
dependencies, no advertising identifier (IDFA), no IDFV, no tracking (ATT) prompt and no WebView.
The design and the server contract are in [docs/sdk/design.md](../../docs/sdk/design.md); what the
SDK collects is in [docs/sdk/privacy.md](../../docs/sdk/privacy.md).

## Install

Swift Package Manager (Xcode: File › Add Package Dependencies):
`https://github.com/adspherio/adspherio-ios`, product `Adspherio`.

CocoaPods:

```ruby
pod 'Adspherio', :git => 'https://github.com/adspherio/adspherio-ios.git', :tag => '1.0.0'
```

## Use

```swift
import Adspherio

// Once, at app start. The public test app always fills with test ads and needs no key.
Adspherio.initialize(appId: Adspherio.testAppId, appKey: "")

// Banner
let banner = BannerView(unitId: Adspherio.TestUnit.banner, size: .banner320x50)
banner.delegate = self
banner.load()

// Interstitial: at natural breaks, not in the first 10 seconds after the app opens
let interstitial = InterstitialAd.load(unitId: Adspherio.TestUnit.interstitial, delegate: self)
// … after adLoaded:
interstitial.show(from: viewController)

// Native: lay the ad out in your own views inside a NativeAdView with an AdLabelView
NativeAdLoader(unitId: Adspherio.TestUnit.native).load(count: 2) { result in … }

// Video
let video = VideoAdView(unitId: Adspherio.TestUnit.video)
video.load()

// SwiftUI
AdspherioBanner(unitId: Adspherio.TestUnit.banner)
AdspherioVideo(unitId: Adspherio.TestUnit.video)
AdspherioNativeContainer(ad: nativeAd) { /* your SwiftUI layout */ }
```

Replace the test ids with your app id, app key and unit ids from the publisher panel.
`AdspherioConfig(testMode: true)` shows test ads for your own units (never billed).

## Develop

| What                                 | Command                                                                                                   |
| ------------------------------------ | --------------------------------------------------------------------------------------------------------- |
| Build                                | `xcodebuild build -scheme Adspherio -destination 'generic/platform=iOS'`                                  |
| Tests (XCTest on a simulator)        | `xcodebuild test -scheme Adspherio -destination 'platform=iOS Simulator,name=iPhone 17'`                  |
| Size budget (arm64 release < 300 KB) | `scripts/size-check.sh`                                                                                   |
| CocoaPods                            | `pod lib lint Adspherio.podspec`                                                                          |
| Sample app                           | `open Sample/AdspherioSample.xcodeproj` (or `xcodebuild -project Sample/AdspherioSample.xcodeproj build`) |

The tests read the contract vectors from `../contract/v1` and skip them when the folder is missing
(the mirror repo). When the repo is in a folder the simulator cannot read without a macOS privacy
prompt (for example `~/Documents`), copy `sdks/contract` and `sdks/ios/Sources` elsewhere and pass
`TEST_RUNNER_ADSPHERIO_SDKS_DIR=<that sdks folder>` to `xcodebuild test`.

### Sample app

The sample uses the public test ids against `http://localhost:4000` by default
(`Sample/AdspherioSample/LocalConfig.example.plist`). To use the local demo app, copy that file to
`LocalConfig.plist` in the same folder (git-ignored, never committed) and fill in the iOS app id,
key and units that `pnpm --filter @adspherio/api db:seed:demo` prints. Launch arguments
`-screen banner|interstitial|native|video|swiftui` open a tab, `-autoshow YES` shows an
interstitial on its own. `Sample/project.yml` is the XcodeGen spec of the committed project.
