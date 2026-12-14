// Interstitial rules (plan 15 R13), real taps only (F6), the privacy manifest and what the SDK
// must never use (C12, S8, F7, F8), devices and URLs.
import CoreLocation
import UIKit
import XCTest

@testable import Adspherio

final class InterstitialRulesTests: XCTestCase {
    private func check(now: TimeInterval, loadedAt: TimeInterval = 100, foreground: Bool = true, startedAt: TimeInterval = 0, last: TimeInterval? = nil, interval: Int = 60) -> AdError.Code? {
        InterstitialRules.check(
            now: now, loadedAt: loadedAt, expiresInSeconds: 3_300, foreground: foreground,
            startedAt: startedAt, lastShownAt: last, minIntervalSeconds: interval)
    }

    func testShowRules() {
        XCTAssertNil(check(now: 200))
        XCTAssertEqual(check(now: 200, foreground: false), .appNotForeground)
        XCTAssertEqual(check(now: 9.9, loadedAt: 1, startedAt: 0), .tooSoon, "within 10 s of the app opening")
        XCTAssertNil(check(now: 10, loadedAt: 1, startedAt: 0))
        XCTAssertEqual(check(now: 200, last: 150, interval: 60), .tooSoon)
        XCTAssertNil(check(now: 210, last: 150, interval: 60))
        XCTAssertEqual(check(now: 100 + 3_300), .expired, "dropped after 55 minutes")
        XCTAssertNil(check(now: 100 + 3_299))
    }

    private func answer(_ value: [String: Any]) throws -> AdResponseBody {
        try XCTUnwrap(AdResponseBody(json: value))
    }

    func testCloseButtonTiming() throws {
        XCTAssertEqual(InterstitialRules.closeAfterMs(try answer(Fixtures.banner(width: 320, height: 480, interstitial: ["closeAfterMs": 2_000, "minIntervalSeconds": 30]))), 2_000)
        XCTAssertEqual(InterstitialRules.closeAfterMs(try answer(Fixtures.banner(width: 320, height: 480))), 2_000, "images: 2 s by default")
        XCTAssertEqual(InterstitialRules.closeAfterMs(try answer(Fixtures.video())), 5_000, "video: the skip time")
        XCTAssertEqual(InterstitialRules.closeAfterMs(try answer(Fixtures.video(interstitial: ["closeAfterMs": 60_000, "minIntervalSeconds": 30]))), 15_000, "never later than 15 s")
        var video = Fixtures.video()
        var file = video["video"] as! [String: Any]
        file["skippable"] = false
        video["video"] = file
        XCTAssertEqual(InterstitialRules.closeAfterMs(try answer(video)), 15_000, "not skippable: 15 s")
    }

    @MainActor
    func testShowFailsTooSoonAfterTheLastInterstitial() async throws {
        let core = TestCore.make(startedAt: Uptime.seconds - 60)
        StubProtocol.reset(Fixtures.standard { _, _ in
            .json(Fixtures.banner(width: 320, height: 480, interstitial: ["closeAfterMs": 2_000, "minIntervalSeconds": 30]))
        })
        let delegate = RecordingDelegate()
        let ad = InterstitialAd.load(unitId: "Inter1234567", delegate: delegate)
        let loaded = await waitUntil { delegate.loaded == 1 }
        XCTAssertTrue(loaded, "\(delegate.errors)")
        XCTAssertTrue(ad.isReady)
        core.lastInterstitialAt = Uptime.seconds - 5
        let presenter = UIViewController()
        ad.show(from: presenter)
        XCTAssertEqual(delegate.errors.last?.code, .tooSoon)
        XCTAssertEqual(delegate.shown, 0)
    }

