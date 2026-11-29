package org.atoaxis.jetbrains

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder
import java.nio.file.Files

class HostPolicyTest {
    @get:Rule val temporary = TemporaryFolder()

    @Test fun `only pilot product codes are admitted`() {
        assertEquals("android-studio", PilotEditor.fromProductCode("AI")?.cliId)
        listOf("IC", "IU").forEach { assertEquals("intellij-idea", PilotEditor.fromProductCode(it)?.cliId) }
        listOf("PC", "PY").forEach { assertEquals("pycharm", PilotEditor.fromProductCode(it)?.cliId) }
        assertEquals("goland", PilotEditor.fromProductCode("GO")?.cliId)
        assertEquals("phpstorm", PilotEditor.fromProductCode("PS")?.cliId)
        assertEquals("rubymine", PilotEditor.fromProductCode("RM")?.cliId)
        assertEquals("clion", PilotEditor.fromProductCode("CL")?.cliId)
        assertEquals("rustrover", PilotEditor.fromProductCode("RR")?.cliId)
        assertEquals("datagrip", PilotEditor.fromProductCode("DB")?.cliId)
        assertEquals("dataspell", PilotEditor.fromProductCode("DS")?.cliId)
        assertEquals("rider", PilotEditor.fromProductCode("RD")?.cliId)
        assertEquals("mps", PilotEditor.fromProductCode("MPS")?.cliId)
        listOf("WS", "OC", "go", "GOLAND", "", "idea").forEach { assertNull(PilotEditor.fromProductCode(it)?.cliId) }
    }

    @Test fun `cached canonical paths must be absolute and within root`() {
        val base = temporary.newFolder("project").toPath().toRealPath()
        val local = Files.createFile(base.resolve("main.kt"))
        val external = temporary.newFile("external.kt").toPath()
        val sibling = temporary.newFolder("project-other").toPath()
        val siblingFile = Files.createFile(sibling.resolve("main.kt"))
        assertEquals(local.toRealPath().toString(), HostPolicy.observedPath(base.toString(), local.toString()))
        assertNull(HostPolicy.observedPath(base.toString(), external.toString()))
        assertNull(HostPolicy.observedPath(base.toString(), siblingFile.toString()))
        assertNull(HostPolicy.observedPath(base.toString(), "relative.kt"))
        assertNull(HostPolicy.observedPath(base.toString(), base.toString()))
        val escape = Files.createSymbolicLink(base.resolve("escape.kt"), external)
        assertNull(HostPolicy.observedPath(base.toString(), escape.toRealPath().toString()))
        val inside = Files.createSymbolicLink(base.resolve("inside.kt"), local)
        assertEquals(local.toRealPath().toString(), HostPolicy.observedPath(base.toString(), inside.toRealPath().toString()))
    }
}
