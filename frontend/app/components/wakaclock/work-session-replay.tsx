'use client';

import { memo, useCallback, useEffect, useMemo, useState } from 'react';

import { useInfiniteQuery, useQueryClient } from '@tanstack/react-query';

import { Button } from '@/components/ui/button';
import { WakaclockError } from '@/lib/wakaclock/client';
import { getSessionEvidence, sessionKeys } from '@/lib/wakaclock/work-sessions';

import { EventTimeline, useCinemaSessions } from './work-session-visuals';
import styles from './work-session-visuals.module.css';

const FIRST_EVENT = { index: 0, playing: false };
const replayDigest = /^[\da-f]{64}$/;
type EvidenceRevisionStatus = 'changed' | 'same' | 'unavailable';

function cursorNeedsReload(error: unknown) {
  return error instanceof WakaclockError && (error.status === 400 || error.status === 409);
}

function replayDiffHref(receipt: string, event: string, evidence: string, revision: number) {
  if (![receipt, event, evidence].every((value) => replayDigest.test(value))) return;
  if (!Number.isInteger(revision) || revision < 0 || revision > 4_294_967_295) return;
  const params = new URLSearchParams({ receipt, event, evidence, revision: String(revision) });
  return `vscode://atoaxis.atoaxis-vscode/project-intelligence/replay/diff?${params.toString()}`;
}

const EventRow = memo(function RecordedEvent({
  active,
  position,
  timestamp,
  seek,
}: {
  active: boolean;
  position: number;
  seek: (index: number) => void;
  timestamp: number;
}) {
  const date = new Date(timestamp * 1000).toLocaleString();
  return (
    <li>
      <button
        aria-current={active ? 'step' : undefined}
        aria-label={`Event ${position + 1} · ${date}`}
        className="hover:bg-muted aria-current:bg-muted flex w-full items-center justify-between gap-2 px-3 py-2 text-left"
        onClick={() => seek(position)}
        type="button"
      >
        <span>Event {position + 1}</span>
        <span>{date}</span>
      </button>
    </li>
  );
});

