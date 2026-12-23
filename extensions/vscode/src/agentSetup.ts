import * as fs from "node:fs/promises";
import { createHash } from "node:crypto";
import { execFile } from "node:child_process";
import * as os from "node:os";
import * as path from "node:path";
import { promisify } from "node:util";
import type { Logger } from "./logging";

const execFileAsync = promisify(execFile);

// Populated at build time by scripts/copy-ai-agents.js, which copies
// extensions/ai-agents/ (a sibling of this extension's own package, so vsce won't
// bundle it automatically) into resources/ai-agents/ before packaging.
const BUNDLED_RESOURCE_SUBPATH = path.join("resources", "ai-agents");
const BUNDLE_MANIFEST_FILENAME = "bundle-manifest.json";
const ACTIVE_BUNDLE_FILENAME = "active-bundle.json";
const BUNDLE_SCHEMA_VERSION = 1;

export interface AgentPluginsSyncOptions {
  extensionPath: string;
  extensionVersion: string;
  logger: Logger;
  homeDir?: string;
}

/** Adapter ids are registry data; this type deliberately does not freeze the
 * extension to the five adapters known when it was first shipped. */
export type AiAgentId = string;

/** No managed hook here; `wakaclock.setupNativeActivity` offers these, and nothing reports whether they are installed. */
export const NATIVE_HOOK_ONLY_IDS: ReadonlySet<AiAgentId> = new Set(["cursor", "copilot", "cline", "opencode", "antigravity"]);

export type AdapterVerificationStatus = "verified" | "scaffold" | "unverified";

export interface AiAgentStatus {
  id: AiAgentId;
  label: string;
  provider: string;
  detected: boolean;
  /** Hooks are set up for this tool. Says nothing about log reading. */
  enabled: boolean;
  /** False when the adapter has no hook to install. Absent means it has one. */
  hookSupport?: boolean;
  executable?: string;
  reason?: string;
  /** From the CLI adapter registry (`wakaclock adapter list --json`), when reachable. */
  verificationStatus?: AdapterVerificationStatus;
}

/** The slice of a `wakaclock adapter list --json` manifest the installer needs. */
export interface AdapterManifestLite {
  id: string;
  provider: string;
  executable?: { command_names?: string[]; version_arg?: string };
  install:
    | { kind: "native_plugin"; install_args: string[] }
    | { kind: "config_hook_block"; config_path_from_home: string; marker: string }
    | { kind: "transcript_only" }
    | { kind: "manual"; instruction: string };
  verification?: { status?: AdapterVerificationStatus };
  transcript_roots?: string[];
  aliases?: string[];
  supported_platforms?: string[];
  runtime?: string;
  resources?: string[];
}

export interface AdapterCatalogV1 {
  schema_version: number;
  adapters: AdapterManifestLite[];
}

export interface AiSetupAgentOutcome {
  id: string;
  status: string;
  outcome_code?: string;
  suggested_action?: string;
  detail?: string;
}

export interface AiSetupReport {
  schema_version: number;
  overall: "success" | "partial" | "failed" | "skipped" | string;
  suggested_action?: string;
  bundle?: string;
  bundle_detail?: string;
  broker?: {
    installed: boolean;
    running: boolean;
    cleanup_ok?: boolean;
    runtime_mode?: string;
    detail?: string;
  };
  agents: AiSetupAgentOutcome[];
}

/**
 * planai2.md Phase 1 (p1.5): the VS Code installer reads the versioned adapter
 * catalog, install plan and verification status from the Rust registry via
 * `wakaclock adapter list --json`, instead of hard-coding them here. A parse
 * failure or an older CLI without the subcommand yields an empty map and the
 * installer falls back to a bounded compatibility list — never a false success.
 */
export function parseAdapterList(stdout: string): AdapterManifestLite[] {
  try {
    const parsed = JSON.parse(stdout);
    if (Array.isArray(parsed)) return parsed as AdapterManifestLite[];
    if (parsed && Array.isArray(parsed.adapters)) {
      return parsed.adapters as AdapterManifestLite[];
    }
    return [];
  } catch {
    return [];
  }
}

export function parseAdapterCatalog(stdout: string): AdapterCatalogV1 | undefined {
  try {
    const parsed = JSON.parse(stdout) as AdapterCatalogV1 | AdapterManifestLite[];
    if (Array.isArray(parsed)) {
      return { schema_version: 0, adapters: parsed };
    }
    if (parsed && Array.isArray(parsed.adapters) && typeof parsed.schema_version === "number") {
      return parsed;
    }
  } catch {
    // Older or unavailable CLIs are handled by the compatibility fallback.
  }
  return undefined;
}

export function parseAiSetupReport(stdout: string): AiSetupReport | undefined {
  try {
    const parsed = JSON.parse(stdout) as AiSetupReport;
    if (parsed && Array.isArray(parsed.agents) && typeof parsed.overall === "string") {
      return parsed;
    }
  } catch {
    // The caller reports a legacy CLI/invalid contract and may use its fallback.
  }
  return undefined;
}

/** `[program, ...args]` for a `native_plugin` manifest, or undefined. */
export function pluginInstallCommand(
  manifest: AdapterManifestLite | undefined
): { program: string; args: string[] } | undefined {
  if (!manifest || manifest.install.kind !== "native_plugin") {
    return undefined;
  }
  const [program, ...args] = manifest.install.install_args;
  return program ? { program, args } : undefined;
}

