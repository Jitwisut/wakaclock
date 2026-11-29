package org.atoaxis.jetbrains

import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class AndroidOperationPolicyTest {
    @Test fun `native compilation and packaging starts qualify`() {
        val builds = mapOf(
            "ASSEMBLE" to ":app:assembleDebug", "REBUILD" to "build",
            "COMPILE_JAVA" to ":app:compileDebugSources", "BUNDLE" to ":app:bundleRelease",
            "APK_FROM_BUNDLE" to ":app:extractApksForRelease"
        )
        builds.forEach { (mode, task) ->
            assertTrue(mode, AndroidOperationPolicy.isBuild(mode, listOf("clean", task)))
        }
    }

    @Test fun `sync generation clean unknown and empty operations never qualify`() {
        listOf(null, "SYNC", "CLEAN", "SOURCE_GEN", "BASELINE_PROFILE_GEN", "BASELINE_PROFILE_GEN_ALL_VARIANTS", "FUTURE_MODE").forEach {
            assertFalse(AndroidOperationPolicy.isBuild(it, listOf(":app:assembleDebug")))
        }
        assertFalse(AndroidOperationPolicy.isBuild("ASSEMBLE", emptyList()))
        val nonBuilds = listOf("tasks", "help", "dependencies", "buildEnvironment", ":app:generateDebugSources", "clean")
        assertFalse(AndroidOperationPolicy.isBuild(null, nonBuilds))
        assertFalse(AndroidOperationPolicy.isBuild("COMPILE_JAVA", nonBuilds))
    }

    @Test fun `repeated native context or debug session starts emit only once`() {
        val starts = AndroidOperationStarts()
        val operation = Any()
        assertTrue(starts.first(operation))
        assertFalse(starts.first(operation))
        assertFalse(starts.first(operation))
    }

    @Test fun `equal metadata does not collapse distinct native operations`() {
        data class Session(val name: String)
        val starts = AndroidOperationStarts()
        val first = Session("debug")
        val second = Session("debug")
        assertTrue(starts.first(first))
        assertTrue(starts.first(second))
        assertFalse(starts.first(first))
        assertFalse(starts.first(second))
    }
}
