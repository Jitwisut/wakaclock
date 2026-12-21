import { useActivePreset } from '@/components/active-theme';
import { TimeBar } from '@/components/wakaclock/analytics/analytics-time-visuals';
import { NATIVE_LAYOUT_PRESET } from '@/components/wakaclock/layout-switch';
import type { ReplayEvent } from '@/lib/wakaclock/analytics';
import { formatDurationShort } from '@/lib/wakaclock/format';
import type { ProjectAnalyticsCard } from '@/lib/wakaclock/types';

import styles from './mission-visuals.module.css';

const PRIMARY = 'var(--primary)';
export function useCinema() {
  return useActivePreset() === NATIVE_LAYOUT_PRESET;
}

type Project = Pick<ProjectAnalyticsCard, 'name' | 'project_id' | 'total_seconds'>;

export function ProjectChart({
  items,
  selected,
  more,
  onSelect,
}: {
  items: Project[];
  more: boolean;
  onSelect: (id: string) => void;
  selected: string;
}) {
  const ranked = [...items].sort((a, b) => b.total_seconds - a.total_seconds);
  const peak = ranked[0]?.total_seconds ?? 0;
  const rows = ranked.slice(0, 5);
  const current = ranked.find((item) => item.project_id === selected);
  if (current && !rows.includes(current)) rows.push(current);
  return (
    <section aria-label="Project activity" className={styles.projects}>
      <div className={styles.heading}>
        <h2>Project activity</h2>
        {selected && (
          <button onClick={() => onSelect('')} type="button">
            Clear project
          </button>
        )}
      </div>
      {items.length === 0 ? (
        <p>No projects reported for this period.</p>
      ) : (
        <>
          <p className={styles.note}>
            {rows.length} of {items.length} loaded projects · relative to the longest coding time.
            Select a bar to filter.
          </p>
          {more && <p className={styles.note}>More projects exist outside this list.</p>}
          <div className={styles.ranking}>
            {rows.map((item) => (
              <button
                aria-label={`${item.name} ${formatDurationShort(item.total_seconds)}`}
                aria-pressed={selected === item.project_id}
                key={item.project_id}
                onClick={() => onSelect(selected === item.project_id ? '' : item.project_id)}
                type="button"
              >
                <span title={item.name}>{item.name}</span>
                <TimeBar
                  color={item.project_id === selected ? PRIMARY : '#479ac9'}
                  total={peak}
                  value={item.total_seconds}
                />
                <span>{formatDurationShort(item.total_seconds)}</span>
              </button>
            ))}
          </div>
        </>
      )}
    </section>
  );
}

export function ActivityBars({
  observed,
  human,
  ai,
}: {
  ai?: number;
  human?: number;
  observed?: number;
}) {
  const rows = [
    { label: 'Observed coding activity', value: observed, color: PRIMARY },
    { label: 'Human-attributed activity', value: human, color: '#479ac9' },
    { label: 'AI-attributed activity', value: ai, color: '#a389e7' },
  ];
  const max = Math.max(...rows.map((row) => row.value ?? 0));
  return (
    <div className={styles.bars}>
      {rows.map(({ label, value, color }) => (
        <div key={label}>
          <div className={styles.reading}>
            <span>{label}</span>
            <strong>{value == null ? 'Unavailable' : formatDurationShort(value)}</strong>
          </div>
          {value != null && <TimeBar color={color} total={max} value={value} />}
        </div>
      ))}
      <p className={styles.note}>Same scale · activity can overlap. Compare the bars separately.</p>
    </div>
  );
}

export function CheckChart({ events }: { events: ReplayEvent[] }) {
  const checks = [
    { kind: 'ci_success', label: 'Passed', color: PRIMARY },
    { kind: 'ci_failure', label: 'Failed', color: '#e16775' },
    { kind: 'ci_cancelled', label: 'Cancelled', color: 'var(--muted-foreground)' },
  ].map((check) => ({
    ...check,
    count: events.filter((event) => event.kind === check.kind).length,
  }));
  const total = checks.reduce((sum, check) => sum + check.count, 0);
  if (!total) return <p className={styles.note}>No confirmed CI checks in this selection.</p>;
  return (
    <div className={styles.checks}>
      <div aria-hidden className={styles.stack}>
        {checks.map((check) => (
          <span key={check.kind} style={{ flexGrow: check.count, background: check.color }} />
        ))}
      </div>
      <ul>
        {checks.map((check) => (
          <li key={check.kind}>
            <i style={{ background: check.color }} />
            {check.label} <strong>{check.count}</strong>
          </li>
        ))}
      </ul>
    </div>
  );
}

export function CohortBars({
  stats,
}: {
  stats: { completed: number; eligible: number; priced: number; received: number };
}) {
  return (
    <div className={styles.bars}>
      {[
        {
          label: 'Reported completed outcomes',
          value: stats.completed,
          total: stats.eligible,
          color: PRIMARY,
        },
        {
          label: 'Events with estimated cost',
          value: stats.priced,
          total: stats.received,
          color: '#479ac9',
        },
      ].map(({ label, value, total, color }) => (
        <div key={label}>
          <div className={styles.reading}>
            <span>{label}</span>
            <strong>{total ? `${value} / ${total}` : 'Unavailable'}</strong>
          </div>
          {total > 0 && <TimeBar color={color} total={total} value={value} />}
        </div>
      ))}
    </div>
  );
}
