import { CompositionCard } from '@/app/dashboard/(auth)/wakaclock/heartbeats/components/composition-card';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { PhaseNineDashboard } from '@/app/dashboard/(auth)/wakaclock/components/phase-nine-dashboard';
import { HourlyRhythm } from '@/app/dashboard/(auth)/wakaclock/heartbeats/components/hourly-rhythm';
import { StatTiles } from '@/app/dashboard/(auth)/wakaclock/heartbeats/components/stat-tiles';
import { summarizeHeartbeats } from '@/lib/wakaclock/heartbeat-stats';

const state = vi.hoisted(() => ({
  preset: 'classic',
  reduced: false,
  query: vi.fn(),
  user: null as string | null,
}));
vi.mock('@/components/active-theme', () => ({ useActivePreset: () => state.preset }));
vi.mock('@/hooks/use-reduced-motion', () => ({ useReducedMotion: () => state.reduced }));
vi.mock('@/components/dashboard-panels', () => ({
  DashboardPanel: ({ children }: { children: React.ReactNode }) => children,
}));
vi.mock('@/lib/wakaclock/user-store', () => ({
  useWakaclockUserStore: (select: (user: { userId: string | null }) => unknown) =>
    select({ userId: state.user }),
}));
vi.mock('@/hooks/use-wakaclock-range', () => ({
  useWakaclockRange: () => ({ start: '2026-10-01', end: '2026-10-03' }),
}));
vi.mock('@tanstack/react-query', () => ({ useQuery: state.query }));
vi.mock('@/components/ui/chart', () => ({
  ChartContainer: ({ children }: { children: React.ReactElement<{ data: unknown }> }) => (
    <output>{JSON.stringify(children.props.data)}</output>
  ),
  ChartTooltip: () => null,
  ChartLegend: () => null,
  ChartLegendContent: () => null,
  ChartTooltipContent: () => null,
}));

it('keeps missing usage distinct from zero and preserves explicit unknown counts over legacy counts', () => {
  const opts = Intl.DateTimeFormat().resolvedOptions();
  vi.spyOn(Intl.DateTimeFormat.prototype, 'resolvedOptions').mockReturnValue({
    ...opts,
    timeZone: '',
  });
  state.user = null;
  state.query.mockReturnValue({ isLoading: true });
  const view = render(<PhaseNineDashboard />);
  expect(state.query).toHaveBeenCalledWith(
    expect.objectContaining({ enabled: false, queryKey: expect.arrayContaining(['UTC']) })
  );
  state.user = 'test';
  const data = {
    summary: { previous_period: { current_seconds: 0 } },
    coverage: { attribution_status: 'no_activity', token_percent: 0.01, cost_percent: 99.99 },
    usage: {
      prompts: null,
      sessions: 0,
      tokens: { total: 0 },
      estimated_spend: { amount_microusd: null, coverage_percent: null },
    },
    breakdowns: Object.fromEntries(
      ['languages', 'editors', 'models', 'operating_systems', 'machines', 'weekdays'].map((key) => [
        key,
        { items: [] },
      ])
    ),
  };
  const show = (payload: unknown) => {
    state.query.mockReturnValue({ data: payload });
    view.rerender(<PhaseNineDashboard />);
  };
  show(data);
  expect(screen.getByText(/No heartbeats were recorded/)).toBeVisible();
  const row = { date: '2026-10-01', human_added: 0, human_deleted: 0 };
  show({ ...data, usage: { ...data.usage, sessions: 1 }, daily_attribution: [row] });
  for (const value of ['<0.1%', '>99.9%', 'No code changes recorded in this range'])
    expect(screen.getByText(value)).toBeVisible();
  show({
    ...data,
    coverage: { ...data.coverage, token_percent: null, cost_percent: 100 },
    daily_attribution: [
      { ...row, unattributed_added: 7, unattributed_deleted: 2 },
      {
        ...row,
        date: '2026-10-02',
        ai_verified_added: 5,
        ai_verified_deleted: 3,
        ai_inferred_added: 1,
        ai_inferred_deleted: 4,
        unknown_added: 0,
        unknown_deleted: 6,
        unattributed_added: 9,
      },
    ],
  });
  expect(JSON.parse(screen.getByRole('status').textContent!)).toMatchObject([
    { unknown_added: 7, unknown_deleted: -2 },
    { ai_verified_deleted: -3, ai_inferred_deleted: -4, unknown_added: 0, unknown_deleted: -6 },
  ]);
});

it.each([
  ['classic', false],
  ['classic', true],
  ['cinema', false],
] as const)('supports clearing a single active hour in %s reduced=%s', async (preset, reduced) => {
  state.preset = preset;
  state.reduced = reduced;
  const onSelect = vi.fn();
  const summary = summarizeHeartbeats([]);
  render(
    <>
      <HourlyRhythm hourly={[0, 3]} selected={1} onSelect={onSelect} />
      <StatTiles summary={summary} />
    </>
  );
  expect(screen.getByText(/1 hour with activity/)).toBeVisible();
  fireEvent.click(screen.getByRole('button', { name: /01:00: 3/ }));
  expect(onSelect).toHaveBeenCalledWith(null);
  const empty = screen.getByText('No projects yet');
  fireEvent.pointerMove(empty, { clientX: 20, clientY: 42 });
  await waitFor(() => expect(empty).toBeVisible());
});

it.each([false, true])('filters classic project composition with reduced motion %s', (reduced) => {
  state.preset = 'classic';
  state.reduced = reduced;
  const summary = { ...summarizeHeartbeats([]), total: 2, projects: [{ label: 'Demo', count: 2 }] };
  const toggle = vi.fn();
  render(
    <CompositionCard
      active={{ agent: null, editor: null, language: null, project: null }}
      summary={summary}
      onToggle={toggle}
    />
  );
  fireEvent.click(screen.getByRole('button', { name: /Demo/ }));
  expect(toggle).toHaveBeenCalledWith('project', 'Demo');
});
