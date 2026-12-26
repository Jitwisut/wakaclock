import type { AuthorshipRequest } from "./matchedAuthorship";
import type { ReplayDiffRequest } from "../project-intelligence/replayDiff";
import { spawn } from "node:child_process";
import { AiSourcesUnsupportedError, parseAiSources } from "./aiSources";
import type { AiSourceSummary } from "./aiSources";
import type {
    ApiKeySyncResult,
    ActivitySegment,
    CliResult,
    ExtraHeartbeatPayload,
    HeartbeatCategory,
    ServerConnectionSnapshot,
    ServerConnectionState,
    StatusBarSnapshot,
    StatusSnapshot,
    BrokerStatusSnapshot,
    EditorObservationPayload,
    EditorObservationStatus,
    WakaclockConfigSnapshot,
    VerifyResult,
} from "./types";
import { Logger } from "./logging";
import type { CliPathResolver } from "./managedCli";
import type { AiDiagnosticsSnapshot } from "./aiDetectionSelfTest";
import { CliScheduler } from "./cliScheduler";

const SERVER_CONNECTION_STATES: ReadonlySet<string> = new Set<ServerConnectionState>([
    "online",
    "offline",
    "auth_rejected",
    "subscription_required",
    "retryable_server_error",
    "validation_rejected",
    "unknown_error",
]);

/** The subset of `wakaclock today --json` this extension reads. */
interface TodayJson {
    capture?: StatusBarSnapshot["capture"];
    delivery_details?: import("./types").DeliveryQueueDetails | null;
    data_incomplete?: boolean;
    dead_letter?: number;
    oldest_pending_at?: string | null;
    total_seconds?: number;
    human_readable?: string;
    heartbeat_count?: number;
    confirmed_seconds?: number | null;
    queued_seconds?: number | null;
    last_heartbeat_at?: number | null;
    covered_intervals?: ActivitySegment[];
    last_increment_seconds?: number | null;
    last_increment_source?: string | null;
    discarded_seconds?: number | null;
    agent_health?: unknown;
    queued_heartbeats?: number | null;
    delivery_failure?: {
        message?: string;
        /** Classified kind. `category` is what the CLI emits; `kind` is the
         *  pre-Phase-03 name kept for older binaries. */
        category?: string;
        kind?: string;
        message_code?: string;
    } | null;
    connection?: {
        state?: string;
        reachable?: boolean;
        authenticated?: boolean | null;
        http_status?: number | null;
        last_error_kind?: string | null;
        last_error_at?: number | null;
    } | null;
}

function isUnsupportedArgument(error: unknown): boolean {
    const message = error instanceof Error ? error.message : String(error);
    return /unexpected argument|found argument|usage:/i.test(message);
}

/** Same wording as the CLI's text mode: only a server refusal is "REFUSED". */
function deliveryLabel(kind?: string | null): string {
    if (kind === "network") {
        return "OFFLINE";
    }
    if (kind === "server_error") {
        return "RETRYING";
    }
    return "REFUSED";
}

export class WakaclockCliService {
    private clipboardCapability: boolean | undefined;
    /** Set once a CLI rejects `today --json`, so later refreshes spawn it once. */
    private todayJsonUnsupported = false;
    /** All CLI processes spawned by this extension activation share one lane. */
    private readonly scheduler = new CliScheduler();
    public constructor(
        private readonly getConfig: () => WakaclockConfigSnapshot,
        private readonly logger: Logger,
        // Optional so existing 2-arg call sites (tests) keep working unauthenticated.
        private readonly getApiKey: () => Thenable<
            string | undefined
        > = () => Promise.resolve(undefined),
        private readonly managedCli?: CliPathResolver,
        /**
         * Stamped into every heartbeat's `user_agent`. A running extension host keeps
         * the JS it loaded at window start, so a rebuilt extension can go unused for
         * hours; without this the stored heartbeats give no hint which build sent them.
        */
        private readonly pluginId?: string,
        private readonly executionSurface?: string,
        /** Real VS Code-family host (`cursor`, `kiro`, …); see `hostIdentity.ts`. */
        private readonly editorId = "vscode",
    ) {}

    public async nativeProducerProfile(requiredCapability="activity_envelope_v3"):Promise<{scope_id:string;cli_path:string}> {
        const scope=await this.journalScope();
        if(!scope.owner_confirmed || !scope.capabilities.includes(requiredCapability)) throw new Error("producer_scope_unconfirmed");
        const binary=this.managedCli ? await this.managedCli.ensureReady() : this.getConfig().cliPath;
        if(!binary) throw new Error("producer_binary_unavailable");
        return {scope_id:scope.scope_id,cli_path:binary};
    }

    public async sendMatchedAuthorship(scopeId: string, request: AuthorshipRequest): Promise<{status:string;digest:string}> {
        const result = await this.runCli(["matched-authorship"], JSON.stringify({scope_id:scopeId,request}));
        const receipt = JSON.parse(result.stdout);
        if (receipt.digest !== request.digest || !["matched","conflict","revoked","base_pending"].includes(receipt.status)) throw new Error("authorship_receipt_invalid");
        return receipt;
    }

