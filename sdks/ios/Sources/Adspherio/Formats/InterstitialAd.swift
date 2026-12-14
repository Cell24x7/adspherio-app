// Interstitial ads (plan 15 U3, U4, R13): full screen, an image (scaled to fit, letterboxed) or a
// video. `show()` fails with `too_soon` within `minIntervalSeconds` of the app's last
// interstitial and within 10 seconds of the app opening, with `app_not_foreground` in the
// background and with `expired` after 55 minutes. The close button shows after 2 s for images, at
// the skip time (never later than 15 s) for video; swiping down works once it shows.
import UIKit

/// The show rules (R13), pure so they can be tested.
enum InterstitialRules {
    static func check(
        now: TimeInterval,
        loadedAt: TimeInterval,
        expiresInSeconds: Int,
        foreground: Bool,
        startedAt: TimeInterval,
        lastShownAt: TimeInterval?,
        minIntervalSeconds: Int
    ) -> AdError.Code? {
        if now - loadedAt >= TimeInterval(expiresInSeconds) { return .expired }
        if !foreground { return .appNotForeground }
        if now - startedAt < Contract.Rules.interstitialLaunchGraceSeconds { return .tooSoon }
        if let lastShownAt, now - lastShownAt < TimeInterval(minIntervalSeconds) { return .tooSoon }
        return nil
    }

    /// When the close button shows (R13), in ms.
    static func closeAfterMs(_ answer: AdResponseBody) -> Int {
        let maximum = Contract.Rules.interstitialVideoMaxCloseAfterMs
        if answer.format == "video" {
            let video = answer.video
            let skip = video.map { $0.skippable ? $0.skipAfterSeconds * 1_000 : maximum } ?? maximum
            return max(0, min(answer.interstitial?.closeAfterMs ?? skip, maximum))
        }
        return max(0, min(answer.interstitial?.closeAfterMs ?? Contract.Rules.interstitialImageCloseAfterMs, maximum))
    }
}

@MainActor
public final class InterstitialAd: AdspherioAd {
    public let unitId: String
    public weak var delegate: AdspherioAdDelegate?

    private var answer: AdResponseBody?
    private var image: UIImage?
    private var videoURL: URL?
    private var loadedAt: TimeInterval = 0
    private var loading = false
    private var used = false

    /// Loads an interstitial; `delegate.adLoaded` says when `show()` can be called. Keep a
    /// reference to the returned ad.
    @discardableResult
    public static func load(unitId: String, delegate: AdspherioAdDelegate?) -> InterstitialAd {
        let ad = InterstitialAd(unitId: unitId)
        ad.delegate = delegate
        ad.load()
        return ad
    }

    public init(unitId: String) {
        self.unitId = unitId
    }

    /// Loaded, not shown yet and not expired.
    public var isReady: Bool {
        guard let answer, !used else { return false }
        return Uptime.seconds - loadedAt < TimeInterval(answer.expiresInSeconds ?? Contract.Rules.adExpirySeconds)
    }

    public func load() {
        guard let core = SdkCore.shared else {
            delegate?.adFailed(self, error: AdError(.notInitialized, "call Adspherio.initialize first"))
            return
        }
        guard !loading else { return }
        loading = true
        Task {
            let result = await core.requestAd(unit: unitId)
            loading = false
            switch result {
            case let .failure(error):
                delegate?.adFailed(self, error: error)
            case let .success(answer):
                if answer.format == "banner", let banner = answer.banner, let image = await core.image(banner.url) {
                    self.image = image
                    videoURL = nil
                } else if answer.format == "video", let video = answer.video, let url = core.url(video.url) {
                    image = nil
                    videoURL = url
                } else {
                    delegate?.adFailed(self, error: AdError(.internal, "the creative could not be loaded"))
                    return
                }
                self.answer = answer
                loadedAt = Uptime.seconds
                used = false
                delegate?.adLoaded(self)
            }
        }
    }

