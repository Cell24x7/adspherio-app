// The SDK's state for one app (plan 15 R21, C6–C8): the install id, init and its hourly refresh,
// the clock offset, ad requests and the event queue. Public calls arrive on the main thread;
// network and files run in the background.
import Foundation
import UIKit

@MainActor
final class SdkCore {
    static var shared: SdkCore?

    let appId: String
    let app: AppBody
    let config: AdspherioConfig
    let client: ApiClient
    let storage: Storage
    let events: EventQueue
    let images = ImageLoader()
    let sdk = SdkBody(platform: "ios", version: Adspherio.sdkVersion)
    /// When the SDK started: no interstitial in the first 10 seconds (R13).
    let startedAt: TimeInterval
    /// When the app last showed an interstitial (R13).
    var lastInterstitialAt: TimeInterval?

    /// What init said (R21); nil until it answered.
    private(set) var initAnswer: InitResponseBody?
    private(set) var initDone = false
    private var lastInitAt: TimeInterval = 0
    private var initWaiters: [CheckedContinuation<Void, Never>] = []
    private var refreshTask: Task<Void, Never>?
    private let install = Locked<String>("")
    private var installWaiters: [CheckedContinuation<Void, Never>] = []
    private var pendingEvents: [(token: String, type: String, watched: Double?)] = []
    private var draining = false
    /// The device part of requests; tests replace it.
    var deviceProvider: @MainActor () -> DeviceBody = { DeviceInfo.current() }

    init(
        appId: String,
        appKey: String,
        config: AdspherioConfig,
        storage: Storage = Storage(directory: Storage.defaultDirectory()),
        bundle: String? = nil,
        protocolClasses: [AnyClass]? = nil,
        startedAt: TimeInterval = Uptime.seconds
    ) {
        self.appId = appId
        self.config = config
        self.storage = storage
        self.startedAt = startedAt
        let info = Bundle.main.infoDictionary
        let bundleId = bundle ?? Bundle.main.bundleIdentifier ?? "unknown"
        let version = (info?["CFBundleShortVersionString"] as? String) ?? ""
        app = AppBody(id: appId, bundle: bundleId, version: String(version.prefix(64)))
        let userAgent = UserAgent.make(
            sdkVersion: Adspherio.sdkVersion, osVersion: DeviceInfo.osVersion, tablet: DeviceInfo.isTablet)
        client = ApiClient(
            server: SdkCore.server(for: config), appId: appId, key: appKey.isEmpty ? nil : appKey,
            userAgent: userAgent, clock: ServerClock(), protocolClasses: protocolClasses)
        let client = self.client
        let install = self.install
        let app = self.app
        let sdk = self.sdk
        events = EventQueue(storage: storage, appId: appId) { items in
            let id = install.get()
            guard !id.isEmpty else { return .retry }
            let body = EventsBody(
                v: Contract.version, app: app.id, bundle: app.bundle, install: id, sdk: sdk,
                emu: FraudSignals.isSimulator, root: FraudSignals.jailbroken, e: items)
            guard let data = try? ContractJSON.encode(body.json) else { return .drop }
            let outcome = await client.sendEvents(data)
            Log.info("events: \(items.map(\.y).joined(separator: ",")) -> \(outcome)")
            return outcome
        }
    }

    /// The ad server: the configured one only in debug builds of the SDK (F9), else production.
    static func server(for config: AdspherioConfig) -> URL {
        #if DEBUG
            if let url = config.serverURL, let scheme = url.scheme?.lowercased(),
               scheme == "https" || scheme == "http"
            {
                return url
            }
        #else
            if config.serverURL != nil { Log.warning("serverURL is used only in debug builds; using the production server") }
        #endif
        return URL(string: Contract.productionServer)!
    }

    var serverIsHttp: Bool { client.serverIsHttp }
    var installId: String { install.get() }

    // MARK: Start and init (R21)

    func start() {
        let storage = self.storage
        lastInitAt = Uptime.seconds
        Task {
            let id = await Task.detached(priority: .utility) { () -> String in
                storage.prepare()
                return InstallId.load(storage)
            }.value
            self.install.set(id)
            let waiters = self.installWaiters
            self.installWaiters = []
            waiters.forEach { $0.resume() }
            await self.runInit()
        }
        AppLifecycle.shared.onBackground { [weak self] in
            guard let self else { return }
            Task { await self.events.flush(force: true) }
        }
        AppLifecycle.shared.onForeground { [weak self] in
            guard let self else { return }
            let refresh = TimeInterval(self.initAnswer?.refreshSeconds ?? Contract.Rules.initRefreshSeconds)
            if self.initDone && Uptime.seconds - self.lastInitAt > refresh { Task { await self.runInit() } }
        }
        Task { await events.start(everySeconds: Contract.Rules.eventsFlushSeconds) }
    }

    func stop() {
        refreshTask?.cancel()
        Task { await events.stop() }
    }

    private func waitForInstallId() async {
        guard install.get().isEmpty else { return }
        await withCheckedContinuation { installWaiters.append($0) }
    }

