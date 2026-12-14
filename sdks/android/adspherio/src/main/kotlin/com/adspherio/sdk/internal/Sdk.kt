package com.adspherio.sdk.internal

import android.app.Application
import android.content.Context
import android.content.pm.ApplicationInfo
import android.os.Handler
import android.os.Looper
import com.adspherio.sdk.AdError
import com.adspherio.sdk.AdErrorCode
import com.adspherio.sdk.AdspherioConfig
import com.adspherio.sdk.internal.device.DeviceInfo
import com.adspherio.sdk.internal.device.InstallIdStore
import com.adspherio.sdk.internal.events.EventQueueCore
import com.adspherio.sdk.internal.events.FileEventStore
import com.adspherio.sdk.internal.events.SendResult
import com.adspherio.sdk.internal.image.ImageLoader
import com.adspherio.sdk.internal.net.AdAnswer
import com.adspherio.sdk.internal.net.AnswerParser
import com.adspherio.sdk.internal.net.ApiClient
import com.adspherio.sdk.internal.net.AppIdentity
import com.adspherio.sdk.internal.net.Bodies
import com.adspherio.sdk.internal.net.Contract
import com.adspherio.sdk.internal.net.InitAnswer
import com.adspherio.sdk.internal.net.QueuedEvent
import com.adspherio.sdk.internal.net.RequestValidator
import com.adspherio.sdk.internal.net.Transport
import com.adspherio.sdk.internal.net.UrlConnectionTransport
import com.adspherio.sdk.internal.net.UserAgent
import java.io.File
import java.io.IOException
import java.net.SocketTimeoutException
import java.util.concurrent.CountDownLatch
import java.util.concurrent.ExecutorService
import java.util.concurrent.Executors
import java.util.concurrent.ScheduledExecutorService
import java.util.concurrent.ThreadFactory
import java.util.concurrent.TimeUnit
import org.json.JSONException

/** The started SDK (plan 15 C7, C8, R21): one per process. */
internal object Sdk {
    @Volatile
    var core: Core? = null
        private set

    fun initialize(context: Context, appId: String, appKey: String?, config: AdspherioConfig) {
        if (Looper.myLooper() != Looper.getMainLooper()) {
            Handler(Looper.getMainLooper()).post { initialize(context, appId, appKey, config) }
            return
        }
        SdkLog.level = config.logLevel
        val app = context.applicationContext ?: context
        if (appId.isBlank()) {
            SdkLog.e("initialize: the app id is empty")
            return
        }
        if (appKey.isNullOrEmpty() && appId != Contract.TEST_APP_ID) {
            SdkLog.e("initialize: the app key is missing (only the test app id works without one)")
            return
        }
        val current = core
        if (current != null) {
            if (current.sameSetup(appId, appKey, config)) return
            current.shutdown()
        }
        (app as? Application)?.let { AppState.register(it) }
        core = Core(app, appId, appKey, config, serverUrlFor(app, config)).also { it.start() }
    }

    /** The configured server only in debuggable apps (F9); release builds use the default. */
    private fun serverUrlFor(context: Context, config: AdspherioConfig): String {
        val custom = config.serverUrl?.trim()?.trimEnd('/')
        if (custom.isNullOrEmpty()) return Contract.DEFAULT_SERVER
        val debuggable = context.applicationInfo.flags and ApplicationInfo.FLAG_DEBUGGABLE != 0
        if (!debuggable) {
            SdkLog.w("serverUrl is used only in debug builds; using ${Contract.DEFAULT_SERVER}")
            return Contract.DEFAULT_SERVER
        }
        if (!custom.startsWith("https://") && !custom.startsWith("http://")) {
            SdkLog.e("serverUrl must start with http:// or https://")
            return Contract.DEFAULT_SERVER
        }
        return custom
    }

    /** For tests. */
    fun install(core: Core?) {
        this.core?.shutdown()
        this.core = core
    }
}

private fun threads(name: String) = ThreadFactory { runnable ->
    Thread(runnable, name).apply {
        isDaemon = true
        priority = Thread.NORM_PRIORITY - 1
    }
}

/** What a load gives back on the main thread. */
internal sealed class LoadResult {
    class Loaded(val fill: AdAnswer.Fill, val loadedAtMs: Long) : LoadResult()
    class Failed(val error: AdError) : LoadResult()
}

