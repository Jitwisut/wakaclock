import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen } from '@testing-library/react';
import { expect, it, vi } from 'vitest';

import { HealthSummary } from '@/app/dashboard/(auth)/wakaclock/sync/components/ai-data-health';

import { SyncStatusPanel as Classic } from '@/app/dashboard/(auth)/wakaclock/sync/components/sync-status-panel.classic';
import { SyncStatusPanel as Native } from '@/app/dashboard/(auth)/wakaclock/sync/components/sync-status-panel.native';
import { getAiDataHealth } from '@/lib/wakaclock/endpoints-v2';

vi.mock('@/lib/wakaclock/user-store', () => ({ useWakaclockUserStore: () => 'test-user' }));
vi.mock('@/lib/wakaclock/endpoints-v2', () => ({
  getAiDataHealth: vi.fn(),
  getDeliveryStatus: async () => ({ devices: [] }),
}));

it.each([Classic, Native])(
  'keeps AI status visible when the device list is empty',
  async (Panel) => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    vi.mocked(getAiDataHealth).mockResolvedValueOnce({
      now: 1,
      coverage: [],
      pricing: null,
      reports: [],
    });
    const view = render(
      <QueryClientProvider client={client}>
        <Panel />
      </QueryClientProvider>
    );
    expect(await screen.findByText('AI data health')).toBeVisible();
    expect(screen.getByText('No device has reported yet')).toBeVisible();
    expect(screen.getByText('Antigravity')).toBeVisible();
    view.unmount();
    client.clear();
  }
);
it.each([Classic, Native])(
  'reports unavailable data instead of zero on a failed request',
  async (Panel) => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    vi.mocked(getAiDataHealth).mockRejectedValueOnce(new Error('unavailable'));
    const view = render(
      <QueryClientProvider client={client}>
        <Panel />
      </QueryClientProvider>
    );
    expect(await screen.findByText('AI data health unavailable.')).toBeVisible();
    expect(screen.queryByText(/0 queued/)).toBeNull();
    view.unmount();
    client.clear();
  }
);

it.each(['classic', 'native'])(
  'shows partial data and excludes stale queue counts in %s',
  (theme) => {
    const metric = {
      agent: 'codex',
      pending: 2,
      stale: 1,
      failed: 1,
      conflicts: 3,
      unconfirmed: 4,
      schema_errors: 5,
      awaiting: 6,
    };
    render(
      <div data-theme={theme}>
        <HealthSummary
          data={{
            now: 200000,
            pricing: { openai: { checked_at: 10, pending: 1 } },
            coverage: [
              {
                agent: 'codex',
                events: 9,
                distinct_ids: 8,
                missing_model: 2,
                unpriced: 7,
                incomplete_tokens: 1,
                latest: 1,
              },
            ],
            reports: [
              { reported_at: 199999000, metrics: [metric] },
              { reported_at: 1, metrics: [metric] },
            ],
          }}
        />
      </div>
    );
    for (const label of [
      'Codex',
      'Claude Code',
      'Antigravity',
      '3 payload conflicts',
      '7 without an estimate',
      '2 of 9 records priced',
      'Price feed overdue',
      '2 queued · 6 awaiting verification',
      '2 missing model',
      '4 unconfirmed receipts',
    ])
      expect(screen.getByText(label)).toBeVisible();
    expect(screen.getAllByText('No usage received')).toHaveLength(2);
  }
);
it('does not claim empty queues without evidence', () => {
  render(<HealthSummary data={{ now: 1, coverage: [], pricing: null, reports: [] }} />);
  expect(screen.getByText(/Queue status unknown/)).toBeVisible();
  expect(screen.queryByText(/0 queued/)).toBeNull();
});
