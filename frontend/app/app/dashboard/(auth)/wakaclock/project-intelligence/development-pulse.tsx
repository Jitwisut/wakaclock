'use client';

import { useState } from 'react';

import { useQuery } from '@tanstack/react-query';

import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { QueryState } from '@/components/wakaclock/query-state';
import { listOrganizations } from '@/lib/wakaclock/endpoints-v2';
import { formatDurationShort } from '@/lib/wakaclock/format';
import { getReplayEvents } from '@/lib/wakaclock/github-endpoints';
import { wakaclockKeys } from '@/lib/wakaclock/query-keys';
import { eventsForProject, replayEventLabel } from '@/lib/wakaclock/replay';

import type { ReplayEvent } from '@/lib/wakaclock/analytics';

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
  start,
  timezone,
  userId,
}: {
  activitySeconds?: number;
  end: string;
  project?: string;
  start: string;
  timezone: string;
  userId: string;
}) {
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
  const events = eventsForProject(outcomes.data?.events ?? [], project);
  const latest = [...events].sort((a, b) => b.at - a.at).slice(0, OUTCOME_LIMIT);
  const date = new Intl.DateTimeFormat(undefined, {
    dateStyle: 'medium',
    timeStyle: 'short',
    timeZone: timezone,
  });
  const identityRequired = outcomes.data?.status === 'identity_required';
  const emptyDescription = identityRequired
    ? 'Connect your GitHub identity in Teams to see your pull requests.'
    : !organization
      ? 'GitHub outcomes require an organization with a linked repository.'
      : 'No confirmed GitHub outcomes match the selected project and period.';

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
          <dl className="flex flex-wrap justify-between gap-2 rounded-md border p-3 text-sm">
            <dt>Observed coding activity</dt>
            <dd>
              {activitySeconds === undefined ? 'Unavailable' : formatDurationShort(activitySeconds)}
            </dd>
          </dl>
          <h2 className="text-sm font-medium">Confirmed pull requests and CI</h2>
          <QueryState
            emptyDescription={emptyDescription}
            emptyTitle="No confirmed outcomes"
            error={organizations.error ?? outcomes.error}
            isEmpty={identityRequired || !latest.length}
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
        <p className="text-muted-foreground">CI failure rule v1 · {period}</p>
        {!available ? (
          <p>Coverage unavailable for this selection.</p>
        ) : (
          <>
            <p>{failures.length} confirmed failing CI checks in the selected period.</p>
            {Boolean(incomplete) && <p>{incomplete} pull requests are still syncing.</p>}
            <ul className="max-h-48 divide-y overflow-auto" aria-label="CI failure evidence">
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
      </CardContent>
    </Card>
  );
}
