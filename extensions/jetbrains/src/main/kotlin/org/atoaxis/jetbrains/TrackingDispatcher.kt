package org.atoaxis.jetbrains

import java.io.File
import java.io.IOException
import java.nio.charset.StandardCharsets
import java.nio.file.Files
import java.nio.file.Path
import java.util.UUID
import java.util.concurrent.ScheduledFuture
import java.util.concurrent.ScheduledThreadPoolExecutor
import java.util.concurrent.TimeUnit

enum class ActivityKind(val category: String) {
    FOCUS("coding"), EDIT("coding"), SAVE("coding"),
    ANDROID_BUILD("building"), ANDROID_DEBUG("debugging");

    val isAndroidOperation: Boolean get() = this == ANDROID_BUILD || this == ANDROID_DEBUG
}

internal data class Observation(
    val path: String,
    val kind: ActivityKind,
    val millis: Long,
    val id: UUID = UUID.randomUUID()
)

internal class CliSender(
    private val executable: String,
    private val editor: PilotEditor,
    projectRoot: String,
    private val pluginVersion: String,
) {
    private val root = Path.of(projectRoot).normalize()
    private val realRoot = runCatching { root.toRealPath() }.getOrNull()
    init {
        require(File(executable).isAbsolute) { "Choose an absolute path to the AtoAxis CLI." }
    }

    fun send(event: Observation): DeliveryOutcome {
        // The IDE supplies canonical VFS identities. Recheck on the worker in case the
        // queued file or a parent directory has since become an external symlink.
        if (event.kind.isAndroidOperation && editor != PilotEditor.ANDROID_STUDIO) return DeliveryOutcome.SKIPPED
        val path = Path.of(event.path).normalize()
        if (realRoot == null || !path.startsWith(root)) return DeliveryOutcome.SKIPPED
        val resolved = runCatching { path.toRealPath() }.getOrNull() ?: return DeliveryOutcome.SKIPPED
        if (resolved != realRoot.resolve(root.relativize(path)) || !Files.isRegularFile(resolved)) {
            return DeliveryOutcome.SKIPPED
        }
        val args = mutableListOf(executable, "heartbeat", "--entity", resolved.toString(), "--type", "file",
            "--category", event.kind.category, "--time", (event.millis / 1000.0).toString(),
            "--heartbeat-id", event.id.toString(), "--plugin", "atoaxis-jetbrains/$pluginVersion", "--json")
        if (event.kind == ActivityKind.SAVE) args.add("--write")
        val builder = ProcessBuilder(args)
            .redirectOutput(ProcessBuilder.Redirect.PIPE)
            .redirectError(ProcessBuilder.Redirect.DISCARD)
        builder.environment()["WAKACLOCK_EDITOR"] = editor.cliId
        val process = try {
            builder.start()
        } catch (_: IOException) {
            return DeliveryOutcome.RETRY
        }
        try {
            process.outputStream.close()
            if (!process.waitFor(30, TimeUnit.SECONDS)) return DeliveryOutcome.RETRY
            if (process.exitValue() == 0) return DeliveryOutcome.DELIVERED
            // Only a CLI that already holds the heartbeat in its dead-letter store says so;
            // anything else (no key, bad config, an older CLI) is retried with the same ID.
            val output = process.inputStream.readNBytes(MAX_OUTPUT).toString(StandardCharsets.UTF_8)
            return if (DEAD_LETTERED.containsMatchIn(output)) DeliveryOutcome.DEAD_LETTERED else DeliveryOutcome.RETRY
        } finally {
            if (process.isAlive) process.destroyForcibly()
        }
    }

    private companion object {
        const val MAX_OUTPUT = 64 * 1024
        val DEAD_LETTERED = Regex("\"dead_lettered\"\\s*:\\s*true")
    }
}

/**
 * The IDE thread only records metadata. Each document's edit window starts with its first
 * edit. A finished observation is written to the project's [SpoolStore] before the CLI is
 * invoked and leaves it only once the CLI holds it, so CLI failures, timeouts, overflow and
 * closing the project keep activity for a later attempt instead of discarding it.
 */
