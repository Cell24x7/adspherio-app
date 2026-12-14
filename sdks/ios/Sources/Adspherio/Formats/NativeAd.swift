// Native ads in apps (plan 15 U5, R12, F6; plan 14 L1): the app lays out the title, text, image,
// logo and button in its own views inside a `NativeAdView`. The SDK writes "Sponsored" or "Ad" in
// a required `AdLabelView` that cannot be hidden; an ad whose label is not on screen never becomes
// viewable. Each native ad has its own token and is tracked and billed on its own.
import UIKit

/// One native ad.
@MainActor
public final class NativeAd: AdspherioAd {
    public let unitId: String
    public let headline: String
    public let body: String
    public let brandName: String
    public let callToAction: String
    /// "Sponsored" or "Ad": written by the SDK in the `AdLabelView`.
    public let label: String
    /// The 1200×628 image (or its 600×314 copy), loaded before the ad is given to the app.
    public let image: UIImage?
    /// The 96×96 logo.
    public let logo: UIImage?
    public weak var delegate: AdspherioAdDelegate?

    let card: NativeCardBody
    let rules: RulesBody?
    let clickURL: URL?
    let loadedAt: TimeInterval
    let expiresInSeconds: Int
    let events: AdEvents
    private(set) var shown = false
    private var clickGap = ClickGap()

    init(unitId: String, card: NativeCardBody, label: String, rules: RulesBody?, clickURL: URL?, image: UIImage?, logo: UIImage?, expiresInSeconds: Int) {
        self.unitId = unitId
        self.card = card
        headline = card.headline
        body = card.body
        brandName = card.brandName
        callToAction = card.ctaLabel
        self.label = label == "ad" ? "Ad" : "Sponsored"
        self.rules = rules
        self.clickURL = clickURL
        self.image = image
        self.logo = logo
        loadedAt = Uptime.seconds
        self.expiresInSeconds = expiresInSeconds
        events = AdEvents(token: card.token)
    }

    /// Loaded more than 55 minutes ago: load new ads instead.
    public var isExpired: Bool { Uptime.seconds - loadedAt >= TimeInterval(expiresInSeconds) }

    func markShown() {
        guard !shown else { return }
        shown = true
        events.send(.rendered)
        delegate?.adShown(self)
    }

    func click(from view: UIView?) {
        guard shown, let clickURL, clickGap.allow() else { return }
        delegate?.adClicked(self)
        ClickOpener.open(clickURL, from: view)
    }
}

/// Loads 1–4 native ads for a unit.
@MainActor
public final class NativeAdLoader: AdspherioAd {
    public let unitId: String
    public weak var delegate: AdspherioAdDelegate?
    /// The ads of the last load.
    public private(set) var ads: [NativeAd] = []
    private var loading = false

    public init(unitId: String) {
        self.unitId = unitId
    }

    /// Loads up to `count` ads (at most the unit's count and 4). The completion and
    /// `delegate.adLoaded(loader)` / `adFailed` come on the main thread.
    public func load(count: Int = 1, completion: (@MainActor (Result<[NativeAd], AdError>) -> Void)? = nil) {
        guard let core = SdkCore.shared else {
            let error = AdError(.notInitialized, "call Adspherio.initialize first")
            delegate?.adFailed(self, error: error)
            completion?(.failure(error))
            return
        }
        guard !loading else { return }
        loading = true
        let wanted = max(1, min(count, Contract.Rules.maxNativeCount))
        Task {
            let result = await core.requestAd(unit: unitId, count: wanted)
            let outcome: Result<[NativeAd], AdError>
            switch result {
            case let .failure(error):
                outcome = .failure(error)
            case let .success(answer):
                guard answer.format == "native", let native = answer.native, !native.ads.isEmpty else {
                    outcome = .failure(AdError(.internal, "the answer has no native ads"))
                    break
                }
                var ads: [NativeAd] = []
                for card in native.ads.prefix(wanted) {
                    async let image = core.image(card.imageUrl)
                    async let logo = core.image(card.logoUrl)
                    let (loadedImage, loadedLogo) = await (image, logo)
                    ads.append(NativeAd(
                        unitId: unitId, card: card, label: native.label, rules: answer.rules,
                        clickURL: core.url(card.clickUrl), image: loadedImage, logo: loadedLogo,
                        expiresInSeconds: answer.expiresInSeconds ?? Contract.Rules.adExpirySeconds))
                }
                outcome = .success(ads)
            }
            loading = false
            switch outcome {
            case let .success(ads):
                self.ads = ads
                delegate?.adLoaded(self)
            case let .failure(error):
                delegate?.adFailed(self, error: error)
            }
            completion?(outcome)
        }
    }
}

/// The "Sponsored" / "Ad" label (plan 14 L1). Only the SDK writes its text, and it cannot be
/// hidden or made transparent. Its colours and font can be styled.
@MainActor
public final class AdLabelView: UILabel {
    private var sdkWriting = false

    public override init(frame: CGRect) {
        super.init(frame: frame)
        font = .systemFont(ofSize: 11, weight: .semibold)
        textColor = .white
        backgroundColor = UIColor(white: 0.25, alpha: 0.9)
        textAlignment = .center
        layer.cornerRadius = 3
        clipsToBounds = true
        isAccessibilityElement = true
        accessibilityTraits = .staticText
        setLabel("Sponsored")
    }

    public convenience init() { self.init(frame: .zero) }

    @available(*, unavailable)
    required init?(coder: NSCoder) { nil }

    override public var isHidden: Bool {
        get { false }
        set { super.isHidden = false }
    }

