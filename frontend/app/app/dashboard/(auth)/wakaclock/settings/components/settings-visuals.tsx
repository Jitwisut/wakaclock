'use client';

import { ArrowRight, Eye, EyeOff, FolderInput, FolderOutput, ShieldCheck } from 'lucide-react';

import { useActivePreset } from '@/components/active-theme';
import { NATIVE_LAYOUT_PRESET } from '@/components/wakaclock/layout-switch';
import type {
  ProjectMergeItem,
  ReprocessResponse,
  WakaTimeImportResponse,
} from '@/lib/wakaclock/types';

import styles from './settings-visuals.module.css';

export function useCinemaSettings() {
  return useActivePreset() === NATIVE_LAYOUT_PRESET;
}

export function KeyVisibility({ revealed }: { revealed: boolean }) {
  const Icon = revealed ? Eye : EyeOff;
  return (
    <div className={styles.visibility} data-revealed={revealed} role="status">
      <Icon aria-hidden size={18} />
      {revealed ? 'Visible on this screen' : 'Key hidden'}
      <span>Keep private</span>
    </div>
  );
}

export function KeyHelp({ failed }: { failed: boolean }) {
  return (
    <div className={styles.intro}>
      <ShieldCheck aria-hidden size={24} />
      <div>
        <strong>{failed ? 'Could not check this key' : 'No key available to display'}</strong>
        <p>An existing key may still work. Generating a new key replaces it immediately.</p>
      </div>
    </div>
  );
}

function validCount(value: number) {
  return Number.isSafeInteger(value) && value >= 0;
}

export function Split({
  first,
  second,
  title,
  labels,
}: {
  first: number;
  labels: [string, string];
  second: number;
  title: string;
}) {
  if (!validCount(first) || !validCount(second)) return <p role="status">Counts unavailable</p>;
  const total = first + second;
  const share = total ? (100 * first) / total : 0;
  return (
    <figure className={styles.split}>
      <figcaption>{title}</figcaption>
      <div
        aria-hidden
        className={styles.ring}
        style={{
          backgroundImage: total
            ? `conic-gradient(var(--primary) ${share}%,var(--second) 0)`
            : undefined,
        }}
      >
        <strong>{total > 99_999 ? `${Math.round(share)}%` : total}</strong>
      </div>
      <div className={styles.legend}>
        {[first, second].map((count, index) => (
          <div key={labels[index]}>
            <span>{labels[index]}</span>
            <span aria-hidden className={styles.track}>
              <i style={{ width: `${total ? (count * 100) / total : 0}%` }} />
            </span>
            <b>{count}</b>
          </div>
        ))}
      </div>
    </figure>
  );
}

export function MergePath({ merges }: { merges: ProjectMergeItem[] }) {
  const sources = new Set(merges.map((m) => m.source_project));
  const targets = new Set(merges.map((m) => m.target_project));
  return (
    <div className={styles.path}>
      <div>
        <FolderOutput aria-hidden />
        <span>Sources</span>
        <strong>{sources.size}</strong>
      </div>
      <ArrowRight aria-hidden />
      <div>
        <FolderInput aria-hidden />
        <span>Targets</span>
        <strong>{targets.size}</strong>
      </div>
    </div>
  );
}

export function RangeResult({
  result,
  userId,
  start,
  end,
  preview,
}: {
  end: string;
  preview: boolean;
  result?: ReprocessResponse;
  start: string;
  userId: string;
}) {
  if (!result) return null;
  if (result.status === 'accepted') return <p role="status">Request accepted. Results pending.</p>;
  const { data } = result;
  if (!data || data.user_id !== userId || data.start !== start || data.end !== end) return null;
  if (result.status !== 'ok' || data.dry_run !== preview) {
    return <p role="status">Result unconfirmed</p>;
  }
  if (!preview) {
    return (
      <p className={styles.result} role="status">
        {validCount(data.reprocessed_heartbeats)
          ? `Reprocessed · ${data.reprocessed_heartbeats} heartbeats`
          : 'Reprocessed count unavailable'}
      </p>
    );
  }
  return (
    <div role="status">
      <Split
        first={data.resolved_heartbeats}
        labels={['Resolved', 'Unresolved']}
        second={data.unresolved_heartbeats}
        title="Preview only · heartbeats"
      />
    </div>
  );
}

export function ImportResult({
  result,
  userId,
}: {
  result?: WakaTimeImportResponse;
  userId: string;
}) {
  if (!result || result.data?.user_id !== userId) return null;
  if (result.status !== 'ok') return <p role="status">Import unconfirmed</p>;
  return (
    <div role="status">
      <Split
        first={result.data.imported_heartbeats}
        labels={['Imported', 'Skipped']}
        second={result.data.skipped_heartbeats}
        title="Last import · heartbeats"
      />
    </div>
  );
}
