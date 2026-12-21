'use client';

import { useActivePreset } from '@/components/active-theme';
import { TimeBar } from '@/components/wakaclock/analytics/analytics-time-visuals';
import { NATIVE_LAYOUT_PRESET } from '@/components/wakaclock/layout-switch';
import { formatPresenceDuration } from '@/lib/presence/presence-status';
import type { PresenceHistoryItem } from '@/lib/wakaclock/types';

import styles from './presence-chrome.module.css';
import visual from './presence-visuals.module.css';

interface HistoryListProps {
  items: PresenceHistoryItem[];
  loading?: boolean;
}

/** Heartbeats outside any project arrive as an empty name; they are not a project. */
function projectNames(item: PresenceHistoryItem): string[] {
  return item.your_projects.filter((name) => name.trim().length > 0);
}

export function HistoryList({ items, loading = false }: HistoryListProps) {
  const cinema = useActivePreset() === NATIVE_LAYOUT_PRESET;
  if (loading) {
    return (
      <div className="flex flex-col gap-2" role="status">
        <span className="sr-only">Loading your co-working history…</span>
        <div className={`${styles.skeleton} h-14`} />
        <div className={`${styles.skeleton} h-14`} />
      </div>
    );
  }
  if (items.length === 0) {
    return (
      <p className={`${styles.faint} text-sm`}>
        No co-working sessions today. Share a pod with a teammate to start one.
      </p>
    );
  }
  const longest = cinema
    ? items.reduce((peak, item) => Math.max(peak, item.duration_seconds), 0)
    : 0;
  return (
    <div aria-label="Your co-working history" className="grid gap-2">
      {longest > 0 && <p className={visual.note}>Compared with the longest session shown</p>}
      {items.map((item) => (
        <article className={styles.historyItem} key={item.session_id}>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <p className="text-sm font-semibold">{item.room_name}</p>
            <span className={`${styles.status} ${styles.coding}`}>
              {formatPresenceDuration(item.duration_seconds)}
            </span>
          </div>
          {longest > 0 && (
            <div className={visual.session}>
              <TimeBar color="var(--pc-accent)" total={longest} value={item.duration_seconds} />
            </div>
          )}
          <p className={`${styles.faint} text-xs`}>
            {new Date(item.your_joined_at * 1000).toLocaleTimeString(undefined, {
              hour: '2-digit',
              minute: '2-digit',
            })}{' '}
            · {item.participants.map((participant) => participant.username).join(', ')}
          </p>
          {projectNames(item).length > 0 ? (
            <p className={`${styles.muted} text-xs`}>
              <span className="font-semibold">Your projects:</span> {projectNames(item).join(', ')}
            </p>
          ) : null}
        </article>
      ))}
    </div>
  );
}
