import { fireEvent, render, screen } from '@testing-library/react';
import { expect, it } from 'vitest';

import {
  WorkChart,
  WeekBars,
} from '@/app/dashboard/(auth)/wakaclock/teams/components/team-activity.native';
import type { TeamWorkItem, TeamWeeklyComparison } from '@/lib/wakaclock/team-types';

const pr: TeamWorkItem = {
  kind: 'pull_request',
  repository_id: 'a',
  state: 'closed',
  external_id: 1,
  number: 1,
  ready_at: null,
  opened_at: '2026-12-01',
  closed_at: '2026-12-02',
  merged_at: '2026-12-02',
  first_review_at: null,
  session_details: 'withheld',
  synced_at: '2026-12-02',
};
const issue = { ...pr, kind: 'issue', repository_id: 'b', merged_at: null };
it('counts each scoped item once and distinguishes a merged PR from a closed issue', () => {
  render(<WorkChart items={[pr, pr, issue]} />);
  expect(screen.getByText('2')).toBeInTheDocument();
  expect(screen.getByText('Merged').nextElementSibling).toHaveTextContent('1');
  fireEvent.click(screen.getByRole('button', { name: 'Issues' }));
  expect(screen.queryByText('Merged')).toBeNull();
  expect(screen.getByText('Closed').nextElementSibling).toHaveTextContent('1');
  fireEvent.click(screen.getByRole('button', { name: 'Pull requests' }));
  expect(screen.getByText('Closed').nextElementSibling).toHaveTextContent('0');
});
it('drops previous counts on replacement and keeps unrecognized states separate', () => {
  const { rerender } = render(<WorkChart items={[{ ...issue, state: 'unknown' }]} />);
  expect(screen.getByText('Other').nextElementSibling).toHaveTextContent('1');
  rerender(<WorkChart items={[]} />);
  expect(screen.queryByText('Other')).toBeNull();
  expect(screen.getByText(/No matching/)).toBeInTheDocument();
});
it('compares each pair on one scale and hides bars for a withheld baseline', () => {
  const change: TeamWeeklyComparison['changes'][number] = {
    baseline_value: '7',
    followup_value: '14',
    baseline_coverage: null,
    followup_coverage: null,
    metric: 'pr_count',
    difference: '7',
    percent_change: 100,
    reason: '',
    status: 'available',
    unit: 'pull_requests',
  };
  const { container, rerender } = render(<WeekBars change={change} />);
  expect(container.querySelector('i')).toHaveStyle({ width: '50%' });
  rerender(<WeekBars change={{ ...change, baseline_value: null }} />);
  expect(container).toBeEmptyDOMElement();
});