async function fetchAdapterRegistry(
  cliPath: string | undefined
): Promise<Map<string, AdapterManifestLite>> {
  const map = new Map<string, AdapterManifestLite>();
  try {
    const { stdout } = await execFileAsync(cliPath || "wakaclock", ["adapter", "list", "--json"], {
      timeout: 10_000
    });
    for (const manifest of parseAdapterList(stdout)) {
      map.set(manifest.id, manifest);
    }
  } catch {
    // Older CLI without the subcommand, or not on PATH — fall back to defaults.
  }
  return map;
}

interface BundleManifest {
  schema_version: number;
  bundle_version: string;
  files: Record<string, string>;
  digest: string;
}

interface ActiveBundleState {
  schema_version: number;
  active: string;
  checksum: string;
  previous?: string;
}

async function collectBundleFiles(root: string): Promise<Record<string, string>> {
  const files: Record<string, string> = {};
  async function visit(current: string): Promise<void> {
    const entries = await fs.readdir(current, { withFileTypes: true });
    // Keep the order byte/digest stable across locales and runtimes. The Rust
    // verifier and the release manifest generator use the same codepoint order.
    entries.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
    for (const entry of entries) {
      const full = path.join(current, entry.name);
      if (entry.isSymbolicLink()) {
        throw new Error(`symlinks are not allowed in adapter bundles: ${full}`);
      }
      if (entry.isDirectory()) {
        await visit(full);
      } else if (entry.isFile()) {
        const relative = path.relative(root, full).split(path.sep).join("/");
        if (relative === BUNDLE_MANIFEST_FILENAME) continue;
        const bytes = await fs.readFile(full);
        files[relative] = createHash("sha256").update(bytes).digest("hex");
      }
    }
  }
  await visit(root);
  return files;
}

function bundleDigest(files: Record<string, string>): string {
  return createHash("sha256").update(JSON.stringify(files)).digest("hex");
}

async function readBundleManifest(root: string): Promise<BundleManifest | undefined> {
  try {
    return JSON.parse(await fs.readFile(path.join(root, BUNDLE_MANIFEST_FILENAME), "utf8")) as BundleManifest;
  } catch {
    return undefined;
  }
}

async function writeBundleManifest(root: string, bundleVersion: string): Promise<BundleManifest> {
  const files = await collectBundleFiles(root);
  const manifest: BundleManifest = {
    schema_version: BUNDLE_SCHEMA_VERSION,
    bundle_version: bundleVersion,
    files,
    digest: bundleDigest(files)
  };
  await fs.writeFile(
    path.join(root, BUNDLE_MANIFEST_FILENAME),
    `${JSON.stringify(manifest, null, 2)}\n`,
    "utf8"
  );
  return manifest;
}

async function verifyBundle(root: string): Promise<BundleManifest> {
  const manifest = await readBundleManifest(root);
  if (!manifest || manifest.schema_version !== BUNDLE_SCHEMA_VERSION) {
    throw new Error("adapter bundle manifest is missing or has an unsupported schema");
  }
  if (!manifest.bundle_version?.trim()) {
    throw new Error("adapter bundle manifest has no version");
  }
  const files = await collectBundleFiles(root);
  if (JSON.stringify(files) !== JSON.stringify(manifest.files) || bundleDigest(files) !== manifest.digest) {
    throw new Error("adapter bundle checksum does not match its files");
  }
  if (!files["common/emit-event.sh"]) {
    throw new Error("adapter bundle is missing common/emit-event.sh");
  }
  return manifest;
}

async function updateActiveBundleState(
  homeDir: string,
  targetDir: string,
  manifest: BundleManifest
): Promise<void> {
  const root = path.dirname(targetDir);
  const pointer = path.join(root, ACTIVE_BUNDLE_FILENAME);
  let previous: string | undefined;
  try {
    const old = JSON.parse(await fs.readFile(pointer, "utf8")) as ActiveBundleState;
    if (old.active !== targetDir) previous = old.active;
  } catch {
    // First install has no previous pointer.
  }
  const state: ActiveBundleState = {
    schema_version: BUNDLE_SCHEMA_VERSION,
    active: targetDir,
    checksum: manifest.digest,
    ...(previous ? { previous } : {})
  };
  const temp = `${pointer}.tmp-${process.pid}`;
  await fs.writeFile(temp, `${JSON.stringify(state, null, 2)}\n`, "utf8");
  await fs.rename(temp, pointer);
  void homeDir;
}

export interface AiAgentSetupOptions {
  stableDir: string;
  homeDir?: string;
  cliPath?: string;
  /** When omitted, setup is backwards-compatible and configures all detected tools. */
  selectedIds?: AiAgentId[];
  logger: Logger;
}

export interface AiAgentSetupResult {
  statuses: AiAgentStatus[];
  configured: AiAgentId[];
  failed: Array<{ id: AiAgentId; error: string }>;
  outcomes?: AiSetupAgentOutcome[];
}

/**
 * Copies the bundled AI-agent integration sources (Claude Code plugin, Gemini CLI
 * extension, Codex hook) into a version-pinned directory under the user's home dir
 * and returns that directory's path.
 *
 * `claude plugin marketplace add` and `gemini extensions install` are both handed a
 * filesystem path that they expect to stay valid indefinitely. VS Code installs
 * extensions into a version-stamped directory
 * (`…/atoaxis.atoaxis-vscode-<version>/…`) that is replaced wholesale on every
 * update, so registering that path directly would break on the extension's very
 * next upgrade — this stable copy is what install-command wiring should point at
 * instead.
 */
