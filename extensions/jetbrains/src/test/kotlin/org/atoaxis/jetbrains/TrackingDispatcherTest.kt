package org.atoaxis.jetbrains

import org.junit.Assert.*
import org.junit.Assume.assumeTrue
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder
import java.io.File
import java.io.IOException
import java.nio.file.Files
import java.util.UUID
import java.util.concurrent.CopyOnWriteArrayList
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit

class TrackingDispatcherTest {
    @get:Rule val temp = TemporaryFolder()

    @Test fun cliReceivesLiteralMetadataAndHostIdentity() {
        assumeTrue(File.separator == "/")
        val cli = temp.newFile("fake cli")
        cli.writeText("#!/bin/sh\nprintf '%s\\0' \"\$WAKACLOCK_EDITOR\" \"\$@\" > \"\$0.args\"\n")
        assertTrue(cli.setExecutable(true))
        val id = UUID.fromString("e139c218-b84d-4024-8715-2b37c5ab4b14")
        data class HostFixture(val code: String, val expectedId: String, val suffix: String)
        val hosts = listOf(
            HostFixture("AI", "android-studio", "kt"),
            HostFixture("AI", "android-studio", "java"),
            HostFixture("AI", "android-studio", "xml"),
            HostFixture("IC", "intellij-idea", "kt"),
            HostFixture("IU", "intellij-idea", "java"),
            HostFixture("PC", "pycharm", "py"),
            HostFixture("PY", "pycharm", "py"),
            HostFixture("GO", "goland", "go"),
            HostFixture("PS", "phpstorm", "php"),
            HostFixture("RM", "rubymine", "rb"),
            HostFixture("CL", "clion", "cpp"),
            HostFixture("RR", "rustrover", "rs"),
            HostFixture("DB", "datagrip", "sql"),
            HostFixture("DS", "dataspell", "py"),
            HostFixture("RD", "rider", "cs"),
            HostFixture("MPS", "mps", "mps")
        )
        val receipt = File(cli.path + ".args")
        for ((code, expectedId, suffix) in hosts) {
            val path = temp.newFile("$code \$name;? with\nnewline.$suffix").canonicalPath
            val editor = requireNotNull(PilotEditor.fromProductCode(code))
            val sender = CliSender(cli.absolutePath, editor, temp.root.canonicalPath, "0.5.0")
            for (kind in listOf(ActivityKind.FOCUS, ActivityKind.EDIT, ActivityKind.SAVE)) {
                Files.deleteIfExists(receipt.toPath())
                assertEquals(DeliveryOutcome.DELIVERED, sender.send(Observation(path, kind, 1700000000123, id)))
                val actual = receipt.readText().removeSuffix("\u0000").split('\u0000')
                val expected = listOf(expectedId, "heartbeat", "--entity", path, "--type", "file",
                    "--category", "coding", "--time", (1700000000123L / 1000.0).toString(),
                    "--heartbeat-id", id.toString(), "--plugin", "atoaxis-jetbrains/0.5.0", "--json")
                assertEquals(if (kind == ActivityKind.SAVE) expected + "--write" else expected, actual)
            }
        }
    }

    @Test fun androidOperationsSendOneNonWriteMarkerWithTheirObservedTimeAndCategory() {
        assumeTrue(File.separator == "/")
        val cli = temp.newFile("fake-cli")
        cli.writeText("#!/bin/sh\nprintf '%s\\0' \"\$WAKACLOCK_EDITOR\" \"\$@\" >> \"\$0.args\"\n")
        assertTrue(cli.setExecutable(true))
        val root = temp.root.canonicalPath
        val file = temp.newFile("settings.gradle.kts").canonicalPath
        val output = File(cli.path + ".args")
        val id = UUID.randomUUID()
        for ((kind, category) in mapOf(ActivityKind.ANDROID_BUILD to "building", ActivityKind.ANDROID_DEBUG to "debugging")) {
            val event = Observation(file, kind, 2000, id)
            assertEquals(DeliveryOutcome.SKIPPED, CliSender(cli.absolutePath, PilotEditor.GOLAND, root, "0.5.0").send(event))
            assertFalse(output.exists())
            CliSender(cli.absolutePath, PilotEditor.ANDROID_STUDIO, root, "0.5.0").send(event)
            val expected = listOf("android-studio", "heartbeat", "--entity", file, "--type", "file",
                "--category", category, "--time", "2.0", "--heartbeat-id", id.toString(),
                "--plugin", "atoaxis-jetbrains/0.5.0", "--json")
            assertEquals(expected, output.readText().removeSuffix("\u0000").split('\u0000'))
            Files.delete(output.toPath())
        }
    }

