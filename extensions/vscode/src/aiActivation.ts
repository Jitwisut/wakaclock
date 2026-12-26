import * as path from "node:path";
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

  let timer: ReturnType<typeof setTimeout> | undefined;
  let retry: ReturnType<typeof setTimeout> | undefined;
  let running = false;
  let dirty = false;
  let disposed = false;
  let retryDelay = 15_000;
  const schedule = () => {
    if (disposed || !verifiedKey || timer) return;
    // Do not reset the deadline on every append. A continuously growing rollout
    // must still be read, with a trailing pass for bytes written during a scan.
    timer = setTimeout(() => {
      timer = undefined;
      sync("after transcript change");
    }, 3000);
  };
  const sync = (when: string) => {
    if (disposed || !verifiedKey) return;
    if (running) { dirty = true; return; }
    const key = verifiedKey;
    running = true;
    clearTimeout(retry);
    let again = false;
    const pass = async () => {
      try {
        const result = await cliService.syncAiActivity(undefined, key);
        const report = JSON.parse(result.stdout || "{}");
        // A missing or truncated CLI result cannot confirm a completed pass.
        if (report.status !== "disabled" && typeof report.retry !== "boolean") {
          throw new Error("Missing editor capture result");
        }
        again = report.retry === true;
      } catch (error) {
        again = true;
        logger.debug(`on-demand AI sync ${when} was deferred`, {
          error: error instanceof Error ? error.message : String(error),
        });
      }
      running = false;
      if (disposed) return;
      if (dirty) { dirty = false; schedule(); }
      if (again && key === verifiedKey) {
        retry = setTimeout(() => sync("for outstanding work"), retryDelay);
        retryDelay = Math.min(300_000, retryDelay * 2);
      } else retryDelay = 15_000;
    };
    void pass();
  };

  return {
    invalidate() {
      verifiedKey = undefined;
      dirty = false;
      clearTimeout(timer);
      timer = undefined;
      clearTimeout(retry);
      retryDelay = 15_000;
    },
    activityChanged: schedule,
    dispose() {
      disposed = true;
      verifiedKey = undefined;
      clearTimeout(timer);
      clearTimeout(retry);
    },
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

export function watchAiActivity(
  vscode: typeof import("vscode"),
  home: string,
  subscriptions: vscode.Disposable[],
  onChange: () => void,
): void {
  // VS Code owns these subscriptions, including for files outside the workspace.
  // Only notifications cross into JS. Parsing, offsets and dedup stay in the CLI.
  for (const [root, glob] of [
    [".codex/sessions", "**/rollout-*.jsonl"],
    [".claude/projects", "**/*.jsonl"],
    [".gemini", "*/brain/*/.system_generated/logs/transcript.jsonl"],
    [".wakaclock", "native-producer-spool/*/*.json"],
  ]) {
    const watcher = vscode.workspace.createFileSystemWatcher(
      new vscode.RelativePattern(path.join(home, root), glob), false, false, true);
    subscriptions.push(watcher, watcher.onDidCreate(onChange),
      watcher.onDidChange(onChange));
  }
}
