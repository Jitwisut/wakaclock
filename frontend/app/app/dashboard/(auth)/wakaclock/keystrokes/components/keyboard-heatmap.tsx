'use client';

import { memo, useCallback, useEffect, useRef, useState } from 'react';

import { TimeBar } from '@/components/wakaclock/analytics/analytics-time-visuals';
import { formatCompactNumber } from '@/lib/wakaclock/format';
import type { KeystrokeDailyItem, KeystrokeStatsData } from '@/lib/wakaclock/types';

import styles from './keyboard-heatmap.module.css';

type Cap = [code: string, label: string, width?: number];
const letters = (text: string): Cap[] => Array.from(text, (letter) => [`Key${letter}`, letter]);
const layout: Cap[][] = [
  [
    ['Escape', 'Esc'],
    ...Array.from('1234567890', (n): Cap => [`Digit${n}`, n]),
    ['Minus', '−'],
    ['Equal', '='],
    ['Backspace', 'Back', 2],
    ['Delete', 'Del'],
  ],
  [
    ['Tab', 'Tab', 1.5],
    ...letters('QWERTYUIOP'),
    ['BracketLeft', '['],
    ['BracketRight', ']'],
    ['Backslash', '\\', 1.5],
    ['Home', 'Home'],
  ],
  [
    ['CapsLock', 'Caps', 1.75],
    ...letters('ASDFGHJKL'),
    ['Semicolon', ';'],
    ['Quote', "'"],
    ['Enter', 'Enter', 2.25],
    ['End', 'End'],
  ],
  [
    ['ShiftLeft', 'Shift', 2.25],
    ...letters('ZXCVBNM'),
    ['Comma', ','],
    ['Period', '.'],
    ['Slash', '/'],
    ['ShiftRight', 'Shift', 1.75],
    ['ArrowUp', '↑'],
    ['PageUp', 'PgUp'],
  ],
  [
    ['ControlLeft', 'Ctrl', 1.25],
    ['MetaLeft', '◆', 1.25],
    ['AltLeft', 'Alt', 1.25],
    ['Space', 'Space', 6.25],
    ['AltRight', 'Alt'],
    ['MetaRight', '◆'],
    ['ControlRight', 'Ctrl'],
    ['ArrowLeft', '←'],
    ['ArrowDown', '↓'],
    ['ArrowRight', '→'],
  ],
];
const codes = new Set(layout.flat().map(([code]) => code));
const scale = ['#353e48', '#286357', '#288974', '#46c89b', '#a5e87f', '#ffcf69'];
function level(value: number, max: number) {
  return value > 0 && max > 0 ? Math.ceil((value / max) * 5) : 0;
}

function Scale() {
  return (
    <div className={styles.scale}>
      Low{' '}
      {scale.map((color) => (
        <i aria-hidden key={color} style={{ backgroundColor: color }} />
      ))}{' '}
      High
    </div>
  );
}

const Keycap = memo(function KeycapButton({
  cap,
  count,
  heat,
  active,
  press,
}: {
  active: boolean;
  cap: Cap;
  count: number;
  heat: number;
  press: (code: string) => void;
}) {
  const [code, label, width = 1] = cap;
  const name = code.startsWith('Key') || code.startsWith('Digit') ? label : code;
  return (
    <button
      aria-label={`${name}, ${count} ${count === 1 ? 'press' : 'presses'}`}
      className={styles.key}
      data-heat={heat}
      disabled={!active}
      onClick={() => press(code)}
      onMouseDown={(event) => event.preventDefault()}
      style={{ flexGrow: width }}
      tabIndex={-1}
      title={`${name} · ${count}`}
      type="button"
    >
      <span style={{ backgroundColor: scale[heat] }}>{label}</span>
    </button>
  );
});

