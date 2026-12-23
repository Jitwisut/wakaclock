import { describe, expect, it, vi } from 'vitest';

import {
  formatAiDetectionReport,
  runAiDetectionSelfTest,
  STALE_EVIDENCE_MS,
} from '../src/aiDetectionSelfTest';
import type { AiDetectionSelfTestDeps } from '../src/aiDetectionSelfTest';

// planai2.md p7.2 — "AtoAxis: Test AI Detection" composes broker + adapter
// status into one pass/degraded/failing verdict, without the extension host.

const NOW = 1_700_000_000_000;

function deps(overrides: Partial<AiDetectionSelfTestDeps> = {}): AiDetectionSelfTestDeps {
  return {
    now: () => NOW,
    getBrokerStatus: vi.fn().mockResolvedValue({
      running: true,
      last_received_at: Math.floor((NOW - 60_000) / 1000),
      inbox: { pending: 0, retry: 0, dead_letter: 0 },
    }),
    getAiAgentStatuses: vi.fn().mockResolvedValue([
      { id: 'claude-code', label: 'Claude Code', provider: 'anthropic', detected: true, enabled: true },
    ]),
    ...overrides,
  };
}

const logs = (agent: string, enabled = true) => ({
  agent, enabled, source_kind: 'jsonl', sources: 1, time_mode: 'counted',
});

describe('log reading in the self-test', () => {
  const codexWithoutHooks = vi.fn().mockResolvedValue([
    { id: 'codex', label: 'Codex', provider: 'openai', detected: true, enabled: false },
  ]);

  it('does not warn about a tool that has logs on and no hooks', async () => {
    const report = await runAiDetectionSelfTest(
      deps({ getAiAgentStatuses: codexWithoutHooks, listAiSources: vi.fn().mockResolvedValue([logs('codex')]) }),
    );
    expect(report.verdict).toBe('ok');
  });

  it('does not treat the unset hook observer as a problem when logs are read', async () => {
    const value = (v: unknown) => ({ availability: 'available', value: v });
    const snapshot = {
      schema_version: 2,
      runtime_health: 'disabled',
      broker: { availability: 'available', running: value(false), pending: value(0), retry: value(0), dead_letter: value(0) },
      adapters: [{ agent: 'codex', detected: value(true), enabled: value(false) }],
    };
    const report = await runAiDetectionSelfTest(
      deps({
        getDiagnosticsSnapshot: vi.fn().mockResolvedValue(snapshot),
        listAiSources: vi.fn().mockResolvedValue([logs('codex')]),
      }),
    );
    expect(report.verdict).toBe('ok');

    const off = await runAiDetectionSelfTest(
      deps({
        getDiagnosticsSnapshot: vi.fn().mockResolvedValue(snapshot),
        getAiAgentStatuses: codexWithoutHooks,
        listAiSources: vi.fn().mockResolvedValue([logs('codex', false)]),
      }),
    );
    expect(off.checks.find((c) => c.id === 'adapters-enabled')?.detail).toBe('log reading is off and no hooks: codex');
  });
});

