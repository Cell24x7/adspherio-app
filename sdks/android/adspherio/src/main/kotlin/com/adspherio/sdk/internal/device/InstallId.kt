package com.adspherio.sdk.internal.device

import java.io.File
import java.io.IOException
import java.util.UUID

/**
 * The random install id (plan 15 K8, F7): a UUID v4 in `noBackupFilesDir/adspherio/install`, so
 * it is not restored to another phone and a reinstall gives a new one. Never an advertising id.
 */
internal class InstallIdStore(private val directory: File) {
    private val file get() = File(directory, "install")

    @Volatile
    private var cached: String? = null

    @Synchronized
    fun get(): String {
        cached?.let { return it }
        val stored = try {
            if (file.exists()) file.readText().trim() else null
        } catch (_: IOException) {
            null
        }
        val id = if (stored != null && UUID_V4.matches(stored)) stored else newId()
        cached = id
        return id
    }

    @Synchronized
    fun reset(): String = newId().also { cached = it }

    private fun newId(): String {
        val id = UUID.randomUUID().toString()
        try {
            directory.mkdirs()
            file.writeText(id)
        } catch (_: IOException) {
            // Kept in memory for this run.
        }
        return id
    }

    companion object {
        val UUID_V4 = Regex("^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$")
    }
}
