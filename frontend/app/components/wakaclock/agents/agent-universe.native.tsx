'use client';

import * as React from 'react';

import { useQuery } from '@tanstack/react-query';
import { Pause, Play, Radio, SkipBack, SkipForward } from 'lucide-react';

import {
  chooseTimeQuality,
  readDeviceSignals,
  type TimeSceneQuality,
} from '@/components/marketing/time/time-quality';
import { Button } from '@/components/ui/button';
import { QueryState } from '@/components/wakaclock/query-state';
import { RangePicker } from '@/components/wakaclock/range-picker';
import { WorkSessionLink } from '@/components/wakaclock/work-session-link';
import { SEGMENTED_GROUP, SEGMENTED_ITEM, Widget } from '@/components/wakaclock/workspace';
import { useCapabilities } from '@/hooks/use-capabilities';
import { useDeliveryHealth } from '@/hooks/use-delivery-health';
import { useWakaclockRange } from '@/hooks/use-wakaclock-range';
import {
  agentColour,
  agentSessionsUpTo,
  busiestClock,
  formatTokens,
  layoutUniverse,
  LIVE_POLL_MS,
  liveOverlay,
  nextClock,
  rangeReachesToday,
  selectionName,
  topLinks,
  UNIVERSE_LIVE_HOURS,
  universeBounds,
  type UniverseSelection,
  universeStateAt,
  withLive,
} from '@/lib/wakaclock/agent-universe';
import type { AgentLiveResponse, AgentUniverseResponse } from '@/lib/wakaclock/analytics';
import { getAgentLive, getAgentUniverse } from '@/lib/wakaclock/endpoints-v2';
import { wakaclockKeys } from '@/lib/wakaclock/query-keys';
import { useWakaclockUserStore } from '@/lib/wakaclock/user-store';

import styles from './agent-universe.module.css';
import { ActivityStrip, AgentTotals, RecentActivity } from './agent-visuals';

import type { UniverseScene, UniverseView } from './universe-scene';

const SPEEDS = [1, 3, 8];
const LINKS = 4;
const SESSION_LINKS = 5;
const number = new Intl.NumberFormat('en-US');
const NO_LIVE = { comets: [], heat: new Map<string, number>(), unplaced: 0 };

export interface LiveView {
  /** The range reaches today, so recent activity belongs on this sky. */
  available: boolean;
  data?: AgentLiveResponse;
  enabled: boolean;
  failed: boolean;
  notice?: React.ReactNode;
  onToggle: (enabled: boolean) => void;
}

function momentFormatter(timezone: string) {
  return new Intl.DateTimeFormat('en-GB', {
    day: 'numeric',
    hour: '2-digit',
    hour12: false,
    minute: '2-digit',
    month: 'long',
    timeZone: timezone,
  });
}
function moment(clock: number, timezone: string) {
  return momentFormatter(timezone).format(clock * 1000);
}

/** The selected agent's sessions so far, each opening its receipt or the filtered list. */
const AgentSessionItems = React.memo(function SessionItems({
  agent,
  clock,
  data,
}: {
  agent: number;
  clock: number;
  data: AgentUniverseResponse;
}) {
  return agentSessionsUpTo(data, agent, clock, SESSION_LINKS).map((item) => (
    <li key={`session-${item.session}`}>
      <span>
        <WorkSessionLink
          agent={data.agents[agent].name}
          at={item.firstHour}
          className={styles.sessionLink}
          receiptId={item.receiptId}
          timezone={data.range.timezone}
        />
      </span>
      <em>{moment(item.firstHour, data.range.timezone)}</em>
    </li>
  ));
});

function coverageNote(data: AgentUniverseResponse, liveOn: boolean) {
  const { events, events_with_inferred_project, events_without_project, last_event_at } =
    data.coverage;
  const latest = moment(last_event_at as number, data.range.timezone);
  const parts = [
    liveOn
      ? `Only the latest agent activity is live. The history ends with an event from ${latest}.`
      : `This is history, not live. The latest event is from ${latest}.`,
  ];
  if (events_with_inferred_project) {
    parts.push(
      `${number.format(events_with_inferred_project)} of ${number.format(events)} events have a project that was not explicitly reported.`
    );
  }
  if (events_without_project) {
    parts.push(`${number.format(events_without_project)} events have no project.`);
  }
  return parts.join(' ');
}

