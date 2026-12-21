import { fireEvent, render, screen } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { PulseMonitor } from '@/app/dashboard/(auth)/wakaclock/heartbeats/components/pulse-monitor.native';
import { HourlyRhythm } from '@/app/dashboard/(auth)/wakaclock/heartbeats/components/hourly-rhythm';
import { StatTiles } from '@/app/dashboard/(auth)/wakaclock/heartbeats/components/stat-tiles';
import { CompositionCard } from '@/app/dashboard/(auth)/wakaclock/heartbeats/components/composition-card';
import { bucketHeartbeatCounts, summarizeHeartbeats } from '@/lib/wakaclock/heartbeat-stats';
import type { HeartbeatItem } from '@/lib/wakaclock/types';

vi.mock('@/app/dashboard/(auth)/wakaclock/heartbeats/components/send-heartbeat-dialog', () => ({
  SendHeartbeatDialog: () => null,
}));
const rows = [1, 4, 5, 61].map<HeartbeatItem>((minute, i) => ({
  time: new Date(2026, 9, 1, 9, minute).getTime() / 1000,
  active_seconds: 30,
  ast_confidence: null,
  ast_language: null,
  branch: 'main',
  cursor_position: null,
  editor: 'vscode',
  language: 'Rust',
  line_number: null,
  lines: null,
  machine: 'demo',
  operating_system: 'darwin',
  entity: 'fixture',
  entity_type: 'file',
  category: 'coding',
  dependencies: [],
  project: i ? 'Studio' : 'Tools',
  actor_type: i ? 'human' : 'ai_verified',
  ai_agent: i ? null : 'codex',
  ai_lines_added: i ? 0 : 8,
  is_write: i === 1,
}));
const summary = summarizeHeartbeats(rows);
const props = {
  beat: 0,
  date: '2026-10-01',
  isToday: false,
  onDateChange: vi.fn(),
  rows,
  summary,
  timezone: null,
  total: 7,
};

it('distinguishes returned buckets from the server total and clears peaks on empty days', () => {
  const view = render(<PulseMonitor {...props} />);
  expect(screen.getByRole('status')).toHaveTextContent('Showing 4 of 7 heartbeats');
  const chart = screen.getByRole('img', { name: /Busiest bucket 09:00 with 2 heartbeats/ });
  expect(chart.querySelectorAll('path').length).toBeLessThanOrEqual(8);
  vi.spyOn(chart, 'getBoundingClientRect').mockReturnValue({ left: 0, width: 288 } as DOMRect);
  fireEvent.pointerDown(chart, { clientX: 109, pointerType: 'touch' });
  expect(screen.getByText('1 heartbeat loaded')).toBeVisible();
  fireEvent.pointerDown(chart, { clientX: 119, pointerType: 'touch' });
  expect(screen.getByText('0 heartbeats loaded')).toBeVisible();
  view.rerender(<PulseMonitor {...props} rows={[]} summary={summarizeHeartbeats([])} total={0} />);
  expect(screen.getByText('No events loaded')).toBeVisible();
  expect(screen.queryByText('Busiest hour')).toBeNull();
  expect(screen.queryByRole('status')).toBeNull();
});

it('keeps hourly filtering and scales columns to the highest loaded count', () => {
  const onSelect = vi.fn();
  render(
    <HourlyRhythm hourly={bucketHeartbeatCounts(rows, 60)} selected={null} onSelect={onSelect} />
  );
  const hour = screen.getByRole('button', { name: '09:00: 3 heartbeats' });
  expect(hour.lastElementChild?.previousElementSibling).toHaveStyle({ height: '100%' });
  fireEvent.click(hour);
  expect(onSelect).toHaveBeenCalledWith(9);
  expect(screen.getByRole('button', { name: '08:00: 0 heartbeats' })).toBeDisabled();
});

it('keeps AI share, project counts and line changes on separate scales', () => {
  render(
    <>
      <StatTiles summary={summary} />
      <CompositionCard
        active={{ agent: null, editor: null, language: null, project: null }}
        summary={summary}
        onToggle={vi.fn()}
      />
    </>
  );
  expect(screen.getByText('75%')).toBeVisible();
  fireEvent.click(screen.getByText('Show counts'));
  expect(screen.getByRole('button', { name: /Studio/ })).toHaveTextContent('Studio75%3');
  fireEvent.click(screen.getByRole('tab', { name: 'AI agents' }));
  expect(screen.getByText('100%')).toBeVisible();
  fireEvent.click(screen.getByText('Show line counts'));
  expect(screen.getByText('+8 −0')).toBeVisible();
});
