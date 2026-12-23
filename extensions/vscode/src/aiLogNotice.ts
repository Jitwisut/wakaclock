import * as vscode from "vscode";
import { humanAgentLabel } from "./agentSetup";
import type { WakaclockCliService } from "./cli";
import type { Logger } from "./logging";

// Not registered with setKeysForSync, so every install gets its own notice.
export const AI_LOG_NOTICE_SHOWN_KEY = "atoaxis.aiLogNoticeShown";

export const CHOOSE_TOOLS = "Choose tools";
export const OK = "OK";

export function aiLogNoticeMessage(toolNames: string[]): string {
  const found = toolNames.length > 0 ? ` (found: ${toolNames.join(", ")})` : "";
  return (
    `AtoAxis reads the local logs of AI coding tools on this computer${found}. ` +
    "Only metadata such as times, project, file paths, model and line counts is sent, " +
    "never prompts, code or AI responses. The first read covers logs changed in the " +
    "last 24 hours, including earlier work recorded in them. Each tool can be turned off."
  );
}

async function foundToolNames(
  cliService: Pick<WakaclockCliService, "listAiSources">,
  logger: Logger
): Promise<string[]> {
  try {
    return (await cliService.listAiSources())
      .filter((source) => source.enabled && source.sources > 0)
      .map((source) => humanAgentLabel(source.agent));
  } catch (error) {
    logger.debug("could not list AI log sources for the notice", {
      error: error instanceof Error ? error.message : String(error)
    });
    return [];
  }
}

async function showAiLogNotice(
  context: vscode.ExtensionContext,
  cliService: Pick<WakaclockCliService, "listAiSources">,
  logger: Logger
): Promise<void> {
  try {
    // Recorded before waiting: an unanswered notification still counts as shown.
    await context.globalState.update(AI_LOG_NOTICE_SHOWN_KEY, true);
    const names = await foundToolNames(cliService, logger);
    const choice = await vscode.window.showInformationMessage(
      aiLogNoticeMessage(names),
      CHOOSE_TOOLS,
      OK
    );
    if (choice === CHOOSE_TOOLS) {
      await vscode.commands.executeCommand("wakaclock.manageAiSources");
    }
  } catch (error) {
    logger.warn("AI log notice failed", {
      error: error instanceof Error ? error.message : String(error)
    });
  }
}

/**
 * Tell this install once that local AI logs are read. Returns at once: true when
 * the notice is being shown now, false when it was shown before.
 */
export function startAiLogNotice(
  context: vscode.ExtensionContext,
  cliService: Pick<WakaclockCliService, "listAiSources">,
  logger: Logger
): boolean {
  if (context.globalState.get<boolean>(AI_LOG_NOTICE_SHOWN_KEY)) {
    return false;
  }
  void showAiLogNotice(context, cliService, logger);
  return true;
}
