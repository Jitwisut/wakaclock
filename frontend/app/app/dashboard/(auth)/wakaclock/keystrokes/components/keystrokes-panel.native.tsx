'use client';

import { useState } from 'react';

import { useQuery } from '@tanstack/react-query';
import { Bar, BarChart, CartesianGrid, Line, LineChart, XAxis, YAxis } from 'recharts';

import { DashboardPanel } from '@/components/dashboard-panels';
import { ChartContainer, ChartTooltip, ChartTooltipContent } from '@/components/ui/chart';
import type { ChartConfig } from '@/components/ui/chart';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import { TimeBar } from '@/components/wakaclock/analytics/analytics-time-visuals';
import { QueryState } from '@/components/wakaclock/query-state';
import { useWakaclockRange } from '@/hooks/use-wakaclock-range';
import { getKeystrokeStats } from '@/lib/wakaclock/endpoints';
import { formatCompactNumber } from '@/lib/wakaclock/format';
import { wakaclockKeys } from '@/lib/wakaclock/query-keys';
import { useWakaclockUserStore } from '@/lib/wakaclock/user-store';

import { ClipboardCoverageNotice } from './clipboard-coverage-notice';
import { DailyHeatmap, InputSummary, KeyboardHeatmap } from './keyboard-heatmap';
import styles from './keyboard-heatmap.module.css';

const keystrokeChartConfig = {
  keystrokes: { label: 'Keystrokes', color: 'var(--chart-2)' },
} satisfies ChartConfig;

const actionChartConfig = {
  copy_actions: { label: 'Copy actions', color: 'var(--chart-2)' },
  paste_actions: { label: 'Paste actions', color: 'var(--chart-4)' },
} satisfies ChartConfig;

const characterChartConfig = {
  copied_chars: { label: 'Copied characters', color: 'var(--chart-2)' },
  pasted_chars: { label: 'Pasted characters', color: 'var(--chart-4)' },
} satisfies ChartConfig;

