buildscript {
    repositories { mavenCentral() }
    dependencies {
        // The binary compatibility validator's engine, for the public API dump (plan 15 K2). Its
        // Gradle plugin does not see AGP 9's built-in Kotlin, so adspherio/build.gradle.kts
        // registers `apiDump` and `apiCheck` itself.
        classpath(libs.binary.compatibility.validator)
        classpath(libs.kotlin.metadata.jvm)
        classpath(libs.asm)
        classpath(libs.asm.tree)
    }
}

plugins {
    alias(libs.plugins.android.library) apply false
    alias(libs.plugins.android.application) apply false
    alias(libs.plugins.maven.publish) apply false
}
