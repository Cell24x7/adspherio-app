// Viewability with test windows (plan 15 R12, S5, F6): 50% for 1 s (banner, native) or 2 s of
// play (video), broken by scrolling away, hiding and the background; a squeezed banner and a
// native ad without a visible label never become viewable.
import UIKit
import XCTest

@testable import Adspherio

@MainActor
final class ViewabilityTests: XCTestCase {
    private var clock = 0
    private var foreground = true

    private func tracker(_ view: UIView, requiredMs: Int = 1_000, condition: @escaping @MainActor () -> Bool = { true }, fired: @escaping @MainActor () -> Void) -> ViewabilityTracker {
        ViewabilityTracker(
            view: view, requiredMs: requiredMs, condition: condition,
            foreground: { [unowned self] _ in foreground }, now: { [unowned self] in clock },
            onViewable: fired)
    }

    /// Samples every 100 ms for `ms`, returning when it fired (or nil).
    private func run(_ tracker: ViewabilityTracker, for ms: Int, fired: () -> Int?) -> Int? {
        let end = clock + ms
        while clock <= end {
            tracker.sample()
            if let at = fired() { return at }
            clock += 100
        }
        return nil
    }

    func testVisiblePercentClipsBySuperviewsAndWindow() {
        let window = makeWindow()
        let scroll = UIView(frame: CGRect(x: 0, y: 100, width: 400, height: 200))
        scroll.clipsToBounds = true
        window.addSubview(scroll)
        let ad = UIView(frame: CGRect(x: 0, y: 0, width: 320, height: 50))
        scroll.addSubview(ad)
        XCTAssertEqual(Visibility.percent(of: ad), 100)
        ad.frame.origin.y = 175  // half below the clipping view
        XCTAssertEqual(Visibility.percent(of: ad), 50)
        ad.frame.origin.y = 176
        XCTAssertEqual(Visibility.percent(of: ad), 48)
        ad.frame.origin.y = 400  // scrolled away
        XCTAssertEqual(Visibility.percent(of: ad), 0)
        ad.frame.origin.y = 0
        ad.alpha = 0
        XCTAssertEqual(Visibility.percent(of: ad), 0)
        ad.alpha = 1
        scroll.isHidden = true
        XCTAssertEqual(Visibility.percent(of: ad), 0)
        scroll.isHidden = false
        ad.removeFromSuperview()
        XCTAssertEqual(Visibility.percent(of: ad), 0, "not in a window")
        let offWindow = UIView(frame: CGRect(x: 380, y: 0, width: 40, height: 10))
        window.addSubview(offWindow)
        XCTAssertEqual(Visibility.percent(of: offWindow), 50, "clipped by the window")
    }

    func testBannerViewableAfterOneSecond() {
        let window = makeWindow()
        let ad = UIView(frame: CGRect(x: 0, y: 0, width: 320, height: 50))
        window.addSubview(ad)
        var firedAt: Int?
        let tracker = tracker(ad) { [unowned self] in firedAt = clock }
        XCTAssertEqual(run(tracker, for: 2_000) { firedAt }, 1_000)
        XCTAssertTrue(tracker.isViewable)
    }

    func testBrokenByScrollingAwayAndTheBackground() {
        let window = makeWindow()
        let ad = UIView(frame: CGRect(x: 0, y: 0, width: 320, height: 50))
        window.addSubview(ad)
        var firedAt: Int?
        let tracker = tracker(ad) { [unowned self] in firedAt = clock }
        XCTAssertNil(run(tracker, for: 800) { firedAt })  // 0…800 visible
        ad.frame.origin.y = 2_000  // scrolled away
        XCTAssertNil(run(tracker, for: 300) { firedAt })
        ad.frame.origin.y = 0
        let back = clock
        XCTAssertNil(run(tracker, for: 600) { firedAt })
        foreground = false  // to the background
        XCTAssertNil(run(tracker, for: 300) { firedAt })
        foreground = true
        let again = clock
        let fired = run(tracker, for: 2_000) { firedAt }
        XCTAssertEqual(fired, again + 1_000, "a new continuous second after coming back (scrolled back at \(back))")
    }

    func testFortyNinePercentNeverFires() {
        let window = makeWindow(width: 400, height: 100)
        let ad = UIView(frame: CGRect(x: 0, y: 75.5, width: 320, height: 50))  // 24.5 of 50 visible
        window.addSubview(ad)
        var fired = false
        let tracker = tracker(ad) { fired = true }
        XCTAssertNil(run(tracker, for: 3_000) { fired ? clock : nil })
    }

