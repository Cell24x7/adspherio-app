package com.adspherio.sdk.internal

import android.content.Context
import com.adspherio.sdk.internal.view.ClickOpener
import com.adspherio.sdk.internal.view.UrlPolicy

/**
 * One shown ad (or native card): its events go out once per type (R14) and its clicks open the
 * click URL only after the impression, at most once a second (F6). Main thread only.
 */
internal class AdSession(
    private val core: Core,
    private val token: String?,
    private val clickUrl: String?,
    private val onClicked: () -> Unit,
) {
    private val sent = HashSet<String>()
    private var lastClickAtMs = -CLICK_GAP_MS

    val rendered: Boolean get() = "rendered" in sent

    /** Sends an event once; false when it was sent already. */
    fun send(type: String, watched: Double? = null): Boolean {
        if (token == null || !sent.add(type)) return false
        core.enqueueEvent(token, type, watched)
        return true
    }

    fun click(context: Context) {
        if (!rendered) return
        val now = core.clock.elapsedMs()
        if (now - lastClickAtMs < CLICK_GAP_MS) return
        val url = clickUrl
        if (!UrlPolicy.allowed(url, core.serverIsHttp)) {
            SdkLog.w("click URL refused (not https)")
            return
        }
        lastClickAtMs = now
        if (ClickOpener.open(context, url!!)) onClicked()
    }

    companion object {
        const val CLICK_GAP_MS = 1_000L
    }
}

/** Dp to pixels. */
internal fun Context.dp(value: Int): Int = (value * resources.displayMetrics.density + 0.5f).toInt()
