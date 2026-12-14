import java.util.Properties

// The sample app (plan 15 K13): one screen per format. Its app id, key and units come from the
// git-ignored `sample/adspherio.local.properties` (D9); without it the public test ids are used.
plugins {
    alias(libs.plugins.android.application)
}

val local = Properties().apply {
    val file = project.file("adspherio.local.properties")
    if (file.exists()) file.inputStream().use { load(it) }
}

fun setting(name: String, fallback: String): String = local.getProperty(name)?.trim().takeUnless { it.isNullOrEmpty() } ?: fallback

fun quoted(value: String): String = "\"" + value.replace("\\", "\\\\").replace("\"", "\\\"") + "\""

android {
    namespace = "com.adspherio.sample"
    compileSdk = 36

    defaultConfig {
        // The demo apps' bundle (plan 15 D9): the ad server checks it against the store's.
        applicationId = "com.adspherio.sample"
        minSdk = 21
        targetSdk = 36
        versionCode = 1
        versionName = "1.0.0"
        buildConfigField("String", "SERVER_URL", quoted(setting("serverUrl", "http://10.0.2.2:4000")))
        buildConfigField("String", "APP_ID", quoted(setting("appId", "adsp-test-app")))
        buildConfigField("String", "APP_KEY", quoted(setting("appKey", "")))
        buildConfigField("String", "UNIT_BANNER", quoted(setting("unitBanner", "adsp-test-banner")))
        buildConfigField("String", "UNIT_INTERSTITIAL", quoted(setting("unitInterstitial", "adsp-test-interstitial")))
        buildConfigField("String", "UNIT_INTERSTITIAL_VIDEO", quoted(setting("unitInterstitialVideo", "adsp-test-interstitial")))
        buildConfigField("String", "UNIT_NATIVE", quoted(setting("unitNative", "adsp-test-native")))
        buildConfigField("String", "UNIT_VIDEO", quoted(setting("unitVideo", "adsp-test-video")))
        buildConfigField("boolean", "TEST_MODE", setting("testMode", "false"))
    }

    buildFeatures { buildConfig = true }

    buildTypes {
        release {
            // R8 on, as in CI (plan 15 K11), signed with the debug key so it can be installed.
            isMinifyEnabled = true
            isShrinkResources = true
            proguardFiles(getDefaultProguardFile("proguard-android-optimize.txt"), "proguard-rules.pro")
            signingConfig = signingConfigs.getByName("debug")
        }
        // The release build (R8 on the SDK and the sample) that can still use a local server: for
        // checking the minified code against the local API (`serverUrl` works in debuggable apps).
        create("minified") {
            initWith(getByName("release"))
            isDebuggable = true
            matchingFallbacks += listOf("release")
        }
    }

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_11
        targetCompatibility = JavaVersion.VERSION_11
    }

    lint {
        abortOnError = true
        checkReleaseBuilds = true
    }
}

kotlin {
    compilerOptions { jvmTarget.set(org.jetbrains.kotlin.gradle.dsl.JvmTarget.JVM_11) }
}

dependencies {
    implementation(project(":adspherio"))
}
