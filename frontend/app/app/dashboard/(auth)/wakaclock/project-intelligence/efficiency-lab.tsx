'use client';

import { useState } from 'react';

import { useQueries } from '@tanstack/react-query';
import Link from 'next/link';

import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import {
  getReceiptAnnotation,
  projectIntelligenceKeys,
} from '@/lib/wakaclock/project-intelligence';
import type { ReceiptAssessment, RetentionReport } from '@/lib/wakaclock/project-intelligence';
import { getWorkSession, sessionKeys } from '@/lib/wakaclock/work-sessions';
import type { SessionSummary, WorkSessionReceipt } from '@/lib/wakaclock/work-sessions';

import { CohortBars, useCinema } from './mission-visuals';

const COHORT_LIMIT = 6;
const cost = new Intl.NumberFormat(undefined, {
  currency: 'USD',
  maximumFractionDigits: 6,
  style: 'currency',
});

function tokenSummary(values: Array<WorkSessionReceipt['usage']['input_tokens']>) {
  const reported = values.flatMap(({ value }) => (value === null ? [] : [value]));
  return reported.length > 0 ? reported.reduce((total, value) => total + value, 0) : null;
}

function summarize(
  receipts: WorkSessionReceipt[],
  assessments: ReadonlyMap<string, ReceiptAssessment>,
  retention: ReadonlyMap<string, RetentionReport>
) {
  const estimates = receipts.map(({ usage }) => usage.estimated_cost_microusd);
  const available = estimates.flatMap(({ value }) => (value === null ? [] : [value]));
  const estimate =
    available.length > 0 ? available.reduce((total, value) => total + value, 0) : null;
  const priced = estimates.reduce((total, item) => total + item.coverage.reported_events, 0);
  const received = estimates.reduce((total, item) => total + item.coverage.total_events, 0);
  const recorded = receipts.flatMap(({ outcome }) => (outcome?.value ? [outcome.value] : []));
  const pricing = [...new Set(receipts.flatMap(({ usage }) => usage.pricing_versions))].sort();
  const assessment = (field: keyof ReceiptAssessment) => {
    const answers = receipts.map(({ id }) => assessments.get(id)?.[field]);
    return {
      yes: answers.filter((answer) => answer === true).length,
      known: answers.filter((answer) => typeof answer === 'boolean').length,
    };
  };
  const observations = (field: keyof RetentionReport) => {
    const values = receipts.flatMap(({ id }) => {
      const value = retention.get(id)?.[field];
      return value ? [value] : [];
    });
    return values.reduce(
      (totals, item) => ({
        retained: totals.retained + item.retained,
        changed: totals.changed + item.changed,
        unknown: totals.unknown + item.unknown,
        observed: totals.observed + 1,
      }),
      { retained: 0, changed: 0, unknown: 0, observed: 0 }
    );
  };
  return {
    intervention: assessment('intervened'),
    rework: assessment('reworked'),
    day7: observations('day_7'),
    day30: observations('day_30'),
    completed: recorded.filter((value) => value === 'completed').length,
    eligible: recorded.length,
    estimate,
    input: tokenSummary(receipts.map(({ usage }) => usage.input_tokens)),
    output: tokenSummary(receipts.map(({ usage }) => usage.output_tokens)),
    priced,
    pricing,
    received,
  };
}

interface Cohort {
  name: string;
  selected: string[];
}

function csvCell(value: null | number | string) {
  if (value === null || typeof value === 'number') return value ?? '';
  const safe = /^\s*[=+@-]/u.test(value) ? `'${value}` : value;
  return `"${safe.replaceAll('"', '""')}"`;
}

