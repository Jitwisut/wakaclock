import { env } from '@/lib/env';

import { unwrapV2, wakaclockV2Client } from './client-v2';
import { getSessionEvidence } from './work-sessions';

import type { V2Envelope } from './types';

export interface ReceiptCitation {
  evidence_revision: string;
  receipt_id: string;
}

export interface DecisionInput {
  citation?: ReceiptCitation;
  reason: string;
  title: string;
}

export interface ProjectDecision {
  citation: null | ReceiptCitation;
  id: string;
  reason: string;
  recorded_at: string;
  revision: number;
  title: string;
  updated_at: string;
}

export interface ReplaySnapshot {
  events: Array<{
    category: 'other' | 'unattributed_agent' | 'verified_agent';
    day_offset: number;
  }>;
  schema_version: 1;
}

export interface ProjectReplay {
  annotation_features?: { efficiency: boolean; story_notes: boolean };
  citation: ReceiptCitation;
  decisions: ProjectDecision[];
  preview_id: string;
  sharing_available: boolean;
  snapshot: ReplaySnapshot;
}

export interface ReplayShare {
  expires_at: string;
  id: string;
}

export interface ReceiptAssessment {
  intervened: boolean | null;
  reworked: boolean | null;
}

export interface RetentionObservation {
  changed: number;
  enrolled_at: string;
  horizon_days: 30 | 7;
  observed_at: string;
  retained: number;
  unknown: number;
}

export interface RetentionReport {
  day_30: null | RetentionObservation;
  day_7: null | RetentionObservation;
}

interface AnnotationValue {
  assessment: ReceiptAssessment;
  retention: RetentionReport;
  story: string;
}

export interface ReceiptAnnotation<T> {
  revision: number;
  value: null | T;
}

export const projectIntelligenceKeys = {
  project: (user: string, project: string) => ['project-intelligence', user, project] as const,
  decisions: (user: string, project: string, search: string) =>
    [...projectIntelligenceKeys.project(user, project), 'decisions', search] as const,
  replay: (user: string, project: string, receipt: string) =>
    [...projectIntelligenceKeys.project(user, project), 'replay', receipt] as const,
  shares: (user: string, project: string) =>
    [...projectIntelligenceKeys.project(user, project), 'replay-shares'] as const,
  annotation: (
    user: string,
    project: string,
    citation: ReceiptCitation,
    kind: keyof AnnotationValue
  ) =>
    [
      ...projectIntelligenceKeys.replay(user, project, citation.receipt_id),
      'annotation',
      citation.evidence_revision,
      kind,
    ] as const,
  replayOperations: (user: string, project: string, citation: ReceiptCitation) =>
    [
      ...projectIntelligenceKeys.replay(user, project, citation.receipt_id),
      'operations',
      citation.evidence_revision,
    ] as const,
};

function endpoint(project: string) {
  return `/me/projects/${encodeURIComponent(project)}/intelligence`;
}

export async function listProjectDecisions(project: string, search: string, signal?: AbortSignal) {
  return unwrapV2(
    await wakaclockV2Client.get<V2Envelope<{ decisions: ProjectDecision[] }>>(
      `${endpoint(project)}/decisions`,
      { params: { q: search }, signal }
    )
  );
}

export async function saveProjectDecision(
  project: string,
  input: DecisionInput,
  existing?: Pick<ProjectDecision, 'id' | 'revision'>
) {
  const root = `${endpoint(project)}/decisions`;
  const response = existing
    ? await wakaclockV2Client.put<V2Envelope<ProjectDecision>>(
        `${root}/${encodeURIComponent(existing.id)}`,
        input,
        { params: { revision: existing.revision } }
      )
    : await wakaclockV2Client.post<V2Envelope<ProjectDecision>>(root, input);
  return unwrapV2(response);
}

export async function withdrawProjectDecision(
  project: string,
  decision: Pick<ProjectDecision, 'id' | 'revision'>
) {
  await wakaclockV2Client.delete(
    `${endpoint(project)}/decisions/${encodeURIComponent(decision.id)}`,
    { params: { revision: decision.revision } }
  );
}

