// What the SDK knows about the device (plan 15 R2, F2, F4, F7, S9): OS and version, phone or
// tablet, screen size in points, orientation, languages, connection type, simulator and jailbreak
// signals, and (only when allowed) a rounded location. No device model, maker, advertising id,
// IDFV or app list, ever.
import CoreLocation
import Foundation
import Network
import UIKit

/// Wi-Fi or mobile data, only to pick the video file (R17). Needs no permission.
final class ConnectionMonitor: Sendable {
    static let shared = ConnectionMonitor()
    private let state = Locked<DeviceBody.Connection>(.unknown)
    private let monitor = NWPathMonitor()

    private init() {
        let state = self.state
        monitor.pathUpdateHandler = { path in
            if path.status != .satisfied {
                state.set(.unknown)
            } else if path.usesInterfaceType(.wifi) || path.usesInterfaceType(.wiredEthernet) {
                state.set(.wifi)
            } else if path.usesInterfaceType(.cellular) {
                state.set(.cellular)
            } else {
                state.set(.unknown)
            }
        }
        monitor.start(queue: DispatchQueue(label: "com.adspherio.sdk.network", qos: .utility))
    }

    var current: DeviceBody.Connection { state.get() }
}

/// Fraud signals (F2, F4): sent to the server, which decides. Never block anything on the phone.
enum FraudSignals {
    /// A simulator build (F2).
    static var isSimulator: Bool {
        #if targetEnvironment(simulator)
            return true
        #else
            return false
        #endif
    }

    /// Well-known jailbreak paths (F4). Only `fileExists`: no file dates. The simulator sees the
    /// Mac's files, so it is never "jailbroken".
    static let jailbreakPaths = [
        "/Applications/Cydia.app",
        "/Applications/Sileo.app",
        "/Library/MobileSubstrate/MobileSubstrate.dylib",
        "/usr/sbin/sshd",
        "/etc/apt",
        "/private/var/lib/apt/",
        "/usr/bin/ssh",
        "/var/jb",
        "/private/var/stash",
    ]

    static func isJailbroken(fileExists: (String) -> Bool = { FileManager.default.fileExists(atPath: $0) }) -> Bool {
        if isSimulator { return false }
        return jailbreakPaths.contains(where: fileExists)
    }

    static let jailbroken: Bool = isJailbroken()
}

@MainActor
enum DeviceInfo {
    /// The device part of every request (R2), read on the main thread.
    static func current(emulator: Bool = FraudSignals.isSimulator, rooted: Bool = FraudSignals.jailbroken) -> DeviceBody {
        let device = UIDevice.current
        let bounds = UIScreen.main.bounds
        let width = max(1, Int(bounds.width.rounded()))
        let height = max(1, Int(bounds.height.rounded()))
        return DeviceBody(
            os: "ios",
            osVersion: String(device.systemVersion.prefix(32)),
            type: device.userInterfaceIdiom == .pad ? .tablet : .phone,
            screen: SizeBody(w: min(width, 10_000), h: min(height, 10_000)),
            orientation: width > height ? .landscape : .portrait,
            lang: languages(),
            conn: ConnectionMonitor.shared.current,
            emu: emulator,
            root: rooted
        )
    }

    static var isTablet: Bool { UIDevice.current.userInterfaceIdiom == .pad }
    static var osVersion: String { UIDevice.current.systemVersion }

    static func languages(_ preferred: [String] = Locale.preferredLanguages) -> [String] {
        Array(preferred.filter { (1...35).contains($0.count) }.prefix(10))
    }
}

/// Device location (S9): only when init said `locationEnabled` and the app is already allowed.
/// Reads the cached fix: never asks for permission, never starts updates.
@MainActor
enum LocationReader {
    static func current(
        enabled: Bool,
        manager: @autoclosure () -> CLLocationManager = CLLocationManager(),
        now: Date = Date()
    ) -> LocationBody? {
        guard enabled else { return nil }
        let manager = manager()
        let status = manager.authorizationStatus
        guard status == .authorizedWhenInUse || status == .authorizedAlways else { return nil }
        guard let fix = manager.location else { return nil }
        return body(for: fix, now: now)
    }

    static func body(for fix: CLLocation, now: Date) -> LocationBody? {
        let age = now.timeIntervalSince(fix.timestamp)
        guard age > -60, age <= Contract.Rules.locationMaxAgeSeconds,
              CLLocationCoordinate2DIsValid(fix.coordinate)
        else { return nil }
        return LocationBody(
            lat: Coordinates.round(fix.coordinate.latitude),
            lng: Coordinates.round(fix.coordinate.longitude),
            ageS: max(0, Int(age))
        )
    }
}
