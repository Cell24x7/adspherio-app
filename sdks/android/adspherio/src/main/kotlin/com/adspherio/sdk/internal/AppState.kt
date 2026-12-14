package com.adspherio.sdk.internal

import android.app.Activity
import android.app.ActivityManager
import android.app.Application
import android.os.Bundle
import java.util.concurrent.CopyOnWriteArrayList

/**
 * Whether the app is in the foreground, counted with `ActivityLifecycleCallbacks` (plan 15 K7, no
 * `androidx.lifecycle`), when it opened (the 10-second launch rule, R13) and when the app's last
 * interstitial showed. Main thread only.
 */
internal object AppState : Application.ActivityLifecycleCallbacks {
    private var registered = false
    private var started = 0

    @Volatile
    var isForeground: Boolean = false
        private set

    /** `Clock.elapsedMs()` when the app last came to the foreground. */
    @Volatile
    var openedAtMs: Long = 0L
        private set

    /** `Clock.elapsedMs()` of the app's last interstitial, or -1. */
    @Volatile
    var lastInterstitialAtMs: Long = -1L

    var clock: Clock = Clock.System
    private val listeners = CopyOnWriteArrayList<(Boolean) -> Unit>()

    fun register(application: Application) {
        if (registered) return
        registered = true
        application.registerActivityLifecycleCallbacks(this)
        // Initialised after an activity started: read the process state once.
        val state = ActivityManager.RunningAppProcessInfo()
        try {
            ActivityManager.getMyMemoryState(state)
        } catch (_: RuntimeException) {
            return
        }
        if (state.importance <= ActivityManager.RunningAppProcessInfo.IMPORTANCE_VISIBLE) {
            isForeground = true
            openedAtMs = clock.elapsedMs()
        }
    }

    fun addListener(listener: (Boolean) -> Unit) {
        listeners += listener
    }

    /** For tests. */
    fun setForegroundForTest(foreground: Boolean, openedAt: Long = 0L) {
        isForeground = foreground
        openedAtMs = openedAt
    }

    override fun onActivityStarted(activity: Activity) {
        started += 1
        if (!isForeground) {
            isForeground = true
            openedAtMs = clock.elapsedMs()
            listeners.forEach { it(true) }
        }
    }

    override fun onActivityStopped(activity: Activity) {
        started = maxOf(0, started - 1)
        if (started == 0 && !activity.isChangingConfigurations && isForeground) {
            isForeground = false
            listeners.forEach { it(false) }
        }
    }

    override fun onActivityCreated(activity: Activity, savedInstanceState: Bundle?) = Unit
    override fun onActivityResumed(activity: Activity) = Unit
    override fun onActivityPaused(activity: Activity) = Unit
    override fun onActivitySaveInstanceState(activity: Activity, outState: Bundle) = Unit
    override fun onActivityDestroyed(activity: Activity) = Unit
}