function exportComparison(
  cohorts: {
    ids: string[];
    stats: ReturnType<typeof summarize>;
    title: string;
  }[]
) {
  const rows = [
    [
      'Cohort',
      'Sessions',
      'Completed outcomes',
      'Recorded outcomes',
      'Estimated cost (micro USD)',
      'Priced events',
      'Usage events',
      'Input tokens',
      'Output tokens',
      'Pricing versions',
      'Confirmed interventions',
      'Receipts with intervention answers',
      'Confirmed rework',
      'Receipts with rework answers',
      'Day 7 retained blocks',
      'Day 7 changed blocks',
      'Day 7 unknown blocks',
      'Day 7 observed receipts',
      'Day 30 retained blocks',
      'Day 30 changed blocks',
      'Day 30 unknown blocks',
      'Day 30 observed receipts',
    ],
    ...cohorts.map(({ ids, stats, title }) => [
      title,
      ids.length,
      stats.completed,
      stats.eligible,
      stats.estimate,
      stats.priced,
      stats.received,
      stats.input,
      stats.output,
      stats.pricing.join(', '),
      stats.intervention.known ? stats.intervention.yes : null,
      stats.intervention.known,
      stats.rework.known ? stats.rework.yes : null,
      stats.rework.known,
      stats.day7.observed ? stats.day7.retained : null,
      stats.day7.observed ? stats.day7.changed : null,
      stats.day7.observed ? stats.day7.unknown : null,
      stats.day7.observed,
      stats.day30.observed ? stats.day30.retained : null,
      stats.day30.observed ? stats.day30.changed : null,
      stats.day30.observed ? stats.day30.unknown : null,
      stats.day30.observed,
    ]),
  ];
  const url = URL.createObjectURL(
    new Blob([`${rows.map((row) => row.map(csvCell).join(',')).join('\r\n')}\r\n`], {
      type: 'text/csv;charset=utf-8',
    })
  );
  const link = document.createElement('a');
  link.href = url;
  link.download = 'atoaxis-efficiency-comparison.csv';
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function EfficiencyLab({
  annotationProject,
  receiptHref,
  receipts,
  userId,
}: {
  annotationProject: string;
  receiptHref: (id: string) => string;
  receipts: SessionSummary[];
  userId: string;
}) {
  const cinema = useCinema();
  const [left, setLeft] = useState<Cohort>({ name: '', selected: [] });
  const [right, setRight] = useState<Cohort>({ name: '', selected: [] });
  const active = new Set(receipts.map(({ id }) => id));
  const a = left.selected.filter((id) => active.has(id));
  const b = right.selected.filter((id) => active.has(id));
  const overlap = a.some((id) => b.includes(id));
  const tooMany = a.length > COHORT_LIMIT || b.length > COHORT_LIMIT;
  const ready =
    Boolean(left.name.trim() && right.name.trim() && a.length > 0 && b.length > 0) &&
    !overlap &&
    !tooMany;
  const selected = ready ? [...a, ...b] : [];
  const details = useQueries({
    queries: selected.map((id) => ({
      queryKey: sessionKeys.detail(userId, id),
      queryFn: () => getWorkSession(id),
      retry: false,
    })),
  });
  const available = details.flatMap((query) => (query.data && !query.error ? [query.data] : []));
  const citations = available.flatMap((receipt) =>
    annotationProject &&
    receipt.project_ids.length === 1 &&
    receipt.project_ids[0] === annotationProject &&
    receipt.evidence_revision
      ? [{ receipt_id: receipt.id, evidence_revision: receipt.evidence_revision }]
      : []
  );
  const assessmentQueries = useQueries({
    queries: citations.map((citation) => ({
      queryKey: projectIntelligenceKeys.annotation(
        userId,
        annotationProject,
        citation,
        'assessment'
      ),
      queryFn: ({ signal }) =>
        getReceiptAnnotation(annotationProject, citation, 'assessment', signal),
      retry: false,
    })),
  });
  const retentionQueries = useQueries({
    queries: citations.map((citation) => ({
      queryKey: projectIntelligenceKeys.annotation(
        userId,
        annotationProject,
        citation,
        'retention'
      ),
      queryFn: ({ signal }) =>
        getReceiptAnnotation(annotationProject, citation, 'retention', signal),
      retry: false,
    })),
  });
  const assessments = new Map<string, ReceiptAssessment>();
  const retention = new Map<string, RetentionReport>();
  citations.forEach(({ receipt_id: receiptId }, index) => {
    const assessment = assessmentQueries[index];
    const report = retentionQueries[index];
    if (assessment?.data?.value && !assessment.error) {
      assessments.set(receiptId, assessment.data.value);
    }
    if (report?.data?.value && !report.error) retention.set(receiptId, report.data.value);
  });
  const loadingReviews =
    assessmentQueries.some((query) => query.isLoading) ||
    retentionQueries.some((query) => query.isLoading);
  const reviewError =
    assessmentQueries.some((query) => query.isError) ||
    retentionQueries.some((query) => query.isError);
  const complete = ready && details.length > 0 && available.length === selected.length;
  const cohorts = [
    {
      stats: summarize(
        available.filter((receipt) => a.includes(receipt.id)),
        assessments,
        retention
      ),
      title: left.name,
      ids: a,
      key: 'first',
    },
    {
      stats: summarize(
        available.filter((receipt) => b.includes(receipt.id)),
        assessments,
        retention
      ),
      title: right.name,
      ids: b,
      key: 'second',
    },
  ];

  return (
    <Card className="lg:col-span-2">
      <CardHeader className="flex flex-wrap items-center justify-between gap-2">
        <CardTitle>AI Efficiency Lab</CardTitle>
        {complete && !loadingReviews && (
          <Button onClick={() => exportComparison(cohorts)} size="sm" variant="outline">
            Export CSV
          </Button>
        )}
      </CardHeader>
      <CardContent className="space-y-4">
        <p className="text-muted-foreground text-sm">
          Name two comparable task groups by kind and size. Select up to {COHORT_LIMIT} receipts per
          group.
        </p>
        <div className="grid gap-4 md:grid-cols-2">
          <CohortPicker cohort={left} label="First group" onChange={setLeft} receipts={receipts} />
          <CohortPicker
            cohort={right}
            label="Second group"
            onChange={setRight}
            receipts={receipts}
          />
        </div>
        {overlap && <p role="alert">A receipt can belong to only one group in this comparison.</p>}
        {tooMany && <p role="alert">Reduce each group to {COHORT_LIMIT} receipts.</p>}
        {ready && details.some((query) => query.isLoading) && (
          <p role="status">Loading selected receipts…</p>
        )}
        {ready && details.some((query) => query.isError) && (
          <p role="alert">Some selected receipts are unavailable.</p>
        )}
        {loadingReviews && <p role="status">Loading receipt assessments…</p>}
        {reviewError && <p role="status">Some assessments or observations are unavailable.</p>}
        {complete && (
          <div className="grid gap-4 md:grid-cols-2">
            {cohorts.map(({ ids, key, stats, title }) => (
              <section className="space-y-2 rounded-md border p-3" key={key}>
                <h2 className="font-medium">{title}</h2>
                {cinema && <CohortBars stats={stats} />}
                <ComparisonDetails cinema={cinema}>
                  <dl className="grid grid-cols-[minmax(0,1fr)_auto] gap-2 text-sm">
                    <dt>Sample size</dt>
                    <dd>{ids.length} sessions</dd>
                    <dt>Reported completed outcomes</dt>
                    <dd>
                      {stats.eligible ? `${stats.completed} / ${stats.eligible}` : 'Unavailable'}
                    </dd>
                    <dt>Observed cost estimate</dt>
                    <dd>
                      {stats.estimate === null
                        ? 'Unavailable'
                        : cost.format(stats.estimate / 1_000_000)}
                    </dd>
                    <dt>Events with estimated cost</dt>
                    <dd>
                      {stats.priced} / {stats.received}
                    </dd>
                    <dt>Reported input tokens</dt>
                    <dd>{stats.input?.toLocaleString() ?? 'Unavailable'}</dd>
                    <dt>Reported output tokens</dt>
                    <dd>{stats.output?.toLocaleString() ?? 'Unavailable'}</dd>
                    <dt>Owner-confirmed intervention</dt>
                    <dd>
                      {stats.intervention.known
                        ? `${stats.intervention.yes} / ${stats.intervention.known}`
                        : 'Unknown'}
                    </dd>
                    <dt>Owner-confirmed rework</dt>
                    <dd>
                      {stats.rework.known
                        ? `${stats.rework.yes} / ${stats.rework.known}`
                        : 'Unknown'}
                    </dd>
                    {(
                      [
                        [7, stats.day7],
                        [30, stats.day30],
                      ] as const
                    ).map(([day, period]) => (
                      <div className="col-span-2 grid grid-cols-subgrid" key={day}>
                        <dt>Retained change blocks at day {day}</dt>
                        <dd>
                          {period.observed
                            ? `${period.retained} / ${period.retained + period.changed} classified · ${period.unknown} unknown · ${period.observed} sessions`
                            : 'No observations'}
                        </dd>
                      </div>
                    ))}
                  </dl>
                  <p className="text-muted-foreground text-sm">
                    Pricing versions {stats.pricing.join(', ') || 'unavailable'}
                  </p>
                </ComparisonDetails>
                {!annotationProject && (
                  <p className="text-muted-foreground text-sm">
                    Select a project to include receipt assessments and observations.
                  </p>
                )}
                <ul className="flex flex-wrap gap-2 text-sm">
                  {ids.map((id, position) => (
                    <li key={id}>
                      <Link className="underline" href={receiptHref(id)}>
                        Receipt {position + 1}
                      </Link>
                    </li>
                  ))}
                </ul>
              </section>
            ))}
          </div>
        )}
      </CardContent>
    </Card>
  );
}

function ComparisonDetails({ children, cinema }: { children: React.ReactNode; cinema: boolean }) {
  if (!cinema) return children;
  return (
    <details>
      <summary>Show all metrics</summary>
      {children}
    </details>
  );
}

function CohortPicker({
  cohort,
  label,
  onChange,
  receipts,
}: {
  cohort: Cohort;
  label: string;
  onChange: (value: Cohort) => void;
  receipts: SessionSummary[];
}) {
  return (
    <fieldset className="space-y-2">
      <legend className="text-sm font-medium">{label}</legend>
      <Input
        aria-label={`${label} name`}
        maxLength={80}
        onChange={(event) => onChange({ ...cohort, name: event.target.value })}
        value={cohort.name}
      />
      <select
        aria-label={`${label} receipts`}
        className="w-full rounded-md border p-2 text-sm"
        multiple
        onChange={(event) =>
          onChange({
            ...cohort,
            selected: Array.from(event.target.selectedOptions, ({ value }) => value),
          })
        }
        size={Math.min(6, Math.max(2, receipts.length))}
        value={cohort.selected}
      >
        {receipts.map(({ agent, first_observed_at: firstObservedAt, id }) => (
          <option key={id} value={id}>
            {agent} · {new Date(firstObservedAt * 1000).toLocaleString()}
          </option>
        ))}
      </select>
    </fieldset>
  );
}
