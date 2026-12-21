'use client';

import * as React from 'react';

import { format, parseISO } from 'date-fns';
import { CalendarIcon } from 'lucide-react';
import { AnimatePresence, motion } from 'motion/react';

import { Button } from '@/components/ui/button';
import { Calendar } from '@/components/ui/calendar';
import { Card } from '@/components/ui/card';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { WakaclockPageHeader } from '@/components/wakaclock/page-header';
import { useReducedMotion } from '@/hooks/use-reduced-motion';
import { cn } from '@/lib/utils';
import { bucketHeartbeatCounts, type HeartbeatSummary } from '@/lib/wakaclock/heartbeat-stats';
import type { HeartbeatItem } from '@/lib/wakaclock/types';

import styles from '../heartbeats.module.css';

import { SendHeartbeatDialog } from './send-heartbeat-dialog';

const BUCKET_MINUTES = 5;
const W = 1000;
const H = 190;
const TOP = 14;
const BASE = H - 16;
const HOUR_TICKS = [0, 3, 6, 9, 12, 15, 18, 21, 24];

export function formatClock(epochSeconds: number, withSeconds = false) {
  return new Date(epochSeconds * 1000).toLocaleTimeString([], {
    hour: '2-digit',
    hour12: false,
    minute: '2-digit',
    ...(withSeconds ? { second: '2-digit' } : {}),
  });
}

