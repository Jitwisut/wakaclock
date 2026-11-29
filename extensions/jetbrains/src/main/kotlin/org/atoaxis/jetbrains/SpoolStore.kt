package org.atoaxis.jetbrains

import java.nio.channels.FileChannel
import java.nio.charset.StandardCharsets
import java.nio.file.Files
import java.nio.file.Path
import java.nio.file.StandardCopyOption
import java.nio.file.StandardOpenOption
import java.security.MessageDigest
import java.util.Base64
import java.util.UUID

/**
 * Durable hand-off buffer between the IDE and the CLI for one project.
 *
 * An observation is written here before the CLI is invoked and removed only once the CLI
 * holds it (accepted, queued, deduplicated or dead-lettered), so a failing or missing CLI,
 * a timeout or closing the project never discards activity. Entries keep their heartbeat
 * ID across retries. There is no entry cap and no age limit.
 *
 * Format: one line per entry, `v1 TAB id TAB kind TAB millis TAB attempts TAB base64url(path)`.
 * Lines that cannot be parsed are moved to `<file>.corrupt`, never deleted.
 */
internal class SpoolStore(private val file: Path) {
    private val entries = LinkedHashMap<UUID, SpoolEntry>()

    init {
        load()
    }

    @get:Synchronized val size: Int get() = entries.size

    @Synchronized fun snapshot(): List<SpoolEntry> = entries.values.toList()

    @Synchronized fun add(observation: Observation) {
        if (entries.containsKey(observation.id)) return
        entries[observation.id] = SpoolEntry(observation, 0)
        persist()
    }

    @Synchronized fun addAll(observations: Collection<Observation>) {
        var changed = false
        for (observation in observations) {
            if (entries.putIfAbsent(observation.id, SpoolEntry(observation, 0)) == null) changed = true
        }
        if (changed) persist()
    }

    @Synchronized fun remove(id: UUID) {
        if (entries.remove(id) != null) persist()
    }

    @Synchronized fun recordAttempt(id: UUID) {
        val entry = entries[id] ?: return
        entries[id] = entry.copy(attempts = entry.attempts + 1)
        persist()
    }

    private fun load() {
        if (!Files.exists(file)) return
        val corrupt = mutableListOf<String>()
        for (line in Files.readAllLines(file, StandardCharsets.UTF_8)) {
            if (line.isBlank()) continue
            val entry = parse(line)
            if (entry == null) corrupt.add(line) else entries.putIfAbsent(entry.observation.id, entry)
        }
        if (corrupt.isNotEmpty()) {
            val target = file.resolveSibling(file.fileName.toString() + ".corrupt")
            Files.write(
                target,
                corrupt.map { it + "\n" }.joinToString("").toByteArray(StandardCharsets.UTF_8),
                StandardOpenOption.CREATE, StandardOpenOption.APPEND,
            )
            persist()
        }
    }

    private fun persist() {
        Files.createDirectories(file.parent)
        val temp = file.resolveSibling(file.fileName.toString() + ".tmp")
        val body = entries.values.joinToString("") { format(it) + "\n" }.toByteArray(StandardCharsets.UTF_8)
        FileChannel.open(temp, StandardOpenOption.CREATE, StandardOpenOption.WRITE, StandardOpenOption.TRUNCATE_EXISTING).use { channel ->
            channel.write(java.nio.ByteBuffer.wrap(body))
            channel.force(true)
        }
        Files.move(temp, file, StandardCopyOption.REPLACE_EXISTING, StandardCopyOption.ATOMIC_MOVE)
    }

    companion object {
        private val encoder = Base64.getUrlEncoder().withoutPadding()
        private val decoder = Base64.getUrlDecoder()

        /** One spool file per project root, inside the IDE's own system directory. */
        fun forProject(spoolDirectory: Path, projectRoot: String): SpoolStore {
            val digest = MessageDigest.getInstance("SHA-256").digest(projectRoot.toByteArray(StandardCharsets.UTF_8))
            val name = digest.take(16).joinToString("") { "%02x".format(it) }
            return SpoolStore(spoolDirectory.resolve("$name.spool"))
        }

        internal fun format(entry: SpoolEntry): String {
            val o = entry.observation
            val path = encoder.encodeToString(o.path.toByteArray(StandardCharsets.UTF_8))
            return listOf("v1", o.id.toString(), o.kind.name, o.millis.toString(), entry.attempts.toString(), path)
                .joinToString("\t")
        }

        internal fun parse(line: String): SpoolEntry? = runCatching {
            val fields = line.split('\t')
            if (fields.size != 6 || fields[0] != "v1") return null
            val observation = Observation(
                path = String(decoder.decode(fields[5]), StandardCharsets.UTF_8),
                kind = ActivityKind.valueOf(fields[2]),
                millis = fields[3].toLong(),
                id = UUID.fromString(fields[1]),
            )
            SpoolEntry(observation, fields[4].toInt().coerceAtLeast(0))
        }.getOrNull()
    }
}

internal data class SpoolEntry(val observation: Observation, val attempts: Int)

/** What the CLI did with one observation. */
internal enum class DeliveryOutcome {
    /** The CLI sent, queued or deduplicated it; it now owns the copy. */
    DELIVERED,
    /** The server rejected it permanently and the CLI kept it in its dead-letter store. */
    DEAD_LETTERED,
    /** The file is no longer an in-project local file; nothing to deliver. */
    SKIPPED,
    /** The CLI did not take it (missing, misconfigured, failed or timed out). Keep and retry. */
    RETRY,
}
