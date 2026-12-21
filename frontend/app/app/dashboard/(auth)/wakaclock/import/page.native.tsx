'use client';

import * as React from 'react';

import Link from 'next/link';

import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { WakaclockPageHeader } from '@/components/wakaclock/page-header';
import { RequireUser } from '@/components/wakaclock/require-user';
import { RequiresPostgres } from '@/components/wakaclock/requires-postgres';
import { env } from '@/lib/env';
import { WakaclockError } from '@/lib/wakaclock/client';
import { getProjects, getStatusBar } from '@/lib/wakaclock/endpoints';
import {
  completeWakaTimeImport,
  getWakaTimeImport,
  previewWakaTimeImportChunk,
  startWakaTimeImport,
  uploadWakaTimeImportChunk,
} from '@/lib/wakaclock/endpoints-v2';
import { formatDurationShort, todayDateString } from '@/lib/wakaclock/format';
import type { WakaTimeImportJob } from '@/lib/wakaclock/measurement-types';
import type { ProjectsResponse, StatusBarResponse } from '@/lib/wakaclock/types';
import { useWakaclockUserStore } from '@/lib/wakaclock/user-store';
import { splitWakaTimeExport } from '@/lib/wakaclock/wakatime-import-chunks';

import styles from './import-visuals.module.css';

const steps = ['Review', 'Upload', 'Finalize'] as const;
type Stage = (typeof steps)[number];
const stageTitles = {
  Review: 'Checking export',
  Upload: 'Uploading history',
  Finalize: 'Confirming import',
};

async function digestText(value: string) {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value));
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, '0')).join('');
}

async function getOrStartImport(userId: string, digest: string, totalChunks: number) {
  const storageKey = `atoaxis:wakatime-import:${userId}:${digest}`;
  let importId = window.localStorage.getItem(storageKey);
  let job: null | WakaTimeImportJob = null;
  if (importId) {
    try {
      job = await getWakaTimeImport(importId);
    } catch (error_) {
      if (!(error_ instanceof WakaclockError) || !error_.isNotFound) throw error_;
    }
  }
  if (!job || job.total_chunks !== totalChunks) {
    importId = crypto.randomUUID();
    job = await startWakaTimeImport(importId, totalChunks);
    window.localStorage.setItem(storageKey, importId);
  }
  return job;
}

async function previewPendingChunks(importId: string, chunks: string[], received: Set<number>) {
  let possibleDuplicates = 0;
  let scanLimited = false;
  for (let index = 0; index < chunks.length; index += 1) {
    if (received.has(index)) continue;
    const preview = await previewWakaTimeImportChunk(importId, index, chunks[index]);
    possibleDuplicates += preview.possible_legacy_duplicates;
    scanLimited ||= preview.legacy_scan_limited;
  }
  return { possibleDuplicates, scanLimited };
}

async function uploadPendingChunks(
  importId: string,
  chunks: string[],
  received: Set<number>,
  confirmLegacyAmbiguity: boolean,
  onProgress: (job: WakaTimeImportJob) => void
) {
  let job: null | WakaTimeImportJob = null;
  for (let index = 0; index < chunks.length; index += 1) {
    if (received.has(index)) continue;
    job = await uploadWakaTimeImportChunk(importId, index, chunks[index], confirmLegacyAmbiguity);
    onProgress(job);
  }
  return job;
}