export async function getProjectReplay(project: string, receipt: string, signal?: AbortSignal) {
  return unwrapV2(
    await wakaclockV2Client.get<V2Envelope<ProjectReplay>>(
      `${endpoint(project)}/replay/${encodeURIComponent(receipt)}`,
      { signal }
    )
  );
}

export async function publishProjectReplay(
  project: string,
  request: Pick<ProjectReplay, 'citation' | 'preview_id'>
) {
  return unwrapV2(
    await wakaclockV2Client.post<V2Envelope<{ share: ReplayShare; token: string }>>(
      `${endpoint(project)}/shares`,
      request
    )
  );
}

export async function listReplayShares(project: string, signal?: AbortSignal) {
  return unwrapV2(
    await wakaclockV2Client.get<V2Envelope<{ shares: ReplayShare[] }>>(
      `${endpoint(project)}/shares`,
      { signal }
    )
  );
}

export async function revokeReplayShare(project: string, share: string) {
  await wakaclockV2Client.delete(`${endpoint(project)}/shares/${encodeURIComponent(share)}`);
}

export async function getPublicProjectReplay(token: string, signal: AbortSignal) {
  if (!/^[\da-f]{64}$/.test(token)) throw new Error('Replay unavailable.');
  const response = await fetch(
    `${env.NEXT_PUBLIC_WAKACLOCK_API_URL}/public/project-intelligence/replay`,
    {
      body: JSON.stringify({ token }),
      cache: 'no-store',
      credentials: 'omit',
      headers: { 'Content-Type': 'application/json' },
      method: 'POST',
      referrerPolicy: 'no-referrer',
      signal,
    }
  );
  if (!response.ok) throw new Error('Replay unavailable.');
  return (await response.json()) as { created_at: string; snapshot: ReplaySnapshot };
}

function annotationEndpoint(
  project: string,
  citation: ReceiptCitation,
  kind: keyof AnnotationValue
) {
  return `${endpoint(project)}/replay/${encodeURIComponent(citation.receipt_id)}/annotations/${kind}`;
}

export async function getReceiptAnnotation<K extends keyof AnnotationValue>(
  project: string,
  citation: ReceiptCitation,
  kind: K,
  signal?: AbortSignal
) {
  return unwrapV2(
    await wakaclockV2Client.get<V2Envelope<ReceiptAnnotation<AnnotationValue[K]>>>(
      annotationEndpoint(project, citation, kind),
      {
        params: { evidence_revision: citation.evidence_revision },
        signal,
      }
    )
  );
}

export async function saveReceiptAnnotation<K extends keyof AnnotationValue>(
  project: string,
  citation: ReceiptCitation,
  kind: K,
  revision: number,
  value: AnnotationValue[K]
) {
  return unwrapV2(
    await wakaclockV2Client.put<V2Envelope<ReceiptAnnotation<AnnotationValue[K]>>>(
      annotationEndpoint(project, citation, kind),
      { evidence_revision: citation.evidence_revision, revision, value }
    )
  );
}

export async function withdrawReceiptAnnotation<K extends keyof AnnotationValue>(
  project: string,
  citation: ReceiptCitation,
  kind: K,
  revision: number
) {
  return unwrapV2(
    await wakaclockV2Client.delete<V2Envelope<ReceiptAnnotation<AnnotationValue[K]>>>(
      annotationEndpoint(project, citation, kind),
      { params: { evidence_revision: citation.evidence_revision, revision } }
    )
  );
}

export async function getProjectReplayOperations(citation: ReceiptCitation, signal: AbortSignal) {
  const operations = [];
  let cursor: string | undefined;
  // Project snapshots are capped at 200 operations. Preserve the authenticated
  // receipt ordering and fail if the cursor or evidence revision changes.
  for (let pageIndex = 0; pageIndex < 8; pageIndex += 1) {
    const page = await getSessionEvidence(citation.receipt_id, cursor, {
      order: 'asc',
      revision: citation.evidence_revision,
      signal,
    });
    operations.push(...page.operations);
    if (!page.has_more) return operations;
    const next = page.next_cursor;
    if (!next || next === cursor) break;
    cursor = next;
  }
  throw new Error('Complete receipt evidence is unavailable.');
}
