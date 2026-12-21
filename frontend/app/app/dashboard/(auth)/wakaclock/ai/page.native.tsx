'use client';

import { Suspense, useId } from 'react';

import { useQuery } from '@tanstack/react-query';
import { Bar, BarChart, CartesianGrid, XAxis, YAxis } from 'recharts';

import { DashboardPanel, useDashboardPanels } from '@/components/dashboard-panels';
import { ChartContainer, ChartTooltip, ChartTooltipContent } from '@/components/ui/chart';
import type { ChartConfig } from '@/components/ui/chart';
import { AiAttributionLegend } from '@/components/wakaclock/ai-attribution-legend';
import { AiDiagnosticsPanel } from '@/components/wakaclock/ai-diagnostics-panel';
import { TimeBar } from '@/components/wakaclock/analytics/analytics-time-visuals';
import { WakaclockPageHeader } from '@/components/wakaclock/page-header';
import { QueryState } from '@/components/wakaclock/query-state';
import { RangePicker } from '@/components/wakaclock/range-picker';
import { RequireUser } from '@/components/wakaclock/require-user';
import { WorkSessionsPanel } from '@/components/wakaclock/work-sessions-panel';
import { useWakaclockRange } from '@/hooks/use-wakaclock-range';
import { formatAiIdentityReason } from '@/lib/wakaclock/ai-display';
import { getAiDiagnostics, getAiDiagnosticsV2 } from '@/lib/wakaclock/endpoints';
import { formatCompactNumber, formatPercent } from '@/lib/wakaclock/format';
import { wakaclockKeys } from '@/lib/wakaclock/query-keys';
import { useWakaclockUserStore } from '@/lib/wakaclock/user-store';
import { getEffectiveness } from '@/lib/wakaclock/work-sessions';

import { ActivitySummary, AgentComparison } from './ai-visuals';
import styles from './ai-visuals.module.css';

const dailyConfig = {
  ai_lines_added: { label: 'AI lines added', color: 'var(--chart-1)' },
  human_lines_added: { label: 'Measured human additions', color: 'var(--chart-2)' },
  unknown_lines_added: { label: 'Unknown lines added', color: 'var(--chart-4)' },
} satisfies ChartConfig;

