/**
 * Offline-reliability Phase 00 — status-bar regression harness.
 *
 * Kept separate from statusBar.test.ts because that file's `vscode` mock has no
 * `showWarningMessage`: a refused-delivery snapshot would throw inside `refresh()`
 * and fall into the catch path, which hides exactly the mapping these tests pin.
 *
 * Every contract here started as an ignored/failing baseline test in Phase 00 and
 * is enforced since Phase 05. Never weaken an assertion to make one pass.
 */
import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { WakaclockCliService } from "../src/cli";
import { Logger } from "../src/logging";
import { StatusBarController } from "../src/statusBar";
import type { StatusBarSnapshot, WakaclockConfigSnapshot } from "../src/types";

const item = {
  text: "",
  tooltip: "",
  command: "",
  name: "",
  backgroundColor: undefined as unknown,
  show: vi.fn(),
  hide: vi.fn(),
  dispose: vi.fn(),
};

const showWarningMessage = vi.fn().mockResolvedValue(undefined);
const showInformationMessage = vi.fn().mockResolvedValue(undefined);
const showErrorMessage = vi.fn().mockResolvedValue(undefined);
const spawnMock = vi.fn();

vi.mock("vscode", () => ({
  StatusBarAlignment: { Left: 1 },
  ThemeColor: class {
    public constructor(public readonly id: string) {}
  },
  window: {
    createStatusBarItem: () => item,
    showWarningMessage: (...args: unknown[]) => showWarningMessage(...args),
    showInformationMessage: (...args: unknown[]) => showInformationMessage(...args),
    showErrorMessage: (...args: unknown[]) => showErrorMessage(...args),
  },
  commands: { executeCommand: vi.fn() },
}));

vi.mock("node:child_process", () => ({
  spawn: (...args: unknown[]) => spawnMock(...args),
}));

function createConfig(): WakaclockConfigSnapshot {
  return {
    cliPath: "wakaclock-cli",
    flushIntervalMs: 30_000,
    heartbeatRateLimitMs: 120_000,
    sameFileHeartbeatMs: 120_000,
    idleMs: 300_000,
    statusBarEnabled: true,
    debugLogging: false,
    trackDebugSessions: true,
    trackBuildTasks: true,
    trackClipboardActions: true,
  };
}

const logger = new Logger(() => false);

/** A deferred promise so a test controls exactly when a "request" completes. */
function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

async function flushMicrotasks(): Promise<void> {
  for (let index = 0; index < 10; index += 1) {
    await Promise.resolve();
  }
}

function mockChild(stdout: string, exitCode = 0) {
  const child = new EventEmitter() as EventEmitter & {
    stdin: PassThrough;
    stdout: PassThrough;
    stderr: PassThrough;
  };
  child.stdin = new PassThrough();
  child.stdout = new PassThrough();
  child.stderr = new PassThrough();
  queueMicrotask(() => {
    child.stdout.write(stdout);
    child.stdout.end();
    child.stderr.end();
    child.emit("close", exitCode);
  });
  return child;
}

// What the current CLI prints for `today` while the API is unreachable and the
// local queue is empty (see `Commands::Today` in wakaclock-cli/src/main.rs).
const OFFLINE_EMPTY_TODAY_TEXT = [
  "Server error: HTTP error: error sending request for url (http://127.0.0.1:9/api/v1/status_bar/today?timezone=UTC)",
  "Today: 0s",
  "Total seconds: 0",
  "Confirmed seconds: 0",
  "Queued seconds: 0",
  "Heartbeats: 0",
  "Agent: not installed",
  "Discarded seconds: 0",
  "",
].join("\n");