class TrackingDispatcher internal constructor(
    private val send: (Observation) -> DeliveryOutcome,
    private val onFailure: (String) -> Unit,
    private val editWindowMs: Long,
    private val capacity: Int,
    private val spool: SpoolStore,
    private val retryBaseMs: Long = 60_000,
    private val retryMaxMs: Long = 3_600_000,
) : AutoCloseable {
    internal constructor(
        cliPath: String,
        editor: PilotEditor,
        projectRoot: String,
        pluginVersion: String,
        spool: SpoolStore,
        onFailure: (String) -> Unit,
    ) : this(CliSender(cliPath, editor, projectRoot, pluginVersion)::send, onFailure, 30_000, 512, spool)

    private val executor = ScheduledThreadPoolExecutor(1) { run ->
        Thread(run, "AtoAxis CLI delivery").apply { isDaemon = true }
    }.apply { removeOnCancelPolicy = true }

    private class Pending(var event: Observation) {
        lateinit var task: ScheduledFuture<*>
    }
    private val edits = mutableMapOf<String, Pending>()
    /** Observations still in memory: not yet written to the spool. */
    private val pending = mutableSetOf<Pending>()
    private var consecutiveFailures = 0
    private var backingOff = false
    private var warned = false
    private var spoolWarned = false
    private var closed = false

    init {
        // Activity left by an earlier session, a crash or a failing CLI.
        if (spool.size > 0) executor.execute(::drain)
    }

    fun record(path: String, kind: ActivityKind, observedAt: Long = System.currentTimeMillis()) {
        enqueue(path, kind, observedAt)
    }

    @Synchronized
    private fun enqueue(path: String, kind: ActivityKind, now: Long) {
        if (closed) return
        val existing = edits[path]
        if (existing != null && kind == ActivityKind.EDIT) {
            existing.event = existing.event.copy(millis = now)
            return
        }
        if (existing != null && kind == ActivityKind.SAVE) {
            edits.remove(path)
            if (existing.task.cancel(false)) pending.remove(existing)
        }
        if (pending.size >= capacity) {
            // Never drop: past the in-memory limit, go straight to the durable spool.
            try {
                spool.add(Observation(path, kind, now))
            } catch (_: IOException) {
                // Runs on the IDE thread: report instead of throwing into the listener.
                warn("AtoAxis could not save file activity for the CLI. Check free disk space.")
                return
            }
            checkSpoolSize()
            executor.execute(::drain)
            return
        }
        val entry = Pending(Observation(path, kind, now))
        if (kind == ActivityKind.EDIT) edits[path] = entry
        pending.add(entry)
        entry.task = executor.schedule({ handOff(entry) },
            if (kind == ActivityKind.EDIT) editWindowMs else 0, TimeUnit.MILLISECONDS)
    }

    private fun handOff(entry: Pending) {
        synchronized(this) {
            if (closed || !pending.remove(entry)) return
            edits.remove(entry.event.path, entry)
            // Durable before the CLI sees it; done under the lock so close() cannot
            // interrupt the write half-way.
            spool.add(entry.event)
            checkSpoolSize()
        }
        drain()
    }

    /** Runs on the delivery thread only. */
    private fun drain() {
        synchronized(this) { if (closed || backingOff) return }
        for (item in spool.snapshot()) {
            if (synchronized(this) { closed }) return
            val outcome = try {
                send(item.observation)
            } catch (_: InterruptedException) {
                Thread.currentThread().interrupt()
                return
            } catch (_: Exception) {
                DeliveryOutcome.RETRY
            }
            when (outcome) {
                DeliveryOutcome.DELIVERED, DeliveryOutcome.SKIPPED -> spool.remove(item.observation.id)
                DeliveryOutcome.DEAD_LETTERED -> {
                    spool.remove(item.observation.id)
                    warn("The AtoAxis server rejected some file activity. The CLI kept it in its dead-letter store.")
                }
                DeliveryOutcome.RETRY -> {
                    spool.recordAttempt(item.observation.id)
                    scheduleRetry()
                    warn("AtoAxis could not hand file activity to the CLI. It is kept and will be retried. " +
                        "Check the executable and its account configuration.")
                    return
                }
            }
        }
        synchronized(this) {
            consecutiveFailures = 0
            warned = false
        }
    }

    /** Backoff 60 s, 120 s, … up to one hour; retries never stop and never expire. */
    @Synchronized
    private fun scheduleRetry() {
        if (closed) return
        consecutiveFailures++
        val shift = (consecutiveFailures - 1).coerceAtMost(20)
        val delay = (retryBaseMs shl shift).coerceIn(retryBaseMs, retryMaxMs)
        backingOff = true
        executor.schedule({
            synchronized(this) { backingOff = false }
            drain()
        }, delay, TimeUnit.MILLISECONDS)
    }

    private fun checkSpoolSize() {
        if (spool.size <= SPOOL_WARNING || spoolWarned) return
        spoolWarned = true
        onFailure("AtoAxis is holding more than $SPOOL_WARNING file activities for the CLI. Check the CLI configuration.")
    }

    private fun warn(message: String) {
        synchronized(this) {
            if (closed || warned) return
            warned = true
        }
        onFailure(message)
    }

    override fun close() {
        val leftovers = synchronized(this) {
            if (closed) return
            closed = true
            val events = pending.map { it.event }
            pending.forEach { it.task.cancel(false) }
            pending.clear()
            edits.clear()
            events
        }
        // Closing the project or disabling tracking keeps unfinished activity.
        spool.addAll(leftovers)
        executor.shutdownNow()
        executor.queue.clear()
    }

    private companion object {
        const val SPOOL_WARNING = 10_000
    }
}