function formatMinute(minuteOfDay: number) {
  const h = Math.floor(minuteOfDay / 60) % 24;
  const m = minuteOfDay % 60;
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`;
}

function formatAgo(seconds: number) {
  if (seconds < 5) return 'just now';
  if (seconds < 60) return `${Math.floor(seconds)}s ago`;
  if (seconds < 3600) return `${Math.floor(seconds / 60)}m ago`;
  return `${Math.floor(seconds / 3600)}h ago`;
}

function useNow(enabled: boolean) {
  const [now, setNow] = React.useState(() => Date.now());
  React.useEffect(() => {
    if (!enabled) return;
    setNow(Date.now());
    const id = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(id);
  }, [enabled]);
  return now;
}

function tickAlign(hour: number) {
  if (hour === 0) return 'translate-x-0';
  if (hour === 24) return '-translate-x-full';
  return '-translate-x-1/2';
}

function signalLabel(isToday: boolean, isLive: boolean) {
  if (!isToday) return 'Recorded signal';
  return isLive ? 'Live signal' : 'Listening';
}

// Horizontal tangents keep the curve between adjacent counts, including quiet intervals.
type TracePoint = [number, number];
function smoothPath(points: [TracePoint, ...TracePoint[]]) {
  if (points.length === 1) return `M${points[0][0]},${points[0][1]}`;
  let d = `M${points[0][0].toFixed(1)},${points[0][1].toFixed(1)}`;
  for (let i = 0; i < points.length - 1; i += 1) {
    const [x, y] = points[i];
    const [nextX, nextY] = points[i + 1];
    const mid = ((x + nextX) / 2).toFixed(1);
    d += ` C${mid},${y.toFixed(1)} ${mid},${nextY.toFixed(1)} ${nextX.toFixed(1)},${nextY.toFixed(1)}`;
  }
  return d;
}

interface PulseTraceProps {
  beat: number;
  buckets: number[];
  nowMinute: null | number;
  partial: boolean;
}

const PulseTrace = React.memo(function DensityTrace({
  buckets,
  nowMinute,
  beat,
  partial,
}: PulseTraceProps) {
  const reduced = useReducedMotion();
  const [hover, setHover] = React.useState<null | number>(null);
  const n = buckets.length;
  const max = Math.max(1, ...buckets);
  const lastIndex =
    nowMinute === null ? n - 1 : Math.min(n - 1, Math.floor(nowMinute / BUCKET_MINUTES));

  const { area, line, tip, bands } = React.useMemo(() => {
    // Five-minute daily buckets and the current clock always include bucket zero.
    // Carry that invariant in the type instead of rendering an impossible empty trace.
    const points: [TracePoint, ...TracePoint[]] = [
      [W / (2 * n), BASE - Math.sqrt(buckets[0] / max) * (BASE - TOP)],
    ];
    for (let i = 1; i <= lastIndex; i += 1) {
      // Square-root scale keeps a quiet five minutes visible next to a busy one.
      const y = BASE - Math.sqrt(buckets[i] / max) * (BASE - TOP);
      points.push([((i + 0.5) / n) * W, y]);
    }
    // Group the density strip by intensity to keep the SVG node count fixed.
    const paths = ['', '', '', '', ''];
    for (let i = 0; i <= lastIndex; i += 1) {
      if (!buckets[i]) continue;
      const level = Math.ceil(Math.sqrt(buckets[i] / max) * paths.length) - 1;
      paths[level] += `M${((i * W) / n).toFixed(2)} 185h${(W / n).toFixed(2)}`;
    }
    const linePath = smoothPath(points);
    const first = points[0];
    const last = points[points.length - 1];
    return {
      bands: paths.map((path, index) => ({ path, opacity: (index + 1) / paths.length })),
      area: `${linePath} L${last[0]},${BASE} L${first[0]},${BASE} Z`,
      line: linePath,
      tip: last,
    };
  }, [buckets, lastIndex, max, n]);

  const peakIndex = buckets.indexOf(Math.max(...buckets));

  function onPointerMove(event: React.PointerEvent<HTMLDivElement>) {
    const rect = event.currentTarget.getBoundingClientRect();
    const fraction = (event.clientX - rect.left) / rect.width;
    const index = Math.max(0, Math.min(n - 1, Math.floor(fraction * n)));
    setHover(index > lastIndex ? null : index);
  }

  const nowX = (tip[0] / W) * 100;
  const hoverCount = hover === null ? 0 : buckets[hover];

  return (
    <div className="relative">
      <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
        <h2 className="font-semibold">Activity density</h2>
        <span className="text-muted-foreground flex items-center gap-2">
          {buckets[peakIndex] ? (
            <>
              Quiet <span className={styles.scale} /> Peak {max.toLocaleString()} / 5 min
            </>
          ) : (
            'No events loaded'
          )}
        </span>
      </div>
      <p className="text-muted-foreground mt-1 mb-2 text-xs">
        Heartbeats per 5 min · square-root scale · event counts only
      </p>
      <div
        aria-label={`Heartbeats in ${BUCKET_MINUTES}-minute buckets. Busiest bucket ${formatMinute(
          peakIndex * BUCKET_MINUTES
        )} with ${buckets[peakIndex]} heartbeats.`}
        className="relative h-[150px] cursor-crosshair touch-pan-y sm:h-[190px]"
        onPointerCancel={() => setHover(null)}
        onPointerDown={onPointerMove}
        onPointerLeave={(event) => {
          if (event.pointerType !== 'touch') setHover(null);
        }}
        onPointerMove={onPointerMove}
        role="img"
      >
        <svg
          aria-hidden="true"
          className="absolute inset-0 size-full overflow-visible"
          preserveAspectRatio="none"
          viewBox={`0 0 ${W} ${H}`}
        >
          <defs>
            <linearGradient id="hb-area" x1="0" x2="0" y1="0" y2="1">
              <stop stopColor="var(--pulse-high)" stopOpacity=".45" />
              <stop offset="100%" stopColor="var(--pulse-low)" stopOpacity=".04" />
            </linearGradient>
            <linearGradient id="hb-line" x1="0" x2="0" y1="0" y2="1">
              <stop stopColor="var(--pulse-high)" />
              <stop offset="100%" stopColor="var(--pulse-low)" />
            </linearGradient>
          </defs>
          {[0.25, 0.5, 0.75, 1].map((level) => (
            <line
              key={level}
              opacity=".55"
              stroke="var(--border)"
              x1={0}
              x2={W}
              y1={BASE - level * (BASE - TOP)}
              y2={BASE - level * (BASE - TOP)}
            />
          ))}
          <line
            stroke="var(--border)"
            strokeDasharray="2 6"
            vectorEffect="non-scaling-stroke"
            x1="0"
            x2={W}
            y1={BASE}
            y2={BASE}
          />
          <path d={area} fill="url(#hb-area)" />
          <path
            d={line}
            fill="none"
            opacity=".2"
            stroke="var(--pulse-low)"
            strokeWidth={4}
            transform="translate(0 2)"
            vectorEffect="non-scaling-stroke"
          />
          <path
            d={line}
            fill="none"
            stroke={buckets[peakIndex] ? 'url(#hb-line)' : 'var(--border)'}
            strokeLinecap="round"
            strokeLinejoin="round"
            strokeWidth={2}
            vectorEffect="non-scaling-stroke"
          />
          <rect fill="var(--muted)" height={8} width={W} y={181} />
          {bands.map(
            ({ path, opacity }) =>
              path && (
                <path
                  d={path}
                  key={opacity}
                  stroke="var(--pulse-high)"
                  strokeOpacity={opacity}
                  strokeWidth={8}
                />
              )
          )}
        </svg>
        {nowMinute !== null && (
          <>
            {/* Leading edge of the trace: the latest bucket (or "now" on today). */}
            <div
              aria-hidden="true"
              className="pointer-events-none absolute"
              style={{ left: `${nowX}%`, top: `${(tip[1] / H) * 100}%` }}
            >
              <span className="absolute -translate-x-1/2 -translate-y-1/2">
                <span className="block size-2.5 rounded-full bg-[oklch(0.93_0.16_140)] shadow-[0_0_14px_oklch(0.86_0.17_158)]" />
              </span>
              <AnimatePresence>
                {!reduced && beat > 0 && (
                  <motion.span
                    animate={{ opacity: 0, scale: 5 }}
                    className="absolute size-2.5 -translate-x-1/2 -translate-y-1/2 rounded-full border border-[oklch(0.86_0.17_158)]"
                    exit={{ opacity: 0 }}
                    initial={{ opacity: 0.9, scale: 1 }}
                    key={beat}
                    transition={{ duration: 1.4, ease: 'easeOut' }}
                  />
                )}
              </AnimatePresence>
            </div>
          </>
        )}
        {nowMinute !== null && (
          <div
            aria-hidden="true"
            className="pointer-events-none absolute inset-y-0 w-px bg-gradient-to-b from-transparent via-[oklch(0.86_0.17_158/0.45)] to-transparent"
            style={{ left: `${nowX}%` }}
          />
        )}

        {hover !== null && (
          <div
            aria-hidden="true"
            className="pointer-events-none absolute inset-y-0"
            style={{ left: `${((hover + 0.5) / n) * 100}%` }}
          >
            <div className="bg-foreground/25 absolute inset-y-0 w-px" />
            <div
              className={cn(
                'bg-popover text-popover-foreground absolute top-0 w-max max-w-28 rounded-lg border px-2.5 py-1.5 text-[11px] leading-tight shadow-md',
                hover > n * 0.5 ? 'right-2' : 'left-2'
              )}
            >
              <div className="text-muted-foreground tabular-nums">
                {formatMinute(hover * BUCKET_MINUTES)}–{formatMinute((hover + 1) * BUCKET_MINUTES)}
              </div>
              <div className="font-medium">
                {hoverCount} heartbeat{hoverCount === 1 ? '' : 's'}
                {partial && ' loaded'}
              </div>
            </div>
          </div>
        )}
      </div>

      <div
        aria-hidden="true"
        className="text-muted-foreground relative mt-2 h-4 text-[10px] tabular-nums"
      >
        {HOUR_TICKS.map((hour) => (
          <span
            className={cn('absolute', tickAlign(hour), hour % 6 !== 0 && 'hidden sm:inline')}
            key={hour}
            style={{ left: `${(hour / 24) * 100}%` }}
          >
            {String(hour).padStart(2, '0')}:00
          </span>
        ))}
      </div>
    </div>
  );
});

interface PulseMonitorProps {
  beat: number;
  date: string;
  isToday: boolean;
  onDateChange: (date: string) => void;
  rows: readonly HeartbeatItem[];
  summary: HeartbeatSummary;
  timezone: null | string;
  total: number;
}

export function PulseMonitor({
  beat,
  date,
  isToday,
  onDateChange,
  rows,
  summary,
  timezone,
  total,
}: PulseMonitorProps) {
  const now = useNow(isToday);
  const buckets = React.useMemo(() => bucketHeartbeatCounts(rows, BUCKET_MINUTES), [rows]);
  const hourly = React.useMemo(() => bucketHeartbeatCounts(rows, 60), [rows]);
  const peakHour = hourly.indexOf(Math.max(...hourly));
  const nowDate = new Date(now);
  const nowMinute = isToday ? nowDate.getHours() * 60 + nowDate.getMinutes() : null;
  const sinceLast = summary.lastTime === null ? null : Math.max(0, now / 1000 - summary.lastTime);
  const isLive = isToday && sinceLast !== null && sinceLast < 180;

  return (
    <div className="flex flex-col gap-5">
      <WakaclockPageHeader
        actions={
          <>
            <Popover>
              <PopoverTrigger asChild>
                <Button className="gap-1.5" size="sm" variant="outline">
                  <CalendarIcon className="size-3.5" />
                  {format(parseISO(date), 'MMM d, yyyy')}
                </Button>
              </PopoverTrigger>
              <PopoverContent align="end" className="w-auto p-0">
                <Calendar
                  defaultMonth={parseISO(date)}
                  mode="single"
                  onSelect={(d) => onDateChange(format(d, 'yyyy-MM-dd'))}
                  required
                  selected={parseISO(date)}
                />
              </PopoverContent>
            </Popover>
            <SendHeartbeatDialog date={date} timezone={timezone} />
          </>
        }
        description="Every heartbeat your editors and agents sent, as it arrives."
        title="Heartbeats"
      />
      <Card
        aria-label="Heartbeat pulse"
        className={cn(styles.monitor, styles.pulse, 'gap-0 px-5 py-5')}
        role="region"
      >
        <div className="flex flex-wrap items-end justify-between gap-x-10 gap-y-5">
          <div>
            <p className="text-muted-foreground flex items-center gap-2 text-xs">
              <span
                aria-hidden="true"
                className={cn(styles.livePip, !isLive && styles.livePipIdle)}
              />
              {signalLabel(isToday, isLive)}
              {timezone && <span>· {timezone}</span>}
            </p>
            <div className={cn(styles.bigNumber, 'mt-2')}>{total.toLocaleString()}</div>
            <p className="text-muted-foreground mt-1 text-sm">
              heartbeats recorded on{' '}
              <span className="text-foreground">{format(parseISO(date), 'EEEE, MMMM d')}</span>
            </p>
          </div>
          <dl className="bg-border grid grid-cols-2 gap-px overflow-hidden rounded-lg border sm:grid-cols-4">
            <div className="bg-card px-3 py-2">
              <dt className="text-muted-foreground text-xs">First</dt>
              <dd className="text-sm font-semibold tabular-nums">
                {summary.firstTime === null ? '—' : formatClock(summary.firstTime)}
              </dd>
            </div>
            <div className="bg-card px-3 py-2">
              <dt className="text-muted-foreground text-xs">Latest</dt>
              <dd className="text-sm font-semibold tabular-nums">
                {summary.lastTime === null ? '—' : formatClock(summary.lastTime)}
              </dd>
            </div>
            {isToday && sinceLast !== null && (
              <div className="bg-card px-3 py-2">
                <dt className="text-muted-foreground text-xs">Last beat</dt>
                <dd className="text-sm font-semibold tabular-nums">{formatAgo(sinceLast)}</dd>
              </div>
            )}
            {rows.length > 0 && (
              <div className="bg-card px-3 py-2">
                <dt className="text-muted-foreground text-xs">Busiest hour</dt>
                <dd className="text-sm font-semibold tabular-nums">
                  {formatMinute(peakHour * 60)} · {hourly[peakHour]}
                </dd>
              </div>
            )}
          </dl>
        </div>

        {total > rows.length && (
          <p className="mt-4 rounded-md bg-amber-500/10 p-3 text-xs" role="status">
            Showing {rows.length.toLocaleString()} of {total.toLocaleString()} heartbeats. Charts
            and filters use loaded events only. Gaps may reflect missing data.
          </p>
        )}
        <div className="mt-5">
          <PulseTrace
            beat={beat}
            buckets={buckets}
            key={date}
            nowMinute={nowMinute === null ? null : nowMinute - (nowMinute % BUCKET_MINUTES)}
            partial={total > rows.length}
          />
        </div>
      </Card>
    </div>
  );
}
