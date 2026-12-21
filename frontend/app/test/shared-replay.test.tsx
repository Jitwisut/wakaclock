import { act, render, screen, within } from '@testing-library/react';
import { beforeEach, expect, it, vi } from 'vitest';
import { SharedReplay } from '@/app/(replay-share)/shared/replay/shared-replay';
import { getPublicProjectReplay } from '@/lib/wakaclock/project-intelligence';

vi.mock('@/lib/wakaclock/project-intelligence', () => ({ getPublicProjectReplay: vi.fn() }));
const load = vi.mocked(getPublicProjectReplay);
const empty = {
  created_at: '2026-12-01T00:00:00Z',
  snapshot: { schema_version: 1 as const, events: [] },
};
beforeEach(() => {
  load.mockReset();
  window.history.replaceState(null, '', '/shared/replay#private-link');
});
it('counts operations without changing relative days or disclosing the link', async () => {
  load.mockResolvedValue({
    ...empty,
    snapshot: {
      schema_version: 1,
      events: [
        { category: 'verified_agent', day_offset: 0 },
        { category: 'other', day_offset: 2 },
        { category: 'verified_agent', day_offset: 2 },
      ],
    },
  });
  render(<SharedReplay />);
  const chart = within(await screen.findByRole('figure'));
  expect(chart.getByText('Verified AI').parentElement).toHaveTextContent('Verified AI2');
  expect(chart.getByText('Unattributed AI').parentElement).toHaveTextContent('Unattributed AI0');
  expect(screen.getAllByRole('listitem').map((el) => el.textContent)).toEqual([
    'Verified AI operationDay 1',
    'Other recorded operationDay 3',
    'Verified AI operationDay 3',
  ]);
  expect(document.body).not.toHaveTextContent('private-link');
});
it('discards the previous response on hash change and distinguishes empty from unavailable', async () => {
  let resolve!: (value: typeof empty) => void;
  load
    .mockReturnValueOnce(
      new Promise((done) => {
        resolve = done;
      })
    )
    .mockRejectedValueOnce(new Error('private-link'))
    .mockResolvedValueOnce(empty);
  render(<SharedReplay />);
  expect(screen.getByRole('status')).toHaveTextContent('Loading replay');
  function change(hash: string) {
    window.history.replaceState(null, '', hash);
    window.dispatchEvent(new Event('hashchange'));
  }
  await act(async () => change('#second'));
  expect(load.mock.calls[0][1].aborted).toBe(true);
  await act(async () => resolve(empty));
  expect(screen.getByRole('alert')).toHaveTextContent('This replay is unavailable.');
  expect(document.body).not.toHaveTextContent('private-link');
  await act(async () => change('#third'));
  expect(screen.getByText('No recorded operations.')).toBeVisible();
  expect(screen.queryByRole('figure')).toBeNull();
});
