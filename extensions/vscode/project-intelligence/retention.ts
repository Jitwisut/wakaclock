import type { FileChange, LocalGitReader } from "./gitReader";
import type { ReplayDiffRequest } from "./replayDiff";

const dayMilliseconds = 86_400_000;
const localRetentionDays = 45;
const maximumLocalReceipts = 64;

export interface RetentionObservation {
  enrolled_at: string;
  observed_at: string;
  horizon_days: 7 | 30;
  retained: number;
  changed: number;
  unknown: number;
}

interface RetentionReport {
  day_7: RetentionObservation | null;
  day_30: RetentionObservation | null;
}

export interface TrackedChange {
  request: ReplayDiffRequest;
  scope: string;
  repository: string;
  branch: string;
  baseline: string;
  enrolledAt: string;
  files: FileChange[];
  observations: RetentionReport;
}

type RetentionState = "retained" | "changed" | "unknown";

export function observationDay(enrolledAt: string, now: Date): 7 | 30 | undefined {
  const distance = Math.floor(now.getTime() / dayMilliseconds) -
    Math.floor(Date.parse(enrolledAt) / dayMilliseconds);
  if (distance === 7 || distance === 30) return distance;
}

export function recentTrackedChanges(changes: TrackedChange[], now: Date): TrackedChange[] {
  return changes
    .filter(change => now.getTime() - Date.parse(change.enrolledAt) < localRetentionDays * dayMilliseconds)
    .sort((a, b) => b.enrolledAt.localeCompare(a.enrolledAt))
    .slice(0, maximumLocalReceipts);
}

export function retentionSummary(change: TrackedChange): string {
  return JSON.stringify({
    receipt_id: change.request.receipt_id,
    evidence_revision: change.request.evidence_revision,
    observations: change.observations
  });
}

function changedBlock(before: string, after: string) {
  const oldLines = before.split(/\r?\n/);
  const newLines = after.split(/\r?\n/);
  let first = 0;
  while (first < oldLines.length && first < newLines.length && oldLines[first] === newLines[first]) first++;
  let last = newLines.length;
  let oldLast = oldLines.length;
  while (last > first && oldLast > first && oldLines[oldLast - 1] === newLines[last - 1]) {
    last--;
    oldLast--;
  }
  const lines = newLines.slice(first, last);
  if (!lines.some(line => line.trim().length > 0)) return;
  return { lines, left: newLines[first - 1], right: newLines[last] };
}

export function classifyRetainedBlock(before: string, after: string, current: string): RetentionState {
  const block = changedBlock(before, after);
  if (!block || block.left === undefined || block.right === undefined) return "unknown";
  const currentLines = current.split(/\r?\n/);
  const uniqueIndex = (line: string) => {
    const index = currentLines.indexOf(line);
    return index === currentLines.lastIndexOf(line) ? index : -1;
  };
  const start = uniqueIndex(block.left);
  const end = uniqueIndex(block.right);
  if (start < 0 || end <= start) return "unknown";
  const actual = currentLines.slice(start + 1, end);
  return actual.length === block.lines.length && actual.every((line, index) => line === block.lines[index])
    ? "retained" : "changed";
}

export async function enrollRetainedChanges(
  reader: LocalGitReader,
  branch: string,
  baseline: string,
  files: FileChange[],
  signal: AbortSignal
): Promise<FileChange[]> {
  const tracked: FileChange[] = [];
  for (const file of files) {
    signal.throwIfAborted();
    if (!file.after || file.before?.id === file.after.id) continue;
    const atBaseline = await reader.regularTreeBlob(baseline, file.after.path, signal);
    if (atBaseline?.id !== file.after.id) continue;
    const before = await reader.previewReplayBlob(file.before, signal);
    const after = await reader.previewReplayBlob(file.after, signal);
    if (before.kind === "text" && after.kind === "text" && changedBlock(before.text, after.text)) {
      tracked.push(file);
    }
  }
  if (await reader.resolve(branch, signal) !== baseline) return [];
  return tracked;
}

export async function recordRetainedChanges(
  reader: LocalGitReader,
  tracked: TrackedChange,
  now: Date,
  signal: AbortSignal
): Promise<RetentionObservation | undefined> {
  const day = observationDay(tracked.enrolledAt, now);
  if (!day) return;
  const existing = day === 7 ? tracked.observations.day_7 : tracked.observations.day_30;
  if (existing) return existing;
  const result: RetentionObservation = {
    horizon_days: day,
    enrolled_at: tracked.enrolledAt,
    observed_at: now.toISOString(),
    retained: 0,
    changed: 0,
    unknown: 0
  };
  try {
    const head = await reader.resolve(tracked.branch, signal);
    if (!await reader.provesAncestor(tracked.baseline, head, signal)) {
      result.unknown = tracked.files.length;
      return result;
    }
    const comparison = await reader.compare(tracked.baseline, head, signal);
    const added = comparison.changes.some(change => change.kind === "added");
    for (const change of tracked.files) {
      signal.throwIfAborted();
      const after = change.after!;
      const renamed = comparison.changes.some(file => file.kind === "renamed" &&
        file.before?.path === after.path && file.after?.id === after.id);
      if (renamed) {
        result.retained++;
        continue;
      }
      try {
        const atHead = await reader.regularTreeBlob(head, after.path, signal);
        if (!atHead) {
          result[added ? "unknown" : "changed"]++;
          continue;
        }
        if (atHead.id === after.id) {
          result.retained++;
          continue;
        }
        const [before, baseline, current] = await Promise.all([
          reader.previewReplayBlob(change.before, signal),
          reader.previewReplayBlob(after, signal),
          reader.previewReplayBlob(atHead, signal)
        ]);
        const state = before.kind === "text" && baseline.kind === "text" && current.kind === "text"
          ? classifyRetainedBlock(before.text, baseline.text, current.text)
          : "unknown";
        result[state]++;
      } catch {
        signal.throwIfAborted();
        result.unknown++;
      }
    }
    if (await reader.resolve(tracked.branch, signal) !== head) throw new Error("branch changed");
  } catch {
    signal.throwIfAborted();
    result.retained = 0;
    result.changed = 0;
    result.unknown = tracked.files.length;
  }
  return result;
}
