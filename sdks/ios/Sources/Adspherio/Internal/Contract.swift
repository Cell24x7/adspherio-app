// The SDK ↔ ad server contract, version 1 (plan 15 C1–C5, R2, R3, R14, R21). Mirrors
// packages/shared/src/schemas/sdk.ts and sdks/contract/v1; the tests run every vector in
// sdks/contract/v1/vectors against these types.
import Foundation

enum Contract {
    static let version = 1
    static let productionServer = "https://ads.adspherio.com"

    enum Path {
        static let initialize = "/ad/v1/app/init"
        static let request = "/ad/v1/app/request"
        static let events = "/ad/v1/app/events"
        static let click = "/ad/v1/click"
    }

    enum Header {
        static let app = "X-Adspherio-App"
        static let timestamp = "X-Adspherio-Ts"
        static let signature = "X-Adspherio-Sig"
    }

    /// Reasons the server may send (R22).
    static let serverReasons = [
        "bad_request", "unknown_app", "unknown_unit", "not_app_unit", "app_mismatch",
        "bad_signature", "clock_skew", "site_not_approved", "apps_disabled", "no_fill", "error",
    ]

    /// Events the SDK sends (R14). Clicks go through the browser, never here.
    enum Event: String, CaseIterable, Sendable {
        case rendered, viewable
        case videoStart = "video_start"
        case videoQ25 = "video_q25"
        case videoQ50 = "video_q50"
        case videoQ75 = "video_q75"
        case videoComplete = "video_complete"
        case videoView = "video_view"
        case videoSkip = "video_skip"
        case videoMute = "video_mute"
        case videoUnmute = "video_unmute"
        case adClose = "ad_close"
    }

    /// Rules shared with the server (APP_RULES in shared).
    enum Rules {
        static let requestTimeout: TimeInterval = 5
        static let initWaitSeconds: TimeInterval = 3
        static let adExpirySeconds = 3_300
        static let minVisiblePercent = 50
        static let locationMaxAgeSeconds: TimeInterval = 30 * 60
        static let locationDecimals = 2
        static let interstitialLaunchGraceSeconds: TimeInterval = 10
        static let interstitialImageCloseAfterMs = 2_000
        static let interstitialVideoMaxCloseAfterMs = 15_000
        static let maxNativeCount = 4
        static let maxEventsPerBatch = 20
        static let eventsFlushSeconds = 2
        static let eventsSendAt = 10
        static let eventsMaxQueued = 200
        static let eventsMaxAgeSeconds = 3_300
        static let backoffStartSeconds: TimeInterval = 2
        static let backoffMaxSeconds: TimeInterval = 300
        static let initRefreshSeconds = 3_600
    }
}

// MARK: - Request bodies
//
// Plain structs read and written with JSONSerialization: no Codable, whose generated code would
// cost about 50 KB of the 300 KB budget (plan 15 C9).

typealias JSONObject = [String: Any]

extension Dictionary where Key == String, Value == Any {
    func string(_ key: String) -> String? { self[key] as? String }
    func number(_ key: String) -> NSNumber? {
        guard let value = self[key] as? NSNumber, CFGetTypeID(value) != CFBooleanGetTypeID() else { return nil }
        return value
    }
    func int(_ key: String) -> Int? { number(key)?.intValue }
    func int64(_ key: String) -> Int64? { number(key)?.int64Value }
    func double(_ key: String) -> Double? { number(key)?.doubleValue }
    func bool(_ key: String) -> Bool? {
        guard let value = self[key] as? NSNumber, CFGetTypeID(value) == CFBooleanGetTypeID() else { return nil }
        return value.boolValue
    }
    func object(_ key: String) -> JSONObject? { self[key] as? JSONObject }
    func objects(_ key: String) -> [JSONObject]? { self[key] as? [JSONObject] }
}

