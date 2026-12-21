'use client';

import * as React from 'react';

import { type InfiniteData, useInfiniteQuery, useQuery } from '@tanstack/react-query';
import Link from 'next/link';
import { useParams } from 'next/navigation';
import { Bar, BarChart, CartesianGrid, Tooltip, XAxis, YAxis } from 'recharts';

import { Button } from '@/components/ui/button';
import { ChartContainer } from '@/components/ui/chart';
import type { ChartConfig } from '@/components/ui/chart';
import { WakaclockPageHeader } from '@/components/wakaclock/page-header';
import { QueryState } from '@/components/wakaclock/query-state';
import { RangePicker } from '@/components/wakaclock/range-picker';
import { RequireUser } from '@/components/wakaclock/require-user';
import { InspectorLayout, MetricStrip, Widget } from '@/components/wakaclock/workspace';
import { useWakaclockRange } from '@/hooks/use-wakaclock-range';
import {
  getProjectAnalyticsBranches,
  getProjectAnalyticsDetail,
  getProjectAnalyticsFiles,
} from '@/lib/wakaclock/endpoints';
import { formatDurationShort } from '@/lib/wakaclock/format';
import { wakaclockKeys } from '@/lib/wakaclock/query-keys';
import type { ProjectBranchesResponse, ProjectFilesResponse } from '@/lib/wakaclock/types';
import { useWakaclockUserStore } from '@/lib/wakaclock/user-store';

import { ProjectShare, share, TimeBar } from '../project-visuals';
import styles from '../project-visuals.module.css';

const chartConfig = {
  ai_inferred_added: { color: 'var(--chart-3)', label: 'AI inferred additions' },
  ai_inferred_deleted: { color: 'var(--chart-3)', label: 'AI inferred deletions' },
  ai_verified_added: { color: 'var(--chart-1)', label: 'AI verified additions' },
  ai_verified_deleted: { color: 'var(--chart-1)', label: 'AI verified deletions' },
  human_added: { color: 'var(--chart-2)', label: 'Human additions' },
  human_deleted: { color: 'var(--chart-2)', label: 'Human deletions' },
  total_seconds: { color: 'var(--chart-1)', label: 'Project time' },
  unknown_added: { color: 'var(--chart-4)', label: 'Unknown additions' },
  unknown_deleted: { color: 'var(--chart-4)', label: 'Unknown deletions' },
} satisfies ChartConfig;

function percentage(value: null | number) {
  return value == null ? 'Unavailable' : `${value.toFixed(1)}%`;
}

function count(value: null | number) {
  return value == null ? 'Unavailable' : value.toLocaleString();
}

function spend(value: null | number) {
  return value == null ? 'Unavailable' : `$${(value / 1_000_000).toFixed(2)}`;
}