    public async journalScope(): Promise<{ scope_id: string; owner_confirmed: boolean; capabilities: string[]; recoverable_scope_ids?: string[] }> {
        const result = await this.runCli(["journal-scope"]);
        const response = JSON.parse(result.stdout);
        if (response.schema_version !== 1 || typeof response.scope_id !== "string" || !/^[a-f0-9]{64}$/.test(response.scope_id) || !response.capabilities?.includes("editor_durable_ack_v1") || (response.recoverable_scope_ids !== undefined && (!Array.isArray(response.recoverable_scope_ids) || response.recoverable_scope_ids.some((id: unknown) => typeof id !== "string" || !/^[a-f0-9]{64}$/.test(id))))) throw new Error("cli_update_required");
        return response;
    }

    public async replayDiffEvidence(request: ReplayDiffRequest): Promise<unknown> {
        const result = await this.runCli(["replay-diff"], JSON.stringify(request));
        return JSON.parse(result.stdout) as unknown;
    }

    public async journalEvidence(scopeId:string,records:{heartbeat_id:string;revision:number}[]):Promise<{heartbeat_id:string;revision:number;server_ack:string;canonical_readback:string}[]> {
        const results:{heartbeat_id:string;revision:number;server_ack:string;canonical_readback:string}[]=[];
        for(let offset=0;offset<Math.min(records.length,500);offset+=100) {
            const slice=records.slice(offset,offset+100);
            const response=await this.runCli(["journal-evidence"],JSON.stringify({schema_version:1,scope_id:scopeId,records:slice}));
            const parsed=JSON.parse(response.stdout);
            if(parsed.schema_version!==1 || parsed.scope_id!==scopeId || !Array.isArray(parsed.results) || parsed.results.length!==slice.length || parsed.results.some((r:any,i:number)=>r.heartbeat_id!==slice[i].heartbeat_id || r.revision!==slice[i].revision || !["ingress_accepted","unconfirmed"].includes(r.server_ack) || !["found","missing","conflict","superseded","unavailable"].includes(r.canonical_readback))) throw new Error("journal_evidence_invalid");
            results.push(...parsed.results);
        }
        return results;
    }

    public async journalReceipts(scopeId: string, ids: string[]): Promise<{ heartbeat_id: string; status: "accepted" | "missing"; input_hash?: string }[]> {
        const all: { heartbeat_id: string; status: "accepted" | "missing"; input_hash?: string }[] = [];
        for (let start = 0; start < ids.length; start += 100) {
            const chunk = ids.slice(start, start + 100);
            const response = JSON.parse((await this.runCli(["journal-receipts"], JSON.stringify({ schema_version: 1, scope_id: scopeId, ids: chunk }))).stdout);
            const expected = new Set(chunk);
            if (response.schema_version !== 1 || response.scope_id !== scopeId || !Array.isArray(response.results) || response.results.length !== chunk.length) throw new Error("journal_receipt_response_invalid");
            for (const item of response.results) {
                if (!expected.delete(item.heartbeat_id) || !["accepted", "missing"].includes(item.status) || (item.status === "accepted" && !/^[a-f0-9]{64}$/.test(item.input_hash ?? ""))) throw new Error("journal_receipt_response_invalid");
            }
            all.push(...response.results);
        }
        return all;
    }

    public async runtime(action: "status" | "pause" | "resume", component = "all"): Promise<{ desired: { desired: Record<string, boolean> }; capture: unknown; delivery: unknown }> {
        const args = ["runtime", action, "--json"];
        if (action !== "status") args.push("--component", component);
        return JSON.parse((await this.runCli(args)).stdout);
    }
    public async manageRuntime(action: "install" | "upgrade" | "rollback" | "uninstall", component: "capture" | "delivery"): Promise<unknown> {
        return JSON.parse((await this.runCli(["runtime", action, "--component", component])).stdout);
    }
    public async setupNativeActivity(adapter: string, uninstall = false, contract?: string): Promise<{ status: string; hook_location?: string | null; next_step?: string | null }> {
        const args = ["ai", "activity-setup", "--adapter", adapter, "--yes"];
        if (uninstall) args.push("--uninstall");
        if (contract) args.push("--contract", contract);
        return JSON.parse((await this.runCli(args)).stdout);
    }
    public async publishJournalHealth(scopeId: string, collectorId: string, health: { status: string; pending: number; deadLetter?: number; historicalIncomplete?: boolean }): Promise<void> {
        await this.runCli(["journal-health"], JSON.stringify({ schema_version: 1, scope_id: scopeId, collector_id: collectorId,
            health: { status: health.status === "ready" && health.historicalIncomplete ? "historical_incomplete" : health.status, pending: health.pending, dead_letter: health.deadLetter ?? 0, last_observed_at: new Date().toISOString() } }));
    }