    @MainActor
    func testShowFailsWithinTenSecondsOfLaunch() async {
        _ = TestCore.make(startedAt: Uptime.seconds - 2)
        StubProtocol.reset(Fixtures.standard { _, _ in .json(Fixtures.banner(width: 320, height: 480, interstitial: ["closeAfterMs": 2_000, "minIntervalSeconds": 30])) })
        let delegate = RecordingDelegate()
        let ad = InterstitialAd.load(unitId: "Inter1234567", delegate: delegate)
        _ = await waitUntil { delegate.loaded == 1 }
        ad.show(from: UIViewController())
        XCTAssertEqual(delegate.errors.last?.code, .tooSoon)
    }
}

@MainActor
final class ClickTests: XCTestCase {
    func testProgrammaticActionsAreNotClicks() {
        XCTAssertFalse(RealTap.isReal(nil as UIEvent?), "sendActions(for:) has no event")
        let recognizer = UITapGestureRecognizer()
        XCTAssertFalse(RealTap.isReal(recognizer), "a recognizer that did not end is not a tap")
    }

    func testNativeCallToActionIgnoresSendActions() {
        var opened: [URL] = []
        ClickOpener.handler = { url, _ in opened.append(url) }
        defer { ClickOpener.handler = nil }
        let window = makeWindow()
        let view = NativeAdView(frame: CGRect(x: 0, y: 0, width: 360, height: 300))
        let button = UIButton(type: .system)
        button.frame = CGRect(x: 10, y: 200, width: 120, height: 40)
        view.addSubview(button)
        view.callToActionView = button
        let label = AdLabelView(frame: CGRect(x: 8, y: 8, width: 80, height: 16))
        view.addSubview(label)
        view.adLabelView = label
        window.addSubview(view)
        let card = NativeCardBody(
            token: Fixtures.token, clickUrl: "https://ads.adspherio.com/ad/v1/click?t=x", headline: "H", body: "B",
            brandName: "Brand", ctaLabel: "Shop now", imageUrl: "", imageSmallUrl: "", squareUrl: nil, logoUrl: "")
        let ad = NativeAd(
            unitId: "Unit12345678", card: card, label: "ad", rules: nil,
            clickURL: URL(string: "https://ads.adspherio.com/ad/v1/click?t=x"), image: nil, logo: nil,
            expiresInSeconds: 3_300)
        let delegate = RecordingDelegate()
        ad.delegate = delegate
        view.setNativeAd(ad)
        XCTAssertEqual(button.title(for: .normal), "Shop now")
        XCTAssertEqual(label.text, "Ad")
        // What `sendActions(for: .touchUpInside)` does from code: the action with no touch event.
        _ = view.perform(NSSelectorFromString("ctaTapped:forEvent:"), with: button, with: nil)
        XCTAssertTrue(opened.isEmpty, "a click from code is ignored")
        XCTAssertEqual(delegate.clicked, 0)
        view.userTapped()  // what a real SwiftUI tap does
        XCTAssertEqual(opened.count, 1)
        XCTAssertEqual(delegate.clicked, 1)
        view.viewabilityTracker?.stop()
    }

    func testClicksAreAtLeastASecondApart() {
        var gap = ClickGap()
        XCTAssertTrue(gap.allow(now: 100))
        XCTAssertFalse(gap.allow(now: 100.5), "a second click within 1 s is ignored")
        XCTAssertFalse(gap.allow(now: 100.99))
        XCTAssertTrue(gap.allow(now: 101))
        XCTAssertFalse(gap.allow(now: 101.2), "the gap counts from the last allowed click")
    }

