import { assessPipeline, healthRank, pipelineTransitionKey, type HealthState } from "./pipelineHealth";
import * as vscode from "vscode";
import type { WakaclockCliService } from "./cli";
import { Logger } from "./logging";
import type {
  BrokerStatusSnapshot,
  ConnectionState,
  ServerConnectionState,
  StatusBarSnapshot,
  WakaclockConfigSnapshot,
} from "./types";
import type { ActivitySegment } from "./types";
import { unionSeconds } from "./activity";
import { SingleFlight } from "./singleFlight";
import { localTimezone } from "./utils";
import { codexHookReviewNotice, type AiDiagnosticsSnapshot, type CodexHookTrust } from "./aiDetectionSelfTest";

/** AI activity the CLI could not collect because no collection ran for over a day
 * (`capture-gap.json`, passed through by `wakaclock today`). */
interface CaptureGap {
  from: string;
  to: string;
  sources: number;
  detected_at: string;
}

type CaptureStatus = NonNullable<StatusBarSnapshot["capture"]>;

/** Parts of the CLI's capture status that explain `incomplete`. */
interface CaptureDetails {
  tool_boundaries?: {
    status?: string;
    unavailable?: number;
    clock_unconfirmed?: number;
    ready?: number;
    retry_pending?: number;
  };
  producer_spool?: { status?: string; pending?: number };
  broker_handoff?: {
    status?: string;
    pending?: number;
    retained_dead_letters?: number;
    owner_unconfirmed?: number;
    dead_lettered?: number;
  };
}

/** AI tool calls whose line changes could not be measured; undefined when unknown. */
function measurementFailures(capture: CaptureStatus | undefined): number | undefined {
  const boundaries = (capture as CaptureDetails | undefined)?.tool_boundaries;
  if (!boundaries || boundaries.status === "unavailable" || boundaries.clock_unconfirmed !== 0) return undefined;
  return typeof boundaries.unavailable === "number" ? boundaries.unavailable : undefined;
}

/**
 * The capture status as it would be without its failed line measurements. Those are
 * final, so they get their own message; left in, they would report every later state
 * as incomplete. Any other fault, or a field this version does not know, is kept.
 */
function withoutMeasurementFailures(capture: CaptureStatus | undefined): CaptureStatus | undefined {
  if (!capture || !measurementFailures(capture)) return capture;
  const { tool_boundaries: boundaries, producer_spool: spool, broker_handoff: handoff } = capture as CaptureDetails;
  const unfinished = boundaries?.ready !== 0 || boundaries.retry_pending !== 0;
  const pipeline = capture.pipeline?.map((stage) =>
    stage.stage === "tool_boundaries"
      ? { ...stage, failure_count: 0, status: unfinished ? "pending" : "observed" }
      : stage,
  );
  const explained =
    !unfinished &&
    ["fresh", "idle"].includes(capture.status) &&
    capture.pending === 0 &&
    capture.parser_errors === 0 &&
    !!pipeline?.length &&
    pipeline.every((stage) => stage.status === "observed" && stage.pending === 0 && stage.failure_count === 0) &&
    spool?.status === "observed" &&
    spool.pending === 0 &&
    handoff?.status === "observed" &&
    [handoff.pending, handoff.retained_dead_letters, handoff.owner_unconfirmed, handoff.dead_lettered].every(
      (count) => count === 0,
    );
  return { ...capture, pipeline, incomplete: explained ? false : capture.incomplete };
}

/** The CLI collects activity in one pass about two minutes after it happens
 * (`on_demand.rs`). One refresh after that pass shows its result. */
const AFTER_COLLECTION_MS = 150_000;
/** Returning to the window shows activity recorded elsewhere, at most this often. */
const FOCUS_REFRESH_MS = 60_000;

function formatLiveDuration(seconds: number): string {
  const total = Math.max(0, Math.floor(seconds));
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  const secs = total % 60;
  if (hours > 0) {
    return `${hours}h ${minutes}m ${secs}s`;
  }
  if (minutes > 0) {
    return `${minutes}m ${secs}s`;
  }
  return `${secs}s`;
}

/**
 * Recognise the CLI's rejected-key failure. Matched on the wording
 * `ApiClient::reject_unauthorized` produces plus the server's own 401 body, since the
 * CLI surfaces failures as an exit code and a message rather than a typed error.
 */