    public async acceptJournalBatch(scopeId: string, payloads: ExtraHeartbeatPayload[]): Promise<{ heartbeat_id: string; status: string; error_code?: string }[]> {
        const requested = new Set(payloads.map(p => p.heartbeat_id));
        if (requested.has(undefined) || requested.size !== payloads.length) throw new Error("durable_batch_identity_invalid");
        const results: { heartbeat_id: string; status: string; error_code?: string }[] = [];
        for (let start = 0; start < payloads.length; start += 100) {
            const items = payloads.slice(start, start + 100);
            const result = await this.runCli(["heartbeat-batch"], JSON.stringify({ schema_version: 1, scope_id: scopeId, items }));
            const response = JSON.parse(result.stdout);
            const expected = new Set(items.map(p => p.heartbeat_id));
            if (response.schema_version !== 1 || response.scope_id !== scopeId || !Array.isArray(response.results) || response.results.length !== items.length) throw new Error("durable_ack_invalid");
            for (const outcome of response.results) {
                if (!expected.delete(outcome.heartbeat_id) || !["accepted", "duplicate", "recoverable_rejection", "permanent_rejection"].includes(outcome.status)) throw new Error("durable_ack_invalid");
                // The CLI serializes a missing code as null; treat it exactly like an absent field.
                if (outcome.error_code === null) delete outcome.error_code;
                if (outcome.error_code !== undefined && (typeof outcome.error_code !== "string" || !/^[a-z0-9_]{1,80}$/.test(outcome.error_code))) throw new Error("durable_ack_invalid");
            }
            results.push(...response.results);
        }
        return results;
    }

    public async sendHeartbeat(
        primaryEntity: string,
        primaryWrite: boolean,
        primaryCategory: HeartbeatCategory,
        extraHeartbeats: ExtraHeartbeatPayload[] = [],
        primaryExtra: Partial<ExtraHeartbeatPayload> = {},
    ): Promise<CliResult> {
        const args = [
            "heartbeat",
            "--entity",
            primaryEntity,
            "--category",
            primaryCategory,
        ];

        // Never `--project`: that is a hard override, and the workspace-folder name is
        // only a fallback for files the CLI cannot place in a repository or project
        // (WakaTime's `--alternate-project`).
        if (primaryExtra.alternate_project) {
            args.push("--alternate-project", primaryExtra.alternate_project);
        }

        if (primaryWrite) {
            args.push("--write");
        }

        this.pushOptionalNumber(args, "--time", primaryExtra.time);

        this.pushOptionalNumber(
            args,
            "--line-number",
            primaryExtra.line_number,
        );
        this.pushOptionalNumber(
            args,
            "--cursor-position",
            primaryExtra.cursor_position,
        );
        this.pushOptionalNumber(args, "--keystrokes", primaryExtra.keystrokes);
        this.pushOptionalNumber(
            args,
            "--chars-added",
            primaryExtra.chars_added,
        );
        this.pushOptionalNumber(
            args,
            "--chars-deleted",
            primaryExtra.chars_deleted,
        );
        this.pushOptionalNumber(
            args,
            "--active-seconds",
            primaryExtra.active_seconds,
        );
        this.pushOptionalString(args, "--heartbeat-id", primaryExtra.heartbeat_id);
        this.pushOptionalString(args, "--plugin", this.pluginId);
        if (primaryExtra.activity_segments?.length) {
            args.push("--activity-segments", JSON.stringify(primaryExtra.activity_segments));
        }
        this.pushOptionalString(args, "--actor-type", primaryExtra.actor_type);
        this.pushOptionalNumber(args, "--actor-confidence", primaryExtra.actor_confidence);
        this.pushOptionalString(args, "--ai-agent", primaryExtra.ai_agent);
        this.pushOptionalString(args, "--ai-provider", primaryExtra.ai_provider);
        this.pushOptionalString(args, "--ai-model", primaryExtra.ai_model);
        this.pushOptionalString(args, "--ai-source", primaryExtra.ai_source);
        this.pushOptionalString(args, "--ai-confidence", primaryExtra.ai_confidence);
        this.pushOptionalString(args, "--ai-event-id", primaryExtra.ai_event_id);
        this.pushOptionalNumber(args, "--ai-lines-added", primaryExtra.ai_lines_added);
        this.pushOptionalNumber(args, "--ai-lines-deleted", primaryExtra.ai_lines_deleted);
        this.pushOptionalNumber(args, "--human-lines-added", primaryExtra.human_lines_added);
        this.pushOptionalNumber(args, "--human-lines-deleted", primaryExtra.human_lines_deleted);
        this.pushOptionalNumber(
            args,
            "--unattributed-lines-added",
            primaryExtra.unattributed_lines_added,
        );
        this.pushOptionalNumber(
            args,
            "--unattributed-lines-deleted",
            primaryExtra.unattributed_lines_deleted,
        );
        this.pushOptionalString(args, "--line-metric-version", primaryExtra.line_metric_version);
        this.pushOptionalString(args, "--line-measurement-status", primaryExtra.line_measurement_status);
        this.pushOptionalString(args, "--line-measurement-reason", primaryExtra.line_measurement_reason);
        this.pushOptionalString(args, "--measurement-window-id", primaryExtra.measurement_window_id);
        if (this.clipboardCapability !== false) {
            this.pushOptionalNumber(
                args,
                "--clipboard-tracking-version",
                primaryExtra.clipboard_tracking_version,
            );
            this.pushOptionalNumber(args, "--copy-actions", primaryExtra.copy_actions);
            this.pushOptionalNumber(args, "--paste-actions", primaryExtra.paste_actions);
            this.pushOptionalNumber(args, "--copied-chars", primaryExtra.copied_chars);
            this.pushOptionalNumber(args, "--copied-lines", primaryExtra.copied_lines);
            this.pushOptionalNumber(args, "--pasted-chars", primaryExtra.pasted_chars);
            this.pushOptionalNumber(args, "--pasted-lines", primaryExtra.pasted_lines);
            this.pushOptionalNumber(
                args,
                "--paste-same-file-actions",
                primaryExtra.paste_same_file_actions,
            );
            this.pushOptionalNumber(
                args,
                "--paste-same-workspace-actions",
                primaryExtra.paste_same_workspace_actions,
            );
            this.pushOptionalNumber(
                args,
                "--paste-external-or-unknown-actions",
                primaryExtra.paste_external_or_unknown_actions,
            );
        }

        const stdinPayload =
            extraHeartbeats.length > 0
                ? JSON.stringify(extraHeartbeats, null, 2)
                : undefined;
        if (stdinPayload) {
            args.push("--extra-heartbeats");
        }

        try {
            return await this.runCli(args, stdinPayload);
        } catch (error) {
            const message = error instanceof Error ? error.message : String(error);
            const hadClipboardFlags = args.includes("--clipboard-tracking-version");
            const hadAlternateProject = args.includes("--alternate-project");
            if (
                (!hadClipboardFlags && !hadAlternateProject) ||
                !/unexpected argument|found argument|usage:/i.test(message)
            ) {
                throw error;
            }
            if (hadClipboardFlags) {
                this.clipboardCapability = false;
            }
            this.logger.warn("legacy wakaclock-cli rejected newer heartbeat flags", {
                error: message
            });
            // Drop the fallback name rather than converting it to `--project`: an older CLI
            // still detects the repository itself, and `--project` would override it.
            return this.runCli(stripLegacyArgs(args), stdinPayload);
        }
    }

