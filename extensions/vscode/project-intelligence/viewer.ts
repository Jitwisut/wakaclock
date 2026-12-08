import { randomUUID } from "node:crypto";
import { posix } from "node:path";
import * as vscode from "vscode";
import { commitPageSize, GitReadError, isSourcePath, LocalGitReader } from "./gitReader";
import type { BlobRef, CodeRevisionPair, FileChange, TextPreview } from "./gitReader";
import { buildCodeMap, codeExtensions, dependencyPaths } from "./codeMap";
import type { DependencySnapshot } from "./codeMap";
import { parseReplayDiffEvidence, parseReplayDiffRequest, replayDiffPath } from "./replayDiff";
import type { ReplayDiffRequest, ReplayDiffTransport } from "./replayDiff";

const viewId = "wakaclock.projectIntelligence";
const scheme = "atoaxis-revision";
const setting = "projectIntelligence.enabled";
const openCommand = "wakaclock.openProjectIntelligence";
const selectCommand = "wakaclock.projectIntelligence.selectRevisions";
const diffCommand = "wakaclock.projectIntelligence.openDiff";
const mapCommand = "wakaclock.projectIntelligence.openCodeMap";
const impactCommand = "wakaclock.projectIntelligence.openChangeImpact";
const cityCodeMapPath = "/project-intelligence/city/code-map";
const impactPath = "/project-intelligence/impact";

const previewLabels: Record<Exclude<TextPreview["kind"], "text">, string> = {
  binary: "Binary or non-UTF-8 content",
  lfs: "Git LFS pointer",
  submodule: "Git submodule",
  too_large: "Text exceeds 1 MiB or 20,000 lines"
};

type Comparison = Awaited<ReturnType<LocalGitReader["compare"]>>;

interface SourceSelection {
  label: string;
  description?: string;
  basePath?: string;
  headPath?: string;
}

function sourcePath(ref: BlobRef | null): string | undefined {
  if (!ref || (ref.mode !== "100644" && ref.mode !== "100755")) return;
  const bytes = Buffer.from(ref.pathBytesBase64, "base64");
  const path = bytes.toString("utf8");
  if (Buffer.from(path).equals(bytes) && isSourcePath(path, codeExtensions)) return path;
}

function codeMapSelections(head: DependencySnapshot, comparison: Comparison): SourceSelection[] {
  const files = new Map<string, SourceSelection>();
  for (const path of head.files.keys()) {
    files.set(path, { label: pickerLabel(path), basePath: comparison.pair.base ? path : undefined, headPath: path });
  }
  for (const change of comparison.changes) {
    const basePath = sourcePath(change.before);
    const headPath = sourcePath(change.after);
    const path = headPath ?? basePath;
    if (!path || (!files.has(path) && !basePath)) continue;
    const description = !headPath ? "Removed · base revision" :
      !basePath ? "Added · head revision" :
      basePath !== headPath ? "Renamed from " + pickerLabel(basePath) : undefined;
    files.set(path, { label: pickerLabel(path), description, basePath, headPath });
  }
  return [...files.values()];
}

function scanStatus(snapshot: DependencySnapshot): string {
  const files = snapshot.files.size + " TS/JS/Rust files";
  return snapshot.skipped ? files + " · Incomplete scan · " + snapshot.skipped + " skipped" : files;
}

function cancellationToken(signal: AbortSignal, context: vscode.Disposable[]): vscode.CancellationToken {
  const source = new vscode.CancellationTokenSource();
  const abort = () => source.cancel();
  signal.addEventListener("abort", abort, { once: true });
  if (signal.aborted) abort();
  context.push({ dispose: () => {
    signal.removeEventListener("abort", abort);
    source.dispose();
  } });
  return source.token;
}

function short(id: string | null): string {
  return id?.slice(0, 12) ?? "Empty tree";
}

function revisionLabel(pair: CodeRevisionPair): string {
  return short(pair.base) + " → " + short(pair.head);
}

function pickerLabel(value: string): string {
  return value.replace(/[\x00-\x1f\x7f\u202a-\u202e\u2066-\u2069]/g, "�");
}

function formatDependencyPath(paths: ReturnType<typeof dependencyPaths>, start: string): string {
  const chain = [start];
  for (let next = paths.get(start); next; next = paths.get(next)) chain.push(next);
  return pickerLabel(chain.join(" → "));
}

