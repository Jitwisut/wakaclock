import { render, renderHook } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import Cookies from 'js-cookie';
import { ActiveThemeProvider, useThemeConfig } from '@/components/active-theme';
import { DEFAULT_THEME } from '@/lib/themes';
vi.mock('js-cookie', () => ({ default: { set: vi.fn(), remove: vi.fn() } }));
it('keeps portals and stored preferences in sync across a reset', () => {
  const view = render(
    <ActiveThemeProvider>
      <div />
    </ActiveThemeProvider>
  );
  view.rerender(
    <ActiveThemeProvider initialTheme={{ ...DEFAULT_THEME, radius: 'lg', scale: 'sm' }}>
      <div />
    </ActiveThemeProvider>
  );
  expect(document.body.dataset.themeScale).toBe('sm');
  expect(Cookies.set).toHaveBeenCalledWith('theme_radius', 'lg', expect.any(Object));
  view.rerender(
    <ActiveThemeProvider initialTheme={{ ...DEFAULT_THEME, preset: 'default' }}>
      <div />
    </ActiveThemeProvider>
  );
  for (const key of ['preset', 'radius', 'scale']) {
    expect(document.body.hasAttribute('data-theme-' + key)).toBe(false);
    expect(Cookies.remove).toHaveBeenCalledWith('theme_' + key, { path: '/' });
  }
});
it('requires a provider for editing preferences', () => {
  expect(() => renderHook(() => useThemeConfig())).toThrow(/ActiveThemeProvider/);
});
