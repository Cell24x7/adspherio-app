// Images (plan 15 F8: drawn natively, https only, http only against an http server) and clicks
// (S6, F6): `SFSafariViewController` opening the ad's `clickUrl` after a real tap.
import SafariServices
import UIKit

/// Downloads creative images with a small in-memory cache (last 24 images).
actor ImageLoader {
    static let maxBytes = 5 * 1_024 * 1_024
    private var cache: [URL: UIImage] = [:]
    private var order: [URL] = []
    private let limit = 24

    func image(_ url: URL, session: URLSession, userAgent: String) async -> UIImage? {
        if let cached = cache[url] { return cached }
        var request = URLRequest(url: url)
        request.setValue(userAgent, forHTTPHeaderField: "User-Agent")
        guard let (data, response) = try? await session.data(for: request),
              let status = (response as? HTTPURLResponse)?.statusCode, (200..<300).contains(status),
              data.count <= Self.maxBytes,
              let image = UIImage(data: data, scale: 1)
        else { return nil }
        cache[url] = image
        order.append(url)
        if order.count > limit { cache[order.removeFirst()] = nil }
        return image
    }
}

@MainActor
enum ClickOpener {
    /// Tests replace this to see what would open.
    static var handler: (@MainActor (URL, UIView?) -> Void)?

    /// Opens the click URL in `SFSafariViewController` over the top view controller.
    static func open(_ url: URL, from view: UIView?) {
        if let handler {
            handler(url, view)
            return
        }
        guard let presenter = topViewController(from: view?.window?.rootViewController) else {
            Log.warning("no view controller to open the ad from")
            return
        }
        let safari = SFSafariViewController(url: url)
        safari.modalPresentationStyle = .pageSheet
        presenter.present(safari, animated: true)
    }

    static func topViewController(from root: UIViewController?) -> UIViewController? {
        var top = root
        while true {
            if let presented = top?.presentedViewController, !presented.isBeingDismissed {
                top = presented
            } else if let navigation = top as? UINavigationController, let visible = navigation.visibleViewController {
                if visible === top { break }
                top = visible
            } else if let tabs = top as? UITabBarController, let selected = tabs.selectedViewController {
                top = selected
            } else {
                break
            }
        }
        return top
    }

    /// The key window's top view controller (needs `UIApplication`, so not in app extensions).
    @available(iOSApplicationExtension, unavailable)
    static func appTopViewController() -> UIViewController? {
        let scenes = UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }
        let active = scenes.first { $0.activationState == .foregroundActive } ?? scenes.first
        let window = active?.windows.first { $0.isKeyWindow } ?? active?.windows.first
        return topViewController(from: window?.rootViewController)
    }
}

/// Real taps only (F6): a tap gesture that ended, or a control event that carries touches.
/// `sendActions(for:)` from code has no event and is ignored.
enum RealTap {
    @MainActor
    static func isReal(_ recognizer: UIGestureRecognizer) -> Bool {
        recognizer.state == .ended && recognizer.view != nil
    }

    @MainActor
    static func isReal(_ event: UIEvent?) -> Bool {
        guard let touches = event?.allTouches else { return false }
        return touches.contains { $0.phase == .ended }
    }
}

/// Assistive technology (F6): `accessibilityActivate()` is a click only while VoiceOver or Switch
/// Control runs, so app code cannot click an ad by calling it (security review L4).
@MainActor
enum AssistiveTech {
    /// Tests replace this.
    static var isRunning: () -> Bool = {
        UIAccessibility.isVoiceOverRunning || UIAccessibility.isSwitchControlRunning
    }
}

/// At most one click a second per ad (F6), like Android's `AdSession.CLICK_GAP_MS`.
struct ClickGap {
    static let seconds: TimeInterval = 1
    private var lastAt: TimeInterval?

    /// True, and the click is counted, when the last allowed click was at least a second ago.
    mutating func allow(now: TimeInterval = Uptime.seconds) -> Bool {
        if let lastAt, now - lastAt < Self.seconds { return false }
        lastAt = now
        return true
    }
}