    func testNativeCardClicksAreAtLeastASecondApart() {
        var opened: [URL] = []
        ClickOpener.handler = { url, _ in opened.append(url) }
        defer { ClickOpener.handler = nil }
        let card = NativeCardBody(
            token: Fixtures.token, clickUrl: "https://ads.adspherio.com/ad/v1/click?t=x", headline: "H", body: "B",
            brandName: "Brand", ctaLabel: "Shop now", imageUrl: "", imageSmallUrl: "", squareUrl: nil, logoUrl: "")
        let ad = NativeAd(
            unitId: "Unit12345678", card: card, label: "ad", rules: nil,
            clickURL: URL(string: "https://ads.adspherio.com/ad/v1/click?t=x"), image: nil, logo: nil,
            expiresInSeconds: 3_300)
        let delegate = RecordingDelegate()
        ad.delegate = delegate
        ad.markShown()
        ad.click(from: nil)
        ad.click(from: nil)
        XCTAssertEqual(opened.count, 1)
        XCTAssertEqual(delegate.clicked, 1)
    }

    func testClickURLsFollowTheTransportRule() {
        XCTAssertNotNil(URLPolicy.allowed("https://ads.adspherio.com/ad/v1/click?t=x", serverIsHttp: false))
        XCTAssertNil(URLPolicy.allowed("http://ads.adspherio.com/ad/v1/click?t=x", serverIsHttp: false))
        XCTAssertNotNil(URLPolicy.allowed("http://localhost:4000/ad/v1/click?t=x", serverIsHttp: true))
        XCTAssertNil(URLPolicy.allowed("javascript:alert(1)", serverIsHttp: true))
        XCTAssertNil(URLPolicy.allowed("file:///etc/passwd", serverIsHttp: true))
        XCTAssertNil(URLPolicy.allowed(nil, serverIsHttp: true))
    }

    func testTopViewControllerFollowsPresentedControllers() {
        let root = UINavigationController(rootViewController: UIViewController())
        XCTAssertTrue(ClickOpener.topViewController(from: root) === root.visibleViewController)
        let tabs = UITabBarController()
        let first = UIViewController()
        tabs.viewControllers = [first]
        XCTAssertTrue(ClickOpener.topViewController(from: tabs) === first)
    }
}

final class PrivacyTests: XCTestCase {
    private func manifest() throws -> [String: Any] {
        let url = try XCTUnwrap(SdkResources.privacyManifestURL, "PrivacyInfo.xcprivacy is in the package resources")
        let data = try Data(contentsOf: url)
        return try XCTUnwrap(try PropertyListSerialization.propertyList(from: data, format: nil) as? [String: Any])
    }

    func testPrivacyManifest() throws {
        let plist = try manifest()
        XCTAssertEqual(plist["NSPrivacyTracking"] as? Bool, false)
        XCTAssertEqual((plist["NSPrivacyTrackingDomains"] as? [String])?.count, 0)
        let collected = try XCTUnwrap(plist["NSPrivacyCollectedDataTypes"] as? [[String: Any]])
        var purposes: [String: [String]] = [:]
        for item in collected {
            let type = try XCTUnwrap(item["NSPrivacyCollectedDataType"] as? String)
            XCTAssertEqual(item["NSPrivacyCollectedDataTypeLinked"] as? Bool, false, type)
            XCTAssertEqual(item["NSPrivacyCollectedDataTypeTracking"] as? Bool, false, type)
            purposes[type] = item["NSPrivacyCollectedDataTypePurposes"] as? [String]
        }
        let ads = "NSPrivacyCollectedDataTypePurposeThirdPartyAdvertising"
        XCTAssertEqual(purposes["NSPrivacyCollectedDataTypeAdvertisingData"], [ads])
        XCTAssertEqual(purposes["NSPrivacyCollectedDataTypeProductInteraction"], [ads])
        XCTAssertEqual(purposes["NSPrivacyCollectedDataTypeDeviceID"], ["NSPrivacyCollectedDataTypePurposeAppFunctionality", ads])
        XCTAssertEqual(purposes["NSPrivacyCollectedDataTypeCoarseLocation"], [ads])
        XCTAssertEqual(purposes.count, 4)
        let apis = try XCTUnwrap(plist["NSPrivacyAccessedAPITypes"] as? [[String: Any]])
        XCTAssertEqual(apis.count, 1)
        XCTAssertEqual(apis.first?["NSPrivacyAccessedAPIType"] as? String, "NSPrivacyAccessedAPICategorySystemBootTime")
        XCTAssertEqual(apis.first?["NSPrivacyAccessedAPITypeReasons"] as? [String], ["35F9.1"])
    }

