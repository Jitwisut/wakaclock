import { beforeEach, describe, expect, it, vi } from "vitest";
import type * as vscode from "vscode";
import { createAiActivation, createThrottle, FOCUS_SYNC_MIN_INTERVAL_MS } from "../src/aiActivation";
import { AI_LOG_NOTICE_SHOWN_KEY, aiLogNoticeMessage, CHOOSE_TOOLS, OK } from "../src/aiLogNotice";
import type { AiAgentStatus } from "../src/agentSetup";
import { Logger } from "../src/logging";

const showInformationMessage = vi.fn();
const executeCommand = vi.fn().mockResolvedValue(true);

vi.mock("vscode", () => ({
  window: { showInformationMessage: (...args: unknown[]) => showInformationMessage(...args) },
  commands: { executeCommand: (...args: unknown[]) => executeCommand(...args) },
  workspace: { getConfiguration: () => ({ get: () => true }) }
}));

const logger = new Logger(() => false);
const claude: AiAgentStatus = {
  id: "claude-code",
  label: "Claude Code",
  provider: "test",
  detected: true,
  enabled: false
};
const source = (agent: string, sources: number, enabled = true) => ({
  agent,
  sources,
  enabled,
  source_kind: "files",
  time_mode: "counted"
});
const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

function setup(state: Record<string, unknown> = {}) {
  const values = new Map(Object.entries(state));
  const context = {
    globalState: {
      get: (key: string) => values.get(key),
      update: vi.fn(async (key: string, value: unknown) => {
        values.set(key, value);
      })
    }
  } as unknown as vscode.ExtensionContext;
  const clock = { now: 1_000_000 };
  const stored: { key?: string } = { key: "wcl_test" };
  const cliService = {
    syncAiActivity: vi.fn().mockResolvedValue({ stdout: '{"retry":false}', stderr: "" }),
    listAiSources: vi.fn().mockResolvedValue([
      source("claude-code", 2),
      source("codex", 1, false),
      source("gemini-cli", 0)
    ])
  };
  const aiIntegrations = { getStatus: vi.fn().mockResolvedValue([claude]) };
  const activation = createAiActivation({
    context,
    cliService,
    aiIntegrations,
    logger,
    currentKey: async () => stored.key,
    now: () => clock.now
  });
  return { activation, cliService, aiIntegrations, values, clock, stored };
}

beforeEach(() => {
  showInformationMessage.mockReset();
  showInformationMessage.mockResolvedValue(undefined);
  executeCommand.mockClear();
});

describe("createThrottle", () => {
  it("allows one run per interval and counts marked runs", () => {
    let now = 0;
    const throttle = createThrottle(100, () => now);

    expect(throttle.tryRun()).toBe(true);
    now = 99;
    expect(throttle.tryRun()).toBe(false);
    now = 100;
    expect(throttle.tryRun()).toBe(true);
    now = 200;
    throttle.mark();
    now = 299;
    expect(throttle.tryRun()).toBe(false);
  });
});

describe("AI log notice", () => {
  it("syncs at once and returns while the notice is still unanswered", async () => {
    showInformationMessage.mockReturnValue(new Promise(() => undefined));
    const { activation, cliService, values } = setup();

    expect(activation.keyVerified("wcl_test")).toBeUndefined();
    expect(cliService.syncAiActivity).toHaveBeenCalledTimes(1);
    await flush();

    expect(values.get(AI_LOG_NOTICE_SHOWN_KEY)).toBe(true);
    expect(showInformationMessage).toHaveBeenCalledWith(
      aiLogNoticeMessage(["Claude Code"]),
      CHOOSE_TOOLS,
      OK
    );
  });

  it("is shown once per install", async () => {
    const first = setup();
    first.activation.keyVerified("wcl_test");
    await flush();
    first.activation.keyVerified("wcl_test");
    await flush();
    const later = setup({ [AI_LOG_NOTICE_SHOWN_KEY]: true });
    later.activation.keyVerified("wcl_test");
    await flush();

    const notices = showInformationMessage.mock.calls.filter((call) => call[1] === CHOOSE_TOOLS);
    expect(notices).toHaveLength(1);
  });

  it("uses generic wording when listing fails", async () => {
    const { activation, cliService } = setup();
    cliService.listAiSources.mockRejectedValue(new Error("old CLI"));

    activation.keyVerified("wcl_test");
    await flush();

    expect(showInformationMessage).toHaveBeenCalledWith(aiLogNoticeMessage([]), CHOOSE_TOOLS, OK);
    expect(aiLogNoticeMessage([])).not.toContain("found");
  });

  it("opens the source picker from Choose tools", async () => {
    showInformationMessage.mockResolvedValue(CHOOSE_TOOLS);
    const { activation } = setup();

    activation.keyVerified("wcl_test");
    await flush();

    expect(executeCommand).toHaveBeenCalledWith("wakaclock.manageAiSources");
  });

  it("holds back the hook offer for the whole activation that shows the notice", async () => {
    const { activation, aiIntegrations } = setup();

    activation.keyVerified("wcl_test");
    await flush();
    activation.keyVerified("wcl_test");
    await flush();

    expect(aiIntegrations.getStatus).not.toHaveBeenCalled();
    expect(showInformationMessage).toHaveBeenCalledTimes(1);
  });

  it("offers hooks in a later activation", async () => {
    const { activation, aiIntegrations } = setup({ [AI_LOG_NOTICE_SHOWN_KEY]: true });

    activation.keyVerified("wcl_test");
    await flush();

    expect(aiIntegrations.getStatus).toHaveBeenCalledTimes(1);
  });
});