function heartbeats(count: number) {
  return `${number.format(count)} ${count === 1 ? 'heartbeat' : 'heartbeats'}`;
}

function liveNotes(live: AgentLiveResponse, unplaced: number) {
  const { future_heartbeats, truncated, unverified_heartbeats } = live.coverage;
  const notes: string[] = [];
  if (unplaced) {
    notes.push(
      `${unplaced} of these are not on this range's sky, so they are listed but not drawn.`
    );
  }
  if (unverified_heartbeats) {
    notes.push(
      `${heartbeats(unverified_heartbeats)} came from agents whose identity is not confirmed, so they are not named.`
    );
  }
  if (future_heartbeats) {
    notes.push(
      `${heartbeats(future_heartbeats)} came from a device clock ahead of the server, so the server's time is shown for them.`
    );
  }
  if (truncated) notes.push(`Only the ${live.activity.length} most recent pairs are shown.`);
  return notes;
}

function LivePanel({
  data,
  live,
  unplaced,
}: {
  data: AgentUniverseResponse;
  live: LiveView;
  unplaced: number;
}) {
  const minutes = live.data ? live.data.window_seconds / 60 : 15;
  return (
    <div aria-live="polite" className={styles.card}>
      <h2>Latest agent activity</h2>
      {!live.data && !live.failed && <p className={styles.note}>Checking for agent activity…</p>}
      {live.data &&
        (live.data.activity.length > 0 ? (
          <RecentActivity agents={data.agents} live={live.data} stale={live.failed} />
        ) : (
          <p className={styles.note}>No agent activity in the last {minutes} minutes.</p>
        ))}
      {live.data &&
        liveNotes(live.data, unplaced).map((note) => (
          <p className={styles.note} key={note}>
            {note}
          </p>
        ))}
      {live.failed && (
        <p className={styles.warn}>
          Live data could not be refreshed. {live.data ? 'Showing the last result.' : ''}
        </p>
      )}
      <p className={styles.note}>
        Times come from the reporting device and refresh every {LIVE_POLL_MS / 1000} seconds. A
        device with queued data shows up late.
      </p>
      {live.notice}
    </div>
  );
}

function lastActivityHour(activity: AgentUniverseResponse['activity'], clock: number) {
  let low = 0;
  let high = activity.length;
  while (low < high) {
    const mid = Math.floor((low + high) / 2);
    if (activity[mid].hour <= clock) low = mid + 1;
    else high = mid;
  }
  return activity[low - 1]?.hour ?? clock;
}

function SceneReadout({
  live,
  state,
  timeLabel,
}: {
  live?: LiveView;
  state: UniverseView['state'];
  timeLabel: string;
}) {
  const liveOn = live?.enabled;
  const count = new Set(state.live.map((item) => (liveOn ? item.agent : item.session))).size;
  let heading = timeLabel;
  if (liveOn) {
    heading = live.failed ? 'Live: refresh failed' : 'Live: latest activity';
  }
  return (
    <>
      <div className={styles.hudLeft}>
        <p className={styles.date}>{heading}</p>
      </div>
      <div className={styles.hudRight}>
        <strong>{count}</strong>
        {liveOn ? (
          <span>agents drawn from the last {(live.data?.window_seconds ?? 900) / 60} minutes</span>
        ) : (
          <span>sessions in the last {UNIVERSE_LIVE_HOURS} hours</span>
        )}
        <span>
          {formatTokens(state.tokens)} tokens {liveOn ? 'in range' : 'so far'}
        </span>
      </div>
    </>
  );
}