export async function syncAgentPluginsToStableDir(
  options: AgentPluginsSyncOptions
): Promise<string | undefined> {
  const { extensionPath, extensionVersion, logger } = options;
  const homeDir = options.homeDir ?? os.homedir();
  const sourceDir = path.join(extensionPath, BUNDLED_RESOURCE_SUBPATH);
  const targetDir = path.join(homeDir, ".wakaclock", "agent-plugins", extensionVersion);

  if (!(await pathExists(sourceDir))) {
    logger.debug("agentSetup: no bundled ai-agents resources found, skipping sync", {
      sourceDir
    });
    return undefined;
  }

  const sourceManifest = await readBundleManifest(sourceDir);
  if (sourceManifest) {
    try {
      await verifyBundle(sourceDir);
    } catch (error) {
      logger.warn("agentSetup: bundled AI resources failed verification", {
        sourceDir,
        error: error instanceof Error ? error.message : String(error)
      });
      return undefined;
    }
  }

  if (await pathExists(targetDir)) {
    try {
      const manifest = await verifyBundle(targetDir);
      const sourceIsCurrent = !sourceManifest ||
        (manifest.bundle_version === extensionVersion && manifest.digest === sourceManifest.digest);
      if (sourceIsCurrent) {
        await updateActiveBundleState(homeDir, targetDir, manifest);
        logger.debug("agentSetup: verified stable dir for this version", { targetDir });
        return targetDir;
      }
      logger.debug("agentSetup: stable dir is stale; refreshing from bundled resources", {
        targetDir,
        currentDigest: manifest.digest,
        bundledDigest: sourceManifest.digest
      });
    } catch (error) {
      // A development/legacy install may predate bundle manifests. Preserve it
      // when the source is also a legacy tree, but never trust an invalid
      // packaged artifact silently.
      if (!sourceManifest) {
        logger.debug("agentSetup: preserving legacy unmanifested stable dir", { targetDir });
        return targetDir;
      }
      logger.warn("agentSetup: existing bundle failed verification; refreshing", {
        targetDir,
        error: error instanceof Error ? error.message : String(error)
      });
    }
  }

  // Copy into a temp dir first and rename into place, so a crash or error mid-copy
  // can never leave targetDir half-populated but still passing the pathExists check
  // above on the next activation.
  const tempDir = `${targetDir}.tmp-${process.pid}`;
  try {
    await fs.rm(tempDir, { recursive: true, force: true });
    await fs.mkdir(path.dirname(targetDir), { recursive: true });
    await fs.cp(sourceDir, tempDir, { recursive: true });
    await makeShellScriptsExecutable(tempDir);
    const manifest = sourceManifest ?? (await writeBundleManifest(tempDir, extensionVersion));
    if (sourceManifest) {
      await verifyBundle(tempDir);
    }
    const backupDir = `${targetDir}.previous-${process.pid}`;
    let movedPrevious = false;
    try {
      if (await pathExists(targetDir)) {
        await fs.rm(backupDir, { recursive: true, force: true });
        await fs.rename(targetDir, backupDir);
        movedPrevious = true;
      }
      await fs.rename(tempDir, targetDir);
      await updateActiveBundleState(homeDir, targetDir, manifest);
      if (movedPrevious) await fs.rm(backupDir, { recursive: true, force: true });
    } catch (error) {
      await fs.rm(tempDir, { recursive: true, force: true }).catch(() => undefined);
      if (movedPrevious && !(await pathExists(targetDir))) {
        await fs.rename(backupDir, targetDir).catch(() => undefined);
      }
      throw error;
    }
    logger.debug("agentSetup: synced AI agent plugin sources", { targetDir });
    return targetDir;
  } catch (error) {
    await fs.rm(tempDir, { recursive: true, force: true }).catch(() => undefined);
    logger.warn("agentSetup: failed to sync AI agent plugin sources", {
      error: error instanceof Error ? error.message : String(error)
    });
    return undefined;
  }
}

/**
 * Detect the CLI-based agents that can be instrumented without inspecting source
 * code. Detection is deliberately capability-based: a tool is only reported as
 * detected when its executable answers `--version`.
 */
export async function detectAiAgents(options: {
  homeDir?: string;
  cliPath?: string;
} = {}): Promise<AiAgentStatus[]> {
  const homeDir = options.homeDir ?? os.homedir();
  const state = await readSetupState(homeDir);
  const codexConfigured = await codexHookIsConfigured(homeDir);
  const registry = await fetchAdapterRegistry(options.cliPath);
  const fallback: AdapterManifestLite[] = [
    { id: "claude-code", provider: "anthropic", executable: { command_names: ["claude"] }, install: { kind: "native_plugin", install_args: [] } },
    { id: "codex", provider: "openai", executable: { command_names: ["codex"] }, install: { kind: "config_hook_block", config_path_from_home: ".codex/config.toml", marker: "AtoAxis" } },
    { id: "gemini-cli", provider: "google", executable: { command_names: ["gemini"] }, install: { kind: "native_plugin", install_args: [] } },
    { id: "kilo-code", provider: "multi-provider", executable: { command_names: ["kilo", "kilocode"] }, install: { kind: "native_plugin", install_args: [] } },
    { id: "kimi-code-cli", provider: "moonshot", executable: { command_names: ["kimi"] }, install: { kind: "config_hook_block", config_path_from_home: ".kimi-code/config.toml", marker: "AtoAxis" } }
  ];
  const candidates = [...(registry.values() ?? [])].filter(
    (manifest) => (manifest.executable?.command_names?.length ?? 0) > 0,
  );
  const manifests = candidates.length > 0 ? candidates : fallback;
  const detected = await Promise.all(
    manifests.map(async (manifest) => {
      const commands = manifest.executable?.command_names ?? [];
      const probe = await detectAnyExecutable(commands, manifest.executable?.version_arg);
      const enabled = manifest.id === "codex" ? codexConfigured : Boolean(state[manifest.id]);
      return {
        id: manifest.id,
        label: humanAgentLabel(manifest.id),
        provider: manifest.provider,
        detected: probe.detected,
        enabled,
        hookSupport: !["transcript_only", "manual"].includes(manifest.install.kind) &&
          !NATIVE_HOOK_ONLY_IDS.has(manifest.id),
        executable: probe.path,
        reason: probe.reason,
        verificationStatus: manifest.verification?.status
      } satisfies AiAgentStatus;
    }),
  );
  return detected;
}