describe("focus sync", () => {
  it("does nothing before a key is verified and does not use up the interval", async () => {
    const { activation, cliService, clock } = setup();

    await activation.windowFocused();
    expect(cliService.syncAiActivity).not.toHaveBeenCalled();

    activation.keyVerified("wcl_test");
    clock.now += FOCUS_SYNC_MIN_INTERVAL_MS;
    await activation.windowFocused();
    expect(cliService.syncAiActivity).toHaveBeenCalledTimes(2);
  });

  it("runs at most once per 2 minutes, counting the activation sync", async () => {
    const { activation, cliService, clock } = setup();
    activation.keyVerified("wcl_test");

    clock.now += FOCUS_SYNC_MIN_INTERVAL_MS - 1;
    await activation.windowFocused();
    expect(cliService.syncAiActivity).toHaveBeenCalledTimes(1);

    clock.now += 1;
    await activation.windowFocused();
    await activation.windowFocused();
    expect(cliService.syncAiActivity).toHaveBeenCalledTimes(2);
  });

  it("stops after the key is cleared", async () => {
    const { activation, cliService, clock, stored } = setup();
    activation.keyVerified("wcl_test");

    stored.key = undefined;
    clock.now += FOCUS_SYNC_MIN_INTERVAL_MS;
    await activation.windowFocused();

    expect(cliService.syncAiActivity).toHaveBeenCalledTimes(1);
  });

  it("logs a failed sync at debug", async () => {
    const debug = vi.spyOn(logger, "debug");
    const { activation, cliService, clock } = setup();
    activation.keyVerified("wcl_test");
    cliService.syncAiActivity.mockRejectedValue(new Error("busy"));

    clock.now += FOCUS_SYNC_MIN_INTERVAL_MS;
    await activation.windowFocused();
    await flush();

    expect(debug).toHaveBeenCalledWith("on-demand AI sync on window focus was deferred", { error: "busy" });
  });
});

describe("extension-owned capture", () => {
  it("handles bursts, a write during capture, and disposal without an idle poll", async () => {
    vi.useFakeTimers();
    try {
      const {activation, cliService} = setup();
      let finish!: () => void;
      cliService.syncAiActivity.mockImplementationOnce(() => new Promise(resolve => {
        finish = () => resolve({stdout:'{"retry":false}'});
      }));
      activation.keyVerified("wcl_test");
      for (let i = 0; i < 10; i++) activation.activityChanged();
      await vi.advanceTimersByTimeAsync(3001);
      expect(cliService.syncAiActivity).toHaveBeenCalledTimes(1);
      finish();
      await vi.advanceTimersByTimeAsync(3001);
      expect(cliService.syncAiActivity).toHaveBeenCalledTimes(2);
      await vi.advanceTimersByTimeAsync(600_000);
      activation.activityChanged();
      activation.dispose();
      await vi.advanceTimersByTimeAsync(600_000);
      expect(cliService.syncAiActivity).toHaveBeenCalledTimes(2);
    } finally { vi.useRealTimers(); }
  });
  it("retries pending work without a new edit, then stops on identity change", async () => {
    vi.useFakeTimers();
    try {
      const {activation, cliService} = setup();
      cliService.syncAiActivity.mockResolvedValue({stdout:'{"retry":true}'});
      activation.keyVerified("wcl_test");
      await vi.advanceTimersByTimeAsync(15_001);
      expect(cliService.syncAiActivity).toHaveBeenCalledTimes(2);
      activation.invalidate();
      activation.activityChanged();
      await vi.advanceTimersByTimeAsync(600_000);
      expect(cliService.syncAiActivity).toHaveBeenCalledTimes(2);
    } finally { vi.useRealTimers(); }
  });
});

it("rechecks an incomplete CLI response and stops after an explicit disabled result", async () => {
  vi.useFakeTimers();
  try {
    const { activation, cliService } = setup();
    cliService.syncAiActivity.mockResolvedValueOnce({ stdout: "{}" })
      .mockResolvedValueOnce({ stdout: '{"status":"disabled"}' });
    activation.keyVerified("wcl_test");
    await vi.advanceTimersByTimeAsync(15_001);
    expect(cliService.syncAiActivity).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(600_000);
    expect(cliService.syncAiActivity).toHaveBeenCalledTimes(2);
    activation.dispose();
  } finally { vi.useRealTimers(); }
});
