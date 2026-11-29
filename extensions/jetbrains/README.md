# AtoAxis for JetBrains IDEs

This desktop plugin tracks local file activity in the active project window. Android Studio can also report project build and debug starts. Tracking is off on first install.

## Set up

1. Install the AtoAxis CLI and configure the account and destination you want to use with it.
2. Install the plugin ZIP from disk. See [Building the plugin](BUILDING.md) for the build command and archive location.
3. Choose **Tools → Configure AtoAxis Tracking…**, enter the absolute path to the trusted CLI executable, and enable tracking. The setting applies to projects in this IDE installation. Return to the same dialog to disable it.

## What gets recorded

| IDE event | CLI handoff |
| --- | --- |
| A local project file becomes selected or its project window gains focus | File activity with the observed time |
| The selected editor document changes | One observation per file per 30-second editing window, with the latest observed time |
| The IDE is about to save the selected file | A write observation that supersedes any edit still waiting in that file’s window |

File activity uses the `coding` category. Each CLI invocation includes the file path, timestamp, heartbeat ID, category, plugin version and IDE identity. The plugin does not read document text, infer the author, or calculate duration or changed-line counts. The CLI uses its usual configuration and delivery path.

Project content and foreground checks exclude external files, scratches, library files, database consoles and inactive project windows.

## Delivery and retry

Each finished observation is written to a spool file in the IDE's system directory (`atoaxis/spool-v1/`, one file per project) before the CLI runs. It leaves the spool only when the CLI has it:

| CLI result | Plugin action |
| --- | --- |
| Exit 0 (`sent`, `queued` or `deduped`) | Remove from the spool. The CLI's own queue handles offline delivery. |
| Exit 1 with `"dead_lettered": true` | Remove and warn once. The server rejected it and the CLI keeps it in its dead-letter store. |
| Any other failure, timeout or missing CLI | Keep it, warn once, and retry with the same heartbeat ID after 60 s, doubling up to one hour. Retries have no count or age limit. |

Closing the project, disabling tracking or exceeding the 512-item in-memory limit writes pending work to the spool instead of discarding it. The spool is drained when the project opens again with tracking enabled. Only an observation still inside its 30-second editing window can be lost, and only if the IDE crashes. Use a CLI built from this checkout: older CLIs do not report dead-lettered heartbeats, so the plugin keeps retrying them.

## Desktop IDEs in the pilot

| IDE | Product code | Editor sent to the CLI |
| --- | --- | --- |
| Android Studio | AI | `android-studio` |
| IntelliJ IDEA | IC, IU | `intellij-idea` |
| PyCharm | PC, PY | `pycharm` |
| GoLand | GO | `goland` |
| PhpStorm | PS | `phpstorm` |
| RubyMine | RM | `rubymine` |
| CLion | CL | `clion` |
| RustRover | RR | `rustrover` |
| DataGrip | DB | `datagrip` |
| DataSpell | DS | `dataspell` |
| Rider | RD | `rider` |
| MPS | MPS | `mps` |

Each IDE uses the same selected local project file checks. Interactive capture and signed-in dashboard receipt are separate release checks for each product.

- **DataGrip:** project `.sql` files are tracked like other files. Query consoles, scratches and data sources are not local project files, so nothing about them is sent.
- **MPS:** projectional model edits do not go through text documents. Only file focus and saves are seen.
- **AppCode** is not supported: its last release predates platform build 251.

## Android Studio activity

A build start and a debug start on the same project file less than two minutes apart can be merged into one heartbeat by the CLI's duplicate window.

Kotlin, Java, XML resources and Gradle scripts use the same file selection, edit and save rules as other local project files.

| Android Studio event | Category | Recorded once per |
| --- | --- | --- |
| The Android build system starts Make, assemble, rebuild, Java compile or bundle packaging | `building` | Native Gradle build context |
| The IDE debugger starts a process for a session, including attach | `debugging` | Debug session |

The project must be in the foreground. The project marker uses the root settings or build script as its file context, even with no editor tab open. It carries the start time and no write flag. Debug launches that build first can produce two starts, one for each phase. The plugin does not poll a running build or report an elapsed session duration.

Gradle sync, clean and source generation are outside capture. Terminal commands and generic Gradle tool-window tasks that bypass Android Studio's native build listener are also outside this pilot. No task names, debugger arguments, device identifiers or console output are passed to the CLI.