export function humanAgentLabel(id: string): string {
  return id
    .split("-")
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join(" ");
}

/** Install/register the integrations for every detected agent. */
export async function setupDetectedAiAgents(
  options: AiAgentSetupOptions
): Promise<AiAgentSetupResult> {
  const homeDir = options.homeDir ?? os.homedir();
  await writeCliPath(homeDir, options.cliPath);
  const statuses = await detectAiAgents({ homeDir, cliPath: options.cliPath });
  const registry = await fetchAdapterRegistry(options.cliPath);
  const configured: AiAgentId[] = [];
  const failed: Array<{ id: AiAgentId; error: string }> = [];

  const selected = options.selectedIds
    ? new Set(options.selectedIds)
    : undefined;
  const outcomes: AiSetupAgentOutcome[] = [];
  for (const status of statuses.filter(
    (item) => item.detected && (!selected || selected.has(item.id)),
  )) {
    try {
      const report = await runCliSetup(
        options.cliPath,
        status.id,
        options.stableDir,
        homeDir,
      );
      if (report) {
        outcomes.push(...report.agents);
        if (
          report.broker?.detail &&
          (report.broker.cleanup_ok === false ||
            (report.broker.installed && !report.broker.running)) &&
          report.overall !== "success"
        ) {
          failed.push({ id: "wakaclock-broker", error: report.broker.detail });
        }
        for (const outcome of report.agents) {
          if (outcome.status === "configured" || outcome.status === "already_configured") {
            configured.push(outcome.id);
          } else if (["failed", "unsupported"].includes(outcome.status)) {
            failed.push({
              id: outcome.id,
              error: outcome.detail ?? outcome.suggested_action ?? outcome.status,
            });
          }
        }
        continue;
      }
      // Compatibility path for a CLI older than the schema-versioned setup
      // contract. It is deliberately unreachable once a valid report exists.
      await setupLegacyAdapter(status, options, homeDir, registry);
      configured.push(status.id);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      options.logger.warn("agentSetup: failed to configure AI agent", {
        agent: status.id,
        error: message
      });
      failed.push({ id: status.id, error: message });
    }
  }

  await writeSetupState(homeDir, configured);
  if (configured.length > 0) {
    await writeHookConsentState(homeDir, configured, "enabled");
  }
  const refreshed = await detectAiAgents({ homeDir });
  return { statuses: refreshed, configured, failed, outcomes };
}

async function runCliSetup(
  cliPath: string | undefined,
  id: string,
  stableDir: string,
  homeDir: string,
): Promise<AiSetupReport | undefined> {
  try {
    const result = await execFileAsync(cliPath || "wakaclock", ["ai", "setup", id, "--yes", "--json"], {
      timeout: 120_000,
      env: {
        ...process.env,
        HOME: homeDir,
        USERPROFILE: homeDir,
        WAKACLOCK_AGENT_BUNDLE: stableDir,
      },
    });
    return parseAiSetupReport(result.stdout);
  } catch (error) {
    const stdout = error && typeof error === "object" && "stdout" in error
      ? String((error as { stdout?: unknown }).stdout ?? "")
      : "";
    const report = parseAiSetupReport(stdout);
    if (report) return report;
    return undefined;
  }
}

async function setupLegacyAdapter(
  status: AiAgentStatus,
  options: AiAgentSetupOptions,
  homeDir: string,
  registry: Map<string, AdapterManifestLite>,
): Promise<void> {
  if (status.id === "claude-code") {
    await setupClaudeCode(options.stableDir, options.logger, registry.get("claude-code"));
  } else if (status.id === "gemini-cli") {
    await setupGeminiCli(options.stableDir, options.logger, registry.get("gemini-cli"));
  } else if (status.id === "kilo-code") {
    await setupKiloCode(options.stableDir, homeDir, options.logger);
  } else if (status.id === "kimi-code-cli") {
    await setupKimiCode(options.stableDir, homeDir, options.logger);
  } else if (status.id === "codex") {
    await setupCodex(options.stableDir, homeDir, options.logger);
  } else {
    throw new Error(`no legacy setup implementation for ${status.id}`);
  }
}

async function setupClaudeCode(
  stableDir: string,
  logger: Logger,
  manifest?: AdapterManifestLite
): Promise<void> {
  if (process.platform === "win32") {
    // Windows uses the transcript-sync baseline; shell hooks are an optional
    // fast path and must not turn a successful consent into a failed setup.
    logger.debug("agentSetup: Claude Code configured in on-demand transcript mode on Windows");
    return;
  }
  await runCommandAllowAlreadyConfigured(
    "claude",
    ["plugin", "marketplace", "add", stableDir],
    logger
  );
  // The plugin id comes from the adapter registry (planai2.md p1.5); the literal
  // fallback keeps an older CLI without `adapter list` working.
  const plan = pluginInstallCommand(manifest);
  await runCommandAllowAlreadyConfigured(
    plan?.program ?? "claude",
    plan?.args ?? ["plugin", "install", "atoaxis-heartbeat@atoaxis-plugins"],
    logger
  );
}

