// SwiftUI wrappers (plan 15 S2): `AdspherioBanner`, `AdspherioVideo` and
// `AdspherioNativeContainer`. They use the same UIKit views, so viewability, clicks and events
// work the same.
import SwiftUI
import UIKit

/// What happened to an ad, for the SwiftUI wrappers.
public enum AdspherioAdEvent: Sendable {
    case loaded
    case failed(AdError)
    case shown
    case clicked
    case closed
}

@MainActor
final class EventRelay: AdspherioAdDelegate {
    var handler: ((AdspherioAdEvent) -> Void)?

    func adLoaded(_ ad: AdspherioAd) { handler?(.loaded) }
    func adFailed(_ ad: AdspherioAd, error: AdError) { handler?(.failed(error)) }
    func adShown(_ ad: AdspherioAd) { handler?(.shown) }
    func adClicked(_ ad: AdspherioAd) { handler?(.clicked) }
    func adClosed(_ ad: AdspherioAd) { handler?(.closed) }
}

/// A banner. It loads once when it first appears.
public struct AdspherioBanner: View {
    let unitId: String
    let size: AdSize
    let onEvent: ((AdspherioAdEvent) -> Void)?

    public init(unitId: String, size: AdSize = .banner320x50, onEvent: ((AdspherioAdEvent) -> Void)? = nil) {
        self.unitId = unitId
        self.size = size
        self.onEvent = onEvent
    }

    public var body: some View {
        BannerRepresentable(unitId: unitId, size: size, onEvent: onEvent)
            .frame(width: CGFloat(size.width), height: CGFloat(size.height))
    }
}

struct BannerRepresentable: UIViewRepresentable {
    let unitId: String
    let size: AdSize
    let onEvent: ((AdspherioAdEvent) -> Void)?

    func makeCoordinator() -> EventRelay { EventRelay() }

    func makeUIView(context: Context) -> BannerView {
        let view = BannerView(unitId: unitId, size: size)
        context.coordinator.handler = onEvent
        view.delegate = context.coordinator
        view.load()
        return view
    }

    func updateUIView(_ view: BannerView, context: Context) {
        context.coordinator.handler = onEvent
    }

    static func dismantleUIView(_ view: BannerView, coordinator: EventRelay) {
        view.destroy()
    }
}

/// An inline video ad, 16:9 by default. It loads once when it first appears.
public struct AdspherioVideo: View {
    let unitId: String
    let onEvent: ((AdspherioAdEvent) -> Void)?

    public init(unitId: String, onEvent: ((AdspherioAdEvent) -> Void)? = nil) {
        self.unitId = unitId
        self.onEvent = onEvent
    }

    public var body: some View {
        VideoRepresentable(unitId: unitId, onEvent: onEvent)
            .aspectRatio(16.0 / 9.0, contentMode: .fit)
    }
}

struct VideoRepresentable: UIViewRepresentable {
    let unitId: String
    let onEvent: ((AdspherioAdEvent) -> Void)?

    func makeCoordinator() -> EventRelay { EventRelay() }

    func makeUIView(context: Context) -> VideoAdView {
        let view = VideoAdView(unitId: unitId)
        context.coordinator.handler = onEvent
        view.delegate = context.coordinator
        view.load()
        return view
    }

    func updateUIView(_ view: VideoAdView, context: Context) {
        context.coordinator.handler = onEvent
    }

    static func dismantleUIView(_ view: VideoAdView, coordinator: EventRelay) {
        view.destroy()
    }
}

/// A native ad laid out in SwiftUI. The SDK puts the "Sponsored" / "Ad" label in the top
/// trailing corner over the content, tracks viewability and opens the ad on a tap.
///
///     AdspherioNativeContainer(ad: ad) {
///         VStack { Text(ad.headline); Text(ad.body) }
///     }
public struct AdspherioNativeContainer<Content: View>: View {
    let ad: NativeAd
    let content: Content
    @StateObject private var model = NativeContainerModel()

    public init(ad: NativeAd, @ViewBuilder content: () -> Content) {
        self.ad = ad
        self.content = content()
    }

    public var body: some View {
        content
            .overlay(alignment: .topTrailing) {
                AdLabelRepresentable(text: ad.label, model: model)
                    .fixedSize()
                    .padding(4)
            }
            .background(NativeTrackerRepresentable(ad: ad, model: model))
            .contentShape(Rectangle())
            .onTapGesture { model.tracker?.userTapped() }
            .accessibilityElement(children: .combine)
    }
}

@MainActor
final class NativeContainerModel: ObservableObject {
    weak var label: AdLabelView?
    weak var tracker: NativeAdView?
}

struct AdLabelRepresentable: UIViewRepresentable {
    let text: String
    let model: NativeContainerModel

    func makeUIView(context: Context) -> AdLabelView {
        let label = AdLabelView()
        label.setLabel(text)
        label.setContentHuggingPriority(.required, for: .horizontal)
        label.setContentHuggingPriority(.required, for: .vertical)
        model.label = label
        return label
    }

    func updateUIView(_ label: AdLabelView, context: Context) {
        label.setLabel(text)
        model.label = label
    }
}

struct NativeTrackerRepresentable: UIViewRepresentable {
    let ad: NativeAd
    let model: NativeContainerModel

    func makeUIView(context: Context) -> NativeAdView {
        let view = NativeAdView(frame: .zero)
        view.isUserInteractionEnabled = false
        view.externalLabel = { [weak model] in model?.label }
        model.tracker = view
        view.setNativeAd(ad)
        return view
    }

    func updateUIView(_ view: NativeAdView, context: Context) {
        model.tracker = view
        if view.nativeAd !== ad { view.setNativeAd(ad) }
    }

    static func dismantleUIView(_ view: NativeAdView, coordinator: ()) {
        view.setNativeAd(nil)
    }
}
