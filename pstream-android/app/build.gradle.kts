import java.util.Properties

plugins {
    id("com.android.application")
}

android {
    namespace = "pee.stream.android"
    compileSdk = 36

    defaultConfig {
        applicationId = "pee.stream.android"
        minSdk = 24
        targetSdk = 36
        versionCode = 31
        versionName = "2.2.6"
        buildConfigField("String", "RENTRY", "\"${property("pstream.rentry")}\"")
        buildConfigField("String", "SITE", "\"${property("pstream.site")}\"")
    }

    val local = Properties().apply {
        rootProject.file("local.properties").takeIf { it.exists() }?.inputStream()?.use { load(it) }
    }
    val keystore = (System.getenv("PSTREAM_SIGNING_KEYSTORE") ?: local.getProperty("pstream.signing_keystore"))
        ?.takeIf { it.isNotBlank() }?.let { file(it) }?.takeIf { it.isFile }
    val password = System.getenv("PSTREAM_SIGNING_PASSWORD") ?: local.getProperty("pstream.signing_password", "")

    signingConfigs {
        if (keystore != null) create("release") {
            storeFile = keystore
            storePassword = password
            keyAlias = "pstream"
            keyPassword = password
        }
    }

    buildTypes {
        debug {
            applicationIdSuffix = ".debug"
        }
        release {
            signingConfig = signingConfigs.findByName("release") ?: signingConfigs.getByName("debug")
            isMinifyEnabled = true
            isShrinkResources = true
            proguardFiles(getDefaultProguardFile("proguard-android-optimize.txt"), "proguard-rules.pro")
        }
    }

    androidResources {
        localeFilters += listOf(
            "ar", "bg", "cs", "da", "de", "el", "en", "es", "fa", "fi", "fil", "fr", "he", "iw", "hr", "hu", "id", "in",
            "it", "ja", "ko", "ms", "nb", "nl", "pl", "pt", "pt-rBR", "ro", "ru", "sk", "sr", "sv", "th", "tr", "uk", "vi",
            "zh", "zh-rCN", "zh-rTW",
        )
    }

    defaultConfig.ndk.abiFilters += listOf("arm64-v8a", "armeabi-v7a", "x86_64")
    packaging.jniLibs {
        useLegacyPackaging = true
        excludes += listOf("**/libwg.so", "**/libwg-quick.so")
    }

    compileOptions {
        isCoreLibraryDesugaringEnabled = true
    }

    buildFeatures {
        buildConfig = true
    }

    dependenciesInfo {
        includeInApk = false
        includeInBundle = false
    }

    testOptions {
        unitTests.isReturnDefaultValues = true
    }
}

dependencies {
    implementation("androidx.webkit:webkit:1.14.0")
    implementation("androidx.media3:media3-exoplayer:1.8.0")
    implementation("androidx.media3:media3-exoplayer-hls:1.8.0")
    implementation("androidx.media3:media3-exoplayer-dash:1.8.0")
    implementation("androidx.media3:media3-session:1.8.0")
    implementation("com.google.android.gms:play-services-cast-framework:22.1.0")
    implementation("androidx.mediarouter:mediarouter:1.8.1")
    implementation("androidx.appcompat:appcompat:1.7.1")
    implementation("com.wireguard.android:tunnel:1.0.20260102")
    coreLibraryDesugaring("com.android.tools:desugar_jdk_libs:2.1.5")
    testImplementation("junit:junit:4.13.2")
    testImplementation("org.json:json:20240303")
}
