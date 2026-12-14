// Every format against a stub ad server (plan 15 S10): signed init and requests, the clock-skew
// retry, errors, rendered and viewable events in the signed event batch, test mode.
import UIKit
import XCTest

@testable import Adspherio

@MainActor
final class FormatTests: XCTestCase {
    override func tearDown() async throws {
        SdkCore.shared?.stop()
        SdkCore.shared = nil
        ClickOpener.handler = nil
        AssistiveTech.isRunning = { UIAccessibility.isVoiceOverRunning || UIAccessibility.isSwitchControlRunning }
    }

    private func requestBodies() -> [[String: Any]] {
        StubProtocol.requests(Contract.Path.request).compactMap {
            try? JSONSerialization.jsonObject(with: $0.body) as? [String: Any]
        }
    }

    private func sentEvents() -> [(token: String, type: String, body: [String: Any])] {
        StubProtocol.requests(Contract.Path.events).flatMap { recorded -> [(String, String, [String: Any])] in
            guard let body = try? JSONSerialization.jsonObject(with: recorded.body) as? [String: Any] else { return [] }
            return (body["e"] as? [[String: Any]] ?? []).map { ($0["t"] as? String ?? "", $0["y"] as? String ?? "", body) }
        }
    }

    func testInitAndRequestsAreSignedAndFollowTheContract() async throws {
        StubProtocol.reset(Fixtures.standard { _, _ in .json(Fixtures.banner()) })
        let core = TestCore.make()
        let banner = BannerView(unitId: "Unit12345678", size: .banner320x50)
        let delegate = RecordingDelegate()
        banner.delegate = delegate
        banner.load()
        let loaded = await waitUntil { delegate.loaded == 1 }
        XCTAssertTrue(loaded, "\(delegate.errors)")
        for recorded in StubProtocol.requests(Contract.Path.initialize) + StubProtocol.requests(Contract.Path.request) {
            let ts = try XCTUnwrap(recorded.headers[Contract.Header.timestamp])
            XCTAssertEqual(
                recorded.headers[Contract.Header.signature],
                Signer.signature(key: testKey, timestampMs: ts, method: "POST", path: recorded.path, body: recorded.body))
            XCTAssertEqual(recorded.headers[Contract.Header.app], "Ab3dEf6hIj9k")
            XCTAssertTrue(recorded.headers["User-Agent"]?.hasPrefix("AdspherioSDK/1.0.0 (") == true)
        }
        let initBody = try XCTUnwrap(StubProtocol.requests(Contract.Path.initialize).first.flatMap {
            ContractJSON.object($0.body).flatMap(TestParse.initRequest)
        })
        XCTAssertTrue(ContractCheck.isValid(initBody))
        XCTAssertEqual(initBody.install, core.installId)
        let request = try XCTUnwrap(requestBodies().first)
        XCTAssertEqual(request["unit"] as? String, "Unit12345678")
        XCTAssertEqual(request["slot"] as? NSDictionary, ["w": 320, "h": 50])
        XCTAssertNil(request["test"], "no test flag outside test mode")
        XCTAssertNil(request["loc"], "no location unless init turned it on")
        XCTAssertEqual((request["app"] as? [String: Any])?["bundle"] as? String, "com.example.cricket")
        banner.destroy()
    }

    /// Flushes until `count` events have reached the stub server: a flush already on its way (the
    /// size or timer trigger) may still be sending on a slow machine (CI runners).
    private func flushUntilSent(_ core: SdkCore, count: Int, timeout: TimeInterval = 30) async {
        _ = await waitUntil(timeout: timeout) {
            if sentEvents().count < count {
                await core.events.flush(force: true)
                return false
            }
            return true
        }
    }