class EvolutionView implements vscode.TreeDataProvider<vscode.TreeItem>, vscode.Disposable {
  private readonly change = new vscode.EventEmitter<void>();
  readonly onDidChangeTreeData = this.change.event;
  private reader?: LocalGitReader;
  private comparison?: Comparison & { readonly key: string };
  private pending?: AbortController;
  private readonly documents = new Map<string, string>();
  private readonly disposables: vscode.Disposable[];
  private readonly view: vscode.TreeView<vscode.TreeItem>;

  constructor(private readonly replay?: ReplayDiffTransport) {
    this.view = vscode.window.createTreeView(viewId, { treeDataProvider: this, showCollapseAll: false });
    this.disposables = [
      this.view,
      this.change,
      vscode.workspace.registerTextDocumentContentProvider(scheme, {
        provideTextDocumentContent: uri => {
          const text = this.documents.get(uri.toString());
          if (text === undefined) {
            throw vscode.FileSystemError.FileNotFound(
              "This revision preview has expired. Open it again from AtoAxis Project Intelligence."
            );
          }
          return text;
        }
      }),
      vscode.workspace.onDidCloseTextDocument(document => {
        if (document.uri.scheme === scheme) this.documents.delete(document.uri.toString());
      }),
      vscode.workspace.onDidChangeWorkspaceFolders(() => this.reset()),
      vscode.workspace.onDidChangeConfiguration(event => {
        if (event.affectsConfiguration("wakaclock." + setting) && !this.enabled()) this.reset();
      })
    ];
  }

  private reset() {
    this.pending?.abort();
    this.pending = undefined;
    this.reader = undefined;
    this.comparison = undefined;
    this.view.description = undefined;
    this.documents.clear();
    this.change.fire();
  }

  dispose() {
    this.reset();
    this.disposables.forEach(disposable => disposable.dispose());
  }

  private enabled(): boolean {
    return vscode.workspace.getConfiguration("wakaclock").inspect<boolean>(setting)?.globalValue === true;
  }

  private supported(): boolean {
    return vscode.workspace.isTrusted && !vscode.env.remoteName
      && vscode.env.uiKind === vscode.UIKind.Desktop && process.platform === "darwin";
  }

  getTreeItem(item: vscode.TreeItem): vscode.TreeItem {
    return item;
  }

  getChildren(): vscode.TreeItem[] {
    const compare = new vscode.TreeItem("Choose repository and revisions");
    compare.command = { command: selectCommand, title: "Choose repository and revisions" };
    const current = this.comparison;
    if (!current) return [compare];

    const range = new vscode.TreeItem(revisionLabel(current.pair));
    range.description = current.changes.length + (current.changes.length === 1 ? " file" : " files");
    range.tooltip = "Open Code Map for this comparison";
    range.command = { command: mapCommand, title: "Open Code Map" };
    const files = current.changes.map((file, index) => {
      const path = file.after?.path ?? file.before?.path ?? "";
      const item = new vscode.TreeItem(path);
      item.description = file.kind === "renamed" ? "renamed from " + file.before?.path : file.kind;
      item.command = { command: diffCommand, title: "Open Revision Diff", arguments: [current.key, index] };
      return item;
    });
    if (files.length === 0) files.push(new vscode.TreeItem("No files changed"));
    if (current.pair.base === null) return [compare, range, ...files];
    const impact = new vscode.TreeItem("Preview Change Impact");
    impact.command = { command: impactCommand, title: "Preview Change Impact" };
    return [compare, range, impact, ...files];
  }

  async open(destination: "viewer" | "code-map" | "impact" = "viewer"): Promise<void> {
    if (!this.supported()) {
      void vscode.window.showInformationMessage("Project Intelligence requires a trusted local workspace in VS Code on macOS.");
      return;
    }
    if (!this.enabled()) {
      const selected = await vscode.window.showInformationMessage(
        "Enable Project Intelligence to compare Git revisions on this Mac?", "Enable"
      );
      if (selected !== "Enable") return;
      await vscode.workspace.getConfiguration("wakaclock").update(setting, true, vscode.ConfigurationTarget.Global);
    }
    await vscode.commands.executeCommand(viewId + ".focus");
    const previousKey = this.comparison?.key;
    await this.select(destination !== "viewer");
    if (!this.comparison || this.comparison.key === previousKey) return;
    if (destination === "code-map") await this.codeMap();
    if (destination === "impact") await this.pickChangeImpact();
  }

