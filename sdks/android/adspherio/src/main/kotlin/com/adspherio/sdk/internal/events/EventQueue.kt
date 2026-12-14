package com.adspherio.sdk.internal.events

import com.adspherio.sdk.internal.net.QueuedEvent
import java.io.File
import java.io.IOException
import org.json.JSONArray
import org.json.JSONException
import org.json.JSONObject

/** What happened to a batch. */
internal enum class SendResult {
    /** Accepted (204). */
    SENT,

    /** Network error, 5xx or 429: kept and sent again later with backoff. */
    RETRY,

    /** Refused for good (another 4xx): dropped. */
    DROP,
}

internal interface EventStore {
    fun load(): List<QueuedEvent>
    fun save(events: List<QueuedEvent>)
}

/** The queue file in `noBackupFilesDir/adspherio/` (K8), written whole and renamed. */
internal class FileEventStore(private val file: File) : EventStore {
    override fun load(): List<QueuedEvent> = try {
        if (!file.exists()) emptyList() else parse(file.readText())
    } catch (_: IOException) {
        emptyList()
    } catch (_: JSONException) {
        emptyList()
    }

    override fun save(events: List<QueuedEvent>) {
        try {
            file.parentFile?.mkdirs()
            val temp = File(file.parentFile, file.name + ".tmp")
            temp.writeText(serialize(events))
            if (!temp.renameTo(file)) {
                file.delete()
                temp.renameTo(file)
            }
        } catch (_: IOException) {
            // A full disk loses queued events, never the app.
        }
    }

    companion object {
        fun serialize(events: List<QueuedEvent>): String {
            val list = JSONArray()
            for (event in events) {
                val item = JSONObject().put("t", event.token).put("y", event.type).put("q", event.queuedAtMs)
                if (event.watched != null) item.put("w", event.watched)
                list.put(item)
            }
            return list.toString()
        }

        fun parse(text: String): List<QueuedEvent> {
            val list = JSONArray(text)
            val out = ArrayList<QueuedEvent>(list.length())
            for (index in 0 until list.length()) {
                val item = list.getJSONObject(index)
                out += QueuedEvent(
                    token = item.getString("t"),
                    type = item.getString("y"),
                    watched = if (item.has("w")) item.getDouble("w") else null,
                    queuedAtMs = item.getLong("q"),
                )
            }
            return out
        }
    }
}

internal class MemoryEventStore : EventStore {
    var saved: List<QueuedEvent> = emptyList()
    override fun load(): List<QueuedEvent> = saved
    override fun save(events: List<QueuedEvent>) {
        saved = ArrayList(events)
    }
}

/**
 * The event queue of the app (plan 15 C6): sent when [FLUSH_AT] events wait, every few seconds,
 * or when the app goes to the background; at most [BATCH] per call; retried with backoff (2 s
 * doubling to 5 min) on network errors, 5xx and 429; kept in a small file (at most [MAX_EVENTS])
 * and dropped after 55 minutes, since tokens expire after an hour. Not thread-safe: the caller
 * runs it on one thread.
 */
internal class EventQueueCore(
    private val store: EventStore,
    private val sender: (List<QueuedEvent>) -> SendResult,
    private val now: () -> Long,
) {
    private val events = ArrayList<QueuedEvent>(store.load())

    var backoffMs: Long = 0L
        private set
    var nextAttemptAtMs: Long = 0L
        private set

    val size: Int get() = events.size
    val pending: List<QueuedEvent> get() = ArrayList(events)

    /** Adds an event; true when enough are waiting to send now. */
    fun add(event: QueuedEvent): Boolean {
        events += event
        while (events.size > MAX_EVENTS) events.removeAt(0)
        store.save(events)
        return events.size >= FLUSH_AT
    }

    /** Sends what is waiting, unless a backoff is running. */
    fun flush() {
        val time = now()
        dropExpired(time)
        if (events.isEmpty() || time < nextAttemptAtMs) return
        while (events.isNotEmpty()) {
            val batch = ArrayList(events.subList(0, minOf(BATCH, events.size)))
            when (sender(batch)) {
                SendResult.SENT, SendResult.DROP -> {
                    events.subList(0, batch.size).clear()
                    backoffMs = 0L
                    nextAttemptAtMs = 0L
                    store.save(events)
                }
                SendResult.RETRY -> {
                    backoffMs = if (backoffMs == 0L) FIRST_BACKOFF_MS else minOf(backoffMs * 2, MAX_BACKOFF_MS)
                    nextAttemptAtMs = now() + backoffMs
                    return
                }
            }
        }
    }

    private fun dropExpired(time: Long) {
        val before = events.size
        events.removeAll { time - it.queuedAtMs > EXPIRY_MS }
        if (events.size != before) store.save(events)
    }

    companion object {
        const val MAX_EVENTS = 200
        const val BATCH = 20
        const val FLUSH_AT = 10
        const val EXPIRY_MS = 55 * 60_000L
        const val FIRST_BACKOFF_MS = 2_000L
        const val MAX_BACKOFF_MS = 5 * 60_000L
    }
}
