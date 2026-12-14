// Test helpers: the contract vectors (read from sdks/contract by #filePath, skipped when missing,
// as in the iOS mirror repo, plan 15 S10/D6), a stub ad server on URLProtocol, and test windows.
import UIKit
import XCTest

@testable import Adspherio

enum Vectors {
    /// The `sdks` folder: `ADSPHERIO_SDKS_DIR` when set (xcodebuild forwards
    /// `TEST_RUNNER_ADSPHERIO_SDKS_DIR`; useful when the repo is in a folder the simulator may not
    /// read without a privacy prompt, such as ~/Documents), else found from this file:
    /// sdks/ios/Tests/AdspherioTests/TestSupport.swift.
    static var sdksDirectory: URL {
        if let path = ProcessInfo.processInfo.environment["ADSPHERIO_SDKS_DIR"], !path.isEmpty {
            return URL(fileURLWithPath: path)
        }
        return URL(fileURLWithPath: #filePath)
            .deletingLastPathComponent()  // AdspherioTests
            .deletingLastPathComponent()  // Tests
            .deletingLastPathComponent()  // ios
            .deletingLastPathComponent()  // sdks
    }

    static var contractDirectory: URL { sdksDirectory.appendingPathComponent("contract/v1") }
    static var sourcesDirectory: URL { sdksDirectory.appendingPathComponent("ios/Sources/Adspherio") }

    static func data(_ name: String) throws -> Data {
        let url = contractDirectory.appendingPathComponent(name)
        guard FileManager.default.fileExists(atPath: url.path) else {
            throw XCTSkip("contract file \(name) not found (the mirror repo has no sdks/contract)")
        }
        return try Data(contentsOf: url)
    }

    static func json(_ name: String) throws -> Any {
        try JSONSerialization.jsonObject(with: data(name))
    }
}

/// The fake device used in tests.
let testDevice = DeviceBody(
    os: "ios", osVersion: "18.2", type: .phone, screen: SizeBody(w: 393, h: 852), orientation: .portrait,
    lang: ["en-IN"], conn: .wifi, emu: true, root: false)

let testKey = "testkeytestkeytestkeytestkeytestkeytestkey"  // gitleaks:allow -- the vectors' fake key

/// A stub ad server: answers are built by `StubServer.handler`, and every request is recorded.
final class StubProtocol: URLProtocol {
    struct Recorded: Sendable {
        var path: String
        var headers: [String: String]
        var body: Data
    }

    struct Reply: Sendable {
        var status: Int
        var body: Data
        var contentType: String = "application/json"
        static func json(_ value: Any, status: Int = 200) -> Reply {
            Reply(status: status, body: (try? JSONSerialization.data(withJSONObject: value)) ?? Data())
        }
    }

    enum Behaviour: Sendable {
        case reply(Reply)
        case networkError(URLError.Code)
    }

    static let handler = Locked<(@Sendable (Recorded) -> Behaviour)?>(nil)
    static let recorded = Locked<[Recorded]>([])

    static func reset(_ handler: @escaping @Sendable (Recorded) -> Behaviour) {
        self.handler.set(handler)
        recorded.set([])
    }

    static func requests(_ path: String) -> [Recorded] { recorded.get().filter { $0.path == path } }

    override class func canInit(with request: URLRequest) -> Bool { true }
    override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }

    override func startLoading() {
        var body = request.httpBody ?? Data()
        if body.isEmpty, let stream = request.httpBodyStream {
            stream.open()
            var buffer = [UInt8](repeating: 0, count: 4_096)
            while stream.hasBytesAvailable {
                let read = stream.read(&buffer, maxLength: buffer.count)
                if read <= 0 { break }
                body.append(buffer, count: read)
            }
            stream.close()
        }
        let item = Recorded(
            path: request.url?.path ?? "", headers: request.allHTTPHeaderFields ?? [:], body: body)
        Self.recorded.update { $0.append(item) }
        let behaviour = Self.handler.get()?(item) ?? .reply(Reply(status: 404, body: Data()))
        switch behaviour {
        case let .networkError(code):
            client?.urlProtocol(self, didFailWithError: URLError(code))
        case let .reply(reply):
            let response = HTTPURLResponse(
                url: request.url!, statusCode: reply.status, httpVersion: "HTTP/1.1",
                headerFields: ["Content-Type": reply.contentType])!
            client?.urlProtocol(self, didReceive: response, cacheStoragePolicy: .notAllowed)
            client?.urlProtocol(self, didLoad: reply.body)
            client?.urlProtocolDidFinishLoading(self)
        }
    }

    override func stopLoading() {}
}

enum Fixtures {
    static let server = "http://stub.local"
    static let token = "eyJpIjoiZXhhbXBsZSJ9.c2lnbmF0dXJlLW9mLWV4YW1wbGU"  // gitleaks:allow -- fake token