export default function WakaTimeImportPage() {
  const userId = useWakaclockUserStore((state) => state.userId) ?? '';
  const [file, setFile] = React.useState<File | null>(null);
  const [job, setJob] = React.useState<null | WakaTimeImportJob>(null);
  const [stage, setStage] = React.useState<null | Stage>(null);
  const busy = stage !== null;
  const [error, setError] = React.useState<null | string>(null);
  const [legacyPreviewWarning, setLegacyPreviewWarning] = React.useState<{
    possibleDuplicates: number;
    scanLimited: boolean;
  } | null>(null);
  const [checking, setChecking] = React.useState(false);
  const [connection, setConnection] = React.useState<{
    checkedAt: number;
    projects: ProjectsResponse;
    status: StatusBarResponse;
  } | null>(null);
  const [connectionError, setConnectionError] = React.useState<null | string>(null);

  const checkConnection = async () => {
    if (!userId) return;
    setChecking(true);
    setConnectionError(null);
    try {
      const today = todayDateString();
      const [status, projects] = await Promise.all([
        getStatusBar(),
        getProjects(userId, today, today),
      ]);
      setConnection({ checkedAt: Date.now(), status, projects });
    } catch (error_) {
      setConnectionError(error_ instanceof Error ? error_.message : 'Connection check failed.');
    } finally {
      setChecking(false);
    }
  };

  const importFile = async (confirmLegacyAmbiguity = false) => {
    if (!file || !userId) return;
    setStage('Review');
    setError(null);
    try {
      const raw = await file.text();
      const chunks = splitWakaTimeExport(raw);
      const digest = await digestText(raw);
      let current = await getOrStartImport(userId, digest, chunks.length);
      setJob(current);
      if (!current.completed) {
        const activeImportId = current.id;
        const received = new Set(current.received_chunks);
        const { possibleDuplicates, scanLimited } = await previewPendingChunks(
          activeImportId,
          chunks,
          received
        );
        if ((possibleDuplicates > 0 || scanLimited) && !confirmLegacyAmbiguity) {
          setLegacyPreviewWarning({ possibleDuplicates, scanLimited });
          return;
        }
        setStage('Upload');
        current =
          (await uploadPendingChunks(
            activeImportId,
            chunks,
            received,
            confirmLegacyAmbiguity,
            setJob
          )) ?? current;
        setStage('Finalize');
        current = await completeWakaTimeImport(activeImportId);
        setJob(current);
      }
      setLegacyPreviewWarning(null);
    } catch (error_) {
      setError(
        error_ instanceof Error ? error_.message : 'Import failed. Select the same file to resume.'
      );
    } finally {
      setStage(null);
    }
  };

  return (
    <div className="flex flex-col gap-5">
      <WakaclockPageHeader
        description="Bring your raw WakaTime heartbeat history into AtoAxis. Re-select the same file after an interruption to resume."
        title="Import WakaTime history"
      />
      <RequireUser>
        <div className={styles.layout}>
          <section aria-labelledby="import-export-title" className="flex flex-col gap-3">
            <div className="px-1">
              <h2 className="text-sm font-semibold tracking-tight" id="import-export-title">
                Choose your export
              </h2>
              <p className="text-muted-foreground mt-0.5 text-xs">
                A JSON data dump containing raw heartbeats. Summary-only exports cannot reconstruct
                your history.
              </p>
            </div>
            <RequiresPostgres feature="Resumable import">
              <Card className={styles.panel}>
                <div className="flex flex-col gap-3 px-5 py-4">
                  <input
                    accept=".json,application/json"
                    aria-label="WakaTime JSON export"
                    className="file:bg-secondary file:text-secondary-foreground hover:file:bg-secondary/80 text-muted-foreground w-full text-sm file:mr-3 file:h-9 file:cursor-pointer file:rounded-md file:border-0 file:px-3 file:text-sm file:font-medium"
                    disabled={busy}
                    onChange={(event) => {
                      setFile(event.target.files?.[0] ?? null);
                      setError(null);
                      setJob(null);
                      setLegacyPreviewWarning(null);
                    }}
                    type="file"
                  />
                  <p className="text-muted-foreground text-xs">
                    The browser removes unrelated fields before upload and stores only a file
                    fingerprint and job ID for resume.
                  </p>
                </div>
                <div className="flex flex-col gap-3 border-t px-5 py-4">
                  <div>
                    <Button
                      disabled={!file || busy || legacyPreviewWarning != null}
                      onClick={() => importFile()}
                    >
                      {busy ? 'Checking and importing…' : 'Review and import history'}
                    </Button>
                  </div>
                  <ImportProgress
                    failed={error !== null}
                    job={job}
                    selected={Boolean(file)}
                    stage={stage}
                    warning={Boolean(legacyPreviewWarning)}
                  />
                  {legacyPreviewWarning && (
                    <div
                      aria-live="polite"
                      className="rounded-md border border-amber-500/50 bg-amber-500/5 p-3"
                      role="alert"
                    >
                      <p>
                        {legacyPreviewWarning.possibleDuplicates} records may overlap with history
                        imported through the older v1 endpoint. Those records cannot be matched with
                        certainty, so continuing may count activity twice.
                      </p>
                      {legacyPreviewWarning.scanLimited && (
                        <p className="mt-2">
                          The legacy history lookup reached its safety limit; additional overlap may
                          exist.
                        </p>
                      )}
                      <div className="mt-3 flex flex-wrap gap-2">
                        <Button disabled={busy} onClick={() => importFile(true)}>
                          {busy ? 'Importing…' : 'Continue with possible duplicates'}
                        </Button>
                        <Button
                          disabled={busy}
                          onClick={() => setLegacyPreviewWarning(null)}
                          variant="outline"
                        >
                          Cancel
                        </Button>
                      </div>
                    </div>
                  )}
                  {error && (
                    <p className="text-destructive" role="alert">
                      {error} You can retry with the same file.
                    </p>
                  )}
                </div>
                {job && <ImportJobSummary job={job} />}
              </Card>
            </RequiresPostgres>
          </section>
          <section aria-labelledby="import-connect-title" className="flex flex-col gap-3">
            <div className="px-1">
              <h2 className="text-sm font-semibold tracking-tight" id="import-connect-title">
                Connect an existing WakaTime editor plugin
              </h2>
              <p className="text-muted-foreground mt-0.5 text-xs">
                Keep the plugin installed and point it at AtoAxis. Existing WakaTime credentials
                should stay private.
              </p>
            </div>
            <Card className={styles.panel}>
              <div className="flex flex-col gap-3 px-5 py-4">
                <p>
                  Open the plugin&apos;s <code>.wakatime.cfg</code>, set the API URL below, and use
                  an AtoAxis key from{' '}
                  <Link className="underline" href="/dashboard/wakaclock/settings?tab=api-key">
                    API key settings
                  </Link>
                  .
                </p>
                <pre className="bg-muted/50 overflow-x-auto rounded-md border p-3 font-mono text-xs">{`[settings]\napi_url = ${env.NEXT_PUBLIC_WAKACLOCK_API_URL}/api/v1\napi_key = <your AtoAxis API key>`}</pre>
              </div>
              <div className="flex flex-col gap-3 border-t px-5 py-4">
                <p className="text-muted-foreground text-xs">
                  Save the config, edit a file in your project, then check delivery. Some plugins
                  cache settings until the editor restarts. This confirms time data only; AI/model
                  identity depends on a separately certified integration.
                </p>
                <div>
                  <Button disabled={checking} onClick={checkConnection} variant="outline">
                    {checking ? 'Checking…' : 'Check heartbeat and project'}
                  </Button>
                </div>
                {connectionError && (
                  <p className="text-destructive" role="alert">
                    {connectionError}
                  </p>
                )}
                {connection && (
                  <div aria-live="polite" className="flex flex-col gap-2">
                    <dl className="divide-y rounded-md border">
                      <ImportRow label="Today’s heartbeats">
                        {connection.status.heartbeat_count}
                      </ImportRow>
                      <ImportRow label="Latest heartbeat">
                        {connection.status.last_heartbeat_at
                          ? new Date(connection.status.last_heartbeat_at * 1000).toLocaleString()
                          : 'unavailable'}
                      </ImportRow>
                      <ImportRow label="Projects today">
                        {connection.projects.data.length > 0
                          ? connection.projects.data.map((project) => project.name).join(', ')
                          : 'none yet'}
                      </ImportRow>
                    </dl>
                    <p className="text-muted-foreground text-xs">
                      Checked at {new Date(connection.checkedAt).toLocaleTimeString()}. If the
                      latest heartbeat predates your test edit, inspect the plugin log and try
                      again.
                    </p>
                  </div>
                )}
              </div>
            </Card>
          </section>
        </div>
      </RequireUser>
    </div>
  );
}