    /** Send workspace metadata through the CLI; the broker token remains in the
     * CLI/runtime boundary and is never handed to the extension watcher. */
    public async sendEditorObservation(
        observation: EditorObservationPayload,
    ): Promise<EditorObservationStatus> {
        const result = await this.runCli(
            ["broker", "editor-observe", "--json"],
            JSON.stringify(observation),
        );
        const status = this.parseJson<EditorObservationStatus>(result.stdout);
        if (!status) {
            throw new Error("wakaclock-cli returned no editor observation status");
        }
        return status;
    }

    public async getEditorObservationStatus(
        observationId: string,
    ): Promise<EditorObservationStatus> {
        const result = await this.runCli([
            "broker",
            "editor-observation-status",
            "--observation-id",
            observationId,
            "--json",
        ]);
        const status = this.parseJson<EditorObservationStatus>(result.stdout);
        if (!status) {
            throw new Error("wakaclock-cli returned no editor observation status");
        }
        return status;
    }

    public async getToday(timezone?: string): Promise<StatusBarSnapshot> {
        const args = ["today"];
        if (timezone?.trim()) {
            args.push("--timezone", timezone.trim());
        }
        if (!this.todayJsonUnsupported) {
            try {
                const result = await this.runCli([...args, "--json"]);
                const parsed = this.parseJson<TodayJson>(result.stdout.trim());
                if (parsed && typeof parsed === "object" && typeof parsed.total_seconds === "number") {
                    return this.snapshotFromTodayJson(parsed);
                }
                // A CLI that accepted the flag but printed text: read that output.
                return this.parseTodayText(result.stdout, false);
            } catch (error) {
                if (!isUnsupportedArgument(error)) {
                    throw error;
                }
                this.todayJsonUnsupported = true;
                this.logger.warn("wakaclock-cli does not support today --json; using text output", {
                    error: error instanceof Error ? error.message : String(error),
                });
            }
        }

        let legacyCli = false;
        let result: CliResult;
        try {
            result = await this.runCli(args);
        } catch (error) {
            const message = error instanceof Error ? error.message : String(error);
            if (
                !timezone ||
                !/unexpected argument|found argument.*timezone|usage:/i.test(message)
            ) {
                throw error;
            }
            // Older binaries predate timezone/JSON support. Keep the status bar
            // useful while explicitly surfacing that the CLI should be upgraded.
            legacyCli = true;
            this.logger.warn("wakaclock-cli does not support --timezone; using UTC fallback", {
                error: message
            });
            result = await this.runCli(["today"]);
        }
        return this.parseTodayText(result.stdout, legacyCli);
    }

