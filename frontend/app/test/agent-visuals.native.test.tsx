import { fireEvent, render, screen, within } from '@testing-library/react';
import { expect, it, vi } from 'vitest';

import { AgentTotals, RecentActivity } from '@/components/wakaclock/agents/agent-visuals';
import type { AgentLiveResponse, UniverseAgent } from '@/lib/wakaclock/analytics';

const agent: UniverseAgent = {
  name: 'Codex',
  sessions: 4,
  tokens: 2000,
  cost_microusd: null,
  cost_status: 'unavailable',
  prompts: null,
  events: 5,
  model: null,
};
const live: AgentLiveResponse = {
  schema_version: 1,
  window_seconds: 900,
  server_time: 1000,
  coverage: {
    heartbeats: 2,
    unverified_heartbeats: 0,
    heartbeats_without_project: 0,
    future_heartbeats: 0,
    truncated: false,
  },
  activity: [
    {
      agent: 'Codex',
      project_key: 'p',
      project_name: 'Studio',
      model: null,
      heartbeats: 2,
      last_seen_at: 775,
    },
  ],
};

it('scales range metrics independently and reveals missing values on demand', () => {
  const select = vi.fn();
  render(
    <AgentTotals
      agents={[agent, { ...agent, name: 'Gemini', sessions: 2, tokens: 8000 }]}
      onSelect={select}
    />
  );
  const row = screen.getAllByRole('row')[1];
  const cells = within(row).getAllByRole('cell');
  expect(cells).toHaveLength(3);
  expect(cells[1].querySelector('i')).toHaveStyle({ width: '100%' });
  expect(cells[2].querySelector('i')).toHaveStyle({ width: '25%' });
  fireEvent.click(screen.getByRole('button', { name: 'Codex' }));
  expect(select).toHaveBeenCalledWith({ kind: 'agent', index: 0 });
  fireEvent.click(screen.getByRole('button', { name: /Show cost/ }));
  expect(within(row).getAllByRole('cell', { name: 'Not reported' })).toHaveLength(2);
});

it('uses snapshot age rather than heartbeat totals and distinguishes a stale refresh', () => {
  const { container, rerender } = render(
    <RecentActivity agents={[agent]} live={live} stale={false} />
  );
  expect(screen.getByText('3 min ago')).toBeVisible();
  expect(container.querySelector('span > i[style*="width"]')).toHaveStyle({ width: '75%' });
  rerender(<RecentActivity agents={[]} live={{ ...live, server_time: 1675 }} stale />);
  expect(screen.getByText(/Last successful refresh/)).toBeVisible();
  expect(screen.getByText('Codex on Studio')).toBeVisible();
  expect(container.querySelector('span > i[style*="width"]')).toHaveStyle({ width: '0%' });
});

it('leaves empty totals unfilled', () => {
  const { container } = render(
    <AgentTotals agents={[{ ...agent, sessions: 0, tokens: 0 }]} onSelect={vi.fn()} />
  );
  for (const bar of container.querySelectorAll('td i')) expect(bar).toHaveStyle({ width: '0%' });
});