    static func png(width: Int = 32, height: Int = 32) -> Data {
        let renderer = UIGraphicsImageRenderer(size: CGSize(width: width, height: height))
        return renderer.pngData { context in
            UIColor.orange.setFill()
            context.fill(CGRect(x: 0, y: 0, width: width, height: height))
        }
    }

    static var rules: [String: Any] { ["viewableMs": 1_000, "minVisiblePercent": 50, "cpvViewSeconds": 10] }

    static func banner(width: Int = 320, height: Int = 50, interstitial: [String: Any]? = nil) -> [String: Any] {
        var answer: [String: Any] = [
            "fill": true, "kind": "paid", "format": "banner", "token": token,
            "clickUrl": "\(server)/ad/v1/click?t=\(token)",
            "banner": ["url": "\(server)/img/\(width)x\(height).png", "width": width, "height": height, "alt": "Diwali sale"],
            "rules": rules, "expiresInSeconds": 3_300, "serverTime": 1_765_000_000_000,
        ]
        if let interstitial { answer["interstitial"] = interstitial }
        return answer
    }

    static func video(interstitial: [String: Any]? = nil) -> [String: Any] {
        var answer: [String: Any] = [
            "fill": true, "kind": "paid", "format": "video", "token": token,
            "clickUrl": "\(server)/ad/v1/click?t=\(token)",
            "video": [
                "url": "\(server)/video.mp4", "mime": "video/mp4", "width": 640, "height": 360,
                "durationMs": 10_000, "posterUrl": NSNull(), "skippable": true, "skipAfterSeconds": 5,
                "ctaText": "Shop now",
            ],
            "rules": ["viewableMs": 2_000, "minVisiblePercent": 50, "cpvViewSeconds": 10],
            "expiresInSeconds": 3_300, "serverTime": 1_765_000_000_000,
        ]
        if let interstitial { answer["interstitial"] = interstitial }
        return answer
    }

    static func native(count: Int) -> [String: Any] {
        let ads: [[String: Any]] = (1...count).map { index in
            [
                "token": "\(token)\(index)", "clickUrl": "\(server)/ad/v1/click?t=\(token)\(index)",
                "headline": "Headline \(index)", "body": "Hand-woven sarees, up to 40% off.",
                "brandName": "Shree Fashion", "ctaLabel": "Shop now",
                "imageUrl": "\(server)/img/native-\(index).png", "imageSmallUrl": "\(server)/img/native-small.png",
                "squareUrl": NSNull(), "logoUrl": "\(server)/img/logo.png",
            ]
        }
        return [
            "fill": true, "kind": "paid", "format": "native", "token": NSNull(), "clickUrl": NSNull(),
            "native": ["label": "sponsored", "ads": ads], "rules": rules, "expiresInSeconds": 3_300,
            "serverTime": 1_765_000_000_000,
        ]
    }

    static func noFill(_ reason: String = "no_fill") -> [String: Any] {
        ["fill": false, "reason": reason, "serverTime": 1_765_000_000_000]
    }

    static var initOK: [String: Any] { [
        "ok": true, "v": 1, "serverTime": 1_765_000_000_000, "locationEnabled": false, "testOnly": false,
        "eventsFlushSeconds": 2, "refreshSeconds": 3_600, "minSdkWarning": "none",
    ] }

    /// A stub server: init answers OK, images answer a PNG, events 204, and requests per unit.
    static func standard(requests: @escaping @Sendable (_ unit: String, _ body: [String: Any]) -> StubProtocol.Reply) -> @Sendable (StubProtocol.Recorded) -> StubProtocol.Behaviour {
        { recorded in
            switch recorded.path {
            case "/ad/v1/app/init": return .reply(.json(initOK))
            case "/ad/v1/app/events": return .reply(StubProtocol.Reply(status: 204, body: Data()))
            case "/ad/v1/app/request":
                let body = (try? JSONSerialization.jsonObject(with: recorded.body)) as? [String: Any] ?? [:]
                return .reply(requests(body["unit"] as? String ?? "", body))
            default:
                if recorded.path.hasPrefix("/img/") {
                    return .reply(StubProtocol.Reply(status: 200, body: png(), contentType: "image/png"))
                }
                return .reply(StubProtocol.Reply(status: 404, body: Data()))
            }
        }
    }
}

