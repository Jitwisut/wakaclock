package org.atoaxis.jetbrains

import java.nio.file.Path

internal enum class PilotEditor(val cliId: String, private vararg val productCodes: String) {
    ANDROID_STUDIO("android-studio", "AI"),
    INTELLIJ_IDEA("intellij-idea", "IC", "IU"),
    PYCHARM("pycharm", "PC", "PY"),
    GOLAND("goland", "GO"),
    PHPSTORM("phpstorm", "PS"),
    RUBYMINE("rubymine", "RM"),
    CLION("clion", "CL"),
    RUSTROVER("rustrover", "RR"),
    DATAGRIP("datagrip", "DB"),
    DATASPELL("dataspell", "DS"),
    RIDER("rider", "RD"),
    // MPS edits projectional models, not documents: only file focus and saves are seen.
    MPS("mps", "MPS");
    // AppCode (OC) is not listed: its last release predates platform build 251.

    companion object {
        fun fromProductCode(code: String): PilotEditor? = entries.find { code in it.productCodes }
    }
}

internal object HostPolicy {
    fun observedPath(base: String, file: String): String? = runCatching {
        val root = Path.of(base).normalize()
        val path = Path.of(file).normalize()
        if (root.isAbsolute && path.isAbsolute && path != root && path.startsWith(root)) path.toString() else null
    }.getOrNull()
}
