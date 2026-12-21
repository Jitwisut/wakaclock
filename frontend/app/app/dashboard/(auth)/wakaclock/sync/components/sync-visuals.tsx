import { TimeBar } from '@/components/wakaclock/analytics/analytics-time-visuals';
import type { DeliveryStatusResponse } from '@/lib/wakaclock/measurement-types';

import styles from './sync-visuals.module.css';

type Queues = DeliveryStatusResponse['devices'];

export function QueueOverview({ devices }: { devices: Queues }) {
  const total = devices.length;
  if (!total) return null;
  const empty = devices.filter((device) => device.pending === 0).length;
  const waiting = devices.filter((device) => device.pending != null && device.pending > 0).length;
  const groups = [
    { label: 'None waiting', count: empty, color: 'var(--clear)', start: 0 },
    { label: 'With backlog', count: waiting, color: 'var(--waiting)', start: empty },
    {
      label: 'Size unknown',
      count: total - empty - waiting,
      color: 'var(--missing)',
      start: empty + waiting,
    },
  ];
  return (
    <div className={styles.overview}>
      <div aria-hidden className={styles.ring}>
        <svg viewBox="0 0 100 100">
          {groups.map(
            (group) =>
              group.count > 0 && (
                <circle
                  cx="50"
                  cy="50"
                  fill="none"
                  key={group.label}
                  pathLength={total}
                  r="39"
                  stroke={group.color}
                  strokeDasharray={`${group.count} ${total}`}
                  strokeDashoffset={-group.start}
                  strokeWidth="14"
                  transform="rotate(-90 50 50)"
                />
              )
          )}
        </svg>
        <strong>{total}</strong>
      </div>
      <div className="min-w-0 flex-1">
        <h3 className="mb-2 text-sm font-medium">Reported queues</h3>
        <dl aria-label="Reported queues" className="grid gap-1.5 text-xs">
          {groups.map((group) => (
            <div className="flex items-center justify-between gap-2" key={group.label}>
              <dt className="text-muted-foreground flex items-center gap-2">
                <span aria-hidden className={styles.dot} style={{ backgroundColor: group.color }} />
                {group.label}
              </dt>
              <dd className="font-medium tabular-nums">{group.count}</dd>
            </div>
          ))}
        </dl>
      </div>
    </div>
  );
}

export function QueueBar({ device, peak }: { device: Queues[number]; peak: number }) {
  const { pending, dead_letter: failed } = device;
  return (
    <div className={styles.bar}>
      {pending == null ? (
        <span aria-hidden className={styles.missing} />
      ) : (
        <TimeBar color="var(--waiting)" total={peak} value={pending} />
      )}
      {failed == null && <p className="text-muted-foreground text-xs">Failure count unknown</p>}
      {failed != null && failed > 0 && (
        <p className="text-xs font-medium text-rose-700 dark:text-rose-300">
          {failed.toLocaleString()} failed to send
        </p>
      )}
    </div>
  );
}
