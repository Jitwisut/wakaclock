import { fireEvent, render, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import { SignupSuccessEvent } from '@/components/marketing/signup-success-event';
import { CONSENT_STORAGE_KEY, markSignupAccepted, trackEvent } from '@/lib/analytics';
import GoogleAnalyticsInit, { isSignupLink } from '@/lib/ga';

const ga = vi.hoisted(() => ({
  event: vi.fn(),
  initialize: vi.fn(),
  isInitialized: false,
  send: vi.fn(),
}));
vi.mock('react-ga4', () => ({ default: ga }));
vi.mock('next/navigation', () => ({ usePathname: () => '/pricing' }));

beforeEach(() => {
  window.localStorage.clear();
  window.sessionStorage.clear();
  vi.stubEnv('NEXT_PUBLIC_GA_MEASUREMENT_ID', 'G-TEST');
});
afterEach(() => vi.unstubAllEnvs());

it('counts nothing without consent, and nothing without a measurement ID', async () => {
  await trackEvent('play_start');
  window.localStorage.setItem(CONSENT_STORAGE_KEY, 'denied');
  await trackEvent('play_start');
  window.localStorage.setItem(CONSENT_STORAGE_KEY, 'granted');
  vi.stubEnv('NEXT_PUBLIC_GA_MEASUREMENT_ID', '');
  await trackEvent('play_start');
  expect(ga.initialize).not.toHaveBeenCalled();
  expect(ga.event).not.toHaveBeenCalled();
});

it('sends an event once the visitor has allowed it', async () => {
  window.localStorage.setItem(CONSENT_STORAGE_KEY, 'granted');
  await trackEvent('play_complete', { hearts: 30 });
  expect(ga.initialize).toHaveBeenCalledWith('G-TEST');
  expect(ga.event).toHaveBeenCalledWith('play_complete', { hearts: 30 });
});

it('counts a signup only when the form was really accepted, and only once', async () => {
  window.localStorage.setItem(CONSENT_STORAGE_KEY, 'granted');
  render(<SignupSuccessEvent />).unmount();
  markSignupAccepted();
  render(<SignupSuccessEvent />).unmount();
  await waitFor(() => expect(ga.event).toHaveBeenCalledTimes(1));
  render(<SignupSuccessEvent />).unmount();
  await Promise.resolve();
  expect(ga.event).toHaveBeenCalledExactlyOnceWith('signup_success', {});
});

it('recognises links to the signup page in both languages, from other pages only', () => {
  expect(isSignupLink('/join', '/pricing')).toBe(true);
  expect(isSignupLink('/th/join#early-access', '/th')).toBe(true);
  expect(isSignupLink('/join#early-access', '/join')).toBe(false);
  expect(isSignupLink('/joinery', '/')).toBe(false);
  expect(isSignupLink('https://example.com/join', '/')).toBe(false);
});

it('counts a click on any signup link on the page', async () => {
  window.localStorage.setItem(CONSENT_STORAGE_KEY, 'granted');
  const { getByText } = render(
    <>
      <GoogleAnalyticsInit />
      <a href="/join" onClick={(event) => event.preventDefault()}>
        <span>Join</span>
      </a>
      <a href="/docs" onClick={(event) => event.preventDefault()}>
        Docs
      </a>
    </>
  );
  // Vitest can hand the real module to a second import() that overlaps the first.
  await waitFor(() => expect(ga.send).toHaveBeenCalled());
  fireEvent.click(getByText('Docs'));
  fireEvent.click(getByText('Join'));
  await waitFor(() =>
    expect(ga.event).toHaveBeenCalledExactlyOnceWith('signup_click', { from_page: '/pricing' })
  );
});