  private async run(work: (signal: AbortSignal, token: vscode.CancellationToken) => Promise<void>): Promise<void> {
    if (!this.supported() || !this.enabled()) return;
    this.pending?.abort();
    const operation = new AbortController();
    this.pending = operation;
    try {
      await vscode.window.withProgress({
        location: vscode.ProgressLocation.Notification,
        title: "Project Intelligence",
        cancellable: true
      }, async (_progress, token) => {
        const listener = token.onCancellationRequested(() => operation.abort());
        if (token.isCancellationRequested) operation.abort();
        const disposables = [listener];
        try {
          await work(operation.signal, cancellationToken(operation.signal, disposables));
        } finally {
          disposables.forEach(disposable => disposable.dispose());
        }
      });
    } catch (error) {
      if (!operation.signal.aborted) {
        const message = error instanceof GitReadError ? error.message : "The selected repository or revision could not be opened.";
        void vscode.window.showWarningMessage(message);
      }
    } finally {
      if (this.pending === operation) this.pending = undefined;
    }
  }

  private async pickCommit(
    reader: LocalGitReader, start: string, title: string, signal: AbortSignal, token: vscode.CancellationToken, includeHead = false
  ): Promise<string | undefined> {
    for (let offset = 0; ; offset += commitPageSize) {
      const page = await reader.commits(start, offset, signal);
      signal.throwIfAborted();
      type Pick = vscode.QuickPickItem & { id?: string; action?: "more" | "ref" };
      const items: Pick[] = page.items.map(commit => ({
        label: short(commit.id), description: commit.subject, id: commit.id
      }));
      items.unshift({ label: "Enter branch, tag or commit", action: "ref", alwaysShow: true });
      if (includeHead && offset === 0) items.unshift({ label: "HEAD", description: short(start), id: start });
      if (page.hasMore) items.push({ label: "Next 50 commits", action: "more", alwaysShow: true });
      const selected = await vscode.window.showQuickPick(items, { placeHolder: title }, token);
      signal.throwIfAborted();
      if (!selected) return;
      if (selected.action === "more") continue;
      if (selected.action === "ref") {
        const ref = await vscode.window.showInputBox({ prompt: title }, token);
        signal.throwIfAborted();
        return ref ? reader.resolve(ref.trim(), signal) : undefined;
      }
      return selected.id;
    }
  }

  private async chooseFolder(forceSelection: boolean, signal: AbortSignal, token: vscode.CancellationToken) {
    const folders = (vscode.workspace.workspaceFolders ?? []).filter(folder => folder.uri.scheme === "file");
    if (!folders.length) throw new GitReadError("unavailable", "Open a trusted local Git repository as a workspace folder.");
    const folder = folders.length === 1 && !forceSelection ? folders[0] : (await vscode.window.showQuickPick(
      folders.map(folder => ({ label: folder.name, description: folder.uri.fsPath, folder })),
      { placeHolder: "Choose a Git workspace folder" }, token
    ))?.folder;
    signal.throwIfAborted();
    return folder;
  }

  async select(chooseFolder = false): Promise<void> {
    await this.run(async (signal, token) => {
      const folder = await this.chooseFolder(chooseFolder, signal, token);
      if (!folder) return;
      const reader = await LocalGitReader.open(folder.uri.fsPath, signal);
      const tip = await reader.resolve("HEAD", signal);
      const head = await this.pickCommit(reader, tip, "Choose the head revision", signal, token, true);
      if (!head) return;
      const parents = await reader.parents(head, signal);
      signal.throwIfAborted();
      const baseChoices = [
        ...parents.map((id, index) => ({ label: "Parent " + (index + 1), description: short(id), id })),
        ...(parents.length === 0 ? [{ label: "Empty tree", description: "Root commit", id: null }] : []),
        { label: "Choose another revision", description: "", id: undefined }
      ];
      const choice = await vscode.window.showQuickPick(baseChoices, { placeHolder: "Choose the base revision" }, token);
      signal.throwIfAborted();
      if (!choice) return;
      const base = choice.id === undefined ? await this.pickCommit(reader, tip, "Choose the base revision", signal, token) : choice.id;
      if (base === undefined) return;
      const comparison = await reader.compare(base, head, signal);
      signal.throwIfAborted();
      this.reader = reader;
      this.comparison = { ...comparison, key: randomUUID() };
      this.view.description = folder.name;
      this.change.fire();
    });
  }

