import { WakaclockError } from '@/lib/wakaclock/client';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import ImportPage from '@/app/dashboard/(auth)/wakaclock/import/page.native';
import { formatDurationShort } from '@/lib/wakaclock/format';
import type { WakaTimeImportJob } from '@/lib/wakaclock/measurement-types';

const api = vi.hoisted(() => ({
  getProjects: vi.fn(),
  getStatusBar: vi.fn(),
  startWakaTimeImport: vi.fn(),
  getWakaTimeImport: vi.fn(),
  previewWakaTimeImportChunk: vi.fn(),
  uploadWakaTimeImportChunk: vi.fn(),
  completeWakaTimeImport: vi.fn(),
}));
vi.mock('@/lib/wakaclock/endpoints', () => api);
vi.mock('@/lib/wakaclock/endpoints-v2', () => api);
vi.mock('@/lib/wakaclock/user-store', () => ({
  useWakaclockUserStore: (select: (s: { userId: string }) => unknown) => select({ userId: 'demo' }),
}));
vi.mock('@/components/wakaclock/require-user', () => ({
  RequireUser: ({ children }: { children: React.ReactNode }) => children,
}));
vi.mock('@/components/wakaclock/requires-postgres', () => ({
  RequiresPostgres: ({ children }: { children: React.ReactNode }) => children,
}));
vi.mock('@/lib/wakaclock/wakatime-import-chunks', () => ({
  splitWakaTimeExport: () => ['first', 'second'],
}));

const job: WakaTimeImportJob = {
  id: 'job',
  received_chunks: [],
  total_chunks: 2,
  completed: false,
  imported_heartbeats: 0,
  skipped_heartbeats: 0,
  issue_counts: {},
  possible_legacy_duplicates: 0,
  confirmed_legacy_ambiguity_chunks: 0,
  legacy_scan_limited_chunks: 0,
  before_total_seconds: 3600,
  after_total_seconds: null,
  net_change_seconds: null,
  before_calculation_version: '1',
  after_calculation_version: null,
};
const partial = { ...job, received_chunks: [0], imported_heartbeats: 8, skipped_heartbeats: 2 };
const full = { ...partial, received_chunks: [0, 1], imported_heartbeats: 18 };
const complete = {
  ...full,
  completed: true,
  after_total_seconds: 7200,
  net_change_seconds: 3600,
  after_calculation_version: '1',
};
const preview = { possible_legacy_duplicates: 0, legacy_scan_limited: false };
beforeEach(() => {
  vi.resetAllMocks();
  vi.stubGlobal('crypto', {
    randomUUID: () => 'job',
    subtle: { digest: async () => new Uint8Array([1]).buffer },
  });
  api.startWakaTimeImport.mockResolvedValue(job);
  api.previewWakaTimeImportChunk.mockResolvedValue(preview);
  api.uploadWakaTimeImportChunk.mockImplementation(async (_id, index) =>
    index === 0 ? partial : full
  );
  api.completeWakaTimeImport.mockResolvedValue(complete);
});
afterEach(() => {
  vi.unstubAllGlobals();
  localStorage.removeItem('atoaxis:wakatime-import:demo:01');
});
function choose() {
  fireEvent.change(screen.getByLabelText('WakaTime JSON export'), {
    target: { files: [{ text: async () => 'demo' }] },
  });
}
function start() {
  render(<ImportPage />);
  choose();
  fireEvent.click(screen.getByRole('button', { name: 'Review and import history' }));
}

it('waits for final confirmation at 100% and resets the summary for another file', async () => {
  let finish!: (job: WakaTimeImportJob) => void;
  api.completeWakaTimeImport.mockReturnValue(
    new Promise((resolve) => {
      finish = resolve;
    })
  );
  start();
  expect(await screen.findByText('Confirming import')).toBeVisible();
  expect(screen.getByRole('progressbar')).toHaveAttribute('aria-valuenow', '2');
  expect(screen.getByLabelText('WakaTime JSON export')).toBeDisabled();
  expect(screen.queryByText('Import complete')).toBeNull();
  finish(complete);
  expect(await screen.findByText('Import complete')).toBeVisible();
  expect(screen.getByText(formatDurationShort(7200))).toBeVisible();
  expect(screen.getByText('+' + formatDurationShort(3600))).toBeVisible();
  choose();
  expect(screen.queryByText('Imported heartbeats')).toBeNull();
  expect(screen.getByRole('progressbar')).not.toHaveAttribute('aria-valuenow');
});

