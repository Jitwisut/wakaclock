'use client';

import * as React from 'react';

import { useQuery } from '@tanstack/react-query';

import { listOrganizationTeams } from '@/lib/wakaclock/endpoints-v2';
import { wakaclockKeys } from '@/lib/wakaclock/query-keys';
import { getTeamWorkItems } from '@/lib/wakaclock/team-endpoints';
import type { TeamWeeklyComparison, TeamWorkItem } from '@/lib/wakaclock/team-types';
import { useWakaclockUserStore } from '@/lib/wakaclock/user-store';

import styles from './team-activity.module.css';

const kinds = [
  ['all', 'All'],
  ['pull_request', 'Pull requests'],
  ['issue', 'Issues'],
] as const;
const statuses = ['Open', 'Merged', 'Closed', 'Other'] as const;
type Status = (typeof statuses)[number];
function statusOf(item: TeamWorkItem): Status {
  if (item.merged_at || item.state === 'merged') return 'Merged';
  if (item.state === 'open') return 'Open';
  return item.state === 'closed' ? 'Closed' : 'Other';
}

type Kind = (typeof kinds)[number][0];
const empty = (): Record<Status, number> => ({ Open: 0, Merged: 0, Closed: 0, Other: 0 });
function summarizeWork(items: TeamWorkItem[]) {
  const groups = { all: empty(), pull_request: empty(), issue: empty() };
  // One repository can be shared by several teams in the organization.
  const seen = new Set<string>();
  for (const item of items) {
    const id = `${item.repository_id}:${item.external_id}`;
    if (seen.has(id)) continue;
    seen.add(id);
    const status = statusOf(item);
    groups.all[status]++;
    if (item.kind === 'pull_request' || item.kind === 'issue') groups[item.kind][status]++;
  }
  return groups;
}

export function WorkChart({ items }: { items: TeamWorkItem[] }) {
  const [kind, setKind] = React.useState<Kind>('all');
  const counts = React.useMemo(() => summarizeWork(items), [items])[kind];
  const total = Object.values(counts).reduce((sum, value) => sum + value, 0);
  const rows = statuses.filter((status) =>
    status === 'Other'
      ? counts.Other > 0
      : status !== 'Merged' || kind !== 'issue' || counts.Merged > 0
  );
  let end = 0;
  const stops = rows.map((status) => {
    const start = end;
    end += total ? (counts[status] / total) * 100 : 0;
    return `var(--${status}) ${start}% ${end}%`;
  });
  return (
    <div className={styles.chart}>
      <div aria-label="Work type" className={styles.tabs} role="group">
        {kinds.map(([id, label]) => (
          <button aria-pressed={kind === id} key={id} onClick={() => setKind(id)} type="button">
            {label}
          </button>
        ))}
      </div>
      <div aria-live="polite" className={styles.plot}>
        {total ? (
          <>
            <div
              className={styles.ring}
              style={{ background: `conic-gradient(${stops.join(',')})` }}
            >
              <span>
                <strong>{total}</strong>
                {total === 1 ? 'item' : 'items'}
              </span>
            </div>
            <dl className={styles.rows}>
              {rows.map((status) => (
                <div key={status} style={{ '--tone': `var(--${status})` } as React.CSSProperties}>
                  <dt>{status}</dt>
                  <dd>
                    {counts[status]}
                    <span aria-hidden className={styles.track}>
                      <i style={{ width: `${(counts[status] / total) * 100}%` }} />
                    </span>
                  </dd>
                </div>
              ))}
            </dl>
          </>
        ) : (
          <p>No matching GitHub work in this selection.</p>
        )}
      </div>
      <p className={styles.note}>
        Current status of distinct items in up to 200 recent records. Includes open work and updates
        from the past 12 months.
      </p>
    </div>
  );
}

export function OrganizationActivity({ org }: { org: string }) {
  const user = useWakaclockUserStore((s) => s.userId) ?? '';
  const [team, setTeam] = React.useState<string>();
  const teams = useQuery({
    queryKey: wakaclockKeys.organizationTeams(user, org),
    queryFn: () => listOrganizationTeams(org),
    enabled: Boolean(user),
    retry: false,
  });
  const valid = !team || (!teams.isError && teams.data?.some((t) => t.id === team));
  const work = useQuery({
    queryKey: wakaclockKeys.teamWorkItems(user, org, team),
    queryFn: () => getTeamWorkItems(org, team),
    enabled: Boolean(user && valid),
    retry: false,
    gcTime: 0,
    staleTime: 0,
    refetchInterval: 30_000,
  });
  return (
    <section aria-label="Team activity" className={styles.card}>
      <header>
        <h3>GitHub activity</h3>
        <select
          aria-label="Activity team"
          onChange={(e) => setTeam(e.target.value || undefined)}
          value={team ?? ''}
        >
          <option value="">Organization (owner/admin)</option>
          {!valid && <option value={team}>Unavailable team</option>}
          {!teams.isError &&
            teams.data?.map((t) => (
              <option key={t.id} value={t.id}>
                {t.name}
              </option>
            ))}
        </select>
      </header>
      {teams.isError && (
        <button onClick={() => void teams.refetch()} type="button">
          Retry team list
        </button>
      )}
      {!valid || work.isError ? (
        <p role="status">
          Activity unavailable for this scope. Select a team you can access.{' '}
          {valid && (
            <button onClick={() => void work.refetch()} type="button">
              Retry
            </button>
          )}
        </p>
      ) : (
        <div aria-busy={work.isFetching} className={styles.body}>
          <WorkChart items={work.isFetching ? [] : (work.data ?? [])} key={team ?? ''} />
          {work.isFetching && <p role="status">Loading activity…</p>}
        </div>
      )}
    </section>
  );
}

export function WeekBars({ change }: { change: TeamWeeklyComparison['changes'][number] }) {
  const values = [change.baseline_value, change.followup_value];
  if (values.some((v) => !v?.trim() || !Number.isFinite(Number(v)) || Number(v) < 0)) return null;
  const max = Math.max(...values.map(Number));
  if (!max) return null;
  return (
    <div aria-hidden className={styles.pair}>
      {values.map((v, i) => (
        <span className={styles.track} key={i === 0 ? 'baseline' : 'followup'}>
          <i style={{ width: `${(Number(v) / max) * 100}%` }} />
        </span>
      ))}
    </div>
  );
}
