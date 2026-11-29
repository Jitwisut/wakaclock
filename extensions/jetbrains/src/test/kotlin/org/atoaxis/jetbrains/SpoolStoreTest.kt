package org.atoaxis.jetbrains

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder
import java.nio.file.Files
import java.util.UUID

class SpoolStoreTest {
    @get:Rule val temp = TemporaryFolder()

    private fun file() = temp.root.toPath().resolve("spool-v1").resolve("project.spool")

    @Test fun entriesSurviveReopeningWithTheirIdsKindsTimesAndAttempts() {
        val odd = Observation("/work/a\tb\nc ü.kt", ActivityKind.SAVE, 1_700_000_000_123, UUID.randomUUID())
        val plain = Observation("/work/main.py", ActivityKind.ANDROID_BUILD, 5)
        SpoolStore(file()).apply {
            add(odd)
            add(plain)
            add(odd) // same heartbeat ID is stored once
            recordAttempt(plain.id)
            recordAttempt(plain.id)
        }
        val reopened = SpoolStore(file()).snapshot()
        assertEquals(listOf(odd, plain), reopened.map { it.observation })
        assertEquals(listOf(0, 2), reopened.map { it.attempts })
        assertTrue(Files.readString(file()).lines().none { it.contains("/work/") })
    }

    @Test fun removingOneEntryKeepsTheRest() {
        val a = Observation("/a", ActivityKind.EDIT, 1)
        val b = Observation("/b", ActivityKind.FOCUS, 2)
        SpoolStore(file()).apply { addAll(listOf(a, b)); remove(a.id) }
        assertEquals(listOf(b), SpoolStore(file()).snapshot().map { it.observation })
    }

    @Test fun unreadableLinesAreSetAsideNotDeleted() {
        val good = Observation("/ok", ActivityKind.SAVE, 3)
        Files.createDirectories(file().parent)
        Files.writeString(file(), "garbage line\n" + SpoolStore.format(SpoolEntry(good, 1)) + "\nv1\tnot-a-uuid\tSAVE\t1\t0\tAA\n")
        val store = SpoolStore(file())
        assertEquals(listOf(good), store.snapshot().map { it.observation })
        val corrupt = file().resolveSibling("project.spool.corrupt")
        assertEquals(listOf("garbage line", "v1\tnot-a-uuid\tSAVE\t1\t0\tAA"), Files.readAllLines(corrupt))
        assertEquals(1, SpoolStore(file()).size)
    }

    @Test fun eachProjectRootGetsItsOwnFile() {
        val dir = temp.root.toPath()
        val first = SpoolStore.forProject(dir, "/work/one")
        val second = SpoolStore.forProject(dir, "/work/two")
        first.add(Observation("/work/one/a", ActivityKind.SAVE, 1))
        assertEquals(0, second.size)
        assertEquals(1, SpoolStore.forProject(dir, "/work/one").size)
        assertNotEquals(Files.list(dir).count(), 0L)
    }
}
