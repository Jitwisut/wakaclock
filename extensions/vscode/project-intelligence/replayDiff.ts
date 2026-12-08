import type { BlobRef, FileChange } from "./gitReader";

export interface ReplayDiffRequest {
  receipt_id: string;
  event_id: string;
  evidence_revision: string;
  revision: number;
}

export interface ReplayDiffEvidence {
  scope: string;
  repository: string;
  files: FileChange[];
}

export interface ReplayDiffTransport {
  lookup(request: ReplayDiffRequest): Promise<unknown>;
  currentScope(): Promise<string | undefined>;
}

const digest = /^[a-f0-9]{64}$/;
const gitId = /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/;
export const replayDiffPath = "/project-intelligence/replay/diff";

export function parseReplayDiffRequest(query: string): ReplayDiffRequest | undefined {
  if (query.length > 512) return;
  const params = new URLSearchParams(query);
  if ([...params.keys()].length !== 4) return;
  const receipt = params.get("receipt");
  const event = params.get("event");
  const evidence = params.get("evidence");
  const revision = params.get("revision");
  if (!receipt || !event || !evidence || revision === null ||
      !digest.test(receipt) || !digest.test(event) || !digest.test(evidence) ||
      !/^(?:0|[1-9][0-9]{0,9})$/.test(revision) || Number(revision) > 0xffffffff) return;
  return { receipt_id: receipt, event_id: event, evidence_revision: evidence, revision: Number(revision) };
}

function object(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("replay_evidence_invalid");
  return value as Record<string, unknown>;
}

function parseBlob(value: unknown): BlobRef | null {
  if (value === null) return null;
  const { id, path } = object(value);
  if (typeof id !== "string" || !gitId.test(id) || typeof path !== "string" ||
      Buffer.byteLength(path) > 4096 || /[\x00-\x1f\x7f\\]/.test(path) ||
      path.split("/").some(part => !part || part === "." || part === "..")) {
    throw new Error("replay_evidence_invalid");
  }
  return { id, path, pathBytesBase64: Buffer.from(path).toString("base64"), mode: "100644" };
}

export function parseReplayDiffEvidence(value: unknown): ReplayDiffEvidence {
  const { schema_version, scope_id, repository, files } = object(value);
  if (schema_version !== 1 || typeof scope_id !== "string" || !digest.test(scope_id) ||
      typeof repository !== "string" || !repository.startsWith("/") ||
      Buffer.byteLength(repository) > 4096 || !Array.isArray(files) || !files.length || files.length > 100) {
    throw new Error("replay_evidence_invalid");
  }
  const changes = files.map(change => {
    const data = object(change);
    const before = parseBlob(data.before);
    const after = parseBlob(data.after);
    if (before && after) {
      if (before.path === after.path) {
        if (before.id === after.id) throw new Error("replay_evidence_invalid");
        return { kind: "modified", before, after } as const;
      }
      if (before.id !== after.id) throw new Error("replay_evidence_invalid");
      return { kind: "renamed", before, after } as const;
    }
    if (before) return { kind: "deleted", before, after: null } as const;
    if (after) return { kind: "added", before: null, after } as const;
    throw new Error("replay_evidence_invalid");
  });
  return { scope: scope_id, repository, files: changes };
}