    /// F7, F8, S7, S8, S9: no advertising id, IDFV, ATT, WebView, UserDefaults, Keychain, location
    /// prompts or location updates anywhere in the SDK's code.
    func testTheSourceNeverUsesForbiddenAPIs() throws {
        let directory = Vectors.sourcesDirectory
        guard FileManager.default.fileExists(atPath: directory.path) else { throw XCTSkip("sources not found") }
        let forbidden = [
            "advertisingIdentifier", "ASIdentifierManager", "AdSupport", "identifierForVendor",
            "AppTrackingTransparency", "ATTrackingManager", "WKWebView", "WebKit", "UIWebView",
            "UserDefaults", "SecItemAdd", "SecItemCopyMatching", "requestWhenInUseAuthorization",
            "requestAlwaysAuthorization", "startUpdatingLocation", "requestLocation", "setCategory",
            "modificationDate", "creationDate", "UIDevice.current.model", "utsname",
        ]
        let files = FileManager.default.enumerator(at: directory, includingPropertiesForKeys: nil)?
            .compactMap { $0 as? URL }.filter { $0.pathExtension == "swift" } ?? []
        XCTAssertGreaterThan(files.count, 10)
        for file in files {
            let text = try String(contentsOf: file, encoding: .utf8)
                .split(separator: "\n").filter { !$0.trimmingCharacters(in: .whitespaces).hasPrefix("//") }
                .joined(separator: "\n")
            for word in forbidden {
                XCTAssertFalse(text.contains(word), "\(file.lastPathComponent) uses \(word)")
            }
        }
    }
}

@MainActor
final class DeviceTests: XCTestCase {
    func testDeviceBodyFollowsTheContract() {
        let device = DeviceInfo.current()
        XCTAssertEqual(device.os, "ios")
        XCTAssertTrue(ContractCheck.isValid(device))
        XCTAssertTrue(device.emu, "the tests run on the simulator")
        XCTAssertFalse(device.root, "the simulator is never jailbroken")
        XCTAssertLessThanOrEqual(device.lang.count, 10)
    }

    func testJailbreakSignalsAreOnlySignals() {
        XCTAssertFalse(FraudSignals.isJailbroken { _ in true }, "never on the simulator")
        XCTAssertTrue(FraudSignals.jailbreakPaths.contains("/Applications/Cydia.app"))
    }

    func testLanguagesAtMostTen() {
        let many = (0..<15).map { "en-\($0)" } + [String(repeating: "x", count: 40)]
        XCTAssertEqual(DeviceInfo.languages(many).count, 10)
    }

    func testLocationIsRoundedAndOnlyWhenRecent() {
        let now = Date()
        let fix = CLLocationShim.make(lat: 19.07283, lng: 72.88261, age: 120, now: now)
        let body = LocationReader.body(for: fix, now: now)
        XCTAssertEqual(body?.lat, 19.07)
        XCTAssertEqual(body?.lng, 72.88)
        XCTAssertEqual(body?.ageS, 120)
        XCTAssertNil(LocationReader.body(for: CLLocationShim.make(lat: 19, lng: 72, age: 31 * 60, now: now), now: now), "older than 30 minutes")
        XCTAssertNil(LocationReader.current(enabled: false), "not without the publisher's switch")
    }
}

enum CLLocationShim {
    static func make(lat: Double, lng: Double, age: TimeInterval, now: Date) -> CLLocation {
        CLLocation(
            coordinate: CLLocationCoordinate2D(latitude: lat, longitude: lng), altitude: 0,
            horizontalAccuracy: 100, verticalAccuracy: 100, timestamp: now.addingTimeInterval(-age))
    }
}