function DetailPanel() {
  const { projectId } = useParams<{ projectId: string }>();
  const userId = useWakaclockUserStore((state) => state.userId) ?? '';
  const { start, end } = useWakaclockRange(30);
  const [lines, setLines] = React.useState(false);
  const [branch, setBranch] = React.useState('all');
  const timezone = Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
  const detailQuery = useQuery({
    enabled: Boolean(userId && projectId),
    queryFn: () => getProjectAnalyticsDetail(projectId, { branch, end, start, timezone }),
    queryKey: wakaclockKeys.projectAnalyticsDetail(userId, projectId, start, end, timezone, branch),
  });
  const branchesQuery = useInfiniteQuery<
    ProjectBranchesResponse,
    Error,
    InfiniteData<ProjectBranchesResponse>,
    readonly unknown[],
    string | undefined
  >({
    enabled: Boolean(userId && projectId),
    getNextPageParam: (lastPage) => lastPage.next_cursor ?? undefined,
    initialPageParam: undefined as string | undefined,
    queryFn: ({ pageParam }) =>
      getProjectAnalyticsBranches(projectId, {
        cursor: pageParam ?? undefined,
        end,
        limit: 100,
        start,
        timezone,
      }),
    queryKey: [
      ...wakaclockKeys.projectAnalyticsDetail(userId, projectId, start, end, timezone, branch),
      'branches',
    ],
  });
  const filesQuery = useInfiniteQuery<
    ProjectFilesResponse,
    Error,
    InfiniteData<ProjectFilesResponse>,
    readonly unknown[],
    string | undefined
  >({
    enabled: Boolean(userId && projectId),
    getNextPageParam: (lastPage) => lastPage.next_cursor ?? undefined,
    initialPageParam: undefined as string | undefined,
    queryFn: ({ pageParam }) =>
      getProjectAnalyticsFiles(projectId, {
        branch,
        cursor: pageParam ?? undefined,
        end,
        limit: 100,
        min_seconds: 0,
        order: 'desc',
        sort: 'duration',
        start,
        timezone,
      }),
    queryKey: [
      ...wakaclockKeys.projectAnalyticsDetail(userId, projectId, start, end, timezone, branch),
      'files',
    ],
  });
  const error = detailQuery.error ?? branchesQuery.error ?? filesQuery.error;
  const isLoading = detailQuery.isLoading || branchesQuery.isLoading || filesQuery.isLoading;
  const detail = detailQuery.data;
  const branchItems = branchesQuery.data?.pages.flatMap((page) => page.items) ?? [];
  const filePages = filesQuery.data?.pages ?? [];
  const files = filePages[0];
  const fileItems = filePages.flatMap((page) => page.items);
  const branches = branchItems.length > 0 ? branchItems : (detail?.branches ?? []);
  const peak = branches.reduce((max, item) => Math.max(max, item.total_seconds), 0);
  // other_seconds excludes the first page only. Subtract subsequently loaded files once.
  const outside = files
    ? Math.max(
        0,
        files.other_seconds -
          fileItems.slice(files.items.length).reduce((sum, file) => sum + file.total_seconds, 0)
      )
    : 0;

  return (
    <>
      {branch !== 'all' && (
        <Button
          className="self-start"
          onClick={() => setBranch('all')}
          type="button"
          variant="outline"
        >
          Clear branch filter
        </Button>
      )}
      <QueryState
        emptyDescription="This project has no activity in the selected range."
        error={error}
        isEmpty={!isLoading && !error && detail?.summary.project_seconds === 0}
        isLoading={isLoading}
        skeletonClassName="h-96 w-full"
      >
        {detail && files && (
          <InspectorLayout
            inspector={
              <div className="flex flex-col gap-4">
                <div>
                  <p className="font-display truncate text-lg font-semibold tracking-tight">
                    {detail.project.name}
                  </p>
                  <p className="text-muted-foreground truncate text-xs">
                    {detail.project.repository ?? 'Repository not available'}
                  </p>
                </div>
                <div className="flex flex-col gap-1.5">
                  <label
                    className="text-muted-foreground text-xs font-medium"
                    htmlFor="branch-filter"
                  >
                    Branch
                  </label>
                  <select
                    className="bg-background h-9 w-full rounded-md border px-2 text-sm"
                    id="branch-filter"
                    onChange={(event) => setBranch(event.target.value)}
                    value={branch}
                  >
                    <option value="all">All branches</option>
                    {branches.map((item) => (
                      <option key={item.branch} value={item.branch}>
                        {item.branch}
                      </option>
                    ))}
                  </select>
                </div>
                <dl className="divide-y border-t">
                  {detail.summary.comparable_seconds !== undefined && (
                    <>
                      <Metric
                        label="Editor-only activity"
                        value={formatDurationShort(detail.summary.comparable_seconds)}
                      />
                      <Metric
                        label="Additional measured AI time"
                        value={
                          detail.summary.ai_additional_seconds == null
                            ? 'Unavailable'
                            : formatDurationShort(detail.summary.ai_additional_seconds)
                        }
                      />
                    </>
                  )}
                  <Metric
                    label="AI verified lines"
                    value={detail.ai.ai_verified_lines.toLocaleString()}
                  />
                  <Metric
                    label="AI inferred lines"
                    value={detail.ai.ai_inferred_lines.toLocaleString()}
                  />
                  <Metric label="Unknown lines" value={count(detail.ai.unknown_lines)} />
                  <Metric label="Prompts" value={count(detail.ai.prompts)} />
                  <Metric label="AI sessions" value={count(detail.ai.sessions)} />
                  <Metric label="Reported tokens" value={count(detail.ai.tokens.total)} />
                  <Metric
                    label="Estimated spend"
                    value={spend(detail.ai.estimated_spend.amount_microusd)}
                  />
                </dl>
              </div>
            }
            inspectorTitle="Properties"
          >
            <ProjectShare
              branch={branch}
              days={detail.range.days_included}
              name={detail.project.name}
              summary={detail.summary}
            />
            <details className={styles.disclosure}>
              <summary>Time and AI attribution details</summary>
              <MetricStrip
                aria-label="Project summary"
                metrics={[
                  {
                    label: 'Project time',
                    value: formatDurationShort(detail.summary.project_seconds),
                  },
                  { label: 'Active days', value: detail.summary.active_days.toLocaleString() },
                  { label: 'AI attribution', value: percentage(detail.ai.ai_percentage) },
                  {
                    label: 'Attribution coverage',
                    value: percentage(detail.ai.attribution_coverage_percent),
                  },
                ]}
              />
            </details>
            <div className="grid grid-cols-1 gap-5 2xl:grid-cols-[2fr_1fr]">
              <Widget
                action={
                  <Button
                    onClick={() => setLines(!lines)}
                    size="sm"
                    type="button"
                    variant="outline"
                  >
                    {lines ? 'Show time' : 'Show lines'}
                  </Button>
                }
                description={
                  lines
                    ? 'Lines added (left) and deleted (right) by attribution.'
                    : 'Project time per day in the selected range.'
                }
                title="Daily activity"
              >
                {lines && (
                  <ul aria-label="Line attribution" className={styles.key}>
                    {['AI verified', 'AI inferred', 'Human', 'Unknown'].map((label, index) => (
                      <li key={label}>
                        <i
                          aria-hidden
                          style={{ backgroundColor: `var(--chart-${[1, 3, 2, 4][index]})` }}
                        />
                        {label}
                      </li>
                    ))}
                  </ul>
                )}
                <div className={styles.daily}>
                  <ChartContainer
                    className="h-64 w-full"
                    config={chartConfig}
                    style={{
                      minWidth: Math.min(detail.daily_activity.length, 366) * (lines ? 12 : 6) + 72,
                    }}
                  >
                    <BarChart
                      barGap={2}
                      data={detail.daily_activity}
                      key={lines ? 'lines' : 'time'}
                      margin={{ left: 0, right: 12 }}
                    >
                      <defs>
                        <linearGradient id="project-hours" x1="0" x2="0" y1="0" y2="1">
                          <stop offset="0%" stopColor="var(--primary)" />
                          <stop offset="100%" stopColor="var(--primary)" stopOpacity={0.52} />
                        </linearGradient>
                      </defs>
                      <CartesianGrid strokeDasharray="3 3" vertical={false} />
                      <XAxis
                        dataKey="date"
                        minTickGap={16}
                        tickFormatter={(v: string) => v.slice(5)}
                        tickLine={false}
                        tickMargin={8}
                      />
                      <YAxis
                        allowDecimals={false}
                        tickFormatter={lines ? undefined : formatDurationShort}
                        tickLine={false}
                        tickMargin={8}
                      />
                      <Tooltip
                        contentStyle={{ background: 'var(--card)', borderColor: 'var(--border)' }}
                        formatter={(value) =>
                          lines
                            ? `${Number(value).toLocaleString()} lines`
                            : formatDurationShort(Number(value))
                        }
                        isAnimationActive={false}
                      />
                      {lines ? (
                        (Object.keys(chartConfig) as (keyof typeof chartConfig)[])
                          .filter((key) => key !== 'total_seconds')
                          .map((key) => (
                            <Bar
                              dataKey={key}
                              fill={chartConfig[key].color}
                              isAnimationActive={false}
                              key={key}
                              name={chartConfig[key].label}
                              stackId={key.endsWith('_added') ? 'changes' : 'deletions'}
                            />
                          ))
                      ) : (
                        <Bar
                          dataKey="total_seconds"
                          fill="url(#project-hours)"
                          isAnimationActive={false}
                          name="Project time"
                          radius={[3, 3, 0, 0]}
                        />
                      )}
                    </BarChart>
                  </ChartContainer>
                </div>
              </Widget>
              <Widget
                description="Select to filter. Bars compare with the longest loaded branch."
                title="Branches"
              >
                {branches.length === 0 && (
                  <p className={styles.note}>No branch activity reported.</p>
                )}
                <div className={styles.branches}>
                  {branches.map((item) => (
                    <button
                      aria-pressed={branch === item.branch}
                      className={styles.branch}
                      key={item.branch}
                      onClick={() => setBranch(item.branch)}
                      type="button"
                    >
                      <span className="truncate">{item.branch}</span>
                      <span className="text-muted-foreground shrink-0">
                        {formatDurationShort(item.total_seconds)}
                      </span>
                      <TimeBar percent={share(item.total_seconds, peak)} />
                    </button>
                  ))}
                  {branchesQuery.hasNextPage && (
                    <Button
                      disabled={branchesQuery.isFetchingNextPage}
                      onClick={() => void branchesQuery.fetchNextPage()}
                      size="sm"
                      type="button"
                      variant="outline"
                    >
                      {branchesQuery.isFetchingNextPage ? 'Loading…' : 'Load more branches'}
                    </Button>
                  )}
                </div>
              </Widget>
            </div>

            <div className="grid grid-cols-1 gap-5 lg:grid-cols-2">
              <Breakdown items={detail.languages} title="Languages" />
              <Breakdown items={detail.editors} title="Editors" />
            </div>

            <Widget
              description={
                <>
                  Bubbles show up to 24 files. Bars show each file’s share of project time.{' '}
                  {outside > 0 && `${formatDurationShort(outside)} is outside the loaded files.`}
                </>
              }
              title="Files"
            >
              <div className="flex flex-col gap-5">
                <div aria-label="File activity bubbles" className="flex flex-wrap items-end gap-2">
                  {fileItems.slice(0, 24).map((file) => {
                    const size = Math.max(40, Math.min(116, Math.sqrt(file.total_seconds) * 1.5));
                    return (
                      <div
                        className={styles.bubble}
                        key={file.entity_key}
                        style={{ height: size, width: size }}
                        title={`${file.path}: ${formatDurationShort(file.total_seconds)}`}
                      >
                        <span className="line-clamp-2 break-all">{file.display_name}</span>
                      </div>
                    );
                  })}
                </div>
                <div className="overflow-x-auto rounded-md border">
                  <table className="w-full min-w-[560px] text-sm">
                    <thead className="bg-muted/50 text-muted-foreground text-left">
                      <tr>
                        <th className="p-3 font-medium">Path</th>
                        <th className="p-3 font-medium">Language</th>
                        <th className="p-3 text-right font-medium">Time</th>
                        <th className="p-3 text-right font-medium">AI changes</th>
                      </tr>
                    </thead>
                    <tbody>
                      {fileItems.map((file) => (
                        <tr className="border-t" key={file.entity_key}>
                          <td className="max-w-96 truncate p-3 font-mono text-xs" title={file.path}>
                            {file.path}
                          </td>
                          <td className="p-3">{file.language}</td>
                          <td className="p-3 text-right">
                            {formatDurationShort(file.total_seconds)}
                            <TimeBar percent={file.percentage_of_project} />
                          </td>
                          <td className="p-3 text-right">{file.ai_changes.toLocaleString()}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
                {filesQuery.hasNextPage && (
                  <Button
                    disabled={filesQuery.isFetchingNextPage}
                    onClick={() => void filesQuery.fetchNextPage()}
                    type="button"
                    variant="outline"
                  >
                    {filesQuery.isFetchingNextPage ? 'Loading…' : 'Load more files'}
                  </Button>
                )}
              </div>
            </Widget>
          </InspectorLayout>
        )}
      </QueryState>
    </>
  );
}

function Metric({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex items-baseline justify-between gap-3 py-2">
      <dt className="text-muted-foreground text-xs">{label}</dt>
      <dd className="text-sm font-semibold tabular-nums">{value}</dd>
    </div>
  );
}

function Breakdown({
  items,
  title,
}: {
  items: Array<{ name: string; percentage: number; total_seconds: number }>;
  title: string;
}) {
  return (
    <Widget title={title}>
      <div className="flex flex-col gap-3">
        {items.length === 0 && <p className={styles.note}>No breakdown reported.</p>}
        {items.map((item) => (
          <div key={item.name}>
            <div className="mb-1 flex justify-between gap-3 text-sm">
              <span className="min-w-0 truncate" title={item.name}>
                {item.name}
              </span>
              <span className="text-muted-foreground">
                {formatDurationShort(item.total_seconds)} · {percentage(item.percentage)}
              </span>
            </div>
            <TimeBar percent={item.percentage} />
          </div>
        ))}
      </div>
    </Widget>
  );
}

function ProjectActions() {
  const { start, end, setRange } = useWakaclockRange(30);
  return (
    <>
      <Button asChild size="sm" variant="ghost">
        <Link href={`/dashboard/wakaclock/projects?${new URLSearchParams({ start, end })}`}>
          ← Projects
        </Link>
      </Button>
      <RangePicker onChange={setRange} value={{ start, end }} />
    </>
  );
}

export default function ProjectAnalyticsPage() {
  return (
    <div className="flex flex-col gap-5">
      <WakaclockPageHeader
        actions={<ProjectActions />}
        description="Project activity with explicit attribution coverage and privacy-safe file paths."
        title="Project analytics"
      />
      <RequireUser>
        <DetailPanel />
      </RequireUser>
    </div>
  );
}
