import java.util.Properties

plugins {
    id("com.android.application")
    id("org.jetbrains.kotlin.plugin.compose")
    id("org.jetbrains.kotlin.plugin.serialization")
}

val localProps = Properties().apply {
    val f = rootProject.file("local.properties")
    if (f.exists()) f.inputStream().use { load(it) }
}

fun releaseProp(key: String, env: String): String? =
    (localProps.getProperty("workbench.release.$key") ?: System.getenv(env))?.takeIf { it.isNotBlank() }

fun gitOutput(vararg args: String): String? = try {
    val proc = ProcessBuilder("git", *args)
        .directory(rootProject.projectDir)
        .redirectErrorStream(false)
        .start()
    val out = proc.inputStream.bufferedReader().readText().trim()
    if (proc.waitFor() == 0 && out.isNotEmpty()) out else null
} catch (e: Exception) {
    null
}

val releaseStoreFile = File(
    releaseProp("storeFile", "WORKBENCH_RELEASE_STORE_FILE")
        ?: "${System.getProperty("user.home")}/.workbench/android/release.jks"
)
val releaseStorePassword = releaseProp("storePassword", "WORKBENCH_RELEASE_STORE_PASSWORD")
val releaseKeyAlias = releaseProp("keyAlias", "WORKBENCH_RELEASE_KEY_ALIAS") ?: "workbench"
val releaseKeyPassword = releaseProp("keyPassword", "WORKBENCH_RELEASE_KEY_PASSWORD") ?: releaseStorePassword
val hasReleaseSigning = releaseStoreFile.isFile && releaseStorePassword != null && releaseKeyPassword != null
if (!hasReleaseSigning) {
    logger.warn(
        "WARNING: release keystore/passwords not found (store=$releaseStoreFile); " +
            "falling back to DEBUG signing. OTA updates will not be installable over a release-signed build."
    )
}

android {
    namespace = "com.workbench.mobile"
    compileSdk = 35

    defaultConfig {
        applicationId = "com.workbench.mobile"
        minSdk = 26
        targetSdk = 35
        versionCode = (project.findProperty("versionCode") as String?)?.toIntOrNull()
            ?: (System.currentTimeMillis() / 60000).toInt()
        versionName = gitOutput("describe", "--tags", "--always", "--dirty") ?: "1.0.0"
    }

    signingConfigs {
        if (hasReleaseSigning) {
            create("release") {
                storeFile = releaseStoreFile
                storePassword = releaseStorePassword
                keyAlias = releaseKeyAlias
                keyPassword = releaseKeyPassword
            }
        }
    }

    buildTypes {
        debug {
            // Separate app ID so dev builds (debug key) install side by side with the
            // release-signed OTA build instead of failing with a signature mismatch.
            applicationIdSuffix = ".debug"
            versionNameSuffix = "-debug"
        }
        release {
            isMinifyEnabled = true
            isShrinkResources = true
            signingConfig = signingConfigs.getByName(if (hasReleaseSigning) "release" else "debug")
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

    buildFeatures {
        compose = true
    }
}

dependencies {
    implementation(platform("androidx.compose:compose-bom:2025.02.00"))
    implementation("androidx.compose.ui:ui")
    implementation("androidx.compose.ui:ui-graphics")
    implementation("androidx.compose.material3:material3")
    implementation("androidx.compose.material:material-icons-extended")

    implementation("androidx.activity:activity-compose:1.10.1")
    implementation("androidx.core:core-ktx:1.15.0")
    implementation("androidx.lifecycle:lifecycle-runtime-ktx:2.8.7")
    implementation("androidx.lifecycle:lifecycle-runtime-compose:2.8.7")

    implementation("org.jetbrains.kotlinx:kotlinx-coroutines-android:1.10.1")
    implementation("org.jetbrains.kotlinx:kotlinx-serialization-json:1.8.0")
    implementation("com.squareup.okhttp3:okhttp:4.12.0")
    implementation("androidx.work:work-runtime-ktx:2.10.0")
    implementation("androidx.glance:glance-appwidget:1.1.1")
    implementation("androidx.glance:glance-material3:1.1.1")
    implementation("androidx.webkit:webkit:1.12.1")

    // Pure-Android QR code scanner (no Play Services required)
    implementation("com.journeyapps:zxing-android-embedded:4.3.0")
    implementation("com.google.zxing:core:3.5.3")

    testImplementation("junit:junit:4.13.2")
}
