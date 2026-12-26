import { render, screen, fireEvent } from '@testing-library/react';
import { it, expect, vi } from 'vitest';
import { AnalyticsFilterBar as Native } from '@/components/wakaclock/analytics/analytics-filter-bar.native';
import { AnalyticsFilterBar as Classic } from '@/components/wakaclock/analytics/analytics-filter-bar.classic';
it.each([
  ['classic', Classic],
  ['cinema', Native],
] as const)('keeps the project locked when changing and clearing %s filters', (_, Bar) => {
  const resolved = Intl.DateTimeFormat().resolvedOptions();
  vi.spyOn(Intl.DateTimeFormat.prototype, 'resolvedOptions').mockReturnValue({
    ...resolved,
    timeZone: '',
  });
  const onSetFilter = vi.fn();
  const options = {
    projects: [{ name: 'Demo', key: 'id', total_seconds: 10 }],
    languages: [{ name: 'Rust', key: 'rs', total_seconds: 10 }],
    categories: [],
    editors: [],
    operating_systems: [],
  };
  const props = {
    onSetFilter,
    onReset: vi.fn(),
    onSetRange: vi.fn(),
    options,
    filters: { start: '2026-10-01', end: '2026-10-02', timezone: 'UTC' },
  };
  const view = render(<Bar {...props} lockedProjectId="id" />);
  expect(screen.getByText('Demo')).toBeVisible();
  for (const [name, value] of [
    ['Language', 'rs'],
    ['Source', 'ai'],
  ]) {
    const select = screen.getByRole('combobox', { name: new RegExp(name, 'i') });
    for (const choice of [value, 'all']) fireEvent.change(select, { target: { value: choice } });
  }
  expect(onSetFilter.mock.calls).toEqual([
    ['language', 'rs'],
    ['language', undefined],
    ['source', 'ai'],
    ['source', undefined],
  ]);
  view.rerender(<Bar {...props} lockedProjectId="unknown" />);
  expect(screen.getByText('Selected project')).toBeVisible();
});