    /// Shows the ad full screen over `viewController` (nil = the app's top view controller).
    @available(iOSApplicationExtension, unavailable)
    public func show(from viewController: UIViewController? = nil) {
        guard let core = SdkCore.shared else {
            delegate?.adFailed(self, error: AdError(.notInitialized, "call Adspherio.initialize first"))
            return
        }
        guard let answer, !used else {
            delegate?.adFailed(self, error: AdError(.internal, "no ad is loaded: call load() and wait for adLoaded"))
            return
        }
        guard let presenter = viewController.map({ ClickOpener.topViewController(from: $0) ?? $0 })
            ?? ClickOpener.appTopViewController()
        else {
            delegate?.adFailed(self, error: AdError(.internal, "no view controller to show the ad from"))
            return
        }
        let now = Uptime.seconds
        let foreground = presenter.viewIfLoaded.map { Visibility.isForeground($0) } ?? AppLifecycle.shared.isActive
        if let code = InterstitialRules.check(
            now: now, loadedAt: loadedAt,
            expiresInSeconds: answer.expiresInSeconds ?? Contract.Rules.adExpirySeconds,
            foreground: foreground, startedAt: core.startedAt, lastShownAt: core.lastInterstitialAt,
            minIntervalSeconds: answer.interstitial?.minIntervalSeconds ?? 0)
        {
            delegate?.adFailed(self, error: AdError(code, message(for: code)))
            return
        }
        used = true
        core.lastInterstitialAt = now
        let controller = InterstitialViewController(
            ad: self, answer: answer, image: image, videoURL: videoURL, clickURL: core.url(answer.clickUrl))
        presenter.present(controller, animated: true)
    }

    private func message(for code: AdError.Code) -> String {
        switch code {
        case .expired: return "the ad was loaded more than 55 minutes ago: load a new one"
        case .appNotForeground: return "the app is not in the foreground"
        case .tooSoon: return "too soon after the app opened or after the last interstitial"
        default: return ""
        }
    }

    // MARK: From the view controller

    func didShow() { delegate?.adShown(self) }
    func didClick() { delegate?.adClicked(self) }
    func didClose() { delegate?.adClosed(self) }
}

@MainActor
final class InterstitialViewController: UIViewController {
    private let ad: InterstitialAd
    private let answer: AdResponseBody
    private let image: UIImage?
    private let videoURL: URL?
    private let clickURL: URL?
    private let events: AdEvents
    private let closeButton = UIButton(type: .system)
    private var imageView: UIImageView?
    private var playback: VideoPlaybackView?
    private var tracker: ViewabilityTracker?
    private var shown = false
    private var clickGap = ClickGap()
    private var closing = false
    let closeAfterMs: Int

    init(ad: InterstitialAd, answer: AdResponseBody, image: UIImage?, videoURL: URL?, clickURL: URL?) {
        self.ad = ad
        self.answer = answer
        self.image = image
        self.videoURL = videoURL
        self.clickURL = clickURL
        events = AdEvents(token: answer.token)
        closeAfterMs = InterstitialRules.closeAfterMs(answer)
        super.init(nibName: nil, bundle: nil)
        modalPresentationStyle = .fullScreen
        isModalInPresentation = true
    }

    @available(*, unavailable)
    required init?(coder: NSCoder) { nil }

    override var prefersStatusBarHidden: Bool { true }
    override var supportedInterfaceOrientations: UIInterfaceOrientationMask { .all }

