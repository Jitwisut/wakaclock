import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const registered = new Map<string, (...args: unknown[]) => unknown>();
const showQuickPick = vi.fn();
const showInputBox = vi.fn().mockResolvedValue(undefined);
const executeCommand = vi.fn();
const showInformationMessage = vi.fn().mockResolvedValue(undefined);

vi.mock("vscode", () => ({
  commands: {
    registerCommand: (id: string, handler: (...args: unknown[]) => unknown) => {
      registered.set(id, handler);
      return { dispose: vi.fn() };
    },
    executeCommand: (...args: unknown[]) => executeCommand(...args),
  },
  window: {
    showInformationMessage: (...args: unknown[]) => showInformationMessage(...args),
    showWarningMessage: vi.fn().mockResolvedValue(undefined),
    showErrorMessage: vi.fn().mockResolvedValue(undefined),
    showInputBox: (...args: unknown[]) => showInputBox(...args),
    showQuickPick: (...args: unknown[]) => showQuickPick(...args),
  },
  workspace: {
    getWorkspaceFolder: vi.fn().mockReturnValue(undefined),
    getConfiguration: vi.fn().mockReturnValue({ get: vi.fn(), update: vi.fn() }),
  },
}));

import { detectAiAgents, type AiAgentStatus } from "../src/agentSetup";
import { AiSourcesUnsupportedError, type AiSourceSummary } from "../src/aiSources";
import { API_KEY_INPUT_PROMPT } from "../src/apiKeyPrompt";
import { aiStatusItems, registerCommands } from "../src/commands";

const agent = (id: string, extra: Partial<AiAgentStatus> = {}): AiAgentStatus => ({
  id, label: id, provider: "p", detected: true, enabled: false, hookSupport: true, ...extra,
});
const source = (id: string, extra: Partial<AiSourceSummary> = {}): AiSourceSummary => ({
  agent: id, enabled: true, source_kind: "jsonl", sources: 1, time_mode: "counted", ...extra,
});
const REVIEW = { state: "review_required" as const, hooks: ["preToolUse"] };

function register(getStatus: () => Promise<AiAgentStatus[]>, cli: Record<string, unknown> = {}) {
  registerCommands(
    { subscriptions: { push: vi.fn() }, secrets: {}, globalState: {} } as never,
    {} as never,
    {
      listAiSources: vi.fn().mockResolvedValue([source("codex")]),
      getAiDiagnosticsSnapshot: vi.fn().mockResolvedValue({ codex_hook_trust: REVIEW }),
      ...cli,
    } as never,
    {} as never,
    {} as never,
    { getStatus, setup: vi.fn() } as never,
  );
}

beforeEach(() => {
  registered.clear();
  showQuickPick.mockReset().mockResolvedValue(undefined);
  executeCommand.mockReset();
  showInformationMessage.mockClear();
});

describe("aiStatusItems", () => {
  it("reports logs and hooks as two separate facts", () => {
    const items = aiStatusItems(
      [
        agent("claude-code", { enabled: true }),
        agent("gemini-cli"),
        agent("opencode", { enabled: true, hookSupport: false }),
      ],
      [
        source("claude-code", { enabled: false }),
        source("gemini-cli", { sources: 0 }),
        source("antigravity"),
      ],
    );
    const byLabel = new Map(items.map((item) => [item.label.replace(/^\$\([a-z-]+\) /, ""), item]));
    expect(byLabel.get("claude-code")?.description).toBe("Logs: off · Hooks: installed");
    expect(byLabel.get("gemini-cli")?.description).toBe(
      "Logs: not found on this computer · Hooks: not installed (optional)",
    );
    expect(byLabel.get("opencode")?.description).toBe(
      "Logs: not available for this tool · Hooks: set up separately (optional)",
    );
    // Logs without hooks is a working tool.
    expect(byLabel.get("Antigravity")?.label).toBe("$(check) Antigravity");
    expect(byLabel.get("Antigravity")?.description).toBe("Logs: on · Hooks: set up separately (optional)");
  });

  it("says nothing about installation for native-only hooks and keeps the rest unavailable", () => {
    const items = aiStatusItems(
      [agent("cursor", { enabled: true }), agent("qoder", { hookSupport: false })],
      [],
    );
    expect(items.map((item) => item.description).sort()).toEqual([
      "Logs: not available for this tool · Hooks: not available for this tool",
      "Logs: not available for this tool · Hooks: set up separately (optional)",
    ]);
    expect(items.every((item) => (item as { command?: string }).command === undefined)).toBe(true);
  });

  it("does not mark an uninstalled tool as working from its saved hook flag", () => {
    const [item] = aiStatusItems([agent("claude-code", { enabled: true, detected: false })], []);
    expect(item.label).toBe("$(circle-slash) claude-code");
  });

  it("shows the Codex trust states, also when codex is not on PATH", () => {
    const codex = [agent("codex", { enabled: true, detected: false })];
    expect(aiStatusItems(codex, [source("codex")], REVIEW)[0]).toMatchObject({
      label: "$(warning) codex",
      description: "Logs: on · Hooks: needs review in Codex",
      detail: expect.stringContaining("/hooks"),
    });
    expect(
      aiStatusItems(codex, [source("codex")], { state: "disabled", hooks: [] })[0].description,
    ).toBe("Logs: on · Hooks: installed, turned off in Codex");
  });
});