    private snapshotFromTodayJson(json: TodayJson): StatusBarSnapshot {
        const optionalNumber = (value: unknown): number | undefined =>
            typeof value === "number" && Number.isFinite(value) ? value : undefined;
        const connection = this.connectionFromJson(json.connection);
        const failure = json.delivery_failure;
        const agentHealth = json.agent_health as
            | { state?: unknown; running?: unknown; installed?: unknown }
            | null
            | undefined;
        const agentState =
            agentHealth && typeof agentHealth === "object"
                ? "state" in agentHealth
                    ? String(agentHealth.state)
                    : agentHealth.running
                      ? "running"
                      : agentHealth.installed
                        ? "installed (stopped)"
                        : "not installed"
                : undefined;
        const snapshot: StatusBarSnapshot = {
            humanReadable: json.human_readable ?? "0s",
            totalSeconds: json.total_seconds ?? 0,
            heartbeatCount: json.heartbeat_count ?? 0,
        };
        const assign = <K extends keyof StatusBarSnapshot>(key: K, value: StatusBarSnapshot[K] | undefined) => {
            if (value !== undefined) {
                snapshot[key] = value;
            }
        };
        assign("confirmedSeconds", optionalNumber(json.confirmed_seconds));
        assign("queuedSeconds", optionalNumber(json.queued_seconds));
        assign("lastHeartbeatAt", optionalNumber(json.last_heartbeat_at));
        assign("agentHealth", agentState === undefined ? undefined : { state: agentState });
        assign(
            "coveredIntervals",
            Array.isArray(json.covered_intervals) && json.covered_intervals.length > 0
                ? json.covered_intervals
                : undefined,
        );
        assign("lastIncrementSeconds", optionalNumber(json.last_increment_seconds));
        assign("lastIncrementSource", json.last_increment_source ?? undefined);
        assign("discardedSeconds", optionalNumber(json.discarded_seconds));
        assign("queuedHeartbeats", optionalNumber(json.queued_heartbeats));
        assign("deliveryDetails", json.delivery_details ?? undefined);
        assign("dataIncomplete", json.data_incomplete);
        assign("capture", json.capture ?? undefined);
        assign("deadLetter", optionalNumber(json.dead_letter));
        assign("oldestPendingAt", json.oldest_pending_at ?? undefined);
        assign(
            "delivery",
            failure?.message || failure?.message_code
                ? `${deliveryLabel(failure.category ?? failure.kind)} - ${failure.message ?? failure.message_code}`
                : undefined,
        );
        assign("connection", connection);
        return snapshot;
    }

    private connectionFromJson(value: TodayJson["connection"]): ServerConnectionSnapshot | undefined {
        if (!value || typeof value.state !== "string" || !SERVER_CONNECTION_STATES.has(value.state)) {
            return undefined;
        }
        return {
            state: value.state as ServerConnectionState,
            ...(value.reachable === undefined ? {} : { reachable: value.reachable }),
            ...(value.authenticated === undefined ? {} : { authenticated: value.authenticated }),
            ...(value.http_status === undefined ? {} : { httpStatus: value.http_status }),
            ...(value.last_error_kind === undefined ? {} : { lastErrorKind: value.last_error_kind }),
            ...(value.last_error_at === undefined ? {} : { lastErrorAt: value.last_error_at }),
        };
    }

    private parseTodayText(stdout: string, legacyCli: boolean): StatusBarSnapshot {
        const lines = this.parseKeyValueLines(stdout);
        const queuedSeconds = lines["Queued seconds"];
        const confirmedSeconds = lines["Confirmed seconds"];
        const lastHeartbeatAt = lines["Last heartbeat at"];
        const agentState = lines.Agent;
        const coveredIntervals = this.parseJson<ActivitySegment[]>(lines["Covered intervals"]);
        const connectionState = lines.Connection;
        return {
            humanReadable: lines.Today ?? "0s",
            totalSeconds: Number(lines["Total seconds"] ?? "0"),
            heartbeatCount: Number(lines.Heartbeats ?? "0"),
            ...(confirmedSeconds === undefined
                ? {}
                : { confirmedSeconds: Number(confirmedSeconds) }),
            ...(queuedSeconds === undefined
                ? {}
                : { queuedSeconds: Number(queuedSeconds) }),
            ...(lastHeartbeatAt === undefined
                ? {}
                : { lastHeartbeatAt: Number(lastHeartbeatAt) }),
            ...(agentState === undefined
                ? {}
                : { agentHealth: { state: agentState } }),
            ...(coveredIntervals === undefined ? {} : { coveredIntervals }),
            ...(lines["Last increment seconds"] === undefined
                ? {}
                : { lastIncrementSeconds: Number(lines["Last increment seconds"]) }),
            ...(lines["Last increment source"] === undefined
                ? {}
                : { lastIncrementSource: lines["Last increment source"] }),
            ...(lines["Discarded seconds"] === undefined
                ? {}
                : { discardedSeconds: Number(lines["Discarded seconds"]) }),
            // Queue *depth*, which `Queued seconds` cannot stand in for: that figure is
            // scoped to today, so a backlog the server refused yesterday reports zero and
            // the status bar looked perfectly healthy while nothing was being recorded.
            ...(lines["Queued heartbeats"] === undefined
                ? {}
                : { queuedHeartbeats: Number.parseInt(lines["Queued heartbeats"], 10) }),
            ...(lines.Delivery === undefined ? {} : { delivery: lines.Delivery }),
            ...(connectionState !== undefined && SERVER_CONNECTION_STATES.has(connectionState)
                ? { connection: { state: connectionState as ServerConnectionState } }
                : {}),
            ...(legacyCli ? { legacyCli: true } : {}),
        };
    }

