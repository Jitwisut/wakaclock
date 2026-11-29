package org.atoaxis.jetbrains

import com.android.tools.idea.gradle.project.build.BuildContext
import com.android.tools.idea.gradle.project.build.GradleBuildListener
import com.android.tools.idea.gradle.project.build.GradleBuildState
import com.intellij.openapi.Disposable
import com.intellij.openapi.application.ApplicationInfo
import com.intellij.openapi.components.Service
import com.intellij.openapi.components.service
import com.intellij.openapi.project.Project
import com.intellij.openapi.startup.ProjectActivity
import com.intellij.xdebugger.XDebugProcess
import com.intellij.xdebugger.XDebuggerManager
import com.intellij.xdebugger.XDebuggerManagerListener

/** Loaded exclusively by the optional Android descriptor. */
class AndroidActivityStartup : ProjectActivity {
    override suspend fun execute(project: Project) {
        if (ApplicationInfo.getInstance().build.productCode != "AI" || project.isDisposed) return
        project.service<AndroidActivityListeners>().start()
    }
}

@Service(Service.Level.PROJECT)
internal class AndroidActivityListeners(private val project: Project) : Disposable {
    private val builds = AndroidOperationStarts()
    private val debugSessions = AndroidOperationStarts()
    private var started = false
    @Volatile private var disposed = false

    @Synchronized fun start() {
        if (started || disposed || project.isDisposed) return
        started = true
        val host = project.service<TrackingHost>()
        host.start()
        GradleBuildState.subscribe(project, object : GradleBuildListener.Adapter() {
            override fun buildStarted(context: BuildContext) {
                // The native publisher schedules delivery on EDT. Its current state may
                // already be cleared; the supplied context owns this start notification.
                if (disposed || project.isDisposed || context.project !== project) return
                if (!AndroidOperationPolicy.isBuild(context.buildMode?.name, context.gradleTasks)) return
                if (builds.first(context)) host.recordAndroidOperation(ActivityKind.ANDROID_BUILD)
            }
        }, this)
        project.messageBus.connect(this).subscribe(XDebuggerManager.TOPIC, object : XDebuggerManagerListener {
            override fun processStarted(debugProcess: XDebugProcess) {
                val session = debugProcess.session
                if (disposed || project.isDisposed || session.project !== project) return
                if (debugSessions.first(session)) host.recordAndroidOperation(ActivityKind.ANDROID_DEBUG)
            }
        })
    }

    @Synchronized override fun dispose() {
        disposed = true
        builds.clear()
        debugSessions.clear()
    }
}
