// planai2.md Phase 7 (p7.2) — the "AtoAxis: Test AI Detection" diagnostic.
//
// A pure, dependency-injected self-test that composes on-demand CLI status
// and the AI-adapter status into a single pass/degraded/failing report. The
// VS Code command is a thin wrapper around `runAiDetectionSelfTest`; the logic
// lives here so it can be tested without the extension host.

import type { AiAgentStatus } from './agentSetup';
import type { AiSourceSummary } from './aiSources';
import type { BrokerStatusSnapshot } from './types';

/** The typed v2 snapshot emitted by the CLI collector. Values are nullable by
 * design; the self-test must not turn an unavailable probe into a stopped/zero
 * result. */
export interface AiDiagnosticsSnapshot {
  schema_version: 2;
  runtime_health: 'unavailable' | 'idle' | 'healthy' | 'degraded' | 'disabled';
  broker: {
    availability: 'unavailable' | 'available' | 'disabled';
    running: { availability: string; value: boolean | null };
    pending: { availability: string; value: number | null };
    retry: { availability: string; value: number | null };
    dead_letter: { availability: string; value: number | null };
    last_delivery_at?: string | null;
    last_error_code?: string | null;
  };
  adapters: Array<{
    agent: string;
    availability: 'unavailable' | 'available' | 'disabled';
    detected: { availability: string; value: boolean | null };
    enabled: { availability: string; value: boolean | null };
    runtime_health: string;
    verification?: string;
    last_evidence_at?: string | null;
    diagnostic_code?: string | null;
  }>;
  /** Whether Codex will run the AtoAxis hooks. Absent from older CLIs. */
  codex_hook_trust?: CodexHookTrust;
}

export interface CodexHookTrust {
  state: 'trusted' | 'review_required' | 'disabled' | 'not_installed' | 'unknown';
  hooks: string[];
  reason?: string | null;
  suggested_action?: string | null;
}

/** What the user has to do, or undefined when Codex is not waiting for a review. */
export function codexHookReviewNotice(trust: CodexHookTrust | undefined): string | undefined {
  if (trust?.state !== 'review_required') return undefined;
  return `Codex is not running the AtoAxis hooks (${trust.hooks.join(', ')}). ${
    trust.suggested_action ?? 'Open Codex, run /hooks, then review and trust the AtoAxis hooks.'
  }`;
}

export type SelfTestSeverity = 'ok' | 'warn' | 'fail';

export interface SelfTestCheck {
  id: string;
  label: string;
  severity: SelfTestSeverity;
  detail?: string;
}

export type SelfTestVerdict = 'ok' | 'degraded' | 'failing';

export interface AiDetectionReport {
  verdict: SelfTestVerdict;
  checks: SelfTestCheck[];
}

export interface AiDetectionSelfTestDeps {
  getBrokerStatus(): Promise<BrokerStatusSnapshot>;
  getAiAgentStatuses(): Promise<AiAgentStatus[]>;
  /** Optional CLI v2 collector. Older extension test fixtures can use the two
   * legacy probes above until they opt into the typed snapshot. */
  getDiagnosticsSnapshot?: () => Promise<AiDiagnosticsSnapshot>;
  /** Log reading per tool. Absent or failing on CLIs without `ai sources`. */
  listAiSources?: () => Promise<AiSourceSummary[]>;
  /** Wall clock in epoch ms; injectable for tests. Defaults to `Date.now`. */
  now?: () => number;
}

/** Evidence older than this (or never received) is a soft warning, not a failure. */
export const STALE_EVIDENCE_MS = 24 * 60 * 60 * 1000;

function rollUp(checks: SelfTestCheck[]): SelfTestVerdict {
  if (checks.some((c) => c.severity === 'fail')) {
    return 'failing';
  }
  if (checks.some((c) => c.severity === 'warn')) {
    return 'degraded';
  }
  return 'ok';
}