    // Mirrors the key into ~/.wakaclock/config.toml on disk, in addition to VS Code's
    // own SecretStorage. Needed because AI agent hooks (extensions/ai-agents/) are
    // invoked by Claude Code/Codex/Gemini CLI directly, outside this extension's
    // process tree, so they can never inherit the WAKACLOCK_API_KEY env var this
    // extension passes to its own spawned CLI calls (see runCli below) — config.toml
    // is the only channel those hooks can read a key from.
    public async setApiKey(key: string): Promise<void> {
        // Compatibility for callers that construct this service without the
        // ManagedCliManager (older integrations/tests). The published Extension
        // always supplies the manager and therefore uses the stdin path below.
        if (!this.managedCli) {
            await this.runCli(["config", "set-key", key]);
            return;
        }
        await this.persistApiKey(key);
    }

    /** Persist credentials only after the user has explicitly enabled an AI agent. */
    public async persistApiKey(key: string): Promise<void> {
        await this.runCli(
            ["config", "set-key", "--stdin", "--json"],
            `${key.trim()}\n`,
        );
        const serverUrl = this.getConfig().serverUrl?.trim();
        if (serverUrl) {
            await this.runCli(["config", "set-server-url", serverUrl, "--json"]);
        }
    }

    /** Verify a candidate through the managed CLI without writing it to config.toml. */
    public async verifyApiKey(key?: string): Promise<VerifyResult> {
        try {
            const result = await this.runCli(
                ["verify", "--json"],
                undefined,
                key,
            );
            const parsed = this.parseJson<VerifyResult>(result.stdout.trim());
            if (
                parsed?.status &&
                new Set([
                    "verified",
                    "invalid_key",
                    "subscription_required",
                    "unreachable",
                    "server_error",
                    "incompatible",
                ]).has(parsed.status)
            ) {
                return parsed;
            }
            return {
                status: "incompatible",
                error: "wakaclock-cli returned an invalid verify response",
            };
        } catch (error) {
            return {
                status: "incompatible",
                error: error instanceof Error ? error.message : String(error),
            };
        }
    }

    /**
     * Mirror a key into config.toml and then confirm the server actually accepts it.
     *
     * Saving a key used to succeed silently whether or not it worked: a wrong or
     * revoked key produced no error anywhere, heartbeats just stopped being stored
     * (the CLI queues failed sends and exits 0), and the only symptom was an empty
     * dashboard hours later. Regenerating a key on the dashboard invalidates the
     * previous one, so this is easy to hit by accident. Verifying once, at the moment
     * the user pastes the key, turns that silent failure into an immediate answer.
     */
    public async syncAndVerifyApiKey(key: string): Promise<ApiKeySyncResult> {
        // Keep the pre-managed-CLI contract for external embedders. A packaged
        // AtoAxis activation always takes the secure candidate-verification branch.
        if (!this.managedCli) {
            const legacy: ApiKeySyncResult = { mirroredToCliConfig: true, verified: false };
            try {
                await this.setApiKey(key);
            } catch (error) {
                legacy.mirroredToCliConfig = false;
                legacy.mirrorError = error instanceof Error ? error.message : String(error);
            }
            try {
                const today = await this.getToday();
                // `today --json` reports a rejected key as a typed state with exit 0;
                // only text mode signals it by failing.
                if (today.connection?.state === "auth_rejected") {
                    legacy.verifyError = "API key was rejected by the server.";
                } else {
                    legacy.verified = true;
                }
            } catch (error) {
                legacy.verifyError = error instanceof Error ? error.message : String(error);
            }
            return legacy;
        }
        const verification = await this.verifyApiKey(key);
        const verified = verification.status === "verified";
        const pending =
            verification.status === "unreachable" || verification.status === "server_error";
        return {
            // The key deliberately remains in SecretStorage until an AI integration
            // is consented to. Ordinary editor heartbeats inherit it through env.
            mirroredToCliConfig: false,
            verified,
            status: verification.status,
            pending,
            serverUrl: verification.server_url ?? this.getConfig().serverUrl,
            ...(verification.error ? { verifyError: verification.error } : {}),
        };
    }

    public async clearApiKey(): Promise<void> {
        await this.runCli(["config", "clear-key"]);
    }