struct AppBody: Sendable {
    var id: String
    var bundle: String
    var version: String
    var json: JSONObject { ["id": id, "bundle": bundle, "version": version] }
}

struct SdkBody: Sendable {
    var platform: String
    var version: String
    var json: JSONObject { ["platform": platform, "version": version] }
}

struct SizeBody: Sendable {
    var w: Int
    var h: Int
    var json: JSONObject { ["w": w, "h": h] }
}

struct DeviceBody: Sendable {
    enum Kind: String, Sendable { case phone, tablet }
    enum Orientation: String, Sendable { case portrait, landscape }
    enum Connection: String, Sendable { case wifi, cellular, unknown }

    var os: String
    var osVersion: String
    var type: Kind
    var screen: SizeBody
    var orientation: Orientation
    var lang: [String]
    var conn: Connection
    var emu: Bool
    var root: Bool

    var json: JSONObject {
        [
            "os": os, "osVersion": osVersion, "type": type.rawValue, "screen": screen.json,
            "orientation": orientation.rawValue, "lang": lang, "conn": conn.rawValue, "emu": emu, "root": root,
        ]
    }
}

struct LocationBody: Sendable {
    var lat: Double
    var lng: Double
    var ageS: Int
    var json: JSONObject { ["lat": lat, "lng": lng, "ageS": ageS] }
}

struct InitRequestBody: Sendable {
    var v: Int
    var app: AppBody
    var sdk: SdkBody
    var device: DeviceBody
    var install: String
    var json: JSONObject { ["v": v, "app": app.json, "sdk": sdk.json, "device": device.json, "install": install] }
}

struct AdRequestBody: Sendable {
    var v: Int
    var app: AppBody
    var unit: String
    var sdk: SdkBody
    var device: DeviceBody
    var install: String
    var slot: SizeBody?
    var count: Int?
    var loc: LocationBody?
    var test: Bool?

    var json: JSONObject {
        var json: JSONObject = [
            "v": v, "app": app.json, "unit": unit, "sdk": sdk.json, "device": device.json, "install": install,
        ]
        if let slot { json["slot"] = slot.json }
        if let count { json["count"] = count }
        if let loc { json["loc"] = loc.json }
        if let test { json["test"] = test }
        return json
    }
}

struct EventItem: Sendable {
    var t: String
    var y: String
    var w: Double?
    var json: JSONObject {
        var json: JSONObject = ["t": t, "y": y]
        if let w { json["w"] = w }
        return json
    }
}

struct EventsBody: Sendable {
    var v: Int
    var app: String
    var bundle: String
    var install: String
    var sdk: SdkBody
    var emu: Bool
    var root: Bool
    var e: [EventItem]

    var json: JSONObject {
        [
            "v": v, "app": app, "bundle": bundle, "install": install, "sdk": sdk.json, "emu": emu, "root": root,
            "e": e.map(\.json),
        ]
    }
}

// MARK: - Answers

final class InitResponseBody: Sendable {
    let ok: Bool
    let serverTime: Int64?
    let locationEnabled: Bool?
    let testOnly: Bool?
    let eventsFlushSeconds: Int?
    let refreshSeconds: Int?
    let minSdkWarning: String?
    let reason: String?

    init?(json: JSONObject) {
        guard let ok = json.bool("ok") else { return nil }
        self.ok = ok
        serverTime = json.int64("serverTime")
        locationEnabled = json.bool("locationEnabled")
        testOnly = json.bool("testOnly")
        eventsFlushSeconds = json.int("eventsFlushSeconds")
        refreshSeconds = json.int("refreshSeconds")
        minSdkWarning = json.string("minSdkWarning")
        reason = json.string("reason")
    }
}

final class BannerBody: Sendable {
    let url: String
    let width: Int
    let height: Int
    let alt: String

    init?(json: JSONObject?) {
        guard let json, let url = json.string("url"), let width = json.int("width"), let height = json.int("height")
        else { return nil }
        self.url = url
        self.width = width
        self.height = height
        alt = json.string("alt") ?? ""
    }
}

