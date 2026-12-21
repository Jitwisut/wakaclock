'use client';

import { useEffect, useMemo, useState } from 'react';
import type { CSSProperties } from 'react';

import { useQuery } from '@tanstack/react-query';
import {
  ArrowDown,
  ArrowUpRight,
  CalendarDays,
  Code2,
  FolderGit2,
  GitBranch,
  Layers3,
  Monitor,
  Search,
  Terminal,
} from 'lucide-react';

import { DashboardPanel } from '@/components/dashboard-panels';
import { Dial, TimeBar, TimeView } from '@/components/wakaclock/analytics/analytics-time-visuals';
import visual from '@/components/wakaclock/analytics/analytics-time-visuals.module.css';
import { WakaclockPageHeader } from '@/components/wakaclock/page-header';
import { QueryState } from '@/components/wakaclock/query-state';
import { MetricStrip } from '@/components/wakaclock/workspace';
import { cn } from '@/lib/utils';
import { getBrowserTimezone, getInsights, getStats } from '@/lib/wakaclock/endpoints';
import { formatDurationShort } from '@/lib/wakaclock/format';
import { wakaclockKeys } from '@/lib/wakaclock/query-keys';
import type {
  InsightsResponse,
  InsightType,
  StatsRange,
  StatsResponse,
} from '@/lib/wakaclock/types';
import { useWakaclockUserStore } from '@/lib/wakaclock/user-store';

import styles from './insights-workspace.module.css';

const DIMENSIONS = [
  { value: 'languages', label: 'Languages', icon: Code2 },
  { value: 'projects', label: 'Projects', icon: FolderGit2 },
  { value: 'editors', label: 'Editors', icon: Terminal },
  { value: 'operating_systems', label: 'Systems', icon: Monitor },
  { value: 'branches', label: 'Branches', icon: GitBranch },
] as const;
const RANGES: { label: string; value: StatsRange }[] = [
  { value: 'today', label: 'Today' },
  { value: 'last_7_days', label: '7 days' },
  { value: 'last_30_days', label: '30 days' },
  { value: 'all_time', label: 'All time' },
];
const COLORS = [
  'var(--primary)',
  'var(--chart-2)',
  'var(--chart-3)',
  'var(--chart-4)',
  'var(--chart-5)',
  'var(--muted-foreground)',
];
const percent = (value: number, total: number) => (total > 0 ? (value / total) * 100 : 0);
const dateLabel = (value: string) =>
  new Intl.DateTimeFormat('en', {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
    timeZone: 'UTC',
  }).format(new Date(`${value.slice(0, 10)}T12:00:00Z`));