    public async getStatus(): Promise<StatusSnapshot> {
        const result = await this.runCli(["status"]);
        const lines = this.parseKeyValueLines(result.stdout);
        const capabilities = (lines.Capabilities ?? "")
            .split(",")
            .map((value) => value.trim())
            .filter(Boolean);
        this.clipboardCapability = capabilities.includes("clipboard_metrics_v1");
        return {
            configPath: lines["Config path"],
            serverUrl: lines["Server URL"],
            userId: lines["User ID"],
            queuedHeartbeats: this.parseNumber(lines["Queued heartbeats"]),
            flushedNow: this.parseNumber(lines["Flushed now"]),
            capabilities,
        };
    }

    /**
     * Best-effort presence liveness ping (see `PresenceHeartbeat` in wakaclock-cli).
     * Callers must never let this affect the heartbeat pipeline: presence is a social
     * feature, time tracking is not, so every failure is swallowed here rather than
     * thrown.
     */
    public async sendPresenceHeartbeat(): Promise<void> {
        try {
            await this.runCli(["presence-heartbeat"]);
        } catch (error) {
            this.logger.debug("presence heartbeat ping failed", {
                error: error instanceof Error ? error.message : String(error),
            });
        }
    }

    /** Legacy compatibility call; the CLI now uses it only to remove old service state. */
    public async installAgent(): Promise<CliResult> {
        return this.runCli(["broker", "install", "--json"]);
    }

    /** Run a bounded transcript reconciliation pass and exit. */
    public async syncAiActivity(agent?: string, expectedKey?: string): Promise<CliResult> {
        if (!agent) {
            const url = this.getConfig().serverUrl;
            return this.scheduler.schedule(async () => {
                const current = await this.getApiKey();
                if (!current || current !== expectedKey || this.getConfig().serverUrl !== url) {
                    throw new Error("Editor identity changed before capture");
                }
                return this.executeCli(["on-demand", "editor"], undefined, current);
            });
        }
        const args = ["sync", "--automatic", "--json"];
        if (agent) {
            args.splice(2, 0, "--agent", agent);
        }
        return this.runCli(args);
    }

    public async getBrokerStatus(): Promise<BrokerStatusSnapshot> {
        const result = await this.runCli(["broker", "status", "--json"]);
        const status = this.parseJson<BrokerStatusSnapshot>(result.stdout.trim());
        if (!status) {
            throw new Error("wakaclock broker status returned invalid JSON");
        }
        return status;
    }

    /** Read the same typed runtime snapshot used by `wakaclock ai doctor`. */
    public async getAiDiagnosticsSnapshot(): Promise<AiDiagnosticsSnapshot> {
        const result = await this.runCli(["ai", "doctor", "--json"]);
        const snapshot = this.parseJson<AiDiagnosticsSnapshot>(result.stdout.trim());
        if (!snapshot || snapshot.schema_version !== 2) {
            throw new Error("wakaclock ai doctor returned an unsupported diagnostics snapshot");
        }
        return snapshot;
    }

    /** The local AI tools whose logs the CLI reads (`wakaclock ai sources list`). */
    public async listAiSources(): Promise<AiSourceSummary[]> {
        try {
            const result = await this.runCli(["ai", "sources", "list", "--json"]);
            return parseAiSources(result.stdout);
        } catch (error) {
            throw isUnsupportedArgument(error) ? new AiSourcesUnsupportedError() : error;
        }
    }

    /** Turn reading one tool's local logs on or off. */
    public async setAiSourceEnabled(agent: string, enabled: boolean): Promise<void> {
        try {
            await this.runCli(["ai", "sources", enabled ? "enable" : "disable", agent, "--json"]);
        } catch (error) {
            throw isUnsupportedArgument(error) ? new AiSourcesUnsupportedError() : error;
        }
    }

    /** Retained for API compatibility with older extension callers. */
    public async startExtensionOwnedAgent(): Promise<{ dispose(): void }> {
        throw new Error("on-demand mode does not start a background collector");
    }

    private async runCli(
        args: string[],
        stdinPayload?: string,
        apiKeyOverride?: string,
    ): Promise<CliResult> {
        return this.scheduler.schedule(
            () => this.executeCli(args, stdinPayload, apiKeyOverride),
            this.coalesceKey(args, stdinPayload, apiKeyOverride),
        );
    }