it('preserves confirmed progress after failure and retries only the missing chunk', async () => {
  api.uploadWakaTimeImportChunk
    .mockResolvedValueOnce(partial)
    .mockRejectedValueOnce(new Error('Offline'));
  api.getWakaTimeImport.mockResolvedValue(partial);
  start();
  expect(await screen.findByText('Import interrupted')).toBeVisible();
  expect(screen.getByText('50%')).toBeVisible();
  fireEvent.click(screen.getByRole('button', { name: 'Review and import history' }));
  await screen.findByText('Import complete');
  expect(api.startWakaTimeImport).toHaveBeenCalledTimes(1);
  expect(api.uploadWakaTimeImportChunk.mock.calls.map((call) => call[1])).toEqual([0, 1, 1]);
  expect(api.previewWakaTimeImportChunk.mock.calls.map((call) => call[1])).toEqual([0, 1, 1]);
});

it('waits for explicit consent and keeps incompatible calculation warnings visible', async () => {
  api.previewWakaTimeImportChunk.mockResolvedValue({
    ...preview,
    possible_legacy_duplicates: 2,
    legacy_scan_limited: true,
  });
  api.getWakaTimeImport.mockResolvedValue(job);
  api.completeWakaTimeImport.mockResolvedValue({
    ...complete,
    after_calculation_version: '2',
    legacy_scan_limited_chunks: 1,
    possible_legacy_duplicates: 4,
    confirmed_legacy_ambiguity_chunks: 2,
  });
  start();
  await screen.findByText('Review required');
  expect(api.uploadWakaTimeImportChunk).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: 'Continue with possible duplicates' }));
  await waitFor(() => expect(screen.getByText(/Calculation version changed/)).toBeVisible());
  expect(screen.getByText(/You confirmed/)).toBeVisible();
  expect(screen.getByText(/legacy lookup reached/)).toBeVisible();
  expect(api.uploadWakaTimeImportChunk).toHaveBeenCalledWith('job', 0, 'first', true);
  expect(screen.getByText('Account time · UTC').parentElement?.querySelectorAll('i')).toHaveLength(
    0
  );
});

it.each([404, 503, null])(
  'only restarts a saved import after a confirmed 404 (status %s)',
  async (status) => {
    localStorage.setItem('atoaxis:wakatime-import:demo:01', 'saved');
    api.getWakaTimeImport.mockRejectedValue(
      status === null ? 'offline' : new WakaclockError('read failed', status)
    );
    start();
    if (status === 404) {
      await screen.findByText('Import complete');
      expect(api.startWakaTimeImport).toHaveBeenCalledTimes(1);
    } else {
      await screen.findByText(status === null ? /Import failed. Select/ : /read failed/);
      expect(api.startWakaTimeImport).not.toHaveBeenCalled();
      expect(api.uploadWakaTimeImportChunk).not.toHaveBeenCalled();
    }
  }
);

it.each([true, false])('never uploads received chunks again (completed %s)', async (completed) => {
  localStorage.setItem('atoaxis:wakatime-import:demo:01', 'saved');
  const result = {
    ...complete,
    possible_legacy_duplicates: 3,
    net_change_seconds: -30,
    after_total_seconds: 3570,
    issue_counts: { missing_time: 2 },
  };
  api.getWakaTimeImport.mockResolvedValue(completed ? result : full);
  api.completeWakaTimeImport.mockResolvedValue(result);
  start();
  await screen.findByText('Import complete');
  expect(screen.getByText(/Review this import/)).toBeVisible();
  expect(screen.getByText('missing time: 2')).toBeVisible();
  expect(api.completeWakaTimeImport).toHaveBeenCalledTimes(completed ? 0 : 1);
  expect(api.uploadWakaTimeImportChunk).not.toHaveBeenCalled();
  expect(api.previewWakaTimeImportChunk).not.toHaveBeenCalled();
});

it('reports missing data separately from connectivity failures and recovers on retry', async () => {
  api.getStatusBar
    .mockRejectedValueOnce('offline')
    .mockRejectedValueOnce(new Error('retry later'))
    .mockResolvedValueOnce({ heartbeat_count: 0 })
    .mockResolvedValue({ heartbeat_count: 4, last_heartbeat_at: 12345 });
  api.getProjects
    .mockResolvedValueOnce({ data: [] })
    .mockResolvedValueOnce({ data: [] })
    .mockResolvedValueOnce({ data: [] })
    .mockResolvedValue({ data: [{ name: 'First' }, { name: 'Second' }] });
  render(<ImportPage />);
  for (const text of ['Connection check failed.', 'retry later', 'none yet', 'First, Second']) {
    fireEvent.click(screen.getByRole('button', { name: /Check heartbeat and project/ }));
    expect(await screen.findByText(text)).toBeVisible();
  }
  expect(screen.queryByText('none yet')).toBeNull();
});