function ImportRow({ children, label }: { children: React.ReactNode; label: string }) {
  return (
    <div className={styles.row}>
      <dt className="text-muted-foreground shrink-0 text-xs">{label}</dt>
      <dd className="min-w-0 text-right font-medium tabular-nums">{children}</dd>
    </div>
  );
}

function progressTitle(
  stage: null | Stage,
  selected: boolean,
  failed: boolean,
  warning: boolean,
  job: null | WakaTimeImportJob
) {
  if (failed) return 'Import interrupted';
  if (stage) return stageTitles[stage];
  if (warning) return 'Review required';
  if (job?.completed) return 'Import complete';
  if (job) return 'Import paused';
  return selected ? 'Ready to review' : 'Choose a file to start';
}

function ImportProgress({
  job,
  stage,
  selected,
  failed,
  warning,
}: {
  failed: boolean;
  job: null | WakaTimeImportJob;
  selected: boolean;
  stage: null | Stage;
  warning: boolean;
}) {
  const total = job?.total_chunks ?? 0;
  const received = job?.received_chunks.length ?? 0;
  const percent = total > 0 ? Math.min(100, Math.floor((received / total) * 100)) : null;
  const title = progressTitle(stage, selected, failed, warning, job);
  const complete = Boolean(job?.completed && !stage && !failed);
  const active = stage ? steps.indexOf(stage) : -1;
  return (
    <section
      aria-label="Import progress"
      className={styles.progress}
      data-attention={failed || (!stage && warning)}
      data-complete={complete}
    >
      <div
        aria-label="Chunks received"
        aria-valuemax={total || 100}
        aria-valuemin={0}
        aria-valuenow={total ? received : undefined}
        aria-valuetext={total ? `${received} of ${total} chunks received` : title}
        className={styles.ring}
        role="progressbar"
        style={{ '--fill': `${percent ?? 0}%` } as React.CSSProperties}
      >
        <strong>{percent === null ? '—' : `${percent}%`}</strong>
      </div>
      <div className={styles.status}>
        <div aria-live="polite">
          <h3>{title}</h3>
          <p>
            {total
              ? `${received} / ${total} chunks received`
              : 'Progress starts after file review.'}
          </p>
        </div>
        <ol>
          {steps.map((step, index) => (
            <li
              aria-current={active === index ? 'step' : undefined}
              data-done={complete || index < active}
              key={step}
            >
              {step}
            </li>
          ))}
        </ol>
      </div>
    </section>
  );
}

