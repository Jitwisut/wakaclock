'use client';

import { useEffect, useState } from 'react';

import { useQuery } from '@tanstack/react-query';
import Link from 'next/link';
import { usePathname, useRouter, useSearchParams } from 'next/navigation';

import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { QueryState } from '@/components/wakaclock/query-state';
import { RangePicker } from '@/components/wakaclock/range-picker';
import { useCapabilities } from '@/hooks/use-capabilities';
import { useWakaclockRange } from '@/hooks/use-wakaclock-range';
import { getProjectAnalytics } from '@/lib/wakaclock/endpoints';
import { getAgentLive } from '@/lib/wakaclock/endpoints-v2';
import { wakaclockKeys } from '@/lib/wakaclock/query-keys';
import { useWakaclockUserStore } from '@/lib/wakaclock/user-store';
import { getWorkSessions, sessionKeys } from '@/lib/wakaclock/work-sessions';

import { DevelopmentPulse } from './development-pulse';
import { EfficiencyLab } from './efficiency-lab';
import { ProjectMemory } from './project-memory';

const PROJECT_LIMIT = 100;
const SESSION_LIMIT = 5;

export function MissionControl() {
  const userId = useWakaclockUserStore((state) => state.userId) ?? '';
  const { featureAvailability, isLoading, postgresEnabled } = useCapabilities();
  const enabled = Boolean(userId && featureAvailability?.work_session_receipts);
  const { start, end, setRange } = useWakaclockRange();
  const params = useSearchParams();
  const router = useRouter();
  const pathname = usePathname();
  const project = params.get('project') ?? '';
  const digest = /^[\da-f]{64}$/;
  const whyReceipt = params.get('receipt') ?? '';
  const whyEvent = params.get('event') ?? '';
  const whyEvidence = params.get('evidence') ?? '';
  const whyRevision = params.get('revision') ?? '';
  const linkedChange =
    digest.test(whyReceipt) &&
    digest.test(whyEvent) &&
    digest.test(whyEvidence) &&
    /^(?:0|[1-9]\d{0,9})$/.test(whyRevision) &&
    Number(whyRevision) <= 4_294_967_295
      ? {
          receipt: whyReceipt,
          event: whyEvent,
          evidence: whyEvidence,
          revision: Number(whyRevision),
        }
      : undefined;
  const timezone = Intl.DateTimeFormat().resolvedOptions().timeZone;
  const filters = { start, end, timezone, project_id: project || undefined };

  const projects = useQuery({
    enabled,
    queryKey: wakaclockKeys.projectIntelligenceProjects(
      userId,
      start,
      end,
      timezone,
      PROJECT_LIMIT
    ),
    queryFn: () => getProjectAnalytics({ start, end, timezone, limit: PROJECT_LIMIT }),
  });
  const sessions = useQuery({
    enabled,
    queryKey: sessionKeys.overview(userId, filters),
    queryFn: () => getWorkSessions(filters),
  });

  if (isLoading) return <p role="status">Loading Project Intelligence…</p>;
  if (!enabled) return <p>Work Session Receipts are unavailable on this deployment.</p>;

  const date = new Intl.DateTimeFormat(undefined, {
    dateStyle: 'medium',
    timeStyle: 'short',
    timeZone: timezone,
  });
  const selectedProjects = projects.data?.items ?? [];
  const scopedActivity = project
    ? selectedProjects.find((item) => item.project_id === project)
    : projects.data?.totals;
  const listHref = (receipt?: string) => {
    const target = new URLSearchParams({ start, end, timezone });
    if (project) target.set('project', project);
    if (receipt) target.set('session', receipt);
    return `/dashboard/wakaclock/ai?${target.toString()}#work-sessions`;
  };

  return (
    <div className="grid gap-4 lg:grid-cols-2">
      <Card>
        <CardHeader className="gap-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <CardTitle>Recent work sessions</CardTitle>
            <RangePicker onChange={setRange} value={{ end, start }} />
          </div>
          <label className="flex w-fit flex-wrap items-center gap-2 text-sm">
            Project
            <select
              className="rounded-md border px-2 py-1.5"
              onChange={(event) => {
                const next = new URLSearchParams(params.toString());
                const { value } = event.target;
                if (value) next.set('project', value);
                else next.delete('project');
                router.replace(`${pathname}?${next.toString()}`, { scroll: false });
              }}
              value={project}
            >
              <option value="">All projects</option>
              {selectedProjects.map((item) => (
                <option key={item.project_id} value={item.project_id}>
                  {item.name}
                </option>
              ))}
              {project && !selectedProjects.some((item) => item.project_id === project) && (
                <option value={project}>Selected project</option>
              )}
            </select>
          </label>
          {projects.isError && <p role="status">Project filters could not be loaded.</p>}
        </CardHeader>
        <CardContent className="space-y-4">
          <QueryState
            emptyDescription="Choose another project or date range."
            emptyTitle="No received sessions"
            error={sessions.error}
            isEmpty={!sessions.data?.items.length}
            isLoading={sessions.isLoading}
          >
            <ul aria-label="Recent sessions" className="divide-y">
              {sessions.data?.items.slice(0, SESSION_LIMIT).map((item) => (
                <li
                  className="flex flex-wrap items-center justify-between gap-3 py-2"
                  key={item.id}
                >
                  <div>
                    <Link
                      className="font-medium underline-offset-4 hover:underline"
                      href={listHref(item.id)}
                    >
                      {item.agent} receipt
                    </Link>
                    <p className="text-muted-foreground text-sm">
                      Last observed {date.format(item.last_observed_at * 1000)}
                    </p>
                  </div>
                  <p className="text-muted-foreground text-sm">
                    {item.usage_events} received usage events
                  </p>
                </li>
              ))}
            </ul>
          </QueryState>
          <div className="flex flex-wrap gap-2">
            <Button asChild size="sm" variant="outline">
              <Link href={listHref()}>All work sessions</Link>
            </Button>
            <Button asChild size="sm" variant="outline">
              <a href="vscode://atoaxis.atoaxis-vscode/project-intelligence/impact">
                Preview Change Impact in VS Code
              </a>
            </Button>
            {featureAvailability?.time_machine && (
              <Button asChild size="sm" variant="outline">
                <Link href="/dashboard/wakaclock/time-machine">Time Machine</Link>
              </Button>
            )}
            {featureAvailability?.agent_universe && (
              <Button asChild size="sm" variant="outline">
                <Link href="/dashboard/wakaclock/agents">Agent Universe</Link>
              </Button>
            )}
          </div>
        </CardContent>
      </Card>
      {postgresEnabled && featureAvailability?.time_machine && (
        <DevelopmentPulse
          activitySeconds={projects.isError ? undefined : scopedActivity?.total_seconds}
          end={end}
          key={userId}
          project={project || undefined}
          receiptHref={listHref}
          receipts={sessions.isError ? [] : (sessions.data?.items ?? [])}
          start={start}
          timezone={timezone}
          userId={userId}
        />
      )}
      {featureAvailability?.agent_universe && (
        <RecentAgents key={userId} project={project} userId={userId} />
      )}
      {linkedChange && !project && (
        <p className="lg:col-span-2" role="status">
          Choose the project for this receipt to view its recorded explanation.
        </p>
      )}
      {project && postgresEnabled && (
        <ProjectMemory
          key={`${userId}:${project}:${linkedChange?.receipt ?? ''}`}
          linkedChange={linkedChange}
          project={project}
          receiptHref={listHref}
          receipts={sessions.isError ? [] : (sessions.data?.items ?? [])}
          userId={userId}
        />
      )}
      {Boolean(!sessions.isError && sessions.data?.items.length) && (
        <EfficiencyLab
          annotationProject={postgresEnabled ? project : ''}
          key={`${userId}:${project}:${start}:${end}`}
          receiptHref={listHref}
          receipts={sessions.data?.items ?? []}
          userId={userId}
        />
      )}
    </div>
  );
}