    @Test fun cliFailureIsRetriedAndOnlyAReportedDeadLetterIsFinal() {
        assumeTrue(File.separator == "/")
        val root = temp.root.canonicalPath
        val file = temp.newFile("main.py").canonicalPath
        fun cli(name: String, body: String) = temp.newFile(name).apply {
            writeText("#!/bin/sh\n$body\n")
            assertTrue(setExecutable(true))
        }.absolutePath
        val event = Observation(file, ActivityKind.SAVE, 1)
        val failing = cli("failing-cli", "echo private-path >&2\nexit 13")
        assertEquals(DeliveryOutcome.RETRY, CliSender(failing, PilotEditor.PYCHARM, root, "0.5.0").send(event))
        val rejected = cli("rejected-cli", "echo '{\"status\":\"rejected\",\"dead_lettered\":true}'\nexit 1")
        assertEquals(DeliveryOutcome.DEAD_LETTERED, CliSender(rejected, PilotEditor.PYCHARM, root, "0.5.0").send(event))
        val queued = cli("queued-cli", "echo '{\"status\":\"queued\"}'")
        assertEquals(DeliveryOutcome.DELIVERED, CliSender(queued, PilotEditor.PYCHARM, root, "0.5.0").send(event))
        val missing = File(temp.root, "no-such-cli").absolutePath
        assertEquals(DeliveryOutcome.RETRY, CliSender(missing, PilotEditor.PYCHARM, root, "0.5.0").send(event))
    }

    @Test fun queuedFileMovedOutsideProjectIsNeverHandedToCli() {
        assumeTrue(File.separator == "/")
        val cli = temp.newFile("unexpected-cli")
        cli.writeText("#!/bin/sh\nexit 41\n")
        assertTrue(cli.setExecutable(true))
        val project = temp.newFolder("project").canonicalFile
        val path = Files.createFile(project.toPath().resolve("selected.py"))
        val event = Observation(path.toString(), ActivityKind.EDIT, 1)
        val sender = CliSender(cli.absolutePath, PilotEditor.PYCHARM, project.path, "0.5.0")
        Files.delete(path)
        assertEquals(DeliveryOutcome.SKIPPED, sender.send(event))
        Files.createSymbolicLink(path, temp.newFile("external.py").toPath())
        assertEquals(DeliveryOutcome.SKIPPED, sender.send(event))
    }

    @Test fun saveReplacesOnlyItsPendingEditAndSenderRunsOffCallerThread() {
        val entered = CountDownLatch(1)
        val release = CountDownLatch(1)
        val delivered = CountDownLatch(3)
        val caller = Thread.currentThread()
        val events = CopyOnWriteArrayList<Observation>()
        TrackingDispatcher({ event ->
            check(Thread.currentThread() !== caller)
            if (event.kind == ActivityKind.FOCUS) {
                entered.countDown()
                check(release.await(5, TimeUnit.SECONDS))
            }
            events.add(event)
            delivered.countDown()
            DeliveryOutcome.DELIVERED
        }, { error(it) }, 100, 8, spool()).use { dispatcher ->
            dispatcher.record("A", ActivityKind.FOCUS)
            assertTrue(entered.await(5, TimeUnit.SECONDS))
            repeat(30) { dispatcher.record("A", ActivityKind.EDIT) }
            repeat(15) { dispatcher.record("B", ActivityKind.EDIT) }
            dispatcher.record("A", ActivityKind.SAVE)
            release.countDown()
            assertTrue(delivered.await(5, TimeUnit.SECONDS))
        }
        assertEquals(3, events.size)
        assertEquals(setOf("A" to ActivityKind.FOCUS, "A" to ActivityKind.SAVE, "B" to ActivityKind.EDIT),
            events.map { it.path to it.kind }.toSet())
        assertEquals(3, events.map { it.id }.toSet().size)
    }

