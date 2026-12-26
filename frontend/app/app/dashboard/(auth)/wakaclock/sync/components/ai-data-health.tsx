'use client';

import { useQuery } from '@tanstack/react-query';

import { type AiHealth, getAiDataHealth } from '@/lib/wakaclock/endpoints-v2';

const agents = [
  ['codex', 'Codex', 'openai'],
  ['claude-code', 'Claude Code', 'anthropic'],
  ['antigravity', 'Antigravity', 'google'],
] as const;

export function AiDataHealth({ userId }: { userId: string }) {
  const query = useQuery({
    queryKey: ['ai-data-health', userId],
    queryFn: getAiDataHealth,
    enabled: Boolean(userId),
    refetchInterval: 60_000,
  });
  if (!userId) return null;
  if (query.isError || !query.data) {
    return (
      <p className="text-muted-foreground text-sm" role="status">
        {query.isError ? 'AI data health unavailable.' : 'Checking AI data…'}
      </p>
    );
  }
  return <HealthSummary data={query.data} />;
}

export function HealthSummary({ data }: { data: AiHealth }) {
  const fresh = data.reports.filter((r) => data.now - r.reported_at / 1000 < 900);
  return (
    <section aria-label="AI data health" className="mt-5 space-y-3">
      <h2 className="text-lg font-semibold">AI data health</h2>
      <p className="text-muted-foreground text-sm">
        Usage received in the last 24 hours · Queue checks from the last 15 minutes · Costs are
        standard API estimates. Unpriced records are excluded from spending. Queue counts cover new
        events tracked since activation.
      </p>
      {fresh.length > 0 && (
        <p className="text-muted-foreground text-xs">
          Latest queue report{' '}
          {new Date(Math.max(...fresh.map((r) => r.reported_at))).toLocaleString()}
        </p>
      )}
      {fresh.length === 0 && <p role="status">No recent collector report. Queue status unknown.</p>}
      {fresh.length < data.reports.length && (
        <p role="status">{data.reports.length - fresh.length} stale collector reports excluded.</p>
      )}
      <div className="grid gap-3 lg:grid-cols-3">
        {agents.map(([id, name, provider]) => {
          const row = data.coverage.find((r) => r.agent === id);
          const feed = data.pricing?.[provider];
          const metrics = fresh.flatMap((r) => r.metrics.filter((m) => m.agent === id));
          const total = (key: Exclude<keyof (typeof metrics)[number], 'agent'>) =>
            metrics.reduce((n, m) => n + m[key], 0);
          const warnings = [
            row && row.events > row.distinct_ids && `${row.events - row.distinct_ids} repeated IDs`,
            row?.missing_model && `${row.missing_model} missing model`,
            row?.incomplete_tokens && `${row.incomplete_tokens} incomplete token records`,
            row?.unpriced && `${row.unpriced} without an estimate`,
            !feed && 'Price feed unavailable',
            feed && data.now - feed.checked_at > 172_800 && 'Price feed overdue',
            feed?.pending && `${feed.pending} models awaiting rate confirmation`,
            total('stale') && `${total('stale')} queued over 10 min`,
            total('failed') && `${total('failed')} isolated uploads`,
            total('conflicts') && `${total('conflicts')} payload conflicts`,
            total('unconfirmed') && `${total('unconfirmed')} unconfirmed receipts`,
            total('schema_errors') && `${total('schema_errors')} parser warnings (24h)`,
          ].filter((w): w is string => typeof w === 'string');
          return (
            <article className="bg-card space-y-2 rounded-xl border p-4 text-sm" key={id}>
              <h3 className="font-semibold">{name}</h3>
              <p>{row ? `${row.distinct_ids} unique events` : 'No usage received'}</p>
              {row && row.events > 0 && (
                <p>
                  {row.events - row.unpriced} of {row.events} records priced
                </p>
              )}
              {row && (
                <p className="text-muted-foreground text-xs">
                  Last received {new Date(row.latest * 1000).toLocaleString()}
                </p>
              )}
              {metrics.length > 0 && (
                <p>
                  {total('pending')} queued · {total('awaiting')} awaiting verification
                </p>
              )}
              {feed && (
                <p className="text-muted-foreground text-xs">
                  Rates checked {new Date(feed.checked_at * 1000).toLocaleString()}
                </p>
              )}
              {warnings.length > 0 && (
                <ul className="list-inside list-disc text-amber-800 dark:text-amber-300">
                  {warnings.map((w) => (
                    <li key={w}>{w}</li>
                  ))}
                </ul>
              )}
            </article>
          );
        })}
      </div>
    </section>
  );
}
