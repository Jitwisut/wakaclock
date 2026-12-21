'use client';

import { createContext, type ReactNode, useContext } from 'react';

import { CreditCard, Layers3 } from 'lucide-react';

import { useActivePreset } from '@/components/active-theme';
import { NATIVE_LAYOUT_PRESET } from '@/components/wakaclock/layout-switch';
import { Tilt3D } from '@/components/wakaclock/tilt-3d';

import styles from './team-panels.module.css';

const Cinema = createContext(false);

export function TeamSurface({ children }: { children: ReactNode }) {
  const cinema = useActivePreset() === NATIVE_LAYOUT_PRESET;
  if (!cinema) return <Tilt3D>{children}</Tilt3D>;
  return (
    <Cinema.Provider value>
      <div className={styles.surface}>{children}</div>
    </Cinema.Provider>
  );
}

export function BillingHeading({ trial = false }: { trial?: boolean }) {
  const Icon = trial ? Layers3 : CreditCard;
  return useContext(Cinema) ? (
    <header className={styles.heading}>
      <Icon aria-hidden size={21} />
      <div>
        <h3>{trial ? 'Trial & seats' : 'Billing account'}</h3>
        <p>
          {trial
            ? 'Check trial eligibility and developer capacity.'
            : 'Review customer setup, checkout and subscription controls.'}
        </p>
      </div>
    </header>
  ) : null;
}

const colors = ['var(--primary)', '#79addc', '#ad94d9', '#d99e63', '#97a1ac'];

function Distribution({ title, entries }: { entries: [string, number][]; title: string }) {
  const total = entries.reduce((sum, [, count]) => sum + count, 0);
  if (!total) return null;
  let offset = 0;
  const stops = entries.map(([, count], i) => {
    const start = offset;
    offset += count;
    return `${colors[i]} ${(100 * start) / total}% ${(100 * offset) / total}%`;
  });
  return (
    <figure className={styles.chart}>
      <figcaption>{title}</figcaption>
      <div
        className={styles.ring}
        style={{ backgroundImage: `conic-gradient(${stops.join(',')})` }}
      >
        <strong>{total}</strong>
      </div>
      <dl>
        {entries.map(([label, count], i) => (
          <div key={label}>
            <dt>{label}</dt>
            <dd>
              <span aria-hidden>
                <i style={{ width: `${(100 * count) / total}%`, backgroundColor: colors[i] }} />
              </span>
              {count}
            </dd>
          </div>
        ))}
      </dl>
    </figure>
  );
}

export function TeamMix<T>({
  title,
  items,
  group,
  labels,
}: {
  group: (item: T) => string;
  items?: readonly T[];
  labels: Record<string, string>;
  title: string;
}) {
  if (!useContext(Cinema) || !items?.length) return null;
  const counts = new Map(Object.keys(labels).map((key) => [key, 0]));
  for (const item of items) {
    const key = group(item);
    const bucket = counts.has(key) ? key : 'other';
    counts.set(bucket, (counts.get(bucket) ?? 0) + 1);
  }
  return (
    <Distribution
      entries={Array.from(counts, ([key, count]) => [labels[key] ?? 'Other', count])}
      title={title}
    />
  );
}

export function TrialSeats({
  used,
  capacity,
  preview,
}: {
  capacity: null | number;
  preview: boolean;
  used: number;
}) {
  if (!useContext(Cinema) || !capacity || !Number.isSafeInteger(capacity) || capacity < 1) {
    return null;
  }
  const excess = used - capacity;
  return (
    <Distribution
      entries={[
        ['Within capacity', Math.min(capacity, used)],
        excess > 0 ? ['Over capacity', excess] : ['Unassigned', -excess],
      ]}
      title={`${preview ? 'Selected package · preview only' : 'Saved package'} · ${capacity} seats`}
    />
  );
}
