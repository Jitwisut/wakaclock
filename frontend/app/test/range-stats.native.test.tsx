import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { expect, it, vi } from 'vitest';

import { RangeStats } from '@/app/dashboard/(auth)/wakaclock/components/range-stats';
import { getStats } from '@/lib/wakaclock/endpoints';
import type { StatsData } from '@/lib/wakaclock/types';

vi.mock('@/lib/wakaclock/endpoints', () => ({
  getStats: vi.fn(),
  getBrowserTimezone: () => 'UTC',
}));
vi.mock('@/lib/wakaclock/user-store', () => ({ useWakaclockUserStore: () => 'demo' }));
vi.mock('@/hooks/use-delivery-health', () => ({
  useDeliveryHealth: () => ({ incomplete: false }),
}));

function fixture(overrides: Partial<StatsData> = {}) {
  return {
    active_coverage: 'measured',
    active_seconds: 75600,
    total_seconds: 90000,
    hours: 25,
    text: '25h',
    daily_average_seconds: 18000,
    daily_average_text: '5h',
    days_included: 7,
    days_with_activity: 5,
    best_day: { date: '2026-12-15', total_seconds: 28800, text: '8h' },
    evidence: {
      agent_seconds: 20000,
      ai_coding_seconds: 18000,
      ai_session_seconds: 24000,
      attended_seconds: 70000,
      other_seconds: 0,
      proven_seconds: 65000,
      inferred_seconds: 25000,
    },
    categories: [],
    projects: [],
    operating_systems: [],
    editors: [{ name: 'VS Code', total_seconds: 90000, hours: 25, heartbeats: 100, text: '25h' }],
    languages: [
      { name: 'Rust', total_seconds: 18000, hours: 5, heartbeats: 25, text: '5h' },
      { name: 'TypeScript', total_seconds: 72000, hours: 20, heartbeats: 75, text: '20h' },
    ],
    ...overrides,
  } satisfies StatsData;
}

function mount(stats = fixture()) {
  vi.mocked(getStats).mockImplementation(async (_, range) => ({
    range,
    start: '2026-12-10',
    end: '2026-12-16',
    data: range === 'today' ? fixture({ total_seconds: 0 }) : stats,
  }));
  return render(
    <QueryClientProvider
      client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
    >
      <RangeStats />
    </QueryClientProvider>
  );
}

it('shows the measured total, compares daily values on one scale and reveals the original times', async () => {
  const user = userEvent.setup();
  const { container } = mount();
  expect(await screen.findByText('21h')).toBeVisible();
  expect(screen.getByText('WakaTime-compatible: 25h')).toHaveClass('sr-only');
  expect(container.querySelectorAll('defs circle[stroke="var(--primary)"]')).toHaveLength(5);
  expect(container.querySelectorAll('defs circle')).toHaveLength(7);
  expect(
    [...container.querySelectorAll<HTMLElement>('div[title] > div[aria-hidden="true"] > div')].map(
      (el) => el.style.width
    )
  ).toEqual(['62.5%', '100%', '100%', '25%']);
  const toggle = screen.getByRole('button', { name: 'Show times' });
  expect(toggle).toHaveAttribute('aria-expanded', 'false');
  await user.click(toggle);
  expect(screen.getByText('2026-12-15')).not.toHaveClass('sr-only');
  expect(screen.getByText('8h')).toHaveAttribute('data-hidden', 'false');
  expect(screen.getByText('WakaTime-compatible: 25h')).not.toHaveClass('sr-only');
  await user.keyboard('{Enter}');
  expect(screen.getByText('8h')).toHaveAttribute('data-hidden', 'true');
  await user.click(screen.getByText('Evidence and attribution'));
  expect(screen.getByText('Where this time came from')).toBeVisible();
});

it('keeps partial coverage separate and handles a missing best day and long ranges', async () => {
  const { container } = mount(
    fixture({
      active_coverage: 'partial',
      days_included: 2000,
      days_with_activity: 1000,
      best_day: null,
    })
  );
  expect(await screen.findByText('Total')).toBeVisible();
  expect(screen.queryByText('Active coding')).toBeNull();
  expect(screen.getByText('Best day —')).toBeVisible();
  expect(container.querySelector('defs circle[stroke="var(--primary)"]')).toHaveAttribute(
    'stroke-dasharray',
    '50 100'
  );
});

it('uses the existing range query and handles empty tabs and empty ranges', async () => {
  const user = userEvent.setup();
  mount();
  await screen.findByText('TypeScript');
  await user.click(screen.getByRole('tab', { name: 'Editors' }));
  expect(screen.getByText('VS Code')).toBeVisible();
  await user.click(screen.getByRole('tab', { name: 'Operating systems' }));
  expect(screen.getByText('No operating systems recorded in this range.')).toBeVisible();
  await user.click(screen.getByRole('tab', { name: 'Today' }));
  expect(await screen.findByText('No activity in this range')).toBeVisible();
  expect(getStats).toHaveBeenLastCalledWith('demo', 'today');
});
