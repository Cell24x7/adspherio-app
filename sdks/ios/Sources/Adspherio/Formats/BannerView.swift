// Banner ads in apps (plan 15 U2, C8, R12, F6): a native image, tracked for viewability (50% for
// 1 s in the foreground), opened in Safari on a real tap. Each `load()` is explicit: banners do
// not refresh on their own.
import UIKit

@MainActor
public final class BannerView: UIView, AdspherioAd {
    public let unitId: String
    public let size: AdSize
    public weak var delegate: AdspherioAdDelegate?

    private let imageView = UIImageView()
    private var answer: AdResponseBody?
    private var events: AdEvents?
    private var tracker: ViewabilityTracker?
    private var clickURL: URL?
    private var loadTask: Task<Void, Never>?
    private var shown = false
    private var clickGap = ClickGap()

    public init(unitId: String, size: AdSize = .banner320x50) {
        self.unitId = unitId
        self.size = size
        super.init(frame: CGRect(origin: .zero, size: size.cgSize))
        clipsToBounds = true
        imageView.contentMode = .scaleAspectFit
        imageView.frame = bounds
        imageView.autoresizingMask = [.flexibleWidth, .flexibleHeight]
        addSubview(imageView)
        addGestureRecognizer(UITapGestureRecognizer(target: self, action: #selector(tapped(_:))))
        isAccessibilityElement = true
        accessibilityTraits = .link
    }

    @available(*, unavailable)
    required init?(coder: NSCoder) { nil }

    override public var intrinsicContentSize: CGSize { size.cgSize }

    /// True when an ad is loaded and shown in this view.
    public var hasAd: Bool { answer != nil }

    /// Loads a new ad into the view (replacing the current one).
    public func load() {
        guard let core = SdkCore.shared else {
            delegate?.adFailed(self, error: AdError(.notInitialized, "call Adspherio.initialize first"))
            return
        }
        guard loadTask == nil else { return }
        loadTask = Task { [weak self] in
            guard let self else { return }
            let result = await core.requestAd(unit: unitId, slot: SizeBody(w: size.width, h: size.height))
            defer { loadTask = nil }
            switch result {
            case let .failure(error):
                delegate?.adFailed(self, error: error)
            case let .success(answer):
                guard answer.format == "banner", let banner = answer.banner,
                      let image = await core.image(banner.url)
                else {
                    delegate?.adFailed(self, error: AdError(.internal, "the creative could not be loaded"))
                    return
                }
                display(answer, banner: banner, image: image, core: core)
                delegate?.adLoaded(self)
                renderIfShown()
            }
        }
    }

    /// Stops tracking and releases the ad. The view can load again afterwards.
    public func destroy() {
        loadTask?.cancel()
        loadTask = nil
        tracker?.stop()
        tracker = nil
        imageView.image = nil
        answer = nil
        events = nil
        clickURL = nil
    }

    private func display(_ answer: AdResponseBody, banner: BannerBody, image: UIImage, core: SdkCore) {
        tracker?.stop()
        self.answer = answer
        shown = false
        imageView.image = image
        accessibilityLabel = banner.alt.isEmpty ? "Advertisement" : banner.alt
        let events = AdEvents(token: answer.token)
        self.events = events
        clickURL = core.url(answer.clickUrl)
        let rules = answer.rules
        let creativeArea = CGFloat(banner.width * banner.height)
        tracker = ViewabilityTracker(
            view: self,
            requiredMs: rules?.viewableMs ?? 1_000,
            minPercent: rules?.minVisiblePercent ?? Contract.Rules.minVisiblePercent,
            // F6: a view squeezed below 90% of its creative never becomes viewable.
            condition: { [weak self] in
                guard let self else { return false }
                return bounds.width * bounds.height >= creativeArea * 0.9
            },
            onViewable: { events.send(.viewable) }
        )
    }

    override public func didMoveToWindow() {
        super.didMoveToWindow()
        if window == nil {
            tracker?.stop()
        } else {
            renderIfShown()
        }
    }

    private func renderIfShown() {
        guard answer != nil, window != nil else { return }
        if !shown {
            shown = true
            events?.send(.rendered)
            delegate?.adShown(self)
        }
        tracker?.start()
    }

    @objc private func tapped(_ recognizer: UITapGestureRecognizer) {
        guard RealTap.isReal(recognizer) else { return }
        click()
    }

    /// A click only from VoiceOver or Switch Control, never from app code (L4).
    override public func accessibilityActivate() -> Bool {
        guard AssistiveTech.isRunning() else { return false }
        click()
        return true
    }

    private func click() {
        guard let url = clickURL, shown, clickGap.allow() else { return }
        delegate?.adClicked(self)
        ClickOpener.open(url, from: self)
    }

    // MARK: For tests

    var viewabilityTracker: ViewabilityTracker? { tracker }
    var adEvents: AdEvents? { events }
}
