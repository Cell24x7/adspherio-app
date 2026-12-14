package com.adspherio.sdk

import com.adspherio.sdk.internal.events.EventQueueCore
import com.adspherio.sdk.internal.events.FileEventStore
import com.adspherio.sdk.internal.events.MemoryEventStore
import com.adspherio.sdk.internal.events.SendResult
import com.adspherio.sdk.internal.net.QueuedEvent
import java.io.File
import java.nio.file.Files
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner

/** The offline queue (plan 15 C6): offline, retry with backoff, expiry, limits. */
@RunWith(RobolectricTestRunner::class)
class EventQueueTest {
    private var now = 1_000_000L
    private val sent = ArrayList<List<QueuedEvent>>()
    private var answer = SendResult.SENT

    private fun queue(store: MemoryEventStore = MemoryEventStore()) =
        EventQueueCore(store, { batch -> sent += batch; answer }, { now })

    private fun event(n: Int, at: Long = now) = QueuedEvent("token-$n-xxxxxxxx", "rendered", null, at)

    @Test
    fun sendsAtTenAndInBatchesOfTwenty() {
        val q = queue()
        for (n in 1..9) assertFalse(q.add(event(n)))
        assertTrue(q.add(event(10)))
        for (n in 11..45) q.add(event(n))
        q.flush()
        assertEquals(listOf(20, 20, 5), sent.map { it.size })
        assertEquals(0, q.size)
    }

    @Test
    fun offlineRetriesWithDoublingBackoffUpToFiveMinutes() {
        val q = queue()
        q.add(event(1))
        answer = SendResult.RETRY
        val waits = ArrayList<Long>()
        repeat(10) {
            q.flush()
            waits += q.backoffMs
            // Flushing again before the backoff ends sends nothing.
            val before = sent.size
            q.flush()
            assertEquals(before, sent.size)
            now = q.nextAttemptAtMs
        }
        assertEquals(listOf(2_000L, 4_000L, 8_000L, 16_000L, 32_000L, 64_000L, 128_000L, 256_000L, 300_000L, 300_000L), waits)
        assertEquals(1, q.size)
        // Back online: sent, and the backoff is reset.
        answer = SendResult.SENT
        q.flush()
        assertEquals(0, q.size)
        assertEquals(0L, q.backoffMs)
    }

    @Test
    fun eventsAreDroppedAfter55Minutes() {
        val q = queue()
        q.add(event(1, at = now - 56 * 60_000L))
        q.add(event(2, at = now - 54 * 60_000L))
        q.flush()
        assertEquals(listOf("token-2-xxxxxxxx"), sent.flatten().map { it.token })
    }

    @Test
    fun keepsAtMost200() {
        val q = queue()
        answer = SendResult.RETRY
        for (n in 1..230) q.add(event(n))
        assertEquals(200, q.size)
        assertEquals("token-31-xxxxxxxx", q.pending.first().token)
    }

    @Test
    fun refusedBatchesAreDropped() {
        val q = queue()
        answer = SendResult.DROP
        q.add(event(1))
        q.flush()
        assertEquals(0, q.size)
    }

    @Test
    fun survivesARestartThroughTheFile() {
        val dir = Files.createTempDirectory("adspherio").toFile()
        val file = File(dir, "events.json")
        answer = SendResult.RETRY
        val first = EventQueueCore(FileEventStore(file), { answer }, { now })
        first.add(QueuedEvent("token-a-xxxxxxxx", "video_view", 10.5, now))
        first.add(event(2))
        first.flush()
        val second = EventQueueCore(FileEventStore(file), { batch -> sent += batch; SendResult.SENT }, { now })
        assertEquals(2, second.size)
        second.flush()
        assertEquals(10.5, sent.single()[0].watched!!, 0.0)
        assertEquals(0, EventQueueCore(FileEventStore(file), { SendResult.SENT }, { now }).size)
        dir.deleteRecursively()
    }

    @Test
    fun aBrokenFileIsIgnored() {
        val file = File(Files.createTempDirectory("adspherio").toFile(), "events.json")
        file.writeText("not json")
        assertEquals(0, FileEventStore(file).load().size)
    }
}
