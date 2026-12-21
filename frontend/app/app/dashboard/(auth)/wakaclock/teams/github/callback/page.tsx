'use client';
import * as React from 'react';

import { ArrowRight, CircleAlert, CircleCheck, Github } from 'lucide-react';
import Link from 'next/link';

import { useActivePreset } from '@/components/active-theme';
import { NATIVE_LAYOUT_PRESET } from '@/components/wakaclock/layout-switch';
import { finishGithubAuthorization } from '@/lib/wakaclock/github-endpoints';
import { useWakaclockUserStore } from '@/lib/wakaclock/user-store';

import styles from '../../team-actions.module.css';

const messages = {
  signin: 'Sign in with the AtoAxis account that started this connection.',
  incomplete: 'Authorization callback incomplete. Start the connection again.',
  changed: 'Account changed during authorization. Return to Teams and reconnect.',
  verified: 'GitHub identity verified. Return to Teams to select repositories.',
  failed: 'Authorization could not be verified. Return to Teams and reconnect.',
  checking: 'Verifying your GitHub identity…',
};

export default function GithubCallbackPage() {
  const hydrated = useWakaclockUserStore((s) => s.hydrated);
  const userId = useWakaclockUserStore((s) => s.userId);
  const cinema = useActivePreset() === NATIVE_LAYOUT_PRESET;
  const [phase, setPhase] = React.useState<keyof typeof messages>('signin');
  const request = React.useRef<{ code: string; state: string } | null>(null);
  const pending = React.useRef<{ promise: Promise<unknown>; user: string } | null>(null);
  React.useEffect(() => {
    // Restoring a session remounts QueryProvider's children. Consume the
    // single-use URL only in the mounted session that can finish the exchange.
    if (!hydrated) return;
    const query = new URLSearchParams(window.location.search);
    if (!request.current) {
      request.current = { state: query.get('state') ?? '', code: query.get('code') ?? '' };
    }
    window.history.replaceState(null, '', window.location.pathname);
  }, [hydrated]);
  React.useEffect(() => {
    if (!hydrated || !userId || !request.current) return;
    const { state, code } = request.current;
    if (!state || !code) {
      setPhase('incomplete');
      return;
    }
    if (pending.current && pending.current.user !== userId) {
      setPhase('changed');
      return;
    }
    // Strict Mode may remount effects: subscribe to the same single-use exchange.
    if (!pending.current) {
      pending.current = { user: userId, promise: finishGithubAuthorization(state, code) };
    }
    setPhase('checking');
    let active = true;
    pending.current.promise
      .then(() => {
        if (active) {
          setPhase('verified');
        }
        return undefined;
      })
      .catch(() => {
        if (active) {
          setPhase('failed');
        }
      });
    return () => {
      active = false;
    };
  }, [hydrated, userId]);
  const current = userId ? phase : 'signin';
  const status = messages[current];
  if (cinema) {
    const failed = ['incomplete', 'changed', 'failed'].includes(current);
    const neutralIcon = current === 'verified' ? CircleCheck : Github;
    const Icon = failed ? CircleAlert : neutralIcon;
    const tone = current === 'verified' ? 'success' : 'neutral';
    return (
      <section className={styles.callback} data-tone={failed ? 'error' : tone}>
        <span className={styles.badge}>
          <Icon aria-hidden />
        </span>
        <h1>GitHub connection</h1>
        <p role="status">{status}</p>
        <Link href="/dashboard/wakaclock/teams">
          Return to Teams <ArrowRight aria-hidden size={17} />
        </Link>
      </section>
    );
  }
  return (
    <div className="space-y-3">
      <p role="status">{status}</p>
      <Link href="/dashboard/wakaclock/teams">Return to Teams</Link>
    </div>
  );
}