    private async executeCli(
        args: string[],
        stdinPayload?: string,
        apiKeyOverride?: string,
    ): Promise<CliResult> {
        const config = this.getConfig();
        const cliPath = this.managedCli
            ? await this.managedCli.ensureReady()
            : config.cliPath || "wakaclock";
        // Passed as an env var, not a `--api-key` CLI flag: process argv is visible to
        // any other process on the machine via `ps`, an env var passed directly to the
        // child is not.
        const apiKey = apiKeyOverride ?? (await this.getApiKey());
        this.logger.debug("spawning wakaclock-cli", {
            cliPath,
            args,
            hasStdin: Boolean(stdinPayload),
            hasApiKey: Boolean(apiKey),
        });

        return new Promise<CliResult>((resolve, reject) => {
            const child = spawn(cliPath, args, {
                stdio: "pipe",
                env: {
                    ...process.env,
                    WAKACLOCK_EDITOR: this.editorId,
                    WAKACLOCK_EDITOR_ONCE: "1",
                    ...this.topologyEnvironment(),
                    WAKACLOCK_TOPOLOGY_AUTO: process.env.WAKACLOCK_TOPOLOGY_AUTO ?? "1",
                    WAKACLOCK_SERVER_URL:
                        config.serverUrl?.trim() || "https://api.atoaxis.com",
                    ...(apiKey ? { WAKACLOCK_API_KEY: apiKey } : {}),
                },
            });

            let stdout = "";
            let stderr = "";
            let settled = false;
            const finish = (callback: () => void) => {
                if (settled) {
                    return;
                }
                settled = true;
                clearTimeout(deadline);
                callback();
            };
            const deadline = setTimeout(() => {
                if (!child.killed) {
                    child.kill();
                }
                finish(() => reject(new Error(
                    `wakaclock-cli timed out after 45 seconds while running ${args[0] ?? "command"}`,
                )));
            }, 45_000);

            child.stdout.setEncoding("utf8");
            child.stderr.setEncoding("utf8");
            child.stdout.on("data", (chunk) => {
                stdout += chunk;
            });
            child.stderr.on("data", (chunk) => {
                stderr += chunk;
            });

            child.on("error", (error) => {
                finish(() => reject(
                    new Error(
                        `Failed to start wakaclock-cli at "${cliPath}". ${error.message}. The bundled AtoAxis CLI may be unavailable; check the Extension installation or use the advanced cliPath override.`,
                    ),
                ));
            });

            child.on("close", (code) => {
                const exitCode = code ?? -1;
                if (exitCode !== 0) {
                    finish(() => reject(
                        new Error(
                            `wakaclock-cli exited with code ${exitCode}. ${stderr.trim() || stdout.trim()}`,
                        ),
                    ));
                    return;
                }
                finish(() => resolve({ stdout, stderr, exitCode }));
            });

            if (stdinPayload) {
                child.stdin.write(stdinPayload);
            }
            child.stdin.end();
        });
    }

    /** Only idempotent reads and bounded automatic reconciliation may coalesce. */
    private coalesceKey(
        args: string[],
        stdinPayload?: string,
        apiKeyOverride?: string,
    ): string | undefined {
        if (stdinPayload || apiKeyOverride) return undefined;
        if (
            args[0] === "today" ||
            args[0] === "status" ||
            (args[0] === "broker" && args[1] === "status") ||
            (args[0] === "ai" && args[1] === "doctor") ||
            (args[0] === "sync" && args.includes("--automatic")) ||
            (args[0] === "editor-observation" && args[1] === "status")
        ) {
            return args.join("\u0000");
        }
        return undefined;
    }

    private topologyEnvironment(): Record<string, string> {
        const execution = process.env.WAKACLOCK_EXECUTION_SURFACE ?? this.executionSurface;
        return execution ? { WAKACLOCK_EXECUTION_SURFACE: execution } : {};
    }

    private parseKeyValueLines(stdout: string): Record<string, string> {
        return stdout
            .split(/\r?\n/)
            .map((line) => line.trim())
            .filter(Boolean)
            .reduce<Record<string, string>>((accumulator, line) => {
                const separator = line.indexOf(":");
                if (separator === -1) {
                    return accumulator;
                }
                const key = line.slice(0, separator).trim();
                const value = line.slice(separator + 1).trim();
                accumulator[key] = value;
                return accumulator;
            }, {});
    }

    private parseNumber(value?: string): number | undefined {
        if (!value) {
            return undefined;
        }
        const parsed = Number(value);
        return Number.isFinite(parsed) ? parsed : undefined;
    }

    private parseJson<T>(value?: string): T | undefined {
        if (!value?.trim()) {
            return undefined;
        }
        try {
            return JSON.parse(value) as T;
        } catch {
            this.logger.warn("wakaclock-cli returned malformed JSON field", { value });
            return undefined;
        }
    }

    private pushOptionalNumber(
        args: string[],
        flag: string,
        value?: number,
    ): void {
        if (value === undefined) {
            return;
        }
        args.push(flag, String(value));
    }

    private pushOptionalString(
        args: string[],
        flag: string,
        value?: string,
    ): void {
        const trimmed = value?.trim();
        if (!trimmed) {
            return;
        }
        args.push(flag, trimmed);
    }
}

const CLIPBOARD_FLAGS = new Set([
    "--clipboard-tracking-version",
    "--copy-actions",
    "--paste-actions",
    "--copied-chars",
    "--copied-lines",
    "--pasted-chars",
    "--pasted-lines",
    "--paste-same-file-actions",
    "--paste-same-workspace-actions",
    "--paste-external-or-unknown-actions",
]);

function stripLegacyArgs(args: string[]): string[] {
    const stripped: string[] = [];
    for (let index = 0; index < args.length; index += 1) {
        if (CLIPBOARD_FLAGS.has(args[index]) || args[index] === "--alternate-project") {
            index += 1;
            continue;
        }
        stripped.push(args[index]);
    }
    return stripped;
}