export function KeyboardHeatmap() {
  const [active, setActive] = useState(false);
  const [counts, setCounts] = useState<Record<string, number>>({});
  const [large, setLarge] = useState(false);
  const panel = useRef<HTMLElement>(null);
  const board = useRef<HTMLDivElement>(null);
  const start = useRef<HTMLButtonElement>(null);
  const values = Object.values(counts);
  const peak = Math.max(0, ...values);
  const inactiveLabel = peak ? 'Resume' : 'Start';
  const idleState = peak ? 'Paused' : 'Ready';
  const total = values.reduce((sum, n) => sum + n, 0);
  const press = useCallback(
    (code: string) => {
      if (!active) return;
      setCounts((previous) => ({ ...previous, [code]: (previous[code] ?? 0) + 1 }));
    },
    [active]
  );
  // Bind only to the focused practice surface. Never subscribe to document typing.
  useEffect(() => {
    const surface = board.current;
    const root = panel.current;
    if (!active || !surface || !root) return;
    const pause = () => setActive(false);
    function leave(event: FocusEvent) {
      if (!(event.relatedTarget instanceof Node) || !root?.contains(event.relatedTarget)) pause();
    }
    function handleKey(event: KeyboardEvent) {
      if (document.activeElement !== surface || event.target !== surface) return;
      const { code } = event;
      if (code === 'Escape' || code === 'Tab') {
        pause();
        if (code === 'Escape') start.current?.focus();
        return;
      }
      if (event.metaKey || event.ctrlKey || event.altKey || event.isComposing || !codes.has(code)) {
        return;
      }
      event.preventDefault();
      if (!event.repeat) press(code);
    }
    surface.addEventListener('keydown', handleKey);
    root.addEventListener('focusout', leave);
    window.addEventListener('blur', pause);
    document.addEventListener('visibilitychange', pause);
    return () => {
      surface.removeEventListener('keydown', handleKey);
      root.removeEventListener('focusout', leave);
      window.removeEventListener('blur', pause);
      document.removeEventListener('visibilitychange', pause);
    };
  }, [active, press]);

  return (
    <section aria-label="Keyboard heatmap" className={styles.panel} ref={panel}>
      <div className={styles.head}>
        <div>
          <h3>Keyboard heatmap</h3>
          <p>Local practice · US layout</p>
        </div>
        <div className={styles.actions}>
          <button
            onClick={() => {
              setCounts({});
              setActive(false);
            }}
            type="button"
          >
            Reset
          </button>
          <button
            aria-pressed={large}
            className={styles.zoom}
            onClick={() => {
              setLarge(!large);
              if (active) board.current?.focus();
            }}
            type="button"
          >
            {large ? 'Fit' : 'Enlarge'}
          </button>
          <button
            className={styles.start}
            onClick={() => {
              setActive(!active);
              if (!active) board.current?.focus();
            }}
            ref={start}
            type="button"
          >
            {active ? 'Pause' : inactiveLabel}
          </button>
        </div>
      </div>
      <div
        aria-describedby="practice-guide"
        aria-label="Practice keyboard"
        className={styles.stage}
        data-active={active}
        data-large={large}
        ref={board}
        role="group"
        tabIndex={-1}
      >
        <div className={styles.scene}>
          <div className={styles.deck}>
            {layout.map((row) => (
              <div className={styles.keys} key={row[0][0]}>
                {row.map((cap) => (
                  <Keycap
                    active={active}
                    cap={cap}
                    count={counts[cap[0]] ?? 0}
                    heat={level(counts[cap[0]] ?? 0, peak)}
                    key={cap[0]}
                    press={press}
                  />
                ))}
              </div>
            ))}
          </div>
        </div>
      </div>
      <div className={styles.head}>
        <span className={styles.status} data-active={active}>
          {active ? 'Live' : idleState} · {total.toLocaleString()}{' '}
          {total === 1 ? 'press' : 'presses'}
        </span>
        <Scale />
      </div>
      <p id="practice-guide">
        {active
          ? 'Type here or tap the keys. Esc pauses and Tab leaves the keyboard.'
          : 'Select Start or Resume and use sample text only.'}{' '}
        Only local counts are kept until reset or navigation. Leaving the panel pauses practice.
        Editor history has no per-key data.
      </p>
    </section>
  );
}