describe('runAiDetectionSelfTest', () => {
  it('reports ok when the broker runs, evidence is fresh and an agent is enabled', async () => {
    const report = await runAiDetectionSelfTest(deps());
    expect(report.verdict).toBe('ok');
    expect(report.checks.every((c) => c.severity === 'ok')).toBe(true);
  });

  it('does not fail when no background process is running in on-demand mode', async () => {
    const report = await runAiDetectionSelfTest(
      deps({
        getBrokerStatus: vi.fn().mockResolvedValue({ running: false, inbox: { dead_letter: 0 } }),
      })
    );
    expect(report.verdict).toBe('degraded');
    expect(report.checks.find((c) => c.id === 'on-demand-sync')?.severity).toBe('ok');
  });

  it('fails with a broker-reachable check when the status call throws', async () => {
    const report = await runAiDetectionSelfTest(
      deps({ getBrokerStatus: vi.fn().mockRejectedValue(new Error('no json on stdout')) })
    );
    expect(report.verdict).toBe('failing');
    const check = report.checks.find((c) => c.id === 'broker-reachable');
    expect(check?.severity).toBe('fail');
    expect(check?.detail).toContain('no json');
  });

  it('degrades (not fails) when the broker runs but there is a dead-letter backlog', async () => {
    const report = await runAiDetectionSelfTest(
      deps({
        getBrokerStatus: vi.fn().mockResolvedValue({
          running: true,
          last_received_at: Math.floor((NOW - 60_000) / 1000),
          inbox: { dead_letter: 3 },
        }),
      })
    );
    expect(report.verdict).toBe('degraded');
    expect(report.checks.find((c) => c.id === 'broker-inbox-draining')?.detail).toContain('3');
  });

  it('degrades when evidence is older than the staleness window', async () => {
    const report = await runAiDetectionSelfTest(
      deps({
        getBrokerStatus: vi.fn().mockResolvedValue({
          running: true,
          last_received_at: Math.floor((NOW - STALE_EVIDENCE_MS - 60_000) / 1000),
          inbox: { dead_letter: 0 },
        }),
      })
    );
    expect(report.verdict).toBe('degraded');
    expect(report.checks.find((c) => c.id === 'recent-evidence')?.severity).toBe('warn');
  });

  it('degrades when no agent is detected, and when a detected agent is not enabled', async () => {
    const none = await runAiDetectionSelfTest(
      deps({ getAiAgentStatuses: vi.fn().mockResolvedValue([]) })
    );
    expect(none.verdict).toBe('degraded');
    expect(none.checks.find((c) => c.id === 'adapters-detected')?.severity).toBe('warn');

    const disabled = await runAiDetectionSelfTest(
      deps({
        getAiAgentStatuses: vi.fn().mockResolvedValue([
          { id: 'codex', label: 'Codex', provider: 'openai', detected: true, enabled: false },
        ]),
      })
    );
    expect(disabled.checks.find((c) => c.id === 'adapters-enabled')?.detail).toContain('Codex');
  });

  it('surfaces the last delivery error when present', async () => {
    const report = await runAiDetectionSelfTest(
      deps({
        getBrokerStatus: vi.fn().mockResolvedValue({
          running: true,
          last_received_at: Math.floor((NOW - 60_000) / 1000),
          inbox: { dead_letter: 0, last_error_message: 'HTTP 402 payment required' },
        }),
      })
    );
    expect(report.checks.find((c) => c.id === 'broker-last-delivery')?.detail).toContain('402');
  });
});

describe('Codex hook trust', () => {
  const available = (value: boolean | number) => ({ availability: 'available', value });
  const check = async (codex_hook_trust?: object) => {
    const report = await runAiDetectionSelfTest(
      deps({
        getDiagnosticsSnapshot: vi.fn().mockResolvedValue({
          schema_version: 2,
          runtime_health: 'healthy',
          broker: {
            availability: 'available',
            running: available(false),
            pending: available(0),
            retry: available(0),
            dead_letter: available(0),
          },
          adapters: [{ agent: 'codex', detected: available(true), enabled: available(true) }],
          codex_hook_trust,
        }),
      })
    );
    return { verdict: report.verdict, check: report.checks.find((c) => c.id === 'codex-hook-trust') };
  };

  it('asks for a review when Codex refuses the hooks', async () => {
    const { verdict, check: trust } = await check({ state: 'review_required', hooks: ['preToolUse'] });
    expect(verdict).toBe('degraded');
    expect(trust?.severity).toBe('warn');
    expect(trust?.detail).toContain('/hooks');
  });

  it('is ok only when Codex confirms the hooks are trusted', async () => {
    expect((await check({ state: 'trusted', hooks: [] })).verdict).toBe('ok');
    const unknown = await check({ state: 'unknown', hooks: [], reason: 'codex_not_found' });
    expect(unknown.check?.severity).toBe('warn');
    expect(unknown.check?.detail).toContain('codex_not_found');
    expect((await check({ state: 'disabled', hooks: [] })).check?.severity).toBe('warn');
  });

  it('says nothing without the hooks or with an older CLI', async () => {
    expect((await check({ state: 'not_installed', hooks: [] })).check).toBeUndefined();
    expect((await check()).check).toBeUndefined();
  });
});

describe('formatAiDetectionReport', () => {
  it('renders a header plus one marked line per check', async () => {
    const report = await runAiDetectionSelfTest(deps());
    const text = formatAiDetectionReport(report);
    expect(text.split('\n')[0]).toBe('AI detection looks healthy.');
    expect(text).toContain('✓ On-demand AI sync available');
  });

  it('never leaks source content', async () => {
    const report = await runAiDetectionSelfTest(deps());
    const text = formatAiDetectionReport(report).toLowerCase();
    for (const forbidden of ['diff', 'patch', 'prompt', 'content', 'source code']) {
      expect(text).not.toContain(forbidden);
    }
  });
});
