'use client';

import { type ReactNode, useState } from 'react';

import styles from './analytics-time-visuals.module.css';

function fraction(value: number, total: number) {
  const ratio = value / total;
  return total > 0 && Number.isFinite(ratio) ? Math.max(0, Math.min(1, ratio)) : 0;
}

/** Keep values in accessible names even when the panel is in graph view. */
export function TimeView({
  children,
  label,
  disabled = false,
}: {
  children: ReactNode;
  disabled?: boolean;
  label: string;
}) {
  const [visible, setVisible] = useState(false);
  if (disabled) return children;
  return (
    <div className={styles.view} data-values={visible}>
      <div className={styles.header}>
        <span>{label}</span>
        <button
          aria-checked={visible}
          aria-label={`Show times for ${label}`}
          onClick={() => setVisible(!visible)}
          role="switch"
          type="button"
        >
          <span aria-hidden className={styles.switch} />
          Show times
        </button>
      </div>
      {children}
    </div>
  );
}

export function TimeBar({
  value,
  total,
  color,
  fillClass,
}: {
  color?: string;
  fillClass?: string;
  total: number;
  value: number;
}) {
  return (
    <span aria-hidden className={styles.track}>
      <span
        className={fillClass}
        style={{ width: `${fraction(value, total) * 100}%`, backgroundColor: color }}
      />
    </span>
  );
}

export function Dial({
  value,
  total,
  children,
}: {
  children: ReactNode;
  total: number;
  value: number;
}) {
  return (
    <span className={styles.dial}>
      <svg aria-hidden viewBox="0 0 64 64">
        <circle cx="32" cy="32" r="26" stroke="var(--border)" />
        <circle
          cx="32"
          cy="32"
          pathLength="1"
          r="26"
          stroke="var(--primary)"
          strokeDasharray={`${fraction(value, total)} 1`}
          transform="rotate(-90 32 32)"
        />
      </svg>
      {children}
    </span>
  );
}
