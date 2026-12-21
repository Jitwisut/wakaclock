'use client';

import { type ReactNode, useState } from 'react';

import { formatDurationShort } from '@/lib/wakaclock/format';

import styles from './overview-time-visuals.module.css';
import bars from './range-stats.module.css';

export function TimeGroup({ children, label }: { children: ReactNode; label: string }) {
  const [shown, setShown] = useState(false);
  return (
    <div className={styles.group} data-times={shown}>
      <div className={styles.header}>
        <span>{label}</span>
        <button
          aria-label={`${shown ? 'Hide' : 'Show'} times for ${label}`}
          aria-pressed={shown}
          onClick={() => setShown(!shown)}
          type="button"
        >
          {shown ? 'Hide times' : 'Show times'}
        </button>
      </div>
      {children}
    </div>
  );
}

export function TimeBar({
  value,
  max,
  blue = false,
}: {
  blue?: boolean;
  max: number;
  value: number;
}) {
  const ratio = max > 0 && Number.isFinite(value / max) ? Math.min(1, Math.max(0, value / max)) : 0;
  return (
    <div aria-hidden className={bars.track}>
      <div className={blue ? bars.blue : bars.green} style={{ width: `${ratio * 100}%` }} />
    </div>
  );
}

export function TimeRow({
  label,
  seconds,
  primary,
  max,
  blue,
}: {
  blue?: boolean;
  label: ReactNode;
  max: number;
  primary?: boolean;
  seconds: number;
}) {
  return (
    <div className={styles.row}>
      <div className={styles.caption}>
        <div>{label}</div>
        <span className={primary ? 'font-display text-xl tabular-nums' : styles.detail}>
          {formatDurationShort(seconds)}
        </span>
      </div>
      <TimeBar blue={blue} max={max} value={seconds} />
    </div>
  );
}

export function TimeComparison({
  items,
  label,
}: {
  items: { blue?: boolean; label: string; primary?: boolean; seconds: number }[];
  label: string;
}) {
  const max = Math.max(0, ...items.map((item) => item.seconds));
  return (
    <TimeGroup label={label}>
      <div aria-label={label} className="grid gap-4" role="group">
        {items.map((item) => (
          <TimeRow key={item.label} {...item} max={max} />
        ))}
      </div>
    </TimeGroup>
  );
}
