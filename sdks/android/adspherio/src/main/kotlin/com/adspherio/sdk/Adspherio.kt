package com.adspherio.sdk

import android.content.Context
import com.adspherio.sdk.internal.Sdk
import com.adspherio.sdk.internal.SdkInfo

/**
 * The Adspherio SDK (plan 15 C4, K3). Call [initialize] once, on the main thread, before loading
 * ads (in `Application.onCreate` or the first activity). Initialisation is cheap and runs in the
 * background; ad loads wait for it for up to 3 seconds.
 *
 * The SDK has no advertising id, no WebView and no third-party dependency. It declares only the
 * `INTERNET` permission.
 */
public object Adspherio {
    /** This SDK's version, sent with every request. */
    @JvmStatic
    public val sdkVersion: String
        get() = SdkInfo.VERSION

    /** True once [initialize] was called. */
    @JvmStatic
    public val isInitialized: Boolean
        get() = Sdk.core != null

    /**
     * Starts the SDK.
     *
     * @param appId the app id from the Adspherio panel, or [TestIds.APP].
     * @param appKey the app key from the panel; null only for [TestIds.APP].
     */
    @JvmStatic
    @JvmOverloads
    public fun initialize(
        context: Context,
        appId: String,
        appKey: String?,
        config: AdspherioConfig = AdspherioConfig(),
    ) {
        Sdk.initialize(context, appId, appKey, config)
    }

    /**
     * Makes a new random install id (the SDK's only id, never an advertising id). For apps that
     * let people reset their data.
     */
    @JvmStatic
    public fun resetInstallId() {
        Sdk.core?.resetInstallId()
    }

    /**
     * Public test ids that always fill with test ads, need no account or key and are never billed
     * (plan 15 R11).
     */
    public object TestIds {
        public const val APP: String = "adsp-test-app"
        public const val BANNER: String = "adsp-test-banner"
        public const val INTERSTITIAL: String = "adsp-test-interstitial"
        public const val NATIVE: String = "adsp-test-native"
        public const val VIDEO: String = "adsp-test-video"
    }
}