function isAuthFailure(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error);
  return /API key was rejected|authentication required/i.test(message);
}

/**
 * Server state for a CLI that predates `connection` in `today --json`. Only the
 * CLI's own delivery verdict and explicit HTTP status shapes are read; an old CLI
 * printed "REFUSED" for a connection failure too, so anything that is not a proven
 * 401/402 refusal is treated as offline rather than as a subscription problem.
 */
function legacyServerState(snapshot: StatusBarSnapshot): ServerConnectionState | undefined {
  const delivery = snapshot.delivery;
  if (!delivery) {
    return undefined;
  }
  if (delivery.startsWith("RETRYING")) {
    return "retryable_server_error";
  }
  if (!delivery.startsWith("REFUSED")) {
    return "offline";
  }
  if (/HTTP status 40[13]\b|API key was rejected|authentication failed/i.test(delivery)) {
    return "auth_rejected";
  }
  if (/HTTP status 402\b|trial expired|subscription inactive/i.test(delivery)) {
    return "subscription_required";
  }
  return "offline";
}

/** Map the server state to what the status bar shows. Queue depth is supporting
 *  detail: it never turns an online server into "offline" or the reverse. */
function uiStateFor(server: ServerConnectionState | undefined, queued: boolean): ConnectionState {
  switch (server) {
    case "offline":
      return queued ? "offline-queued" : "offline";
    case "auth_rejected":
      return "key-rejected";
    case "subscription_required":
      return "subscription-required";
    case "retryable_server_error":
      return "service-degraded";
    case "online":
    case "validation_rejected":
    case "unknown_error":
      return "verified";
    default:
      // Legacy CLI without a verdict: the historical queue heuristic.
      return queued ? "offline-queued" : "verified";
  }
}

function availableNumber(
  measurement?: { availability: string; value: number | null },
): number | undefined {
  return measurement?.availability === "available" && typeof measurement.value === "number"
    ? measurement.value
    : undefined;
}

function epochSecondsToIso(value?: number | null): string | undefined {
  if (typeof value !== "number" || !Number.isFinite(value)) return undefined;
  return new Date(value * 1000).toISOString();
}

function summarizeAdapterCoverage(snapshot: AiDiagnosticsSnapshot): string {
  const detected = snapshot.adapters.filter(
    (adapter) => adapter.detected.availability === "available" && adapter.detected.value === true,
  );
  // `adapters[].enabled` is the hook setup flag, not log reading, so it is not counted.
  const verified = detected.filter((adapter) => adapter.verification === "verified");
  const verification = verified.length > 0 ? ` · ${verified.length} verified` : "";
  return `${detected.length} detected${verification}`;
}

export class StatusBarController implements vscode.Disposable {
  private readonly item: vscode.StatusBarItem;
  private afterCollection?: NodeJS.Timeout;
  private lastRefreshAt = 0;
  /** The next refresh also reads AI diagnostics, the most expensive status call. */
  private diagnosticsDue = true;
  private reportedGapAt?: string;
  private authFailureReported = false;
  private deliveryFailureReported = false;
  private legacyCliReported = false;
  private healthProblemReported = false;
  /** Failed line measurements already known to this window. */
  private knownMeasurementFailures?: number;
  private deliveryHealthTransition?: string;
  private journalHealthProvider?: () => import("./heartbeatJournal").JournalHealth | undefined;
  public setJournalHealthProvider(provider: () => import("./heartbeatJournal").JournalHealth | undefined): void { this.journalHealthProvider = provider; }
  private lastSnapshot?: Awaited<ReturnType<Pick<WakaclockCliService, "getToday">["getToday"]>>;
  private lastBrokerStatus?: BrokerStatusSnapshot;
  private lastAiDiagnostics?: AiDiagnosticsSnapshot;
  private codexHookReviewReported = false;
  private getBufferedSeconds: () => number = () => 0;
  private getBufferedSegments: () => ActivitySegment[] = () => [];
  private connectionState: ConnectionState = "connecting";
  /** One refresh at a time, with at most one queued follow-up (OFF-07). */
  private readonly inFlight = new SingleFlight();

