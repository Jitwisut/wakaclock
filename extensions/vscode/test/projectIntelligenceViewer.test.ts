import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ExtensionContext, TextDocumentContentProvider, TreeDataProvider, TreeItem, Uri, UriHandler } from "vscode";
import { LocalGitReader } from "../project-intelligence/gitReader";
import type { FileChange } from "../project-intelligence/gitReader";
import { registerProjectIntelligence } from "../project-intelligence/viewer";

const host = vi.hoisted(() => ({
  enabled: false,
  trusted: true,
  remote: undefined as string | undefined,
  information: vi.fn(),
  quickPick: vi.fn(),
  execute: vi.fn(),
  warning: vi.fn(),
  progress: vi.fn(),
  provider: undefined as TextDocumentContentProvider | undefined,
  uriHandler: undefined as UriHandler | undefined,
  tree: undefined as TreeDataProvider<TreeItem> | undefined,
  close: (_document: { uri: Uri }) => {},
  reset: () => {},
  commands: new Map<string, (...args: unknown[]) => Promise<void>>()
}));

vi.mock("vscode", () => {
  const disposable = () => ({ dispose() {} });
  return {
    env: {
      get remoteName() { return host.remote; },
      uriScheme: "vscode",
      uiKind: 1
    },
    UIKind: { Desktop: 1 },
    ProgressLocation: { Notification: 15 },
    FileSystemError: { FileNotFound: (message: string) => new Error(message) },
    CancellationTokenSource: class {
      token = { isCancellationRequested: false };
      cancel() { this.token.isCancellationRequested = true; }
      dispose() {}
    },
    Uri: {
      from: (parts: { scheme: string; path: string }) => ({
        ...parts, toString: () => parts.scheme + ":" + parts.path
      })
    },
    TreeItem: class {
      constructor(public label: string) {}
    },
    workspace: {
      get isTrusted() { return host.trusted; },
      workspaceFolders: [{ name: "Fixture", uri: { scheme: "file", fsPath: "/fixture" } }],
      registerTextDocumentContentProvider: (_scheme: string, provider: TextDocumentContentProvider) => {
        host.provider = provider;
        return disposable();
      },
      onDidCloseTextDocument: (callback: typeof host.close) => { host.close = callback; return disposable(); },
      onDidChangeWorkspaceFolders: (callback: typeof host.reset) => { host.reset = callback; return disposable(); },
      onDidChangeConfiguration: disposable,
      getConfiguration: () => ({ inspect: () => ({ globalValue: host.enabled }) })
    },
    window: {
      registerUriHandler: (handler: UriHandler) => {
        host.uriHandler = handler;
        return disposable();
      },
      createTreeView: (_id: string, options: { treeDataProvider: TreeDataProvider<TreeItem> }) => {
        host.tree = options.treeDataProvider;
        return disposable();
      },
      showInformationMessage: host.information,
      showQuickPick: host.quickPick,
      showWarningMessage: host.warning,
      withProgress: host.progress
    },
    commands: {
      executeCommand: host.execute,
      registerCommand: (name: string, command: (...args: unknown[]) => Promise<void>) => {
        host.commands.set(name, command);
        return disposable();
      }
    },
    EventEmitter: class {
      event = () => {};
      fire() {}
      dispose() {}
    }
  };
});