    override public var alpha: CGFloat {
        get { super.alpha }
        set { super.alpha = 1 }
    }

    override public var text: String? {
        get { super.text }
        set { if sdkWriting { super.text = newValue } }
    }

    override public var attributedText: NSAttributedString? {
        get { super.attributedText }
        set { if sdkWriting { super.attributedText = newValue } }
    }

    func setLabel(_ value: String) {
        sdkWriting = true
        text = value
        accessibilityLabel = value
        sdkWriting = false
        invalidateIntrinsicContentSize()
    }

    override public var intrinsicContentSize: CGSize {
        let size = super.intrinsicContentSize
        return CGSize(width: size.width + 10, height: size.height + 4)
    }

    /// On screen (at least half) with its text: required for a native ad to be viewable.
    var isShownOnScreen: Bool {
        guard let text, !text.isEmpty, bounds.width >= 1, bounds.height >= 1 else { return false }
        return Visibility.percent(of: self) >= Contract.Rules.minVisiblePercent
    }
}

/// The app's layout of a native ad. Put the app's own views inside, connect them, add an
/// `AdLabelView`, then call `setNativeAd(_:)`. Without a connected label the SDK adds one in the
/// top trailing corner.
@MainActor
open class NativeAdView: UIView {
    public weak var headlineView: UILabel?
    public weak var bodyView: UILabel?
    public weak var brandNameView: UILabel?
    /// A `UIButton` or a `UILabel`.
    public weak var callToActionView: UIView?
    public weak var imageView: UIImageView?
    public weak var logoView: UIImageView?
    /// Required: the SDK writes "Sponsored" or "Ad" in it.
    public weak var adLabelView: AdLabelView?

    public private(set) var nativeAd: NativeAd?
    private var tracker: ViewabilityTracker?
    private var tap: UITapGestureRecognizer?
    /// The SwiftUI container keeps its label outside this view.
    var externalLabel: (() -> AdLabelView?)?

    public override init(frame: CGRect) {
        super.init(frame: frame)
    }

    public required init?(coder: NSCoder) {
        super.init(coder: coder)
    }

    /// Shows the ad in the connected views and starts tracking it. nil clears the view.
    public func setNativeAd(_ ad: NativeAd?) {
        tracker?.stop()
        tracker = nil
        nativeAd = ad
        guard let ad else { return }
        if ad.isExpired {
            Log.warning("this native ad expired: load new ones")
            ad.delegate?.adFailed(ad, error: AdError(.expired, "loaded more than 55 minutes ago"))
            nativeAd = nil
            return
        }
        headlineView?.text = ad.headline
        bodyView?.text = ad.body
        brandNameView?.text = ad.brandName
        if let button = callToActionView as? UIButton {
            button.setTitle(ad.callToAction, for: .normal)
            button.removeTarget(self, action: #selector(ctaTapped(_:forEvent:)), for: .touchUpInside)
            button.addTarget(self, action: #selector(ctaTapped(_:forEvent:)), for: .touchUpInside)
        } else if let label = callToActionView as? UILabel {
            label.text = ad.callToAction
        }
        imageView?.image = ad.image
        logoView?.image = ad.logo
        let label = ensureLabel()
        label?.setLabel(ad.label)
        if tap == nil {
            let tap = UITapGestureRecognizer(target: self, action: #selector(tapped(_:)))
            addGestureRecognizer(tap)
            self.tap = tap
        }
        isAccessibilityElement = false
        tracker = ViewabilityTracker(
            view: self,
            requiredMs: ad.rules?.viewableMs ?? 1_000,
            minPercent: ad.rules?.minVisiblePercent ?? Contract.Rules.minVisiblePercent,
            condition: { [weak self] in self?.currentLabel()?.isShownOnScreen == true },
            onViewable: { [events = ad.events] in events.send(.viewable) }
        )
        if window != nil { startShowing() }
    }

    private func ensureLabel() -> AdLabelView? {
        if let external = externalLabel { return external() }
        if let label = adLabelView, label.isDescendant(of: self) { return label }
        Log.warning("NativeAdView has no AdLabelView inside it: the SDK adds one")
        let label = AdLabelView()
        label.translatesAutoresizingMaskIntoConstraints = false
        addSubview(label)
        NSLayoutConstraint.activate([
            label.topAnchor.constraint(equalTo: topAnchor, constant: 4),
            label.trailingAnchor.constraint(equalTo: trailingAnchor, constant: -4),
        ])
        adLabelView = label
        return label
    }

    private func currentLabel() -> AdLabelView? {
        if let external = externalLabel { return external() }
        guard let label = adLabelView, label.isDescendant(of: self) else { return nil }
        return label
    }

    override open func didMoveToWindow() {
        super.didMoveToWindow()
        if window == nil { tracker?.stop() } else { startShowing() }
    }

    private func startShowing() {
        guard let ad = nativeAd, window != nil else { return }
        ad.markShown()
        tracker?.start()
    }

    @objc private func tapped(_ recognizer: UITapGestureRecognizer) {
        guard RealTap.isReal(recognizer) else { return }
        nativeAd?.click(from: self)
    }

    @objc private func ctaTapped(_ sender: UIControl, forEvent event: UIEvent?) {
        guard RealTap.isReal(event) else { return }
        nativeAd?.click(from: self)
    }

    /// A tap the SwiftUI container saw.
    func userTapped() { nativeAd?.click(from: self) }

    // MARK: For tests

    var viewabilityTracker: ViewabilityTracker? { tracker }
}
