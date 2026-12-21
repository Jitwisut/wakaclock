'use client';

import * as React from 'react';

import {
  activityColumns,
  agentColour,
  formatAgo,
  formatCost,
  formatTokens,
  type UniverseSelection,
} from '@/lib/wakaclock/agent-universe';
import type {
  AgentLiveResponse,
  AgentUniverseResponse,
  UniverseAgent,
} from '@/lib/wakaclock/analytics';

import styles from './agent-universe.module.css';

const number = new Intl.NumberFormat('en-US');

function Bar({ value, max, color }: { color: string; max: number; value: number }) {
  return (
    <span aria-hidden className={styles.track}>
      <i
        style={{
          backgroundColor: color,
          width: `${max > 0 ? Math.min(100, Math.max(0, (value / max) * 100)) : 0}%`,
        }}
      />
    </span>
  );
}

export const ActivityStrip = React.memo(function ActivityStripView({
  data,
}: {
  data: AgentUniverseResponse;
}) {
  const columns = activityColumns(data, 180);
  return (
    <div aria-hidden="true" className={styles.strip}>
      {columns.map(({ agent, column, share }) => (
        <span
          key={column}
          style={{
            background:
              agent === null ? 'transparent' : agentColour(data.agents[agent].name, agent),
            height: agent === null ? 0 : `${Math.max(4, share * 100)}%`,
          }}
        />
      ))}
    </div>
  );
});

export function RecentActivity({
  live,
  agents,
  stale,
}: {
  agents: UniverseAgent[];
  live: AgentLiveResponse;
  stale: boolean;
}) {
  const indices = new Map(agents.map((a, i) => [a.name, i]));
  return (
    <>
      <p className={styles.key}>
        {stale ? 'Last successful refresh' : 'Latest snapshot'} · Longer bars show more recent
        activity within {live.window_seconds / 60} minutes.
      </p>
      <ul className={styles.recent}>
        {live.activity.map((item) => {
          const age = live.server_time - item.last_seen_at;
          const color = agentColour(item.agent, indices.get(item.agent) ?? 0);
          return (
            <li key={`${item.agent}:${item.project_key}`}>
              <span>
                <i className={styles.dot} style={{ background: color }} />
                {item.agent} on {item.project_name}
                {item.model && ` · ${item.model}`}
              </span>
              <em>{formatAgo(age)}</em>
              <Bar
                color={stale ? 'var(--muted-foreground)' : color}
                max={live.window_seconds}
                value={live.window_seconds - age}
              />
            </li>
          );
        })}
      </ul>
    </>
  );
}

export const AgentTotals = React.memo(function AgentTotalsView({
  agents,
  selected,
  onSelect,
}: {
  agents: UniverseAgent[];
  onSelect: (selection: UniverseSelection) => void;
  selected?: number;
}) {
  const [details, setDetails] = React.useState(false);
  const sessions = Math.max(0, ...agents.map((a) => a.sessions));
  const tokens = Math.max(0, ...agents.map((a) => a.tokens));
  return (
    <>
      <div className={styles.summaryHead}>
        <p className={styles.key}>Each column scales to its highest value.</p>
        <button aria-expanded={details} onClick={() => setDetails(!details)} type="button">
          {details ? 'Hide' : 'Show'} cost &amp; prompts
        </button>
      </div>
      <div className={styles.scroll}>
        <table className={styles.table}>
          <thead>
            <tr>
              <th>Agent</th>
              <th>Sessions</th>
              <th>Tokens</th>
              <th hidden={!details}>Cost</th>
              <th hidden={!details}>Prompts</th>
            </tr>
          </thead>
          <tbody>
            {agents.map((agent, index) => {
              const color = agentColour(agent.name, index);
              return (
                <tr aria-selected={selected === index} key={agent.name}>
                  <td>
                    <button onClick={() => onSelect({ index, kind: 'agent' })} type="button">
                      <span className={styles.dot} style={{ background: color }} />
                      {agent.name}
                    </button>
                  </td>
                  <td>
                    {number.format(agent.sessions)}
                    <Bar color={color} max={sessions} value={agent.sessions} />
                  </td>
                  <td>
                    {formatTokens(agent.tokens)}
                    <Bar color={color} max={tokens} value={agent.tokens} />
                  </td>
                  <td hidden={!details}>{formatCost(agent)}</td>
                  <td hidden={!details}>
                    {agent.prompts === null ? 'Not reported' : number.format(agent.prompts)}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      <p className={styles.note} hidden={!details}>
        &ldquo;Not reported&rdquo; means the agent has not sent that value, so it is not zero.
      </p>
    </>
  );
});
