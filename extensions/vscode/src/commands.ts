import * as vscode from "vscode";
import * as os from "node:os";
import { humanAgentLabel, NATIVE_HOOK_ONLY_IDS, writeHookConsentState } from "./agentSetup";
import type { AiAgentId, AiAgentSetupResult, AiAgentStatus } from "./agentSetup";
import {
  codexHookReviewNotice,
  formatAiDetectionReport,
  runAiDetectionSelfTest,
  type CodexHookTrust,
} from "./aiDetectionSelfTest";
import { AiSourcesUnsupportedError, manageAiSources, type AiSourceSummary } from "./aiSources";
import { API_KEY_INPUT_PROMPT } from "./apiKeyPrompt";
import type { HeartbeatBufferManager } from "./buffer";
import type { WakaclockCliService } from "./cli";
import type { WakaclockConfigService } from "./config";
import {
  clearPendingApiKey,
  clearStoredApiKey,
  getPendingApiKey,
  getStoredApiKey,
  setPendingApiKey,
  setStoredApiKey,
} from "./secrets";
import type { StatusBarController } from "./statusBar";
import { localTimezone } from "./utils";
import { SingleFlight } from "./singleFlight";

/**
 * One pending-key retry loop for the whole extension. "Set API Key" while the
 * server is down used to start a fresh loop every time it was run, each with
 * its own growing retry delay and its own CLI calls.
 */
const pendingVerification = new SingleFlight();
import type { ServerConnectionState } from "./types";

/** Same typed state the status bar uses, so the popup and the bar never disagree. */
function connectionNote(state: ServerConnectionState | undefined): string {
  switch (state) {
    case "offline":
      return " — offline: the server is unreachable; activity stays queued locally.";
    case "retryable_server_error":
      return " — the server asked to retry later; activity stays queued locally.";
    case "auth_rejected":
      return " — the server rejected this API key.";
    case "subscription_required":
      return " — this account needs an active AtoAxis subscription.";
    default:
      return "";
  }
}

export interface AiIntegrationController {
  getStatus(): Promise<AiAgentStatus[]>;
  setup(selectedIds?: AiAgentId[]): Promise<AiAgentSetupResult>;
}

/** Legacy compatibility shape. New setup uses bounded CLI invocations and does
 * not install a service or keep an Extension Host watcher alive. */
export interface BrokerEnsureDeps {
  installAgent(): Promise<unknown>;
  getBrokerStatus(): Promise<{ running?: boolean }>;
  startExtensionOwnedAgent(): Promise<{ dispose(): void }>;
}

export interface BrokerEnsureOutcome {
  /** Kept for compatibility; on-demand mode deliberately returns false. */
  running: boolean;
  /** Kept for compatibility; no extension-owned collector is started. */
  viaFallback: boolean;
  /** Present only for legacy callers; on-demand mode leaves it unset. */
  disposable?: { dispose(): void };
  /** Why a legacy service was not used. */
  error?: string;
}

export async function ensureBrokerRunning(
  _deps: BrokerEnsureDeps,
): Promise<BrokerEnsureOutcome> {
  return {
    running: false,
    viaFallback: false,
    error: "on-demand mode does not start a background watcher",
  };
}

