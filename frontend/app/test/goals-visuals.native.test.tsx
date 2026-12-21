import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen } from '@testing-library/react';
import { expect, it, vi } from 'vitest';

import GoalsPage from '@/app/dashboard/(auth)/wakaclock/goals/page.native';

const api = vi.hoisted(() => ({
  listGoals: vi.fn(),
  getGoalProgress: vi.fn(),
  createGoal: vi.fn(),
  deleteGoal: vi.fn(),
}));
vi.mock('@/lib/wakaclock/endpoints-v2', () => api);
vi.mock('@/lib/wakaclock/user-store', () => ({
  useWakaclockUserStore: (select: (s: { userId: string }) => unknown) =>
    select({ userId: 'viewer' }),
}));
vi.mock('@/components/wakaclock/require-user', () => ({
  RequireUser: ({ children }: { children: React.ReactNode }) => children,
}));
vi.mock('@/components/wakaclock/requires-postgres', () => ({
  RequiresPostgres: ({ children }: { children: React.ReactNode }) => children,
}));

function showGoal(direction: string, current: number, onTrack: boolean, coverage = 1) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  api.listGoals.mockResolvedValue([
    { direction, id: 'test', name: 'Focus', period: 'daily', metric: 'time' },
  ]);
  api.getGoalProgress.mockResolvedValue({
    direction,
    coverage,
    current_seconds: current,
    target_seconds: 7200,
    on_track: onTrack,
    percentage: Math.min(100, current / 72),
  });
  render(
    <QueryClientProvider client={client}>
      <GoalsPage />
    </QueryClientProvider>
  );
}

it.each([
  ['minimum', 7200, true, 'On track · 100%', '2h 0m'],
  ['maximum', 7200, true, 'At limit · 100%', '2h 0m'],
  ['maximum', 9000, false, 'Over limit · 100%', '2h 30m'],
  ['maximum', 3600, true, 'Within limit · 50%', '1h 0m'],
  ['minimum', 0, false, 'Behind · 0%', '0m'],
] as const)(
  'shows %s at %i seconds with the full measured value',
  async (direction, current, onTrack, label, value) => {
    showGoal(direction, current, onTrack);
    const ring = await screen.findByRole('progressbar', { name: 'Focus progress' });
    expect(ring).toHaveAttribute('aria-valuetext', `${value} of 2h 0m, ${label}`);
    expect(screen.getByText(label)).toBeVisible();
  }
);

it('does not render an empty measurement as a successful maximum', async () => {
  showGoal('maximum', 0, true, 0);
  expect(await screen.findByText(/No activity recorded/)).toBeVisible();
  expect(screen.queryByRole('progressbar')).toBeNull();
});

it('moves focus to the form without submitting it', async () => {
  showGoal('minimum', 0, false);
  const name = await screen.findByLabelText('Name');
  name.scrollIntoView = vi.fn();
  fireEvent.click(screen.getByRole('button', { name: 'Add a goal' }));
  expect(name).toHaveFocus();
  expect(api.createGoal).not.toHaveBeenCalled();
});
