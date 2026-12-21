'use client';

import { useState } from 'react';

import { AiAgentsTable } from '@/components/wakaclock/ai-agents-table';
import { TimeBar } from '@/components/wakaclock/analytics/analytics-time-visuals';
import {
  formatAiAgentName,
  formatAiProviderModel,
  isConfirmedAiIdentity,
} from '@/lib/wakaclock/ai-display';
import { formatCompactNumber, formatPercent } from '@/lib/wakaclock/format';
import type { AiAgentItem, AiStatsData } from '@/lib/wakaclock/types';

import styles from './ai-visuals.module.css';

const unavailable = 'Not available';
const green = 'var(--primary)';
const blue = 'var(--chart-2)';

function BarRow({
  label,
  value,
  max,
  color,
  charts = true,
  percent = false,
}: {
  charts?: boolean;
  color: string;
  label: string;
  max: number;
  percent?: boolean;
  value: null | number;
}) {
  const format = percent ? formatPercent : formatCompactNumber;
  return (
    <div className={styles.row}>
      <div className={styles.caption}>
        <span>{label}</span>
        <span className={value ? styles.detail : undefined}>
          {value == null ? unavailable : format(value)}
        </span>
      </div>
      {charts && value != null && <TimeBar color={color} total={max} value={value} />}
    </div>
  );
}

export function ActivitySummary({
  stats,
  charts = true,
  lineShare,
}: {
  charts?: boolean;
  lineShare?: null | number;
  stats: AiStatsData;
}) {
  const [shown, setShown] = useState(false);
  const measured = stats.line_measurements;
  const rows = [
    {
      label: 'AI lines added',
      value: measured?.ai_added ? stats.total_ai_lines_added : null,
      color: green,
    },
    {
      label: 'Measured human additions',
      value: measured?.human_added ? stats.total_human_lines_added : null,
      color: blue,
    },
    {
      label: 'AI lines deleted',
      value: measured?.ai_deleted ? stats.total_ai_lines_deleted : null,
      color: green,
    },
    {
      label: 'Human lines deleted',
      value: measured?.human_deleted ? stats.total_human_lines_deleted : null,
      color: blue,
    },
  ];
  const maximum = Math.max(0, ...rows.map((row) => row.value ?? 0));
  const available = stats.total_heartbeats > 0;
  const items = [
    { label: 'AI verified', value: stats.ai_verified_heartbeat_percentage, color: green },
    {
      label: 'AI inferred',
      value: stats.ai_inferred_heartbeat_percentage,
      color: 'var(--chart-3)',
    },
    { label: 'Human', value: stats.human_heartbeat_percentage, color: blue },
    {
      label: 'Unknown authorship',
      value: stats.unknown_heartbeat_percentage,
      color: 'var(--chart-4)',
    },
  ];
  let end = 0;
  const stops = items.map(({ color, value }) => {
    const start = end;
    end += value ?? 0;
    return `${color} ${start}% ${end}%`;
  });
  const share =
    available && stats.ai_heartbeat_percentage != null
      ? formatPercent(stats.ai_heartbeat_percentage)
      : unavailable;
  return (
    <section aria-label="Activity summary" className={styles.panel} data-shown={shown || !charts}>
      <div className={styles.header}>
        <h3>Activity summary</h3>
        {charts && (
          <button aria-checked={shown} onClick={() => setShown(!shown)} role="switch" type="button">
            <span aria-hidden />
            Show values
          </button>
        )}
      </div>
      <div className={styles.grid}>
        <div>
          <h4>Heartbeats by activity evidence</h4>
          <div className={charts ? styles.split : undefined}>
            {charts ? (
              <div
                className={styles.ring}
                style={{
                  background:
                    available && end > 0 && items.every((item) => item.value != null)
                      ? `conic-gradient(${stops.join(',')})`
                      : 'var(--border)',
                }}
              >
                <div>
                  <strong>{share}</strong>
                  <span>AI heartbeats</span>
                </div>
              </div>
            ) : (
              <p>AI heartbeats · {share}</p>
            )}
            <div className={styles.bars}>
              {items.map((item) => (
                <BarRow
                  charts={charts}
                  key={item.label}
                  {...item}
                  max={100}
                  percent
                  value={available ? item.value : null}
                />
              ))}
            </div>
          </div>
          <p className={styles.note}>
            Total heartbeats · {formatCompactNumber(stats.total_heartbeats)}
          </p>
        </div>
        <div>
          <h4>Measured line changes</h4>
          <div className={styles.bars}>
            {rows.map((row) => (
              <BarRow charts={charts} key={row.label} {...row} max={maximum} />
            ))}
          </div>
          <p className={styles.note}>
            AI share of measured line changes ·{' '}
            {lineShare == null ? unavailable : formatPercent(lineShare * 100)}
          </p>
        </div>
      </div>
      <div className={styles.footer}>
        <span>
          Human keystrokes ·{' '}
          {measured?.human_keystrokes
            ? formatCompactNumber(stats.total_human_keystrokes)
            : unavailable}
        </span>
        <span>Heartbeat shares describe activity. They do not establish who wrote the code.</span>
      </div>
    </section>
  );
}

export function AgentComparison({
  agents,
  charts = true,
}: {
  agents: AiAgentItem[];
  charts?: boolean;
}) {
  if (!charts) return <AiAgentsTable agents={agents} title={null} />;
  const confirmed = agents
    .filter(isConfirmedAiIdentity)
    .sort((a, b) => b.heartbeat_count - a.heartbeat_count);
  const top = confirmed.slice(0, 6);
  const unresolved = agents.some(
    (agent) =>
      agent.actor_type === 'ai_inferred' ||
      (agent.actor_type === 'ai_verified' && !isConfirmedAiIdentity(agent))
  );
  if (top.length === 0) return <AiAgentsTable agents={agents} title={null} />;
  return (
    <div className={styles.panel}>
      <h4>Confirmed AI identities by heartbeat count</h4>
      <p className={styles.note}>
        {confirmed.length > 6 ? 'Top six groups. ' : ''}Bars are relative to the largest confirmed
        group.
      </p>
      <div className={styles.agents}>
        {top.map((agent) => (
          <BarRow
            color={green}
            key={JSON.stringify([
              agent.agent,
              agent.provider,
              agent.model,
              agent.identity_source,
              agent.identity_status,
              agent.identity_reason,
            ])}
            label={`${formatAiAgentName(agent)} · ${formatAiProviderModel(agent.provider, agent.model, agent.actor_type)}`}
            max={top[0].heartbeat_count}
            value={agent.heartbeat_count}
          />
        ))}
      </div>
      {unresolved && (
        <p className={styles.note}>
          Some AI identities need review. Their activity remains in the totals.
        </p>
      )}
      <details className={styles.more}>
        <summary>All groups and line measurements</summary>
        <AiAgentsTable agents={agents} title={null} />
      </details>
    </div>
  );
}
