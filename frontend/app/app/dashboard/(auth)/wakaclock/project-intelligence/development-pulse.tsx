'use client';

import { useState } from 'react';

import { useQueries, useQuery } from '@tanstack/react-query';
import Link from 'next/link';

import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { QueryState } from '@/components/wakaclock/query-state';
import type { ReplayEvent } from '@/lib/wakaclock/analytics';
import { getReplay } from '@/lib/wakaclock/endpoints';
import { listOrganizations } from '@/lib/wakaclock/endpoints-v2';
import { formatDurationShort } from '@/lib/wakaclock/format';
import { getReplayEvents } from '@/lib/wakaclock/github-endpoints';
import { wakaclockKeys } from '@/lib/wakaclock/query-keys';
import { eventsForProject, replayEventLabel } from '@/lib/wakaclock/replay';
import { getWorkSession, sessionKeys } from '@/lib/wakaclock/work-sessions';
import type { SessionSummary } from '@/lib/wakaclock/work-sessions';

import { ActivityBars, CheckChart, useCinema } from './mission-visuals';

const OUTCOME_LIMIT = 10;

function githubHref(value: string) {
  try {
    const url = new URL(value);
    if (url.origin === 'https://github.com' && !url.username && !url.password) return url.href;
  } catch {
    return undefined;
  }
  return undefined;
}

export function DevelopmentPulse({
  activitySeconds,
  end,
  project,
  receipts,
  receiptHref,
  start,
  timezone,
  userId,
}: {
  activitySeconds?: number;
  end: string;
  project?: string;
  receiptHref: (id: string) => string;
  receipts: SessionSummary[];
  start: string;
  timezone: string;
  userId: string;
}) {
  const cinema = useCinema();
  const [selection, setSelection] = useState<string>();
  const organizations = useQuery({
    enabled: Boolean(userId),
    queryKey: wakaclockKeys.organizations(userId),
    queryFn: listOrganizations,
  });
  const list = organizations.data ?? [];
  const organization = list.find(({ id }) => id === selection) ?? list[0];
  const id = organization?.id ?? '';
  const outcomes = useQuery({
    enabled: Boolean(userId && id),
    queryKey: wakaclockKeys.replayEvents(userId, id, start, end, timezone),
    queryFn: () => getReplayEvents(id, { end, start, timezone }),
    retry: false,
    staleTime: 60_000,
  });
  const activity = useQuery({
    queryKey: wakaclockKeys.replay(userId, start, end, timezone, project),
    queryFn: () => getReplay({ start, end, timezone, project_id: project }),
    retry: false,
    staleTime: 60_000,
  });
  const recent = receipts.slice(0, 3);
  const details = useQueries({
    queries: recent.map(({ id: receiptId }) => ({
      queryKey: sessionKeys.detail(userId, receiptId),
      queryFn: () => getWorkSession(receiptId),
      retry: false,
    })),
  });
  const duration = activity.isError ? undefined : activity.data?.summary;
  const events = eventsForProject(outcomes.isError ? [] : (outcomes.data?.events ?? []), project);
  const latest = [...events].sort((a, b) => b.at - a.at).slice(0, OUTCOME_LIMIT);
  const date = new Intl.DateTimeFormat(undefined, {
    dateStyle: 'medium',
    timeStyle: 'short',
    timeZone: timezone,
  });
  const identityRequired = outcomes.data?.status === 'identity_required';
  let emptyDescription = 'No confirmed GitHub outcomes match the selected project and period.';
  if (identityRequired) {
    emptyDescription = 'Connect your GitHub identity in Teams to see your pull requests.';
  } else if (!organization) {
    emptyDescription = 'GitHub outcomes require an organization with a linked repository.';
  }

  return (
    <div className="space-y-4">
      <Card>
        <CardHeader className="gap-4">
          <CardTitle>Development Pulse</CardTitle>
          {list.length > 1 && (
            <label className="flex w-fit flex-wrap items-center gap-2 text-sm">
              GitHub organization
              <select
                className="rounded-md border px-2 py-1.5"
                onChange={(event) => setSelection(event.target.value)}
                value={id}
              >
                {list.map((item) => (
                  <option key={item.id} value={item.id}>
                    {item.name}
                  </option>
                ))}
              </select>
            </label>
          )}
        </CardHeader>
        <CardContent className="space-y-3">
          {cinema ? (
            <ActivityBars
              ai={duration?.ai_seconds}
              human={duration?.human_seconds}
              observed={activitySeconds}
            />
          ) : (
            <dl className="flex flex-wrap justify-between gap-2 rounded-md border p-3 text-sm">
              <dt>Observed coding activity</dt>
              <dd>
                {activitySeconds === undefined
                  ? 'Unavailable'
                  : formatDurationShort(activitySeconds)}
              </dd>
              <dt>Human-attributed activity</dt>
              <dd>{duration ? formatDurationShort(duration.human_seconds) : 'Unavailable'}</dd>
              <dt>AI-attributed activity</dt>
              <dd>{duration ? formatDurationShort(duration.ai_seconds) : 'Unavailable'}</dd>
            </dl>
          )}
          {activity.isError && <p role="status">Replay activity totals could not be refreshed.</p>}
          {cinema && !outcomes.isError && outcomes.data?.status === 'available' && (
            <section className="space-y-2">
              <h2 className="text-sm font-medium">Confirmed CI checks</h2>
              <CheckChart events={events} />
            </section>
          )}
          {recent.length > 0 && (
            <section className="space-y-2 text-sm">
              <h2 className="font-medium">Observed execution in recent receipts</h2>
              <ul className="divide-y">
                {recent.map((receipt, index) => {
                  const detail = details[index];
                  const seconds = detail?.isError
                    ? null
                    : detail?.data?.time.agent_execution_seconds;
                  let label = seconds == null ? 'Unavailable' : formatDurationShort(seconds);
                  if (detail?.isLoading) label = 'Loading…';
                  return (
                    <li className="flex justify-between gap-2 py-1" key={receipt.id}>
                      <Link className="underline" href={receiptHref(receipt.id)}>
                        {receipt.agent} receipt
                      </Link>
                      <span>{label}</span>
                    </li>
                  );
                })}
              </ul>
            </section>
          )}
          <h2 className="text-sm font-medium">Confirmed pull requests and CI</h2>
          <QueryState
            emptyDescription={emptyDescription}
            emptyTitle="No confirmed outcomes"
            error={organizations.error ?? outcomes.error}
            isEmpty={identityRequired || latest.length === 0}
            isLoading={organizations.isLoading || outcomes.isLoading}
          >
            <ul aria-label="Confirmed GitHub outcomes" className="divide-y">
              {latest.map((event) => {
                const href = githubHref(event.url);
                const label = replayEventLabel(event);
                return (
                  <li
                    className="flex flex-wrap items-center justify-between gap-2 py-2"
                    key={event.id}
                  >
                    <div>
                      {href ? (
                        <a className="font-medium hover:underline" href={href}>
                          {label}
                        </a>
                      ) : (
                        label
                      )}
                      <p className="text-muted-foreground text-sm">{event.repository}</p>
                    </div>
                    <time
                      className="text-muted-foreground text-sm"
                      dateTime={new Date(event.at * 1000).toISOString()}
                    >
                      {date.format(event.at * 1000)}
                    </time>
                  </li>
                );
              })}
            </ul>
          </QueryState>
          {!outcomes.isError && outcomes.data?.unconfirmed_items ? (
            <p className="text-muted-foreground text-sm">
              {outcomes.data.unconfirmed_items} pull requests in this organization are still
              syncing.
            </p>
          ) : null}
        </CardContent>
      </Card>
      <RiskRadar
        available={Boolean(!outcomes.isError && outcomes.data?.status === 'available')}
        events={events}
        incomplete={outcomes.data?.unconfirmed_items ?? 0}
        period={`${start} – ${end}`}
      />
    </div>
  );
}

