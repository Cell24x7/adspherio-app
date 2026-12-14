package com.adspherio.sdk

/** How much the SDK writes to Logcat (tag `Adspherio`). App keys and ad tokens are never logged. */
public enum class LogLevel { DEBUG, INFO, WARN, ERROR, NONE }

/**
 * Settings of the SDK (plan 15 K3).
 *
 * @property testMode test ads for every unit, never billed, also before the app is approved (R11).
 * @property serverUrl another ad server, for local development. Used only when the app is a
 *   debuggable build; release builds always use `https://ads.adspherio.com` (F9).
 * @property logLevel how much is written to Logcat.
 */
public class AdspherioConfig @JvmOverloads public constructor(
    public val testMode: Boolean = false,
    public val serverUrl: String? = null,
    public val logLevel: LogLevel = LogLevel.WARN,
)