export function registerCommands(
  context: vscode.ExtensionContext,
  configService: WakaclockConfigService,
  cliService: Pick<
    WakaclockCliService,
    | "getToday"
    | "setApiKey"
    | "persistApiKey"
    | "clearApiKey"
    | "syncAndVerifyApiKey"
    | "verifyApiKey"
    | "getStatus"
    | "getBrokerStatus"
    | "getAiDiagnosticsSnapshot"
    | "listAiSources"
    | "setAiSourceEnabled"
  >,
  bufferManager: Pick<HeartbeatBufferManager, "flushCurrentEditor">,
  statusBar: Pick<StatusBarController, "applyVisibility" | "refresh">,
  aiIntegrations: AiIntegrationController,
  onVerifiedApiKey?: () => void,
): void {
  function workspaceProject(editor?: vscode.TextEditor): string | undefined {
    if (!editor) {
      return undefined;
    }
    return vscode.workspace.getWorkspaceFolder(editor.document.uri)?.name;
  }

  context.subscriptions.push(
    vscode.commands.registerCommand("wakaclock.configureCliPath", async () => {
      const value = await vscode.window.showInputBox({
        prompt: "Absolute path to wakaclock-cli",
        placeHolder: "C:/path/to/wakaclock-cli.exe"
      });

      if (value === undefined) {
        return;
      }

      await configService.updateSetting("cliPath", value.trim());
      await vscode.window.showInformationMessage("AtoAxis CLI path updated.");
    }),
    vscode.commands.registerCommand("wakaclock.showToday", async () => {
      try {
        // Must match the timezone the status bar passes, or the popup and the
        // status bar describe two different 24-hour windows — which is how the
        // bar could read "0s" while this popup read "11m 46s".
        const today = await cliService.getToday(localTimezone());
        await vscode.window.showInformationMessage(
          `Today: ${today.humanReadable} (${today.heartbeatCount} heartbeats)` +
            connectionNote(today.connection?.state)
        );
      } catch (error) {
        await vscode.window.showErrorMessage(
          error instanceof Error ? error.message : "Unable to load today's total."
        );
      }
    }),
    vscode.commands.registerCommand("wakaclock.sendHeartbeatNow", async () => {
      await bufferManager.flushCurrentEditor(
        vscode.window.activeTextEditor,
        "manual",
        {
          force: true
        },
        workspaceProject(vscode.window.activeTextEditor)
      );
      await statusBar.refresh();
    }),
    vscode.commands.registerCommand("wakaclock.toggleStatusBar", async () => {
      const current = configService.getSnapshot().statusBarEnabled;
      await configService.updateSetting("statusBarEnabled", !current);
      statusBar.applyVisibility();
      await statusBar.refresh();
    }),
    vscode.commands.registerCommand("wakaclock.setApiKey", async () => {
      const value = await vscode.window.showInputBox({
        prompt: API_KEY_INPUT_PROMPT,
        placeHolder: "wcl_...",
        password: true,
        ignoreFocusOut: true
      });

      if (value === undefined) {
        return;
      }

      const trimmed = value.trim();
      if (!trimmed) {
        await vscode.window.showWarningMessage("No API key entered — nothing was saved.");
        return;
      }

      // Verify the candidate before replacing an existing key. The candidate is
      // passed to the managed CLI through an environment variable, never argv or
      // settings.json.
      const result = await cliService.syncAndVerifyApiKey(trimmed);

      if (result.status === "invalid_key") {
        await vscode.window.showErrorMessage(
          `AtoAxis rejected this API key; your previous key was kept. ${
            result.verifyError ?? ""
          }`.trim()
        );
        return;
      }

      if (result.status === "subscription_required") {
        await setStoredApiKey(context.secrets, trimmed);
        await clearPendingApiKey(context.secrets);
        await statusBar.refresh();
        await vscode.window.showWarningMessage(
          "This API key is valid, but the account needs an active AtoAxis subscription before time can be uploaded."
        );
        return;
      }

      if (result.status === "unreachable" || result.status === "server_error") {
        // A pending identity is useful for offline queueing. It is safe to retain in
        // SecretStorage, but do not mirror it to hooks until verified.
        const existing = await getStoredApiKey(context.secrets);
        await setPendingApiKey(context.secrets, trimmed);
        if (!existing) {
          await setStoredApiKey(context.secrets, trimmed);
        }
        await statusBar.refresh();
        void pendingVerification.run(() =>
          retryPendingVerification(context, cliService, statusBar, onVerifiedApiKey),
        );
        await vscode.window.showWarningMessage(
          "AtoAxis is unreachable right now. The key is stored securely and editor activity will be queued offline; verification will retry automatically."
        );
        return;
      }

      if (!result.verified || result.status !== "verified") {
        await vscode.window.showErrorMessage(
          `AtoAxis connection is incompatible with this Extension: ${result.verifyError ?? "upgrade the bundled CLI/server"}`
        );
        return;
      }

      await setStoredApiKey(context.secrets, trimmed);
      await clearPendingApiKey(context.secrets);
      await statusBar.refresh();
      // The activation bootstrap may already have returned because no key was
      // available at startup. Re-run it after verification so an existing AI
      // consent immediately refreshes CLI-backed status, and a newly eligible
      // integration can receive the normal consent prompt.
      onVerifiedApiKey?.();

      await vscode.window.showInformationMessage(
        "AtoAxis API key verified and saved securely. Time tracking is now active."
      );
    }),
    vscode.commands.registerCommand("wakaclock.clearApiKey", async () => {
      const existing = await getStoredApiKey(context.secrets);
      if (!existing) {
        await vscode.window.showInformationMessage("No AtoAxis API key is currently set.");
        return;
      }

      await clearStoredApiKey(context.secrets);
      await clearPendingApiKey(context.secrets);
      await statusBar.refresh();
      await vscode.window.showInformationMessage(
        "AtoAxis API key cleared — heartbeats will use the unauthenticated user_id again."
      );

      try {
        await cliService.clearApiKey();
      } catch (error) {
        await vscode.window.showWarningMessage(
          `Cleared for VS Code, but couldn't clear the key from wakaclock-cli's config: ${
            error instanceof Error ? error.message : String(error)
          }`
        );
      }
    }),
    vscode.commands.registerCommand("wakaclock.showAiTrackingStatus", async () => {
      try {
        const statuses = await aiIntegrations.getStatus();
        let sources: AiSourceSummary[] | undefined;
        let sourcesProblem: string | undefined;
        try {
          sources = await cliService.listAiSources();
        } catch (error) {
          sourcesProblem = error instanceof AiSourcesUnsupportedError
            ? "Update the AtoAxis CLI to see log reading status."
            : "Log reading status could not be read.";
        }
        // Hook trust is an extra: the list still opens when the CLI cannot report it.
        const diagnostics = statuses.some((status) => status.id === "codex" && status.enabled)
          ? await cliService.getAiDiagnosticsSnapshot().catch(() => undefined)
          : undefined;
        await showAiStatus(statuses, sources, sourcesProblem, diagnostics?.codex_hook_trust);
      } catch (error) {
        await vscode.window.showErrorMessage(
          error instanceof Error ? error.message : "Unable to inspect AI integrations."
        );
      }
    }),
    vscode.commands.registerCommand("wakaclock.manageAiSources", async () => {
      await manageAiSources({
        listAiSources: () => cliService.listAiSources(),
        setAiSourceEnabled: (agent, enabled) => cliService.setAiSourceEnabled(agent, enabled),
        pick: (items, placeHolder) =>
          Promise.resolve(vscode.window.showQuickPick(items, { placeHolder, matchOnDescription: true })),
        showInformation: (message) => Promise.resolve(vscode.window.showInformationMessage(message)),
        showError: (message) => Promise.resolve(vscode.window.showErrorMessage(message)),
        hasHooks: async (agent) => (await aiIntegrations.getStatus()).some(
          (status) => status.id === agent && status.enabled && status.hookSupport !== false,
        ),
      });
    }),
    vscode.commands.registerCommand("wakaclock.showBrokerStatus", async () => {
      try {
        const status = await cliService.getBrokerStatus();
        const inbox = status.inbox;
        const lastError = inbox?.last_error_message;
        await vscode.window.showInformationMessage(
          `On-demand AI sync; ` +
            `pending ${inbox?.pending ?? 0}, retry ${inbox?.retry ?? 0}, ` +
            `dead-letter ${inbox?.dead_letter ?? 0}, outbound ${status.outbound_queue_count ?? 0}.` +
            (lastError ? ` Last error: ${lastError}` : "")
        );
      } catch (error) {
        await vscode.window.showErrorMessage(
          error instanceof Error ? error.message : "Unable to inspect on-demand AI sync."
        );
      }
    }),
    vscode.commands.registerCommand(
      "wakaclock.setupAiTracking",
      async (options?: { agents?: AiAgentId[] }) => {
        return setupAiTracking(aiIntegrations, cliService, context, false, options?.agents);
      }
    ),
    vscode.commands.registerCommand("wakaclock.repairAiIntegrations", async () => {
      return setupAiTracking(aiIntegrations, cliService, context, true);
    }),
    vscode.commands.registerCommand("wakaclock.testAiDetection", async () => {
      try {
        const report = await runAiDetectionSelfTest({
          getBrokerStatus: () => cliService.getBrokerStatus(),
          getAiAgentStatuses: () => aiIntegrations.getStatus(),
          getDiagnosticsSnapshot: () => cliService.getAiDiagnosticsSnapshot(),
          listAiSources: () => cliService.listAiSources(),
        });
        const body = formatAiDetectionReport(report);
        if (report.verdict === "ok") {
          await vscode.window.showInformationMessage(body, { modal: false });
        } else {
          await vscode.window.showWarningMessage(body, { modal: false });
        }
      } catch (error) {
        await vscode.window.showErrorMessage(
          error instanceof Error ? error.message : "Unable to run the AI detection self-test."
        );
      }
    })
  );
}