    override func viewDidLoad() {
        super.viewDidLoad()
        view.backgroundColor = .black
        let content: UIView
        if let image {
            let imageView = UIImageView(image: image)
            imageView.contentMode = .scaleAspectFit
            imageView.isUserInteractionEnabled = true
            imageView.accessibilityLabel = answer.banner?.alt.isEmpty == false ? answer.banner?.alt : "Advertisement"
            imageView.isAccessibilityElement = true
            imageView.addGestureRecognizer(UITapGestureRecognizer(target: self, action: #selector(tapped(_:))))
            self.imageView = imageView
            content = imageView
        } else if let videoURL, let video = answer.video {
            let playback = VideoPlaybackView(
                video: video, url: videoURL, events: events,
                cpvViewSeconds: answer.rules?.cpvViewSeconds ?? 10, showSkip: false)
            playback.onFirstPlay = { [weak self] in self?.markShown() }
            playback.onClick = { [weak self] _ in self?.click() }
            playback.onComplete = { [weak self] in self?.showCloseButton() }
            self.playback = playback
            content = playback
        } else {
            content = UIView()
        }
        content.translatesAutoresizingMaskIntoConstraints = false
        view.addSubview(content)
        NSLayoutConstraint.activate([
            content.leadingAnchor.constraint(equalTo: view.safeAreaLayoutGuide.leadingAnchor),
            content.trailingAnchor.constraint(equalTo: view.safeAreaLayoutGuide.trailingAnchor),
            content.topAnchor.constraint(equalTo: view.safeAreaLayoutGuide.topAnchor),
            content.bottomAnchor.constraint(equalTo: view.safeAreaLayoutGuide.bottomAnchor),
        ])

        closeButton.configuration = AdButton.configuration(title: "✕ Close", color: UIColor.black.withAlphaComponent(0.7))
        closeButton.accessibilityLabel = "Close the ad"
        closeButton.isHidden = true
        closeButton.translatesAutoresizingMaskIntoConstraints = false
        closeButton.addTarget(self, action: #selector(closeTapped(_:forEvent:)), for: .touchUpInside)
        view.addSubview(closeButton)
        NSLayoutConstraint.activate([
            closeButton.topAnchor.constraint(equalTo: view.safeAreaLayoutGuide.topAnchor, constant: 12),
            closeButton.trailingAnchor.constraint(equalTo: view.safeAreaLayoutGuide.trailingAnchor, constant: -12),
        ])
        // Every full-screen ad says it is an ad (as on Android).
        let label = AdLabelView()
        label.setLabel("Ad")
        label.translatesAutoresizingMaskIntoConstraints = false
        view.addSubview(label)
        NSLayoutConstraint.activate([
            label.topAnchor.constraint(equalTo: view.safeAreaLayoutGuide.topAnchor, constant: 12),
            label.leadingAnchor.constraint(equalTo: view.safeAreaLayoutGuide.leadingAnchor, constant: 12),
            label.widthAnchor.constraint(greaterThanOrEqualToConstant: 28),
            label.heightAnchor.constraint(equalToConstant: 18),
        ])
        let swipe = UISwipeGestureRecognizer(target: self, action: #selector(swiped(_:)))
        swipe.direction = .down
        view.addGestureRecognizer(swipe)

        let tracked: UIView = content
        tracker = ViewabilityTracker(
            view: tracked,
            requiredMs: answer.rules?.viewableMs ?? (playback == nil ? 1_000 : 2_000),
            minPercent: answer.rules?.minVisiblePercent ?? Contract.Rules.minVisiblePercent,
            condition: { [weak self] in
                guard let self else { return false }
                return playback?.isPlaying ?? true
            },
            keepSampling: playback != nil,
            onSample: { [weak self] _, foreground in
                guard let self, let playback, !playback.completed, !closing else { return }
                if foreground && !playback.wantsToPlay { playback.play() }
                if !foreground && playback.wantsToPlay { playback.pause() }
            },
            onViewable: { [events] in events.send(.viewable) }
        )
    }

    override func viewDidAppear(_ animated: Bool) {
        super.viewDidAppear(animated)
        if playback == nil { markShown() }
        tracker?.start()
        Task { [weak self, closeAfterMs] in
            try? await Task.sleep(nanoseconds: UInt64(closeAfterMs) * 1_000_000)
            self?.showCloseButton()
        }
    }

    override func viewDidDisappear(_ animated: Bool) {
        super.viewDidDisappear(animated)
        tracker?.stop()
        playback?.release()
    }

    private func markShown() {
        guard !shown else { return }
        shown = true
        if playback == nil { events.send(.rendered) }
        ad.didShow()
    }

    func showCloseButton() {
        guard closeButton.isHidden else { return }
        closeButton.isHidden = false
        isModalInPresentation = false
        UIAccessibility.post(notification: .layoutChanged, argument: closeButton)
    }

    var isCloseButtonShown: Bool { !closeButton.isHidden }

    @objc private func tapped(_ recognizer: UITapGestureRecognizer) {
        guard RealTap.isReal(recognizer) else { return }
        click()
    }

    private func click() {
        guard let clickURL, shown, clickGap.allow() else { return }
        ad.didClick()
        playback?.pause()
        ClickOpener.open(clickURL, from: view)
    }

    @objc private func closeTapped(_ sender: UIButton, forEvent event: UIEvent?) {
        guard RealTap.isReal(event) else { return }
        close()
    }

    @objc private func swiped(_ recognizer: UISwipeGestureRecognizer) {
        guard isCloseButtonShown else { return }
        close()
    }

    override func accessibilityPerformEscape() -> Bool {
        guard isCloseButtonShown else { return false }
        close()
        return true
    }

    private func close() {
        guard !closing else { return }
        closing = true
        if let playback, !playback.completed, playback.started { events.send(.videoSkip) }
        events.send(.adClose)
        tracker?.stop()
        playback?.pause()
        dismiss(animated: true) { [ad] in ad.didClose() }
    }
}
