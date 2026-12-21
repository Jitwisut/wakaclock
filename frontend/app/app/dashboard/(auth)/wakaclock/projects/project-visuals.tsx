'use client';

import * as React from 'react';

import Link from 'next/link';

import { formatDurationShort } from '@/lib/wakaclock/format';
import type { ProjectAnalyticsCard, ProjectAnalyticsDetailResponse } from '@/lib/wakaclock/types';

import styles from './project-visuals.module.css';

const colors = ['var(--primary)', '#7cb6ed', '#b09bed', '#ecac6e', '#4dc6cf'];

export function share(value: number, total: number) {
  if (
    !Number.isFinite(value) ||
    !Number.isFinite(total) ||
    total <= 0 ||
    value < 0 ||
    value > total
  ) {
    return null;
  }
  return (value / total) * 100;
}

export function TimeBar({
  percent,
  color = colors[0],
}: {
  color?: string;
  percent: null | number;
}) {
  if (percent === null || !Number.isFinite(percent) || percent < 0 || percent > 100) return null;
  return (
    <span aria-hidden className={styles.track}>
      <i style={{ width: `${percent}%`, backgroundColor: color }} />
    </span>
  );
}

function Ring({ stops, children }: { children: React.ReactNode; stops: string[] }) {
  const background =
    stops.length > 0 ? `conic-gradient(${stops.join(',')},var(--rest) 0)` : 'var(--rest)';
  return (
    <div className={styles.ring} style={{ background }}>
      <div>{children}</div>
    </div>
  );
}

export function projectHref(id: string, start: string, end: string) {
  return `/dashboard/wakaclock/projects/${encodeURIComponent(id)}?${new URLSearchParams({ start, end })}`;
}

export const ProjectDistribution = React.memo(function Distribution({
  items,
  total,
  count,
  start,
  end,
}: {
  count: number;
  end: string;
  items: Pick<ProjectAnalyticsCard, 'name' | 'project_id' | 'total_seconds'>[];
  start: string;
  total: number;
}) {
  const visible = items.slice(0, 5);
  const subtotal = visible.reduce((sum, item) => sum + item.total_seconds, 0);
  const valid = share(subtotal, total) !== null && visible.every((item) => item.total_seconds >= 0);
  const stops: string[] = [];
  let elapsed = 0;
  if (valid) {
    for (const [index, item] of visible.entries()) {
      const from = (elapsed / total) * 100;
      elapsed += item.total_seconds;
      stops.push(`${colors[index]} ${from}% ${(elapsed / total) * 100}%`);
    }
  }
  return (
    <section aria-label="Project time distribution" className={styles.panel}>
      <div className={styles.caption}>
        <h2>Time by project</h2>
        <span>
          {items.length} of {count} projects loaded
        </span>
      </div>
      <div className={styles.distribution}>
        <Ring stops={stops}>
          <strong>{Number.isFinite(total) ? formatDurationShort(total) : '—'}</strong>
          <span>All projects</span>
        </Ring>
        <div className={styles.legend}>
          {visible.map((item, index) => {
            const pct = valid ? share(item.total_seconds, total) : null;
            return (
              <Link
                className={styles.entry}
                href={projectHref(item.project_id, start, end)}
                key={item.project_id}
                prefetch={false}
              >
                <span title={item.name}>{item.name}</span>
                <b>{formatDurationShort(item.total_seconds)}</b>
                <small>{pct === null ? '—' : `${pct.toFixed(1)}%`}</small>
                <TimeBar color={colors[index]} percent={pct} />
              </Link>
            );
          })}
          {valid && total > subtotal && (
            <div className={styles.entry}>
              <span>Remaining time</span>
              <b>{formatDurationShort(total - subtotal)}</b>
              <small>{(((total - subtotal) / total) * 100).toFixed(1)}%</small>
              <TimeBar color="var(--rest)" percent={((total - subtotal) / total) * 100} />
            </div>
          )}
        </div>
      </div>
      <p className={styles.note}>
        {valid ? 'Shares use the full range total.' : 'Time split unavailable for this total.'}{' '}
        {items.length > 5 && 'Showing the first five in the selected order.'}{' '}
        {valid &&
          items.length < count &&
          total > subtotal &&
          'Remaining time includes projects not yet loaded.'}
      </p>
    </section>
  );
});

export function ProjectShare({
  summary,
  name,
  branch,
  days,
}: {
  branch: string;
  days: number;
  name: string;
  summary: ProjectAnalyticsDetailResponse['summary'];
}) {
  const pct = share(summary.project_seconds, summary.all_projects_seconds);
  return (
    <section aria-label="Project time share" className={styles.panel}>
      <div className={styles.detail}>
        <Ring stops={pct === null ? [] : [`var(--primary) 0 ${pct}%`]}>
          <strong>{pct === null ? '—' : `${pct.toFixed(1)}%`}</strong>
          <span>of range total</span>
        </Ring>
        <div className={styles.legend}>
          <h2>{name}</h2>
          <p className={styles.note}>
            {branch === 'all' ? 'All branches' : `Branch · ${branch}`} · Selected range
          </p>
          <div className={styles.caption}>
            <span>Project time</span>
            <b>
              {formatDurationShort(summary.project_seconds)} of{' '}
              {Number.isFinite(summary.all_projects_seconds)
                ? formatDurationShort(summary.all_projects_seconds)
                : 'Unavailable'}
            </b>
          </div>
          <div className={styles.caption}>
            <span>Active days</span>
            <b>
              {summary.active_days} of {days}
            </b>
          </div>
          <TimeBar color={colors[1]} percent={share(summary.active_days, days)} />
        </div>
      </div>
    </section>
  );
}
