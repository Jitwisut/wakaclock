'use client';

import { useEffect, useRef } from 'react';

import { useInfiniteQuery, useQuery } from '@tanstack/react-query';
import { usePathname, useRouter, useSearchParams } from 'next/navigation';

import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { RangePicker } from '@/components/wakaclock/range-picker';
import { WorkSessionReceiptDrawer } from '@/components/wakaclock/work-session-receipt';
import { useCapabilities } from '@/hooks/use-capabilities';
import { useWakaclockRange } from '@/hooks/use-wakaclock-range';
import { getProjectAnalytics } from '@/lib/wakaclock/endpoints';
import { useWakaclockUserStore } from '@/lib/wakaclock/user-store';
import { getWorkSessions, isWorkSessionAgent, sessionKeys } from '@/lib/wakaclock/work-sessions';

import { Meter, useCinemaSessions } from './work-session-visuals';
import styles from './work-session-visuals.module.css';

/** The agents offered before any link brings another one in. */
const LISTED_AGENTS = [
  { id: 'codex', label: 'Codex' },
  { id: 'claude-code', label: 'Claude Code' },
];

export function WorkSessionsPanel() {
  const cinema = useCinemaSessions();
  const userId = useWakaclockUserStore((state) => state.userId) ?? '';
  const { featureAvailability } = useCapabilities();
  const enabled = Boolean(userId && featureAvailability?.work_session_receipts);
  const { start, end, setRange } = useWakaclockRange(14);
  const params = useSearchParams();
  const router = useRouter();
  const pathname = usePathname();
  const selected = params.get('session');
  // The filters live in the URL, so Back from a receipt, or a link from Time Machine or Agent
  // Universe, lands on the same list. An agent the server would reject is ignored.
  const requestedAgent = params.get('agent') ?? '';
  const agent = isWorkSessionAgent(requestedAgent) ? requestedAgent : '';
  const project = params.get('project') ?? '';
  const card = useRef<HTMLDivElement>(null);
  const scrolled = useRef(false);
  useEffect(() => {
    if (!enabled || scrolled.current || window.location.hash !== '#work-sessions') return;
    scrolled.current = true;
    card.current?.scrollIntoView?.({ block: 'start' });
  }, [enabled]);
  // A link from an overview page brings its timezone, so its day means the same day here.
  const timezone = params.get('timezone') || Intl.DateTimeFormat().resolvedOptions().timeZone;
  const filters = {
    start,
    end,
    timezone,
    agent: agent || undefined,
    project_id: project || undefined,
  };
  const sessions = useInfiniteQuery({
    queryKey: sessionKeys.list(userId, filters),
    queryFn: ({ pageParam }) => getWorkSessions(filters, pageParam),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (last) => last.next_cursor ?? undefined,
    enabled,
  });
  const projects = useQuery({
    queryKey: ['wakaclock', userId, 'receipt-projects', start, end, timezone],
    queryFn: () => getProjectAnalytics({ start, end, timezone, limit: 100 }),
    enabled,
  });
  const setParam = (name: string, value?: string) => {
    const next = new URLSearchParams(params.toString());
    if (value) next.set(name, value);
    else next.delete(name);
    router.replace(`${pathname}?${next.toString()}`, { scroll: false });
  };
  const open = (id?: string) => setParam('session', id);
  if (!enabled) return null;
  const rows = sessions.data?.pages.flatMap((page) => page.items) ?? [];
  const peak = rows.reduce((max, row) => Math.max(max, row.usage_events), 0);
  return (
    <Card className={cinema ? styles.panel : undefined} id="work-sessions" ref={card}>
      <CardHeader>
        <div className="flex flex-wrap items-center justify-between gap-3">
          <CardTitle>Work sessions</CardTitle>
          <RangePicker onChange={setRange} value={{ start, end }} />
        </div>
        <p className="text-muted-foreground text-sm">
          Experimental · one native session per agent. Runtime certification is pending.
        </p>
      </CardHeader>
      <CardContent className="space-y-4">
        <div className="flex flex-wrap gap-3">
          <label className="text-sm">
            Agent{' '}
            <select
              className="rounded-md border p-2"
              onChange={(event) => setParam('agent', event.target.value)}
              value={agent}
            >
              <option value="">All agents</option>
              {LISTED_AGENTS.map((item) => (
                <option key={item.id} value={item.id}>
                  {item.label}
                </option>
              ))}
              {agent && !LISTED_AGENTS.some((item) => item.id === agent) && (
                <option value={agent}>{agent}</option>
              )}
            </select>
          </label>
          <label className="text-sm">
            Project{' '}
            <select
              className="rounded-md border p-2"
              onChange={(event) => setParam('project', event.target.value)}
              value={project}
            >
              <option value="">All projects</option>
              {projects.data?.items.map((item) => (
                <option key={item.project_id} value={item.project_id}>
                  {item.name}
                </option>
              ))}
            </select>
          </label>
        </div>
        {sessions.isLoading && <p role="status">Loading sessions…</p>}
        {sessions.isError && (
          <p role="alert">
            Could not load sessions.{' '}
            <Button onClick={() => void sessions.refetch()} variant="outline">
              Retry
            </Button>
          </p>
        )}
        {projects.isError && <p role="status">Project filters could not be loaded.</p>}
        {sessions.data && sessions.data.pages[0].items.length === 0 && (
          <p>No received usage sessions in this range.</p>
        )}
        {cinema && rows.length > 0 && (
          <p className={styles.scale}>Usage events · Scaled to the busiest loaded session</p>
        )}
        <ul className="divide-y rounded-md border">
          {rows.map((session) => (
            <li key={session.id}>
              <button
                className="hover:bg-muted flex w-full flex-wrap items-center justify-between gap-2 p-3 text-left"
                onClick={() => open(session.id)}
                type="button"
              >
                <span>
                  <span className="block font-medium">{session.agent}</span>
                  <span className="text-muted-foreground text-xs">
                    {new Date(session.first_observed_at * 1000).toLocaleString()}
                  </span>
                </span>
                <span className="text-muted-foreground text-xs">
                  {session.usage_events} received usage events · {session.identity_status}
                </span>
                {cinema && <Meter peak={peak} value={session.usage_events} />}
              </button>
            </li>
          ))}
        </ul>
        {sessions.hasNextPage && (
          <Button
            disabled={sessions.isFetchingNextPage}
            onClick={() => void sessions.fetchNextPage()}
            variant="outline"
          >
            More sessions
          </Button>
        )}
        {selected && (
          <WorkSessionReceiptDrawer
            id={selected}
            key={`${userId}:${selected}`}
            onClose={() => open()}
            userId={userId}
          />
        )}
      </CardContent>
    </Card>
  );
}