function RiskRadar({
  available,
  events,
  incomplete,
  period,
}: {
  available: boolean;
  events: ReplayEvent[];
  incomplete: number;
  period: string;
}) {
  const failures = events.filter((event) => event.kind === 'ci_failure');
  return (
    <Card>
      <CardHeader>
        <CardTitle>Risk Radar</CardTitle>
      </CardHeader>
      <CardContent className="space-y-2 text-sm">
        <p className="text-muted-foreground">Confirmed CI failure · rule v1 · {period}</p>
        {!available ? (
          <p>Coverage unavailable for this selection.</p>
        ) : (
          <>
            <p>
              {failures.length > 0 ? 'Needs attention' : 'No confirmed failures'} ·{' '}
              {failures.length} checks
            </p>
            {Boolean(incomplete) && <p>{incomplete} pull requests are still syncing.</p>}
            <ul aria-label="CI failure evidence" className="max-h-48 divide-y overflow-auto">
              {failures.map((event) => {
                const href = githubHref(event.url);
                return (
                  <li className="py-2" key={event.id}>
                    {href ? (
                      <a className="underline" href={href}>
                        {replayEventLabel(event)}
                      </a>
                    ) : (
                      replayEventLabel(event)
                    )}
                    {' · '}
                    {event.repository}
                  </li>
                );
              })}
            </ul>
          </>
        )}
        <a
          className="inline-block underline"
          href="vscode://atoaxis.atoaxis-vscode/project-intelligence/impact"
        >
          Review dependency and change concentration signals in VS Code
        </a>
      </CardContent>
    </Card>
  );
}