internal class Core(
    val context: Context,
    val appId: String,
    private val appKey: String?,
    val config: AdspherioConfig,
    val serverUrl: String,
    val transport: Transport = UrlConnectionTransport(),
    val clock: Clock = Clock.System,
    val device: DeviceInfo = DeviceInfo(context),
    storageDir: File = File(context.noBackupFilesDir, "adspherio"),
) {
    val main = Handler(Looper.getMainLooper())
    val serverIsHttp: Boolean = serverUrl.startsWith("http://")
    private val network: ExecutorService = Executors.newSingleThreadExecutor(threads("adspherio-net"))
    private val eventsThread: ScheduledExecutorService = Executors.newSingleThreadScheduledExecutor(threads("adspherio-events"))
    private val imageThreads: ExecutorService = Executors.newFixedThreadPool(2, threads("adspherio-img"))
    private val installIds = InstallIdStore(storageDir)
    val identity = AppIdentity(appId, context.packageName, appVersion(context), SdkInfo.VERSION)
    val api = ApiClient(serverUrl, appId, appKey, transport, clock) { userAgent() }
    val images = ImageLoader(transport, imageThreads, serverIsHttp) { userAgent() }
    private val initDone = CountDownLatch(1)

    @Volatile
    var initAnswer: InitAnswer? = null
        private set

    @Volatile
    private var initAtMs = 0L

    @Volatile
    private var flushSeconds = 2

    @Volatile
    private var shutDown = false
    private val storeFile = File(storageDir, "events.json")

    /** Used on the events thread only. */
    private val queue: EventQueueCore by lazy {
        EventQueueCore(FileEventStore(storeFile), ::sendEvents) { clock.nowMs() }
    }

    /** Sees every event as it is queued (tests). */
    @Volatile
    var eventObserver: ((token: String, type: String, watched: Double?) -> Unit)? = null

    fun sameSetup(appId: String, appKey: String?, config: AdspherioConfig): Boolean =
        appId == this.appId && appKey == this.appKey && config.testMode == this.config.testMode &&
            config.serverUrl == this.config.serverUrl

    fun userAgent(): String = UserAgent.android(SdkInfo.VERSION, device.osVersion(), if (device.isTablet()) "tablet" else "phone")

    fun installId(): String = installIds.get()

    fun resetInstallId() {
        network.execute { installIds.reset() }
    }

    fun start() {
        scheduleFlush()
        AppState.addListener { foreground -> if (!foreground && !shutDown) eventsThread.execute { flushNow() } }
        network.execute { runInit() }
    }

    fun shutdown() {
        shutDown = true
        eventsThread.execute { flushNow() }
        eventsThread.shutdown()
        network.shutdown()
        imageThreads.shutdown()
    }

    // ---------------------------------------------------------------------------------------
    // Init (R21)
    // ---------------------------------------------------------------------------------------

    private fun runInit() {
        try {
            val body = Bodies.init(identity, device.snapshot(), installId()).toString()
            val sentAt = clock.nowMs()
            val response = api.post(Contract.PATH_INIT, body)
            val answer = AnswerParser.init(response.body)
            if (answer.ok) {
                api.learnOffset(answer.serverTime, sentAt, clock.nowMs())
                flushSeconds = answer.eventsFlushSeconds
                when (answer.minSdkWarning) {
                    "update" -> SdkLog.w("a newer Adspherio SDK is available")
                    "unsupported" -> SdkLog.e("this Adspherio SDK version is no longer supported: please update")
                }
                if (answer.testOnly && !config.testMode && appId != Contract.TEST_APP_ID) {
                    SdkLog.w("the app is not approved yet: only test ads show (test mode)")
                }
            } else {
                SdkLog.e("init: ${Contract.hintFor(answer.reason.orEmpty())}")
            }
            initAnswer = answer
        } catch (_: IOException) {
            SdkLog.w("init: the ad server could not be reached")
        } catch (_: JSONException) {
            SdkLog.w("init: the ad server's answer could not be read")
        } finally {
            initAtMs = clock.elapsedMs()
            initDone.countDown()
        }
    }

    /** On the network thread: waits for init (up to 3 s) and calls it again every hour. */
    private fun awaitInit() {
        initDone.await(INIT_WAIT_MS, TimeUnit.MILLISECONDS)
        val answer = initAnswer
        val refreshMs = (answer?.refreshSeconds ?: 3_600) * 1_000L
        if (initDone.count == 0L && (answer == null || clock.elapsedMs() - initAtMs > refreshMs)) runInit()
    }

    // ---------------------------------------------------------------------------------------
    // Ad requests (R2, R3, C6)
    // ---------------------------------------------------------------------------------------

    /** Loads one answer; [done] runs on the main thread. */
    fun requestAd(
        unitId: String,
        slot: Pair<Int, Int>? = null,
        count: Int? = null,
        prepare: ((AdAnswer.Fill) -> AdError?)? = null,
        done: (LoadResult) -> Unit,
    ) {
        if (shutDown) {
            done(LoadResult.Failed(AdError(AdErrorCode.NOT_INITIALIZED, "the SDK was restarted")))
            return
        }
        network.execute {
            val result = try {
                loadBlocking(unitId, slot, count, prepare)
            } catch (error: RuntimeException) {
                SdkLog.e("ad load failed: ${error.javaClass.simpleName}")
                LoadResult.Failed(AdError(AdErrorCode.INTERNAL, "internal error"))
            }
            main.post { done(result) }
        }
    }

    private fun loadBlocking(
        unitId: String,
        slot: Pair<Int, Int>?,
        count: Int?,
        prepare: ((AdAnswer.Fill) -> AdError?)?,
    ): LoadResult {
        awaitInit()
        val init = initAnswer
        val location = if (init?.ok == true && init.locationEnabled) device.lastLocation() else null
        val body = Bodies.request(
            app = identity,
            unit = unitId,
            device = device.snapshot(),
            install = installId(),
            slot = slot,
            count = count,
            loc = location,
            test = config.testMode,
        )
        RequestValidator.check(body)?.let { problem ->
            SdkLog.e("ad request not sent: $problem")
            return LoadResult.Failed(AdError(AdErrorCode.INVALID_REQUEST, problem))
        }
        val text = body.toString()
        var attempt = 0
        while (true) {
            try {
                val response = api.post(Contract.PATH_REQUEST, text)
                if (response.status >= 500) throw IOException("HTTP ${response.status}")
                return when (val answer = AnswerParser.ad(response.body)) {
                    is AdAnswer.NoFill -> {
                        val code = Contract.errorFor(answer.reason)
                        if (code == AdErrorCode.NO_FILL) SdkLog.d("no ad for $unitId") else SdkLog.e("unit $unitId: ${Contract.hintFor(answer.reason)}")
                        LoadResult.Failed(AdError(code, Contract.hintFor(answer.reason)))
                    }
                    is AdAnswer.Fill -> {
                        SdkLog.d("ad for $unitId: ${answer.kind} ${answer.format}")
                        val problem = prepare?.invoke(answer)
                        if (problem != null) LoadResult.Failed(problem) else LoadResult.Loaded(answer, clock.elapsedMs())
                    }
                }
            } catch (error: IOException) {
                // One retry on a network error, none on no-fill (C6).
                if (attempt++ == 0) continue
                return if (error is SocketTimeoutException) {
                    LoadResult.Failed(AdError(AdErrorCode.TIMEOUT, "the ad server did not answer in time"))
                } else {
                    LoadResult.Failed(AdError(AdErrorCode.NETWORK, "the ad server could not be reached"))
                }
            } catch (_: JSONException) {
                return LoadResult.Failed(AdError(AdErrorCode.INTERNAL, "the ad server's answer could not be read"))
            }
        }
    }

    // ---------------------------------------------------------------------------------------
    // Events (R14, C6)
    // ---------------------------------------------------------------------------------------

    fun enqueueEvent(token: String, type: String, watched: Double? = null) {
        if (shutDown) return
        eventObserver?.invoke(token, type, watched)
        val event = QueuedEvent(token, type, watched, clock.nowMs())
        eventsThread.execute { if (queue.add(event)) queue.flush() }
    }

    private fun flushNow() {
        queue.flush()
    }

    private fun scheduleFlush() {
        if (shutDown) return
        try {
            eventsThread.schedule({
                flushNow()
                scheduleFlush()
            }, flushSeconds.toLong(), TimeUnit.SECONDS)
        } catch (_: java.util.concurrent.RejectedExecutionException) {
            // Shut down.
        }
    }

    private fun sendEvents(events: List<QueuedEvent>): SendResult {
        val body = Bodies.events(identity, installId(), device.emulator, device.rooted, events).toString()
        return try {
            val response = api.post(Contract.PATH_EVENTS, body, ApiClient.EVENTS_TIMEOUT_MS)
            val result = when {
                response.status in 200..299 -> SendResult.SENT
                response.status == 429 || response.status >= 500 -> SendResult.RETRY
                else -> SendResult.DROP
            }
            SdkLog.d("events: ${events.size} ${events.joinToString(",") { it.type }} -> HTTP ${response.status}")
            result
        } catch (_: IOException) {
            SdkLog.d("events: ${events.size} kept for a retry (network)")
            SendResult.RETRY
        }
    }

    /** Runs a blocking job (image preloading) on an image thread; answers on the main thread. */
    fun <T> background(job: () -> T, done: (T) -> Unit) {
        imageThreads.execute {
            val value = job()
            main.post { done(value) }
        }
    }

    companion object {
        const val INIT_WAIT_MS = 3_000L

        private fun appVersion(context: Context): String = try {
            @Suppress("DEPRECATION")
            context.packageManager.getPackageInfo(context.packageName, 0).versionName.orEmpty()
        } catch (_: Exception) {
            ""
        }
    }
}
