import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen } from '@testing-library/react';
import { beforeEach, expect, it, vi } from 'vitest';
import { WorkSessionReplay } from '@/components/wakaclock/work-session-replay';
import { WakaclockError } from '@/lib/wakaclock/client';

const mocks = vi.hoisted(() => ({ page: vi.fn(), check: vi.fn(), preset: vi.fn() }));
vi.mock('@/components/active-theme', () => ({ useActivePreset: mocks.preset }));
vi.mock('@/lib/wakaclock/work-sessions', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/wakaclock/work-sessions')>()),
  getSessionEvidence: mocks.page,
}));
const event = {
  occurred_at: 12345,
  event_id: 'a'.repeat(64),
  actor: 'ai_verified',
  agent: 'codex',
  revision: 0,
};
const first = { operations: [event], next_cursor: 'next' };
const last = {
  operations: [
    { ...event, event_id: 'd'.repeat(64), agent: null, actor: 'unknown', occurred_at: 12346 },
  ],
  next_cursor: null,
};
beforeEach(({ task }) => {
  mocks.preset.mockReturnValue(task.file.projectName);
  mocks.check.mockResolvedValue('same');
});
function mount() {
  render(
    <QueryClientProvider client={new QueryClient()}>
      <WorkSessionReplay
        checkEvidenceRevision={mocks.check}
        userId="test"
        id={'b'.repeat(64)}
        revision={'c'.repeat(64)}
      />
    </QueryClientProvider>
  );
}
it.each([400, 409])('reloads from the beginning after cursor error %i', async (status) => {
  mocks.check.mockResolvedValueOnce('unavailable');
  mocks.page
    .mockResolvedValueOnce(first)
    .mockRejectedValueOnce(new WakaclockError('expired', status))
    .mockResolvedValueOnce(last);
  mount();
  expect(await screen.findByRole('link', { name: /Check local diff/ })).toHaveAttribute(
    'href',
    expect.stringContaining('revision=0')
  );
  fireEvent.click(screen.getByText('Next'));
  fireEvent.click(await screen.findByText('Reload replay'));
  expect(await screen.findByText(/Agent unavailable/)).toBeVisible();
  expect(screen.getByText(/Additions unavailable/)).toBeVisible();
  expect(screen.queryByRole('link')).toBeNull();
  expect(mocks.page.mock.calls.map((args) => args[1])).toEqual([undefined, 'next', undefined]);
});
it.each([409, 503])('retries the initial page after error %i', async (status) => {
  mocks.page
    .mockRejectedValueOnce(new WakaclockError('failed', status))
    .mockResolvedValueOnce(first);
  mount();
  fireEvent.click(await screen.findByText('Retry replay'));
  expect(await screen.findByText('Next')).toBeEnabled();
  expect(mocks.check).toHaveBeenCalledTimes(status === 409 ? 2 : 0);
});
it.each([{ revision: -1 }, { revision: 1.5 }, { revision: 4294967296 }, { event_id: 'invalid' }])(
  'withholds invalid links for %o',
  async (invalid) => {
    mocks.page
      .mockResolvedValueOnce({ ...first, operations: [{ ...event, ...invalid }] })
      .mockResolvedValueOnce(last);
    mocks.check.mockResolvedValueOnce('unavailable');
    mount();
    fireEvent.click(await screen.findByText('Play'));
    expect(await screen.findByText(/Could not check/)).toBeVisible();
    expect(screen.queryByRole('link')).toBeNull();
    fireEvent.click(screen.getByText('Next'));
    expect(await screen.findByRole('heading', { name: 'Event 2' })).toBeVisible();
    fireEvent.click(screen.getByText('Replay'));
    expect(await screen.findByRole('heading', { name: 'Event 1' })).toBeVisible();
  }
);