    func runInit() async {
        await waitForInstallId()
        lastInitAt = Uptime.seconds
        let body = InitRequestBody(v: Contract.version, app: app, sdk: sdk, device: deviceProvider(), install: installId)
        var retryIn = TimeInterval(Contract.Rules.initRefreshSeconds)
        if ContractCheck.isValid(body), let data = try? ContractJSON.encode(body.json) {
            let result = await client.call(Contract.Path.initialize, body: data, as: InitResponseBody.self, retryNetwork: true)
            switch result {
            case let .success(answer) where answer.ok:
                if let time = answer.serverTime { client.clock.learn(serverTime: time) }
                initAnswer = answer
                retryIn = TimeInterval(max(60, answer.refreshSeconds ?? Contract.Rules.initRefreshSeconds))
                if let seconds = answer.eventsFlushSeconds { await events.start(everySeconds: seconds) }
                switch answer.minSdkWarning {
                case "update": Log.warning("a newer Adspherio SDK is available")
                case "unsupported": Log.error("this Adspherio SDK version is no longer supported: please update")
                default: break
                }
                if answer.testOnly == true { Log.info("the app is not approved yet: only test ads show") }
            case let .success(answer):
                Log.error("Adspherio init: \(answer.reason ?? "error")")
                retryIn = 300
            case let .failure(error):
                Log.warning("Adspherio init failed: \(error)")
                retryIn = 60
            }
        } else {
            Log.error("Adspherio init: the app id or the bundle id is not valid")
        }
        finishInit()
        scheduleRefresh(after: retryIn)
    }

    private func finishInit() {
        initDone = true
        let waiters = initWaiters
        initWaiters = []
        waiters.forEach { $0.resume() }
    }

    private func scheduleRefresh(after seconds: TimeInterval) {
        refreshTask?.cancel()
        refreshTask = Task { [weak self] in
            try? await Task.sleep(nanoseconds: UInt64(seconds * 1_000_000_000))
            guard !Task.isCancelled, let self else { return }
            await self.runInit()
        }
    }

    /// Ad loads wait for init, up to 3 s (R21).
    func waitForInit(timeout: TimeInterval = Contract.Rules.initWaitSeconds) async {
        guard !initDone else { return }
        Task { [weak self] in
            try? await Task.sleep(nanoseconds: UInt64(timeout * 1_000_000_000))
            self?.finishWaitingForInit()
        }
        await withCheckedContinuation { initWaiters.append($0) }
    }

    private func finishWaitingForInit() {
        let waiters = initWaiters
        initWaiters = []
        waiters.forEach { $0.resume() }
    }

    // MARK: Ads (R2, R3)

    func requestAd(unit: String, slot: SizeBody? = nil, count: Int? = nil) async -> Result<AdResponseBody, AdError> {
        guard ContractCheck.isPublicId(unit) else { return .failure(AdError(.badUnit, "the unit id is not valid")) }
        await waitForInstallId()
        await waitForInit()
        let location = LocationReader.current(enabled: initAnswer?.locationEnabled == true)
        let body = AdRequestBody(
            v: Contract.version, app: app, unit: unit, sdk: sdk, device: deviceProvider(), install: installId,
            slot: slot, count: count, loc: location, test: config.testMode ? true : nil)
        guard ContractCheck.isValid(body), let data = try? ContractJSON.encode(body.json) else {
            return .failure(AdError(.invalidRequest, "the request does not match the contract"))
        }
        switch await client.call(Contract.Path.request, body: data, as: AdResponseBody.self, retryNetwork: true) {
        case let .failure(error):
            return .failure(error)
        case let .success(answer):
            guard answer.fill else { return .failure(AdError.fromServer(answer.reason ?? "no_fill")) }
            return .success(answer)
        }
    }

    func url(_ text: String?) -> URL? { URLPolicy.allowed(text, serverIsHttp: serverIsHttp) }

    func image(_ text: String?) async -> UIImage? {
        guard let url = url(text) else { return nil }
        return await images.image(url, session: client.session, userAgent: client.userAgent)
    }

    // MARK: Events (R14)

    /// Queues an event, in the order of the calls.
    func track(_ token: String?, _ event: Contract.Event, watched: Double? = nil) {
        guard let token, !token.isEmpty else { return }
        pendingEvents.append((token, event.rawValue, watched))
        guard !draining else { return }
        draining = true
        Task {
            while !pendingEvents.isEmpty {
                let batch = pendingEvents
                pendingEvents = []
                for item in batch { await events.add(token: item.token, type: item.type, watched: item.watched) }
            }
            draining = false
        }
    }

    /// Events handed to `track` and not queued yet.
    var hasPendingEvents: Bool { draining || !pendingEvents.isEmpty }

    func resetInstallId() {
        let storage = self.storage
        let install = self.install
        let events = self.events
        Task {
            await events.flush(force: true)
            let id = await Task.detached(priority: .utility) { InstallId.reset(storage) }.value
            install.set(id)
        }
    }
}

/// Events of one shown ad: each type once (the server drops repeats too).
@MainActor
final class AdEvents {
    let token: String?
    private var sent: [Contract.Event] = []

    init(token: String?) { self.token = token }

    func send(_ event: Contract.Event, watched: Double? = nil) {
        guard let core = SdkCore.shared, !sent.contains(event) else { return }
        sent.append(event)
        core.track(token, event, watched: watched)
    }

    func hasSent(_ event: Contract.Event) -> Bool { sent.contains(event) }
}
