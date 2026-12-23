import type * as vscode from "vscode";
import { startAiLogNotice } from "./aiLogNotice";
import { maybeOfferAiSetup } from "./aiSetupPrompt";
import type { WakaclockCliService } from "./cli";
import type { AiIntegrationController } from "./commands";
import type { Logger } from "./logging";

export const FOCUS_SYNC_MIN_INTERVAL_MS = 2 * 60_000;

/** Allows one run per interval. `mark` records a run that happened for another reason. */
export function createThrottle(intervalMs: number, now: () => number = Date.now) {
  let lastRunAt: number | undefined;
  return {
    mark(): void {
      lastRunAt = now();
    },
    tryRun(): boolean {
      if (lastRunAt !== undefined && now() - lastRunAt < intervalMs) {
        return false;
      }
      lastRunAt = now();
      return true;
    }
  };
}

export interface AiActivationOptions {
  context: vscode.ExtensionContext;
  cliService: Pick<WakaclockCliService, "syncAiActivity" | "listAiSources">;
  aiIntegrations: Pick<AiIntegrationController, "getStatus">;
  logger: Logger;
  currentKey: () => Promise<string | undefined>;
  now?: () => number;
}

/** AI log reading for one window: what starts once a key is verified, and on focus. */
export function createAiActivation(options: AiActivationOptions) {
  const { context, cliService, aiIntegrations, logger } = options;
  const throttle = createThrottle(FOCUS_SYNC_MIN_INTERVAL_MS, options.now);
  let verifiedKey: string | undefined;
  let noticeShownNow = false;

  const sync = (when: string) => {
    void cliService.syncAiActivity().catch((error) =>
      logger.debug(`on-demand AI sync ${when} was deferred`, {
        error: error instanceof Error ? error.message : String(error),
      }),
    );
  };

  return {
    /** Never waits for the user: neither notification may hold up sync or activation. */
    keyVerified(key: string): void {
      verifiedKey = key;
      throttle.mark();
      sync("at extension activation");
      if (startAiLogNotice(context, cliService, logger)) {
        noticeShownNow = true;
      }
      // One AI notification per activation: the hook offer waits for the next one.
      if (!noticeShownNow) {
        void maybeOfferAiSetup(context, aiIntegrations, logger);
      }
    },
    async windowFocused(): Promise<void> {
      if (!verifiedKey || !throttle.tryRun()) {
        return;
      }
      try {
        // The key may have been cleared or replaced since it was verified.
        if ((await options.currentKey()) === verifiedKey) {
          sync("on window focus");
        }
      } catch (error) {
        logger.debug("on-demand AI sync on window focus was skipped", {
          error: error instanceof Error ? error.message : String(error),
        });
      }
    }
  };
}

export type AiActivation = ReturnType<typeof createAiActivation>;