async function setupAiTracking(
  aiIntegrations: AiIntegrationController,
  cliService: Pick<
    WakaclockCliService,
    | "persistApiKey"
    | "verifyApiKey"
    | "getStatus"
    | "getBrokerStatus"
  >,
  context: vscode.ExtensionContext,
  repairing = false,
  preselected?: AiAgentId[]
): Promise<boolean> {
  try {
    // "Add hooks" from the activation prompt is the user's confirmation for the
    // tools it named; anything not currently detected is dropped, never installed.
    const selectedIds = preselected?.length
      ? await detectedAmong(aiIntegrations, preselected)
      : await chooseAiAgents(aiIntegrations, context, repairing);
    if (!selectedIds || selectedIds.length === 0) {
      return false;
    }
    const key = await getStoredApiKey(context.secrets);
    if (!key || (await cliService.verifyApiKey(key)).status !== "verified") {
      await vscode.window.showWarningMessage(
        "Verify an AtoAxis API key before setting up hooks. Editor heartbeats remain available offline.",
      );
      return false;
    }
    const result = await aiIntegrations.setup(selectedIds);
    for (const id of result.configured) {
      await context.globalState.update(`atoaxis.aiConsent.${id}`, {
        state: "enabled",
        integrationVersion: "1",
        updatedAt: Date.now(),
      });
    }
    const configured = result.configured.length;
    const failed = result.failed.length;
    const suggestedAction = result.outcomes?.find((outcome) => outcome.suggested_action)?.suggested_action;
    const prefix = repairing ? "AI hooks repaired" : "AI hooks set up";
    const codexStep = result.configured.includes("codex")
      ? " If Codex asks, open /hooks and approve the AtoAxis hooks."
      : "";
    if (configured > 0) {
      const key = await getStoredApiKey(context.secrets);
      if (key) {
        await cliService.persistApiKey(key).catch(() => undefined);
      }
      if (failed > 0) {
        await vscode.window.showWarningMessage(
          `${prefix}: ${configured} configured, ${failed} failed.${suggestedAction ? ` ${suggestedAction}.` : ""}${codexStep} Run “AtoAxis: Show AI Tracking Status” for details.`
        );
        return false;
      }
      await vscode.window.showInformationMessage(`${prefix} for ${configured} AI tool(s).${codexStep}`);
      return true;
    } else if (failed > 0) {
      await vscode.window.showWarningMessage(
        `Hook setup did not complete.${suggestedAction ? ` ${suggestedAction}.` : ""} Run “AtoAxis: Show AI Tracking Status” for details.`
      );
      return false;
    } else {
      await vscode.window.showInformationMessage(
        "No hooks were installed. Log reading works without them."
      );
      return false;
    }
  } catch (error) {
    await vscode.window.showErrorMessage(
      error instanceof Error ? error.message : "Unable to configure AI integrations."
    );
    return false;
  }
}