    func testBannerRendersBecomesViewableAndSendsSignedEvents() async throws {
        StubProtocol.reset(Fixtures.standard { _, _ in .json(Fixtures.banner()) })
        let core = TestCore.make()
        var opened: [URL] = []
        ClickOpener.handler = { url, _ in opened.append(url) }
        let window = makeWindow()
        let banner = BannerView(unitId: "Unit12345678", size: .banner320x50)
        let delegate = RecordingDelegate()
        banner.delegate = delegate
        window.addSubview(banner)
        banner.load()
        let shown = await waitUntil { delegate.shown == 1 }
        XCTAssertTrue(shown, "\(delegate.errors)")
        let viewable = await waitUntil(timeout: 4) { banner.viewabilityTracker?.isViewable == true }
        XCTAssertTrue(viewable)
        await flushUntilSent(core, count: 2)
        let events = sentEvents()
        XCTAssertEqual(events.map(\.type), ["rendered", "viewable"])
        XCTAssertEqual(Set(events.map(\.token)), [Fixtures.token])
        let body = try XCTUnwrap(events.first?.body)
        XCTAssertEqual(body["install"] as? String, core.installId)
        XCTAssertEqual(body["bundle"] as? String, "com.example.cricket")
        XCTAssertEqual(body["emu"] as? Bool, true)
        let eventCall = try XCTUnwrap(StubProtocol.requests(Contract.Path.events).first)
        let ts = try XCTUnwrap(eventCall.headers[Contract.Header.timestamp])
        XCTAssertEqual(
            eventCall.headers[Contract.Header.signature],
            Signer.signature(key: testKey, timestampMs: ts, method: "POST", path: Contract.Path.events, body: eventCall.body))
        XCTAssertEqual(body["sdk"] as? NSDictionary, ["platform": "ios", "version": Adspherio.sdkVersion])
        // accessibilityActivate() from app code is not a click (L4): only with VoiceOver or Switch
        // Control running.
        AssistiveTech.isRunning = { false }
        XCTAssertFalse(banner.accessibilityActivate())
        XCTAssertTrue(opened.isEmpty)
        XCTAssertEqual(delegate.clicked, 0)
        AssistiveTech.isRunning = { true }
        XCTAssertTrue(banner.accessibilityActivate())
        XCTAssertEqual(opened.first?.absoluteString, "\(Fixtures.server)/ad/v1/click?t=\(Fixtures.token)")
        XCTAssertEqual(delegate.clicked, 1)
        // At most one click a second (F6).
        XCTAssertTrue(banner.accessibilityActivate())
        XCTAssertEqual(opened.count, 1)
        XCTAssertEqual(delegate.clicked, 1)
        banner.destroy()
    }

    func testSqueezedBannerNeverViewable() async {
        StubProtocol.reset(Fixtures.standard { _, _ in .json(Fixtures.banner()) })
        _ = TestCore.make()
        let window = makeWindow()
        let banner = BannerView(unitId: "Unit12345678", size: .banner320x50)
        let delegate = RecordingDelegate()
        banner.delegate = delegate
        window.addSubview(banner)
        banner.frame = CGRect(x: 0, y: 0, width: 200, height: 30)  // under 90% of 320×50
        banner.load()
        _ = await waitUntil { delegate.shown == 1 }
        let viewable = await waitUntil(timeout: 1.6) { banner.viewabilityTracker?.isViewable == true }
        XCTAssertFalse(viewable)
        banner.destroy()
    }

    func testClockSkewIsFixedAndRetriedOnce() async {
        let calls = Locked(0)
        StubProtocol.reset { recorded in
            if recorded.path == Contract.Path.request {
                let count = calls.update { value -> Int in
                    value += 1
                    return value
                }
                if count == 1 { return .reply(.json(Fixtures.noFill("clock_skew"), status: 401)) }
                return .reply(.json(Fixtures.banner()))
            }
            return Fixtures.standard { _, _ in .json(Fixtures.banner()) }(recorded)
        }
        let core = TestCore.make()
        let delegate = RecordingDelegate()
        let banner = BannerView(unitId: "Unit12345678")
        banner.delegate = delegate
        banner.load()
        let loaded = await waitUntil { delegate.loaded == 1 }
        XCTAssertTrue(loaded, "\(delegate.errors)")
        XCTAssertEqual(calls.get(), 2)
        let stamps = StubProtocol.requests(Contract.Path.request).compactMap { $0.headers[Contract.Header.timestamp].flatMap(Int64.init) }
        XCTAssertEqual(stamps.count, 2)
        // The retry is signed with the server's clock (the fixture's serverTime, in 2025).
        XCTAssertLessThan(abs(stamps[1] - 1_765_000_000_000), 60_000)
        XCTAssertLessThan(core.client.clock.offset, 0)
        banner.destroy()
    }

    func testServerReasonsBecomeAppErrors() async {
        let cases: [(String, AdError.Code)] = [
            ("no_fill", .noFill), ("site_not_approved", .appNotApproved), ("unknown_unit", .badUnit),
            ("not_app_unit", .badUnit), ("app_mismatch", .invalidRequest), ("bad_signature", .invalidRequest),
            ("error", .noFill),
        ]
        for (reason, code) in cases {
            StubProtocol.reset(Fixtures.standard { _, _ in .json(Fixtures.noFill(reason)) })
            _ = TestCore.make()
            let delegate = RecordingDelegate()
            let banner = BannerView(unitId: "Unit12345678")
            banner.delegate = delegate
            banner.load()
            _ = await waitUntil { !delegate.errors.isEmpty }
            XCTAssertEqual(delegate.errors.first?.code, code, reason)
            XCTAssertEqual(StubProtocol.requests(Contract.Path.request).count, 1, "no retry on \(reason)")
        }
    }

