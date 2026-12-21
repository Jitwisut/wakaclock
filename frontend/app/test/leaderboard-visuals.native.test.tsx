import { fireEvent, render, screen, within } from '@testing-library/react';
import { expect, it, vi } from 'vitest';

import { BoardMembers } from '@/app/dashboard/(auth)/wakaclock/leaderboards/leaderboard-visuals';

const members = Array.from({ length: 10 }, (_, i) => ({
  joined_at: i < 2 ? '2026-11-01' : '2026-12-01',
  user_id: String(i),
  username: 'User ' + i,
}));
const props = { members, ownerId: '0', viewerId: '0', onRemove: vi.fn(), removing: false };
const list = () => within(screen.getByRole('list', { name: 'Members' }));
it('keeps membership separate from rank, filters joined months and clears searches', () => {
  render(<BoardMembers {...props} />);
  expect(screen.getByText(/Rankings unavailable/)).toBeVisible();
  expect(screen.queryByText('#1')).toBeNull();
  expect(list().getAllByRole('listitem')).toHaveLength(8);
  expect(list().getAllByRole('button', { name: 'Remove' })).toHaveLength(7);
  fireEvent.click(screen.getByRole('button', { name: 'Next' }));
  expect(list().getByText('User 9')).toBeVisible();
  fireEvent.click(screen.getByRole('button', { name: /Nov 2026/ }));
  expect(list().getAllByRole('listitem')).toHaveLength(2);
  fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'user 9' } });
  expect(screen.getByText(/No matching members/)).toBeVisible();
  fireEvent.click(screen.getByRole('button', { name: 'Clear' }));
  expect(list().getByText('User 0')).toBeVisible();
});
it('uses supplied ranks and scores, preserves ties and leaves out incomplete standings', () => {
  const rows = [
    { ...members[0], rank: 3, score: 0 },
    { ...members[1], rank: 1, score: 50 },
    { ...members[2], rank: 1, score: 50 },
    { ...members[3], rank: 4, score: null },
    { ...members[4], rank: 0, score: 88 },
    { ...members[5], rank: 5, score: 10 },
  ];
  render(<BoardMembers {...props} members={rows} />);
  const ranks = within(screen.getByRole('region', { name: 'Rankings' }));
  expect(ranks.getAllByText('#1')).toHaveLength(2);
  expect(ranks.getAllByRole('listitem')[0]).toHaveTextContent('User 1');
  expect(ranks.getByText('#3').parentElement?.querySelector('i')).toHaveStyle({ width: '0%' });
  fireEvent.click(ranks.getByRole('button', { name: 'Show more scores' }));
  expect(ranks.getByText('#5').parentElement?.querySelector('i')).toHaveStyle({ width: '20%' });
  expect(ranks.queryByText('User 3')).toBeNull();
  expect(ranks.queryByText('User 4')).toBeNull();
  expect(list().getByText('User 3')).toBeVisible();
});
it('avoids division by zero and keeps undated members searchable', () => {
  render(
    <BoardMembers {...props} members={[{ ...members[0], joined_at: '', rank: 1, score: 0 }]} />
  );
  expect(screen.getByText('#1').parentElement?.querySelector('i')).toHaveStyle({ width: '0%' });
  expect(screen.getByText(/Date unavailable/)).toBeVisible();
});