  private document(file: FileChange, side: "before" | "after", text: string): vscode.Uri {
    const name = (file[side]?.path ?? file.before?.path ?? file.after?.path ?? "file").split("/").pop();
    const uri = vscode.Uri.from({ scheme, path: "/" + randomUUID() + "/" + name });
    this.documents.set(uri.toString(), text);
    return uri;
  }

  async pickDiff(): Promise<void> {
    if (!this.comparison) await this.open();
    const comparison = this.comparison;
    if (!comparison || !this.supported() || !this.enabled()) return;
    const selected = await vscode.window.showQuickPick(comparison.changes.map((change, index) => ({
      label: pickerLabel(change.after?.path ?? change.before?.path ?? ""),
      description: change.kind,
      index
    })), { placeHolder: "Choose a file in " + revisionLabel(comparison.pair) });
    if (selected) await this.diff(comparison.key, selected.index);
  }

  async diff(key: string, index: number): Promise<void> {
    const reader = this.reader;
    const comparison = this.comparison;
    if (!reader || !comparison || key !== comparison.key || !Number.isSafeInteger(index)) return;
    const file = comparison.changes[index];
    if (!file) return;
    await this.run(async signal => {
      const [before, after] = await Promise.all([
        reader.preview(file.before, signal), reader.preview(file.after, signal)
      ]);
      signal.throwIfAborted();
      await this.renderDiff(file, before, after, revisionLabel(comparison.pair));
    });
  }

  private async renderDiff(file: FileChange, before: TextPreview, after: TextPreview, context: string) {
    if (before.kind !== "text" || after.kind !== "text") {
      const reasons = [before, after].flatMap(side => side.kind === "text" ? [] : [previewLabels[side.kind]]);
      void vscode.window.showInformationMessage([...new Set(reasons)].join(" · "));
      return;
    }
    if (this.documents.size >= 64) {
      void vscode.window.showInformationMessage("Close a revision diff before opening another.");
      return;
    }
    const left = this.document(file, "before", before.text);
    const right = this.document(file, "after", after.text);
    const path = pickerLabel(file.after?.path ?? file.before?.path ?? "File");
    try {
      await vscode.commands.executeCommand("vscode.diff", left, right, path + " · " + context, { preview: true });
    } catch (error) {
      this.documents.delete(left.toString());
      this.documents.delete(right.toString());
      throw error;
    }
  }

  async replayDiff(request: ReplayDiffRequest): Promise<void> {
    const replay = this.replay;
    if (!this.supported() || !this.enabled() || !replay) {
      void vscode.window.showInformationMessage("Enable Project Intelligence in a trusted local workspace to check replay evidence.");
      return;
    }
    await this.run(async (signal, token) => {
      const folder = await this.chooseFolder(true, signal, token);
      if (!folder) return;
      const reader = await LocalGitReader.open(folder.uri.fsPath, signal);
      let evidence;
      try {
        evidence = parseReplayDiffEvidence(await replay.lookup(request));
      } catch (error) {
        const code = error instanceof Error ? error.message : "";
        let reason = "No verified edit is available for this operation.";
        if (code.includes("replay_revision_changed")) reason = "The receipt changed. Reload it before opening the diff.";
        else if (code.includes("replay_boundary_expired")) reason = "The retained evidence has expired.";
        else if (code.includes("replay_boundary_ambiguous")) reason = "More than one recorded edit matches this operation.";
        throw new GitReadError("unavailable", reason + " You can compare revisions from Project Intelligence.");
      }
      signal.throwIfAborted();
      if (await replay.currentScope() !== evidence.scope) {
        throw new GitReadError("unavailable", "The active AtoAxis account changed. Open the receipt again.");
      }
      signal.throwIfAborted();
      if (reader.root !== evidence.repository) {
        throw new GitReadError("unavailable", "Choose the repository where the operation was captured.");
      }
      const pick = await vscode.window.showQuickPick(evidence.files.map(file => ({
        label: pickerLabel(file.after?.path ?? file.before?.path ?? "File"),
        description: file.kind,
        file
      })), { title: "File changes observed during this operation" }, token);
      signal.throwIfAborted();
      if (!pick) return;
      const { file } = pick;
      let texts: [TextPreview, TextPreview];
      try {
        texts = await Promise.all([
          reader.previewReplayBlob(file.before, signal), reader.previewReplayBlob(file.after, signal)
        ]);
      } catch {
        throw new GitReadError("unavailable", "A recorded Git object is unavailable. You can compare revisions from Project Intelligence.");
      }
      try {
        const current = parseReplayDiffEvidence(await replay.lookup(request));
        if (current.scope !== evidence.scope || current.repository !== evidence.repository ||
            !current.files.some(candidate => JSON.stringify(candidate) === JSON.stringify(file)) ||
            await replay.currentScope() !== evidence.scope) {
          throw new Error("replay_evidence_changed");
        }
      } catch {
        throw new GitReadError("unavailable", "The receipt or active account changed. Open the receipt again.");
      }
      signal.throwIfAborted();
      await this.renderDiff(file, ...texts, "Recorded operation");
    });
  }

