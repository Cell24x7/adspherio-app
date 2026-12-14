package com.adspherio.sdk

import com.adspherio.sdk.internal.device.BuildValues
import com.adspherio.sdk.internal.device.EmulatorCheck
import com.adspherio.sdk.internal.device.InstallIdStore
import com.adspherio.sdk.internal.device.RootCheck
import com.adspherio.sdk.internal.image.ImageLoader
import com.adspherio.sdk.internal.view.UrlPolicy
import java.nio.file.Files
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertTrue
import org.junit.Test

/** Emulator and root signals with fake `Build` values (plan 15 F2, F4), install id, URL rules. */
class DeviceSignalsTest {
    private val phone = BuildValues(
        fingerprint = "samsung/a15xx/a15:14/UP1A.231005.007/A155FXXU1AXB1:user/release-keys",
        hardware = "mt6789",
        product = "a15xx",
        model = "SM-A155F",
        tags = "release-keys",
    )

    private fun with(fingerprint: String = phone.fingerprint, hardware: String = phone.hardware, product: String = phone.product, model: String = phone.model, tags: String = phone.tags) =
        BuildValues(fingerprint, hardware, product, model, tags)

    @Test
    fun emulatorSignals() {
        assertFalse(EmulatorCheck.isEmulator(phone))
        assertTrue(EmulatorCheck.isEmulator(with(fingerprint = "generic/sdk_phone_x86/generic_x86:9/PSR1/1:userdebug/test-keys")))
        assertTrue(EmulatorCheck.isEmulator(with(fingerprint = "unknown/x")))
        assertTrue(EmulatorCheck.isEmulator(with(hardware = "goldfish")))
        assertTrue(EmulatorCheck.isEmulator(with(hardware = "ranchu")))
        assertTrue(EmulatorCheck.isEmulator(with(product = "sdk_gphone64_arm64")))
        assertTrue(EmulatorCheck.isEmulator(with(product = "vbox86p_emulator")))
        assertTrue(EmulatorCheck.isEmulator(with(model = "Android SDK built for x86")))
    }

    @Test
    fun rootSignals() {
        assertFalse(RootCheck.isRooted(phone) { false })
        assertTrue(RootCheck.isRooted(with(tags = "test-keys")) { false })
        assertTrue(RootCheck.isRooted(phone) { it == "/system/xbin/su" })
        // A file check that throws is not a signal.
        assertFalse(RootCheck.isRooted(phone) { throw SecurityException("denied") })
    }

    @Test
    fun installIdIsAStableUuidV4UntilReset() {
        val dir = Files.createTempDirectory("adspherio").toFile()
        val first = InstallIdStore(dir).get()
        assertTrue(InstallIdStore.UUID_V4.matches(first))
        assertEquals(first, InstallIdStore(dir).get())
        val reset = InstallIdStore(dir).reset()
        assertNotEquals(first, reset)
        assertEquals(reset, InstallIdStore(dir).get())
        dir.deleteRecursively()
    }

    @Test
    fun urlsMustBeHttpsUnlessTheServerIsHttp() {
        assertTrue(UrlPolicy.allowed("https://cdn.adspherio.com/a.png", serverIsHttp = false))
        assertFalse(UrlPolicy.allowed("http://cdn.adspherio.com/a.png", serverIsHttp = false))
        assertTrue(UrlPolicy.allowed("http://localhost:9000/a.png", serverIsHttp = true))
        assertFalse(UrlPolicy.allowed("javascript:alert(1)", serverIsHttp = true))
        assertFalse(UrlPolicy.allowed(null, serverIsHttp = true))
    }

    @Test
    fun imagesAreSampledDownToTheShownSize() {
        assertEquals(1, ImageLoader.sampleSize(640, 100, 640, 100))
        assertEquals(2, ImageLoader.sampleSize(1280, 200, 640, 100))
        assertEquals(2, ImageLoader.sampleSize(2400, 1256, 1080, 565))
        assertEquals(1, ImageLoader.sampleSize(100, 100, 0, 0))
    }
}
