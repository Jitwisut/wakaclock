import org.jetbrains.intellij.platform.gradle.IntelliJPlatformType

plugins {
    kotlin("jvm") version "2.1.20"
    id("org.jetbrains.intellij.platform") version "2.6.0"
}

group = "com.atoaxis"
version = "0.5.0"

repositories {
    mavenCentral()
    intellijPlatform { defaultRepositories() }
}

dependencies {
    intellijPlatform {
        androidStudio("2025.1.1.13")
        bundledPlugin("org.jetbrains.android")
        instrumentationTools()
    }
    testImplementation("junit:junit:4.13.2")
}

kotlin { jvmToolchain(21) }

intellijPlatform {
    pluginVerification {
        verificationReportsDirectory = layout.buildDirectory.dir("reports/pluginVerifier/${project.version}")
        ides {
            if (!providers.gradleProperty("verifyAndroidOnly").isPresent) {
                ide(IntelliJPlatformType.GoLand, "2025.1.7")
                ide(IntelliJPlatformType.PhpStorm, "2025.1.7")
                ide(IntelliJPlatformType.RubyMine, "2025.1.7")
                ide(IntelliJPlatformType.CLion, "2025.1.7")
                ide(IntelliJPlatformType.RustRover, "2025.1.6")
                ide(IntelliJPlatformType.IntellijIdeaCommunity, "2025.1.7")
                ide(IntelliJPlatformType.PyCharmCommunity, "2025.1.6")
                ide(IntelliJPlatformType.DataGrip, "2025.1.5")
                ide(IntelliJPlatformType.DataSpell, "2025.1.3")
                ide(IntelliJPlatformType.Rider, "2025.1.9")
                ide(IntelliJPlatformType.MPS, "2025.1.5")
            }
        }
    }
    pluginConfiguration {
        id = "com.atoaxis.jetbrains"
        name = "AtoAxis"
        version = project.version.toString()
        ideaVersion { sinceBuild = "251" }
    }
}

tasks.withType<AbstractArchiveTask>().configureEach {
    isPreserveFileTimestamps = false
    isReproducibleFileOrder = true
}

tasks.test { useJUnit() }

tasks.verifyPlugin {
    // The build SDK is the Android Studio distribution under test.
    ides.from(providers.provider { intellijPlatform.platformPath.toFile() })
}