async function setupGeminiCli(
  stableDir: string,
  logger: Logger,
  manifest?: AdapterManifestLite
): Promise<void> {
  if (process.platform === "win32") {
    logger.debug("agentSetup: Gemini CLI configured in transcript-only mode on Windows");
    return;
  }
  const extensionPath = path.join(stableDir, "gemini-cli");
  const plan = pluginInstallCommand(manifest);
  await runCommandAllowAlreadyConfigured(
    plan?.program ?? "gemini",
    plan ? [...plan.args, extensionPath] : ["extensions", "install", extensionPath],
    logger
  );
}

async function setupCodex(stableDir: string, homeDir: string, logger: Logger): Promise<void> {
  if (process.platform === "win32") {
    logger.debug("agentSetup: Codex configured in transcript-only mode on Windows");
    return;
  }

  const configDir = path.join(homeDir, ".codex");
  const configPath = path.join(configDir, "config.toml");
  await fs.mkdir(configDir, { recursive: true });
  const existing = await readTextIfExists(configPath);
  const withFeature = ensureCodexHooksFeature(existing ?? "");
  const hookPath = path.join(stableDir, "codex", "heartbeat-hook.sh");
  // planai2.md Phase 0.3: the hook path written into ~/.codex/config.toml must be a
  // stable managed location, never the extension's own version-stamped install dir
  // or a dev worktree — those vanish on the next upgrade and leave Codex invoking a
  // missing script.
  assertStableManagedHookPath(hookPath, homeDir);
  const withHook = ensureCodexHook(withFeature, hookPath);
  await writeTextAtomically(configPath, withHook);
  logger.debug("agentSetup: configured Codex hook", { configPath });
}

/**
 * Kilo loads every TypeScript module in ~/.config/kilo/plugin. Copying the
 * version-pinned bundle there avoids mutating kilo.json/JSONC and works in both
 * the CLI and the VS Code runtime. The copy is replaced atomically as a tree.
 */
async function setupKiloCode(stableDir: string, homeDir: string, logger: Logger): Promise<void> {
  const installer = path.join(stableDir, "kilo-code", "installer", "install.sh");
  if (await pathExists(installer)) {
    logger.debug("agentSetup: running Kilo Code plugin installer", { installer });
    await execFileAsync("/bin/bash", [installer], {
      timeout: 30_000,
      env: { ...process.env, HOME: homeDir }
    });
    return;
  }
  const source = path.join(stableDir, "kilo-code", "src");
  if (!(await pathExists(source))) throw new Error(`Kilo producer bundle is missing at ${source}`);
  const pluginRoot = path.join(homeDir, ".config", "kilo", "plugin");
  const target = path.join(pluginRoot, "atoaxis-kilo-code");
  const entryTarget = path.join(pluginRoot, "atoaxis-kilo-code.ts");
  const entrySource = path.join(stableDir, "kilo-code", "installer", "entrypoint.ts");
  if (!(await pathExists(entrySource))) throw new Error(`Kilo plugin entrypoint is missing at ${entrySource}`);
  const temp = `${target}.tmp-${process.pid}`;
  const entryTemp = `${entryTarget}.tmp-${process.pid}`;
  await fs.rm(temp, { recursive: true, force: true });
  await fs.rm(entryTemp, { force: true });
  await fs.mkdir(pluginRoot, { recursive: true });
  await fs.cp(source, temp, { recursive: true });
  await fs.copyFile(entrySource, entryTemp);
  await fs.rm(target, { recursive: true, force: true });
  await fs.rename(temp, target);
  await fs.rename(entryTemp, entryTarget);
  logger.debug("agentSetup: configured Kilo Code plugin", { target, entryTarget });
}

/** Kimi's documented hook format is TOML; the bundled installer owns its managed block. */
async function setupKimiCode(stableDir: string, homeDir: string, logger: Logger): Promise<void> {
  if (process.platform === "win32") {
    logger.debug("agentSetup: Kimi Code hooks are not available on Windows");
    return;
  }
  const installer = path.join(stableDir, "kimi-code", "installer", "install.sh");
  if (!(await pathExists(installer))) {
    throw new Error(`Kimi producer installer is missing at ${installer}`);
  }
  logger.debug("agentSetup: running Kimi Code hook installer", { installer });
  try {
    await execFileAsync("/bin/bash", [installer], {
      timeout: 30_000,
      env: { ...process.env, HOME: homeDir }
    });
  } catch (error) {
    throw new Error(
      `Kimi Code hook installer failed: ${error instanceof Error ? error.message : String(error)}`
    );
  }
}

/**
 * planai2.md Phase 0.3: throws when a hook path is not under the stable managed
 * plugin root (`~/.wakaclock/agent-plugins/`). Guards against a caller passing the
 * extension's version-stamped install directory (replaced wholesale on upgrade) or
 * a dev worktree / temp path.
 */
export function assertStableManagedHookPath(hookPath: string, homeDir: string): void {
  const managedRoot = path.join(homeDir, ".wakaclock", "agent-plugins") + path.sep;
  const resolved = path.resolve(hookPath);
  if (!resolved.startsWith(managedRoot)) {
    throw new Error(
      `refusing to register a Codex hook outside the managed plugin directory: ${resolved}`
    );
  }
}

