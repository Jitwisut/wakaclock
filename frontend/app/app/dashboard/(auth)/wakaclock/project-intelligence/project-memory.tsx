'use client';

import { useId, useState } from 'react';

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import Link from 'next/link';

import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import { QueryState } from '@/components/wakaclock/query-state';
import { ReplaySnapshotList } from '@/components/wakaclock/replay-snapshot';
import {
  getProjectReplay,
  getProjectReplayOperations,
  listProjectDecisions,
  listReplayShares,
  projectIntelligenceKeys,
  publishProjectReplay,
  revokeReplayShare,
  saveProjectDecision,
  withdrawProjectDecision,
} from '@/lib/wakaclock/project-intelligence';
import type {
  ProjectDecision,
  ProjectReplay,
  ReceiptCitation,
} from '@/lib/wakaclock/project-intelligence';
import type { SessionSummary } from '@/lib/wakaclock/work-sessions';

import { ReceiptAssessmentEditor, ReceiptRetentionEditor, StoryNote } from './receipt-annotations';

interface LinkedChange {
  event: string;
  evidence: string;
  receipt: string;
  revision: number;
}

export function ProjectMemory({
  linkedChange,
  project,
  receipts,
  receiptHref,
  userId,
}: {
  linkedChange?: LinkedChange;
  project: string;
  receiptHref: (id: string) => string;
  receipts: SessionSummary[];
  userId: string;
}) {
  const client = useQueryClient();
  const formId = useId();
  const [search, setSearch] = useState('');
  const [receipt, setReceipt] = useState(linkedChange?.receipt ?? '');
  const [editing, setEditing] = useState<ProjectDecision>();
  const [withdrawal, setWithdrawal] = useState<ProjectDecision>();
  const [citation, setCitation] = useState<ReceiptCitation>();
  const [formVersion, setFormVersion] = useState(0);
  const list = useQuery({
    queryKey: projectIntelligenceKeys.decisions(userId, project, search),
    queryFn: ({ signal }) => listProjectDecisions(project, search, signal),
  });
  const replay = useQuery({
    enabled: Boolean(receipt),
    queryKey: projectIntelligenceKeys.replay(userId, project, receipt),
    queryFn: ({ signal }) => getProjectReplay(project, receipt, signal),
    retry: false,
  });
  const currentCitation = replay.data?.citation;
  const staleCitation = Boolean(
    citation &&
    currentCitation &&
    (citation.receipt_id !== currentCitation.receipt_id ||
      citation.evidence_revision !== currentCitation.evidence_revision)
  );
  const savingAllowed =
    !citation || Boolean(currentCitation && !staleCitation && !replay.isFetching && !replay.error);
  const refresh = () =>
    client.invalidateQueries({ queryKey: projectIntelligenceKeys.project(userId, project) });
  const save = useMutation({
    mutationFn: (values: FormData) =>
      saveProjectDecision(
        project,
        {
          citation,
          reason: String(values.get('reason') ?? ''),
          title: String(values.get('title') ?? ''),
        },
        editing
      ),
    onSuccess: async () => {
      setEditing(undefined);
      setCitation(undefined);
      setFormVersion((value) => value + 1);
      await refresh();
    },
  });
  const withdraw = useMutation({
    mutationFn: (decision: ProjectDecision) => withdrawProjectDecision(project, decision),
    onSuccess: async () => {
      setWithdrawal(undefined);
      await refresh();
    },
  });

  return (
    <Card className="lg:col-span-2">
      <CardHeader>
        <CardTitle>Project Memory</CardTitle>
      </CardHeader>
      <CardContent className="grid gap-6 lg:grid-cols-2">
        <section aria-label="Decision records" className="space-y-4">
          <form
            className="flex gap-2"
            onSubmit={(event) => {
              event.preventDefault();
              setSearch(String(new FormData(event.currentTarget).get('search') ?? '').trim());
            }}
          >
            <Input
              aria-label="Search decisions"
              maxLength={100}
              name="search"
              placeholder="Search decisions"
            />
            <Button type="submit" variant="outline">
              Search
            </Button>
          </form>
          <QueryState
            emptyDescription="Record a decision to capture why the project changed."
            emptyTitle="No matching decisions"
            error={list.error}
            isEmpty={!list.data?.decisions.length}
            isLoading={list.isLoading}
          >
            <ul className="divide-y">
              {list.data?.decisions.map((decision) => (
                <li className="space-y-1 py-3" key={decision.id}>
                  <p className="font-medium">{decision.title}</p>
                  <p className="text-muted-foreground text-sm break-words whitespace-pre-wrap">
                    {decision.reason}
                  </p>
                  {decision.citation && (
                    <Link
                      className="text-sm underline"
                      href={receiptHref(decision.citation.receipt_id)}
                    >
                      Open referenced receipt
                    </Link>
                  )}
                  <div className="flex flex-wrap gap-2">
                    <Button
                      disabled={save.isPending}
                      onClick={() => {
                        setEditing(decision);
                        setReceipt(decision.citation?.receipt_id ?? '');
                        setCitation(decision.citation ?? undefined);
                        save.reset();
                      }}
                      size="sm"
                      variant="outline"
                    >
                      Edit
                    </Button>
                    <Button onClick={() => setWithdrawal(decision)} size="sm" variant="outline">
                      Withdraw
                    </Button>
                  </div>
                </li>
              ))}
            </ul>
          </QueryState>
          {withdrawal && (
            <div className="space-y-2 rounded-md border p-3">
              <p className="text-sm">Withdraw “{withdrawal.title}” from Project Memory?</p>
              <Button
                disabled={withdraw.isPending}
                onClick={() => withdraw.mutate(withdrawal)}
                size="sm"
                variant="destructive"
              >
                Withdraw decision
              </Button>{' '}
              <Button
                disabled={withdraw.isPending}
                onClick={() => setWithdrawal(undefined)}
                size="sm"
                variant="ghost"
              >
                Cancel
              </Button>
              {withdraw.error && <p role="alert">{withdraw.error.message}</p>}
            </div>
          )}
          <form
            className="space-y-3"
            key={editing?.id ?? formVersion}
            onSubmit={(event) => {
              event.preventDefault();
              if (savingAllowed && !save.isPending) save.mutate(new FormData(event.currentTarget));
            }}
          >
            <h2 className="text-sm font-medium">
              {editing ? 'Edit decision' : 'Record a decision'}
            </h2>
            <label className="block space-y-1 text-sm" htmlFor={`${formId}-title`}>
              <span>Title</span>
              <Input
                defaultValue={editing?.title}
                id={`${formId}-title`}
                maxLength={180}
                name="title"
                required
              />
            </label>
            <label className="block space-y-1 text-sm" htmlFor={`${formId}-reason`}>
              <span>Reason</span>
              <Textarea
                defaultValue={editing?.reason}
                id={`${formId}-reason`}
                maxLength={2000}
                name="reason"
                required
              />
            </label>
            <label className="flex gap-2 text-sm">
              <input
                checked={Boolean(citation)}
                disabled={(!currentCitation || Boolean(replay.error)) && !citation}
                name="citation"
                onChange={(event) =>
                  setCitation(event.target.checked ? currentCitation : undefined)
                }
                type="checkbox"
              />
              Cite the selected receipt revision
            </label>
            {staleCitation && (
              <p role="status">
                The receipt revision changed. Review it and select the citation again.
              </p>
            )}
            <div className="flex gap-2">
              <Button disabled={save.isPending || !savingAllowed} type="submit">
                Save decision
              </Button>
              {editing && (
                <Button
                  onClick={() => {
                    setEditing(undefined);
                    setCitation(undefined);
                  }}
                  type="button"
                  variant="ghost"
                >
                  Cancel
                </Button>
              )}
            </div>
            {save.error && <p role="alert">{save.error.message}</p>}
          </form>
        </section>
        <section aria-label="Change explanation and story" className="min-w-0 space-y-4">
          <label className="block space-y-1 text-sm">
            <span>Receipt for Why Did This Change? and AI Story Mode</span>
            <select
              className="block w-full rounded-md border p-2"
              onChange={(event) => {
                setReceipt(event.target.value);
                setCitation(undefined);
              }}
              value={receipt}
            >
              <option value="">Choose a receipt</option>
              {receipts.map((item) => (
                <option key={item.id} value={item.id}>
                  {item.agent} · {new Date(item.first_observed_at * 1000).toLocaleString()}
                </option>
              ))}
              {receipt && !receipts.some((item) => item.id === receipt) && (
                <option value={receipt}>Referenced receipt</option>
              )}
            </select>
          </label>
          {receipt && (
            <QueryState error={replay.error} isEmpty={!replay.data} isLoading={replay.isLoading}>
              {replay.data && (
                <ReceiptStory
                  href={receiptHref(receipt)}
                  key={`${receipt}:${replay.data.citation.evidence_revision}`}
                  linkedChange={receipt === linkedChange?.receipt ? linkedChange : undefined}
                  project={project}
                  replay={replay.data}
                  userId={userId}
                />
              )}
            </QueryState>
          )}
        </section>
      </CardContent>
    </Card>
  );
}

