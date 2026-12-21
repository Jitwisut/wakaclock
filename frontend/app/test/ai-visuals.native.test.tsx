import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { it, expect } from 'vitest';

import { ActivitySummary, AgentComparison } from '@/app/dashboard/(auth)/wakaclock/ai/ai-visuals';
import type { AiAgentItem, AiStatsData } from '@/lib/wakaclock/types';

const stats: AiStatsData = {
  agents: [],
  daily: [],
  total_heartbeats: 100,
  ai_heartbeat_percentage: 60,
  ai_verified_heartbeat_percentage: 40,
  ai_inferred_heartbeat_percentage: 20,
  human_heartbeat_percentage: 30,
  unknown_heartbeat_percentage: 10,
  line_measurements: {
    ai_added: 10,
    human_added: 12,
    ai_deleted: 1,
    human_deleted: 0,
    human_keystrokes: 0,
  },
  total_ai_lines_added: 40,
  total_ai_lines_deleted: 0,
  total_human_lines_added: 20,
  total_human_lines_deleted: 0,
  total_human_keystrokes: 0,
  total_human_chars_added: 0,
  total_ai_verified_lines_added: 30,
  total_ai_verified_lines_deleted: 0,
  total_ai_inferred_lines_added: 10,
  total_ai_inferred_lines_deleted: 0,
  total_unknown_lines_added: 0,
  total_unknown_lines_deleted: 0,
};
const agent: AiAgentItem = {
  actor_type: 'ai_verified',
  agent: 'Codex',
  provider: 'OpenAI',
  model: 'Example',
  identity_status: 'confirmed',
  heartbeat_count: 12,
  ai_lines_added: 30,
  ai_lines_deleted: 0,
  human_lines_added: 0,
  human_lines_deleted: 0,
};

it('keeps event percentages independent of line counts and supports keyboard disclosure', async () => {
  render(<ActivitySummary stats={stats} lineShare={0.25} />);
  const button = screen.getByRole('switch', { name: 'Show values' });
  expect(button).not.toBeChecked();
  button.focus();
  await userEvent.keyboard(' ');
  expect(button).toBeChecked();
  expect(screen.getByText('60.0%')).toBeInTheDocument();
  expect(screen.getByText(/AI share of measured line changes/)).toHaveTextContent('25.0%');
  const bar = (label: string) =>
    screen.getByText(label).parentElement?.nextElementSibling?.firstElementChild;
  expect(bar('AI verified')).toHaveStyle({ width: '40%' });
  expect(bar('Measured human additions')).toHaveStyle({ width: '50%' });
  expect(screen.getByText('AI lines deleted').nextElementSibling).toHaveTextContent('0');
  expect(screen.getByText('Human lines deleted').nextElementSibling).toHaveTextContent(
    'Not available'
  );
});
it('does not invent percentages when no heartbeats were received', () => {
  const { container } = render(
    <ActivitySummary stats={{ ...stats, total_heartbeats: 0, line_measurements: undefined }} />
  );
  expect(screen.getByText('AI heartbeats').previousElementSibling).toHaveTextContent(
    'Not available'
  );
  expect(container.querySelector('[style*="width"]')).toBeNull();
  expect(container.innerHTML).not.toMatch(/NaN|Infinity/);
});
it('ranks only confirmed groups and keeps incomplete evidence in the table', async () => {
  const list = [
    { ...agent, model: 'Incomplete', identity_status: 'partial', heartbeat_count: 80 },
    agent,
  ];
  render(<AgentComparison agents={list} />);
  expect(
    screen.getByText('Codex · OpenAI / Example').parentElement?.nextElementSibling
      ?.firstElementChild
  ).toHaveStyle({ width: '100%' });
  expect(screen.queryByText('Codex · OpenAI / Incomplete')).toBeNull();
  expect(screen.getByText(/Some AI identities need review/)).toBeVisible();
  await userEvent.click(screen.getByText('All groups and line measurements'));
  expect(screen.getByText(/AI identity needs review/)).toBeVisible();
  expect(screen.getByText('OpenAI / Example')).toBeVisible();
  expect(list[0].heartbeat_count).toBe(80);
});
it('keeps values and the agent table when charts are disabled', () => {
  render(
    <>
      <ActivitySummary charts={false} stats={stats} />
      <AgentComparison charts={false} agents={[agent]} />
    </>
  );
  expect(screen.queryByRole('switch')).toBeNull();
  expect(screen.getByText('AI heartbeats · 60.0%')).toBeVisible();
  expect(screen.getByRole('table')).toBeVisible();
});
