'use client';

import { type ReactNode, useId, useState } from 'react';

import { Button } from '@/components/ui/button';
import { EvidenceSplitPanel } from '@/components/wakaclock/evidence-split';
import { formatDurationShort } from '@/lib/wakaclock/format';
import type { StatsBreakdownItem, StatsData } from '@/lib/wakaclock/types';

import styles from './range-stats.module.css';

// One sector per included day for short ranges. The count gives no dates or
// ordering, so the dial represents a proportion, never a calendar or a streak.
function DaysDial({ active, days }: { active: number; days: number }) {
  const face = useId();
  const compact = days >= 100;
  const fraction = days > 0 ? Math.min(1, active / days) : 0;
  const segmented = days > 1 && days <= 31;
  const count = segmented ? days : 1;
  const step = 100 / count;
  const gap = segmented ? Math.min(0.95, step * 0.16) : 0;
  const sectors = Array.from({ length: count }, (_, i) => (
    <circle
      cx="100"
      cy="100"
      fill="none"
      key={i}
      pathLength="100"
      r="74"
      stroke={segmented && i < active ? 'var(--primary)' : 'var(--base-700)'}
      strokeDasharray={`${step - gap} 100`}
      strokeDashoffset={-i * step - gap / 2}
      strokeWidth="22"
    />
  ));
  return (
    <figure className={styles.dial} data-compact={compact}>
      <svg aria-hidden="true" viewBox="0 0 200 168">
        <g transform="translate(0 4) scale(1 .76) rotate(-90 100 100)">
          <circle
            cx="100"
            cy="100"
            fill="none"
            pathLength="120"
            r="94"
            stroke="var(--base-600)"
            strokeDasharray=".2 .8"
            strokeWidth="4"
          />
          <defs>
            <g id={face}>
              {sectors}
              {!segmented && fraction > 0 && (
                <circle
                  cx="100"
                  cy="100"
                  fill="none"
                  pathLength="100"
                  r="74"
                  stroke="var(--primary)"
                  strokeDasharray={`${fraction * 100} 100`}
                  strokeWidth="22"
                />
              )}
            </g>
          </defs>
          <g className={styles.edge}>
            <use href={`#${face}`} x="-10" />
            <use href={`#${face}`} x="-5" />
          </g>
          <use href={`#${face}`} />
        </g>
      </svg>
      <figcaption>
        <span className="font-display">
          {active}
          <small>/{days}</small>
        </span>
        Days active
      </figcaption>
    </figure>
  );
}

function TimeBar({
  label,
  seconds,
  scale,
  text,
  show,
  secondary = false,
}: {
  label: string;
  scale: number;
  secondary?: boolean;
  seconds: number;
  show: boolean;
  text: string;
}) {
  const width = scale > 0 ? Math.min(100, (seconds / scale) * 100) : 0;
  return (
    <div className={styles.row} title={`${label} · ${text}`}>
      <div className={styles.caption}>
        <span>{label}</span>
        <span className={styles.value} data-hidden={!show}>
          {text}
        </span>
      </div>
      <div aria-hidden="true" className={styles.track}>
        <div
          className={secondary ? styles.blue : styles.green}
          style={{ width: `${width}%`, minWidth: width > 0 ? 3 : 0 }}
        />
      </div>
    </div>
  );
}

function Ranking({ items, show }: { items: StatsBreakdownItem[]; show: boolean }) {
  const rows = [...items].sort((a, b) => b.total_seconds - a.total_seconds).slice(0, 8);
  return (
    <div className={styles.ranking}>
      {rows.map((item) => (
        <TimeBar
          key={item.name}
          label={item.name}
          scale={rows[0].total_seconds}
          seconds={item.total_seconds}
          show={show}
          text={formatDurationShort(item.total_seconds)}
        />
      ))}
    </div>
  );
}

export function VisualStats({
  breakdowns,
  stats,
}: {
  breakdowns: (chart: (items: StatsBreakdownItem[]) => ReactNode) => ReactNode;
  stats: StatsData;
}) {
  const [show, setShow] = useState(false);
  const measured = stats.active_coverage === 'measured';
  const best = stats.best_day;
  const scale = Math.max(stats.daily_average_seconds, best?.total_seconds ?? 0);
  return (
    <div className={styles.panel}>
      <div className={styles.head}>
        <div>
          <div className="cinema-label">{measured ? 'Active coding' : 'Total'}</div>
          <div className={`font-display ${styles.total}`}>
            {measured ? formatDurationShort(stats.active_seconds ?? 0) : stats.text}
          </div>
        </div>
        <Button
          aria-expanded={show}
          onClick={() => setShow(!show)}
          size="sm"
          type="button"
          variant="outline"
        >
          {show ? 'Hide times' : 'Show times'}
        </Button>
      </div>
      {measured && (
        <p className={show ? styles.note : 'sr-only'}>WakaTime-compatible: {stats.text}</p>
      )}
      <div className={styles.summary}>
        <DaysDial active={stats.days_with_activity} days={stats.days_included} />
        <div className={styles.comparison}>
          <div className="cinema-label">WakaTime-compatible</div>
          <TimeBar
            label="Daily average"
            scale={scale}
            seconds={stats.daily_average_seconds}
            show={show}
            text={stats.daily_average_text}
          />
          {best ? (
            <div>
              <TimeBar
                label="Best day"
                scale={scale}
                secondary
                seconds={best.total_seconds}
                show={show}
                text={best.text}
              />
              <p className={show ? styles.note : 'sr-only'}>{best.date}</p>
            </div>
          ) : (
            <p>Best day —</p>
          )}
        </div>
      </div>
      {breakdowns((items) => (
        <Ranking items={items} show={show} />
      ))}
      {stats.evidence && (
        <details className={styles.evidence}>
          <summary>Evidence and attribution</summary>
          <EvidenceSplitPanel evidence={stats.evidence} />
        </details>
      )}
    </div>
  );
}