function RecentAgents({ project, userId }: { project: string; userId: string }) {
  const [now, setNow] = useState(0);
  const live = useQuery({
    queryKey: wakaclockKeys.agentLive(userId),
    queryFn: getAgentLive,
    staleTime: 20_000,
    refetchInterval: 20_000,
    refetchIntervalInBackground: false,
    retry: false,
  });
  useEffect(() => {
    const refresh = () => {
      if (!document.hidden) setNow(Date.now());
    };
    refresh();
    const timer = setInterval(refresh, 20_000);
    document.addEventListener('visibilitychange', refresh);
    return () => {
      clearInterval(timer);
      document.removeEventListener('visibilitychange', refresh);
    };
  }, []);
  const fresh = live.data && !live.isError && now > 0 && now - live.dataUpdatedAt < 60_000;
  const items = (fresh ? (live.data?.activity ?? []) : [])
    .filter((activity) => !project || activity.project_key === project)
    .slice(0, 5);
  let message: string | undefined;
  if (live.isLoading) {
    message = 'Loading live evidence…';
  } else if (!fresh) {
    message = live.isError
      ? 'Live evidence could not be refreshed.'
      : 'Live evidence is stale or unavailable.';
  } else if (items.length === 0) {
    message = 'No verified activity was received for this selection in the live window.';
  }
  return (
    <Card>
      <CardHeader>
        <CardTitle>Recent verified agents</CardTitle>
      </CardHeader>
      <CardContent className="space-y-3 text-sm">
        {message && <p role="status">{message}</p>}
        {items.length > 0 && (
          <ul className="space-y-2">
            {items.map((item) => (
              <li
                className="flex flex-wrap justify-between gap-2"
                key={`${item.agent}:${item.project_key}`}
              >
                <span>
                  {item.agent} · {item.project_name}
                </span>
                <time dateTime={new Date(item.last_seen_at * 1000).toISOString()}>
                  {new Date(item.last_seen_at * 1000).toLocaleTimeString()}
                </time>
              </li>
            ))}
          </ul>
        )}
        {fresh && (
          <p className="text-muted-foreground">
            Based on received events. Delayed or unverified activity may be missing.
          </p>
        )}
        <Link className="underline" href="/dashboard/wakaclock/agents">
          Open Agent Universe history
        </Link>
      </CardContent>
    </Card>
  );
}