    func testNetworkErrorRetriedOnceThenReported() async {
        StubProtocol.reset { recorded in
            if recorded.path == Contract.Path.request { return .networkError(.notConnectedToInternet) }
            return Fixtures.standard { _, _ in .json(Fixtures.banner()) }(recorded)
        }
        _ = TestCore.make()
        let delegate = RecordingDelegate()
        let banner = BannerView(unitId: "Unit12345678")
        banner.delegate = delegate
        banner.load()
        _ = await waitUntil { !delegate.errors.isEmpty }
        XCTAssertEqual(delegate.errors.first?.code, .network)
        XCTAssertEqual(StubProtocol.requests(Contract.Path.request).count, 2)
    }

    func testNotInitialized() {
        SdkCore.shared = nil
        let delegate = RecordingDelegate()
        let banner = BannerView(unitId: "Unit12345678")
        banner.delegate = delegate
        banner.load()
        XCTAssertEqual(delegate.errors.first?.code, .notInitialized)
        let loader = NativeAdLoader(unitId: "Unit12345678")
        var result: Result<[NativeAd], AdError>?
        loader.load(count: 2) { result = $0 }
        if case let .failure(error) = result { XCTAssertEqual(error.code, .notInitialized) } else { XCTFail("expected a failure") }
    }

    func testBadUnitIdFailsWithoutACall() async {
        StubProtocol.reset(Fixtures.standard { _, _ in .json(Fixtures.banner()) })
        _ = TestCore.make()
        let delegate = RecordingDelegate()
        let banner = BannerView(unitId: "no")
        banner.delegate = delegate
        banner.load()
        _ = await waitUntil { !delegate.errors.isEmpty }
        XCTAssertEqual(delegate.errors.first?.code, .badUnit)
        XCTAssertEqual(StubProtocol.requests(Contract.Path.request).count, 0)
    }

    func testNativeLoadsCardsWithImagesAndTracksEachOnItsOwn() async throws {
        StubProtocol.reset(Fixtures.standard { _, body in .json(Fixtures.native(count: body["count"] as? Int ?? 1)) })
        let core = TestCore.make()
        let loader = NativeAdLoader(unitId: "Native123456")
        var ads: [NativeAd] = []
        loader.load(count: 2) { result in ads = (try? result.get()) ?? [] }
        let loaded = await waitUntil { ads.count == 2 }
        XCTAssertTrue(loaded)
        XCTAssertEqual(requestBodies().first?["count"] as? Int, 2)
        XCTAssertEqual(ads.map(\.headline), ["Headline 1", "Headline 2"])
        XCTAssertNotNil(ads[0].image)
        XCTAssertNotNil(ads[0].logo)
        XCTAssertEqual(ads[0].label, "Sponsored")
        let window = makeWindow()
        let view = NativeAdView(frame: CGRect(x: 0, y: 0, width: 360, height: 300))
        let label = AdLabelView(frame: CGRect(x: 8, y: 8, width: 80, height: 16))
        view.addSubview(label)
        view.adLabelView = label
        window.addSubview(view)
        view.setNativeAd(ads[0])
        let viewable = await waitUntil(timeout: 4) { view.viewabilityTracker?.isViewable == true }
        XCTAssertTrue(viewable)
        await flushUntilSent(core, count: 2)
        let events = sentEvents()
        XCTAssertEqual(events.map(\.type), ["rendered", "viewable"])
        XCTAssertEqual(Set(events.map(\.token)), ["\(Fixtures.token)1"], "only the shown card")
    }

    func testInterstitialLoadsImageAndVideo() async {
        StubProtocol.reset(Fixtures.standard { unit, _ in
            unit == "InterVideo01"
                ? .json(Fixtures.video(interstitial: ["closeAfterMs": 5_000, "minIntervalSeconds": 30]))
                : .json(Fixtures.banner(width: 320, height: 480, interstitial: ["closeAfterMs": 2_000, "minIntervalSeconds": 30]))
        })
        _ = TestCore.make()
        let delegate = RecordingDelegate()
        let image = InterstitialAd.load(unitId: "InterImage01", delegate: delegate)
        let video = InterstitialAd.load(unitId: "InterVideo01", delegate: delegate)
        let loaded = await waitUntil { delegate.loaded == 2 }
        XCTAssertTrue(loaded, "\(delegate.errors)")
        XCTAssertTrue(image.isReady)
        XCTAssertTrue(video.isReady)
    }

