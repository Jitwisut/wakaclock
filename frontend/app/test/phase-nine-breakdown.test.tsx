import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { expect, it } from 'vitest';

import {
  BreakdownList,
  EstimatedSpendCard,
  hasAnalyticsData,
} from '@/app/dashboard/(auth)/wakaclock/components/phase-nine-dashboard';

const items = Array.from({ length: 25 }, (_, index) => ({
  name: `Language ${index + 1}`,
  percentage: 4,
  text: '1m',
  value: 60,
}));

it('expands beyond twenty rows without recalculating percentages and collapses by keyboard', async () => {
  const user = userEvent.setup();
  render(<BreakdownList items={items} title="Languages" />);
  expect(screen.getAllByText('1m · 4.0%')).toHaveLength(5);
  const toggle = screen.getByRole('button', { name: 'Show all 25 Languages' });
  expect(toggle).toHaveAttribute('aria-expanded', 'false');
  await user.click(toggle);
  expect(toggle).toHaveAttribute('aria-expanded', 'true');
  expect(screen.getAllByText('1m · 4.0%')).toHaveLength(25);
  expect(screen.getByText('Language 25')).toBeVisible();
  await user.keyboard('{Enter}');
  expect(screen.queryByText('Language 6')).toBeNull();
  expect(toggle).toHaveFocus();
});

it('omits the toggle for short lists and empty ranges', () => {
  const { rerender } = render(<BreakdownList items={items.slice(0, 5)} title="Languages" />);
  expect(screen.queryByRole('button')).toBeNull();
  rerender(<BreakdownList items={[]} title="Languages" />);
  expect(screen.getByText('Nothing recorded in this range.')).toBeVisible();
  expect(screen.queryByRole('button')).toBeNull();
});

it('distinguishes partial spending, missing estimates and a confirmed zero', () => {
  const { rerender } = render(<EstimatedSpendCard amount={1500000} coverage={85} />);
  expect(screen.getByText('$1.50')).toBeVisible();
  expect(screen.getByText(/Excludes unpriced events/)).toBeVisible();
  rerender(<EstimatedSpendCard amount={null} coverage={0} />);
  expect(screen.getByText('Unavailable')).toBeVisible();
  rerender(<EstimatedSpendCard amount={1} coverage={100} />);
  expect(screen.getByText('<$0.01')).toBeVisible();
  rerender(<EstimatedSpendCard amount={0} coverage={100} />);
  expect(screen.getByText('$0.00')).toBeVisible();
});

it('keeps usage and short activity visible when average daily duration rounds to zero', () => {
  expect(hasAnalyticsData(0, null, null, false)).toBe(false);
  expect(hasAnalyticsData(0, 120, 1, false)).toBe(true);
  expect(hasAnalyticsData(1, 0, 0, false)).toBe(true);
  expect(hasAnalyticsData(0, 0, 0, true)).toBe(true);
});
