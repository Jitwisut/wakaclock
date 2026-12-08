'use client';

import { useEffect, useState } from 'react';

import { ReplaySnapshotList } from '@/components/wakaclock/replay-snapshot';
import { getPublicProjectReplay } from '@/lib/wakaclock/project-intelligence';

type ReplayState =
  | { kind: 'loading' }
  | { kind: 'unavailable' }
  | { kind: 'ready'; value: Awaited<ReturnType<typeof getPublicProjectReplay>> };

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

  if (state.kind === 'loading') return <p role="status">Loading replay…</p>;
  if (state.kind === 'unavailable') return <p role="alert">This replay is unavailable.</p>;
  return (
    <section aria-label="Shared operations" className="space-y-3 rounded-lg border p-4">
      <p className="text-muted-foreground text-sm">
        Snapshot created {new Date(state.value.created_at).toLocaleDateString()}
      </p>
      <ReplaySnapshotList snapshot={state.value.snapshot} />
    </section>
  );
}
