// The offline event queue (plan 15 C6): batches, offline retry with backoff, expiry after 55
// minutes, at most 200 events, and the file that survives a restart.
import XCTest

@testable import Adspherio

final class EventQueueTests: XCTestCase {
    private func directory() -> Storage {
        Storage(directory: FileManager.default.temporaryDirectory.appendingPathComponent("adspherio-q-\(UUID().uuidString)"))
    }

    /// A sender whose answers the test sets, recording every batch.
    final class FakeSender: @unchecked Sendable {
        let batches = Locked<[[EventItem]]>([])
        let outcome = Locked<EventQueue.Outcome>(.sent)

        var sender: EventQueue.Sender {
            { [self] items in
                batches.update { $0.append(items) }
                return outcome.get()
            }
        }
    }

    func testSendsAtTenEventsInBatchesOfTwenty() async {
        let fake = FakeSender()
        let queue = EventQueue(storage: nil, appId: "app", sender: fake.sender)
        for index in 0..<9 { await queue.add(token: "token-\(index)", type: "rendered") }
        XCTAssertEqual(fake.batches.get().count, 0, "nothing sent before 10 events")
        await queue.add(token: "token-9", type: "rendered")
        XCTAssertEqual(fake.batches.get().count, 1)
        XCTAssertEqual(fake.batches.get().first?.count, 10)
        let count = await queue.count
        XCTAssertEqual(count, 0)

        fake.outcome.set(.retry)
        for index in 0..<45 { await queue.add(token: "t-\(index)", type: "viewable") }
        fake.outcome.set(.sent)
        await queue.flush(force: true)
        let sizes = fake.batches.get().dropFirst().map(\.count)
        XCTAssertTrue(sizes.allSatisfy { $0 <= Contract.Rules.maxEventsPerBatch }, "\(sizes)")
        let left = await queue.count
        XCTAssertEqual(left, 0)
    }

    func testOfflineRetriesWithBackoffThenSends() async {
        let fake = FakeSender()
        fake.outcome.set(.retry)
        let now = Locked<Int64>(1_765_000_000_000)
        let queue = EventQueue(storage: nil, appId: "app", sender: fake.sender, nowMs: { now.get() })
        await queue.add(token: "token-a", type: "rendered", watched: nil)
        await queue.flush()
        var backoff = await queue.backoffSeconds
        XCTAssertEqual(backoff, 2)
        // Inside the backoff nothing is sent.
        await queue.flush()
        XCTAssertEqual(fake.batches.get().count, 1)
        // The backoff doubles up to 5 minutes.
        var expected: [TimeInterval] = []
        for _ in 0..<10 {
            now.update { $0 += 400_000 }
            await queue.flush()
            backoff = await queue.backoffSeconds
            expected.append(backoff)
        }
        XCTAssertEqual(Array(expected.prefix(4)), [4, 8, 16, 32])
        XCTAssertEqual(expected.last, 300)
        // 4,000 s of retries: past 55 minutes the event was dropped instead of sent.
        let left = await queue.count
        XCTAssertEqual(left, 0)
        XCTAssertEqual(fake.batches.get().count, 9, "tried once, then at each backoff until it expired")
    }

    func testRetryThenSuccessResetsBackoff() async {
        let fake = FakeSender()
        fake.outcome.set(.retry)
        let now = Locked<Int64>(1_765_000_000_000)
        let queue = EventQueue(storage: nil, appId: "app", sender: fake.sender, nowMs: { now.get() })
        await queue.add(token: "token-a", type: "rendered")
        await queue.flush()
        fake.outcome.set(.sent)
        now.update { $0 += 2_000 }
        await queue.flush()
        let backoff = await queue.backoffSeconds
        let count = await queue.count
        XCTAssertEqual(backoff, 0)
        XCTAssertEqual(count, 0)
        XCTAssertEqual(fake.batches.get().count, 2, "the same event was retried")
        XCTAssertEqual(fake.batches.get()[0].map(\.t), fake.batches.get()[1].map(\.t))
    }

    func testEventsExpireAfter55Minutes() async {
        let fake = FakeSender()
        fake.outcome.set(.retry)
        let now = Locked<Int64>(1_765_000_000_000)
        let queue = EventQueue(storage: nil, appId: "app", sender: fake.sender, nowMs: { now.get() })
        await queue.add(token: "old-token", type: "rendered")
        now.update { $0 += Int64(Contract.Rules.eventsMaxAgeSeconds) * 1_000 + 1 }
        fake.outcome.set(.sent)
        await queue.flush(force: true)
        let count = await queue.count
        XCTAssertEqual(count, 0)
        XCTAssertTrue(fake.batches.get().allSatisfy { batch in !batch.contains { $0.t == "old-token" } } || fake.batches.get().isEmpty)
        XCTAssertEqual(fake.batches.get().count, 0, "an expired event is dropped, not sent")
    }

    func testKeepsAtMost200() async {
        let fake = FakeSender()
        fake.outcome.set(.retry)
        let queue = EventQueue(storage: nil, appId: "app", sender: fake.sender)
        for index in 0..<250 { await queue.add(token: "token-\(index)", type: "rendered") }
        let items = await queue.items
        XCTAssertEqual(items.count, Contract.Rules.eventsMaxQueued)
        XCTAssertEqual(items.first?.t, "token-50", "the oldest are dropped")
    }

    func testDroppedOnARejectedBatch() async {
        let fake = FakeSender()
        fake.outcome.set(.drop)
        let queue = EventQueue(storage: nil, appId: "app", sender: fake.sender)
        await queue.add(token: "token-a", type: "rendered")
        await queue.flush()
        let count = await queue.count
        XCTAssertEqual(count, 0)
    }

    func testSurvivesARestartInAFileExcludedFromBackup() async {
        let storage = directory()
        let fake = FakeSender()
        fake.outcome.set(.retry)
        let first = EventQueue(storage: storage, appId: "app-1", sender: fake.sender)
        await first.add(token: "token-a", type: "rendered")
        await first.add(token: "token-a", type: "video_view", watched: 10)
        XCTAssertTrue(storage.isExcludedFromBackup)
        let second = EventQueue(storage: storage, appId: "app-1", sender: fake.sender)
        let items = await second.items
        XCTAssertEqual(items.map(\.y), ["rendered", "video_view"])
        XCTAssertEqual(items.last?.w, 10)
        fake.outcome.set(.sent)
        await second.flush(force: true)
        XCTAssertNil(storage.read("events-app-1.json"), "an empty queue leaves no file")
    }
}

final class InstallIdTests: XCTestCase {
    func testRandomUUIDv4KeptInAFileExcludedFromBackup() {
        let storage = Storage(directory: FileManager.default.temporaryDirectory.appendingPathComponent("adspherio-id-\(UUID().uuidString)"))
        let id = InstallId.load(storage)
        XCTAssertTrue(ContractCheck.isUUIDv4(id))
        XCTAssertEqual(id, id.lowercased())
        XCTAssertEqual(InstallId.load(storage), id, "the same id after a restart")
        XCTAssertTrue(storage.isExcludedFromBackup)
        let reset = InstallId.reset(storage)
        XCTAssertNotEqual(reset, id)
        XCTAssertEqual(InstallId.load(storage), reset)
        storage.write(InstallId.fileName, Data("not-a-uuid".utf8))
        XCTAssertTrue(ContractCheck.isUUIDv4(InstallId.load(storage)), "a damaged file gives a new id")
    }

    func testDefaultFolderIsApplicationSupport() {
        let path = Storage.defaultDirectory().path
        XCTAssertTrue(path.contains("Application Support/Adspherio"), path)
    }
}
