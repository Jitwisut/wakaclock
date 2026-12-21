import { fireEvent, render, screen } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import {
  ProjectChart,
  ActivityBars,
  CohortBars,
  CheckChart,
} from '@/app/dashboard/(auth)/wakaclock/project-intelligence/mission-visuals';
import type { ReplayEvent } from '@/lib/wakaclock/analytics';

it('ranks loaded projects without changing source order and keeps an off-list selection', () => {
  const items = [1, 2, 3, 4, 5, 6, 7].map((n) => ({
    name: 'App ' + n,
    project_id: String(n),
    total_seconds: n * 60,
  }));
  const onSelect = vi.fn();
  const view = render(<ProjectChart items={items} selected="1" more onSelect={onSelect} />);
  expect(items[0].name).toBe('App 1');
  expect(screen.getByText(/6 of 7 loaded/)).toBeVisible();
  expect(screen.queryByText('App 2')).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: /App 7 7m/ }));
  expect(onSelect).toHaveBeenCalledWith('7');
  fireEvent.click(screen.getByRole('button', { name: /App 1 1m/ }));
  expect(onSelect).toHaveBeenLastCalledWith('');
  view.rerender(<ProjectChart items={[]} selected="" more={false} onSelect={onSelect} />);
  expect(screen.getByText(/No projects reported/)).toBeVisible();
});
it('compares overlapping times without adding them or filling missing values', () => {
  const view = render(<ActivityBars observed={120} human={60} ai={0} />);
  expect(screen.getByText('0s')).toBeVisible();
  expect(screen.queryByText('3m')).toBeNull();
  expect(view.container.querySelector('[style*="width: 50%"]')).toBeTruthy();
  view.rerender(<ActivityBars observed={120} human={60} />);
  expect(screen.getByText('Unavailable')).toBeVisible();
});
it('excludes PR events from the CI denominator and distinguishes missing checks', () => {
  const kinds: ReplayEvent['kind'][] = ['ci_success', 'ci_failure', 'ci_cancelled', 'pr_merged'];
  const events = kinds.map((kind) => ({
    kind,
    id: kind,
    number: 1,
    at: 1,
    url: '',
    repository: 'test',
    project_ids: [],
  }));
  const view = render(<CheckChart events={events} />);
  expect(screen.getAllByRole('listitem')).toHaveLength(3);
  expect(screen.getByText('Failed')).toHaveTextContent('Failed 1');
  view.rerender(<CheckChart events={events.slice(-1)} />);
  expect(screen.getByText(/No confirmed CI checks/)).toBeVisible();
});
it('keeps reported outcomes and cost coverage separate', () => {
  render(<CohortBars stats={{ completed: 0, eligible: 0, priced: 3, received: 4 }} />);
  expect(screen.getByText('Unavailable')).toBeVisible();
  expect(screen.getByText('3 / 4')).toBeVisible();
});
