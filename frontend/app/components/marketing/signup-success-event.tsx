'use client';

import { useEffect } from 'react';

import { takeSignupAccepted, trackEvent } from '@/lib/analytics';

/** Counts one completed signup when the thank-you page opens after a stored request. */
export function SignupSuccessEvent() {
  useEffect(() => {
    if (takeSignupAccepted()) void trackEvent('signup_success');
  }, []);
  return null;
}
