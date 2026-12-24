'use client';

import { useEffect, useState } from 'react';

import { usePathname } from 'next/navigation';

import { CONSENT_STORAGE_KEY, loadAnalytics, measurementId, trackEvent } from './analytics';
import { SIGNUP_PATH, type SiteLocale } from './seo/site';

const COPY = {
  en: {
    accept: 'Allow analytics',
    decline: 'Decline',
    description: 'Allow privacy-conscious analytics to help us improve the public site.',
    heading: 'Privacy choices',
  },
  th: {
    accept: 'อนุญาต analytics',
    decline: 'ไม่อนุญาต',
    description: 'อนุญาต analytics ที่คำนึงถึงความเป็นส่วนตัวเพื่อช่วยปรับปรุงเว็บไซต์',
    heading: 'ตัวเลือกความเป็นส่วนตัว',
  },
} as const;

type ConsentState = 'denied' | 'granted' | 'unknown';

const withoutLocale = (path: string) => path.replace(/^\/th(?=\/|$)/, '') || '/';

/** Whether a click on this link takes the visitor to the signup page from another page. */
export function isSignupLink(href: string, current: string): boolean {
  const url = new URL(href, window.location.origin);
  return (
    url.origin === window.location.origin &&
    withoutLocale(url.pathname) === SIGNUP_PATH &&
    withoutLocale(current) !== SIGNUP_PATH
  );
}

export default function GoogleAnalyticsInit({ locale = 'en' }: { locale?: SiteLocale }) {
  const pathname = usePathname();
  const [consent, setConsent] = useState<ConsentState>('unknown');
  const enabled = Boolean(measurementId());

  useEffect(() => {
    const stored = window.localStorage.getItem(CONSENT_STORAGE_KEY);

    if (stored === 'granted' || stored === 'denied') {
      setConsent(stored);
    }
  }, []);

  useEffect(() => {
    if (!enabled || consent !== 'granted') {
      return;
    }

    loadAnalytics()
      .then((reactGa) => reactGa?.send({ hitType: 'pageview', page: pathname }))
      .catch(() => undefined);
  }, [consent, enabled, pathname]);

  // One listener for every join button on the site, so a new button is counted on its own.
  useEffect(() => {
    if (!enabled || consent !== 'granted') return;
    const onClick = (event: MouseEvent) => {
      const link = (event.target as Element | null)?.closest?.<HTMLAnchorElement>('a[href]');
      if (link && isSignupLink(link.href, pathname)) {
        void trackEvent('signup_click', { from_page: pathname });
      }
    };
    document.addEventListener('click', onClick, true);
    return () => document.removeEventListener('click', onClick, true);
  }, [consent, enabled, pathname]);

  if (!enabled || consent !== 'unknown') {
    return null;
  }

  const copy = COPY[locale];

  const updateConsent = (value: Exclude<ConsentState, 'unknown'>) => {
    window.localStorage.setItem(CONSENT_STORAGE_KEY, value);
    setConsent(value);
  };

  return (
    <aside
      aria-label={copy.heading}
      className="fixed inset-x-4 bottom-4 z-[60] mx-auto max-w-xl rounded-2xl border p-5 shadow-lg backdrop-blur-lg"
      role="dialog"
      style={{
        background: 'color-mix(in oklab, var(--mkt-bg-elevated) 94%, transparent)',
        borderColor: 'var(--mkt-border)',
      }}
    >
      <h2 className="text-sm font-semibold">{copy.heading}</h2>
      <p className="mt-2 text-xs leading-relaxed" style={{ color: 'var(--mkt-fg-muted)' }}>
        {copy.description}
      </p>
      <div className="mt-4 flex flex-wrap justify-end gap-2">
        <button
          className="rounded-full border px-4 py-2 text-xs font-semibold"
          onClick={() => updateConsent('denied')}
          style={{ borderColor: 'var(--mkt-border)' }}
          type="button"
        >
          {copy.decline}
        </button>
        <button
          className="rounded-full px-4 py-2 text-xs font-semibold"
          onClick={() => updateConsent('granted')}
          style={{ background: 'var(--mkt-accent)', color: 'var(--mkt-accent-fg)' }}
          type="button"
        >
          {copy.accept}
        </button>
      </div>
    </aside>
  );
}
