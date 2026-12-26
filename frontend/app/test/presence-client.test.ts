import { afterEach, expect, it, vi } from 'vitest';
import { getPresenceClientId, getBrowserTimezone } from '@/lib/wakaclock/presence-client';
afterEach(() => {
  vi.unstubAllGlobals();
  sessionStorage.clear();
});
it('reuses the movement sequence identity only within the same tab session', () => {
  const id = getPresenceClientId();
  expect(id).toBeTruthy();
  expect(getPresenceClientId()).toBe(id);
  sessionStorage.clear();
  expect(getPresenceClientId()).not.toBe(id);
});
it('uses UTC for missing timezone data and creates no client during server rendering', () => {
  const resolved = Intl.DateTimeFormat().resolvedOptions();
  vi.spyOn(Intl.DateTimeFormat.prototype, 'resolvedOptions').mockReturnValue({
    ...resolved,
    timeZone: '',
  });
  expect(getBrowserTimezone()).toBe('UTC');
  vi.stubGlobal('Intl', undefined);
  vi.stubGlobal('window', undefined);
  const timezone = getBrowserTimezone();
  const id = getPresenceClientId();
  vi.unstubAllGlobals();
  expect(timezone).toBe('UTC');
  expect(id).toBeNull();
});
