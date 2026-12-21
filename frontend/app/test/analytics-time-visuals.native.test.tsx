import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { it, expect, vi } from 'vitest';

import { AttributionOverview } from '@/app/dashboard/(auth)/wakaclock/analytics/human-ai/components/attribution-overview.native';
import { TimeBar, Dial } from '@/components/wakaclock/analytics/analytics-time-visuals';
import { BreakdownList } from '@/components/wakaclock/analytics/breakdown-list.native';
import type { AnalyticsExplorerResponse } from '@/lib/wakaclock/analytics';

it('uses all items for the scale and keeps filtering independent of the time toggle', async () => {
  const pick = vi.fn();
  const items = Array.from({ length: 12 }, (_, i) => ({
    name: 'Repo ' + i,
    key: String(i),
    total_seconds: i === 0 ? 660 : 60,
  }));
  const { container } = render(<BreakdownList items={items} title="Projects" onSelect={pick} />);
  const first = screen.getByRole('button', { name: /Repo 0/ });
  expect(first).toHaveTextContent('11m · 50.0%');
  expect(first.querySelector('[aria-hidden] > span')).toHaveStyle({ width: '50%' });
  expect(screen.queryByText('Repo 10')).toBeNull();
  const toggle = screen.getByRole('switch', { name: /Show times/ });
  toggle.focus();
  await userEvent.keyboard('{Enter}');
  expect(toggle).toHaveAttribute('aria-checked', 'true');
  expect(container.querySelector('[data-values="true"]')).toBeInTheDocument();
  expect(pick).not.toHaveBeenCalled();
  await userEvent.click(first);
  expect(pick).toHaveBeenCalledWith(items[0]);
});
it('does not offer a time toggle for empty results', () => {
  render(<BreakdownList items={[]} title="Editors" />);
  expect(screen.getByText('No data in this filter.')).toBeVisible();
  expect(screen.queryByRole('switch')).toBeNull();
});
it('avoids invalid geometry for an empty range and updates the dial for a new range', () => {
  const { container, rerender } = render(
    <>
      <TimeBar value={0} total={0} />
      <Dial value={0} total={0}>
        0
      </Dial>
    </>
  );
  expect(container.querySelector('[aria-hidden] > span')).toHaveStyle({ width: '0%' });
  expect(container.querySelector('[stroke-dasharray]')).toHaveAttribute('stroke-dasharray', '0 1');
  rerender(
    <Dial value={3} total={4}>
      3
    </Dial>
  );
  expect(container.querySelector('[stroke-dasharray]')).toHaveAttribute(
    'stroke-dasharray',
    '0.75 1'
  );
});
it('distinguishes a missing actor measurement from a measured zero', () => {
  const data = {
    summary: { total_seconds: 3600, human_seconds: 3600, ai_verified_seconds: 0 },
  } as AnalyticsExplorerResponse;
  render(<AttributionOverview data={data} onSelect={vi.fn()} trustHref="/trust" />);
  expect(screen.getByRole('button', { name: /AI inferred/ })).toHaveTextContent('Unavailable');
  expect(screen.getByRole('button', { name: /AI verified/ })).toHaveTextContent(
    'No activity in this range'
  );
});
