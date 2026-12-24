import type ReactGa from 'react-ga4';

/**
 * Consent-gated analytics for the public site.
 *
 * Nothing here runs without both a measurement ID in the build and the visitor's own
 * "allow" choice, and no event carries an email address or anything typed into a form.
 * The dashboard never imports this module: the privacy page promises that dashboard,
 * editor and heartbeat data are not sent to Google Analytics.
 */
export const CONSENT_STORAGE_KEY = 'atoaxis-analytics-consent';
const SIGNUP_FLAG = 'atoaxis-signup-accepted';

export type SiteEvent = 'play_complete' | 'play_start' | 'signup_click' | 'signup_success';

export function measurementId(): string | undefined {
  return process.env.NEXT_PUBLIC_GA_MEASUREMENT_ID;
}

/** Storage throws in some private modes and embedded browsers; that reads as "no consent". */
function hasConsent() {
  try {
    return window.localStorage.getItem(CONSENT_STORAGE_KEY) === 'granted';
  } catch {
    return false;
  }
}

/** Loads and initialises the library once, or returns null when it must not run. */
export async function loadAnalytics(): Promise<null | typeof ReactGa> {
  const id = measurementId();
  if (!id || !hasConsent()) return null;
  const { default: reactGa } = await import('react-ga4');
  if (!reactGa.isInitialized) reactGa.initialize(id);
  return reactGa;
}

/** Counts one event. Safe to call anywhere on the public site: it is a no-op by default. */
export async function trackEvent(name: SiteEvent, params: Record<string, number | string> = {}) {
  try {
    const reactGa = await loadAnalytics();
    reactGa?.event(name, params);
  } catch {
    // An ad blocker refusing the script must never surface to the visitor.
  }
}

/**
 * The form leaves the page as soon as the signup is stored, which would cut an event short,
 * so it leaves a flag and the thank-you page counts it. Opening that page by hand counts
 * nothing.
 */
export function markSignupAccepted() {
  try {
    window.sessionStorage.setItem(SIGNUP_FLAG, '1');
  } catch {
    // The signup itself is stored; only its count is lost.
  }
}

export function takeSignupAccepted(): boolean {
  try {
    const accepted = window.sessionStorage.getItem(SIGNUP_FLAG) === '1';
    window.sessionStorage.removeItem(SIGNUP_FLAG);
    return accepted;
  } catch {
    return false;
  }
}