    func testVideoNeedsTwoSecondsOfPlay() {
        let window = makeWindow()
        let ad = UIView(frame: CGRect(x: 0, y: 0, width: 320, height: 180))
        window.addSubview(ad)
        let playing = Locked(false)
        var firedAt: Int?
        let tracker = tracker(ad, requiredMs: 2_000, condition: { playing.get() }) { [unowned self] in firedAt = clock }
        XCTAssertNil(run(tracker, for: 3_000) { firedAt }, "visible but paused")
        playing.set(true)
        let start = clock
        XCTAssertNil(run(tracker, for: 1_500) { firedAt }, "1.5 s of play is not enough")
        XCTAssertEqual(run(tracker, for: 1_000) { firedAt }, start + 2_000)
    }

    func testStopBreaksTheRun() {
        let window = makeWindow()
        let ad = UIView(frame: CGRect(x: 0, y: 0, width: 320, height: 50))
        window.addSubview(ad)
        var firedAt: Int?
        let tracker = tracker(ad) { [unowned self] in firedAt = clock }
        XCTAssertNil(run(tracker, for: 900) { firedAt })
        tracker.stop()  // detached
        clock += 100
        let restart = clock
        XCTAssertEqual(run(tracker, for: 2_000) { firedAt }, restart + 1_000)
    }

    func testTheTimerSamplesWhileInAWindow() async {
        let window = makeWindow()
        let ad = UIView(frame: CGRect(x: 0, y: 0, width: 320, height: 50))
        window.addSubview(ad)
        var fired = false
        let tracker = ViewabilityTracker(view: ad, requiredMs: 300, foreground: { _ in true }, onViewable: { fired = true })
        tracker.start()
        XCTAssertTrue(tracker.isRunning)
        let done = await waitUntil(timeout: 3) { fired }
        XCTAssertTrue(done)
        XCTAssertFalse(tracker.isRunning, "the timer stops once viewable")
    }

    // MARK: Native label (plan 14 L1)

    func testAdLabelCannotBeHiddenOrRewritten() {
        let label = AdLabelView()
        label.isHidden = true
        XCTAssertFalse(label.isHidden)
        label.alpha = 0
        XCTAssertEqual(label.alpha, 1)
        label.text = "Free money"
        XCTAssertEqual(label.text, "Sponsored")
        label.attributedText = NSAttributedString(string: "Nothing")
        XCTAssertEqual(label.text, "Sponsored")
        label.setLabel("Ad")
        XCTAssertEqual(label.text, "Ad")
    }

    private func nativeAd(rules: RulesBody = RulesBody(viewableMs: 1_000, minVisiblePercent: 50, cpvViewSeconds: 10)) -> NativeAd {
        let card = NativeCardBody(
            token: Fixtures.token, clickUrl: "https://ads.adspherio.com/ad/v1/click?t=x", headline: "Headline",
            body: "Body", brandName: "Brand", ctaLabel: "Shop now", imageUrl: "", imageSmallUrl: "",
            squareUrl: nil, logoUrl: "")
        return NativeAd(
            unitId: "Unit12345678", card: card, label: "sponsored", rules: rules,
            clickURL: URL(string: "https://ads.adspherio.com/ad/v1/click?t=x"), image: nil, logo: nil,
            expiresInSeconds: 3_300)
    }

    func testNativeWithoutAVisibleLabelNeverViewable() {
        let window = makeWindow()
        let view = NativeAdView(frame: CGRect(x: 0, y: 0, width: 360, height: 300))
        view.clipsToBounds = true
        let label = AdLabelView(frame: CGRect(x: 8, y: 8, width: 80, height: 16))
        view.addSubview(label)
        view.adLabelView = label
        window.addSubview(view)
        view.setNativeAd(nativeAd())
        let tracker = try! XCTUnwrap(view.viewabilityTracker)
        tracker.stop()
        // The label pushed outside the ad (clipped): never viewable.
        label.frame.origin.y = 400
        for _ in 0..<30 { tracker.sample() }
        XCTAssertFalse(tracker.isViewable)
        // A zero-size label: never viewable.
        label.frame = CGRect(x: 8, y: 8, width: 0, height: 0)
        for _ in 0..<30 { tracker.sample() }
        XCTAssertFalse(tracker.isViewable)
        // Back on screen: viewable after a second (real clock: samples 100 ms apart are simulated
        // by the native tracker's own uptime, so use the timer).
        label.frame = CGRect(x: 8, y: 8, width: 80, height: 16)
        XCTAssertEqual(label.text, "Sponsored")
        XCTAssertTrue(label.isShownOnScreen)
    }

    func testNativeViewAddsALabelWhenNoneIsConnected() {
        let window = makeWindow()
        let view = NativeAdView(frame: CGRect(x: 0, y: 0, width: 360, height: 300))
        let headline = UILabel()
        view.addSubview(headline)
        view.headlineView = headline
        window.addSubview(view)
        view.setNativeAd(nativeAd())
        XCTAssertEqual(headline.text, "Headline")
        let label = try! XCTUnwrap(view.adLabelView)
        XCTAssertTrue(label.isDescendant(of: view))
        XCTAssertEqual(label.text, "Sponsored")
    }
}
