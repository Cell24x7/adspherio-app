// Viewability on iOS (plan 15 R12, S5, F6): a 100 ms timer while the view is in a window. A
// sample counts when the view and every superview are shown with alpha > 0, at least 50% of the
// view's frame survives clipping by every clipping superview and the window, and the app is in
// the foreground (`foregroundActive`). Banner, native and image interstitial: 1 continuous
// second; video: 2 continuous seconds of play.
import UIKit

/// Whether the app is in the foreground, from the app's notifications. Views prefer their own
/// scene's state; this is the fallback and what the event queue listens to.
@MainActor
final class AppLifecycle: NSObject {
    static let shared = AppLifecycle()

    private(set) var isActive = true
    private var backgroundHandlers: [() -> Void] = []
    private var foregroundHandlers: [() -> Void] = []

    private override init() {
        super.init()
        let center = NotificationCenter.default
        center.addObserver(self, selector: #selector(active), name: UIApplication.didBecomeActiveNotification, object: nil)
        center.addObserver(self, selector: #selector(inactive), name: UIApplication.willResignActiveNotification, object: nil)
        center.addObserver(self, selector: #selector(background), name: UIApplication.didEnterBackgroundNotification, object: nil)
        center.addObserver(self, selector: #selector(foreground), name: UIApplication.willEnterForegroundNotification, object: nil)
    }

    @objc private func active() { isActive = true }
    @objc private func inactive() { isActive = false }

    @objc private func background() {
        isActive = false
        backgroundHandlers.forEach { $0() }
    }

    @objc private func foreground() { foregroundHandlers.forEach { $0() } }

    func onBackground(_ handler: @escaping () -> Void) { backgroundHandlers.append(handler) }
    func onForeground(_ handler: @escaping () -> Void) { foregroundHandlers.append(handler) }

    /// For tests.
    func setActiveForTesting(_ active: Bool) { isActive = active }
}

@MainActor
enum Visibility {
    /// Share (0–100) of the view's own bounds that is on screen: not hidden, not transparent,
    /// clipped by every clipping superview and by the window.
    static func percent(of view: UIView) -> Int {
        guard let window = view.window, !window.isHidden, window.alpha > 0.01 else { return 0 }
        let area = view.bounds.width * view.bounds.height
        guard area > 0 else { return 0 }
        var current: UIView? = view
        while let item = current {
            if item.isHidden || item.alpha <= 0.01 { return 0 }
            current = item.superview
        }
        var rect = view.convert(view.bounds, to: window)
        var ancestor = view.superview
        while let item = ancestor, item !== window {
            if item.clipsToBounds {
                rect = rect.intersection(item.convert(item.bounds, to: window))
                if rect.isNull || rect.isEmpty { return 0 }
            }
            ancestor = item.superview
        }
        rect = rect.intersection(window.bounds)
        if rect.isNull || rect.isEmpty { return 0 }
        let share = (rect.width * rect.height) / area * 100
        return min(100, Int((share + 0.0001).rounded(.down)))
    }

    /// The view's scene is in the foreground (or, with no scene, the app is).
    static func isForeground(_ view: UIView) -> Bool {
        if let scene = view.window?.windowScene { return scene.activationState == .foregroundActive }
        return AppLifecycle.shared.isActive
    }
}

@MainActor
final class ViewabilityTracker {
    private weak var view: UIView?
    private var clock: ViewabilityClock
    private let condition: @MainActor () -> Bool
    private let foreground: @MainActor (UIView) -> Bool
    private let now: @MainActor () -> Int
    private let keepSampling: Bool
    private let onSample: (@MainActor (_ percent: Int, _ foreground: Bool) -> Void)?
    private let onViewable: @MainActor () -> Void
    private var timer: Timer?

    /// - Parameters:
    ///   - condition: extra rule (video playing, native label shown, banner not squeezed).
    ///   - keepSampling: keep the timer after viewable (video autoplay uses the samples).
    init(
        view: UIView,
        requiredMs: Int,
        minPercent: Int = Contract.Rules.minVisiblePercent,
        condition: @escaping @MainActor () -> Bool = { true },
        foreground: @escaping @MainActor (UIView) -> Bool = { Visibility.isForeground($0) },
        now: @escaping @MainActor () -> Int = { Uptime.ms },
        keepSampling: Bool = false,
        onSample: (@MainActor (_ percent: Int, _ foreground: Bool) -> Void)? = nil,
        onViewable: @escaping @MainActor () -> Void
    ) {
        self.view = view
        self.clock = ViewabilityClock(requiredMs: requiredMs, minPercent: minPercent)
        self.condition = condition
        self.foreground = foreground
        self.now = now
        self.keepSampling = keepSampling
        self.onSample = onSample
        self.onViewable = onViewable
    }

    var isViewable: Bool { clock.firedAt != nil }
    var isRunning: Bool { timer != nil }

    func start() {
        guard timer == nil, !(isViewable && !keepSampling) else { return }
        let timer = Timer(timeInterval: 0.1, repeats: true) { [weak self] _ in
            MainActor.assumeIsolated { self?.sample() }
        }
        RunLoop.main.add(timer, forMode: .common)
        self.timer = timer
        sample()
    }

    /// Detached or released: the continuous run is broken.
    func stop() {
        timer?.invalidate()
        timer = nil
        _ = clock.add(ViewSample(tMs: now(), visiblePercent: 0, foreground: false))
    }

    /// One sample (the timer calls it every 100 ms; tests call it directly).
    func sample() {
        guard let view else {
            stop()
            return
        }
        let percent = Visibility.percent(of: view)
        let inForeground = foreground(view)
        onSample?(percent, inForeground)
        let counts = condition()
        if clock.add(ViewSample(tMs: now(), visiblePercent: counts ? percent : 0, foreground: inForeground)) {
            if !keepSampling {
                timer?.invalidate()
                timer = nil
            }
            onViewable()
        }
    }
}