export function ensureCodexHooksFeature(config: string): string {
  if (/^\s*hooks\s*=\s*true\s*$/m.test(config)) {
    return config;
  }

  // `codex_hooks` was the experimental feature name. Current Codex releases use
  // `[features].hooks`; migrate the managed setting instead of perpetuating the
  // deprecation warning for users who configured AI tracking on an older release.
  if (/^\s*codex_hooks\s*=\s*true\s*$/m.test(config)) {
    return config.replace(/^([ \t]*)codex_hooks([ \t]*)=([ \t]*)true([ \t]*)$/m, "$1hooks$2=$3true$4");
  }

  const featureHeader = /^\s*\[features\]\s*$/m.exec(config);
  if (featureHeader && featureHeader.index !== undefined) {
    const insertAt = featureHeader.index + featureHeader[0].length;
    return `${config.slice(0, insertAt)}\nhooks = true${config.slice(insertAt)}`;
  }

  return `${config.trimEnd()}\n\n[features]\nhooks = true\n`;
}

/**
 * planai2.md Phase 0.2b/0.3: a VS Code upgrade moves the bundled hook scripts to a
 * new version-stamped directory under `~/.wakaclock/agent-plugins/<version>/`, but
 * `ensureCodexHook` short-circuits once its markers are present and never touched a
 * `command = "…"` line that still points at the *previous* version's directory (or,
 * worse, a temporary VSIX/worktree path from a dev build). This repoints every
 * `command` line that sits inside an AtoAxis-managed block to the current script of
 * the same basename, and leaves every byte outside those blocks untouched — user
 * hooks, comments and unrelated tables are never rewritten.
 */