export function WorkSessionReplay({
  checkEvidenceRevision,
  id,
  revision,
  userId,
}: {
  checkEvidenceRevision: () => Promise<EvidenceRevisionStatus>;
  id: string;
  revision: string;
  userId: string;
}) {
  const cinema = useCinemaSessions();
  const client = useQueryClient();
  const [playback, setPlayback] = useState(FIRST_EVENT);
  const seek = useCallback((next: number) => setPlayback({ index: next, playing: false }), []);
  const [reloaded, setReloaded] = useState(false);
  const [checking, setChecking] = useState(false);
  const [checkFailed, setCheckFailed] = useState(false);
  const {
    data,
    error,
    fetchNextPage,
    hasNextPage,
    isError,
    isFetching,
    isFetchNextPageError,
    refetch,
  } = useInfiniteQuery({
    queryKey: sessionKeys.replay(userId, id, revision),
    queryFn: ({ pageParam, signal }) =>
      getSessionEvidence(id, pageParam, { order: 'asc', revision, signal }),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (last) => last.next_cursor ?? undefined,
    gcTime: 0,
    retry: false,
    staleTime: Infinity,
  });
  const operations = useMemo(() => data?.pages.flatMap((page) => page.operations) ?? [], [data]);
  const { index, playing } = playback;
  const operation = operations[index];
  const localDiff =
    (operation?.agent === 'codex' || operation?.agent === 'claude-code') &&
    operation.actor === 'ai_verified'
      ? replayDiffHref(id, operation.event_id, revision, operation.revision)
      : undefined;
  const hasNextLoaded = index + 1 < operations.length;
  const canAdvance = hasNextLoaded || hasNextPage;
  const nextPageFailed = !hasNextLoaded && isFetchNextPageError;
  const playOrPause = playing ? 'Pause' : 'Play';
  const initialConflict = !data && error instanceof WakaclockError && error.status === 409;
  const cursorConflict = isFetchNextPageError && cursorNeedsReload(error);

  useEffect(() => {
    if (initialConflict) void checkEvidenceRevision();
  }, [checkEvidenceRevision, initialConflict]);

  const reloadEvidence = useCallback(async () => {
    setPlayback(FIRST_EVENT);
    setChecking(true);
    const result = await checkEvidenceRevision();
    setChecking(false);
    if (result === 'same') {
      await client.resetQueries({
        queryKey: sessionKeys.replay(userId, id, revision),
        exact: true,
      });
      setReloaded(true);
    }
  }, [checkEvidenceRevision, client, id, revision, userId]);

  const advance = useCallback(
    async (automatic: boolean) => {
      const move = () =>
        setPlayback((current) =>
          current === playback ? { index: index + 1, playing: automatic } : current
        );
      if (hasNextLoaded) {
        move();
        return;
      }
      if (!hasNextPage) return;

      const result = await fetchNextPage({ cancelRefetch: false });
      if (result.isFetchNextPageError) {
        if (cursorNeedsReload(result.error)) {
          await reloadEvidence();
        } else {
          setPlayback((current) => (current === playback ? { index, playing: false } : current));
        }
        return;
      }
      if (result.data?.pages.at(-1)?.operations.length) move();
    },
    [fetchNextPage, hasNextLoaded, hasNextPage, index, playback, reloadEvidence]
  );

  useEffect(() => {
    if (!playing || !canAdvance || isFetching || nextPageFailed || cursorConflict || checking) {
      return;
    }
    const timer = window.setTimeout(() => void advance(true), 1000);
    return () => window.clearTimeout(timer);
  }, [advance, canAdvance, checking, cursorConflict, isFetching, nextPageFailed, playing]);

  async function togglePlayback() {
    if (playing && canAdvance) {
      setPlayback({ index, playing: false });
      return;
    }
    setChecking(true);
    setCheckFailed(false);
    const result = await checkEvidenceRevision();
    setChecking(false);
    setCheckFailed(result === 'unavailable');
    if (result === 'same') {
      setPlayback((current) =>
        current === playback ? { index: canAdvance ? index : 0, playing: true } : current
      );
    }
  }

  return (
    <section
      aria-label="Session replay"
      className={cinema ? styles.replay : 'space-y-3 rounded-md border p-3 text-sm'}
    >
      <h3 className="font-medium">Session replay</h3>
      {reloaded && <p role="status">Evidence changed or expired. Replay restarted.</p>}
      {checking && <p role="status">Checking for updated evidence…</p>}
      {checkFailed && <p role="alert">Could not check for updated evidence. Try Play again.</p>}
      {!data && isFetching && <p role="status">Loading replay…</p>}
      {!data && isError && (
        <p role="alert">
          Could not load replay.{' '}
          <Button
            onClick={() => void (initialConflict ? reloadEvidence() : refetch())}
            size="sm"
            variant="outline"
          >
            Retry replay
          </Button>
        </p>
      )}
      {data && !operation && (
        <p>No recorded operations are available to replay for this session.</p>
      )}
      {cursorConflict && !checking && (
        <p role="alert">
          Reload the evidence to resume replay.{' '}
          <Button onClick={() => void reloadEvidence()} size="sm" variant="outline">
            Reload replay
          </Button>
        </p>
      )}
      {operation && !cursorConflict && (
        <>
          <div className="bg-muted space-y-1 rounded-md p-3">
            <h4 className="font-medium">Event {index + 1}</h4>
            <p>
              <time dateTime={new Date(operation.occurred_at * 1000).toISOString()}>
                {new Date(operation.occurred_at * 1000).toLocaleString()}
              </time>{' '}
              · {operation.actor}
            </p>
            <p>
              Agent {operation.agent ?? 'unavailable'} · Model {operation.model ?? 'unavailable'}
            </p>
            <p>
              {operation.lines_added == null
                ? 'Additions unavailable'
                : `+${operation.lines_added}`}{' '}
              /{' '}
              {operation.lines_deleted == null
                ? 'Deletions unavailable'
                : `−${operation.lines_deleted}`}
            </p>
            <p className="text-muted-foreground">
              {operation.identity_source ?? 'Source unavailable'} ·{' '}
              {operation.identity_reason ?? 'No identity reason reported'} · Revision{' '}
              {operation.revision}
            </p>
            {localDiff && (
              <Button asChild size="sm" variant="outline">
                <a href={localDiff}>Check local diff in VS Code</a>
              </Button>
            )}
          </div>
          {cinema && (
            <EventTimeline
              events={operations}
              index={index}
              more={Boolean(hasNextPage)}
              seek={seek}
            />
          )}
          <div aria-label="Replay controls" className="flex flex-wrap gap-2" role="group">
            <Button
              disabled={index === 0}
              onClick={() => setPlayback({ index: index - 1, playing: false })}
              size="sm"
              variant="outline"
            >
              Previous
            </Button>
            <Button
              disabled={checking || nextPageFailed || (operations.length === 1 && !hasNextPage)}
              onClick={() => void togglePlayback()}
              size="sm"
            >
              {canAdvance ? playOrPause : 'Replay'}
            </Button>
            <Button
              disabled={!canAdvance || isFetching || nextPageFailed}
              onClick={() => void advance(false)}
              size="sm"
              variant="outline"
            >
              Next
            </Button>
          </div>
          {isFetching && <p role="status">Loading the next events…</p>}
          {nextPageFailed && (
            <p role="alert">
              Could not load the next events.{' '}
              <Button onClick={() => void advance(false)} size="sm" variant="outline">
                Retry next events
              </Button>
            </p>
          )}
          <ol
            aria-label="Recorded events"
            className="max-h-48 divide-y overflow-y-auto rounded-md border"
          >
            {operations.map((event, eventIndex) => (
              <EventRow
                active={eventIndex === index}
                key={event.event_id}
                position={eventIndex}
                seek={seek}
                timestamp={event.occurred_at}
              />
            ))}
          </ol>
        </>
      )}
    </section>
  );
}