final class VideoBody: Sendable {
    let url: String
    let mime: String
    let width: Int
    let height: Int
    let durationMs: Int
    let posterUrl: String?
    let skippable: Bool
    let skipAfterSeconds: Int
    let ctaText: String?

    init?(json: JSONObject?) {
        guard let json, let url = json.string("url") else { return nil }
        self.url = url
        mime = json.string("mime") ?? "video/mp4"
        width = json.int("width") ?? 0
        height = json.int("height") ?? 0
        durationMs = json.int("durationMs") ?? 0
        posterUrl = json.string("posterUrl")
        skippable = json.bool("skippable") ?? false
        skipAfterSeconds = json.int("skipAfterSeconds") ?? 0
        ctaText = json.string("ctaText")
    }
}

final class NativeCardBody: Sendable {
    let token: String
    let clickUrl: String
    let headline: String
    let body: String
    let brandName: String
    let ctaLabel: String
    let imageUrl: String
    let imageSmallUrl: String
    let squareUrl: String?
    let logoUrl: String

    init(token: String, clickUrl: String, headline: String, body: String, brandName: String, ctaLabel: String, imageUrl: String, imageSmallUrl: String, squareUrl: String?, logoUrl: String) {
        self.token = token
        self.clickUrl = clickUrl
        self.headline = headline
        self.body = body
        self.brandName = brandName
        self.ctaLabel = ctaLabel
        self.imageUrl = imageUrl
        self.imageSmallUrl = imageSmallUrl
        self.squareUrl = squareUrl
        self.logoUrl = logoUrl
    }

    convenience init?(json: JSONObject) {
        guard let token = json.string("token"), let clickUrl = json.string("clickUrl") else { return nil }
        self.init(
            token: token, clickUrl: clickUrl, headline: json.string("headline") ?? "", body: json.string("body") ?? "",
            brandName: json.string("brandName") ?? "", ctaLabel: json.string("ctaLabel") ?? "",
            imageUrl: json.string("imageUrl") ?? "", imageSmallUrl: json.string("imageSmallUrl") ?? "",
            squareUrl: json.string("squareUrl"), logoUrl: json.string("logoUrl") ?? "")
    }
}

final class NativeBody: Sendable {
    let label: String
    let ads: [NativeCardBody]

    init?(json: JSONObject?) {
        guard let json, let ads = json.objects("ads") else { return nil }
        label = json.string("label") ?? "sponsored"
        self.ads = ads.compactMap(NativeCardBody.init(json:))
    }
}

final class RulesBody: Sendable {
    let viewableMs: Int
    let minVisiblePercent: Int
    let cpvViewSeconds: Int

    init(viewableMs: Int, minVisiblePercent: Int, cpvViewSeconds: Int) {
        self.viewableMs = viewableMs
        self.minVisiblePercent = minVisiblePercent
        self.cpvViewSeconds = cpvViewSeconds
    }

    convenience init?(json: JSONObject?) {
        guard let json, let viewableMs = json.int("viewableMs") else { return nil }
        self.init(
            viewableMs: viewableMs, minVisiblePercent: json.int("minVisiblePercent") ?? Contract.Rules.minVisiblePercent,
            cpvViewSeconds: json.int("cpvViewSeconds") ?? 10)
    }
}

final class InterstitialBody: Sendable {
    let closeAfterMs: Int
    let minIntervalSeconds: Int

    init?(json: JSONObject?) {
        guard let json, let closeAfterMs = json.int("closeAfterMs") else { return nil }
        self.closeAfterMs = closeAfterMs
        minIntervalSeconds = json.int("minIntervalSeconds") ?? 0
    }
}