async function detectedAmong(
  aiIntegrations: AiIntegrationController,
  ids: AiAgentId[],
): Promise<AiAgentId[]> {
  const detected = new Set(
    (await aiIntegrations.getStatus()).filter((status) => status.detected).map((status) => status.id),
  );
  return ids.filter((id) => detected.has(id));
}

/** Ask per detected tool; no integration is changed until the user confirms. */
async function chooseAiAgents(
  aiIntegrations: AiIntegrationController,
  context: vscode.ExtensionContext,
  repairing = false,
): Promise<AiAgentId[] | undefined> {
  const statuses = await aiIntegrations.getStatus();
  const capable = statuses.filter(
    (status) => status.detected && status.hookSupport !== false,
  );
  const candidates = capable.filter((status) => repairing || !status.enabled);
  if (candidates.length === 0) {
    await vscode.window.showInformationMessage(
      capable.length > 0
        ? "Hooks are already installed for every detected tool that supports them. Log reading works without hooks."
        : "No AI tool with hook support was detected. Log reading works without hooks.",
    );
    return undefined;
  }
  const picked = await vscode.window.showQuickPick(
    candidates.map((status) => ({
      label: status.label,
      description: status.id === "codex"
        ? "codex · Codex will ask you to approve the hooks in /hooks"
        : status.id,
      detail: "Optional extra to log reading. Prompts and source code are never uploaded.",
      picked: false,
      id: status.id,
    })),
    {
      title: repairing
        ? "Choose AI tool hooks to repair"
        : "Optional AtoAxis hooks",
      placeHolder: "Log reading works without hooks. Select the tools to add them to.",
      canPickMany: true,
      ignoreFocusOut: true,
    },
  );
  if (!picked || picked.length === 0) {
    return undefined;
  }
  const action = await vscode.window.showQuickPick(
    repairing
      ? ["Repair selected", "Cancel"]
      : ["Enable selected", "Not now", "Don't ask again"],
    {
      title: repairing ? "Confirm hook repair" : "Confirm optional hook setup",
      placeHolder: repairing
        ? "Repair hooks and token permissions"
        : "Choose when to install the selected hooks",
      ignoreFocusOut: true,
    },
  );
  if (action !== (repairing ? "Repair selected" : "Enable selected")) {
    if (repairing) {
      return undefined;
    }
    const state = action === "Don't ask again" ? "denied" : "deferred";
    if (state === "denied") {
      await writeHookConsentState(
        os.homedir(),
        picked.map((item) => item.id),
        state,
      );
    }
    for (const item of picked) {
      await context.globalState.update(`atoaxis.aiConsent.${item.id}`, {
        state,
        integrationVersion: "1",
        updatedAt: Date.now(),
      });
    }
    return undefined;
  }
  return picked.map((item) => item.id);
}