function ReceiptStory({
  href,
  linkedChange,
  project,
  replay,
  userId,
}: {
  href: string;
  linkedChange?: LinkedChange;
  project: string;
  replay: ProjectReplay;
  userId: string;
}) {
  const client = useQueryClient();
  const key = projectIntelligenceKeys.shares(userId, project);
  const operations = useQuery({
    queryKey: projectIntelligenceKeys.replayOperations(userId, project, replay.citation),
    queryFn: ({ signal }) => getProjectReplayOperations(replay.citation, signal),
    retry: false,
  });
  const selected =
    linkedChange?.evidence === replay.citation.evidence_revision && !operations.isError
      ? operations.data?.find(
          (operation) =>
            operation.event_id === linkedChange.event &&
            operation.revision === linkedChange.revision
        )
      : undefined;
  const scopedDecisions =
    operations.isSuccess && (!linkedChange || selected) ? replay.decisions : [];
  const annotationScope = { citation: replay.citation, project, userId };
  const shares = useQuery({
    enabled: replay.sharing_available,
    queryKey: key,
    queryFn: ({ signal }) => listReplayShares(project, signal),
  });
  const publish = useMutation({
    mutationFn: () =>
      publishProjectReplay(project, { citation: replay.citation, preview_id: replay.preview_id }),
    onSuccess: () => client.invalidateQueries({ queryKey: key }),
  });
  const revoke = useMutation({
    mutationFn: (id: string) => revokeReplayShare(project, id),
    onSuccess: async (_, id) => {
      if (publish.data?.share.id === id) publish.reset();
      await client.invalidateQueries({ queryKey: key });
    },
  });
  return (
    <>
      <div className="space-y-2">
        <h2 className="font-medium">Why Did This Change?</h2>
        {linkedChange &&
          (selected ? (
            <p className="text-muted-foreground text-sm">
              Selected operation · {new Date(selected.occurred_at * 1000).toLocaleString()}
            </p>
          ) : (
            <p className="text-muted-foreground text-sm" role="status">
              {operations.isFetching
                ? 'Verifying the linked operation…'
                : 'The linked operation is unavailable at this revision.'}
            </p>
          ))}
        {scopedDecisions.length > 0 ? (
          scopedDecisions.map((record) => (
            <div key={record.id}>
              <p className="text-sm font-medium">{record.title}</p>
              <p className="text-sm break-words whitespace-pre-wrap">{record.reason}</p>
            </div>
          ))
        ) : (
          <p className="text-muted-foreground text-sm">
            No reason has been recorded for this receipt revision.
          </p>
        )}
        <Link className="text-sm underline" href={href}>
          Evidence from the receipt
        </Link>
      </div>
      <div className="space-y-2">
        <h2 className="font-medium">AI Story Mode</h2>
        <QueryState
          error={operations.error}
          isEmpty={!operations.data?.length}
          isLoading={operations.isLoading}
        >
          <ol
            aria-label="Observed operations"
            className="max-h-64 divide-y overflow-auto rounded-md border px-3"
          >
            {operations.data?.map((operation) => (
              <li
                className="flex flex-wrap items-center justify-between gap-2 py-2 text-sm"
                key={operation.event_id}
              >
                <span>
                  {operation.actor === 'ai_verified'
                    ? 'Verified agent operation'
                    : 'Observed operation'}
                  {' · '}
                  {new Date(operation.occurred_at * 1000).toLocaleString()}
                </span>
                <Link className="underline" href={href}>
                  Receipt evidence
                </Link>
              </li>
            ))}
          </ol>
        </QueryState>
        {operations.isSuccess && replay.annotation_features?.story_notes && (
          <StoryNote {...annotationScope} />
        )}
      </div>
      {operations.isSuccess && replay.annotation_features?.efficiency && (
        <>
          <ReceiptAssessmentEditor {...annotationScope} />
          <ReceiptRetentionEditor {...annotationScope} />
        </>
      )}
      <div className="space-y-2">
        {replay.sharing_available && (
          <div className="space-y-2">
            <h2 className="font-medium">Shareable Replay preview</h2>
            <div className="max-h-64 overflow-auto rounded-md border px-3">
              <ReplaySnapshotList snapshot={replay.snapshot} />
            </div>
            <p className="text-muted-foreground text-sm">
              A link is valid for 24 hours and can be revoked. Recipients can keep a downloaded
              copy.
            </p>
            <Button
              disabled={publish.isPending || replay.snapshot.events.length === 0}
              onClick={() => publish.mutate()}
              size="sm"
            >
              Create 24-hour link
            </Button>
            {publish.data && (
              <Input
                aria-label="Public replay link"
                onFocus={(event) => event.target.select()}
                readOnly
                value={`${window.location.origin}/shared/replay#${publish.data.token}`}
              />
            )}
            {publish.error && <p role="alert">{publish.error.message}</p>}
            {shares.error && <p role="alert">{shares.error.message}</p>}
            {revoke.error && <p role="alert">{revoke.error.message}</p>}
            {shares.data?.shares.map((share) => (
              <div className="flex items-center justify-between gap-2" key={share.id}>
                <span className="text-sm">
                  Link expires {new Date(share.expires_at).toLocaleString()}
                </span>
                <Button
                  disabled={revoke.isPending}
                  onClick={() => revoke.mutate(share.id)}
                  size="sm"
                  variant="outline"
                >
                  Revoke link
                </Button>
              </div>
            ))}
          </div>
        )}
      </div>
    </>
  );
}
