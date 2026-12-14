// The Adspherio iOS SDK: public entry points (plan 15 C4, S2; docs/sdk/design.md).
//
//     Adspherio.initialize(appId: "…", appKey: "…")
//     let banner = BannerView(unitId: "…", size: .banner320x50)
//     banner.load()
//
// No advertising id (IDFA), no IDFV, no ATT prompt, no WebView, no third-party code.
import UIKit

/// SDK-wide settings.
public struct AdspherioConfig: Sendable {
    /// Test ads for every format (`kind: test`), never billed, also before the app is approved.
    public var testMode: Bool
    /// Another ad server (local development). Used only in debug builds; release builds always
    /// talk to the production server over HTTPS.
    public var serverURL: URL?
    public var logLevel: LogLevel

    public init(testMode: Bool = false, serverURL: URL? = nil, logLevel: LogLevel = .warning) {
        self.testMode = testMode
        self.serverURL = serverURL
        self.logLevel = logLevel
    }
}

public enum LogLevel: Int, Sendable {
    case none = 0, error, warning, info, debug
}

@MainActor
public enum Adspherio {
    /// This SDK's version (semver, plan 15 D3).
    nonisolated public static let sdkVersion = "1.0.0"

    /// The public test app: always fills with test ads, needs no key, never billed (R11).
    nonisolated public static let testAppId = "adsp-test-app"

    /// Public test units that always fill (R11).
    public enum TestUnit {
        public static let banner = "adsp-test-banner"
        public static let interstitial = "adsp-test-interstitial"
        public static let native = "adsp-test-native"
        public static let video = "adsp-test-video"
    }

    /// Starts the SDK once, at app start. Cheap and asynchronous: ad loads wait for it (up to 3 s).
    /// - Parameters:
    ///   - appId: the app's public id from the panel (or `Adspherio.testAppId`).
    ///   - appKey: the app key from the panel (empty for the test app).
    public static func initialize(appId: String, appKey: String, config: AdspherioConfig = AdspherioConfig()) {
        Log.level.set(config.logLevel)
        if let current = SdkCore.shared {
            if current.appId == appId { return }
            Log.warning("Adspherio was initialised again with another app id: using the new one")
            current.stop()
        }
        let core = SdkCore(appId: appId, appKey: appKey, config: config)
        SdkCore.shared = core
        core.start()
    }

    public static var isInitialized: Bool { SdkCore.shared != nil }

    /// Makes a new random install id (for example when the person asks to reset their data).
    public static func resetInstallId() {
        SdkCore.shared?.resetInstallId()
    }
}

/// Why an ad did not load or show (C4). The codes are the same on Android and iOS.
public struct AdError: Error, Sendable, Equatable, CustomStringConvertible {
    public enum Code: String, Sendable, CaseIterable {
        case noFill = "no_fill"
        case network
        case timeout
        case invalidRequest = "invalid_request"
        case notInitialized = "not_initialized"
        case badUnit = "bad_unit"
        case appNotApproved = "app_not_approved"
        case tooSoon = "too_soon"
        case expired
        case appNotForeground = "app_not_foreground"
        case `internal`
    }

    public let code: Code
    public let message: String

    public init(_ code: Code, _ message: String = "") {
        self.code = code
        self.message = message
    }

    public var description: String { message.isEmpty ? code.rawValue : "\(code.rawValue): \(message)" }

    /// The app's view of a server reason (R22).
    static func fromServer(_ reason: String) -> AdError {
        switch reason {
        case "unknown_unit", "not_app_unit": return AdError(.badUnit, reason)
        case "site_not_approved": return AdError(.appNotApproved, "the app is not approved yet: use test mode")
        case "bad_request", "unknown_app", "app_mismatch", "bad_signature", "clock_skew", "apps_disabled":
            return AdError(.invalidRequest, reason)
        default: return AdError(.noFill, reason == "no_fill" ? "" : reason)
        }
    }
}

/// An ad object: `BannerView`, `InterstitialAd`, `NativeAd`, `NativeAdLoader` or `VideoAdView`.
@MainActor
public protocol AdspherioAd: AnyObject {
    var unitId: String { get }
}

/// Callbacks of every format, on the main thread. Every method has an empty default.
@MainActor
public protocol AdspherioAdDelegate: AnyObject {
    func adLoaded(_ ad: AdspherioAd)
    func adFailed(_ ad: AdspherioAd, error: AdError)
    func adShown(_ ad: AdspherioAd)
    func adClicked(_ ad: AdspherioAd)
    func adClosed(_ ad: AdspherioAd)
}

public extension AdspherioAdDelegate {
    func adLoaded(_ ad: AdspherioAd) {}
    func adFailed(_ ad: AdspherioAd, error: AdError) {}
    func adShown(_ ad: AdspherioAd) {}
    func adClicked(_ ad: AdspherioAd) {}
    func adClosed(_ ad: AdspherioAd) {}
}

/// Banner sizes for apps (plan 15 U2), in points.
public struct AdSize: Sendable, Equatable, Hashable {
    public let width: Int
    public let height: Int

    public static let banner320x50 = AdSize(width: 320, height: 50)
    public static let banner320x100 = AdSize(width: 320, height: 100)
    public static let mediumRectangle300x250 = AdSize(width: 300, height: 250)
    /// Tablets.
    public static let leaderboard728x90 = AdSize(width: 728, height: 90)

    public static let all: [AdSize] = [.banner320x50, .banner320x100, .mediumRectangle300x250, .leaderboard728x90]

    init(width: Int, height: Int) {
        self.width = width
        self.height = height
    }

    public var cgSize: CGSize { CGSize(width: width, height: height) }
}
