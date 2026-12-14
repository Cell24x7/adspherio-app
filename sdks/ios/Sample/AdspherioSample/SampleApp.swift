// The Adspherio sample app (plan 15 S11): every format, in UIKit and SwiftUI, against the local
// ad server (http://localhost:4000 from the simulator) or production.
//
// Settings come from LocalConfig.plist (git-ignored) or else LocalConfig.example.plist (the public
// test ids). Launch arguments for checks: `-screen banner|interstitial|native|video|swiftui` opens
// a tab, `-autoshow YES` loads and shows an interstitial on its own.
import Adspherio
import SwiftUI

@main
struct SampleApp: App {
    init() {
        let config = SampleConfig.current
        Adspherio.initialize(
            appId: config.appId,
            appKey: config.appKey,
            config: AdspherioConfig(testMode: config.testMode, serverURL: config.serverURL, logLevel: .debug))
    }

    var body: some Scene {
        WindowGroup { RootView() }
    }
}

struct SampleConfig {
    var serverURL: URL?
    var appId: String
    var appKey: String
    var testMode: Bool
    var bannerUnit: String
    var interstitialUnit: String
    var interstitialVideoUnit: String
    var nativeUnit: String
    var videoUnit: String
    var source: String

    static let current: SampleConfig = load()

    private static func load() -> SampleConfig {
        for name in ["LocalConfig", "LocalConfig.example"] {
            guard let url = Bundle.main.url(forResource: name, withExtension: "plist"),
                  let data = try? Data(contentsOf: url),
                  let plist = try? PropertyListSerialization.propertyList(from: data, format: nil) as? [String: Any]
            else { continue }
            func text(_ key: String, _ fallback: String = "") -> String { plist[key] as? String ?? fallback }
            return SampleConfig(
                serverURL: URL(string: text("ServerURL", "http://localhost:4000")),
                appId: text("AppId", Adspherio.testAppId),
                appKey: text("AppKey"),
                testMode: plist["TestMode"] as? Bool ?? false,
                bannerUnit: text("BannerUnit", Adspherio.TestUnit.banner),
                interstitialUnit: text("InterstitialUnit", Adspherio.TestUnit.interstitial),
                interstitialVideoUnit: text("InterstitialVideoUnit"),
                nativeUnit: text("NativeUnit", Adspherio.TestUnit.native),
                videoUnit: text("VideoUnit", Adspherio.TestUnit.video),
                source: name)
        }
        return SampleConfig(
            serverURL: URL(string: "http://localhost:4000"), appId: Adspherio.testAppId, appKey: "", testMode: false,
            bannerUnit: Adspherio.TestUnit.banner, interstitialUnit: Adspherio.TestUnit.interstitial,
            interstitialVideoUnit: "", nativeUnit: Adspherio.TestUnit.native, videoUnit: Adspherio.TestUnit.video,
            source: "built-in")
    }
}

enum Screen: String, CaseIterable, Hashable {
    case banner, interstitial, native, video, swiftui

    var title: String {
        switch self {
        case .banner: return "Banner"
        case .interstitial: return "Interstitial"
        case .native: return "Native"
        case .video: return "Video"
        case .swiftui: return "SwiftUI"
        }
    }

    var icon: String {
        switch self {
        case .banner: return "rectangle.bottomthird.inset.filled"
        case .interstitial: return "rectangle.inset.filled"
        case .native: return "list.bullet.rectangle"
        case .video: return "play.rectangle"
        case .swiftui: return "swift"
        }
    }
}

struct RootView: View {
    @State private var selection = Screen(rawValue: UserDefaults.standard.string(forKey: "screen") ?? "") ?? .banner

    var body: some View {
        TabView(selection: $selection) {
            ForEach(Screen.allCases, id: \.self) { screen in
                NavigationView {
                    content(for: screen)
                        .navigationTitle(screen.title)
                        .navigationBarTitleDisplayMode(.inline)
                }
                .navigationViewStyle(.stack)
                .tabItem { Label(screen.title, systemImage: screen.icon) }
                .tag(screen)
            }
        }
    }

    @ViewBuilder
    private func content(for screen: Screen) -> some View {
        switch screen {
        case .banner: UIKitScreen { BannerViewController() }
        case .interstitial: UIKitScreen { InterstitialViewController() }
        case .native: UIKitScreen { NativeViewController() }
        case .video: UIKitScreen { VideoViewController() }
        case .swiftui: SwiftUIScreen()
        }
    }
}

struct UIKitScreen<Controller: UIViewController>: UIViewControllerRepresentable {
    let make: () -> Controller

    func makeUIViewController(context: Context) -> Controller { make() }
    func updateUIViewController(_ controller: Controller, context: Context) {}
}

/// The SwiftUI wrappers: a banner, native ads in the app's own SwiftUI layout, and a video.
struct SwiftUIScreen: View {
    @StateObject private var natives = NativeModel()
    @State private var bannerStatus = "Loading…"
    @State private var videoStatus = "Loading…"

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 16) {
                Text("AdspherioBanner").font(.headline)
                AdspherioBanner(unitId: SampleConfig.current.bannerUnit, size: .banner320x50) { event in
                    bannerStatus = describe(event)
                }
                .frame(maxWidth: .infinity)
                Text(bannerStatus).font(.caption).foregroundColor(.secondary)

                Text("AdspherioNativeContainer").font(.headline)
                if natives.ads.isEmpty {
                    Text(natives.status).font(.caption).foregroundColor(.secondary)
                }
                ForEach(natives.ads.indices, id: \.self) { index in
                    let ad = natives.ads[index]
                    AdspherioNativeContainer(ad: ad) {
                        HStack(alignment: .top, spacing: 12) {
                            if let logo = ad.logo {
                                Image(uiImage: logo).resizable().frame(width: 48, height: 48).cornerRadius(6)
                            }
                            VStack(alignment: .leading, spacing: 4) {
                                Text(ad.headline).font(.subheadline.bold())
                                Text(ad.body).font(.caption)
                                Text(ad.callToAction).font(.caption.bold()).foregroundColor(.orange)
                            }
                            Spacer(minLength: 60)
                        }
                        .padding(12)
                        .background(Color(.secondarySystemBackground))
                        .cornerRadius(10)
                    }
                }

                Text("AdspherioVideo").font(.headline)
                AdspherioVideo(unitId: SampleConfig.current.videoUnit) { event in
                    videoStatus = describe(event)
                }
                Text(videoStatus).font(.caption).foregroundColor(.secondary)
                Text("Server: \(SampleConfig.current.serverURL?.absoluteString ?? "production") · app \(SampleConfig.current.appId) · \(SampleConfig.current.source)")
                    .font(.caption2).foregroundColor(.secondary)
            }
            .padding()
        }
        .onAppear { natives.loadOnce() }
    }

    private func describe(_ event: AdspherioAdEvent) -> String {
        switch event {
        case .loaded: return "Loaded"
        case let .failed(error): return "Failed: \(error)"
        case .shown: return "Shown"
        case .clicked: return "Clicked"
        case .closed: return "Closed"
        }
    }
}

@MainActor
final class NativeModel: ObservableObject {
    @Published var ads: [NativeAd] = []
    @Published var status = "Loading…"
    private let loader = NativeAdLoader(unitId: SampleConfig.current.nativeUnit)
    private var started = false

    func loadOnce() {
        guard !started else { return }
        started = true
        loader.load(count: 2) { [weak self] result in
            switch result {
            case let .success(ads): self?.ads = ads
            case let .failure(error): self?.status = "Failed: \(error)"
            }
        }
    }
}