function Meter({ value, max }: { max: number; value: number }) {
  return (
    <span aria-hidden className={styles.track}>
      <i style={{ width: `${max > 0 ? (value / max) * 100 : 0}%` }} />
    </span>
  );
}

function ImportJobSummary({ job }: { job: WakaTimeImportJob }) {
  const records = job.imported_heartbeats + job.skipped_heartbeats;
  const longest = Math.max(job.before_total_seconds, job.after_total_seconds ?? 0);
  const versionChanged = Boolean(
    job.after_calculation_version &&
    job.before_calculation_version !== job.after_calculation_version
  );
  return (
    <div className={styles.summary}>
      <div className={styles.metrics}>
        <section>
          <h3>Heartbeat results</h3>
          <dl>
            <ImportRow label="Imported heartbeats">
              {job.imported_heartbeats}
              <Meter max={records} value={job.imported_heartbeats} />
            </ImportRow>
            <ImportRow label="Skipped or invalid heartbeats">
              {job.skipped_heartbeats}
              <Meter max={records} value={job.skipped_heartbeats} />
            </ImportRow>
          </dl>
        </section>
        <section>
          <h3>Account time · UTC</h3>
          <dl>
            <ImportRow label="All-time reported total before">
              {formatDurationShort(job.before_total_seconds)}
              {!versionChanged && job.after_total_seconds != null && (
                <Meter max={longest} value={job.before_total_seconds} />
              )}
            </ImportRow>
            <ImportRow label="All-time reported total after">
              {job.after_total_seconds == null
                ? 'available when all chunks complete'
                : formatDurationShort(job.after_total_seconds)}
              {!versionChanged && job.after_total_seconds != null && (
                <Meter max={longest} value={job.after_total_seconds} />
              )}
            </ImportRow>
            {job.net_change_seconds != null && (
              <ImportRow label="Observed net change">
                {job.net_change_seconds < 0 ? '-' : '+'}
                {formatDurationShort(Math.abs(job.net_change_seconds))}
              </ImportRow>
            )}
          </dl>
        </section>
      </div>
      {job.possible_legacy_duplicates > 0 && (
        <p role="alert">
          {job.possible_legacy_duplicates} records may overlap with legacy v1 imports.
          {job.confirmed_legacy_ambiguity_chunks > 0
            ? ' You confirmed the possible duplicate risk.'
            : ' Review this import before relying on the total.'}
        </p>
      )}
      {job.legacy_scan_limited_chunks > 0 && (
        <p role="alert">
          The legacy lookup reached its safety limit for {job.legacy_scan_limited_chunks} chunk(s),
          so additional overlap may exist.
        </p>
      )}
      {versionChanged && (
        <p role="alert">
          Calculation version changed during import; compare totals using one version before
          attributing the difference to this job.
        </p>
      )}
      {Object.entries(job.issue_counts).length > 0 && (
        <ul className="text-muted-foreground list-inside list-disc text-xs">
          {Object.entries(job.issue_counts).map(([reason, count]) => (
            <li key={reason}>
              {reason.replaceAll('_', ' ')}: {count}
            </li>
          ))}
        </ul>
      )}
      <p className="text-muted-foreground text-xs">
        Totals cover all account activity in UTC. Other activity during the import may also affect
        the net change.
      </p>
    </div>
  );
}
