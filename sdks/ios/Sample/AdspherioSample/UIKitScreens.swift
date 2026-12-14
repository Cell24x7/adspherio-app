// The UIKit screens of the sample: one per format.
import Adspherio
import UIKit

/// A screen with a title, the ad, a status line and buttons.
class SampleScreen: UIViewController, AdspherioAdDelegate {
    let stack = UIStackView()
    let status = UILabel()

    override func viewDidLoad() {
        super.viewDidLoad()
        view.backgroundColor = .systemBackground
        let scroll = UIScrollView()
        scroll.translatesAutoresizingMaskIntoConstraints = false
        view.addSubview(scroll)
        stack.axis = .vertical
        stack.spacing = 16
        stack.alignment = .center
        stack.translatesAutoresizingMaskIntoConstraints = false
        scroll.addSubview(stack)
        NSLayoutConstraint.activate([
            scroll.leadingAnchor.constraint(equalTo: view.leadingAnchor),
            scroll.trailingAnchor.constraint(equalTo: view.trailingAnchor),
            scroll.topAnchor.constraint(equalTo: view.safeAreaLayoutGuide.topAnchor),
            scroll.bottomAnchor.constraint(equalTo: view.bottomAnchor),
            stack.leadingAnchor.constraint(equalTo: scroll.contentLayoutGuide.leadingAnchor, constant: 16),
            stack.trailingAnchor.constraint(equalTo: scroll.contentLayoutGuide.trailingAnchor, constant: -16),
            stack.topAnchor.constraint(equalTo: scroll.contentLayoutGuide.topAnchor, constant: 16),
            stack.bottomAnchor.constraint(equalTo: scroll.contentLayoutGuide.bottomAnchor, constant: -16),
            stack.widthAnchor.constraint(equalTo: scroll.frameLayoutGuide.widthAnchor, constant: -32),
        ])
        status.font = .preferredFont(forTextStyle: .footnote)
        status.textColor = .secondaryLabel
        status.numberOfLines = 0
        status.textAlignment = .center
        status.text = "Loading…"
        status.accessibilityIdentifier = "status"
    }

    func text(_ value: String, style: UIFont.TextStyle = .body) -> UILabel {
        let label = UILabel()
        label.text = value
        label.font = .preferredFont(forTextStyle: style)
        label.numberOfLines = 0
        label.textAlignment = .center
        return label
    }

    func button(_ title: String, action: @escaping () -> Void) -> UIButton {
        var configuration = UIButton.Configuration.borderedProminent()
        configuration.title = title
        return UIButton(configuration: configuration, primaryAction: UIAction { _ in action() })
    }

    func show(_ line: String) {
        status.text = line
        NSLog("AdspherioSample %@: %@", String(describing: type(of: self)), line)
    }

    func adLoaded(_ ad: AdspherioAd) { show("Loaded") }
    func adFailed(_ ad: AdspherioAd, error: AdError) { show("Failed: \(error)") }
    func adShown(_ ad: AdspherioAd) { show("Shown") }
    func adClicked(_ ad: AdspherioAd) { show("Clicked") }
    func adClosed(_ ad: AdspherioAd) { show("Closed") }
}

final class BannerViewController: SampleScreen {
    private let banner = BannerView(unitId: SampleConfig.current.bannerUnit, size: .banner320x50)

    override func viewDidLoad() {
        super.viewDidLoad()
        stack.addArrangedSubview(text("A 320×50 banner (unit \(SampleConfig.current.bannerUnit)). It becomes viewable after 1 s at least half on screen.", style: .footnote))
        banner.translatesAutoresizingMaskIntoConstraints = false
        NSLayoutConstraint.activate([
            banner.widthAnchor.constraint(equalToConstant: 320),
            banner.heightAnchor.constraint(equalToConstant: 50),
        ])
        banner.delegate = self
        stack.addArrangedSubview(banner)
        stack.addArrangedSubview(status)
        stack.addArrangedSubview(button("Load another") { [weak self] in self?.banner.load() })
        banner.load()
    }
}

final class InterstitialViewController: SampleScreen {
    private var ad: InterstitialAd?
    private var autoShow = UserDefaults.standard.bool(forKey: "autoshow")

    override func viewDidLoad() {
        super.viewDidLoad()
        stack.addArrangedSubview(text("Full screen ads at natural breaks. show() fails within 10 s of the app opening and within the unit's interval of the last one.", style: .footnote))
        stack.addArrangedSubview(status)
        stack.addArrangedSubview(button("Load image interstitial") { [weak self] in self?.load(SampleConfig.current.interstitialUnit) })
        if !SampleConfig.current.interstitialVideoUnit.isEmpty {
            stack.addArrangedSubview(button("Load video interstitial") { [weak self] in self?.load(SampleConfig.current.interstitialVideoUnit) })
        }
        stack.addArrangedSubview(button("Show") { [weak self] in self?.ad?.show(from: self) })
        status.text = "Press Load"
        if autoShow { load(SampleConfig.current.interstitialVideoUnit.isEmpty ? SampleConfig.current.interstitialUnit : SampleConfig.current.interstitialVideoUnit) }
    }

