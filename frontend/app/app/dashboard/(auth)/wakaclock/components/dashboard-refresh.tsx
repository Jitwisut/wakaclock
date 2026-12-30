'use client';

import { useEffect } from 'react';

import { useQueryClient } from '@tanstack/react-query';

import { useWakaclockUserStore } from '@/lib/wakaclock/user-store';

const PERIOD = 15_000;
const panels = [
  'status-bar',
  'dashboard-analytics',
  'all-time',
  'summaries',
  'top-projects',
  'stats',
  'durations',
];

// One clock for both layouts. Hidden panels have no active observers.
// TanStack coalesces subscribers with the same key, including the two status tiles.
export function DashboardRefresh() {
  const client = useQueryClient();
  const userId = useWakaclockUserStore((state) => state.userId);

  useEffect(() => {
    if (!userId) return;
    let stopped = false;
    let running = false;
    let timer: number | undefined;
    const visible = () => !stopped && document.visibilityState === 'visible' && navigator.onLine;

    function schedule() {
      if (visible() && !running) timer = window.setTimeout(refresh, PERIOD);
    }

    async function refresh() {
      if (!visible() || running) return;
      running = true;
      try {
        const queries = client.getQueryCache().findAll({
          type: 'active',
          predicate: ({ queryKey: [root, panel, owner] }) =>
            root === 'wakaclock' && owner === userId && panels.includes(String(panel)),
        });
        queries.sort(
          (a, b) => panels.indexOf(String(a.queryKey[1])) - panels.indexOf(String(b.queryKey[1]))
        );
        for (let i = 0; visible() && i < queries.length; i += 2) {
          await Promise.all(
            queries.slice(i, i + 2).map(({ queryKey }) =>
              client.refetchQueries(
                {
                  queryKey,
                  exact: true,
                  type: 'active',
                  fetchStatus: 'idle',
                  predicate: ({ state }) =>
                    Date.now() - Math.max(state.dataUpdatedAt, state.errorUpdatedAt) >= 10_000,
                },
                { cancelRefetch: false }
              )
            )
          );
        }
      } finally {
        running = false;
        schedule();
      }
    }

    function resume() {
      window.clearTimeout(timer);
      void refresh();
    }

    schedule();
    document.addEventListener('visibilitychange', resume);
    window.addEventListener('online', resume);
    return () => {
      stopped = true;
      window.clearTimeout(timer);
      document.removeEventListener('visibilitychange', resume);
      window.removeEventListener('online', resume);
    };
  }, [client, userId]);

  return null;
}