export function UniversePlayer({
  data,
  linkSessions = false,
  live,
}: {
  data: AgentUniverseResponse;
  /** Link the selected agent's sessions to their work session receipts. */
  linkSessions?: boolean;
  live?: LiveView;
}) {
  const layout = React.useMemo(() => layoutUniverse(data), [data]);
  const { first, last } = React.useMemo(() => universeBounds(data), [data]);
  const timeFormat = React.useMemo(
    () => momentFormatter(data.range.timezone),
    [data.range.timezone]
  );
  const start = React.useMemo(() => busiestClock(data), [data]);

  const [quality, setQuality] = React.useState<null | TimeSceneQuality>(null);
  const [checked, setChecked] = React.useState(false);
  const [reducedMotion, setReducedMotion] = React.useState(false);
  React.useEffect(() => {
    const signals = readDeviceSignals();
    setReducedMotion(signals.reducedMotion);
    setQuality(chooseTimeQuality(signals));
    setChecked(true);
  }, []);

  const clockRef = React.useRef(start);
  const [clock, setClock] = React.useState(start);
  const [playing, setPlaying] = React.useState(false);
  const [speed, setSpeed] = React.useState(SPEEDS[0]);
  const [hidden, setHidden] = React.useState<ReadonlySet<number>>(() => new Set<number>());
  const [selection, setSelection] = React.useState<null | UniverseSelection>(null);
  const finished = clock >= last;

  const canvasRef = React.useRef<HTMLCanvasElement>(null);
  const labelsRef = React.useRef<HTMLDivElement>(null);
  const sceneRef = React.useRef<null | UniverseScene>(null);

  const liveOn = Boolean(live?.enabled);
  const liveData = live?.data;
  const overlay = React.useMemo(
    () => (liveData ? liveOverlay(data, liveData) : NO_LIVE),
    [data, liveData]
  );
  // Keep the readout and the canvas on the same snapshot, including during scene loading.
  const state = React.useMemo(
    () =>
      liveOn
        ? withLive(universeStateAt(data, last, hidden), overlay, hidden)
        : universeStateAt(data, clock, hidden),
    [clock, data, hidden, last, liveOn, overlay]
  );
  const currentView = React.useRef<UniverseView>({ hidden, playing, selection, state });
  React.useLayoutEffect(() => {
    const view = { hidden, playing, selection, state };
    currentView.current = view;
    sceneRef.current?.update(view);
  }, [hidden, playing, selection, state]);

  React.useEffect(() => {
    const canvas = canvasRef.current;
    const labels = labelsRef.current;
    if (!quality || !canvas || !labels) return undefined;
    let cancelled = false;
    let scene: undefined | UniverseScene;
    const load = async () => {
      const { createUniverseScene } = await import('./universe-scene');
      if (cancelled) return;
      scene = createUniverseScene({
        canvas,
        data,
        labels,
        layout,
        maxDpr: quality.maxDpr,
        onSelect: setSelection,
        reducedMotion,
      });
      sceneRef.current = scene;
      scene.update(currentView.current);
    };
    void load();
    return () => {
      cancelled = true;
      scene?.dispose();
      sceneRef.current = null;
    };
    // The scene is rebuilt for new data only. View changes go through `update`.
  }, [data, layout, quality, reducedMotion]);

  React.useEffect(() => {
    if (!playing || finished) return undefined;
    let frame = 0;
    let previous: number | undefined;
    const tick = (now: number) => {
      const elapsed = now - (previous ?? now);
      previous = now;
      const next = nextClock(clockRef.current, elapsed, speed, first, last);
      clockRef.current = next;
      setClock(next);
      if (next >= last) {
        setPlaying(false);
        return;
      }
      frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame);
  }, [finished, first, last, playing, speed]);

  const moveTo = (value: number) => {
    setPlaying(false);
    clockRef.current = value;
    setClock(value);
  };
  const togglePlayback = () => {
    if (finished) {
      clockRef.current = first;
      setClock(first);
    }
    setPlaying(finished || !playing);
  };
  const toggleLive = () => {
    setPlaying(false);
    live?.onToggle(!liveOn);
  };
  const toggleAgent = (index: number) => {
    const next = new Set(hidden);
    if (next.has(index)) next.delete(index);
    else next.add(index);
    setHidden(next);
    setSelection(null);
  };

  // Session links change only when playback crosses an activity hour.
  const sessionClock = lastActivityHour(data.activity, clock);
  const timeLabel = timeFormat.format(clock * 1000);
  const coverage = React.useMemo(() => coverageNote(data, liveOn), [data, liveOn]);
  const idleLabel = finished ? 'Replay' : 'Play';
  const playLabel = playing ? 'Pause' : idleLabel;
  const links = selection ? topLinks(data, state, selection, LINKS) : [];
  const selectedAgent = selection?.kind === 'agent' ? data.agents[selection.index] : null;
  const selectedProject = selection?.kind === 'project' ? data.projects[selection.index] : null;

  return (
    <section aria-label="Agent universe" className={styles.universe}>
      {quality ? (
        <div className={styles.sky}>
          <canvas
            aria-label="Stars are AI agents and planets are projects. Drag to look around."
            className={styles.canvas}
            ref={canvasRef}
          />
          <div aria-hidden="true" className={styles.labels} ref={labelsRef} />
          <SceneReadout live={live} state={state} timeLabel={timeLabel} />
          <div className={styles.zoom}>
            <button aria-label="Zoom in" onClick={() => sceneRef.current?.zoom(0.82)} type="button">
              +
            </button>
            <button
              aria-label="Zoom out"
              onClick={() => sceneRef.current?.zoom(1.22)}
              type="button"
            >
              -
            </button>
          </div>
        </div>
      ) : (
        checked && (
          <p className={styles.note}>
            3D is off on this device, so the agents are shown as the tables below.
          </p>
        )
      )}

      <div className={styles.controls}>
        <div className={styles.caption}>
          <strong>Activity density</strong>
          <span>
            {liveOn ? 'Replay paused during Live' : timeLabel} · {data.range.timezone}
          </span>
        </div>
        <div className={styles.timeline}>
          <ActivityStrip data={data} />
          {!liveOn && (
            <div
              aria-hidden
              className={styles.cursor}
              style={{ transform: `translateX(${((clock - first) / (last - first)) * 100}%)` }}
            />
          )}
        </div>
        <input
          aria-label="Time in the selected range"
          aria-valuetext={timeLabel}
          className={styles.scrub}
          disabled={liveOn}
          max={last}
          min={first}
          onChange={(event) => moveTo(Number(event.target.value))}
          step={3600}
          type="range"
          value={clock}
        />
        <div className={styles.row}>
          <div className={styles.transport}>
            <Button
              aria-label="Jump to start"
              disabled={liveOn}
              onClick={() => moveTo(first)}
              type="button"
              variant="outline"
            >
              <SkipBack />
            </Button>
            <Button
              aria-label={playing ? 'Pause' : 'Play'}
              disabled={liveOn}
              onClick={togglePlayback}
              type="button"
            >
              {playing ? <Pause /> : <Play />}
              {playLabel}
            </Button>
            <Button
              aria-label="Jump to end"
              disabled={liveOn}
              onClick={() => moveTo(last)}
              type="button"
              variant="outline"
            >
              <SkipForward />
            </Button>
          </div>
          {live && (
            <Button
              aria-pressed={liveOn}
              disabled={!live.available}
              onClick={toggleLive}
              title={live.available ? undefined : 'Live needs a range that includes today'}
              type="button"
              variant={liveOn ? 'default' : 'outline'}
            >
              <Radio />
              Live
            </Button>
          )}
          <div aria-label="Playback speed" className={SEGMENTED_GROUP} role="group">
            {SPEEDS.map((value) => (
              <button
                aria-pressed={speed === value}
                className={SEGMENTED_ITEM}
                disabled={liveOn}
                key={value}
                onClick={() => setSpeed(value)}
                type="button"
              >
                {value}x
              </button>
            ))}
          </div>
        </div>
        <div aria-label="Agents shown" className={styles.group} role="group">
          <span className={styles.key}>Show in scene</span>
          {data.agents.map((agent, index) => (
            <Button
              aria-pressed={!hidden.has(index)}
              key={agent.name}
              onClick={() => toggleAgent(index)}
              size="sm"
              type="button"
              variant={hidden.has(index) ? 'outline' : 'secondary'}
            >
              <span className={styles.dot} style={{ background: agentColour(agent.name, index) }} />
              {agent.name}
            </Button>
          ))}
        </div>
      </div>

      {liveOn && live && <LivePanel data={data} live={live} unplaced={overlay.unplaced} />}

      <div className={styles.below}>
        <Widget
          description="Totals for the whole selected range. Select an agent to see where it worked."
          title="Agents"
        >
          <AgentTotals
            agents={data.agents}
            onSelect={setSelection}
            selected={selection?.kind === 'agent' ? selection.index : undefined}
          />
        </Widget>
        <Widget
          title={selection ? selectionName(selection, data.agents, data.projects) : 'Details'}
        >
          {selection ? (
            <ul className={styles.links}>
              {selectedAgent?.model && (
                <li>
                  <span>Latest model</span>
                  <em>{selectedAgent.model}</em>
                </li>
              )}
              {selectedProject && (
                <li>
                  <span>Sessions in range</span>
                  <em>{number.format(selectedProject.sessions)}</em>
                </li>
              )}
              {links.map((link) => (
                <li key={link.name}>
                  <span>{link.name}</span>
                  <em>{formatTokens(link.tokens)}</em>
                </li>
              ))}
              {linkSessions && selection.kind === 'agent' && (
                <AgentSessionItems agent={selection.index} clock={sessionClock} data={data} />
              )}
            </ul>
          ) : (
            <p className={styles.note}>Select a star or a planet to see who worked there.</p>
          )}
          <p className={styles.note}>{coverage}</p>
          {data.coverage.projects_total > data.projects.length && (
            <p className={styles.note}>
              Showing the largest projects out of {data.coverage.projects_total}. The rest share one
              planet.
            </p>
          )}
        </Widget>
      </div>
    </section>
  );
}

