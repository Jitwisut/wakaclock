import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { expect, it } from 'vitest';

import {
  insightsFixture,
  insightsStatsFixture,
} from '@/.storybook/stories/wakaclock/insights.fixtures';
import { DashboardPanelsProvider } from '@/components/dashboard-panels';
import { InsightsReport } from '@/components/wakaclock/insights/insights-workspace.native';

function showReport(data = insightsFixture) {
  return render(
    <DashboardPanelsProvider>
      <InsightsReport data={data} stats={insightsStatsFixture} />
    </DashboardPanelsProvider>
  );
}

it('compares the average and busiest day against the same scale and draws active days', () => {
  showReport();
  const summary = screen.getByLabelText('Period summary');
  const bars = summary.querySelectorAll('span[aria-hidden] > span');
  expect(bars[0]).toHaveStyle({ width: '60%' });
  expect(bars[1]).toHaveStyle({ width: '100%' });
  expect(summary.querySelector('[stroke-dasharray]')).toHaveAttribute(
    'stroke-dasharray',
    `${6 / 7} 1`
  );
});
it('keeps full-range proportions and exact times when searching or selecting a row', async () => {
  showReport();
  const user = userEvent.setup();
  const toggle = screen.getByRole('switch', { name: 'Show times for Share of recorded time' });
  toggle.focus();
  await user.keyboard(' ');
  expect(toggle).toBeChecked();
  await user.type(screen.getByRole('textbox', { name: 'Search entries' }), 'Shell');
  const table = within(screen.getByRole('table'));
  expect(table.getByText('1.9%')).toBeInTheDocument();
  expect(table.getAllByText('20m')).toHaveLength(2);
  await user.click(table.getByRole('button', { name: /Shell/ }));
  expect(screen.getByRole('complementary')).toHaveTextContent('20m');
  expect(toggle).toBeChecked();
});
it('compares AI and editor measurements independently without adding overlapping time', async () => {
  showReport();
  const toggle = screen.getByRole('switch', { name: 'Show times for Compared on one scale' });
  await userEvent.click(toggle);
  const ai = screen.getByText('Measured AI total').nextElementSibling;
  expect(ai).toHaveTextContent('6h');
  expect(ai?.querySelector('[aria-hidden] > span')).toHaveStyle({ width: '37.5%' });
  expect(screen.getByText('Editor-only activity').nextElementSibling).toHaveTextContent('16h');
});
