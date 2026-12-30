import { QueryClient, QueryClientProvider, useQuery } from '@tanstack/react-query';
import { act, render } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';

import { DashboardRefresh } from '@/app/dashboard/(auth)/wakaclock/components/dashboard-refresh';
import { wakaclockKeys } from '@/lib/wakaclock/query-keys';

const state = vi.hoisted(() => ({ userId: 'first' }));
vi.mock('@/lib/wakaclock/user-store', () => ({
  useWakaclockUserStore: (select: (user: typeof state) => string) => select(state),
}));

function observe() {
  vi.useFakeTimers();
  state.userId = 'first';
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false, staleTime: 30_000 } },
  });
  const read = vi.fn(async () => 1);
  const other = vi.fn(async () => 2);
  const excluded = vi.fn(async () => 3);
  function Cards() {
    const queryKey = wakaclockKeys.dashboardAnalytics('first', '2026-12-01', '2026-12-30', 'UTC');
    useQuery({ queryKey, queryFn: read });
    useQuery({ queryKey, queryFn: read });
    useQuery({ queryKey: wakaclockKeys.statusBar('second', 'UTC'), queryFn: other });
    useQuery({ queryKey: wakaclockKeys.deliveryStatus('first'), queryFn: excluded });
    return <DashboardRefresh />;
  }
  const page = () => (
    <QueryClientProvider client={client}>
      <Cards />
    </QueryClientProvider>
  );
  const view = render(page());
  return { read, other, excluded, view, page };
}

afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
});

const tick = (ms: number) =>
  act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });

it('refreshes shared active queries once and stops on account change and unmount', async () => {
  const { read, other, excluded, view, page } = observe();
  await tick(15_000);
  expect(read).toHaveBeenCalledTimes(2);
  expect(other).toHaveBeenCalledTimes(1);
  expect(excluded).toHaveBeenCalledTimes(1);
  state.userId = 'second';
  view.rerender(page());
  await tick(15_000);
  expect(read).toHaveBeenCalledTimes(2);
  expect(other).toHaveBeenCalledTimes(2);
  view.unmount();
  await tick(30_000);
  expect(other).toHaveBeenCalledTimes(2);
});

it('pauses in hidden tabs, resumes once and never cancels a pending refresh', async () => {
  const { read, view } = observe();
  await tick(1);
  const visibility = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden');
  await tick(45_000);
  expect(read).toHaveBeenCalledTimes(1);
  let release!: (n: number) => void;
  read.mockImplementationOnce(
    () =>
      new Promise<number>((resolve) => {
        release = resolve;
      })
  );
  visibility.mockReturnValue('visible');
  document.dispatchEvent(new Event('visibilitychange'));
  await tick(31_000);
  expect(read).toHaveBeenCalledTimes(2);
  release(2);
  await tick(15_001);
  expect(read).toHaveBeenCalledTimes(3);
  view.unmount();
});
