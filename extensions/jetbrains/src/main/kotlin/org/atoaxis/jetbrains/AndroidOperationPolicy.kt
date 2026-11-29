package org.atoaxis.jetbrains

import java.lang.ref.WeakReference

/** Only native build modes with compilation/packaging intent qualify. */
internal object AndroidOperationPolicy {
    private val buildModes = setOf("ASSEMBLE", "REBUILD", "COMPILE_JAVA", "BUNDLE", "APK_FROM_BUNDLE")
    // Narwhal's DEFAULT_BUILD_MODE aliases COMPILE_JAVA, so mode alone does not prove a build.
    private val buildTask = Regex("(?:assemble|compile|bundle|package|buildApks|extractApks)(?:[A-Z].*)?")

    fun isBuild(mode: String?, tasks: List<String>): Boolean =
        mode in buildModes && tasks.any { path ->
            val task = path.substringAfterLast(':')
            task == "build" || buildTask.matches(task)
        }
}

/** Identity matters: separate sessions with equal metadata are separate operations.
 * Weak references prevent a long-lived project retaining completed IDE sessions.
 */
internal class AndroidOperationStarts {
    private val seen = mutableListOf<WeakReference<Any>>()

    @Synchronized fun first(identity: Any): Boolean {
        seen.removeAll { it.get() == null }
        if (seen.any { it.get() === identity }) return false
        seen.add(WeakReference(identity))
        return true
    }

    @Synchronized fun clear() = seen.clear()
}
