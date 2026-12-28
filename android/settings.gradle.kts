pluginManagement {
    repositories { google(); mavenCentral(); gradlePluginPortal() }
}
dependencyResolutionManagement {
    repositories { google(); mavenCentral() }
}
rootProject.name = "ologicos-android"
include(":core")
// L'application demande le SDK Android ; sans lui, `:core` (logique pure) reste testable seul.
if (System.getenv("ANDROID_HOME") != null || file("local.properties").exists()) include(":app")
