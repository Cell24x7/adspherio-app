package com.adspherio.sdk.internal.device

import android.Manifest
import android.annotation.SuppressLint
import android.content.Context
import android.content.pm.PackageManager
import android.content.res.Configuration
import android.location.Location
import android.location.LocationManager
import android.net.ConnectivityManager
import android.net.NetworkCapabilities
import android.os.Build
import android.os.Process
import android.os.SystemClock
import com.adspherio.sdk.internal.net.DeviceLocation
import com.adspherio.sdk.internal.net.DeviceSnapshot
import java.util.Locale

/** What the SDK reads about the device (plan 15 R2, F7, K9, K10). */
internal class DeviceInfo(private val context: Context, build: BuildValues = BuildValues.current()) {
    private val osVersion: String = Build.VERSION.RELEASE.orEmpty().ifEmpty { Build.VERSION.SDK_INT.toString() }
    val emulator: Boolean = EmulatorCheck.isEmulator(build)

    /** File checks: read once, lazily on a background thread. */
    val rooted: Boolean by lazy { RootCheck.isRooted(build) }

    fun isTablet(): Boolean = context.resources.configuration.smallestScreenWidthDp >= 600

    fun snapshot(): DeviceSnapshot {
        val metrics = context.resources.displayMetrics
        val configuration = context.resources.configuration
        val density = if (metrics.density > 0f) metrics.density else 1f
        val width = (metrics.widthPixels / density).toInt().coerceIn(1, 10_000)
        val height = (metrics.heightPixels / density).toInt().coerceIn(1, 10_000)
        return DeviceSnapshot(
            osVersion = osVersion,
            type = if (isTablet()) "tablet" else "phone",
            screenW = width,
            screenH = height,
            orientation = if (configuration.orientation == Configuration.ORIENTATION_LANDSCAPE ||
                (configuration.orientation == Configuration.ORIENTATION_UNDEFINED && width > height)
            ) "landscape" else "portrait",
            lang = languages(configuration),
            conn = connection(),
            emu = emulator,
            root = rooted,
        )
    }

    fun osVersion(): String = osVersion

    private fun languages(configuration: Configuration): List<String> {
        val tags = ArrayList<String>()
        if (Build.VERSION.SDK_INT >= 24) {
            val list = configuration.locales
            for (index in 0 until minOf(list.size(), 10)) tags += list.get(index).toLanguageTag()
        } else {
            tags += Locale.getDefault().toLanguageTag()
        }
        return tags.filter { it.isNotEmpty() && it != "und" && it.length <= 35 }.distinct().take(10)
    }

    private fun granted(permission: String): Boolean =
        context.checkPermission(permission, Process.myPid(), Process.myUid()) == PackageManager.PERMISSION_GRANTED

    /** Only with the app's own `ACCESS_NETWORK_STATE` (K10); only to pick the video file (R17). */
    @SuppressLint("MissingPermission")
    @Suppress("DEPRECATION")
    private fun connection(): String {
        if (!granted(Manifest.permission.ACCESS_NETWORK_STATE)) return "unknown"
        return try {
            val manager = context.getSystemService(Context.CONNECTIVITY_SERVICE) as? ConnectivityManager ?: return "unknown"
            if (Build.VERSION.SDK_INT >= 23) {
                val capabilities = manager.getNetworkCapabilities(manager.activeNetwork) ?: return "unknown"
                when {
                    capabilities.hasTransport(NetworkCapabilities.TRANSPORT_WIFI) ||
                        capabilities.hasTransport(NetworkCapabilities.TRANSPORT_ETHERNET) -> "wifi"
                    capabilities.hasTransport(NetworkCapabilities.TRANSPORT_CELLULAR) -> "cellular"
                    else -> "unknown"
                }
            } else {
                when (manager.activeNetworkInfo?.type) {
                    ConnectivityManager.TYPE_WIFI, ConnectivityManager.TYPE_ETHERNET -> "wifi"
                    ConnectivityManager.TYPE_MOBILE -> "cellular"
                    else -> "unknown"
                }
            }
        } catch (_: RuntimeException) {
            "unknown"
        }
    }

    /**
     * The last known location (K9), only when the app already holds a location permission: never
     * a request, never a prompt, no Play services. At most 30 minutes old, rounded to 2 decimals.
     */
    @SuppressLint("MissingPermission")
    fun lastLocation(maxAgeSeconds: Int = MAX_LOCATION_AGE_S): DeviceLocation? {
        if (!granted(Manifest.permission.ACCESS_COARSE_LOCATION) && !granted(Manifest.permission.ACCESS_FINE_LOCATION)) return null
        return try {
            val manager = context.getSystemService(Context.LOCATION_SERVICE) as? LocationManager ?: return null
            var best: Location? = null
            for (provider in manager.getProviders(true)) {
                val fix = manager.getLastKnownLocation(provider) ?: continue
                if (best == null || fix.elapsedRealtimeNanos > best.elapsedRealtimeNanos) best = fix
            }
            val fix = best ?: return null
            val ageS = ((SystemClock.elapsedRealtimeNanos() - fix.elapsedRealtimeNanos) / 1_000_000_000L).coerceAtLeast(0L)
            if (ageS > maxAgeSeconds) return null
            DeviceLocation(LocationRounding.round(fix.latitude), LocationRounding.round(fix.longitude), ageS.toInt())
        } catch (_: SecurityException) {
            null
        } catch (_: RuntimeException) {
            null
        }
    }

    companion object {
        const val MAX_LOCATION_AGE_S = 30 * 60
    }
}