@MainActor
enum TestCore {
    /// A started SDK against the stub server, with its files in a new temporary folder.
    static func make(appId: String = "Ab3dEf6hIj9k", key: String = testKey, testMode: Bool = false, startedAt: TimeInterval = Uptime.seconds - 60) -> SdkCore {
        let directory = FileManager.default.temporaryDirectory.appendingPathComponent("adspherio-tests-\(UUID().uuidString)")
        let core = SdkCore(
            appId: appId, appKey: key,
            config: AdspherioConfig(testMode: testMode, serverURL: URL(string: Fixtures.server), logLevel: .none),
            storage: Storage(directory: directory), bundle: "com.example.cricket",
            protocolClasses: [StubProtocol.self], startedAt: startedAt)
        core.deviceProvider = { testDevice }
        SdkCore.shared?.stop()
        SdkCore.shared = core
        core.start()
        return core
    }
}

/// A window for viewability tests (no scene: the foreground comes from the tracker's closure).
@MainActor
func makeWindow(width: CGFloat = 400, height: CGFloat = 800) -> UIWindow {
    let window = UIWindow(frame: CGRect(x: 0, y: 0, width: width, height: height))
    window.isHidden = false
    return window
}

/// Records the delegate callbacks.
@MainActor
final class RecordingDelegate: AdspherioAdDelegate {
    var loaded = 0
    var shown = 0
    var clicked = 0
    var closed = 0
    var errors: [AdError] = []
    var onLoaded: (() -> Void)?
    var onFailed: ((AdError) -> Void)?

    func adLoaded(_ ad: AdspherioAd) {
        loaded += 1
        onLoaded?()
    }

    func adFailed(_ ad: AdspherioAd, error: AdError) {
        errors.append(error)
        onFailed?(error)
    }

    func adShown(_ ad: AdspherioAd) { shown += 1 }
    func adClicked(_ ad: AdspherioAd) { clicked += 1 }
    func adClosed(_ ad: AdspherioAd) { closed += 1 }
}

/// Waits (polling the main run loop) until `condition` is true.
@MainActor
func waitUntil(timeout: TimeInterval = 5, _ condition: () async -> Bool) async -> Bool {
    let end = Date().addingTimeInterval(timeout)
    while Date() < end {
        if await condition() { return true }
        try? await Task.sleep(nanoseconds: 20_000_000)
    }
    return await condition()
}

/// Reads request bodies like the server's schema does (strict types; the SDK itself only writes
/// them, so this parser lives in the tests).
enum TestParse {
    static func device(_ json: JSONObject?) -> DeviceBody? {
        guard let json, let os = json.string("os"), let osVersion = json.string("osVersion"),
              let type = json.string("type").flatMap(DeviceBody.Kind.init(rawValue:)),
              let screen = json.object("screen"), let w = screen.int("w"), let h = screen.int("h"),
              let orientation = json.string("orientation").flatMap(DeviceBody.Orientation.init(rawValue:)),
              let lang = json["lang"] as? [String],
              let conn = json.string("conn").flatMap(DeviceBody.Connection.init(rawValue:)),
              let emu = json.bool("emu"), let root = json.bool("root")
        else { return nil }
        return DeviceBody(
            os: os, osVersion: osVersion, type: type, screen: SizeBody(w: w, h: h), orientation: orientation,
            lang: lang, conn: conn, emu: emu, root: root)
    }

    static func app(_ json: JSONObject?) -> AppBody? {
        guard let json, let id = json.string("id"), let bundle = json.string("bundle"),
              let version = json.string("version")
        else { return nil }
        return AppBody(id: id, bundle: bundle, version: version)
    }

    static func sdk(_ json: JSONObject?) -> SdkBody? {
        guard let json, let platform = json.string("platform"), let version = json.string("version") else { return nil }
        return SdkBody(platform: platform, version: version)
    }

    static func adRequest(_ json: JSONObject) -> AdRequestBody? {
        guard let v = json.int("v"), let app = app(json.object("app")), let unit = json.string("unit"),
              let sdk = sdk(json.object("sdk")), let device = device(json.object("device")),
              let install = json.string("install")
        else { return nil }
        let slot = json.object("slot").flatMap { slot in slot.int("w").flatMap { w in slot.int("h").map { SizeBody(w: w, h: $0) } } }
        let loc = json.object("loc").flatMap { loc -> LocationBody? in
            guard let lat = loc.double("lat"), let lng = loc.double("lng"), let age = loc.int("ageS") else { return nil }
            return LocationBody(lat: lat, lng: lng, ageS: age)
        }
        return AdRequestBody(
            v: v, app: app, unit: unit, sdk: sdk, device: device, install: install, slot: slot,
            count: json.int("count"), loc: loc, test: json.bool("test"))
    }

    static func initRequest(_ json: JSONObject) -> InitRequestBody? {
        guard let v = json.int("v"), let app = app(json.object("app")), let sdk = sdk(json.object("sdk")),
              let device = device(json.object("device")), let install = json.string("install")
        else { return nil }
        return InitRequestBody(v: v, app: app, sdk: sdk, device: device, install: install)
    }
}
