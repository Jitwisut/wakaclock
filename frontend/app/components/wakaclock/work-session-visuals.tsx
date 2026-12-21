'use client';

import { memo } from 'react';

import { useActivePreset } from '@/components/active-theme';
import { NATIVE_LAYOUT_PRESET } from '@/components/wakaclock/layout-switch';
import type { WorkSessionReceipt } from '@/lib/wakaclock/work-sessions';

import styles from './work-session-visuals.module.css';

export function useCinemaSessions() {
  return useActivePreset() === NATIVE_LAYOUT_PRESET;
}

export function Meter({ value, peak }: { peak: number; value: null | number }) {
  if (value == null) return null;
  return (
    <span aria-hidden className={styles.track}>
      <span style={{ width: `${peak > 0 ? Math.min(100, (100 * value) / peak) : 0}%` }} />
    </span>
  );
}

export function TimeChart({ time }: { time: WorkSessionReceipt['time'] }) {
  const entries = [
    ['Human context in this window', time.human_context_seconds],
    ['Agent execution', time.agent_execution_seconds],
    ['Overlap', time.overlap_seconds],
    ['Combined observed activity', time.combined_observed_seconds],
  ] as const;
  const peak = Math.max(...entries.map(([, value]) => value ?? 0));
  return (
    <dl className={styles.times}>
      {entries.map(([name, value]) => (
        <div key={name}>
          <dt>{name}</dt>
          <dd>{value == null ? 'Not available' : `${value.toFixed(1)} seconds`}</dd>
          <dd>
            <Meter peak={peak} value={value} />
          </dd>
        </div>
      ))}
    </dl>
  );
}

type Change = { event_id: string; lines_added?: null | number; lines_deleted?: null | number };

// Keep the chart bounded even after multiple pages. Each column shows
// the largest recorded change in its group, never a sum of partial data.
const Wave = memo(function EventWave({ events }: { events: Change[] }) {
  const size = Math.ceil(events.length / 64);
  const peaks: Array<null | number> = [];
  events.forEach(({ lines_added: added, lines_deleted: deleted }, i) => {
    const group = Math.floor(i / size);
    if (added == null && deleted == null) peaks[group] ??= null;
    else peaks[group] = Math.max(peaks[group] ?? 0, added ?? 0, deleted ?? 0);
  });
  const max = Math.max(1, ...peaks.map((value) => value ?? 0));
  return (
    <div aria-hidden className={styles.wave}>
      {peaks.map((value, i) => (
        <i
          data-missing={value == null}
          key={events[i * size].event_id}
          style={{
            height: `${value == null ? 100 : 4 + (96 * value) / max}%`,
            flexGrow: Math.min(size, events.length - i * size),
          }}
        />
      ))}
    </div>
  );
});

export function EventTimeline({
  events,
  index,
  seek,
  more,
}: {
  events: Change[];
  index: number;
  more: boolean;
  seek: (index: number) => void;
}) {
  const count = events.length;
  const label = `Event ${index + 1} of ${count} loaded`;
  return (
    <div className={styles.timeline}>
      <div className={styles.caption}>
        <b>{label}</b>
        {more && <span>More available</span>}
      </div>
      <div className={styles.plot}>
        <Wave events={events} />
        <span
          aria-hidden
          className={styles.cursor}
          style={{ left: `${(100 * (index + 0.5)) / count}%` }}
        />
        <input
          aria-label="Seek loaded events"
          aria-valuetext={label}
          disabled={count === 1}
          max={count}
          min={1}
          onChange={(event) => seek(event.currentTarget.valueAsNumber - 1)}
          step={1}
          style={{
            width: `calc(${100 - 100 / count}% + 16px)`,
            left: `calc(${50 / count}% - 8px)`,
          }}
          type="range"
          value={index + 1}
        />
      </div>
      <p>
        Event order · Peak additions or deletions {count > 64 ? 'per group' : 'per event'} · Stripes
        indicate no line data.
      </p>
    </div>
  );
}