export async function runAiDetectionSelfTest(
  deps: AiDetectionSelfTestDeps
): Promise<AiDetectionReport> {
  const now = deps.now ?? (() => Date.now());
  const checks: SelfTestCheck[] = [];

  let sources: AiSourceSummary[] | undefined;
  try {
    sources = await deps.listAiSources?.();
  } catch {
    // An older CLI: only hooks can be judged.
  }
  const logsOn = new Set(
    (sources ?? []).filter((s) => s.enabled && s.sources > 0).map((s) => s.agent),
  );

  if (deps.getDiagnosticsSnapshot) {
    try {
      const snapshot = await deps.getDiagnosticsSnapshot();
      // The collector reports `disabled` until hooks are set up; logs do not need them.
      const logsOnly = snapshot.runtime_health === 'disabled' && logsOn.size > 0;
      const runtimeHealth = snapshot.runtime_health;
      checks.push({
        id: 'diagnostics-runtime',
        label: 'AI diagnostics collector runtime',
        severity:
          runtimeHealth === 'healthy' || runtimeHealth === 'idle' || logsOnly
            ? 'ok'
            : runtimeHealth === 'disabled'
              ? 'warn'
              : runtimeHealth === 'degraded'
                ? 'warn'
                : 'fail',
        detail: logsOnly ? 'hook observer is off; log reading does not need it' : runtimeHealth,
      });
      const brokerRunning = snapshot.broker.running;
      checks.push({
        id: 'on-demand-sync',
        label: 'On-demand AI sync available',
        severity:
          brokerRunning.availability !== 'available'
            ? 'warn'
            : brokerRunning.value === true
              ? 'ok'
              : snapshot.runtime_health === 'healthy' || snapshot.runtime_health === 'idle' || logsOnly
                ? 'ok'
                : 'warn',
        detail:
          brokerRunning.availability !== 'available'
            ? 'on-demand queue probe unavailable'
            : brokerRunning.value === true
              ? undefined
              : 'no background process; syncs run on demand',
      });
      const deadLetter = snapshot.broker.dead_letter;
      checks.push({
        id: 'broker-inbox-draining',
        label: 'Broker inbox draining',
        severity:
          deadLetter.availability !== 'available'
            ? 'warn'
            : (deadLetter.value ?? 0) > 0
              ? 'warn'
              : 'ok',
        detail:
          deadLetter.availability !== 'available'
            ? 'dead-letter probe unavailable'
            : (deadLetter.value ?? 0) > 0
              ? `${deadLetter.value} event(s) in dead-letter`
              : undefined,
      });
      const detected = snapshot.adapters.filter(
        (adapter) => adapter.detected.availability === 'available' && adapter.detected.value === true
      );
      checks.push({
        id: 'adapters-detected',
        label: 'AI agents detected on this machine',
        severity: detected.length > 0 ? 'ok' : 'warn',
        detail:
          detected.length > 0
            ? detected.map((adapter) => adapter.agent).join(', ')
            : 'no supported AI agent found (Claude Code, Codex, Gemini CLI, …)',
      });
      if (sources) {
        const off = sources.filter((s) => !s.enabled && s.sources > 0).map((s) => s.agent);
        const hooked = new Set(
          off.length > 0
            ? (await deps.getAiAgentStatuses().catch(() => []))
                .filter((a) => a.enabled && a.hookSupport !== false)
                .map((a) => a.id)
            : [],
        );
        const untracked = off.filter((agent) => !hooked.has(agent));
        if (untracked.length > 0) {
          checks.push({
            id: 'adapters-enabled',
            label: 'Detected agents are tracked',
            severity: 'warn',
            detail: `log reading is off and no hooks: ${untracked.join(', ')}`,
          });
        }
      } else {
        const disabled = snapshot.adapters.filter(
          (adapter) => adapter.enabled.availability === 'available' && adapter.enabled.value === false
        );
        if (disabled.length > 0) {
          checks.push({
            id: 'adapters-enabled',
            label: 'Detected agents have AI tracking enabled',
            severity: 'warn',
            detail: `not enabled: ${disabled.map((adapter) => adapter.agent).join(', ')}`,
          });
        }
      }
      const trust = snapshot.codex_hook_trust;
      if (trust && trust.state !== 'not_installed') {
        checks.push({
          id: 'codex-hook-trust',
          label: 'Codex runs the AtoAxis hooks',
          severity: trust.state === 'trusted' ? 'ok' : 'warn',
          detail:
            codexHookReviewNotice(trust) ??
            (trust.state === 'disabled'
              ? 'the hooks are turned off in Codex'
              : trust.state === 'unknown'
                ? `could not be checked (${trust.reason ?? 'unknown reason'})`
                : undefined),
        });
      }
      return { verdict: rollUp(checks), checks };
    } catch (error) {
      checks.push({
        id: 'diagnostics-collector',
        label: 'AI diagnostics collector reachable',
        severity: 'warn',
        detail: error instanceof Error ? error.message : 'diagnostics snapshot unavailable',
      });
    }
  }

  let broker: BrokerStatusSnapshot | undefined;
  try {
    broker = await deps.getBrokerStatus();
  } catch (error) {
    checks.push({
      id: 'broker-reachable',
      label: 'On-demand CLI status readable',
      severity: 'fail',
      detail: error instanceof Error ? error.message : 'broker status unavailable',
    });
  }

  if (broker) {
    checks.push({
      id: 'on-demand-sync',
      label: 'On-demand AI sync available',
      severity: broker.running === true || (broker.inbox !== undefined) ? 'ok' : 'warn',
      detail: broker.running === true ? undefined : 'no background process; syncs run on demand',
    });

    const deadLetter = broker.inbox?.dead_letter ?? 0;
    checks.push({
      id: 'broker-inbox-draining',
      label: 'Broker inbox draining',
      severity: deadLetter > 0 ? 'warn' : 'ok',
      detail: deadLetter > 0 ? `${deadLetter} event(s) in dead-letter` : undefined,
    });

    const lastError = broker.inbox?.last_error_message;
    if (lastError) {
      checks.push({
        id: 'broker-last-delivery',
        label: 'Last delivery attempt',
        severity: 'warn',
        detail: lastError,
      });
    }

    const lastReceived = broker.last_received_at ?? broker.inbox?.last_received_at ?? null;
    const ageMs = lastReceived == null ? null : now() - lastReceived * 1000;
    checks.push({
      id: 'recent-evidence',
      label: 'Recent AI evidence received',
      severity: ageMs != null && ageMs <= STALE_EVIDENCE_MS ? 'ok' : 'warn',
      detail:
        ageMs == null
          ? 'no evidence received yet — edit a file with an AI agent to generate some'
          : ageMs <= STALE_EVIDENCE_MS
            ? undefined
            : `last evidence ${Math.round(ageMs / 3_600_000)}h ago`,
    });
  }

  let agents: AiAgentStatus[] = [];
  try {
    agents = await deps.getAiAgentStatuses();
  } catch (error) {
    checks.push({
      id: 'adapters-listed',
      label: 'AI adapters enumerable',
      severity: 'warn',
      detail: error instanceof Error ? error.message : 'adapter status unavailable',
    });
  }

  const detected = agents.filter((a) => a.detected);
  checks.push({
    id: 'adapters-detected',
    label: 'AI agents detected on this machine',
    severity: detected.length > 0 ? 'ok' : 'warn',
    detail:
      detected.length > 0
        ? detected.map((a) => a.label).join(', ')
        : 'no supported AI agent found (Claude Code, Codex, Gemini CLI, …)',
  });

  const untracked = detected.filter(
    (a) => !(a.enabled && a.hookSupport !== false) && !logsOn.has(a.id),
  );
  if (untracked.length > 0) {
    checks.push({
      id: 'adapters-enabled',
      label: 'Detected agents are tracked',
      severity: 'warn',
      detail: `${sources ? 'no log reading and no hooks' : 'no hooks'}: ${untracked.map((a) => a.label).join(', ')}`,
    });
  }

  return { verdict: rollUp(checks), checks };
}

/** A one-line-per-check summary suitable for a notification body. */
export function formatAiDetectionReport(report: AiDetectionReport): string {
  const mark: Record<SelfTestSeverity, string> = { ok: '✓', warn: '!', fail: '✗' };
  const header =
    report.verdict === 'ok'
      ? 'AI detection looks healthy.'
      : report.verdict === 'degraded'
        ? 'AI detection is working with warnings.'
        : 'AI detection is not working.';
  const lines = report.checks.map(
    (c) => `${mark[c.severity]} ${c.label}${c.detail ? ` — ${c.detail}` : ''}`
  );
  return [header, ...lines].join('\n');
}
