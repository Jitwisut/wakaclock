import { render, screen, fireEvent } from '@testing-library/react';
import { it, expect, vi } from 'vitest';
import { ActiveThemeProvider } from '@/components/active-theme';
import { ThemeCustomizerPanel } from '@/components/theme-customizer';
import { QueryState } from '@/components/wakaclock/query-state';
import { DEFAULT_THEME } from '@/lib/themes';
vi.mock('@/components/ui/sidebar', () => ({
  useSidebar: () => ({ open: true, setOpen: vi.fn() }),
}));
vi.mock('next-themes', () => ({ useTheme: () => ({ theme: 'dark', setTheme: vi.fn() }) }));
it('previews the active theme, enables restoring only the radius and keeps scale independent', async () => {
  render(
    <ActiveThemeProvider initialTheme={DEFAULT_THEME} persistToCookies={false}>
      <ThemeCustomizerPanel />
    </ActiveThemeProvider>
  );
  fireEvent.click(screen.getByTestId('theme-customizer-panel-trigger'));
  expect(await screen.findByTestId('theme-preview')).toHaveTextContent('Cinema');
  const radius = screen.getByTestId('radius-selector-default');
  expect(radius).toHaveAttribute('aria-checked', 'true');
  fireEvent.click(screen.getByTestId('radius-selector-lg'));
  expect(radius).toHaveAttribute('aria-checked', 'false');
  fireEvent.click(screen.getByTestId('scale-selector-sm'));
  fireEvent.click(radius);
  expect(radius).toHaveAttribute('aria-checked', 'true');
  expect(screen.getByTestId('scale-selector-sm')).toHaveAttribute('aria-checked', 'true');
  fireEvent.click(screen.getByTestId('reset-theme-button'));
  expect(screen.getByTestId('scale-selector-none')).toHaveAttribute('aria-checked', 'true');
});
it('keeps the requested loading height and releases the busy status when data arrives', () => {
  const content = (busy: boolean) => (
    <QueryState error={null} isLoading={busy} skeletonClassName="h-72 w-full">
      Ready
    </QueryState>
  );
  const view = render(content(true));
  const loading = screen.getByRole('status', { name: 'Loading' });
  expect(loading).toHaveClass('h-72', 'w-full');
  expect(loading).toHaveAttribute('aria-busy', 'true');
  view.rerender(content(false));
  expect(screen.queryByRole('status')).toBeNull();
  expect(screen.getByText('Ready')).toBeVisible();
});
