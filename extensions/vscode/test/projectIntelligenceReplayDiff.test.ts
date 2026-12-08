import { expect, it } from "vitest";
import { parseReplayDiffEvidence, parseReplayDiffRequest } from "../project-intelligence/replayDiff";

const id = "a".repeat(64);

it("parses opaque receipt coordinates and rejects path and number parameters", () => {
  const query = "receipt=" + id + "&event=" + id + "&evidence=" + id + "&revision=";
  expect(parseReplayDiffRequest(query + "7")).toEqual({
    receipt_id: id, event_id: id, evidence_revision: id, revision: 7
  });
  expect(parseReplayDiffRequest(query + "7&path=/tmp")).toBeUndefined();
  expect(parseReplayDiffRequest(query + "7e0")).toBeUndefined();
  expect(parseReplayDiffRequest(query + "4294967296")).toBeUndefined();
});

it("decodes verified Git blob references without accepting unsafe paths or ambiguous renames", () => {
  const before = { id: "b".repeat(40), path: "src/old.ts" };
  const after = { ...before, path: "src/new.ts" };
  const evidence = { schema_version: 1, scope_id: id, repository: "/fixture" };
  expect(parseReplayDiffEvidence({ ...evidence, files: [{ before, after }] }).files[0].kind).toBe("renamed");
  expect(() => parseReplayDiffEvidence({
    ...evidence, files: [{ before, after: { ...after, path: "../other.ts" } }]
  })).toThrow("replay_evidence_invalid");
  expect(() => parseReplayDiffEvidence({
    ...evidence, files: [{ before, after: { ...after, id } }]
  })).toThrow("replay_evidence_invalid");
});