  async codeMap(): Promise<void> {
    if (!this.comparison) {
      await this.open();
    }
    const { reader, comparison } = this;
    if (!reader || !comparison) return;
    await this.run(async (signal, token) => {
      const load = (revision: string) => this.loadCodeMap(reader, revision, signal);
      const head = await load(comparison.pair.head);
      const files = codeMapSelections(head, comparison);
      if (!files.length) {
        void vscode.window.showInformationMessage("No TypeScript, JavaScript or Rust source files could be read at this revision. " + scanStatus(head));
        return;
      }
      const selected = await vscode.window.showQuickPick(files, {
        title: "Code Map · " + short(head.revision),
        placeHolder: scanStatus(head) + " · Search files",
        matchOnDescription: true
      }, token);
      signal.throwIfAborted();
      if (!selected) return;

      const { basePath, headPath } = selected;
      const baseRevision = comparison.pair.base;
      let base: DependencySnapshot | undefined;
      if (!headPath && baseRevision) base = await load(baseRevision);
      const snapshot = base ?? head;
      const path = headPath ?? basePath!;
      const incoming = dependencyPaths(snapshot, path);
      const outgoing = snapshot.files.get(path) ?? [];
      const rows = [
        ...(baseRevision ? [{ label: "Preview Change Impact", description: "View dependency paths across revisions", impact: true }] : []),
        ...(snapshot.files.has(path) ? [] : [{ label: "Source unavailable in this scan", description: "", impact: false }]),
        ...outgoing.map(dependency => ({
          label: pickerLabel(dependency.specifier),
          description: dependency.target ? pickerLabel(dependency.target) : "Unresolved · " + dependency.reason,
          impact: false
        })),
        ...[...incoming].filter(([, parent]) => parent === path).map(([file]) => ({
          label: pickerLabel(file), description: "Imports this file", impact: false
        }))
      ];
      if (!rows.length) rows.push({ label: "No static imports found", description: "", impact: false });
      const detail = await vscode.window.showQuickPick(rows, {
        title: pickerLabel(path) + (base ? " · Base revision" : ""),
        placeHolder: scanStatus(snapshot) + " · " + snapshot.parserVersion,
        matchOnDescription: true
      }, token);
      signal.throwIfAborted();
      if (!detail?.impact || !baseRevision) return;
      base ??= await load(baseRevision);
      await this.showChangeImpact(base, head, selected.label, [selected], token);
    });
  }

  private async loadCodeMap(reader: LocalGitReader, revision: string, signal: AbortSignal) {
    return buildCodeMap(revision, await reader.readSources(revision, codeExtensions, signal), signal);
  }

