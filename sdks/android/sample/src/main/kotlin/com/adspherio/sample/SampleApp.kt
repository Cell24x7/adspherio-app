package com.adspherio.sample

import android.app.Application
import android.content.Context
import com.adspherio.sdk.Adspherio
import com.adspherio.sdk.AdspherioConfig
import com.adspherio.sdk.LogLevel

/** Starts the SDK once, with the server URL and test mode saved on the main screen. */
class SampleApp : Application() {
    override fun onCreate() {
        super.onCreate()
        val settings = Settings(this)
        Adspherio.initialize(
            this,
            BuildConfig.APP_ID,
            BuildConfig.APP_KEY.ifEmpty { null },
            AdspherioConfig(testMode = settings.testMode, serverUrl = settings.serverUrl, logLevel = LogLevel.DEBUG),
        )
    }
}

/** The sample's two settings, kept in SharedPreferences. */
class Settings(context: Context) {
    private val prefs = context.getSharedPreferences("sample", Context.MODE_PRIVATE)

    var serverUrl: String
        get() = prefs.getString("serverUrl", null) ?: BuildConfig.SERVER_URL
        set(value) = prefs.edit().putString("serverUrl", value).apply()

    var testMode: Boolean
        get() = prefs.getBoolean("testMode", BuildConfig.TEST_MODE)
        set(value) = prefs.edit().putBoolean("testMode", value).apply()
}