type AiStatusItem = vscode.QuickPickItem & { command?: string };

/** One row per tool with two separate facts: log reading and hooks. */
export function aiStatusItems(
  statuses: AiAgentStatus[],
  sources: AiSourceSummary[] | undefined,
  codexTrust?: CodexHookTrust,
): AiStatusItem[] {
  const ids = new Set([...statuses.map((status) => status.id), ...(sources ?? []).map((source) => source.agent)]);
  const rows = [...ids].map((id) => {
    const status = statuses.find((item) => item.id === id);
    const source = sources?.find((item) => item.agent === id);
    const logsOn = Boolean(source && source.enabled && source.sources > 0);
    const logs = !sources
      ? "unknown"
      : !source
        ? "not available for this tool"
        : source.sources === 0
          ? "not found on this computer"
          : source.enabled ? "on" : "off";
    const separate = NATIVE_HOOK_ONLY_IDS.has(id);
    const hookSupport = !separate && status !== undefined && status.hookSupport !== false;
    const installed = hookSupport && status.enabled;
    const review = id === "codex" && installed ? codexHookReviewNotice(codexTrust) : undefined;
    const hooks = separate
      ? "set up separately (optional)"
      : !hookSupport
      ? "not available for this tool"
      : !installed
        ? "not installed (optional)"
        : review
          ? "needs review in Codex"
          : id === "codex" && codexTrust?.state === "disabled"
            ? "installed, turned off in Codex"
            : "installed";
    // For other tools "installed" is a saved flag that outlives an uninstall.
    // The Codex desktop app is not on PATH, so its registration is enough.
    const working = logsOn || (hooks === "installed" && (status?.detected === true || id === "codex"));
    return {
      rank: review ? 0 : working ? 1 : source?.sources || status?.detected ? 2 : 3,
      label: `$(${review ? "warning" : working ? "check" : "circle-slash"}) ${status?.label ?? humanAgentLabel(id)}`,
      description: `Logs: ${logs} · Hooks: ${hooks}`,
      detail: review,
      command: source
        ? "wakaclock.manageAiSources"
        : hookSupport ? "wakaclock.setupAiTracking" : undefined,
    };
  });
  return rows
    .sort((a, b) => a.rank - b.rank || a.label.localeCompare(b.label))
    .map(({ rank: _rank, ...item }) => item);
}

