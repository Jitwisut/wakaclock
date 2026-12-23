import * as vscode from "vscode";
import type { AiAgentStatus } from "./agentSetup";
import type { AiIntegrationController } from "./commands";
import type { Logger } from "./logging";

export const AI_SETUP_PROMPTED_AT_KEY = "atoaxis.aiSetupPromptedAt";
export const AI_SETUP_SNOOZE_MS = 7 * 24 * 60 * 60 * 1000;

export const ADD_HOOKS = "Add hooks";
export const CHOOSE = "Choose…";
export const NOT_NOW = "Not now";

/** Detected tools that are not set up yet and have not been declined or deferred. */
function eligibleAgents(context: vscode.ExtensionContext, statuses: AiAgentStatus[]): AiAgentStatus[] {
  return statuses.filter((status) => {
    if (!status.detected || status.enabled || status.hookSupport === false) {
      return false;
    }
    const consent = context.globalState.get<{ state?: string; updatedAt?: number }>(
      `atoaxis.aiConsent.${status.id}`
    );
    if (consent?.state === "denied") {
      return false;
    }
    if (
      consent?.state === "deferred" &&
      consent.updatedAt &&
      Date.now() - consent.updatedAt < AI_SETUP_SNOOZE_MS
    ) {
      return false;
    }
    return true;
  });
}

/** Codex asks the user to approve hooks by hand, so it is only offered in the picker. */
const MANUAL_APPROVAL_AGENT = "codex";

function snoozed(context: vscode.ExtensionContext): boolean {
  const lastPromptedAt = context.globalState.get<number>(AI_SETUP_PROMPTED_AT_KEY);
  return Boolean(lastPromptedAt && Date.now() - lastPromptedAt < AI_SETUP_SNOOZE_MS);
}

/**
 * Offer the optional hooks once a key is verified. "Add hooks" sets up every eligible
 * tool except Codex; "Choose…" keeps the per-tool picker. Nothing is installed until
 * the user picks one of them.
 */
export async function maybeOfferAiSetup(
  context: vscode.ExtensionContext,
  aiIntegrations: Pick<AiIntegrationController, "getStatus">,
  logger: Logger
): Promise<void> {
  if (!vscode.workspace.getConfiguration("wakaclock").get<boolean>("autoInstallAgentHooks", true)) {
    return;
  }
  if (snoozed(context)) {
    return;
  }

  try {
    const eligible = eligibleAgents(context, await aiIntegrations.getStatus()).filter(
      (status) => status.id !== MANUAL_APPROVAL_AGENT
    );
    // Checked again: another run may have shown the offer while tools were being detected.
    if (eligible.length === 0 || snoozed(context)) {
      return;
    }
    // Recorded before waiting, so an unanswered offer is not stacked. Every answer
    // snoozes, including a failed setup: the command already reported the outcome.
    await context.globalState.update(AI_SETUP_PROMPTED_AT_KEY, Date.now());
    const names = eligible.map((status) => status.label).join(", ");
    const choice = await vscode.window.showInformationMessage(
      "AtoAxis already reads AI tools' local logs. Hooks are optional: " +
        `for ${names} they add before/after line evidence for file edits.`,
      ADD_HOOKS,
      CHOOSE,
      NOT_NOW
    );
    if (choice === ADD_HOOKS) {
      await vscode.commands.executeCommand("wakaclock.setupAiTracking", {
        agents: eligible.map((status) => status.id)
      });
    } else if (choice === CHOOSE) {
      await vscode.commands.executeCommand("wakaclock.setupAiTracking");
    }
  } catch (error) {
    logger.warn("AI setup detection failed", {
      error: error instanceof Error ? error.message : String(error)
    });
  }
}