  public constructor(
    private readonly getConfig: () => WakaclockConfigSnapshot,
    private readonly cli: Pick<WakaclockCliService, "getToday"> &
      Partial<Pick<WakaclockCliService, "getBrokerStatus" | "getAiDiagnosticsSnapshot">>,
    private readonly logger: Logger,
    private readonly getApiKey?: () => Thenable<string | undefined>,
  ) {
    this.item = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Left, 100);
    this.item.command = "wakaclock.showToday";
    this.item.name = "AtoAxis";
  }

  public setBufferedSecondsProvider(provider: () => number): void {
    this.getBufferedSeconds = provider;
  }

  public setBufferedSegmentsProvider(provider: () => ActivitySegment[]): void {
    this.getBufferedSegments = provider;
  }

  public start(): void {
    this.applyVisibility();
    // No polling: totals change when activity is recorded, so this controller starts no
    // CLI process while the window is idle.
    void this.refresh();
  }

  /** The window was focused; AI tools may have worked while it was not. */
  public handleFocus(): void {
    if (Date.now() - this.lastRefreshAt >= FOCUS_REFRESH_MS) void this.refresh();
  }

  /**
   * The API key, server URL or timezone changed: results still in flight
   * describe the old scope and must not be applied.
   */
  public invalidateScope(): void {
    this.inFlight.invalidate();
    this.healthProblemReported = false;
    this.deliveryHealthTransition = undefined;
    this.knownMeasurementFailures = undefined;
  }

  public handleHeartbeatSent(): void {
    void this.refreshTotals();
    // Not restarted by later heartbeats: continuous work still gets its update.
    this.afterCollection ??= setTimeout(() => {
      this.afterCollection = undefined;
      void this.refresh();
    }, AFTER_COLLECTION_MS);
  }

  /** Repaint locally accumulated activity without making a network request. */
  public handleActivity(): void {
    if (this.lastSnapshot) {
      this.render(this.lastSnapshot);
      return;
    }
    void this.refresh();
  }

  public setConnectionState(state: ConnectionState): void {
    this.connectionState = state;
    if (state === "needs-api-key") {
      this.item.text = "$(plug) AtoAxis: Connect";
      this.item.tooltip = "Add an AtoAxis API key to start recording coding time.";
      this.item.command = "wakaclock.setApiKey";
      this.item.backgroundColor = undefined;
      this.item.show();
      return;
    }
    if (state === "connecting") {
      this.item.text = "$(sync~spin) AtoAxis: Connecting";
      this.item.tooltip = "Checking the AtoAxis server connection…";
      this.item.command = "wakaclock.setApiKey";
      this.item.show();
    }
  }

  /** Totals and AI diagnostics. */
  public async refresh(): Promise<void> {
    this.diagnosticsDue = true;
    await this.refreshTotals();
  }

  private async refreshTotals(): Promise<void> {
    await this.inFlight.run(() => this.refreshOnce());
  }

  private async refreshOnce(): Promise<void> {
    if (!this.getConfig().statusBarEnabled) {
      this.item.hide();
      return;
    }
    // Everything read after this point belongs to this scope; a key change
    // while the CLI runs makes the result stale.
    const generation = this.inFlight.current();
    this.lastRefreshAt = Date.now();

    if (this.getApiKey) {
      const key = await this.getApiKey();
      if (!key) {
        this.setConnectionState("needs-api-key");
        return;
      }
    }

    // On-demand sync status is local and remains useful while the hosted API is
    // offline. Older embedded CLI adapters may not expose it, so this is additive.
    if (this.diagnosticsDue) {
      this.diagnosticsDue = false;
      await this.refreshAiStatus();
    }

    try {
      const snapshot = await this.cli.getToday(localTimezone());
      const capture = withoutMeasurementFailures(snapshot.capture);
      if (snapshot.capture?.incomplete && !capture?.incomplete && !snapshot.queuedHeartbeats && !snapshot.deadLetter) {
        snapshot.dataIncomplete = false;
      }
      const journal = this.journalHealthProvider?.();
      if (journal && (journal.status !== "ready" || journal.pending > 0 || journal.deadLetter || journal.historicalIncomplete)) snapshot.dataIncomplete = true;
      if (!this.inFlight.isCurrent(generation)) {
        this.logger.debug("discarded a status result from a previous scope");
        return;
      }
      this.lastSnapshot = snapshot;
      // Reading today's total is a GET and keeps working while POST /heartbeats is
      // refused, so a refusal arrives on this success path. The CLI's typed
      // `connection.state` decides what it means; a network outage is never shown
      // as a subscription problem.
      const backlog = snapshot.queuedHeartbeats ?? 0;
      const queued = (snapshot.queuedSeconds ?? 0) > 0 || backlog > 0;
      const server = snapshot.connection?.state ?? legacyServerState(snapshot);
      this.connectionState = uiStateFor(server, queued);
      const subscription = this.connectionState === "subscription-required";
      const keyRejected = this.connectionState === "key-rejected";
      if (subscription && !this.deliveryFailureReported) {
        this.deliveryFailureReported = true;
        void vscode.window.showWarningMessage(
          `AtoAxis is not recording your time: ${snapshot.delivery ?? "the account needs an active subscription"}. ` +
            `${backlog} heartbeat(s) are held locally and will be sent once the server accepts them.`
        );
      }
      if (!subscription) {
        this.deliveryFailureReported = false;
      }
      const details = snapshot.deliveryDetails;
      const age = snapshot.oldestPendingAt ? (Date.now() - Date.parse(snapshot.oldestPendingAt)) / 1000 : 0;
      const captureAge = capture?.checked_at ? (Date.now() - Date.parse(capture.checked_at)) / 1000 : Infinity;
      // An on-demand collector with nothing to do reports "idle": its last clean pass
      // is judged at the time it ran, not by how long ago that was.
      const idle = capture?.status === "idle";
      let captureState: HealthState = !capture ? "unknown" : idle ? (capture.pending || capture.incomplete ? "warning" : "complete") : captureAge > 300 ? "stale" : capture.parser_errors || capture.status === "parser_failure" ? "critical" : capture.status !== "fresh" || capture.pending || capture.incomplete ? "warning" : "complete";
      const pipeline = assessPipeline(capture?.pipeline, idle ? Date.parse(capture.checked_at!) : undefined);
      if (healthRank[pipeline.state] > healthRank[captureState]) captureState = pipeline.state;
      const deliveryHealth: HealthState = !details ? "unknown" : snapshot.deadLetter || ["auth_401", "payment_402"].includes(details.backlog_error?.kind ?? "") || (backlog > 0 && age > 1800)
        ? "critical" : backlog > 0 && age > 300 ? "warning" : backlog > 0 ? "pending" : "complete";
      const journalState: HealthState = journal && (journal.status !== "ready" || journal.deadLetter || (journal.unacknowledgedIncidents ?? (journal.historicalIncomplete ? 1 : 0)) > 0) ? "critical" : journal?.pending ? "pending" : "complete";
      const health = [journalState, captureState, deliveryHealth].reduce((worst, candidate) => healthRank[candidate] > healthRank[worst] ? candidate : worst);
      const transition = `${health}:${details?.backlog_error?.kind ?? ""}:${pipelineTransitionKey(capture?.pipeline)}`;
      if (this.deliveryHealthTransition !== transition) {
        this.deliveryHealthTransition = transition;
        if (health === "warning" || health === "critical" || health === "stale" || health === "unavailable") {
          this.healthProblemReported = true;
          void vscode.window.showWarningMessage(`AtoAxis data is incomplete: ${backlog} pending heartbeat(s), ${snapshot.deadLetter ?? 0} recoverable dead letter(s). Capture: ${capture?.status ?? "unknown"}. Check capture and delivery status.`);
        } else if (health === "complete" && this.healthProblemReported) {
          this.healthProblemReported = false;
          void vscode.window.showInformationMessage("AtoAxis capture and delivery recovered.");
        }
      }
      this.reportNewMeasurementFailures(measurementFailures(snapshot.capture));
      this.reportGapOnce((capture as { gap?: CaptureGap } | undefined)?.gap);
      this.render(snapshot);
      if (snapshot.capture?.pipeline) this.item.tooltip = `${this.item.tooltip ?? ""}\n${snapshot.capture.pipeline.map(stage => `${stage.adapter_id}/${stage.execution_surface} ${stage.stage}: ${stage.status}; pending ${stage.pending ?? "unknown"}${stage.error_code ? ` (${stage.error_code})` : ""}`).join("\n")}`;
      if (journal) this.item.tooltip = `${this.item.tooltip ?? ""}\nEditor journal: ${journal.status}; history ${journal.historicalIncomplete ? "incomplete" : "unconfirmed"}; pending ${journal.pending}; dead letter ${journal.deadLetter ?? 0}${journal.errorCode ? ` (${journal.errorCode})` : ""}`;
      if (snapshot.legacyCli && !this.legacyCliReported) {
        this.legacyCliReported = true;
        void vscode.window.showWarningMessage(
          "wakaclock-cli is too old for timezone-aware status totals. Upgrade the CLI to the current workspace version."
        );
      }
      this.item.backgroundColor =
        subscription || keyRejected
          ? new vscode.ThemeColor("statusBarItem.warningBackground")
          : undefined;
      this.item.command = keyRejected ? "wakaclock.setApiKey" : "wakaclock.showToday";
      if (keyRejected) {
        this.reportAuthFailureOnce();
      } else {
        this.authFailureReported = false;
      }
      this.item.show();
    } catch (error) {
      if (!this.inFlight.isCurrent(generation)) {
        this.logger.debug("discarded a status failure from a previous scope");
        return;
      }
      this.logger.warn("failed to refresh status bar", error);

      // A rejected key and an unreachable server both surfaced as the same neutral
      // "AtoAxis" label, so a key revoked or regenerated after setup looked like a
      // transient blip while every heartbeat silently went unrecorded. This refresh
      // already makes an authenticated request, so it is the one place
      // that notices — it just has to say what it found.
      if (isAuthFailure(error)) {
        this.item.text = "$(warning) AtoAxis: key rejected";
        this.item.tooltip =
          "The server rejected this API key, so coding time is not being recorded.\nRun \"AtoAxis: Set API Key\" with a fresh key from Settings → API key.";
        this.item.backgroundColor = new vscode.ThemeColor("statusBarItem.warningBackground");
        this.item.command = "wakaclock.setApiKey";
        this.connectionState = "key-rejected";
        this.item.show();
        this.reportAuthFailureOnce();
        return;
      }

      const message = error instanceof Error ? error.message : String(error);
      const cliUnavailable = /bundled.*cli|cli.*unavailable|unsupported.*platform/i.test(message);
      this.connectionState = cliUnavailable ? "cli-unavailable" : "offline";
      this.item.text = cliUnavailable ? "$(error) AtoAxis: CLI unavailable" : "$(clock) AtoAxis";
      this.item.tooltip = cliUnavailable
        ? `${message}\nReinstall the platform-specific AtoAxis Extension or use the advanced cliPath override.`
        : "Unable to read today's total from the AtoAxis server; activity remains queued locally.";
      this.item.backgroundColor = undefined;
      this.item.command = "wakaclock.showToday";
      this.item.show();
    }
  }

  private render(snapshot: Awaited<ReturnType<Pick<WakaclockCliService, "getToday">["getToday"]>>): void {
    // Keep the number shown in the status bar on the same contract as the
    // `Show Today` command and the dashboard: `snapshot.totalSeconds` is the
    // CLI's authoritative total for this timezone/day. Local editor activity
    // has not been accepted by the CLI yet, so it belongs in the tooltip as a
    // pending amount rather than silently changing the meaning of "Today".
    const bufferedSeconds = Math.max(
      this.getBufferedSeconds(),
      unionSeconds(this.getBufferedSegments()),
      snapshot.bufferedSeconds ?? 0
    );
    const queued = snapshot.queuedSeconds ?? 0;
    const confirmed = snapshot.confirmedSeconds ?? Math.max(0, snapshot.totalSeconds - queued);
    const totalSeconds = Math.max(0, snapshot.totalSeconds ?? 0);
    const humanReadable = formatLiveDuration(totalSeconds);
    const agentState =
      snapshot.agentHealth &&
      typeof snapshot.agentHealth === "object" &&
      "state" in snapshot.agentHealth
        ? String((snapshot.agentHealth as { state?: unknown }).state)
        : undefined;
    const brokerState = this.lastAiDiagnostics
      ? `on-demand · pending ${availableNumber(this.lastAiDiagnostics.broker.pending) ?? "unknown"} · retry ${availableNumber(this.lastAiDiagnostics.broker.retry) ?? "unknown"} · dead-letter ${availableNumber(this.lastAiDiagnostics.broker.dead_letter) ?? "unknown"}`
      : this.lastBrokerStatus
        ? `on-demand · pending ${this.lastBrokerStatus.inbox?.pending ?? 0} · retry ${this.lastBrokerStatus.inbox?.retry ?? 0} · dead-letter ${this.lastBrokerStatus.inbox?.dead_letter ?? 0}`
        : undefined;
    const lastSyncAt =
      this.lastAiDiagnostics?.broker.last_delivery_at ??
      epochSecondsToIso(
        this.lastBrokerStatus?.last_delivery_at ??
          this.lastBrokerStatus?.last_processed_at ??
          this.lastBrokerStatus?.last_received_at,
      );
    const adapterCoverage = this.lastAiDiagnostics
      ? summarizeAdapterCoverage(this.lastAiDiagnostics)
      : undefined;
    const codexReview = codexHookReviewNotice(this.lastAiDiagnostics?.codex_hook_trust);
    const brokerError = this.lastBrokerStatus?.inbox?.last_error_message;
    const unmeasured = measurementFailures(snapshot.capture);
    if (this.connectionState === "needs-api-key") {
      this.item.text = "$(plug) AtoAxis: Connect";
      this.item.command = "wakaclock.setApiKey";
    } else if (this.connectionState === "key-rejected") {
      this.item.text = "$(warning) AtoAxis: key rejected";
      this.item.command = "wakaclock.setApiKey";
    } else if (this.connectionState === "subscription-required") {
      this.item.text = `$(warning) AtoAxis: ${humanReadable}`;
      this.item.command = "wakaclock.setApiKey";
    } else if (
      this.connectionState === "offline" ||
      this.connectionState === "offline-queued" ||
      this.connectionState === "service-degraded"
    ) {
      this.item.text = `$(cloud-offline) AtoAxis: ${humanReadable}`;
    } else {
      this.item.text = snapshot.dataIncomplete || snapshot.queuedHeartbeats
        ? `$(cloud-upload) ${humanReadable} · pending`
        : `$(clock) ${humanReadable}`;
    }
    const stateLine =
      this.connectionState === "offline" || this.connectionState === "offline-queued"
        ? "Offline: the AtoAxis server is unreachable; activity stays queued locally.\n"
        : this.connectionState === "service-degraded"
          ? "Service degraded: the AtoAxis server asked to retry later; activity stays queued locally.\n"
          : this.connectionState === "key-rejected"
            ? "The server rejected this API key, so coding time is not being recorded.\nRun \"AtoAxis: Set API Key\" with a fresh key from Settings → API key.\n"
            : this.connectionState === "subscription-required"
              ? "Your API key is valid, but this account needs an active AtoAxis subscription.\n"
              : "";
    this.item.tooltip =
      stateLine +
      `Today: ${humanReadable}\nHeartbeats: ${snapshot.heartbeatCount}` +
      `\nConfirmed: ${formatLiveDuration(confirmed)}` +
      `\nOffline queued: ${formatLiveDuration(queued)}` +
      `\nLocal pending: ${formatLiveDuration(bufferedSeconds)}` +
      (snapshot.lastIncrementSeconds === undefined
        ? ""
        : `\nLast increment: ${formatLiveDuration(snapshot.lastIncrementSeconds)}${snapshot.lastIncrementSource ? ` (${snapshot.lastIncrementSource})` : ""}`) +
      (snapshot.discardedSeconds && snapshot.discardedSeconds > 0
        ? `\nDiscarded overlap/idle: ${formatLiveDuration(snapshot.discardedSeconds)}`
        : "") +
      (snapshot.queuedHeartbeats
        ? `\nHeld locally: ${snapshot.queuedHeartbeats} heartbeat(s)`
        : "") +
      (snapshot.dataIncomplete ? "\nData incomplete: check capture and delivery." : "") +
      (unmeasured ? `\nLine changes not measured: ${unmeasured} AI tool call(s); their line counts may be missing.` : "") +
      (snapshot.capture ? `\nCapture: ${snapshot.capture.status} · pending ${snapshot.capture.pending ?? "unknown"} · parser failures ${snapshot.capture.parser_errors ?? "unknown"}\nLast successful scan: ${snapshot.capture.last_scan_success_at ?? "unknown"}` : "\nCapture details unavailable.") +
      (snapshot.deliveryDetails ? `\nQueue ready: ${snapshot.deliveryDetails.eligible} · leased: ${snapshot.deliveryDetails.leased}\nNext retry: ${snapshot.deliveryDetails.next_retry_at ?? "—"}\nOldest event: ${snapshot.deliveryDetails.oldest_event_at ?? "—"}\nAccepted deliveries: ${snapshot.deliveryDetails.accepted_total}` : "\nDelivery details not available.") +
      (snapshot.delivery ? `\nDelivery: ${snapshot.delivery}` : "") +
      (agentState ? `\nAgent: ${agentState}` : "") +
      (brokerState ? `\nAI sync: ${brokerState}` : "") +
      (brokerState ? `\nAI last sync: ${lastSyncAt ?? "never"}` : "") +
      (adapterCoverage ? `\nAI tools: ${adapterCoverage}` : "") +
      (codexReview ? `\n${codexReview}` : "") +
      (brokerError ? `\nAI sync last error: ${brokerError}` : "");
  }

  /** The first reading is what this window starts from; only a later increase is news. */
  private reportNewMeasurementFailures(total: number | undefined): void {
    if (total === undefined) return;
    const known = this.knownMeasurementFailures;
    this.knownMeasurementFailures = total;
    if (known === undefined || total <= known) return;
    void vscode.window.showWarningMessage(
      `AtoAxis could not measure the line changes of ${total - known} new AI tool call(s), so their line counts may be missing (${total} in total).`
    );
  }

  /** Sessions that ran while nothing collected for over a day lose their older part. */
  private reportGapOnce(gap: CaptureGap | undefined): void {
    if (!gap || this.reportedGapAt === gap.detected_at) return;
    this.reportedGapAt = gap.detected_at;
    const day = (at: string) => new Date(at).toLocaleString();
    void vscode.window.showWarningMessage(
      `AtoAxis did not collect AI activity from ${gap.sources} session(s) between ${day(gap.from)} and ${day(gap.to)}, because nothing ran for over a day. ` +
        "Recover a day with: wakaclock capture run --date YYYY-MM-DD"
    );
  }

  /** Warn when Codex starts waiting for a review; an unknown answer changes nothing. */
  private reportCodexHookReviewOnce(trust: CodexHookTrust | undefined): void {
    if (!trust || trust.state === "unknown") return;
    const notice = codexHookReviewNotice(trust);
    if (notice && !this.codexHookReviewReported) {
      void vscode.window.showWarningMessage(`AtoAxis: ${notice}`);
    }
    this.codexHookReviewReported = notice !== undefined;
  }

  private async refreshAiStatus(): Promise<void> {
    if (this.cli.getAiDiagnosticsSnapshot) {
      try {
        this.lastAiDiagnostics = await this.cli.getAiDiagnosticsSnapshot();
        this.lastBrokerStatus = undefined;
        this.reportCodexHookReviewOnce(this.lastAiDiagnostics.codex_hook_trust);
        return;
      } catch (error) {
        this.lastAiDiagnostics = undefined;
        this.logger.debug("failed to read AI diagnostics status", {
          error: error instanceof Error ? error.message : String(error),
        });
      }
    }
    if (!this.cli.getBrokerStatus) return;
    try {
      this.lastBrokerStatus = await this.cli.getBrokerStatus();
    } catch (error) {
      this.logger.debug("failed to read local broker status", {
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }

  /**
   * Notify on the transition into the failed state only. The refresh runs after
   * every heartbeat, and a popup per refresh would train the user to dismiss it on sight.
   */
  private reportAuthFailureOnce(): void {
    if (this.authFailureReported) {
      return;
    }
    this.authFailureReported = true;

    void vscode.window
      .showErrorMessage(
        "AtoAxis is not recording coding time: the server rejected your API key. Regenerating a key on the dashboard invalidates the previous one.",
        "Set API Key"
      )
      .then((choice) => {
        if (choice === "Set API Key") {
          void vscode.commands.executeCommand("wakaclock.setApiKey");
        }
      });
  }

  public applyVisibility(): void {
    if (this.getConfig().statusBarEnabled) {
      this.item.show();
      return;
    }
    this.item.hide();
  }

  public dispose(): void {
    clearTimeout(this.afterCollection);
    this.afterCollection = undefined;
    // Anything still running resolves into a disposed controller; its result is
    // dropped rather than repainting an item that is going away.
    this.inFlight.dispose();
    this.item.dispose();
  }
}
