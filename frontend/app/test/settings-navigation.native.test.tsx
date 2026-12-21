import { fireEvent, render, screen, within } from '@testing-library/react';
import Cookies from 'js-cookie';
import { beforeEach, expect, it, vi } from 'vitest';

import SettingsPage from '@/app/dashboard/(auth)/wakaclock/settings/page.native';
import { DashboardPanelsProvider } from '@/components/dashboard-panels';
import { DASHBOARD_PANELS, DASHBOARD_PANELS_COOKIE } from '@/lib/dashboard-panels';

vi.mock('@/components/wakaclock/require-user', () => ({
  RequireUser: ({ children }: { children: React.ReactNode }) => children,
}));
vi.mock('@/app/dashboard/(auth)/wakaclock/settings/components/api-key-panel', () => ({
  ApiKeyPanel: () => <div>Key controls</div>,
}));
vi.mock('@/app/dashboard/(auth)/wakaclock/settings/components/maintenance-panel', () => ({
  MaintenancePanel: () => <div>Maintenance controls</div>,
}));
vi.mock('next/link', () => ({
  default: ({ children, href }: { children: React.ReactNode; href: string }) => (
    <a href={href}>{children}</a>
  ),
}));

function openSettings() {
  render(
    <DashboardPanelsProvider initialHidden={[]}>
      <SettingsPage />
    </DashboardPanelsProvider>
  );
  return screen.getByRole('searchbox', { name: 'Search settings' });
}
beforeEach(() => {
  Cookies.remove(DASHBOARD_PANELS_COOKIE, { path: '/' });
  window.history.replaceState({}, '', '/dashboard/wakaclock/settings?keep=yes');
});
it('searches hints and keywords, opens the first match, and preserves unrelated URL state', () => {
  const input = openSettings();
  fireEvent.change(input, { target: { value: 'import' } });
  fireEvent.keyDown(input, { key: 'Enter' });
  expect(screen.getByText('Maintenance controls')).toBeVisible();
  expect(location.search).toBe('?keep=yes&tab=maintenance');
  fireEvent.click(screen.getByRole('button', { name: 'Back to Settings' }));
  expect(location.search).toBe('?keep=yes');
  fireEvent.change(input, { target: { value: 'VS Code' } });
  const nav = within(screen.getByRole('navigation', { name: 'Settings' }));
  expect(nav.getAllByRole('button')).toHaveLength(1);
  expect(nav.getByRole('button', { name: 'API key' })).toBeVisible();
  fireEvent.change(input, { target: { value: 'zzzzz' } });
  fireEvent.click(nav.getByRole('button', { name: 'Clear search' }));
  expect(input).toHaveValue('');
  expect(nav.getAllByRole('button')).toHaveLength(5);
});
it('filters settings without changing preferences and keeps the global panel count', () => {
  window.history.replaceState({}, '', '?tab=panels');
  openSettings();
  const select = screen.getByRole('combobox', { name: 'Filter by page' });
  fireEvent.change(select, { target: { value: 'insights' } });
  expect(screen.getAllByRole('switch')).toHaveLength(1);
  expect(Cookies.get(DASHBOARD_PANELS_COOKIE)).toBeUndefined();
  fireEvent.click(screen.getByRole('switch'));
  expect(
    screen.getByText(`${DASHBOARD_PANELS.length - 1}/${DASHBOARD_PANELS.length}`)
  ).toBeVisible();
  fireEvent.change(select, { target: { value: '' } });
  expect(screen.getAllByRole('switch')).toHaveLength(DASHBOARD_PANELS.length);
  expect(screen.getByTestId('panel-switch-insights.chart')).not.toBeChecked();
  fireEvent.click(screen.getByRole('button', { name: 'Show all' }));
  expect(screen.getByTestId('panel-switch-insights.chart')).toBeChecked();
});