    func testVideoViewLoadsAnMP4() async {
        StubProtocol.reset(Fixtures.standard { _, _ in .json(Fixtures.video()) })
        _ = TestCore.make()
        let delegate = RecordingDelegate()
        let view = VideoAdView(unitId: "Video1234567")
        view.delegate = delegate
        view.load()
        let loaded = await waitUntil { delegate.loaded == 1 }
        XCTAssertTrue(loaded, "\(delegate.errors)")
        XCTAssertEqual(view.aspectRatio, 640.0 / 360.0, accuracy: 0.001)
        XCTAssertNotNil(view.playbackView)
        view.destroy()
    }

    func testVideoEventsFollowThePlay() async throws {
        StubProtocol.reset(Fixtures.standard { _, _ in .json(Fixtures.video()) })
        let core = TestCore.make()
        let answer = try XCTUnwrap(AdResponseBody(json: Fixtures.video()))
        let playback = VideoPlaybackView(
            video: answer.video!, url: URL(string: "\(Fixtures.server)/video.mp4")!, events: AdEvents(token: answer.token),
            cpvViewSeconds: 10, showSkip: true)
        // Not playing: no events.
        playback.progress(0)
        XCTAssertFalse(playback.started)
        // Drive the progress as the periodic observer would, as if playing.
        var time = 0.0
        while time <= 10 {
            playback.progress(time, playing: true)
            time += 0.25
        }
        _ = await waitUntil { await core.events.count + StubProtocol.requests(Contract.Path.events).count > 0 && !core.hasPendingEvents }
        await core.events.flush(force: true)
        // A flush already on its way (the size or timer trigger) may still be sending on a slow
        // machine: wait until the events have reached the stub server.
        _ = await waitUntil(timeout: 30) {
            if !sentEvents().contains(where: { $0.type == "video_view" }) {
                await core.events.flush(force: true)
                return false
            }
            return true
        }
        let types = sentEvents().map(\.type)
        XCTAssertEqual(Array(types.prefix(2)), ["rendered", "video_start"])
        XCTAssertTrue(types.contains("video_q25") && types.contains("video_q50") && types.contains("video_q75"))
        XCTAssertTrue(types.contains("video_view"))
        let view = sentEvents().first { $0.type == "video_view" }
        let watched = ((view?.body["e"] as? [[String: Any]])?.first { $0["y"] as? String == "video_view" })?["w"] as? Double
        XCTAssertEqual(watched ?? 0, 10, accuracy: 0.5)
        playback.release()
    }

    func testTestModeSendsTheTestFlag() async {
        StubProtocol.reset(Fixtures.standard { _, _ in .json(Fixtures.banner()) })
        _ = TestCore.make(testMode: true)
        let delegate = RecordingDelegate()
        let banner = BannerView(unitId: Adspherio.TestUnit.banner)
        banner.delegate = delegate
        banner.load()
        _ = await waitUntil { delegate.loaded == 1 }
        XCTAssertEqual(requestBodies().first?["test"] as? Bool, true)
        XCTAssertEqual(requestBodies().first?["unit"] as? String, "adsp-test-banner")
    }

    func testPublicTestAppSendsNoSignature() async {
        StubProtocol.reset(Fixtures.standard { _, _ in .json(Fixtures.banner()) })
        _ = TestCore.make(appId: Adspherio.testAppId, key: "")
        let delegate = RecordingDelegate()
        let banner = BannerView(unitId: Adspherio.TestUnit.banner)
        banner.delegate = delegate
        banner.load()
        _ = await waitUntil { delegate.loaded == 1 }
        let call = StubProtocol.requests(Contract.Path.request).first
        XCTAssertNotNil(call)
        XCTAssertNil(call?.headers[Contract.Header.signature])
        XCTAssertEqual(call?.headers[Contract.Header.app], "adsp-test-app")
    }

    func testReleaseBuildsUseTheProductionServer() {
        let url = SdkCore.server(for: AdspherioConfig(serverURL: URL(string: "ftp://example.com")))
        XCTAssertEqual(url.absoluteString, "https://ads.adspherio.com")
        XCTAssertEqual(SdkCore.server(for: AdspherioConfig()).absoluteString, "https://ads.adspherio.com")
    }
}
