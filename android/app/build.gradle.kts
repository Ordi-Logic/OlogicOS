plugins {
    id("com.android.application")
    kotlin("android")
}

val keystore: String? = System.getenv("ANDROID_KEYSTORE_FILE")

android {
    namespace = "ca.ordilogic.ologicos"
    compileSdk = 35

    defaultConfig {
        applicationId = "ca.ordilogic.ologicos"
        minSdk = 29
        targetSdk = 35
        versionCode = 700 // 0.7.0 ; à augmenter à chaque version publiée
        versionName = "0.7.0"
    }
    signingConfigs {
        if (keystore != null) create("release") {
            storeFile = file(keystore)
            storePassword = System.getenv("ANDROID_KEYSTORE_PASSWORD")
            keyAlias = System.getenv("ANDROID_KEY_ALIAS")
            keyPassword = System.getenv("ANDROID_KEY_PASSWORD")
        }
    }
    buildTypes {
        release {
            isMinifyEnabled = false
            signingConfig = signingConfigs.findByName("release")
        }
    }
    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }
    kotlinOptions { jvmTarget = "17" }
    buildFeatures { buildConfig = true }
    lint { abortOnError = true }
}

dependencies {
    implementation(project(":core"))
    implementation("com.journeyapps:zxing-android-embedded:4.3.0") // lecture du QR sans services Google
    // Utilisée par l'écran de scan sans être déclarée par la bibliothèque : sans elle, plantage à l'ouverture.
    implementation("androidx.core:core:1.13.1")
}
