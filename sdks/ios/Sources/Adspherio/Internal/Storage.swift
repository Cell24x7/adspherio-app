// Files of the SDK (plan 15 S7): Application Support/Adspherio, excluded from backup, so the
// install id really is per install and is not restored to another phone. No Keychain (it would
// survive a reinstall) and no UserDefaults.
import Foundation
import os

final class Storage: Sendable {
    let directory: URL

    init(directory: URL) {
        self.directory = directory
    }

    static func defaultDirectory() -> URL {
        let base = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask).first
            ?? FileManager.default.temporaryDirectory
        return base.appendingPathComponent("Adspherio", isDirectory: true)
    }

    /// Creates the folder (once) and marks it excluded from backup.
    func prepare() {
        var url = directory
        if !FileManager.default.fileExists(atPath: url.path) {
            try? FileManager.default.createDirectory(at: url, withIntermediateDirectories: true)
        }
        var values = URLResourceValues()
        values.isExcludedFromBackup = true
        try? url.setResourceValues(values)
    }

    var isExcludedFromBackup: Bool {
        (try? directory.resourceValues(forKeys: [.isExcludedFromBackupKey]))?.isExcludedFromBackup == true
    }

    func read(_ name: String) -> Data? {
        try? Data(contentsOf: directory.appendingPathComponent(name))
    }

    func write(_ name: String, _ data: Data) {
        prepare()
        try? data.write(to: directory.appendingPathComponent(name), options: [.atomic])
    }

    func delete(_ name: String) {
        try? FileManager.default.removeItem(at: directory.appendingPathComponent(name))
    }
}

/// The random install id (UUID v4, plan 15 F7): never IDFA or IDFV.
enum InstallId {
    static let fileName = "install-id"

    static func load(_ storage: Storage) -> String {
        if let data = storage.read(fileName),
           let text = String(data: data, encoding: .utf8)?.trimmingCharacters(in: .whitespacesAndNewlines),
           ContractCheck.isUUIDv4(text)
        {
            return text.lowercased()
        }
        return reset(storage)
    }

    @discardableResult
    static func reset(_ storage: Storage) -> String {
        let id = UUID().uuidString.lowercased()
        storage.write(fileName, id.data(using: .utf8) ?? Data())
        return id
    }
}

/// The SDK's log. App keys, tokens and install ids are never logged.
enum Log {
    private static let log = OSLog(subsystem: "com.adspherio.sdk", category: "Adspherio")
    static let level = Locked<LogLevel>(.warning)

    static func error(_ message: @autoclosure () -> String) { write(.error, message()) }
    static func warning(_ message: @autoclosure () -> String) { write(.warning, message()) }
    static func info(_ message: @autoclosure () -> String) { write(.info, message()) }
    static func debug(_ message: @autoclosure () -> String) { write(.debug, message()) }

    private static func write(_ wanted: LogLevel, _ message: @autoclosure () -> String) {
        guard wanted.rawValue <= level.get().rawValue else { return }
        let type: OSLogType = wanted == .error ? .error : wanted == .warning ? .default : wanted == .info ? .info : .debug
        os_log("%{public}@", log: log, type: type, message())
    }
}

/// The SDK's own resources (SwiftPM only; CocoaPods ships them in the `Adspherio` bundle).
enum SdkResources {
    static var privacyManifestURL: URL? {
        #if SWIFT_PACKAGE
            return Bundle.module.url(forResource: "PrivacyInfo", withExtension: "xcprivacy")
        #else
            return nil
        #endif
    }
}