/// One ad answer (a class: copied often, and a struct this size costs code in every copy).
final class AdResponseBody: Sendable {
    let fill: Bool
    let reason: String?
    let kind: String?
    let format: String?
    let token: String?
    let clickUrl: String?
    let banner: BannerBody?
    let video: VideoBody?
    let native: NativeBody?
    let rules: RulesBody?
    let interstitial: InterstitialBody?
    let expiresInSeconds: Int?
    let serverTime: Int64?

    init?(json: JSONObject) {
        guard let fill = json.bool("fill") else { return nil }
        self.fill = fill
        reason = json.string("reason")
        kind = json.string("kind")
        format = json.string("format")
        token = json.string("token")
        clickUrl = json.string("clickUrl")
        banner = BannerBody(json: json.object("banner"))
        video = VideoBody(json: json.object("video"))
        native = NativeBody(json: json.object("native"))
        rules = RulesBody(json: json.object("rules"))
        interstitial = InterstitialBody(json: json.object("interstitial"))
        expiresInSeconds = json.int("expiresInSeconds")
        serverTime = json.int64("serverTime")
    }
}

// MARK: - Checks before sending

enum ContractCheck {
    private static func matches(_ value: String, _ pattern: String) -> Bool {
        value.range(of: pattern, options: .regularExpression) != nil
    }

    static func isPublicId(_ value: String) -> Bool { matches(value, "^[A-Za-z0-9_-]{4,40}$") }
    static func isBundle(_ value: String) -> Bool { matches(value, "^[A-Za-z0-9._-]{1,255}$") }
    static func isVersion(_ value: String) -> Bool { matches(value, "^[0-9A-Za-z.+_-]{1,32}$") }
    static func isUUIDv4(_ value: String) -> Bool {
        matches(value, "^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-4[0-9a-fA-F]{3}-[89abAB][0-9a-fA-F]{3}-[0-9a-fA-F]{12}$")
    }

    private static func dimensionOK(_ value: Int) -> Bool { (1...10_000).contains(value) }

    static func isValid(_ device: DeviceBody) -> Bool {
        (device.os == "ios" || device.os == "android")
            && (1...32).contains(device.osVersion.count)
            && dimensionOK(device.screen.w) && dimensionOK(device.screen.h)
            && device.lang.count <= 10
            && device.lang.allSatisfy { (1...35).contains($0.count) }
    }

    static func isValid(app: AppBody, sdk: SdkBody) -> Bool {
        isPublicId(app.id) && isBundle(app.bundle) && app.version.count <= 64
            && (sdk.platform == "ios" || sdk.platform == "android") && isVersion(sdk.version)
    }

    /// True when the server's schema (`sdkAdRequestSchema`) accepts the body.
    static func isValid(_ body: AdRequestBody) -> Bool {
        guard body.v == Contract.version, isValid(app: body.app, sdk: body.sdk),
              isPublicId(body.unit), isValid(body.device), isUUIDv4(body.install)
        else { return false }
        if let slot = body.slot, !(dimensionOK(slot.w) && dimensionOK(slot.h)) { return false }
        if let count = body.count, !(1...Contract.Rules.maxNativeCount).contains(count) { return false }
        if let loc = body.loc,
           !((-90...90).contains(loc.lat) && (-180...180).contains(loc.lng) && (0...86_400).contains(loc.ageS))
        { return false }
        return true
    }

    static func isValid(_ body: InitRequestBody) -> Bool {
        body.v == Contract.version && isValid(app: body.app, sdk: body.sdk) && isValid(body.device)
            && isUUIDv4(body.install)
    }
}

enum ContractJSON {
    /// The bytes of a request body: the signature covers exactly these bytes.
    static func encode(_ object: JSONObject) throws -> Data {
        try JSONSerialization.data(withJSONObject: object, options: [.withoutEscapingSlashes])
    }

    static func object(_ data: Data) -> JSONObject? {
        (try? JSONSerialization.jsonObject(with: data)) as? JSONObject
    }
}
