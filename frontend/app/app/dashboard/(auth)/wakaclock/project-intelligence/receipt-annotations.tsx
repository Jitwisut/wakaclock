'use client';

import { useId, useState } from 'react';

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';

import { Button } from '@/components/ui/button';
import { Textarea } from '@/components/ui/textarea';
import {
  getReceiptAnnotation,
  projectIntelligenceKeys,
  saveReceiptAnnotation,
  withdrawReceiptAnnotation,
} from '@/lib/wakaclock/project-intelligence';
import type {
  ReceiptAssessment,
  ReceiptCitation,
  RetentionReport,
} from '@/lib/wakaclock/project-intelligence';

interface AnnotationScope {
  citation: ReceiptCitation;
  project: string;
  userId: string;
}

export function StoryNote({ citation, project, userId }: AnnotationScope) {
  const fieldId = useId();
  const client = useQueryClient();
  const [draft, setDraft] = useState<string>();
  const key = projectIntelligenceKeys.annotation(userId, project, citation, 'story');
  const current = useQuery({
    queryKey: key,
    queryFn: ({ signal }) => getReceiptAnnotation(project, citation, 'story', signal),
  });
  const save = useMutation({
    onMutate: () => client.cancelQueries({ queryKey: key, exact: true }),
    mutationFn: async (value: string) => {
      if (!current.data) throw new Error('Load the current story first.');
      return saveReceiptAnnotation(project, citation, 'story', current.data.revision, value);
    },
    onSuccess: (data) => {
      client.setQueryData(key, data);
      setDraft(undefined);
    },
  });
  const withdraw = useMutation({
    onMutate: () => client.cancelQueries({ queryKey: key, exact: true }),
    mutationFn: async () => {
      if (!current.data?.revision) throw new Error('Load the current story first.');
      return withdrawReceiptAnnotation(project, citation, 'story', current.data.revision);
    },
    onSuccess: (data) => {
      client.setQueryData(key, data);
      setDraft(undefined);
    },
  });
  const error = current.error ?? save.error ?? withdraw.error;
  const busy = !current.data || current.isError || save.isPending || withdraw.isPending;
  return (
    <form
      className="space-y-2"
      onSubmit={(event) => {
        event.preventDefault();
        if (!busy && draft?.trim()) save.mutate(draft);
      }}
    >
      <label className="block space-y-1 text-sm" htmlFor={fieldId}>
        <span>Your private story note</span>
        <Textarea
          disabled={busy}
          id={fieldId}
          maxLength={8000}
          onChange={(event) => setDraft(event.target.value)}
          value={draft ?? current.data?.value ?? ''}
        />
      </label>
      <div className="flex flex-wrap gap-2">
        <Button disabled={busy || !draft?.trim()} size="sm" type="submit">
          Save note
        </Button>
        {current.data?.value && (
          <Button
            disabled={busy}
            onClick={() => withdraw.mutate()}
            size="sm"
            type="button"
            variant="outline"
          >
            Withdraw note
          </Button>
        )}
      </div>
      {error && <p role="alert">{error.message}</p>}
    </form>
  );
}

function answer(value: string): boolean | null {
  if (value === 'yes') return true;
  if (value === 'no') return false;
  return null;
}

function answerValue(value?: boolean | null): string {
  if (value === true) return 'yes';
  if (value === false) return 'no';
  return 'unknown';
}

