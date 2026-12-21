import { render, screen } from '@testing-library/react';
import { expect, it } from 'vitest';

import {
  ProjectDistribution,
  ProjectShare,
  TimeBar,
  share,
} from '@/app/dashboard/(auth)/wakaclock/projects/project-visuals';

const range = { start: '2026-12-01', end: '2026-12-14' };
const atlas = { project_id: 'atlas', name: 'Atlas', total_seconds: 72000 };
const studio = { project_id: 'studio', name: 'Studio', total_seconds: 108000 };
const summary = {
  active_days: 12,
  project_seconds: 72000,
  all_projects_seconds: 180000,
  last_activity_at: null,
};

it('keeps the range denominator and dates when more projects are loaded or sorted', () => {
  const { rerender } = render(
    <ProjectDistribution {...range} count={2} total={180000} items={[atlas]} />
  );
  expect(screen.getByText('50h')).toBeVisible();
  expect(screen.getByRole('link', { name: /Atlas/ })).toHaveAttribute(
    'href',
    '/dashboard/wakaclock/projects/atlas?start=2026-12-01&end=2026-12-14'
  );
  expect(screen.getByText('Remaining time')).toBeVisible();
  expect(screen.getByText(/not yet loaded/)).toBeVisible();
  expect(screen.getByRole('link', { name: /Atlas/ })).toHaveTextContent('40.0%');
  rerender(<ProjectDistribution {...range} count={2} total={180000} items={[studio, atlas]} />);
  expect(screen.getAllByRole('link')[0]).toHaveTextContent('Studio');
  expect(screen.getByRole('link', { name: /Atlas/ })).toHaveTextContent('40.0%');
  expect(screen.queryByText('Remaining time')).toBeNull();
});

it('keeps undisplayed rows in the remaining share', () => {
  const items = Array.from({ length: 6 }, (_, i) => ({
    ...atlas,
    project_id: String(i),
    name: 'Studio ' + i,
    total_seconds: 600,
  }));
  render(<ProjectDistribution {...range} items={items} count={6} total={3600} />);
  expect(screen.getAllByRole('link')).toHaveLength(5);
  expect(screen.getByText('Remaining time').parentElement).toHaveTextContent('10m');
});

it('compares filtered project time with all projects without adding AI time', () => {
  const { rerender } = render(
    <ProjectShare
      name="Atlas"
      days={14}
      branch="all"
      summary={{ ...summary, ai_measured_seconds: 1500, ai_additional_seconds: 600 }}
    />
  );
  expect(screen.getByText('40.0%')).toBeVisible();
  expect(screen.getByText('20h of 50h')).toBeVisible();
  expect(screen.getByText('12 of 14')).toBeVisible();
  rerender(
    <ProjectShare
      name="Atlas"
      days={14}
      branch="main"
      summary={{ ...summary, project_seconds: 36000 }}
    />
  );
  expect(screen.getByText('20.0%')).toBeVisible();
  expect(screen.getByText('10h of 50h')).toBeVisible();
});

it('keeps a measured zero distinct from an unavailable denominator', () => {
  expect(share(0, 10)).toBe(0);
  expect(share(10, 0)).toBeNull();
  expect(share(11, 10)).toBeNull();
  expect(share(10, Number.NaN)).toBeNull();
  const { container } = render(<TimeBar percent={null} />);
  expect(container).toBeEmptyDOMElement();
});

it('does not paint a misleading ring for empty or inconsistent data', () => {
  const { rerender } = render(<ProjectDistribution {...range} items={[]} count={0} total={0} />);
  expect(screen.getByText(/Time split unavailable/)).toBeVisible();
  rerender(<ProjectDistribution {...range} items={[atlas, studio]} count={2} total={110000} />);
  expect(screen.getByText(/Time split unavailable/)).toBeVisible();
  expect(screen.queryByText(/%/)).toBeNull();
});
