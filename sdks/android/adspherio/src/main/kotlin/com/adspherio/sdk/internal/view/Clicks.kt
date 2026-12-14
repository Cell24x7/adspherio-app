package com.adspherio.sdk.internal.view

import android.annotation.SuppressLint
import android.content.ActivityNotFoundException
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.Bundle
import android.view.MotionEvent
import android.view.View
import android.view.accessibility.AccessibilityManager
import android.view.accessibility.AccessibilityNodeInfo
import com.adspherio.sdk.internal.SdkLog

/**
 * Counts only real taps (plan 15 F6): a touch down and up inside the view, not hidden by another
 * window. `performClick()` from code never counts. People using TalkBack (touch exploration)
 * click through the accessibility action.
 */
internal class TapDetector(private val onTap: () -> Unit) : View.OnTouchListener {
    private var downInside = false

    @SuppressLint("ClickableViewAccessibility")
    fun attach(view: View) {
        view.setOnTouchListener(this)
        view.isClickable = true
        view.accessibilityDelegate = object : View.AccessibilityDelegate() {
            override fun performAccessibilityAction(host: View, action: Int, args: Bundle?): Boolean {
                if (action == AccessibilityNodeInfo.ACTION_CLICK && touchExploration(host.context)) {
                    onTap()
                    return true
                }
                return super.performAccessibilityAction(host, action, args)
            }
        }
    }

    override fun onTouch(view: View, event: MotionEvent): Boolean {
        when (event.actionMasked) {
            MotionEvent.ACTION_DOWN -> downInside = inside(view, event) && !obscured(event)
            MotionEvent.ACTION_MOVE -> if (!inside(view, event)) downInside = false
            MotionEvent.ACTION_UP -> {
                val tap = downInside && inside(view, event) && !obscured(event)
                downInside = false
                if (tap) {
                    view.performClick()
                    onTap()
                }
            }
            MotionEvent.ACTION_CANCEL -> downInside = false
        }
        return true
    }

    private fun inside(view: View, event: MotionEvent): Boolean =
        event.x >= 0f && event.y >= 0f && event.x <= view.width && event.y <= view.height

    private fun obscured(event: MotionEvent): Boolean =
        event.flags and MotionEvent.FLAG_WINDOW_IS_OBSCURED != 0

    private fun touchExploration(context: Context): Boolean {
        val manager = context.getSystemService(Context.ACCESSIBILITY_SERVICE) as? AccessibilityManager ?: return false
        return manager.isEnabled && manager.isTouchExplorationEnabled
    }
}

/**
 * Opens the ad's click URL (our `/click` redirect) in the browser (plan 15 K6): the Custom Tabs
 * protocol without the AndroidX library (`ACTION_VIEW` with the session extra), then a plain
 * browser intent.
 */
internal object ClickOpener {
    private const val EXTRA_SESSION = "android.support.customtabs.extra.SESSION"

    fun open(context: Context, url: String): Boolean {
        val uri = Uri.parse(url)
        val customTab = Intent(Intent.ACTION_VIEW, uri).apply {
            addCategory(Intent.CATEGORY_BROWSABLE)
            putExtras(Bundle().apply { putBinder(EXTRA_SESSION, null) })
        }
        if (start(context, customTab)) return true
        return start(context, Intent(Intent.ACTION_VIEW, uri))
    }

    private fun start(context: Context, intent: Intent): Boolean = try {
        if (context !is android.app.Activity) intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
        context.startActivity(intent)
        true
    } catch (_: ActivityNotFoundException) {
        false
    } catch (error: RuntimeException) {
        SdkLog.w("could not open the ad's page: ${error.javaClass.simpleName}")
        false
    }
}

/** Asset and click URLs must be https, or http when the configured server is http (F8). */
internal object UrlPolicy {
    fun allowed(url: String?, serverIsHttp: Boolean): Boolean {
        if (url.isNullOrEmpty()) return false
        val lower = url.lowercase()
        return lower.startsWith("https://") || (serverIsHttp && lower.startsWith("http://"))
    }
}