describe("wakaclock.showAiTrackingStatus", () => {
  let home: string;
  const originalPath = process.env.PATH;

  beforeEach(async () => {
    home = await fs.mkdtemp(path.join(os.tmpdir(), "atoaxis-status-"));
    await fs.mkdir(path.join(home, ".codex"));
    // No tool is executable, so nothing on this machine is probed.
    process.env.PATH = home;
  });
  afterEach(async () => {
    process.env.PATH = originalPath;
    await fs.rm(home, { recursive: true, force: true });
  });

  it("warns about Codex trust for a plugin install", async () => {
    await fs.writeFile(
      path.join(home, ".codex", "config.toml"),
      '[plugins."atoaxis-heartbeat@atoaxis-local"]\nenabled = true\n',
    );
    register(() => detectAiAgents({ homeDir: home, cliPath: path.join(home, "no-cli") }));

    await registered.get("wakaclock.showAiTrackingStatus")!();

    const items = showQuickPick.mock.calls[0][0] as Array<{ label: string; description?: string }>;
    expect(items.find((item) => item.label === "$(warning) Codex")?.description).toBe(
      "Logs: on · Hooks: needs review in Codex",
    );
  });

  it("stays useful with an old CLI and offers no source management", async () => {
    register(async () => [agent("claude-code", { enabled: true })], {
      listAiSources: vi.fn().mockRejectedValue(new AiSourcesUnsupportedError()),
    });

    await registered.get("wakaclock.showAiTrackingStatus")!();

    const [items, options] = showQuickPick.mock.calls[0] as [
      Array<{ label: string; description?: string }>,
      { placeHolder: string },
    ];
    expect(items.map((item) => item.label)).toEqual([
      "$(check) claude-code",
      "$(plug) Set up optional hooks…",
    ]);
    expect(items[0].description).toBe("Logs: unknown · Hooks: installed");
    expect(options.placeHolder).toContain("Update the AtoAxis CLI");
  });

  it("opens the chosen command without arguments", async () => {
    showQuickPick.mockImplementation(async (items: Array<{ label: string }>) =>
      items.find((item) => item.label.includes("Set up optional hooks")),
    );
    register(async () => []);

    await registered.get("wakaclock.showAiTrackingStatus")!();

    expect(executeCommand.mock.calls).toEqual([["wakaclock.setupAiTracking"]]);
  });
});

describe("wakaclock.setupAiTracking picker", () => {
  it("offers hooks as optional, leaves Codex unselected and skips tools without hooks", async () => {
    register(async () => [agent("codex"), agent("opencode", { hookSupport: false })]);

    await registered.get("wakaclock.setupAiTracking")!();

    const [items, options] = showQuickPick.mock.calls[0];
    expect(items).toEqual([
      expect.objectContaining({
        id: "codex",
        picked: false,
        description: "codex · Codex will ask you to approve the hooks in /hooks",
      }),
    ]);
    expect(options.title).toBe("Optional AtoAxis hooks");
  });

  it("repair still lists an installed Codex plugin", async () => {
    register(async () => [agent("codex", { enabled: true })]);

    await registered.get("wakaclock.repairAiIntegrations")!();

    expect(showQuickPick.mock.calls[0][0]).toEqual([expect.objectContaining({ id: "codex" })]);
  });

  it("says hooks are already installed instead of asking to install a tool", async () => {
    register(async () => [agent("codex", { enabled: true })]);

    await registered.get("wakaclock.setupAiTracking")!();

    expect(showInformationMessage).toHaveBeenCalledWith(expect.stringContaining("already installed"));
  });
});

describe("wakaclock.setApiKey", () => {
  it("runs the activation hook once a pending key is verified later", async () => {
    showInputBox.mockResolvedValueOnce("wcl_test_key");
    const onVerified = vi.fn();
    const values = new Map<string, string>();
    registerCommands(
      {
        subscriptions: { push: vi.fn() },
        secrets: {
          get: async (key: string) => values.get(key),
          store: async (key: string, value: string) => void values.set(key, value),
          delete: async (key: string) => void values.delete(key),
        },
      } as never,
      {} as never,
      {
        syncAndVerifyApiKey: vi.fn().mockResolvedValue({ status: "unreachable" }),
        verifyApiKey: vi.fn().mockResolvedValue({ status: "verified" }),
        getStatus: vi.fn().mockResolvedValue(undefined),
      } as never,
      {} as never,
      { refresh: vi.fn() } as never,
      {} as never,
      onVerified,
    );

    await registered.get("wakaclock.setApiKey")!();

    await vi.waitFor(() => expect(onVerified).toHaveBeenCalledTimes(1));
  });

  it("uses the shared prompt", async () => {
    register(async () => []);

    await registered.get("wakaclock.setApiKey")!();

    expect(showInputBox).toHaveBeenCalledWith(expect.objectContaining({ prompt: API_KEY_INPUT_PROMPT }));
  });
});