export function DailyHeatmap({ days }: { days: KeystrokeDailyItem[] }) {
  const [selected, setSelected] = useState('');
  const peak = days.reduce<KeystrokeDailyItem | undefined>(
    (best, day) => (!best || day.keystrokes > best.keystrokes ? day : best),
    undefined
  );
  const showMonth = days.some((day) => day.date.slice(0, 7) !== days[0].date.slice(0, 7));
  const current = days.find((day) => day.date === selected) ?? peak;
  if (!current || !peak) return null;
  return (
    <section aria-label="Daily keystrokes" className={styles.panel}>
      <div className={styles.head}>
        <div>
          <h3>Daily keystrokes</h3>
          <p>Editor history · Recorded dates only</p>
        </div>
        <Scale />
      </div>
      <div className={styles.days} data-month={showMonth}>
        {days.map((day) => (
          <button
            aria-label={`${day.date}, ${day.keystrokes} keystrokes`}
            aria-pressed={current.date === day.date}
            data-heat={level(day.keystrokes, peak.keystrokes)}
            key={day.date}
            onClick={() => setSelected(day.date)}
            style={{ backgroundColor: scale[level(day.keystrokes, peak.keystrokes)] }}
            title={`${day.date} · ${day.keystrokes}`}
            type="button"
          >
            {showMonth ? day.date.slice(5).replace('-', '/') : day.date.slice(8)}
          </button>
        ))}
      </div>
      <div aria-live="polite" className={styles.head}>
        <span>
          {current.date} · {current.keystrokes.toLocaleString()} keystrokes
        </span>
        <span>{current.date === peak.date ? 'Peak day' : 'Selected day'}</span>
      </div>
    </section>
  );
}

export function InputSummary({ stats }: { stats: KeystrokeStatsData }) {
  const [shown, setShown] = useState(false);
  const supported = stats.clipboard_coverage.percent > 0;
  const groups = [
    {
      title: 'Clipboard actions',
      rows: [
        ['Copy actions', stats.total_copy_actions],
        ['Paste actions', stats.total_paste_actions],
      ],
    },
    {
      title: 'Character volume',
      rows: [
        ['Copied characters', stats.total_copied_chars],
        ['Pasted characters', stats.total_pasted_chars],
      ],
    },
    {
      title: 'Paste origin',
      rows: [
        ['Same file', stats.total_paste_same_file_actions],
        ['Same workspace', stats.total_paste_same_workspace_actions],
        ['External or unknown', stats.total_paste_external_or_unknown_actions],
      ],
    },
  ] as const;
  return (
    <section aria-label="Editor totals" className={styles.panel} data-values={shown}>
      <div className={styles.head}>
        <div>
          <h3>Editor totals</h3>
          <p>Each group uses its own scale.</p>
        </div>
        <button
          aria-checked={shown}
          className={styles.toggle}
          onClick={() => setShown(!shown)}
          role="switch"
          type="button"
        >
          Show values
        </button>
      </div>
      <div className={styles.totals}>
        <span>
          Keystrokes <strong>{formatCompactNumber(stats.total_keystrokes)}</strong>
        </span>
        <span>
          Active days <strong>{stats.days_with_activity}</strong>
        </span>
        <span>
          Pasted lines{' '}
          <strong>{supported ? formatCompactNumber(stats.total_pasted_lines) : '—'}</strong>
        </span>
      </div>
      <div className={styles.groups}>
        {groups.map(({ title, rows }) => {
          const max = Math.max(...rows.map(([, n]) => n));
          return (
            <div key={title}>
              <h4>{title}</h4>
              {rows.map(([label, n], index) => (
                <div className={styles.metric} key={label}>
                  <div className={styles.head}>
                    <span>{label}</span>
                    <span className={supported && n > 0 ? styles.value : undefined}>
                      {supported ? formatCompactNumber(n) : 'Unavailable'}
                    </span>
                  </div>
                  {supported && (
                    <TimeBar
                      color={['var(--chart-2)', 'var(--chart-4)', 'var(--muted-foreground)'][index]}
                      total={max}
                      value={n}
                    />
                  )}
                </div>
              ))}
            </div>
          );
        })}
      </div>
    </section>
  );
}