export function ReceiptAssessmentEditor({ citation, project, userId }: AnnotationScope) {
  const client = useQueryClient();
  const [draft, setDraft] = useState<ReceiptAssessment>();
  const key = projectIntelligenceKeys.annotation(userId, project, citation, 'assessment');
  const current = useQuery({
    queryKey: key,
    queryFn: ({ signal }) => getReceiptAnnotation(project, citation, 'assessment', signal),
  });
  const save = useMutation({
    onMutate: () => client.cancelQueries({ queryKey: key, exact: true }),
    mutationFn: async (value: ReceiptAssessment) => {
      if (!current.data) throw new Error('Load the current assessment first.');
      const { revision } = current.data;
      if (value.intervened === null && value.reworked === null) {
        if (!revision) return current.data;
        return withdrawReceiptAnnotation(project, citation, 'assessment', revision);
      }
      return saveReceiptAnnotation(project, citation, 'assessment', revision, value);
    },
    onSuccess: (data) => {
      client.setQueryData(key, data);
      setDraft(undefined);
    },
  });
  const value = draft ?? current.data?.value ?? { intervened: null, reworked: null };
  const error = current.error ?? save.error;
  const busy = !current.data || current.isError || save.isPending;
  return (
    <form
      className="space-y-2"
      onSubmit={(event) => {
        event.preventDefault();
        if (!busy && draft) save.mutate(draft);
      }}
    >
      <p className="text-sm font-medium">Your assessment for Efficiency Lab</p>
      {(
        [
          ['intervened', 'Did a person step in to complete or redirect this work?'],
          ['reworked', 'Did a person redo part of the work?'],
        ] as const
      ).map(([field, label]) => (
        <label className="flex flex-wrap items-center gap-2 text-sm" key={field}>
          <span>{label}</span>
          <select
            className="rounded-md border p-1"
            disabled={busy}
            onChange={(event) => setDraft({ ...value, [field]: answer(event.target.value) })}
            value={answerValue(value[field])}
          >
            <option value="unknown">Unknown</option>
            <option value="yes">Yes</option>
            <option value="no">No</option>
          </select>
        </label>
      ))}
      <Button disabled={busy || !draft} size="sm" type="submit">
        Save assessment
      </Button>
      {error && <p role="alert">{error.message}</p>}
    </form>
  );
}

export function ReceiptRetentionEditor({ citation, project, userId }: AnnotationScope) {
  const fieldId = useId();
  const client = useQueryClient();
  const [summary, setSummary] = useState('');
  const key = projectIntelligenceKeys.annotation(userId, project, citation, 'retention');
  const current = useQuery({
    queryKey: key,
    queryFn: ({ signal }) => getReceiptAnnotation(project, citation, 'retention', signal),
  });
  const save = useMutation({
    onMutate: () => client.cancelQueries({ queryKey: key, exact: true }),
    mutationFn: async (value: null | string) => {
      if (!current.data) throw new Error('Load current observations first.');
      if (value === null) {
        return withdrawReceiptAnnotation(project, citation, 'retention', current.data.revision);
      }
      let report: unknown;
      try {
        report = JSON.parse(value) as unknown;
      } catch {
        throw new Error('Paste the summary copied from VS Code.');
      }
      if (
        typeof report !== 'object' ||
        report === null ||
        !('receipt_id' in report) ||
        report.receipt_id !== citation.receipt_id ||
        !('evidence_revision' in report) ||
        report.evidence_revision !== citation.evidence_revision ||
        !('observations' in report)
      ) {
        throw new Error('This summary belongs to a different receipt revision.');
      }
      return saveReceiptAnnotation(
        project,
        citation,
        'retention',
        current.data.revision,
        report.observations as RetentionReport
      );
    },
    onSuccess: (data) => {
      client.setQueryData(key, data);
      setSummary('');
    },
  });
  const error = current.error ?? save.error;
  const busy = !current.data || current.isError || save.isPending;
  return (
    <form
      className="space-y-2"
      onSubmit={(event) => {
        event.preventDefault();
        if (!busy && summary.trim()) save.mutate(summary);
      }}
    >
      <p className="text-sm font-medium">Retained changes</p>
      <p className="text-muted-foreground text-sm">
        Copy a 7-day or 30-day observation summary from the local Replay diff in VS Code.
      </p>
      {current.data?.value && (
        <ul className="text-sm">
          {[current.data.value.day_7, current.data.value.day_30].map(
            (item) =>
              item && (
                <li key={item.horizon_days}>
                  Day {item.horizon_days} · {item.retained} retained · {item.changed} changed or
                  removed · {item.unknown} unknown
                </li>
              )
          )}
        </ul>
      )}
      <label className="block space-y-1 text-sm" htmlFor={fieldId}>
        <span>Local observation summary</span>
        <Textarea
          disabled={busy}
          id={fieldId}
          maxLength={4096}
          onChange={(event) => setSummary(event.target.value)}
          value={summary}
        />
      </label>
      <div className="flex flex-wrap gap-2">
        <Button disabled={busy || !summary.trim()} size="sm" type="submit">
          Confirm observations
        </Button>
        {current.data?.value && (
          <Button
            disabled={busy}
            onClick={() => save.mutate(null)}
            size="sm"
            type="button"
            variant="outline"
          >
            Withdraw observations
          </Button>
        )}
      </div>
      {error && <p role="alert">{error.message}</p>}
    </form>
  );
}
