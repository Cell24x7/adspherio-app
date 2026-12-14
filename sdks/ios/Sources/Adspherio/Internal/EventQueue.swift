// The offline event queue (plan 15 C6): one queue per app, sent when 10 events are waiting,
// every 2 s, and when the app goes to the background. Retried with backoff (2 s doubling to
// 5 min) on network errors, 5xx and 429; the server drops duplicates, so retries are safe. Kept
// in a small file (at most 200 events) and dropped after 55 minutes, since tokens expire after an
// hour.
import Foundation

actor EventQueue {
    enum Outcome: Sendable { case sent, retry, drop }

    struct Item: Sendable {
        var id: UInt64
        var t: String
        var y: String
        var w: Double?
        /// When it was queued (ms since 1970).
        var at: Int64

        var json: JSONObject {
            var json: JSONObject = ["id": NSNumber(value: id), "t": t, "y": y, "at": NSNumber(value: at)]
            if let w { json["w"] = w }
            return json
        }

        init(id: UInt64, t: String, y: String, w: Double?, at: Int64) {
            self.id = id
            self.t = t
            self.y = y
            self.w = w
            self.at = at
        }

        init?(json: JSONObject) {
            guard let id = json.number("id")?.uint64Value, let t = json.string("t"), let y = json.string("y"),
                  let at = json.int64("at")
            else { return nil }
            self.init(id: id, t: t, y: y, w: json.double("w"), at: at)
        }
    }

    typealias Sender = @Sendable ([EventItem]) async -> Outcome

    private let storage: Storage?
    private let fileName: String
    private let sender: Sender
    private let nowMs: @Sendable () -> Int64
    private(set) var items: [Item] = []
    private var nextId: UInt64 = 1
    private var sending = false
    private(set) var backoffSeconds: TimeInterval = 0
    private(set) var nextAttemptAtMs: Int64 = 0
    private var timer: Task<Void, Never>?

    init(
        storage: Storage?,
        appId: String,
        sender: @escaping Sender,
        nowMs: @escaping @Sendable () -> Int64 = { Int64(Date().timeIntervalSince1970 * 1_000) }
    ) {
        self.storage = storage
        self.fileName = "events-\(appId.filter { $0.isLetter || $0.isNumber || $0 == "-" || $0 == "_" }).json"
        self.sender = sender
        self.nowMs = nowMs
        // Expired events in the file are dropped at the first flush.
        if let data = storage?.read(fileName),
           let list = (try? JSONSerialization.jsonObject(with: data)) as? [JSONObject]
        {
            for json in list.suffix(Contract.Rules.eventsMaxQueued) {
                if let item = Item(json: json) { items.append(item) }
            }
            nextId = (items.last?.id ?? 0) + 1
        }
    }

    var count: Int { items.count }

    /// Queues one event; sends at once when 10 are waiting.
    func add(token: String, type: String, watched: Double? = nil) async {
        items.append(Item(id: nextId, t: token, y: type, w: watched, at: nowMs()))
        nextId += 1
        if items.count > Contract.Rules.eventsMaxQueued {
            items.removeFirst(items.count - Contract.Rules.eventsMaxQueued)
        }
        persist()
        if items.count >= Contract.Rules.eventsSendAt { await flush() }
    }

    /// Sends what is waiting, in batches of 20. `force` ignores the backoff (app to background).
    func flush(force: Bool = false) async {
        dropExpired()
        guard !sending, !items.isEmpty else { return }
        if !force && nowMs() < nextAttemptAtMs { return }
        sending = true
        defer { sending = false }
        var batches = 0
        while !items.isEmpty && batches < 10 {
            batches += 1
            let batch = Array(items.prefix(Contract.Rules.maxEventsPerBatch))
            let outcome = await sender(batch.map { EventItem(t: $0.t, y: $0.y, w: $0.w) })
            switch outcome {
            case .sent, .drop:
                // Ids grow, and older events left the queue before these.
                let last = batch[batch.count - 1].id
                items.removeAll { $0.id <= last }
                backoffSeconds = 0
                nextAttemptAtMs = 0
                persist()
            case .retry:
                backoffSeconds = backoffSeconds == 0
                    ? Contract.Rules.backoffStartSeconds
                    : min(backoffSeconds * 2, Contract.Rules.backoffMaxSeconds)
                nextAttemptAtMs = nowMs() + Int64(backoffSeconds * 1_000)
                persist()
                return
            }
        }
    }

    /// Sends every `seconds` while the app runs (C6).
    func start(everySeconds seconds: Int) {
        timer?.cancel()
        let interval = UInt64(max(1, seconds)) * 1_000_000_000
        timer = Task { [weak self] in
            while !Task.isCancelled {
                try? await Task.sleep(nanoseconds: interval)
                guard let self else { return }
                await self.flush()
            }
        }
    }

    func stop() {
        timer?.cancel()
        timer = nil
    }

    private func dropExpired() {
        let oldest = nowMs() - Int64(Contract.Rules.eventsMaxAgeSeconds) * 1_000
        let before = items.count
        items.removeAll { $0.at < oldest }
        if items.count != before { persist() }
    }

    private func persist() {
        guard let storage else { return }
        if items.isEmpty {
            storage.delete(fileName)
        } else if let data = try? JSONSerialization.data(withJSONObject: items.map(\.json)) {
            storage.write(fileName, data)
        }
    }
}
