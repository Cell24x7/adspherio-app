// Request signing (plan 15 R4), the User-Agent (C5), location rounding (R9) and the pure rules
// that both SDKs share with the server through sdks/contract/v1/vectors.
import CryptoKit
import Foundation

enum Signer {
    /// Lowercase hex SHA-256 of the exact body bytes.
    static func sha256Hex(_ data: Data) -> String {
        hex(Array(SHA256.hash(data: data)))
    }

    /// `ts \n METHOD \n path \n sha256(body)`.
    static func signingString(timestampMs: String, method: String, path: String, bodySha256Hex: String) -> String {
        "\(timestampMs)\n\(method.uppercased())\n\(path)\n\(bodySha256Hex.lowercased())"
    }

    /// base64url (no padding) of HMAC-SHA256 with the app key's UTF-8 bytes.
    static func signature(key: String, timestampMs: String, method: String, path: String, body: Data) -> String {
        let text = signingString(
            timestampMs: timestampMs, method: method, path: path, bodySha256Hex: sha256Hex(body))
        let mac = HMAC<SHA256>.authenticationCode(
            for: text.data(using: .utf8) ?? Data(), using: SymmetricKey(data: key.data(using: .utf8) ?? Data()))
        return base64url(Data(mac))
    }

    private static let digits = Array("0123456789abcdef".utf8)

    static func hex(_ bytes: [UInt8]) -> String {
        var out = [UInt8]()
        out.reserveCapacity(bytes.count * 2)
        for byte in bytes {
            out.append(digits[Int(byte >> 4)])
            out.append(digits[Int(byte & 0x0f)])
        }
        return String(decoding: out, as: UTF8.self)
    }

    static func base64url(_ data: Data) -> String {
        data.base64EncodedString()
            .replacingOccurrences(of: "+", with: "-")
            .replacingOccurrences(of: "/", with: "_")
            .replacingOccurrences(of: "=", with: "")
    }
}

enum UserAgent {
    /// `AdspherioSDK/<v> (iPhone; CPU iPhone OS <x_y> like Mac OS X)` or the iPad form (C5).
    static func make(sdkVersion: String, osVersion: String, tablet: Bool) -> String {
        let version = osVersion.replacingOccurrences(of: ".", with: "_")
        return tablet
            ? "AdspherioSDK/\(sdkVersion) (iPad; CPU OS \(version) like Mac OS X)"
            : "AdspherioSDK/\(sdkVersion) (iPhone; CPU iPhone OS \(version) like Mac OS X)"
    }
}

enum Coordinates {
    /// Rounds half away from zero to `decimals` (about 1 km at 2), like `roundCoordinate` in shared.
    static func round(_ value: Double, decimals: Int = Contract.Rules.locationDecimals) -> Double {
        var factor = 1.0
        for _ in 0..<decimals { factor *= 10 }
        let rounded = (abs(value) * factor).rounded(.toNearestOrAwayFromZero) / factor
        return value < 0 ? -rounded : rounded
    }
}

/// One viewability sample (R12): its state holds until the next sample.
struct ViewSample: Sendable {
    var tMs: Int
    var visiblePercent: Int
    var foreground: Bool
}

/// The viewability rule (R12, `viewableAtMs` in shared), fed one sample at a time.
struct ViewabilityClock: Sendable {
    let requiredMs: Int
    let minPercent: Int
    private(set) var start: Int?
    private(set) var firedAt: Int?

    init(requiredMs: Int, minPercent: Int = Contract.Rules.minVisiblePercent) {
        self.requiredMs = requiredMs
        self.minPercent = minPercent
    }

    /// Adds a sample; true once, when the ad becomes viewable.
    mutating func add(_ sample: ViewSample) -> Bool {
        guard firedAt == nil else { return false }
        guard sample.foreground, sample.visiblePercent >= minPercent else {
            start = nil
            return false
        }
        if start == nil { start = sample.tMs }
        if let start, sample.tMs - start >= requiredMs {
            firedAt = sample.tMs
            return true
        }
        return false
    }

    /// When the samples become viewable, or nil (the vectors' `viewableAtMs`).
    static func viewableAt(_ samples: [ViewSample], requiredMs: Int, minPercent: Int = Contract.Rules.minVisiblePercent) -> Int? {
        var clock = ViewabilityClock(requiredMs: requiredMs, minPercent: minPercent)
        for sample in samples where clock.add(sample) { return sample.tMs }
        return nil
    }
}

/// Asset and click URLs (F8): https only, http only when the configured server is http (local).
enum URLPolicy {
    static func allowed(_ text: String?, serverIsHttp: Bool) -> URL? {
        guard let text, let url = URL(string: text), let scheme = url.scheme?.lowercased(),
              url.host != nil
        else { return nil }
        if scheme == "https" { return url }
        if scheme == "http" && serverIsHttp { return url }
        return nil
    }
}

/// A value behind a lock, for the few pieces of state read from several threads.
final class Locked<Value>: @unchecked Sendable {
    private var value: Value
    private let lock = NSLock()

    init(_ value: Value) { self.value = value }

    func get() -> Value {
        lock.lock()
        defer { lock.unlock() }
        return value
    }

    func set(_ newValue: Value) {
        lock.lock()
        value = newValue
        lock.unlock()
    }

    @discardableResult
    func update<T>(_ change: (inout Value) -> T) -> T {
        lock.lock()
        defer { lock.unlock() }
        return change(&value)
    }
}

/// The server's clock (R4): the phone's time corrected by the offset learned from `serverTime`.
final class ServerClock: Sendable {
    private let offsetMs = Locked<Int64>(0)
    private let wallMs: @Sendable () -> Int64

    init(wallMs: @escaping @Sendable () -> Int64 = { Int64(Date().timeIntervalSince1970 * 1_000) }) {
        self.wallMs = wallMs
    }

    var nowMs: Int64 { wallMs() + offsetMs.get() }
    var offset: Int64 { offsetMs.get() }

    func learn(serverTime: Int64) { offsetMs.set(serverTime - wallMs()) }
}

/// Seconds since the phone started (System Boot Time, reason 35F9.1): measures time between
/// events on the phone, never sent anywhere.
enum Uptime {
    static var seconds: TimeInterval { ProcessInfo.processInfo.systemUptime }
    static var ms: Int { Int(ProcessInfo.processInfo.systemUptime * 1_000) }
}