    private func load(_ unit: String) {
        show("Loading \(unit)…")
        ad = InterstitialAd.load(unitId: unit, delegate: self)
    }

    override func adLoaded(_ ad: AdspherioAd) {
        super.adLoaded(ad)
        guard autoShow else { return }
        autoShow = false
        showWhenAllowed()
    }

    /// The launch rule: try again after the first 10 seconds.
    private func showWhenAllowed(attempt: Int = 0) {
        ad?.show(from: self)
        if ad?.isReady == true && attempt < 5 {
            DispatchQueue.main.asyncAfter(deadline: .now() + 3) { [weak self] in self?.showWhenAllowed(attempt: attempt + 1) }
        }
    }
}

final class NativeViewController: SampleScreen {
    private let loader = NativeAdLoader(unitId: SampleConfig.current.nativeUnit)
    private var adViews: [NativeAdView] = []

    override func viewDidLoad() {
        super.viewDidLoad()
        stack.alignment = .fill
        stack.addArrangedSubview(text("Two native ads in the app's own layout. The SDK writes the label and tracks each ad on its own.", style: .footnote))
        stack.addArrangedSubview(status)
        loader.delegate = self
        loader.load(count: 2) { [weak self] result in
            guard let self, case let .success(ads) = result else { return }
            for ad in ads {
                ad.delegate = self
                let view = makeAdView()
                stack.addArrangedSubview(view)
                view.setNativeAd(ad)
                adViews.append(view)
            }
        }
    }

    /// The app's own layout: logo, headline, body, image and button, plus the required label.
    private func makeAdView() -> NativeAdView {
        let adView = NativeAdView(frame: .zero)
        adView.backgroundColor = .secondarySystemBackground
        adView.layer.cornerRadius = 12
        adView.clipsToBounds = true
        let logo = UIImageView()
        logo.layer.cornerRadius = 6
        logo.clipsToBounds = true
        let headline = UILabel()
        headline.font = .preferredFont(forTextStyle: .headline)
        headline.numberOfLines = 2
        let body = UILabel()
        body.font = .preferredFont(forTextStyle: .subheadline)
        body.numberOfLines = 3
        let image = UIImageView()
        image.contentMode = .scaleAspectFill
        image.clipsToBounds = true
        image.layer.cornerRadius = 8
        let cta = UIButton(configuration: .filled())
        let label = AdLabelView()
        for view in [logo, headline, body, image, cta, label] as [UIView] {
            view.translatesAutoresizingMaskIntoConstraints = false
            adView.addSubview(view)
        }
        NSLayoutConstraint.activate([
            label.topAnchor.constraint(equalTo: adView.topAnchor, constant: 10),
            label.leadingAnchor.constraint(equalTo: adView.leadingAnchor, constant: 12),
            logo.topAnchor.constraint(equalTo: label.bottomAnchor, constant: 8),
            logo.leadingAnchor.constraint(equalTo: adView.leadingAnchor, constant: 12),
            logo.widthAnchor.constraint(equalToConstant: 44),
            logo.heightAnchor.constraint(equalToConstant: 44),
            headline.topAnchor.constraint(equalTo: logo.topAnchor),
            headline.leadingAnchor.constraint(equalTo: logo.trailingAnchor, constant: 10),
            headline.trailingAnchor.constraint(equalTo: adView.trailingAnchor, constant: -12),
            body.topAnchor.constraint(equalTo: headline.bottomAnchor, constant: 4),
            body.leadingAnchor.constraint(equalTo: headline.leadingAnchor),
            body.trailingAnchor.constraint(equalTo: headline.trailingAnchor),
            image.topAnchor.constraint(greaterThanOrEqualTo: logo.bottomAnchor, constant: 10),
            image.topAnchor.constraint(greaterThanOrEqualTo: body.bottomAnchor, constant: 10),
            image.leadingAnchor.constraint(equalTo: adView.leadingAnchor, constant: 12),
            image.trailingAnchor.constraint(equalTo: adView.trailingAnchor, constant: -12),
            image.heightAnchor.constraint(equalTo: image.widthAnchor, multiplier: 628.0 / 1200.0),
            cta.topAnchor.constraint(equalTo: image.bottomAnchor, constant: 10),
            cta.trailingAnchor.constraint(equalTo: adView.trailingAnchor, constant: -12),
            cta.bottomAnchor.constraint(equalTo: adView.bottomAnchor, constant: -12),
        ])
        adView.headlineView = headline
        adView.bodyView = body
        adView.logoView = logo
        adView.imageView = image
        adView.callToActionView = cta
        adView.adLabelView = label
        return adView
    }
}

final class VideoViewController: SampleScreen {
    private let video = VideoAdView(unitId: SampleConfig.current.videoUnit)

    override func viewDidLoad() {
        super.viewDidLoad()
        stack.alignment = .fill
        stack.addArrangedSubview(text("An inline video: muted autoplay while at least half on screen, paused when away.", style: .footnote))
        video.translatesAutoresizingMaskIntoConstraints = false
        video.heightAnchor.constraint(equalTo: video.widthAnchor, multiplier: 9.0 / 16.0).isActive = true
        video.delegate = self
        stack.addArrangedSubview(video)
        stack.addArrangedSubview(status)
        video.load()
    }
}
