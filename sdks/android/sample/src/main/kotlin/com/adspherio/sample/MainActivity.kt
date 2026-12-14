package com.adspherio.sample

import android.app.Activity
import android.content.Intent
import android.os.Bundle
import android.widget.EditText
import android.widget.Switch
import com.adspherio.sdk.Adspherio

/** The list of formats and the two settings (server URL, test mode). */
class MainActivity : Activity() {
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        val settings = Settings(this)
        val (_, column) = column()
        text(column, "Adspherio SDK ${Adspherio.sdkVersion}", 20f)
        text(column, "App: ${BuildConfig.APP_ID}")
        text(column, "Server URL (debug builds)")
        val server = EditText(this).apply {
            setText(settings.serverUrl)
            isSingleLine = true
            column.addView(this)
        }
        @Suppress("DEPRECATION")
        val test = Switch(this).apply {
            text = "Test mode (test ads, never billed)"
            isChecked = settings.testMode
            column.addView(this)
        }
        button(column, "Save (restart the app to apply)") {
            settings.serverUrl = server.text.toString().trim()
            settings.testMode = test.isChecked
        }
        spacer(column, 16)
        button(column, "Banner") { startActivity(Intent(this, BannerActivity::class.java)) }
        button(column, "Interstitial (image)") {
            startActivity(Intent(this, InterstitialDemoActivity::class.java).putExtra(InterstitialDemoActivity.EXTRA_KIND, "image"))
        }
        button(column, "Interstitial (video)") {
            startActivity(Intent(this, InterstitialDemoActivity::class.java).putExtra(InterstitialDemoActivity.EXTRA_KIND, "video"))
        }
        button(column, "Native") { startActivity(Intent(this, NativeActivity::class.java)) }
        button(column, "Video") { startActivity(Intent(this, VideoActivity::class.java)) }
    }
}