export function InsightsWorkspace() {
  const userId = useWakaclockUserStore((state) => state.userId) ?? '';
  const [type, setType] = useState<InsightType>('languages');
  const [range, setRange] = useState<StatsRange>('last_7_days');
  const [timezone, setTimezone] = useState<null | string>(null);
  useEffect(() => {
    setTimezone(getBrowserTimezone() ?? 'UTC');
  }, []);
  const insights = useQuery({
    queryKey: wakaclockKeys.insights(userId, type, range, timezone ?? undefined),
    queryFn: () => getInsights(userId, type, range),
    enabled: Boolean(userId && timezone),
  });
  const stats = useQuery({
    queryKey: wakaclockKeys.stats(userId, range, timezone ?? undefined),
    queryFn: () => getStats(userId, range),
    enabled: Boolean(userId && timezone),
  });

  return (
    <div className={styles.workspace}>
      <WakaclockPageHeader
        actions={
          <div
            aria-label="Insights period"
            className="bg-muted inline-flex gap-0.5 rounded-lg p-0.5 shadow-[inset_0_0_0_1px_var(--border)]"
            role="group"
          >
            {RANGES.map((item) => (
              <button
                aria-pressed={range === item.value}
                className={cn(
                  'relative rounded-md px-3 py-1.5 text-sm font-medium transition-colors',
                  range === item.value
                    ? 'bg-card text-foreground shadow-sm'
                    : 'text-muted-foreground hover:text-foreground'
                )}
                key={item.value}
                onClick={() => setRange(item.value)}
                type="button"
              >
                {item.label}
              </button>
            ))}
          </div>
        }
        description={
          timezone
            ? `The tools, projects and habits that shape your work · ${timezone}.`
            : 'The tools, projects and habits that shape your work.'
        }
        title="Insights"
      >
        <div
          aria-label="Explore by"
          className="no-scrollbar bg-muted inline-flex max-w-full gap-0.5 overflow-x-auto rounded-lg p-0.5 shadow-[inset_0_0_0_1px_var(--border)]"
          role="group"
        >
          {DIMENSIONS.map(({ value, label }) => (
            <button
              aria-pressed={type === value}
              className={cn(
                'relative rounded-md px-3 py-1.5 text-sm font-medium transition-colors',
                type === value
                  ? 'bg-card text-foreground shadow-sm'
                  : 'text-muted-foreground hover:text-foreground'
              )}
              key={value}
              onClick={() => setType(value)}
              type="button"
            >
              {label}
            </button>
          ))}
        </div>
      </WakaclockPageHeader>
      <QueryState
        emptyDescription="Try another period or dimension to explore your recorded work."
        emptyTitle="Your next insight starts with a little activity"
        error={insights.error}
        isEmpty={!insights.isLoading && !insights.error && !insights.data?.data.length}
        isLoading={timezone === null || insights.isLoading}
        skeletonClassName={styles.skeleton}
      >
        {insights.data && (
          <InsightsReport
            data={insights.data}
            key={`${userId}:${type}:${range}`}
            onRetryStats={() => void stats.refetch()}
            stats={stats.data}
            statsError={Boolean(stats.error)}
            statsPending={stats.isLoading}
          />
        )}
      </QueryState>
      {insights.error && (
        <button className={styles.retry} onClick={() => void insights.refetch()} type="button">
          Try again
        </button>
      )}
    </div>
  );
}

