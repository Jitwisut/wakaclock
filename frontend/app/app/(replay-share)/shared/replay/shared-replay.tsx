'use client';

import { useEffect, useState } from 'react';

import { ReplaySnapshotList } from '@/components/wakaclock/replay-snapshot';
import { getPublicProjectReplay } from '@/lib/wakaclock/project-intelligence';

import styles from './shared-replay.module.css';

const groups = [
  ['verified_agent', 'Verified AI'],
  ['unattributed_agent', 'Unattributed AI'],
  ['other', 'Other'],
] as const;

type ReplayState =
  | { kind: 'loading' }
  | { kind: 'ready'; value: Awaited<ReturnType<typeof getPublicProjectReplay>> }
  | { kind: 'unavailable' };

export function SharedReplay() {
  const [state, setState] = useState<ReplayState>({ kind: 'loading' });
  useEffect(() => {
    let controller = new AbortController();
    const load = () => {
      controller.abort();
      controller = new AbortController();
      const { signal } = controller;
      setState({ kind: 'loading' });
      void getPublicProjectReplay(window.location.hash.slice(1), signal).then(
        (value) => {
          if (!signal.aborted) setState({ kind: 'ready', value });
          return undefined;
        },
        () => {
          if (!signal.aborted) setState({ kind: 'unavailable' });
        }
      );
    };
    load();
    window.addEventListener('hashchange', load);
    return () => {
      controller.abort();
      window.removeEventListener('hashchange', load);
    };
  }, []);

  if (state.kind === 'loading') {
    return (
      <p className={styles.panel} role="status">
        Loading replay…
      </p>
    );
  }
  if (state.kind === 'unavailable') {
    return (
      <p className={styles.panel} role="alert">
        This replay is unavailable.
      </p>
    );
  }
  const { snapshot, created_at } = state.value;
  const total = snapshot.events.length;
  return (
    <section aria-label="Shared operations" className={styles.panel}>
      <p>Snapshot created {new Date(created_at).toLocaleDateString()}</p>
      {total > 0 && (
        <figure>
          <figcaption>
            <strong>{total}</strong> recorded {total === 1 ? 'operation' : 'operations'}
          </figcaption>
          {groups.map(([category, label]) => {
            const count = snapshot.events.filter((event) => event.category === category).length;
            return (
              <div className={styles.row} key={category}>
                <span>{label}</span>
                <div aria-hidden className={styles.track}>
                  <div style={{ width: `${(100 * count) / total}%` }} />
                </div>
                <b>{count}</b>
              </div>
            );
          })}
        </figure>
      )}
      {total > 0 && <h2>Activity by day</h2>}
      <ReplaySnapshotList snapshot={snapshot} />
    </section>
  );
}