export function KeystrokesPanel() {
  const userId = useWakaclockUserStore((s) => s.userId) ?? '';
  const { start, end } = useWakaclockRange(14);

  const { data, isLoading, error } = useQuery({
    queryKey: wakaclockKeys.keystrokeStats(userId, start, end),
    queryFn: () => getKeystrokeStats(userId, start, end),
    enabled: Boolean(userId),
  });

  const [expanded, setExpanded] = useState(false);
  const stats = data?.data;
  const projects = [...(stats?.projects ?? [])].sort((a, b) => b.keystrokes - a.keystrokes);

  return (
    <section aria-label="Input activity" className="flex flex-col gap-5">
      {userId && (
        <DashboardPanel id="keystrokes.chart">
          <KeyboardHeatmap key={userId} />
        </DashboardPanel>
      )}
      <QueryState
        error={error}
        isEmpty={!isLoading && !error && stats?.days_with_activity === 0}
        isLoading={isLoading}
      >
        {stats && (
          <div className="flex flex-col gap-5">
            <ClipboardCoverageNotice percent={stats.clipboard_coverage.percent} />

            <InputSummary stats={stats} />
            <DashboardPanel id="keystrokes.chart">
              <DailyHeatmap days={stats.daily} key={start + end} />
              <div className="grid grid-cols-1 gap-5 xl:grid-cols-3">
                <section className="bg-card min-w-0 border">
                  <h3 className="px-4 pt-4 text-sm">Keystrokes</h3>
                  <ChartContainer className="h-56 w-full p-3" config={keystrokeChartConfig}>
                    <LineChart data={stats.daily} margin={{ left: 4, right: 4 }}>
                      <CartesianGrid strokeDasharray="3 3" vertical={false} />
                      <XAxis
                        axisLine={false}
                        dataKey="date"
                        tickFormatter={(v: string) => v.slice(5)}
                        tickLine={false}
                      />
                      <YAxis axisLine={false} tickLine={false} width={48} />
                      <ChartTooltip content={<ChartTooltipContent />} />
                      <Line
                        dataKey="keystrokes"
                        dot={stats.daily.length === 1}
                        isAnimationActive={false}
                        stroke="var(--color-keystrokes)"
                        strokeWidth={2}
                        type="monotone"
                      />
                    </LineChart>
                  </ChartContainer>
                </section>
                <section className="bg-card min-w-0 border">
                  <h3 className="px-4 pt-4 text-sm">Copy and paste actions</h3>
                  <div className="text-muted-foreground flex gap-4 px-4 pt-2 text-xs">
                    <span>
                      <span aria-hidden className="inline-block size-2 bg-[var(--chart-2)]" /> Copy
                    </span>
                    <span>
                      <span aria-hidden className="inline-block size-2 bg-[var(--chart-4)]" /> Paste
                    </span>
                  </div>
                  <ChartContainer className="h-56 w-full p-3" config={actionChartConfig}>
                    <BarChart barGap={1} data={stats.daily} margin={{ left: 4, right: 4 }}>
                      <CartesianGrid strokeDasharray="3 3" vertical={false} />
                      <XAxis
                        axisLine={false}
                        dataKey="date"
                        tickFormatter={(v: string) => v.slice(5)}
                        tickLine={false}
                      />
                      <YAxis axisLine={false} tickLine={false} width={48} />
                      <ChartTooltip content={<ChartTooltipContent />} />
                      <Bar
                        dataKey="copy_actions"
                        fill="var(--color-copy_actions)"
                        isAnimationActive={false}
                        radius={3}
                      />
                      <Bar
                        dataKey="paste_actions"
                        fill="var(--color-paste_actions)"
                        isAnimationActive={false}
                        radius={3}
                      />
                    </BarChart>
                  </ChartContainer>
                </section>
                <section className="bg-card min-w-0 border">
                  <h3 className="px-4 pt-4 text-sm">Copied and pasted characters</h3>
                  <div className="text-muted-foreground flex gap-4 px-4 pt-2 text-xs">
                    <span>
                      <span aria-hidden className="inline-block size-2 bg-[var(--chart-2)]" /> Copy
                    </span>
                    <span>
                      <span aria-hidden className="inline-block size-2 bg-[var(--chart-4)]" /> Paste
                    </span>
                  </div>
                  <ChartContainer className="h-56 w-full p-3" config={characterChartConfig}>
                    <LineChart data={stats.daily} margin={{ left: 4, right: 4 }}>
                      <CartesianGrid strokeDasharray="3 3" vertical={false} />
                      <XAxis
                        axisLine={false}
                        dataKey="date"
                        tickFormatter={(v: string) => v.slice(5)}
                        tickLine={false}
                      />
                      <YAxis axisLine={false} tickLine={false} width={48} />
                      <ChartTooltip content={<ChartTooltipContent />} />
                      <Line
                        dataKey="copied_chars"
                        dot={stats.daily.length === 1}
                        isAnimationActive={false}
                        stroke="var(--color-copied_chars)"
                        strokeWidth={2}
                        type="monotone"
                      />
                      <Line
                        dataKey="pasted_chars"
                        dot={stats.daily.length === 1}
                        isAnimationActive={false}
                        stroke="var(--color-pasted_chars)"
                        strokeWidth={2}
                        type="monotone"
                      />
                    </LineChart>
                  </ChartContainer>
                </section>
              </div>
            </DashboardPanel>

            <div className={styles.projects} data-expanded={expanded}>
              <div className={styles.tableHead}>
                <h3>Keystrokes by project</h3>
                <button
                  aria-checked={expanded}
                  onClick={() => setExpanded(!expanded)}
                  role="switch"
                  type="button"
                >
                  Show details
                </button>
              </div>
              <div className="bg-card overflow-x-auto rounded-xl border">
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead>Project</TableHead>
                      <TableHead>Keystrokes</TableHead>
                      <TableHead>Chars added</TableHead>
                      <TableHead>Chars deleted</TableHead>
                      <TableHead>Copy actions</TableHead>
                      <TableHead>Paste actions</TableHead>
                      <TableHead>Copied/Pasted chars</TableHead>
                      <TableHead className="text-right">Copied/Pasted lines</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {projects.map((project) => (
                      <TableRow key={project.name}>
                        <TableCell className="font-medium">{project.name}</TableCell>
                        <TableCell>
                          <div className={styles.projectBar}>
                            <span>{formatCompactNumber(project.keystrokes)}</span>
                            {!expanded && (
                              <TimeBar total={projects[0].keystrokes} value={project.keystrokes} />
                            )}
                          </div>
                        </TableCell>
                        <TableCell>{formatCompactNumber(project.chars_added)}</TableCell>
                        <TableCell>{formatCompactNumber(project.chars_deleted)}</TableCell>
                        <TableCell>{formatCompactNumber(project.copy_actions)}</TableCell>
                        <TableCell>{formatCompactNumber(project.paste_actions)}</TableCell>
                        <TableCell>
                          {formatCompactNumber(project.copied_chars)} /{' '}
                          {formatCompactNumber(project.pasted_chars)}
                        </TableCell>
                        <TableCell className="text-right">
                          {formatCompactNumber(project.copied_lines)} /{' '}
                          {formatCompactNumber(project.pasted_lines)}
                        </TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              </div>
            </div>
            <p className="text-muted-foreground text-sm">
              Clipboard contents are never sent or stored. Paste lines remain Unattributed until
              direct provenance proves otherwise. Copy also includes Cut when VS Code reports the
              operation through its copy-to-clipboard callback. Historical keystroke totals may
              include pasted character volume.
            </p>
          </div>
        )}
      </QueryState>
    </section>
  );
}
