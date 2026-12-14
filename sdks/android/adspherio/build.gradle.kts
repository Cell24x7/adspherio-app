import org.jetbrains.kotlin.gradle.dsl.JvmTarget
import kotlinx.validation.api.dump
import kotlinx.validation.api.filterOutNonPublic
import kotlinx.validation.api.loadApiFromJvmClasses

// The Adspherio SDK library, artifact com.adspherio:sdk (plan 15 K1–K3, K11, C9, C10).
plugins {
    alias(libs.plugins.android.library)
    alias(libs.plugins.maven.publish)
}

/** Kept in step with the iOS SDK and `SDK_VERSIONS` in packages/shared (D3, D4). */
val sdkVersion = "1.0.0"

android {
    namespace = "com.adspherio.sdk"
    compileSdk = 36

    defaultConfig {
        minSdk = 21
        consumerProguardFiles("consumer-rules.pro")
        testInstrumentationRunner = "androidx.test.runner.AndroidJUnitRunner"
        aarMetadata { minCompileSdk = 21 }
    }

    buildTypes {
        release {
            // Shrinks and renames only the internal package (proguard-rules.pro), to keep the AAR
            // under 150 KB (C9). The public API is unchanged (checked by apiCheck).
            isMinifyEnabled = true
            proguardFiles(getDefaultProguardFile("proguard-android-optimize.txt"), "proguard-rules.pro")
        }
    }

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_11
        targetCompatibility = JavaVersion.VERSION_11
    }

    sourceSets {
        // The instrumented tests replay the contract's response vectors (plan 15 K12).
        getByName("androidTest").assets.directories.add(rootProject.file("../contract/v1/vectors").path)
    }

    lint {
        abortOnError = true
        warningsAsErrors = false
        checkReleaseBuilds = true
    }

    testOptions {
        unitTests {
            isIncludeAndroidResources = true
            all { test ->
                // The contract vectors are read from sdks/contract/v1 (plan 15 C3).
                test.systemProperty(
                    "adspherio.contractDir",
                    rootProject.file("../contract/v1").absolutePath,
                )
                test.systemProperty("adspherio.sdkVersion", sdkVersion)
            }
        }
    }
}

kotlin {
    explicitApi()
    compilerOptions {
        jvmTarget.set(JvmTarget.JVM_11)
    }
}

dependencies {
    // No runtime dependency but the Kotlin standard library (plan 15 C9, K1).
    testImplementation(libs.junit)
    testImplementation(libs.robolectric)
    testImplementation(libs.androidx.test.core)
    androidTestImplementation(libs.androidx.test.runner)
    androidTestImplementation(libs.androidx.test.ext.junit)
    androidTestImplementation(libs.androidx.test.core)
}

// Maven Central (plan 15 D5, docs/sdk/release.md). Credentials and the signing key come only from
// the release workflow's secrets (ORG_GRADLE_PROJECT_* variables); without a key the publication
// is unsigned, which is enough for `./gradlew :adspherio:publishToMavenLocal`.
mavenPublishing {
    publishToMavenCentral()
    // A missing GitHub secret arrives as an empty variable: no key means no signing.
    if (!providers.gradleProperty("signingInMemoryKey").orNull.isNullOrBlank()) signAllPublications()
    coordinates("com.adspherio", "sdk", sdkVersion)
    pom {
        name.set("Adspherio Android SDK")
        description.set("Banner, interstitial, native and video ads from Adspherio, the Indian ad network.")
        inceptionYear.set("2026")
        url.set("https://adspherio.com")
        licenses {
            // Same terms as the iOS SDK (Adspherio.podspec).
            license {
                name.set("Proprietary")
                url.set("https://adspherio.com")
                comments.set("Copyright Adspherio. All rights reserved.")
            }
        }
        developers {
            developer {
                id.set("adspherio")
                name.set("Adspherio")
                email.set("support@adspherio.com")
                url.set("https://adspherio.com")
            }
        }
        scm {
            url.set("https://github.com/lalitbansal40/adspherio")
            connection.set("scm:git:https://github.com/lalitbansal40/adspherio.git")
            developerConnection.set("scm:git:ssh://git@github.com/lalitbansal40/adspherio.git")
        }
    }
}

tasks.register("checkAarSize") {
    group = "verification"
    description = "Fails when the release AAR is over 150 KB (plan 15 C9)."
    dependsOn("assembleRelease")
    val aar = layout.buildDirectory.file("outputs/aar/adspherio-release.aar")
    inputs.file(aar)
    doLast {
        // The release AAR must stay under 150 KB (plan 15 C9).
        val aarSizeLimitBytes = 150L * 1024L
        val file = aar.get().asFile
        val size = file.length()
        println("Release AAR: ${file.name} = $size bytes (${size / 1024} KB, limit ${aarSizeLimitBytes / 1024} KB)")
        if (size > aarSizeLimitBytes) throw GradleException("The release AAR is $size bytes, over the ${aarSizeLimitBytes / 1024} KB budget")
    }
}

/**
 * Writes the public API of the release classes before R8 (Kotlin `internal` and private are left
 * out).
 */
abstract class ApiBuildTask : DefaultTask() {
    @get:InputFiles
    abstract val classes: ConfigurableFileCollection

    @get:OutputFile
    abstract val output: RegularFileProperty

    @TaskAction
    fun build() {
        val files = classes.asFileTree.matching { include("**/*.class") }.files.sortedBy { it.path }
        val streams = files.asSequence().map { it.inputStream() }
        val api = streams.loadApiFromJvmClasses()
        val text = api.filterOutNonPublic().dump(StringBuilder()).toString()
        output.get().asFile.writeText(text)
    }
}

/** Fails when the public API differs from the committed dump (plan 15 K2). */
abstract class ApiCheckTask : DefaultTask() {
    @get:InputFile
    abstract val committed: RegularFileProperty

    @get:InputFile
    abstract val generated: RegularFileProperty

    @TaskAction
    fun check() {
        val expected = committed.get().asFile.readText().replace("\r\n", "\n").trim()
        val actual = generated.get().asFile.readText().replace("\r\n", "\n").trim()
        if (expected != actual) {
            throw GradleException("The public API changed. Check the change, then run ./gradlew :adspherio:apiDump and commit adspherio/api/adspherio.api")
        }
    }
}

val apiBuild = tasks.register<ApiBuildTask>("apiBuild") {
    dependsOn("compileReleaseKotlin")
    classes.from(layout.buildDirectory.dir("intermediates/built_in_kotlinc/release/compileReleaseKotlin/classes"))
    output.set(layout.buildDirectory.file("api/adspherio.api"))
}

tasks.register<Copy>("apiDump") {
    group = "verification"
    description = "Writes the public API to api/adspherio.api."
    from(apiBuild.flatMap { it.output })
    into(layout.projectDirectory.dir("api"))
}

val apiCheck = tasks.register<ApiCheckTask>("apiCheck") {
    group = "verification"
    description = "Fails when the public API differs from api/adspherio.api."
    committed.set(layout.projectDirectory.file("api/adspherio.api"))
    generated.set(apiBuild.flatMap { it.output })
}

tasks.named("check") { dependsOn(apiCheck) }
