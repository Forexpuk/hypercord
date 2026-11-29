plugins {
    id("com.android.application")
    id("com.google.gms.google-services")
}

// Lock shipped app, unit-test and build-tool configurations. Android instrumentation-test and
// AGP internal unified-test-platform configurations are tooling-only and are covered by SHA-256
// dependency verification metadata rather than the app dependency lock. AGP 9.5's navigation
// resource task also resolves kotlin-stdlib-common from runtime variants even though Gradle's
// dependency report emits it only as a constraint; keep its runtime entries in gradle.lockfile.
configurations.configureEach {
    if (!name.startsWith("_internal-unified-test-platform-") &&
        !name.contains("AndroidTest") &&
        name != "implementationDependenciesMetadata") {
        resolutionStrategy.activateDependencyLocking()
    }

    // Keep build-tool-only dependencies patched too: Trivy scans the locked lint toolchain,
    // and these modules remain part of the software supply chain even though they are not
    // packaged into the application APK.
    if (name == "androidLintTool") {
        resolutionStrategy.eachDependency {
            when {
                requested.group == "com.google.guava" && requested.name == "guava" ->
                    useVersion("33.7.2-jre")
                requested.group == "org.bouncycastle" -> useVersion("1.85")
            }
        }
    }

    // Kotlin's library-publishing validation configuration is also build-only. Keep its
    // Bouncy Castle modules on the patched release.
    if (name == "kotlinBouncyCastleConfiguration") {
        resolutionStrategy.eachDependency {
            if (requested.group == "org.bouncycastle") {
                useVersion("1.85")
            }
        }
    }
}

val releaseStorePath = providers.environmentVariable("ANDROID_KEYSTORE_PATH").orNull
val releaseStorePassword = providers.environmentVariable("ANDROID_KEYSTORE_PASSWORD").orNull
val releaseKeyAlias = providers.environmentVariable("ANDROID_KEY_ALIAS").orNull
val releaseKeyPassword = providers.environmentVariable("ANDROID_KEY_PASSWORD").orNull
val hasReleaseSigning = listOf(
    releaseStorePath,
    releaseStorePassword,
    releaseKeyAlias,
    releaseKeyPassword,
).all { !it.isNullOrBlank() }

// VERSION is the single source of truth. Map SemVer to a monotonically increasing
// Android/Flutter build number: MAJOR*1,000,000 + MINOR*1,000 + PATCH.
val hyperCordVersion = rootProject.file("../VERSION").readText().trim()
val versionMatch = Regex("""^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$""").matchEntire(hyperCordVersion)
    ?: error("VERSION must contain stable MAJOR.MINOR.PATCH")
val versionParts = versionMatch.groupValues.drop(1).map { it.toInt() }
require(versionParts.all { it <= 999 }) { "VERSION components must be between 0 and 999" }
val androidVersionCode = versionParts[0] * 1_000_000 + versionParts[1] * 1_000 + versionParts[2]
require(androidVersionCode in 1..2_100_000_000) { "Derived Android versionCode is outside the supported range" }

android {
    namespace = "com.nexxrt.hypercord"
    compileSdk = 34

    defaultConfig {
        applicationId = "com.nexxrt.hypercord"
        minSdk = 24
        targetSdk = 34
        versionCode = androidVersionCode
        versionName = hyperCordVersion
    }

    signingConfigs {
        if (hasReleaseSigning) {
            create("release") {
                storeFile = file(releaseStorePath!!)
                storePassword = releaseStorePassword
                keyAlias = releaseKeyAlias
                keyPassword = releaseKeyPassword
            }
        }
    }

    buildTypes {
        release {
            isMinifyEnabled = false
            if (hasReleaseSigning) {
                signingConfig = signingConfigs.getByName("release")
            }
            proguardFiles(
                getDefaultProguardFile("proguard-android-optimize.txt"),
                "proguard-rules.pro"
            )
        }
    }

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }

}

dependencies {
    implementation("androidx.core:core-ktx:1.13.1")
    implementation("androidx.appcompat:appcompat:1.7.0")
    implementation("androidx.activity:activity-ktx:1.9.1")
    implementation(platform("com.google.firebase:firebase-bom:35.2.0"))
    implementation("com.google.firebase:firebase-messaging")

    testImplementation("junit:junit:4.13.2")
}