function LiveDelivery() {
  const health = useDeliveryHealth();
  if (health.state === 'complete' || health.state === 'unknown') return null;
  return <p className={styles.warn}>{health.message}</p>;
}

export function AgentUniversePanel() {
  const userId = useWakaclockUserStore((state) => state.userId) ?? '';
  const { end, start } = useWakaclockRange(30);
  const { featureAvailability } = useCapabilities();
  const disabled = featureAvailability?.agent_universe === false;
  const [timezone] = React.useState(
    () => Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC'
  );
  const query = useQuery({
    enabled: Boolean(userId) && !disabled,
    queryFn: () => getAgentUniverse({ end, start, timezone }),
    queryKey: wakaclockKeys.agentUniverse(userId, start, end, timezone),
    staleTime: 60_000,
  });
  const [liveOn, setLiveOn] = React.useState(false);
  const liveAvailable = rangeReachesToday(end, timezone, new Date());
  const liveEnabled = liveOn && liveAvailable;
  const liveQuery = useQuery({
    enabled: Boolean(userId) && !disabled && liveEnabled,
    queryFn: getAgentLive,
    queryKey: wakaclockKeys.agentLive(userId),
    refetchInterval: LIVE_POLL_MS,
    retry: false,
  });

  if (disabled) {
    return (
      <QueryState
        emptyDescription="Agent Universe has not been enabled on this server yet."
        emptyTitle="Agent Universe is not available"
        error={null}
        isEmpty
        isLoading={false}
      >
        {null}
      </QueryState>
    );
  }

  return (
    <QueryState
      emptyDescription="No AI agent sessions were reported in this range."
      emptyTitle="The sky is empty"
      error={query.error}
      isEmpty={!query.data?.agents.length}
      isLoading={query.isLoading}
      skeletonClassName="h-96 w-full"
    >
      {query.data && (
        <UniversePlayer
          data={query.data}
          key={`${start}:${end}`}
          linkSessions={featureAvailability?.work_session_receipts === true}
          live={{
            available: liveAvailable,
            data: liveQuery.data,
            enabled: liveEnabled,
            failed: Boolean(liveQuery.error),
            notice: liveEnabled && <LiveDelivery />,
            onToggle: setLiveOn,
          }}
        />
      )}
    </QueryState>
  );
}

/** The page's range, in the toolbar; the panel reads the same URL-backed range. */
export function AgentUniverseRange() {
  const { end, setRange, start } = useWakaclockRange(30);
  const { featureAvailability } = useCapabilities();
  if (featureAvailability?.agent_universe === false) return null;
  return <RangePicker onChange={setRange} value={{ end, start }} />;
}
