import { memo } from 'react';

import { TimeBar } from '@/components/wakaclock/analytics/analytics-time-visuals';
import {
  PRESENCE_STATES,
  PRESENCE_STATUS,
  type PresenceCounts,
} from '@/lib/presence/presence-status';

import styles from './presence-visuals.module.css';

export const RoomRing = memo(function LiveDistribution({ coding, idle, offline }: PresenceCounts) {
  const total = coding + idle + offline;
  const counts = { coding, idle, offline };
  const offsets = { coding: 0, idle: coding, offline: coding + idle };
  if (!total) return null;
  return (
    <div className={styles.live}>
      <div
        aria-label={PRESENCE_STATES.map(
          (state) => `${counts[state]} ${PRESENCE_STATUS[state].label.toLowerCase()}`
        ).join(', ')}
        className={styles.dial}
        role="img"
      >
        <svg aria-hidden viewBox="0 0 100 100">
          {PRESENCE_STATES.map(
            (state) =>
              counts[state] > 0 && (
                <circle
                  cx="50"
                  cy="50"
                  fill="none"
                  key={state}
                  pathLength={total}
                  r="39"
                  stroke={`var(--pc-${state})`}
                  strokeDasharray={`${counts[state]} ${total}`}
                  strokeDashoffset={-offsets[state]}
                  strokeWidth="14"
                  transform="rotate(-90 50 50)"
                />
              )
          )}
        </svg>
        <strong aria-hidden>{total}</strong>
        <span>In room</span>
      </div>
      <dl className={styles.legend}>
        {PRESENCE_STATES.map((state) => (
          <div key={state}>
            <dt>
              <span
                aria-hidden
                className={styles.key}
                style={{ backgroundColor: `var(--pc-${state})` }}
              />
              {PRESENCE_STATUS[state].label}
              <small>{PRESENCE_STATUS[state].description}</small>
            </dt>
            <dd>{counts[state]}</dd>
          </div>
        ))}
      </dl>
    </div>
  );
});

export function Comparison({
  current,
  previous,
  days,
}: {
  current: number;
  days: boolean;
  previous?: number;
}) {
  const scale = days ? 7 : Math.max(current, previous ?? 0);
  return (
    <div className={styles.pair}>
      <TimeBar color="var(--pc-coding)" total={scale} value={current} />
      {previous !== undefined && (
        <TimeBar color="var(--pc-accent)" total={scale} value={previous} />
      )}
    </div>
  );
}