async function showAiStatus(
  statuses: AiAgentStatus[],
  sources: AiSourceSummary[] | undefined,
  sourcesProblem: string | undefined,
  codexTrust: CodexHookTrust | undefined,
): Promise<void> {
  const actions: AiStatusItem[] = [
    ...(sources ? [{ label: "$(settings-gear) Manage AI log sources…", command: "wakaclock.manageAiSources" }] : []),
    { label: "$(plug) Set up optional hooks…", command: "wakaclock.setupAiTracking" },
  ];
  const picked = await vscode.window.showQuickPick(
    [...aiStatusItems(statuses, sources, codexTrust), ...actions],
    {
      title: "AtoAxis AI Tracking Status",
      placeHolder: sourcesProblem ?? "Log reading tracks AI tools; hooks are an optional extra.",
    },
  );
  // No arguments: setup must open its own picker and confirmation.
  if (picked?.command) {
    await vscode.commands.executeCommand(picked.command);
  }
}

async function retryPendingVerification(
  context: vscode.ExtensionContext,
  cliService: Pick<WakaclockCliService, "verifyApiKey" | "getStatus">,
  statusBar: Pick<StatusBarController, "refresh">,
  onVerifiedApiKey?: () => void,
): Promise<void> {
  let delayMs = 5_000;
  for (;;) {
    const pending = await getPendingApiKey(context.secrets);
    if (!pending) {
      return;
    }
    const result = await cliService.verifyApiKey(pending);
    if (result.status === "verified") {
      await setStoredApiKey(context.secrets, pending);
      await clearPendingApiKey(context.secrets);
      await statusBar.refresh();
      onVerifiedApiKey?.();
      void cliService.getStatus().catch(() => undefined);
      await vscode.window.showInformationMessage(
        "AtoAxis is connected again; pending activity will be uploaded once.",
      );
      return;
    }
    if (result.status !== "unreachable" && result.status !== "server_error") {
      return;
    }
    await new Promise<void>((resolve) => setTimeout(resolve, delayMs));
    delayMs = Math.min(delayMs * 2, 5 * 60_000);
  }
}