  async pickChangeImpact(): Promise<void> {
    if (!this.comparison) await this.open();
    const { reader, comparison } = this;
    if (!reader || !comparison) return;
    const { base, head } = comparison.pair;
    if (!base) {
      void vscode.window.showInformationMessage("Choose a comparison with a base revision to preview change impact.");
      return;
    }
    await this.run(async (signal, token) => {
      const [before, after] = await Promise.all([
        this.loadCodeMap(reader, base, signal),
        this.loadCodeMap(reader, head, signal)
      ]);
      const changed = comparison.changes.flatMap(change => {
        const basePath = sourcePath(change.before);
        const headPath = sourcePath(change.after);
        const path = headPath ?? basePath;
        return path ? [{ label: pickerLabel(path), basePath, headPath }] : [];
      });
      const directories = new Set<string>();
      for (const file of [...before.files.keys(), ...after.files.keys()]) {
        directories.add(posix.dirname(file));
      }
      const modules = [...directories].sort().map(directory => ({
        label: directory === "." ? "Repository root" : pickerLabel(directory),
        description: "Module directory",
        directory
      }));
      const choices = [
        ...(changed.length ? [{ label: "All changed source files", description: revisionLabel(comparison.pair) }] : []),
        ...modules
      ];
      if (!choices.length) {
        void vscode.window.showInformationMessage("No eligible source files were found. " + scanStatus(before) + " / " + scanStatus(after));
        return;
      }
      const selected = await vscode.window.showQuickPick(
        choices, { title: "Choose a module or change set", matchOnDescription: true }, token
      );
      signal.throwIfAborted();
      if (!selected) return;
      if (!("directory" in selected)) {
        await this.showChangeImpact(before, after, selected.label, changed, token);
        return;
      }
      const seeds = [...new Set([...before.files.keys(), ...after.files.keys()])]
        .filter(path => posix.dirname(path) === selected.directory)
        .map(path => ({
          basePath: before.files.has(path) ? path : undefined,
          headPath: after.files.has(path) ? path : undefined
        }));
      await this.showChangeImpact(before, after, selected.label, seeds, token);
    });
  }

  private async showChangeImpact(
    base: DependencySnapshot, head: DependencySnapshot, label: string,
    files: readonly Pick<SourceSelection, "basePath" | "headPath">[], token: vscode.CancellationToken
  ) {
    const before = dependencyPaths(base, files.flatMap(file => file.basePath ? [file.basePath] : []));
    const after = dependencyPaths(head, files.flatMap(file => file.headPath ? [file.headPath] : []));
    const candidates = [...new Set([...before.keys(), ...after.keys()])].sort();
    const scanSignals = (snapshot: DependencySnapshot, paths: ReadonlyMap<string, unknown>) => {
      const files = [...paths.keys()].filter(path => (snapshot.files.get(path) ?? [])
        .some(dependency => !dependency.target || !snapshot.files.has(dependency.target)));
      return files.length;
    };
    const baseline = scanSignals(base, before);
    const current = scanSignals(head, after);
    await vscode.window.showQuickPick(candidates.map(file => ({
      label: pickerLabel(file),
      description: before.has(file) ? (after.has(file) ? "Both revisions" : "Base revision only") : "Head revision only",
      detail: [
        ...(before.has(file) ? ["Base: " + formatDependencyPath(before, file)] : []),
        ...(after.has(file) ? ["Head: " + formatDependencyPath(after, file)] : []),
        ...(/(^|\/)(tests?|__tests__)\/|\.(test|spec)\.[^/]+$/.test(file)
          ? ["Test candidate identified by its static dependency path"] : [])
      ].join(" · ")
    })).concat(candidates.length ? [] : [{
      label: "No dependent files found in the scanned graph", description: "", detail: ""
    }]), {
      title: "Change Impact Preview · " + label,
      placeHolder: (base.skipped || head.skipped ? "Incomplete scan" : "Static imports") +
        " · Base/head skipped " + base.skipped + "/" + head.skipped +
        " · Affected files with unresolved imports " + baseline + "/" + current,
      matchOnDescription: true,
      matchOnDetail: true
    }, token);
  }
}

export function registerProjectIntelligence(context: vscode.ExtensionContext, replay?: ReplayDiffTransport): void {
  const view = new EvolutionView(replay);
  context.subscriptions.push(
    view,
    vscode.window.registerUriHandler({
      handleUri(uri) {
        if (uri.scheme !== vscode.env.uriScheme || uri.authority !== context.extension.id || uri.fragment) return;
        if (uri.path === cityCodeMapPath && !uri.query) return view.open("code-map");
        if (uri.path === impactPath && !uri.query) return view.open("impact");
        if (uri.path === replayDiffPath) {
          const request = parseReplayDiffRequest(uri.query);
          if (request) return view.replayDiff(request);
        }
      }
    }),
    vscode.commands.registerCommand(openCommand, () => view.open()),
    vscode.commands.registerCommand(mapCommand, () => view.codeMap()),
    vscode.commands.registerCommand(impactCommand, () => view.pickChangeImpact()),
    vscode.commands.registerCommand(selectCommand, () => view.select()),
    vscode.commands.registerCommand(diffCommand, (key?: string, index?: number) => {
      if (key === undefined && index === undefined) return view.pickDiff();
      if (typeof key === "string" && typeof index === "number") return view.diff(key, index);
    })
  );
}
