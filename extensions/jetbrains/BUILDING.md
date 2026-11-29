# Building AtoAxis for JetBrains IDEs

Install JDK 21 and set `JAVA_HOME` to that JDK. From this directory run:

```sh
./gradlew test buildPlugin
```

Windows: `gradlew.bat test buildPlugin`.

The installable archive is `build/distributions/atoaxis-jetbrains-0.5.0.zip`.
In a [supported IDE](README.md#desktop-ides-in-the-pilot), open Settings → Plugins → gear menu → Install Plugin
from Disk and select the ZIP. Restart if prompted.

The build pins Gradle 8.13 (including its distribution SHA-256), Kotlin 2.1.20,
the JetBrains IntelliJ Platform Gradle plugin 2.6.0, and the Android Studio Narwhal
2025.1.1 SDK (distribution 2025.1.1.13). Java 21 bytecode and platform build 251 are the minimum supported
baseline. Android-specific listeners are declared in an optional descriptor for
the bundled Android plugin.

Run `./gradlew verifyPlugin` to check the compiled ZIP against the binary APIs of Android Studio Narwhal, GoLand, PhpStorm,
RubyMine, CLion and IntelliJ IDEA Community 2025.1.7, RustRover and PyCharm Community 2025.1.6, DataGrip and MPS 2025.1.5,
DataSpell 2025.1.3 and Rider 2025.1.9. It downloads each IDE. To check Android Studio alone, run
`./gradlew verifyPlugin -PverifyAndroidOnly`. Reports are in
`build/reports/pluginVerifier/0.5.0/`. Interactive capture and dashboard receipt require a separate host run.

The first build downloads the SDK and Maven dependencies. Archives have stable
entry ordering and timestamps. Kotlin's standard library is provided by the IDE
and is not bundled again. Gradle daemon persistence, parallel compilation and
incremental Kotlin compilation are disabled to keep local storage bounded.

For a disposable validation environment, set `GRADLE_USER_HOME` to one dedicated
cache directory. Measure it and `build/` before and after substantial builds.
After all Gradle/IDE processes using them have exited, retain the distribution ZIP
and test reports, and remove only that task's disposable cache and sandbox outputs.
Do not remove another task's shared Gradle cache.