export function InsightsReport({
  data,
  stats,
  statsPending = false,
  statsError = false,
  onRetryStats,
}: {
  data: InsightsResponse;
  onRetryStats?: () => void;
  stats?: StatsResponse;
  statsError?: boolean;
  statsPending?: boolean;
}) {
  const [selected, setSelected] = useState<null | string>(null);
  const [search, setSearch] = useState('');
  const [sort, setSort] = useState('time');
  const [limit, setLimit] = useState(12);
  const rows = useMemo(
    () =>
      [...data.data].sort(
        (a, b) => b.total_seconds - a.total_seconds || a.name.localeCompare(b.name)
      ),
    [data.data]
  );
  const ranks = useMemo(() => new Map(rows.map((row, index) => [row, index + 1])), [rows]);
  const colorFor = (row: (typeof rows)[number]) => COLORS[Math.min((ranks.get(row) ?? 1) - 1, 5)];
  const total = useMemo(() => rows.reduce((sum, row) => sum + row.total_seconds, 0), [rows]);
  const current = rows.find((row) => row.name === selected) ?? rows[0];
  const dimension = DIMENSIONS.find((item) => item.value === data.type)?.label ?? 'Entries';
  const top = rows.slice(0, 5);
  const other = useMemo(
    () => rows.slice(5).reduce((sum, row) => sum + row.total_seconds, 0),
    [rows]
  );
  const segments = [
    ...top.map((row, index) => ({
      name: row.name,
      seconds: row.total_seconds,
      color: COLORS[index],
    })),
    ...(other > 0 ? [{ name: 'Other', seconds: other, color: COLORS[5] }] : []),
  ];
  let offset = 0;
  const gradient = segments
    .map((segment) => {
      const from = offset;
      offset += percent(segment.seconds, total);
      return `${segment.color} ${from}% ${offset}%`;
    })
    .join(', ');
  const filtered = useMemo(() => {
    const query = search.toLowerCase();
    const matches = query ? rows.filter((row) => row.name.toLowerCase().includes(query)) : rows;
    if (sort === 'time') return matches;
    return [...matches].sort((a, b) => {
      if (sort === 'name') return a.name.localeCompare(b.name);
      if (sort === 'days') return b.days - a.days || b.total_seconds - a.total_seconds;
      if (sort === 'heartbeats') return b.heartbeats - a.heartbeats;
      return b.total_seconds - a.total_seconds;
    });
  }, [rows, search, sort]);
  const distributionLabel = segments
    .map((segment) => `${segment.name} ${percent(segment.seconds, total).toFixed(1)}%`)
    .join(', ');
  const stat = stats?.data;
  const unavailable = statsPending ? '…' : '—';
  const topThreeShare = percent(
    rows.slice(0, 3).reduce((sum, row) => sum + row.total_seconds, 0),
    total
  );
  const dailyPeak = Math.max(stat?.daily_average_seconds ?? 0, stat?.best_day?.total_seconds ?? 0);
  const measures = [
    {
      label: 'Editor-only activity',
      seconds: data.comparable_seconds,
      description: 'Excludes all AI Coding and can be zero despite measured activity.',
    },
    {
      label: 'Additional measured AI',
      seconds: data.ai_additional_seconds,
      description: 'AI time beyond editor-only activity.',
    },
    {
      label: 'Measured AI total',
      seconds: data.ai_measured_seconds,
      description: 'May overlap with editor-only activity.',
    },
  ];
  const measurePeak = Math.max(...measures.map((item) => item.seconds ?? 0));
  if (!current) return null;

  return (
    <div className={styles.report}>
      <div className={styles.period}>
        <span>
          <CalendarDays size={13} /> {dateLabel(data.start)} — {dateLabel(data.end)}
        </span>
        <span>
          {rows.length} {dimension.toLowerCase()} in view
        </span>
      </div>
      <MetricStrip
        aria-label="Period summary"
        metrics={[
          {
            label: 'Recorded time',
            value: formatDurationShort(total),
            hint: `Across ${dimension.toLowerCase()}`,
          },
          {
            label: 'Active days',
            value: stat ? (
              <Dial total={stat.days_included} value={stat.days_with_activity}>
                {stat.days_with_activity}
                <span className="text-muted-foreground text-sm font-normal">
                  / {stat.days_included}
                </span>
              </Dial>
            ) : (
              unavailable
            ),
            hint: 'Days with activity',
          },
          {
            label: 'Daily average',
            value: stat ? (
              <>
                {formatDurationShort(stat.daily_average_seconds)}
                {stat.best_day && <TimeBar total={dailyPeak} value={stat.daily_average_seconds} />}
              </>
            ) : (
              unavailable
            ),
            hint: 'Per active day',
          },
          {
            label: 'Busiest day',
            value: stat?.best_day ? (
              <>
                {formatDurationShort(stat.best_day.total_seconds)}
                <TimeBar
                  color="var(--chart-2)"
                  total={dailyPeak}
                  value={stat.best_day.total_seconds}
                />
              </>
            ) : (
              unavailable
            ),
            hint: stat?.best_day ? dateLabel(stat.best_day.date) : 'No recorded day available',
          },
        ]}
      />
      {statsError && (
        <p className={styles.notice}>
          Daily statistics could not load. Your breakdown is still available.{' '}
          {onRetryStats && (
            <button onClick={onRetryStats} type="button">
              Retry daily statistics
            </button>
          )}
        </p>
      )}
      <div className={styles.mainGrid}>
        <DashboardPanel id="insights.chart">
          <section className={styles.composition}>
            <div className={styles.sectionHeading}>
              <div>
                <h3>Where your time goes</h3>
              </div>
              <span className={styles.pill}>{dimension}</span>
            </div>
            <div className={styles.compositionBody}>
              <div className={styles.ringWrap}>
                <div
                  aria-label={`${dimension} distribution: ${distributionLabel}`}
                  className={styles.ring}
                  role="img"
                  style={{
                    background: total > 0 ? `conic-gradient(${gradient})` : 'var(--border)',
                  }}
                >
                  <div>
                    <span>TOTAL TIME</span>
                    <strong>{formatDurationShort(total)}</strong>
                    <small>
                      {rows.length} {dimension.toLowerCase()}
                    </small>
                  </div>
                </div>
                <span className={styles.chartCaption}>Share of recorded time</span>
              </div>
              <TimeView label="Top entries">
                <div className={styles.legend}>
                  {top.map((row, index) => (
                    <button
                      aria-pressed={current.name === row.name}
                      key={row.name}
                      onClick={() => setSelected(row.name)}
                      style={{ '--entry-color': COLORS[index] } as CSSProperties}
                      type="button"
                    >
                      <i />
                      <span>
                        <strong>{row.name}</strong>
                        <TimeBar color={COLORS[index]} total={total} value={row.total_seconds} />
                        <small className={visual.detail}>
                          {formatDurationShort(row.total_seconds)} ·{' '}
                          {percent(row.total_seconds, total).toFixed(1)}%
                        </small>
                      </span>
                      <ArrowUpRight size={14} />
                    </button>
                  ))}
                  {other > 0 && (
                    <div className={styles.other}>
                      <i style={{ background: COLORS[5] }} />
                      <span>
                        Other · {rows.length - 5} {rows.length === 6 ? 'entry' : 'entries'}
                        <TimeBar color={COLORS[5]} total={total} value={other} />
                        <strong className={visual.detail}>
                          {formatDurationShort(other)} · {percent(other, total).toFixed(1)}%
                        </strong>
                      </span>
                    </div>
                  )}
                  <p>Select an entry to inspect its time.</p>
                </div>
              </TimeView>
            </div>
            <div className={styles.compositionFooter}>
              <Layers3 size={14} />
              <span>
                Top {Math.min(3, rows.length)} account for{' '}
                <strong>{topThreeShare.toFixed(1)}%</strong> of recorded time.
              </span>
            </div>
          </section>
        </DashboardPanel>
        <aside aria-label="Selected insight" aria-live="polite" className={styles.spotlight}>
          <div className={styles.spotlightContent} key={current.name}>
            <span className={styles.eyebrow}>
              <span className={styles.liveDot} /> Selected
            </span>
            <h3>{current.name}</h3>
            <span className={styles.spotlightRank}>
              #{ranks.get(current)} in {dimension.toLowerCase()}
            </span>
            <strong className={styles.spotlightTime}>
              {formatDurationShort(current.total_seconds)}
            </strong>
            <span className={styles.spotlightCaption}>of your recorded activity</span>
            <div className={styles.shareLabel}>
              <span>Share of this view</span>
              <strong>{percent(current.total_seconds, total).toFixed(1)}%</strong>
            </div>
            <TimeBar color={colorFor(current)} total={total} value={current.total_seconds} />
            <dl>
              <div>
                <dt>Active days</dt>
                <dd>{current.days}</dd>
              </div>
              <div>
                <dt>Per active day</dt>
                <dd>
                  {current.days > 0
                    ? formatDurationShort(current.total_seconds / current.days)
                    : '—'}
                </dd>
              </div>
              <div>
                <dt>Heartbeats</dt>
                <dd>{current.heartbeats.toLocaleString()}</dd>
              </div>
            </dl>
            <p>
              Time describes where your attention went. It isn’t a measure of code quality or
              productivity.
            </p>
          </div>
        </aside>
      </div>
      <section className={styles.details}>
        <div className={styles.sectionHeading}>
          <div>
            <h3>Every entry</h3>
            <p>Select any row to inspect its time and activity.</p>
          </div>
          <div className={styles.tableTools}>
            <label className={styles.search}>
              <Search size={15} />
              <input
                aria-label="Search entries"
                onChange={(event) => {
                  setSearch(event.target.value);
                  setLimit(12);
                }}
                placeholder={`Find ${dimension.toLowerCase()}…`}
                value={search}
              />
            </label>
            <label className={styles.sort}>
              <ArrowDown size={13} />
              <select
                aria-label="Sort entries"
                onChange={(event) => {
                  setSort(event.target.value);
                  setLimit(12);
                }}
                value={sort}
              >
                <option value="time">Most time</option>
                <option value="days">Active days</option>
                <option value="heartbeats">Heartbeats</option>
                <option value="name">Name A–Z</option>
              </select>
            </label>
          </div>
        </div>
        <TimeView disabled={filtered.length === 0} label="Share of recorded time">
          <div className={styles.tableScroll}>
            <table>
              <thead>
                <tr>
                  <th>Rank / {dimension}</th>
                  <th>Recorded time</th>
                  <th>Share</th>
                  <th>Active days</th>
                  <th>Per active day</th>
                  <th>Heartbeats</th>
                </tr>
              </thead>
              <tbody>
                {filtered.slice(0, limit).map((row) => (
                  <tr data-selected={row.name === current.name} key={row.name}>
                    <td>
                      <button
                        aria-pressed={row.name === current.name}
                        onClick={() => setSelected(row.name)}
                        type="button"
                      >
                        <span className={styles.rank}>
                          {String(ranks.get(row)).padStart(2, '0')}
                        </span>
                        <span>{row.name}</span>
                        <ArrowUpRight size={13} />
                      </button>
                    </td>
                    <td>{formatDurationShort(row.total_seconds)}</td>
                    <td>
                      <div className={styles.tableShare}>
                        <span>{percent(row.total_seconds, total).toFixed(1)}%</span>
                        <TimeBar color={colorFor(row)} total={total} value={row.total_seconds} />
                      </div>
                    </td>
                    <td>{row.days}</td>
                    <td>{row.days ? formatDurationShort(row.total_seconds / row.days) : '—'}</td>
                    <td>{row.heartbeats.toLocaleString()}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </TimeView>
        {filtered.length === 0 && (
          <div className={styles.noMatches}>
            No entries match “{search}”.{' '}
            <button onClick={() => setSearch('')} type="button">
              Clear search
            </button>
          </div>
        )}
        <div className={styles.tableFooter}>
          <span>
            {Math.min(limit, filtered.length)} of {filtered.length} entries
          </span>
          {filtered.length > limit && (
            <button onClick={() => setLimit(limit + 12)} type="button">
              Show more <ArrowDown size={13} />
            </button>
          )}
          <span>Time is shown for the selected period.</span>
        </div>
      </section>
      <section className={styles.measurement}>
        <div>
          <h3>How these numbers are measured</h3>
          <p>
            Compare recorded activity with measured AI time. Missing measurements appear as
            unavailable.
          </p>
        </div>
        <TimeView
          disabled={measures.every((item) => item.seconds == null)}
          label="Compared on one scale"
        >
          <dl>
            {measures.map(({ label, seconds, description }, index) => (
              <div key={label}>
                <dt>{label}</dt>
                <dd>
                  {seconds == null ? (
                    'Unavailable'
                  ) : (
                    <>
                      <TimeBar
                        color={index === 0 ? 'var(--chart-2)' : 'var(--primary)'}
                        total={measurePeak}
                        value={seconds}
                      />
                      <span className={seconds > 0 ? visual.detail : undefined}>
                        {formatDurationShort(seconds)}
                      </span>
                    </>
                  )}
                </dd>
                <small>{description}</small>
              </div>
            ))}
          </dl>
        </TimeView>
      </section>
    </div>
  );
}
