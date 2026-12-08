'use client';

import { useState } from 'react';

import { useQueries } from '@tanstack/react-query';
import Link from 'next/link';

import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { getWorkSession, sessionKeys } from '@/lib/wakaclock/work-sessions';

import type { SessionSummary, WorkSessionReceipt } from '@/lib/wakaclock/work-sessions';

const COHORT_LIMIT = 6;
const cost = new Intl.NumberFormat(undefined, {
  currency: 'USD',
  maximumFractionDigits: 6,
  style: 'currency',
});

function tokenSummary(values: Array<WorkSessionReceipt['usage']['input_tokens']>) {
  const reported = values.flatMap(({ value }) => (value === null ? [] : [value]));
  return reported.length ? reported.reduce((total, value) => total + value, 0) : null;
}

function summarize(receipts: WorkSessionReceipt[]) {
  const estimates = receipts.map(({ usage }) => usage.estimated_cost_microusd);
  const available = estimates.flatMap(({ value }) => (value === null ? [] : [value]));
  const estimate = available.length ? available.reduce((total, value) => total + value, 0) : null;
  const priced = estimates.reduce((total, item) => total + item.coverage.reported_events, 0);
  const received = estimates.reduce((total, item) => total + item.coverage.total_events, 0);
  const recorded = receipts.flatMap(({ outcome }) => (outcome?.value ? [outcome.value] : []));
  const pricing = [...new Set(receipts.flatMap(({ usage }) => usage.pricing_versions))].sort();
  return {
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

function exportComparison(
  cohorts: {
    title: string;
    ids: string[];
    stats: ReturnType<typeof summarize>;
  }[]
) {
  const csvCell = (value: string | number | null) => {
    if (value === null || typeof value === 'number') return value ?? '';
    const safe = /^[\s]*[=+@-]/u.test(value) ? "'" + value : value;
    return '"' + safe.replaceAll('"', '""') + '"';
  };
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
    ]),
  ];
  const url = URL.createObjectURL(
    new Blob([rows.map((row) => row.map(csvCell).join(',')).join('\r\n') + '\r\n'], {
      type: 'text/csv;charset=utf-8',
    })
  );
  const link = document.createElement('a');
  link.href = url;
  link.download = 'atoaxis-efficiency-comparison.csv';
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1_000);
}

export function EfficiencyLab({
  receiptHref,
  receipts,
  userId,
}: {
  receiptHref: (id: string) => string;
  receipts: SessionSummary[];
  userId: string;
}) {
  const [left, setLeft] = useState<Cohort>({ name: '', selected: [] });
  const [right, setRight] = useState<Cohort>({ name: '', selected: [] });
  const active = new Set(receipts.map(({ id }) => id));
  const a = left.selected.filter((id) => active.has(id));
  const b = right.selected.filter((id) => active.has(id));
  const overlap = a.some((id) => b.includes(id));
  const tooMany = a.length > COHORT_LIMIT || b.length > COHORT_LIMIT;
  const ready =
    Boolean(left.name.trim() && right.name.trim() && a.length && b.length) && !overlap && !tooMany;
  const selected = ready ? [...a, ...b] : [];
  const details = useQueries({
    queries: selected.map((id) => ({
      queryKey: sessionKeys.detail(userId, id),
      queryFn: () => getWorkSession(id),
      retry: false,
    })),
  });
  const available = details.flatMap((query) => (query.data && !query.error ? [query.data] : []));
  const complete = ready && details.length > 0 && available.length === selected.length;
  const cohorts = [
    {
      stats: summarize(available.filter((receipt) => a.includes(receipt.id))),
      title: left.name,
      ids: a,
    },
    {
      stats: summarize(available.filter((receipt) => b.includes(receipt.id))),
      title: right.name,
      ids: b,
    },
  ];

  return (
    <Card className="lg:col-span-2">
      <CardHeader className="flex flex-wrap items-center justify-between gap-2">
        <CardTitle>AI Efficiency Lab</CardTitle>
        {complete && (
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
        {complete && (
          <div className="grid gap-4 md:grid-cols-2">
            {cohorts.map(({ ids, stats, title }, index) => (
              <section className="space-y-2 rounded-md border p-3" key={index}>
                <h2 className="font-medium">{title}</h2>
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
                </dl>
                <p className="text-muted-foreground text-sm">
                  Pricing versions {stats.pricing.join(', ') || 'unavailable'}
                </p>
                <p className="text-muted-foreground text-sm">
                  Intervention, rework and retained changes are unavailable in these receipts.
                </p>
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
        {receipts.map(({ agent, first_observed_at, id }) => (
          <option key={id} value={id}>
            {agent} · {new Date(first_observed_at * 1000).toLocaleString()}
          </option>
        ))}
      </select>
    </fieldset>
  );
}