function AiStatsPanel() {
  const gradientId = useId();
  const charts = useDashboardPanels().isVisible('ai.charts');
  const userId = useWakaclockUserStore((s) => s.userId) ?? '';
  const { start, end } = useWakaclockRange(14);
  const timezone = Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';

  const { data, isLoading, error } = useQuery({
    queryKey: [...wakaclockKeys.aiStats(userId, start, end), 'effectiveness-v2', timezone],
    queryFn: () => getEffectiveness(start, end, timezone),
    enabled: Boolean(userId),
  });

  const stats = data?.stats;
  const aiVerifiedPct = stats?.ai_verified_heartbeat_percentage ?? 0;
  const aiInferredPct = stats?.ai_inferred_heartbeat_percentage ?? 0;
  const humanPct = stats?.human_heartbeat_percentage ?? 0;
  const unknownPct = stats?.unknown_heartbeat_percentage ?? 0;
  const coverageStatus =
    stats?.coverage?.status ?? (stats?.total_heartbeats ? 'partial' : 'no_activity');
  const knownHeartbeatCount = stats?.coverage
    ? Math.max(0, stats.coverage.heartbeat_denominator - stats.coverage.unknown_heartbeats)
    : null;
  return (
    <section aria-label="AI activity evidence" className="flex flex-col gap-5">
      <QueryState
        error={error}
        isEmpty={
          !isLoading &&
          !error &&
          stats?.total_heartbeats === 0 &&
          (stats.usage_coverage?.event_count ?? 0) === 0
        }
        isLoading={isLoading}
      >
        {stats && (
          <div className="flex flex-col gap-5">
            <ActivitySummary
              charts={charts}
              lineShare={data?.metrics_v2?.ai_line_share}
              stats={stats}
            />
            <div className="grid grid-cols-1 items-start gap-5 xl:grid-cols-2">
              <div className="bg-card rounded-xl border p-4 text-sm" role="status">
                <p className="font-medium">
                  Attribution coverage: {coverageStatus.replaceAll('_', ' ')}
                </p>
                {charts && stats.coverage && stats.coverage.heartbeat_denominator > 0 && (
                  <div className="my-3 text-xs">
                    Heartbeats with a known actor
                    <TimeBar
                      total={stats.coverage.heartbeat_denominator}
                      value={knownHeartbeatCount ?? 0}
                    />
                  </div>
                )}
                {charts && stats.coverage?.line_coverage_percent != null && (
                  <div className="my-3 text-xs">
                    Line changes with a known actor
                    <TimeBar
                      color="var(--chart-2)"
                      total={100}
                      value={stats.coverage.line_coverage_percent}
                    />
                  </div>
                )}
                <details className={styles.more} open={!charts}>
                  <summary>Coverage details</summary>
                  <p className="text-muted-foreground mt-1 text-xs">
                    Coverage describes received events, not all coding activity. Line totals show
                    measured changes; missing measurements are marked in the agent table. These
                    changes are not retained code or a productivity score.
                  </p>
                  <p className="text-muted-foreground mt-1 text-xs">
                    {stats.coverage
                      ? `Event evidence: ${formatCompactNumber(knownHeartbeatCount ?? 0)} of ${formatCompactNumber(stats.coverage.heartbeat_denominator)} heartbeats have a known actor.`
                      : 'Event evidence counts are unavailable on this server version.'}
                  </p>
                  <p className="text-muted-foreground mt-1 text-xs">
                    {stats.coverage?.line_coverage_percent == null
                      ? 'Line attribution coverage is unavailable for this range.'
                      : `Line evidence: ${formatCompactNumber(stats.coverage.attributed_line_changes)} of ${formatCompactNumber(stats.coverage.line_change_denominator)} measured line changes have an explicit actor (${formatPercent(stats.coverage.line_coverage_percent)}).`}
                  </p>
                </details>
              </div>

              {stats.identity && (
                <section
                  aria-label="AI identity coverage"
                  className="bg-card rounded-xl border p-4 text-sm"
                >
                  <div className="flex flex-wrap items-baseline justify-between gap-2">
                    <p className="font-medium">AI identity coverage</p>
                    <p className="text-muted-foreground text-xs">
                      {formatCompactNumber(stats.identity.confirmed_ai_heartbeats)} confirmed
                      {stats.identity.confirmed_ai_heartbeat_percentage != null
                        ? ` (${formatPercent(stats.identity.confirmed_ai_heartbeat_percentage)})`
                        : ''}{' '}
                      · {formatCompactNumber(stats.identity.incomplete_ai_heartbeats)} needs review
                    </p>
                  </div>
                  {charts && stats.identity.confirmed_ai_heartbeat_percentage != null && (
                    <div className="my-3 text-xs">
                      Confirmed identities among verified AI heartbeats
                      <TimeBar
                        total={100}
                        value={stats.identity.confirmed_ai_heartbeat_percentage}
                      />
                    </div>
                  )}
                  <p className="text-muted-foreground mt-1 text-xs">
                    Confirmation rate uses all AI verified heartbeats in this range as the
                    denominator (
                    {formatCompactNumber(
                      stats.identity.ai_verified_heartbeat_denominator ??
                        stats.identity.confirmed_ai_heartbeats +
                          stats.identity.incomplete_ai_heartbeats
                    )}
                    ).
                  </p>
                  {stats.identity.incomplete_ai_heartbeats > 0 && (
                    <p className="text-muted-foreground mt-1 text-xs">
                      Incomplete activity stays in the totals. Provider/model names appear in the
                      confirmed table only when the source evidence is complete.
                    </p>
                  )}
                  {stats.identity.reason_counts.length > 0 && (
                    <ul className="text-muted-foreground mt-2 flex flex-wrap gap-x-4 gap-y-1 text-xs">
                      {stats.identity.reason_counts.map((reason) => (
                        <li key={reason.reason}>
                          {formatAiIdentityReason(reason.reason)} ·{' '}
                          {formatCompactNumber(reason.heartbeats)}
                        </li>
                      ))}
                    </ul>
                  )}
                </section>
              )}
            </div>

            <DashboardPanel id="ai.charts">
              <div className="bg-card min-w-0 rounded-xl border p-4">
                <h3 className="mb-2 text-sm font-medium">Daily line additions</h3>
                <div
                  aria-label="Daily line additions by date"
                  className="overflow-x-auto"
                  role="region"
                >
                  <div style={{ minWidth: 48 + stats.daily.length * 14 }}>
                    <ChartContainer className="h-64 w-full" config={dailyConfig}>
                      <BarChart
                        barCategoryGap="8%"
                        barGap={1}
                        data={stats.daily.map((row) => ({
                          ...row,
                          unknown_lines_added:
                            row.unknown_lines_added ?? row.unattributed_lines_added ?? 0,
                        }))}
                        margin={{ left: 4, right: 4 }}
                      >
                        <defs>
                          {Object.keys(dailyConfig).map((key) => (
                            <linearGradient
                              id={`${gradientId}-${key}`}
                              key={key}
                              x1="0"
                              x2="1"
                              y1="0"
                              y2="0"
                            >
                              <stop offset="0%" stopColor={`var(--color-${key})`} />
                              <stop offset="78%" stopColor={`var(--color-${key})`} />
                              <stop
                                offset="78%"
                                stopColor={`color-mix(in oklab, var(--color-${key}) 68%, black)`}
                              />
                              <stop
                                offset="100%"
                                stopColor={`color-mix(in oklab, var(--color-${key}) 68%, black)`}
                              />
                            </linearGradient>
                          ))}
                        </defs>
                        <CartesianGrid strokeDasharray="3 3" vertical={false} />
                        <XAxis
                          axisLine={false}
                          dataKey="date"
                          tickFormatter={(v: string) => v.slice(5)}
                          tickLine={false}
                        />
                        <YAxis axisLine={false} tickLine={false} width={40} />
                        <ChartTooltip
                          content={
                            <ChartTooltipContent
                              className="[&_.justify-between]:gap-2"
                              hideIndicator
                            />
                          }
                        />
                        <Bar
                          dataKey="ai_lines_added"
                          fill={`url(#${gradientId}-ai_lines_added)`}
                          isAnimationActive={false}
                          radius={1}
                        />
                        <Bar
                          dataKey="human_lines_added"
                          fill={`url(#${gradientId}-human_lines_added)`}
                          isAnimationActive={false}
                          radius={1}
                        />
                        <Bar
                          dataKey="unknown_lines_added"
                          fill={`url(#${gradientId}-unknown_lines_added)`}
                          isAnimationActive={false}
                          radius={1}
                        />
                      </BarChart>
                    </ChartContainer>
                  </div>
                </div>
                <ul
                  aria-label="Daily line colors"
                  className="text-muted-foreground flex flex-wrap gap-x-5 gap-y-2 text-xs"
                >
                  {Object.values(dailyConfig).map(({ color, label }) => (
                    <li className="flex items-center gap-2" key={label}>
                      <span
                        aria-hidden
                        className="size-2.5 shrink-0"
                        style={{ backgroundColor: color }}
                      />
                      {label}
                    </li>
                  ))}
                </ul>
              </div>
              <details className={styles.more}>
                <summary>Attribution rules and percentages</summary>
                <AiAttributionLegend
                  aiInferredPercent={stats.total_heartbeats > 0 ? aiInferredPct : null}
                  aiVerifiedPercent={stats.total_heartbeats > 0 ? aiVerifiedPct : null}
                  humanPercent={stats.total_heartbeats > 0 ? humanPct : null}
                  unknownPercent={stats.total_heartbeats > 0 ? unknownPct : null}
                />
              </details>
            </DashboardPanel>

            <div>
              <h3 className="mb-2 text-sm font-medium">Which AI?</h3>
              {stats.agents.length > 0 ? (
                <AgentComparison agents={stats.agents} charts={charts} />
              ) : (
                <p className="text-muted-foreground rounded-md border p-4 text-sm">
                  No AI activity is available for this range.
                </p>
              )}
            </div>
          </div>
        )}
      </QueryState>
    </section>
  );
}