export function refreshManagedCodexHookCommands(
  config: string,
  paths: { heartbeat: string; before: string; after: string; abort?: string }
): string {
  const managedMarkers = [
    "# AtoAxis managed AI attribution hook",
    "# AtoAxis managed AI shell sweep hooks",
    "# AtoAxis managed AI shell failure cleanup",
  ];
  const byBasename: Record<string, string | undefined> = {
    "heartbeat-hook.sh": paths.heartbeat,
    "git-sweep-before.sh": paths.before,
    "git-sweep-after.sh": paths.after,
    "tool-abort.sh": paths.abort,
  };
  const lines = config.split("\n");
  let inManagedBlock = false;
  let blankRun = 0;
  for (let i = 0; i < lines.length; i += 1) {
    const trimmed = lines[i].trim();
    if (managedMarkers.some((marker) => trimmed.startsWith(marker))) {
      inManagedBlock = true;
      blankRun = 0;
      continue;
    }
    if (!inManagedBlock) {
      continue;
    }
    // The AtoAxis blocks contain single blank lines between their sub-tables, so a
    // lone blank does not end the block — but two in a row, EOF, or an unmanaged
    // `[table]` / `[[table]]` that is not one of ours does.
    if (trimmed === "") {
      blankRun += 1;
      if (blankRun >= 2) {
        inManagedBlock = false;
      }
      continue;
    }
    blankRun = 0;
    // Our generated blocks contain no comments after the opening marker and no
    // tables other than `[[hooks.*]]`, so either one means user content has begun.
    if (trimmed.startsWith("#")) {
      inManagedBlock = false;
      continue;
    }
    if (/^\[\[?/.test(trimmed) && !/^\[\[?hooks\./.test(trimmed)) {
      inManagedBlock = false;
      continue;
    }
    // Codex treats matcher values as regular expressions. An unanchored
    // apply_patch value is not reliably selected by current releases; migrate
    // only the AtoAxis attribution block and leave user-owned matchers intact.
    if (/^([ \t]*)matcher[ \t]*=[ \t]*"apply_patch"[ \t]*$/.test(lines[i])) {
      lines[i] = lines[i].replace(/"apply_patch"/, '"^apply_patch$"');
    }
    const match = /^([ \t]*command[ \t]*=[ \t]*)"(.*)"([ \t]*)$/.exec(lines[i]);
    if (!match) {
      continue;
    }
    const currentValue = match[2].replace(/\\"/g, '"').replace(/\\\\/g, "\\");
    const basename = currentValue.split("/").pop() ?? "";
    const wanted = byBasename[basename];
    if (wanted && wanted !== currentValue) {
      lines[i] = `${match[1]}${tomlString(wanted)}${match[3]}`;
    }
  }
  return lines.join("\n");
}

export function ensureCodexHook(config: string, hookPath: string): string {
  const attributionMarker = "# AtoAxis managed AI attribution hook";
  const sweepMarker = "# AtoAxis managed AI shell sweep hooks";
  const hookDir = path.dirname(hookPath);
  const matcher = "Bash|shell_command|exec_command|unified_exec|code_mode_exec|mcp__.*";
  let updated = refreshManagedCodexHookCommands(config, {
    heartbeat: hookPath,
    before: path.join(hookDir, "git-sweep-before.sh"),
    after: path.join(hookDir, "git-sweep-after.sh"),
    abort: path.join(hookDir, "tool-abort.sh"),
  });

  if (!updated.includes(attributionMarker)) {
    const block = [
      "",
      attributionMarker,
      "[[hooks.PostToolUse]]",
      'matcher = "^apply_patch$"',
      "[[hooks.PostToolUse.hooks]]",
      'type = "command"',
      `command = ${tomlString(hookPath)}`,
      "timeout = 60",
      ""
    ].join("\n");
    updated = `${updated.trimEnd()}\n${block}`;
  }

  // Shell/MCP tools can mutate files without an apply_patch payload. Snapshot the Git
  // worktree before the tool and compare it after, emitting inferred metadata events
  // only for files that changed during that call. Keep this in a separate managed
  // marker so existing installations get upgraded instead of returning early.
  if (!updated.includes(sweepMarker)) {
    const beforePath = path.join(hookDir, "git-sweep-before.sh");
    const afterPath = path.join(hookDir, "git-sweep-after.sh");
    const block = [
      "",
      sweepMarker,
      "[[hooks.PreToolUse]]",
      `matcher = ${tomlString(matcher)}`,
      "[[hooks.PreToolUse.hooks]]",
      'type = "command"',
      `command = ${tomlString(beforePath)}`,
      "timeout = 60",
      "",
      "[[hooks.PostToolUse]]",
      `matcher = ${tomlString(matcher)}`,
      "[[hooks.PostToolUse.hooks]]",
      'type = "command"',
      `command = ${tomlString(afterPath)}`,
      "timeout = 60",
      ""
    ].join("\n");
    updated = `${updated.trimEnd()}\n${block}`;
  }

  const failureMarker = "# AtoAxis managed AI shell failure cleanup";
  if (!updated.includes(failureMarker)) {
    const abortPath = path.join(hookDir, "tool-abort.sh");
    const block = [
      "",
      failureMarker,
      "[[hooks.PostToolUseFailure]]",
      `matcher = ${tomlString(matcher)}`,
      "[[hooks.PostToolUseFailure.hooks]]",
      'type = "command"',
      `command = ${tomlString(abortPath)}`,
      "timeout = 60",
      ""
    ].join("\n");
    updated = `${updated.trimEnd()}\n${block}`;
  }

  return updated;
}

function tomlString(value: string): string {
  return `"${value.replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`;
}

async function detectExecutable(command: string, versionArg = "--version"): Promise<{
  detected: boolean;
  path?: string;
  reason?: string;
}> {
  try {
    const result = await execFileAsync(command, [versionArg], { timeout: 4_000 });
    return { detected: true, path: command, reason: result.stdout.trim() };
  } catch (error) {
    return {
      detected: false,
      reason: error instanceof Error ? error.message : String(error)
    };
  }
}

async function detectAnyExecutable(commands: string[], versionArg = "--version"): Promise<{
  detected: boolean;
  path?: string;
  reason?: string;
}> {
  for (const command of commands) {
    const result = await detectExecutable(command, versionArg);
    if (result.detected) return result;
  }
  return { detected: false, reason: commands.map((command) => `${command}: not found`).join("; ") };
}

async function runCommand(command: string, args: string[], logger: Logger): Promise<void> {
  logger.debug("agentSetup: running integration command", { command, args });
  try {
    await execFileAsync(command, args, { timeout: 30_000 });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    throw new Error(`${command} ${args.join(" ")} failed: ${message}`);
  }
}

async function runCommandAllowAlreadyConfigured(
  command: string,
  args: string[],
  logger: Logger
): Promise<void> {
  try {
    await runCommand(command, args, logger);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (!/(already|exists|installed|present)/i.test(message)) {
      throw error;
    }
    logger.debug("agentSetup: integration already configured", { command, args });
  }
}

type SetupState = Partial<Record<AiAgentId, boolean>>;
type HookConsentState = "enabled" | "denied";
type HookAutoInstallState = { enabled: boolean };

async function readSetupState(homeDir: string): Promise<SetupState> {
  const raw = await readTextIfExists(path.join(homeDir, ".wakaclock", "ai-agent-setup.json"));
  if (!raw) {
    return {};
  }
  try {
    return JSON.parse(raw) as SetupState;
  } catch {
    return {};
  }
}

async function writeSetupState(homeDir: string, configured: AiAgentId[]): Promise<void> {
  const target = path.join(homeDir, ".wakaclock", "ai-agent-setup.json");
  await fs.mkdir(path.dirname(target), { recursive: true });
  const previous = await readSetupState(homeDir);
  const state: SetupState = { ...previous };
  for (const id of configured) {
    state[id] = true;
  }
  await writeTextAtomically(target, `${JSON.stringify(state, null, 2)}\n`);
}

/**
 * Keep the one-time hook consent in the same per-user state area as the managed
 * setup marker. The broker reads this metadata-only file before any automatic
 * repair, so launching an agent can never silently rewrite its configuration.
 */
export async function writeHookConsentState(
  homeDir: string,
  ids: AiAgentId[],
  state: HookConsentState,
): Promise<void> {
  const target = path.join(homeDir, ".wakaclock", "agent-hook-consent.json");
  await fs.mkdir(path.dirname(target), { recursive: true });
  const previous = await readTextIfExists(target);
  let values: Record<string, HookConsentState> = {};
  if (previous) {
    try {
      values = JSON.parse(previous) as Record<string, HookConsentState>;
    } catch {
      values = {};
    }
  }
  for (const id of ids) {
    values[id] = state;
  }
  await writeTextAtomically(target, `${JSON.stringify(values, null, 2)}\n`);
  await fs.chmod(target, 0o600).catch(() => undefined);
}

/**
 * Persist the extension-level automatic hook policy for event-triggered setup.
 * An in-memory VS Code setting would not reach native agent hooks. This file carries one boolean only; it never
 * contains an agent path, command, prompt, or hook payload.
 */
export async function writeHookAutoInstallPolicy(
  homeDir: string,
  enabled: boolean,
): Promise<void> {
  const target = path.join(homeDir, ".wakaclock", "agent-hook-autoinstall.json");
  await fs.mkdir(path.dirname(target), { recursive: true });
  const state: HookAutoInstallState = { enabled };
  await writeTextAtomically(target, `${JSON.stringify(state, null, 2)}\n`);
  await fs.chmod(target, 0o600).catch(() => undefined);
}

async function writeCliPath(homeDir: string, cliPath?: string): Promise<void> {
  const trimmed = cliPath?.trim();
  if (!trimmed) {
    return;
  }
  const resolved = await resolveExecutablePath(trimmed);
  const target = path.join(homeDir, ".wakaclock", "cli-path");
  await fs.mkdir(path.dirname(target), { recursive: true });
  await writeTextAtomically(target, `${resolved}\n`);
}

/**
 * Agent hooks frequently run with a smaller PATH than the VS Code extension host.
 * Persist an absolute executable when the configured value is a bare command so the
 * hook keeps working from Codex/Claude even when `wakaclock` is not on their PATH.
 */
async function resolveExecutablePath(command: string): Promise<string> {
  if (path.isAbsolute(command) || command.includes(path.sep)) {
    return command;
  }

  const extensions = process.platform === "win32"
    ? (process.env.PATHEXT ?? ".EXE;.CMD;.BAT").split(";")
    : [""];
  for (const directory of (process.env.PATH ?? "").split(path.delimiter)) {
    if (!directory) {
      continue;
    }
    for (const extension of extensions) {
      const candidate = path.join(directory, `${command}${extension}`);
      try {
        await fs.access(candidate);
        return candidate;
      } catch {
        // Keep searching the remaining PATH entries.
      }
    }
  }

  return command;
}

async function codexHookIsConfigured(homeDir: string): Promise<boolean> {
  const config = await readTextIfExists(path.join(homeDir, ".codex", "config.toml"));
  return config !== undefined && codexHooksConfigured(config);
}

/** Matches any marketplace: `atoaxis-heartbeat@atoaxis-local`, `...@atoaxis-plugins`. */
const CODEX_PLUGIN_PREFIX = "atoaxis-heartbeat@";

/** A dotted TOML key at the start of `text`, and what follows it. */
function readTomlKey(text: string): { path: string[]; rest: string } {
  const segment = /^\s*(?:"((?:[^"\\]|\\.)*)"|'([^']*)'|([A-Za-z0-9_-]+))\s*/;
  const keys: string[] = [];
  let rest = text;
  for (;;) {
    const match = segment.exec(rest);
    if (!match) break;
    keys.push(match[1] ?? match[2] ?? match[3]);
    rest = rest.slice(match[0].length);
    if (!rest.startsWith(".")) break;
    rest = rest.slice(1);
  }
  return { path: keys, rest };
}

/**
 * Codex hooks are registered either as the managed blocks written for builds
 * without plugin support (the CLI's `MANAGED_BLOCK`), or as an enabled plugin.
 * A line scanner, not a TOML parser: the extension ships without one.
 */
export function codexHooksConfigured(config: string): boolean {
  if (config.includes("# AtoAxis managed AI")) return true;
  let table: string[] = [];
  let openString: string | undefined;
  for (const line of config.split("\n")) {
    if (openString) {
      if (line.includes(openString)) openString = undefined;
      continue;
    }
    const text = line.trim();
    if (text.startsWith("#")) continue;
    if (text.startsWith("[")) {
      const header = readTomlKey(text.replace(/^\[\[?/, ""));
      if (/^\]\]?\s*(#.*)?$/.test(header.rest)) {
        // An array of tables is never a plugin registration.
        table = text.startsWith("[[") ? ["[[]]"] : header.path;
      }
      continue;
    }
    const key = readTomlKey(text);
    if (!key.rest.startsWith("=")) continue;
    const value = key.rest.slice(1).trim();
    const [root, plugin, property, ...deeper] = [...table, ...key.path];
    if (root === "plugins" && plugin?.startsWith(CODEX_PLUGIN_PREFIX) && deeper.length === 0) {
      if (property === "enabled" && /^true\s*(#.*)?$/.test(value)) return true;
      if (property === undefined && /^\{[^}#]*\benabled\s*=\s*true\b/.test(value)) return true;
    }
    openString = ['"""', "'''"].find((quote) => value.split(quote).length % 2 === 0);
  }
  return false;
}

async function readTextIfExists(filePath: string): Promise<string | undefined> {
  try {
    return await fs.readFile(filePath, "utf8");
  } catch {
    return undefined;
  }
}

async function writeTextAtomically(filePath: string, content: string): Promise<void> {
  const tempPath = `${filePath}.tmp-${process.pid}`;
  await fs.writeFile(tempPath, content, "utf8");
  await fs.rename(tempPath, filePath);
}

async function pathExists(target: string): Promise<boolean> {
  try {
    await fs.access(target);
    return true;
  } catch {
    return false;
  }
}

// The exec bit on the shipped .sh hook scripts doesn't reliably survive being
// zipped into a VSIX and extracted on install, so it's reapplied here rather than
// trusted to come through from the source copy.
async function makeShellScriptsExecutable(rootDir: string): Promise<void> {
  const entries = await fs.readdir(rootDir, { withFileTypes: true });
  for (const entry of entries) {
    const entryPath = path.join(rootDir, entry.name);
    if (entry.isDirectory()) {
      await makeShellScriptsExecutable(entryPath);
      continue;
    }
    if (entry.isFile() && entry.name.endsWith(".sh")) {
      await fs.chmod(entryPath, 0o755);
    }
  }
}
