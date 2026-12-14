package com.adspherio.sample

import android.app.Activity
import android.util.Log
import android.view.View
import android.widget.Button
import android.widget.LinearLayout
import android.widget.ScrollView
import android.widget.TextView
import com.adspherio.sdk.AdError
import com.adspherio.sdk.AdListener

/** Small helpers so each screen stays short. */
internal fun Activity.px(dp: Int): Int = (dp * resources.displayMetrics.density + 0.5f).toInt()

internal fun Activity.column(): Pair<ScrollView, LinearLayout> {
    val column = LinearLayout(this).apply {
        orientation = LinearLayout.VERTICAL
        setPadding(px(16), px(16), px(16), px(16))
    }
    // Android 15 draws apps edge to edge: keep the content clear of the system bars.
    val scroll = ScrollView(this).apply {
        fitsSystemWindows = true
        addView(column)
    }
    setContentView(scroll)
    return scroll to column
}

internal fun Activity.text(column: LinearLayout, value: String, size: Float = 14f): TextView =
    TextView(this).apply {
        text = value
        textSize = size
        setPadding(0, px(4), 0, px(4))
        column.addView(this)
    }

internal fun Activity.button(column: LinearLayout, label: String, onClick: () -> Unit): Button =
    Button(this).apply {
        text = label
        setOnClickListener { onClick() }
        column.addView(this)
    }

internal fun Activity.spacer(column: LinearLayout, heightDp: Int) {
    column.addView(View(this), LinearLayout.LayoutParams(LinearLayout.LayoutParams.MATCH_PARENT, px(heightDp)))
}

/** Writes every callback to the screen and to Logcat (tag AdspherioSample). */
internal class StatusListener(private val status: TextView, private val name: String) : AdListener {
    fun log(line: String) {
        Log.i("AdspherioSample", "$name: $line")
        status.append("\n$line")
    }

    override fun onLoaded() = log("loaded")
    override fun onFailed(error: AdError) = log("failed: ${error.code.value} (${error.message})")
    override fun onShown() = log("shown")
    override fun onClicked() = log("clicked")
    override fun onClosed() = log("closed")
}