function AiDiagnosticsPanelContainer() {
  const userId = useWakaclockUserStore((s) => s.userId) ?? '';
  const legacy = useQuery({
    queryKey: wakaclockKeys.aiDiagnostics(userId),
    queryFn: () => getAiDiagnostics(userId),
    enabled: Boolean(userId),
  });
  const v2 = useQuery({
    queryKey: wakaclockKeys.aiDiagnosticsV2(userId),
    queryFn: () => getAiDiagnosticsV2(userId),
    enabled: Boolean(userId),
  });

  const reports = v2.data?.reports ?? [];
  const legacyReport = legacy.data?.report;
  const hasSnapshot = reports.length > 0 || Boolean(legacyReport);

  return (
    <AiDiagnosticsPanel
      error={hasSnapshot ? undefined : (v2.error ?? legacy.error)}
      incomplete={v2.data?.incomplete}
      isLoading={v2.isLoading || (reports.length === 0 && legacy.isLoading)}
      report={reports[0] ?? legacyReport}
      reports={reports}
    />
  );
}

/** The page's range, in the toolbar; the panels read the same URL range. */
function AiStatsRange() {
  const { start, end, setRange } = useWakaclockRange(14);
  return <RangePicker onChange={setRange} value={{ start, end }} />;
}

export default function AiStatsPage() {
  return (
    <div className="flex flex-col gap-5">
      <WakaclockPageHeader
        actions={<AiStatsRange />}
        description="Received human and agent activity, measured changes, and evidence coverage."
        title="AI Stats"
      />
      <RequireUser>
        <Suspense fallback={<p>Loading sessions…</p>}>
          <WorkSessionsPanel />
        </Suspense>
        <AiStatsPanel />
        <AiDiagnosticsPanelContainer />
      </RequireUser>
    </div>
  );
}
