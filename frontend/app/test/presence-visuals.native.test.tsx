import { fireEvent, render, screen } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { Comparison, RoomRing } from '@/components/presence/PresenceVisuals';
import { TeamRhythm } from '@/components/presence/TeamRhythm';

const heatmap = vi.hoisted(() => vi.fn());
vi.mock('@/lib/wakaclock/endpoints-v2', () => ({
  listOrganizations: async () => [{ id: 'studio', name: 'Studio' }],
  getOrganizationPresenceHeatmapV2: heatmap,
}));

it('updates the live split, keeping inactive members in the room total', () => {
  const view = render(<RoomRing coding={2} idle={1} offline={1} />);
  const ring = screen.getByRole('img', { name: '2 coding, 1 idle, 1 inactive' });
  expect(
    Array.from(ring.querySelectorAll('circle'), (c) => c.getAttribute('stroke-dasharray'))
  ).toEqual(['2 4', '1 4', '1 4']);
  view.rerender(<RoomRing coding={0} idle={1} offline={3} />);
  expect(screen.getByRole('img')).toHaveAccessibleName('0 coding, 1 idle, 3 inactive');
  view.rerender(<RoomRing coding={0} idle={0} offline={0} />);
  expect(screen.queryByRole('img')).toBeNull();
});
it('shares a scale within each pair and distinguishes missing from zero', () => {
  const view = render(<Comparison current={60} previous={120} days={false} />);
  const widths = () =>
    Array.from(
      view.container.querySelectorAll('span > span'),
      (el) => (el as HTMLElement).style.width
    );
  expect(widths()).toEqual(['50%', '100%']);
  view.rerender(<Comparison current={7} previous={0} days />);
  expect(widths()).toEqual(['100%', '0%']);
  view.rerender(<Comparison current={0} days />);
  expect(widths()).toEqual(['0%']);
});
it('exposes only public totals on tap and removes the readout when the range is suppressed', async () => {
  heatmap
    .mockResolvedValueOnce({
      cells: [Array.from({ length: 24 }, (_, i) => (i === 2 ? 600 : 0))],
      hidden_slots: 1,
      total_seconds: 600,
      session_count: 2,
      peak: { hour: 2, weekday: 0, seconds: 600 },
    })
    .mockResolvedValueOnce({ suppressed: true });
  render(<TeamRhythm />);
  fireEvent.pointerDown(await screen.findByRole('cell', { name: 'Mon 02:00: 10m together' }));
  expect(screen.getByText('Mon 02:00: 10m together')).toBeVisible();
  fireEvent.pointerDown(screen.getByRole('cell', { name: 'Mon 03:00: no public total' }));
  expect(screen.getByText('Mon 03:00: no public total')).toBeVisible();
  fireEvent.click(screen.getByRole('button', { name: '2 weeks' }));
  expect(await screen.findByText(/at least three people/)).toBeVisible();
  expect(screen.queryByRole('table')).toBeNull();
  expect(screen.queryByText(/no public total/)).toBeNull();
});