// The same state through the Phase 01 structured contract (`today --json`).
const OFFLINE_EMPTY_TODAY_JSON = JSON.stringify({
  confirmed_seconds: 0,
  queued_seconds: 0,
  total_seconds: 0,
  human_readable: "0s",
  heartbeat_count: 0,
  error:
    "HTTP error: error sending request for url (http://127.0.0.1:9/api/v1/status_bar/today?timezone=UTC)",
  queued_heartbeats: 0,
  delivery_failure: null,
  connection: {
    state: "offline",
    reachable: false,
    authenticated: null,
    http_status: null,
    last_error_kind: "network",
    last_error_at: null,
  },
  queue: { depth: 0, seconds_today: 0, eligible_now: 0 },
});

/** A fake CLI that answers `today` in text or JSON depending on the flags. */
function fakeOfflineCli(): void {
  spawnMock.mockImplementation((_path: string, args: string[]) =>
    mockChild(args.includes("--json") ? OFFLINE_EMPTY_TODAY_JSON : OFFLINE_EMPTY_TODAY_TEXT),
  );
}

describe("offline status contract", () => {
  beforeEach(() => {
    item.text = "";
    item.tooltip = "";
    item.command = "";
    item.backgroundColor = undefined;
    item.show.mockReset();
    item.hide.mockReset();
    showWarningMessage.mockClear();
    showErrorMessage.mockClear();
    spawnMock.mockReset();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  // OFF-01: `Delivery: REFUSED` is printed for *any* recorded failure, including
  // a connection refused, and the status bar maps every REFUSED to subscription.
  it("network_failure_is_not_reported_as_subscription_required", async () => {
    const snapshot: StatusBarSnapshot = {
      humanReadable: "30s",
      totalSeconds: 30,
      confirmedSeconds: 0,
      queuedSeconds: 30,
      heartbeatCount: 0,
      queuedHeartbeats: 1,
      delivery:
        "REFUSED - HTTP error: error sending request for url (http://127.0.0.1:49238/api/v1/heartbeats)",
    };
    const controller = new StatusBarController(
      createConfig,
      { getToday: vi.fn().mockResolvedValue(snapshot) },
      logger,
    );

    await controller.refresh();

    expect(item.text).not.toContain("$(warning)");
    expect(item.text.startsWith("$(cloud-offline)")).toBe(true);
    expect(item.command).toBe("wakaclock.showToday");
    expect(showWarningMessage).not.toHaveBeenCalled();
  });

  // Guard: a real 402 refusal must keep the subscription warning.
  it("a_real_402_refusal_is_reported_as_subscription_required", async () => {
    const snapshot: StatusBarSnapshot = {
      humanReadable: "30s",
      totalSeconds: 30,
      queuedSeconds: 30,
      heartbeatCount: 0,
      queuedHeartbeats: 1,
      delivery:
        'REFUSED - HTTP status 402: {"error":"trial expired or subscription inactive"}',
    };
    const controller = new StatusBarController(
      createConfig,
      { getToday: vi.fn().mockResolvedValue(snapshot) },
      logger,
    );

    await controller.refresh();

    expect(item.text.startsWith("$(warning)")).toBe(true);
    expect(showWarningMessage).toHaveBeenCalledTimes(1);
  });

  // OFF-02: the CLI → parser → status bar path. The text parser drops the
  // `Server error:` line, so an unreachable server with an empty queue renders
  // exactly like a verified, idle day.
  it("offline_today_with_an_empty_queue_is_not_verified", async () => {
    fakeOfflineCli();
    const cli = new WakaclockCliService(createConfig, logger);
    const controller = new StatusBarController(createConfig, cli, logger);

    await controller.refresh();

    expect(item.text).not.toBe("$(clock) 0s");
    expect(item.text.startsWith("$(cloud-offline)")).toBe(true);
  });

  // Phase 01 — the typed `connection.state` decides the status bar.
  function controllerFor(snapshot: StatusBarSnapshot) {
    return new StatusBarController(
      createConfig,
      { getToday: vi.fn().mockResolvedValue(snapshot) },
      logger,
    );
  }

  const base: StatusBarSnapshot = { humanReadable: "0s", totalSeconds: 0, heartbeatCount: 0 };

  it("renders_cloud_offline_for_network_failure_with_empty_queue", async () => {
    await controllerFor({
      ...base,
      queuedHeartbeats: 0,
      connection: { state: "offline", reachable: false, lastErrorKind: "network" },
    }).refresh();

    expect(item.text).toBe("$(cloud-offline) AtoAxis: 0s");
    expect(String(item.tooltip)).toContain("Offline");
    expect(item.command).toBe("wakaclock.showToday");
    expect(showWarningMessage).not.toHaveBeenCalled();
    expect(showErrorMessage).not.toHaveBeenCalled();
  });

  it("renders_subscription_required_only_for_payment_402", async () => {
    await controllerFor({
      ...base,
      queuedHeartbeats: 1,
      delivery: 'REFUSED - HTTP status 402: {"error":"trial expired"}',
      connection: { state: "subscription_required", reachable: true, httpStatus: 402 },
    }).refresh();
    expect(item.text.startsWith("$(warning) AtoAxis:")).toBe(true);
    expect(showWarningMessage).toHaveBeenCalledTimes(1);

    // Every other typed state must not produce the subscription warning.
    for (const state of ["online", "offline", "retryable_server_error", "validation_rejected"] as const) {
      showWarningMessage.mockClear();
      await controllerFor({ ...base, connection: { state } }).refresh();
      expect(item.text.startsWith("$(warning)"), state).toBe(false);
      expect(showWarningMessage, state).not.toHaveBeenCalled();
    }
  });

  it("renders_key_rejected_only_for_auth_401", async () => {
    await controllerFor({
      ...base,
      connection: { state: "auth_rejected", reachable: true, authenticated: false, httpStatus: 401 },
    }).refresh();
    expect(item.text).toBe("$(warning) AtoAxis: key rejected");
    expect(item.command).toBe("wakaclock.setApiKey");
    expect(showErrorMessage).toHaveBeenCalledTimes(1);

    for (const state of ["offline", "subscription_required", "retryable_server_error"] as const) {
      showErrorMessage.mockClear();
      await controllerFor({ ...base, connection: { state } }).refresh();
      expect(item.text, state).not.toContain("key rejected");
      expect(showErrorMessage, state).not.toHaveBeenCalled();
    }
  });

  it("renders_a_retryable_server_error_as_degraded_not_invalid_key", async () => {
    await controllerFor({
      ...base,
      queuedHeartbeats: 2,
      connection: { state: "retryable_server_error", reachable: true, httpStatus: 503 },
    }).refresh();
    expect(item.text.startsWith("$(cloud-offline)")).toBe(true);
    expect(String(item.tooltip)).toContain("Service degraded");
    expect(item.command).toBe("wakaclock.showToday");
  });

  it("an_online_server_with_a_draining_backlog_is_not_offline", async () => {
    await controllerFor({
      ...base,
      queuedHeartbeats: 3,
      queuedSeconds: 90,
      connection: { state: "online", reachable: true, authenticated: true },
    }).refresh();
    // Pending is visible immediately even while connectivity is online.
    expect(item.text).toBe("$(cloud-upload) 0s · pending");
    expect(String(item.tooltip)).toContain("Held locally: 3 heartbeat(s)");
  });

  it("a_legacy_cli_refusal_without_a_402_status_is_treated_as_offline", async () => {
    // Pre-Phase-01 CLIs printed REFUSED for every recorded failure.
    await controllerFor({
      ...base,
      queuedHeartbeats: 1,
      delivery: "REFUSED - HTTP error: error sending request for url (http://127.0.0.1:40213/api/v1/heartbeats)",
    }).refresh();
    expect(item.text.startsWith("$(cloud-offline)")).toBe(true);
    expect(showWarningMessage).not.toHaveBeenCalled();
  });

  // OFF-07: every call starts another `wakaclock today` child process while the
  // previous one is still waiting on the network.
  it("status_bar_refresh_is_single_flight", async () => {
    const pending = deferred<StatusBarSnapshot>();
    const getToday = vi
      .fn()
      .mockImplementationOnce(() => pending.promise)
      .mockResolvedValue({ humanReadable: "0s", totalSeconds: 0, heartbeatCount: 0 });
    const controller = new StatusBarController(createConfig, { getToday }, logger);

    const calls = [1, 2, 3, 4, 5].map(() => controller.refresh());
    await flushMicrotasks();
    expect(getToday).toHaveBeenCalledTimes(1);

    pending.resolve({ humanReadable: "0s", totalSeconds: 0, heartbeatCount: 0 });
    await Promise.all(calls);
    await flushMicrotasks();
    // At most one coalesced rerun for everything requested while in flight.
    expect(getToday.mock.calls.length).toBeLessThanOrEqual(2);
  });

  it("activity_repaint_does_not_spawn_a_network_refresh_when_snapshot_exists", async () => {
    const getToday = vi.fn().mockResolvedValue({
      humanReadable: "1m",
      totalSeconds: 60,
      heartbeatCount: 2,
      connection: { state: "online" as const },
    });
    const controller = new StatusBarController(createConfig, { getToday }, logger);

    await controller.refresh();
    expect(getToday).toHaveBeenCalledTimes(1);

    // Local typing repaints from the snapshot already held; it must not start
    // another CLI process per keystroke burst.
    controller.setBufferedSecondsProvider(() => 30);
    controller.handleActivity();
    controller.handleActivity();
    await flushMicrotasks();

    expect(getToday).toHaveBeenCalledTimes(1);
    expect(String(item.tooltip)).toContain("Local pending: 30s");
  });

  it("late_offline_response_cannot_replace_a_newer_online_snapshot", async () => {
    const slowOffline = deferred<StatusBarSnapshot>();
    const getToday = vi
      .fn()
      .mockImplementationOnce(() => slowOffline.promise)
      .mockResolvedValue({
        humanReadable: "5m",
        totalSeconds: 300,
        heartbeatCount: 9,
        connection: { state: "online" as const, reachable: true },
      });
    const controller = new StatusBarController(createConfig, { getToday }, logger);

    const stale = controller.refresh();
    await flushMicrotasks();
    // The key or server changed while that request was still running, so its
    // answer describes an account this bar no longer shows.
    controller.invalidateScope();
    slowOffline.resolve({
      humanReadable: "0s",
      totalSeconds: 0,
      heartbeatCount: 0,
      queuedHeartbeats: 4,
      connection: { state: "offline" as const, reachable: false },
    });
    await stale;
    await flushMicrotasks();

    expect(item.text).toBe("");
    expect(item.show).not.toHaveBeenCalled();

    // The next refresh, in the current scope, is what paints.
    await controller.refresh();
    expect(item.text).toBe("$(clock) 5m 0s");
  });

  it("dispose_ignores_late_results_and_clears_timers", async () => {
    vi.useFakeTimers();
    const pending = deferred<StatusBarSnapshot>();
    const getToday = vi.fn().mockReturnValue(pending.promise);
    const controller = new StatusBarController(createConfig, { getToday }, logger);

    controller.start();
    await flushMicrotasks();
    expect(getToday).toHaveBeenCalledTimes(1);

    controller.dispose();
    await vi.advanceTimersByTimeAsync(60_000);
    pending.resolve({ humanReadable: "9m", totalSeconds: 540, heartbeatCount: 1 });
    await flushMicrotasks();

    // No further refreshes after dispose, and the late result repaints nothing.
    expect(getToday).toHaveBeenCalledTimes(1);
    expect(item.text).not.toContain("9m");
  });

  // OFF-07 with the fake clock: a hung request must not let later heartbeats stack
  // one CLI process each.
  it("status_bar_refreshes_do_not_stack_while_a_refresh_is_in_flight", async () => {
    vi.useFakeTimers();
    const pending = deferred<StatusBarSnapshot>();
    const getToday = vi.fn().mockImplementation(() => pending.promise);
    const controller = new StatusBarController(createConfig, { getToday }, logger);

    try {
      controller.start();
      for (let tick = 0; tick < 4; tick += 1) {
        controller.handleHeartbeatSent();
        await vi.advanceTimersByTimeAsync(15_000);
      }

      expect(getToday).toHaveBeenCalledTimes(1);
    } finally {
      pending.resolve({ humanReadable: "0s", totalSeconds: 0, heartbeatCount: 0 });
      controller.dispose();
    }
  });

  it("an_idle_window_starts_no_cli_process", async () => {
    vi.useFakeTimers();
    const snapshot = { humanReadable: "5m", totalSeconds: 300, heartbeatCount: 1 };
    const getToday = vi.fn().mockResolvedValue(snapshot);
    const getAiDiagnosticsSnapshot = vi.fn().mockRejectedValue(new Error("not needed here"));
    const controller = new StatusBarController(createConfig, { getToday, getAiDiagnosticsSnapshot }, logger);
    try {
      controller.start();
      await vi.advanceTimersByTimeAsync(3_600_000);
      expect(getToday).toHaveBeenCalledTimes(1);
      expect(getAiDiagnosticsSnapshot).toHaveBeenCalledTimes(1);

      // Heartbeats refresh the total; one later refresh shows the collected AI activity.
      for (let sent = 0; sent < 4; sent += 1) {
        controller.handleHeartbeatSent();
        await vi.advanceTimersByTimeAsync(30_000);
      }
      expect(getToday).toHaveBeenCalledTimes(5);
      expect(getAiDiagnosticsSnapshot).toHaveBeenCalledTimes(1);
      await vi.advanceTimersByTimeAsync(3_600_000);
      expect(getToday).toHaveBeenCalledTimes(6);
      expect(getAiDiagnosticsSnapshot).toHaveBeenCalledTimes(2);

      controller.handleFocus();
      controller.handleFocus();
      await vi.advanceTimersByTimeAsync(1_000);
      expect(getToday).toHaveBeenCalledTimes(7);
    } finally {
      controller.dispose();
    }
  });

  it("an_idle_collector_is_not_reported_as_incomplete_but_a_gap_is", async () => {
    const hourAgo = new Date(Date.now() - 3_600_000).toISOString();
    const capture = {
      status: "idle", checked_at: hourAgo, last_scan_success_at: hourAgo, pending: 0, parser_errors: 0, incomplete: false,
      pipeline: [{ adapter_id: "all", execution_surface: "unknown", stage: "parser", status: "observed", pending: 0,
        failure_count: 0, last_observed_at: hourAgo, oldest_pending_at: null, error_code: null, version: "1" }],
    };
    const snapshot: Record<string, unknown> = { humanReadable: "5m", totalSeconds: 300, heartbeatCount: 1, deliveryDetails: {}, capture };
    const getToday = vi.fn().mockImplementation(async () => snapshot);
    const controller = new StatusBarController(createConfig, { getToday }, logger);
    await controller.refresh();
    expect(showWarningMessage).not.toHaveBeenCalled();

    snapshot.capture = { ...capture, gap: { from: hourAgo, to: hourAgo, sources: 2, detected_at: hourAgo } };
    await controller.refresh();
    await controller.refresh();
    expect(showWarningMessage).toHaveBeenCalledTimes(1);
    expect(String(showWarningMessage.mock.calls[0][0])).toContain("2 session(s)");

    // The same old snapshot without the idle verdict means collection stopped.
    snapshot.capture = { ...capture, status: "stale", incomplete: true };
    await controller.refresh();
    expect(showWarningMessage).toHaveBeenCalledTimes(2);
    controller.dispose();
  });
});

describe("failed line measurements", () => {
  type Json = Record<string, unknown>;
  const stage = (name: string, over: Json = {}) => ({
    adapter_id: "all", execution_surface: "unknown", stage: name, status: "observed", pending: 0, failure_count: 0,
    last_observed_at: new Date().toISOString(), oldest_pending_at: null, error_code: null, version: "1", ...over,
  });
  /** The shape of `wakaclock today --json`; `failed` tool calls could not be measured. */
  const captureWith = (failed: number, over: Json = {}, boundaries: Json = {}, otherFault = false) => ({
    status: "fresh", checked_at: new Date().toISOString(), last_scan_success_at: new Date().toISOString(),
    pending: 0, parser_errors: 0, incomplete: failed > 0 || otherFault,
    tool_boundaries: { unavailable: failed, clock_unconfirmed: 0, ready: 0, retry_pending: 0, pending: 42, ...boundaries },
    producer_spool: { status: "observed", pending: 0 },
    broker_handoff: { status: "observed", pending: 0, retained_dead_letters: 0, owner_unconfirmed: 0, dead_lettered: 0 },
    // Unconfigured Team Context is not a pipeline stage and does not count as incomplete.
    context: { status: "unresolved", error_code: "context_configuration_missing" },
    pipeline: [stage("tool_boundaries", failed > 0 ? { status: "capture_failure", failure_count: failed } : {}), stage("parser")],
    ...over,
  });
  const today = (capture: Json, over: Json = {}): Json => ({
    humanReadable: "5m", totalSeconds: 300, heartbeatCount: 1, deliveryDetails: { eligible: 0 }, queuedHeartbeats: 0,
    deadLetter: 0, connection: { state: "online", reachable: true }, dataIncomplete: capture.incomplete, capture, ...over,
  });
  const run = (first: Json) => {
    const state = { snapshot: first };
    const getToday = vi.fn().mockImplementation(async () => ({ ...state.snapshot }));
    return { state, controller: new StatusBarController(createConfig, { getToday: getToday as never }, logger) };
  };
  const warnings = () => showWarningMessage.mock.calls.map((call) => String(call[0]));

  beforeEach(() => {
    showWarningMessage.mockClear();
    showInformationMessage.mockClear();
  });

  it.each(["fresh", "idle"])("old_failures_are_shown_in_the_tooltip_only_when_%s", async (status) => {
    const { controller } = run(today(captureWith(7, { status })));
    await controller.refresh();
    expect(item.text).toBe("$(clock) 5m 0s");
    expect(String(item.tooltip)).toContain("Line changes not measured: 7 AI tool call(s)");
    expect(String(item.tooltip)).not.toContain("Data incomplete");
    controller.handleActivity();
    expect(item.text).toBe("$(clock) 5m 0s");
    expect(String(item.tooltip)).toContain("Line changes not measured: 7 AI tool call(s)");
    expect(warnings()).toEqual([]);
  });

  it("only_an_increase_is_announced_and_only_once", async () => {
    const { state, controller } = run(today(captureWith(7)));
    await controller.refresh();
    // A status without the count keeps the known number.
    state.snapshot = today(captureWith(7, { tool_boundaries: undefined, pipeline: [stage("parser")], incomplete: false }));
    await controller.refresh();
    state.snapshot = today(captureWith(8));
    await controller.refresh();
    await controller.refresh();
    expect(warnings()).toHaveLength(1);
    expect(warnings()[0]).toContain("1 new AI tool call(s)");
    expect(warnings()[0]).toContain("8 in total");

    // Another key or server starts from its own number.
    controller.invalidateScope();
    state.snapshot = today(captureWith(20));
    await controller.refresh();
    expect(warnings()).toHaveLength(1);
  });

  it("a_normal_backlog_shows_pending_without_a_warning_or_a_recovery_message", async () => {
    const { state, controller } = run(today(captureWith(7)));
    await controller.refresh();
    state.snapshot = today(captureWith(7), {
      queuedHeartbeats: 3, dataIncomplete: true, oldestPendingAt: new Date().toISOString(),
    });
    await controller.refresh();
    expect(item.text).toBe("$(cloud-upload) 5m 0s · pending");
    state.snapshot = today(captureWith(7));
    await controller.refresh();
    expect(item.text).toBe("$(clock) 5m 0s");
    expect(warnings()).toEqual([]);
    expect(showInformationMessage).not.toHaveBeenCalled();
  });

  it("a_reported_problem_is_followed_by_one_recovery_message", async () => {
    const { state, controller } = run(today(captureWith(7, { status: "parser_failure", parser_errors: 1 }, {}, true)));
    await controller.refresh();
    expect(warnings()).toHaveLength(1);
    state.snapshot = today(captureWith(7), { queuedHeartbeats: 1, dataIncomplete: true });
    await controller.refresh();
    state.snapshot = today(captureWith(7));
    await controller.refresh();
    await controller.refresh();
    expect(warnings()).toHaveLength(1);
    expect(showInformationMessage).toHaveBeenCalledTimes(1);
  });

  const handoff = { status: "observed", pending: 0, retained_dead_letters: 0, owner_unconfirmed: 0, dead_lettered: 0 };
  it.each<[string, (failed: number) => Json]>([
    ["parser error", (n) => today(captureWith(n, { status: "parser_failure", parser_errors: 1 }, {}, true))],
    ["unread activity", (n) => today(captureWith(n, { pending: 2 }, {}, true))],
    ["stale collector", (n) => today(captureWith(n, { status: "stale" }, {}, true))],
    ["paused collector", (n) => today(captureWith(n, { status: "paused_by_user" }, {}, true))],
    ["waiting spool", (n) => today(captureWith(n, { producer_spool: { status: "observed", pending: 1 } }, {}, true))],
    ["unreadable spool", (n) => today(captureWith(n, { producer_spool: { status: "unavailable" } }, {}, true))],
    ["retained dead letter", (n) => today(captureWith(n, { broker_handoff: { ...handoff, retained_dead_letters: 1 } }, {}, true))],
    ["unknown handoff", (n) => today(captureWith(n, { broker_handoff: undefined }, {}, true))],
    ["tool call to retry", (n) => today(captureWith(n, {}, { retry_pending: 1 }, true))],
    ["failed stage", (n) => {
      const capture = captureWith(n, {}, {}, true);
      return today({ ...capture, pipeline: [...capture.pipeline, stage("inbox", { status: "dead_letter", failure_count: 1 })] });
    }],
    ["dead letter in the queue", (n) => today(captureWith(n), { deadLetter: 1, dataIncomplete: true })],
    ["old backlog", (n) => today(captureWith(n), {
      queuedHeartbeats: 2, dataIncomplete: true, oldestPendingAt: new Date(Date.now() - 3_600_000).toISOString(),
    })],
  ])("never_hides_another_fault: %s", async (_name, build) => {
    const seen: unknown[] = [];
    for (const failed of [0, 7]) {
      showWarningMessage.mockClear();
      const { controller } = run(build(failed));
      await controller.refresh();
      expect(warnings()).toHaveLength(1);
      expect(warnings()[0]).toContain("AtoAxis data is incomplete");
      expect(item.text).toContain("pending");
      seen.push([item.text, warnings()]);
    }
    expect(seen[1]).toEqual(seen[0]);
  });

  it("a_corrupt_editor_journal_is_still_reported", async () => {
    const { controller } = run(today(captureWith(7)));
    controller.setJournalHealthProvider(() => ({ status: "corrupt", pending: 0 }));
    await controller.refresh();
    expect(warnings()).toHaveLength(1);
    expect(item.text).toBe("$(cloud-upload) 5m 0s · pending");
  });

  it.each<[string, Json]>([
    ["unconfirmed clock", { tool_boundaries: { unavailable: 7, clock_unconfirmed: 1, ready: 0, retry_pending: 0 } }],
    ["unreadable records", { tool_boundaries: { status: "unavailable" } }],
    ["no details", { tool_boundaries: undefined }],
  ])("keeps_the_general_warning_when_the_cause_is_not_certain: %s", async (_name, over) => {
    const { controller } = run(today(captureWith(7, over)));
    await controller.refresh();
    expect(warnings()).toHaveLength(1);
    expect(warnings()[0]).toContain("AtoAxis data is incomplete");
    expect(String(item.tooltip)).toContain("Data incomplete");
  });
});