    private fun spool(name: String = "project"): SpoolStore =
        SpoolStore(temp.root.toPath().resolve("spool").resolve("$name.spool"))

    @Test fun closingKeepsUnfinishedActivityAndOverflowGoesToTheSpool() {
        val warnings = mutableListOf<String>()
        val events = CopyOnWriteArrayList<Observation>()
        val store = spool()
        val dispatcher = TrackingDispatcher({ events.add(it); DeliveryOutcome.DELIVERED }, { warnings.add(it) }, 60000, 1, store)
        dispatcher.use {
            it.record("A", ActivityKind.EDIT)
            // Past the in-memory capacity these go straight to the spool and are delivered.
            it.record("B", ActivityKind.SAVE)
            it.record("C", ActivityKind.SAVE)
            val deadline = System.nanoTime() + TimeUnit.SECONDS.toNanos(5)
            while (events.size < 2 && System.nanoTime() < deadline) Thread.sleep(10)
        }
        assertEquals(setOf("B", "C"), events.map { it.path }.toSet())
        // The edit still waiting in its window survives closing the project.
        assertEquals(listOf("A"), store.snapshot().map { it.observation.path })
        assertEquals(listOf("A"), spool().snapshot().map { it.observation.path })
        dispatcher.record("D", ActivityKind.SAVE)
        assertEquals(1, spool().size)
        assertTrue(warnings.isEmpty())
    }

    @Test fun failedHandOffStaysSpooledWithItsIdAndIsDeliveredAfterReopen() {
        val attempts = CopyOnWriteArrayList<Observation>()
        val warnings = CopyOnWriteArrayList<String>()
        val first = TrackingDispatcher({ attempts.add(it); DeliveryOutcome.RETRY }, { warnings.add(it) }, 0, 8, spool(),
            retryBaseMs = 20, retryMaxMs = 40)
        first.use {
            it.record("A", ActivityKind.SAVE)
            val deadline = System.nanoTime() + TimeUnit.SECONDS.toNanos(5)
            while (attempts.size < 3 && System.nanoTime() < deadline) Thread.sleep(5)
        }
        assertTrue("retries continue after failures", attempts.size >= 3)
        assertEquals(1, attempts.map { it.id }.toSet().size)
        assertEquals(1, warnings.size)
        val kept = spool().snapshot().single()
        assertEquals(attempts.first().id, kept.observation.id)
        assertTrue(kept.attempts >= 3)

        val delivered = CopyOnWriteArrayList<Observation>()
        val done = CountDownLatch(1)
        TrackingDispatcher({ delivered.add(it); done.countDown(); DeliveryOutcome.DELIVERED }, { error(it) }, 0, 8, spool()).use {
            assertTrue(done.await(5, TimeUnit.SECONDS))
        }
        assertEquals(listOf(kept.observation.id), delivered.map { it.id })
        assertEquals(0, spool().size)
    }

    @Test fun deadLetteredAndSkippedActivityLeavesTheSpoolWithoutRetrying() {
        val calls = CopyOnWriteArrayList<String>()
        val warnings = CopyOnWriteArrayList<String>()
        val done = CountDownLatch(2)
        TrackingDispatcher({ event ->
            calls.add(event.path)
            done.countDown()
            if (event.path == "rejected") DeliveryOutcome.DEAD_LETTERED else DeliveryOutcome.SKIPPED
        }, { warnings.add(it) }, 0, 8, spool(), retryBaseMs = 10, retryMaxMs = 10).use {
            it.record("rejected", ActivityKind.SAVE)
            it.record("moved", ActivityKind.SAVE)
            assertTrue(done.await(5, TimeUnit.SECONDS))
            Thread.sleep(100)
        }
        assertEquals(listOf("rejected", "moved"), calls)
        assertEquals(0, spool().size)
        assertEquals(1, warnings.size)
    }
}