describe("Project Intelligence command boundaries", () => {
  let subscriptions: ExtensionContext["subscriptions"];
  const platform = Object.getOwnPropertyDescriptor(process, "platform")!;
  const setPlatform = (value: NodeJS.Platform) => Object.defineProperty(process, "platform", { ...platform, value });
  beforeEach(() => {
    // The feature only runs on macOS; CI runs these tests on Linux.
    setPlatform("darwin");
    subscriptions = [];
    host.enabled = false;
    host.trusted = true;
    host.remote = undefined;
    [host.information, host.progress, host.execute, host.warning, host.quickPick].forEach(mock => mock.mockReset());
    host.commands.clear();
    host.progress.mockImplementation((_options, work) => work({}, {
      isCancellationRequested: false, onCancellationRequested: () => ({ dispose() {} })
    }));
    registerProjectIntelligence({ extension: { id: "atoaxis.atoaxis-vscode" }, subscriptions } as ExtensionContext);
  });
  afterEach(() => {
    subscriptions.forEach(item => item.dispose());
    vi.restoreAllMocks();
    Object.defineProperty(process, "platform", platform);
  });

  it("does not start Git without explicit opt-in", async () => {
    const open = vi.spyOn(LocalGitReader, "open");
    await host.commands.get("wakaclock.projectIntelligence.selectRevisions")!();
    expect(host.progress).not.toHaveBeenCalled();
    expect(open).not.toHaveBeenCalled();
  });

  it("does not start Git for a remote or untrusted workspace, even when enabled", async () => {
    const open = vi.spyOn(LocalGitReader, "open");
    host.enabled = true;
    host.trusted = false;
    await host.commands.get("wakaclock.openProjectIntelligence")!();
    host.trusted = true;
    host.remote = "ssh-remote";
    await host.commands.get("wakaclock.openProjectIntelligence")!();
    expect(host.information).toHaveBeenCalledTimes(2);
    expect(host.progress).not.toHaveBeenCalled();
    expect(open).not.toHaveBeenCalled();
  });

  it("does not start Git on another operating system, even when enabled", async () => {
    const open = vi.spyOn(LocalGitReader, "open");
    host.enabled = true;
    setPlatform("linux");
    await host.commands.get("wakaclock.openProjectIntelligence")!();
    expect(host.information).toHaveBeenCalledTimes(1);
    expect(open).not.toHaveBeenCalled();
  });

  const blob = (path: string) => ({
    id: "b".repeat(40), path, pathBytesBase64: Buffer.from(path).toString("base64"), mode: "100644"
  });

  async function selectFixture(base: string | null = null, changes?: FileChange[]) {
    host.enabled = true;
    const head = "a".repeat(40);
    const reader = {
      resolve: vi.fn().mockResolvedValue(head),
      commits: vi.fn().mockResolvedValue({ items: [{ id: head, subject: "Fixture" }], hasMore: false }),
      parents: vi.fn().mockResolvedValue(base ? [base] : []),
      compare: vi.fn().mockResolvedValue({
        pair: { base, head, repository: "/fixture", schema_version: 1 },
        changes: changes ?? [{ kind: base ? "modified" : "added", before: base ? blob("file.ts") : null, after: blob("file.ts") }]
      }),
      readSources: vi.fn(),
      preview: vi.fn().mockImplementation(blob => Promise.resolve({
        kind: "text", text: blob ? "export const value = 1;" : ""
      }))
    };
    vi.spyOn(LocalGitReader, "open").mockResolvedValue(reader as unknown as LocalGitReader);
    host.quickPick.mockImplementation(items => Promise.resolve(items[0]));
    await host.commands.get("wakaclock.openProjectIntelligence")!();
    return reader;
  }

  const cityUri = {
    scheme: "vscode", authority: "atoaxis.atoaxis-vscode", path: "/project-intelligence/city/code-map",
    query: "", fragment: ""
  } as Uri;

  it("ignores City links with parameters and requires a fresh local selection", async () => {
    const reader = await selectFixture();
    const files = new Map([["file.ts", ""]]);
    reader.readSources.mockResolvedValue({ files, paths: new Set(files.keys()), skipped: 0 });
    host.quickPick.mockClear();
    await host.uriHandler!.handleUri({ ...cityUri, query: "repo=%2Ffixture" } as Uri);
    expect(host.quickPick).not.toHaveBeenCalled();

    host.quickPick.mockResolvedValueOnce(undefined);
    await host.uriHandler!.handleUri(cityUri);
    expect(host.quickPick.mock.calls[0][1].placeHolder).toBe("Choose a Git workspace folder");
    expect(reader.readSources).not.toHaveBeenCalled();

    await host.uriHandler!.handleUri(cityUri);
    expect(reader.compare).toHaveBeenCalledTimes(2);
    expect(reader.readSources).toHaveBeenCalledTimes(1);
  });

  it("opens the selected diff and reports expired previews without inventing empty content", async () => {
    await selectFixture();
    const items = await host.tree!.getChildren();
    const command = items![2].command!;
    await host.commands.get(command.command)!(...command.arguments!);
    const diff = host.execute.mock.calls.find(call => call[0] === "vscode.diff")!;
    expect(diff).toBeDefined();
    const provider = host.provider!;
    const token = { isCancellationRequested: false, onCancellationRequested: () => ({ dispose() {} }) };
    expect(provider.provideTextDocumentContent(diff[1], token)).toBe("");
    expect(provider.provideTextDocumentContent(diff[2], token)).toBe("export const value = 1;");
    host.close({ uri: diff[2] });
    expect(() => provider.provideTextDocumentContent(diff[2], token)).toThrow("preview has expired");
    host.reset();
    expect(() => provider.provideTextDocumentContent(diff[1], token)).toThrow("preview has expired");
    expect(host.warning).not.toHaveBeenCalled();
  });

  it("discards a pending comparison when workspace folders change", async () => {
    const reader = await selectFixture();
    let resolveComparison!: (result: unknown) => void;
    const previous = await reader.compare();
    reader.compare.mockImplementationOnce(() => new Promise(resolve => { resolveComparison = resolve; }));
    const selection = host.commands.get("wakaclock.projectIntelligence.selectRevisions")!();
    await vi.waitFor(() => expect(resolveComparison).toBeTypeOf("function"));
    host.reset();
    resolveComparison(previous);
    await selection;
    const items = await host.tree!.getChildren();
    expect(items).toHaveLength(1);
    expect(host.warning).not.toHaveBeenCalled();
  });

  it("opens a compared file with the command palette and rechecks the comparison after selection", async () => {
    await selectFixture();
    const command = host.commands.get("wakaclock.projectIntelligence.openDiff")!;
    await command();
    expect(host.execute.mock.calls.filter(call => call[0] === "vscode.diff")).toHaveLength(1);
    host.quickPick.mockImplementationOnce(items => {
      host.reset();
      return Promise.resolve(items[0]);
    });
    await command();
    expect(host.execute.mock.calls.filter(call => call[0] === "vscode.diff")).toHaveLength(1);
  });

  it("shows which revision contains each static impact path", async () => {
    const base = "b".repeat(40);
    const reader = await selectFixture(base);
    reader.readSources.mockImplementation(revision => {
      const dependent = revision === base ? "old.ts" : "new.ts";
      const files = new Map([["file.ts", ""], [dependent, 'export * from "./file";']]);
      return Promise.resolve({ files, paths: new Set(files.keys()), skipped: 0 });
    });
    await host.commands.get("wakaclock.projectIntelligence.openCodeMap")!();
    expect(host.quickPick.mock.lastCall?.[0]).toEqual([
      { label: "new.ts", description: "Head revision only", detail: "Head: new.ts → file.ts" },
      { label: "old.ts", description: "Base revision only", detail: "Base: old.ts → file.ts" }
    ]);
  });

  it.each([false, true])("offers deleted files when head has no readable source: %s", async emptyHead => {
    const base = "b".repeat(40);
    const reader = await selectFixture(base, [{ kind: "deleted", before: blob("dep.ts"), after: null }]);
    reader.readSources.mockImplementation(revision => {
      const files = new Map<string, string>();
      if (revision === base) files.set("dep.ts", "");
      if (revision === base || !emptyHead) files.set("consumer.ts", 'import "./dep";');
      return Promise.resolve({ files, paths: new Set(files.keys()), skipped: 0 });
    });
    host.quickPick.mockImplementationOnce(items => Promise.resolve(items.find((item: { label: string }) => item.label === "dep.ts")));
    await host.commands.get("wakaclock.projectIntelligence.openCodeMap")!();
    expect(host.quickPick.mock.lastCall?.[0]).toEqual([
      { label: "consumer.ts", description: "Base revision only", detail: "Base: consumer.ts → dep.ts" }
    ]);
    expect(reader.readSources).toHaveBeenCalledTimes(2);
  });

  it("reports skipped sources even without any picker entries", async () => {
    const reader = await selectFixture();
    reader.readSources.mockResolvedValue({ files: new Map(), paths: new Set(["file.ts"]), skipped: 1 });
    host.quickPick.mockClear();
    await host.commands.get("wakaclock.projectIntelligence.openCodeMap")!();
    expect(host.quickPick).not.toHaveBeenCalled();
    expect(host.information).toHaveBeenCalledWith(expect.stringContaining("Incomplete scan · 1 skipped"));
  });

  it("shows one rename with separate revision paths", async () => {
    const base = "b".repeat(40);
    const reader = await selectFixture(base, [{ kind: "renamed", before: blob("old.ts"), after: blob("new.ts") }]);
    reader.readSources.mockImplementation(revision => {
      const path = revision === base ? "old.ts" : "new.ts";
      const files = new Map([[path, ""], ["consumer.ts", 'import "./' + path + '";']]);
      return Promise.resolve({ files, paths: new Set(files.keys()), skipped: revision === base ? 1 : 0 });
    });
    host.quickPick.mockClear();
    await host.commands.get("wakaclock.projectIntelligence.openCodeMap")!();
    expect(host.quickPick.mock.calls[0][0].map((item: { label: string }) => item.label)).toEqual(["new.ts", "consumer.ts"]);
    expect(host.quickPick.mock.lastCall?.[0]).toEqual([
      { label: "consumer.ts", description: "Both revisions", detail: "Base: consumer.ts → old.ts · Head: consumer.ts → new.ts" }
    ]);
    expect(host.quickPick.mock.lastCall?.[1].placeHolder).toContain("Incomplete scan · Base/head skipped 1/0");
  });

  it("finds dependents outside a change set or module", async () => {
    const base = "b".repeat(40);
    const reader = await selectFixture(base, [
      { kind: "modified", before: blob("core/left.ts"), after: blob("core/left.ts") },
      { kind: "modified", before: blob("core/right.ts"), after: blob("core/right.ts") }
    ]);
    reader.readSources.mockImplementation(() => {
      const files = new Map([
        ["core/left.ts", 'import "./right";'],
        ["core/right.ts", ""],
        ["client.ts", 'import "./core/left";']
      ]);
      return Promise.resolve({ files, paths: new Set(files.keys()), skipped: 0 });
    });
    const command = host.commands.get("wakaclock.projectIntelligence.openChangeImpact")!;
    for (const label of ["All changed source files", "core"]) {
      host.quickPick.mockImplementationOnce(items => Promise.resolve(items.find((item: { label: string }) => item.label === label)));
      await command();
      expect(host.quickPick.mock.lastCall?.[0]).toEqual([{
        label: "client.ts",
        description: "Both revisions",
        detail: "Base: client.ts → core/left.ts · Head: client.ts → core/left.ts"
      }]);
    }
  });

  it("shows only head impact for an added file and keeps the base lazy when cancelled", async () => {
    const base = "b".repeat(40);
    const reader = await selectFixture(base, [{ kind: "added", before: null, after: blob("dep.ts") }]);
    reader.readSources.mockImplementation(revision => {
      const files = new Map([["consumer.ts", 'import "./dep";']]);
      if (revision !== base) files.set("dep.ts", "");
      return Promise.resolve({ files, paths: new Set(files.keys()), skipped: 0 });
    });
    const command = host.commands.get("wakaclock.projectIntelligence.openCodeMap")!;
    host.quickPick.mockResolvedValueOnce(undefined);
    await command();
    expect(reader.readSources).toHaveBeenCalledTimes(1);
    host.quickPick.mockImplementationOnce(items => Promise.resolve(items.find((item: { label: string }) => item.label === "dep.ts")));
    await command();
    expect(host.quickPick.mock.lastCall?.[0]).toEqual([
      { label: "consumer.ts", description: "Head revision only", detail: "Head: consumer.ts → dep.ts" }
    ]);
  });
});
