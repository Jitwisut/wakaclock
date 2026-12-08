import { execFileSync } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { classifyRetainedBlock, enrollRetainedChanges, observationDay, recordRetainedChanges } from "../project-intelligence/retention";
import { LocalGitReader } from "../project-intelligence/gitReader";
import { concentrationSignal, newUnresolvedImports } from "../project-intelligence/riskSignals";
import type { DependencySnapshot } from "../project-intelligence/codeMap";

describe("retained change evidence", () => {
  const before = "first\nprevious\nlast";
  const after = "first\nrecorded change\nlast";

  it("classifies only an unambiguous pair of surrounding lines", () => {
    expect(classifyRetainedBlock(before, after, "outside\nfirst\nrecorded change\nlast")).toBe("retained");
    expect(classifyRetainedBlock(before, after, "first\nreplacement\nlast")).toBe("changed");
    expect(classifyRetainedBlock(before, after, "first\nrecorded change\nlast\nfirst")).toBe("unknown");
    expect(classifyRetainedBlock(before, after, "removed surroundings")).toBe("unknown");
  });

  it("checks a real local Git baseline and a dated observation without altering the checkout", async () => {
    const root = await mkdtemp(join(tmpdir(), "atoaxis-retention-"));
    const git = (...args: string[]) => execFileSync("git", [
      "-C", root, "-c", "user.name=Fixture", "-c", "user.email=fixture@example.invalid",
      "-c", "core.hooksPath=/dev/null", ...args
    ], { encoding: "utf8" }).trim();
    const signal = new AbortController().signal;
    try {
      git("init", "-q");
      const file = join(root, "with spaces.ts");
      await writeFile(file, before);
      git("add", "--", "with spaces.ts");
      git("commit", "-qm", "before");
      const parent = git("rev-parse", "HEAD");
      await writeFile(file, after);
      git("add", "--", "with spaces.ts");
      git("commit", "-qm", "agent change");
      const reader = await LocalGitReader.open(root, signal);
      const branch = await reader.currentBranch(signal);
      const baseline = await reader.resolve(branch, signal);
      const evidence = await reader.compare(parent, baseline, signal);
      const files = await enrollRetainedChanges(reader, branch, baseline, evidence.changes, signal);
      expect(files).toHaveLength(1);
      await writeFile(file, "outside\n" + after);
      git("add", "--", "with spaces.ts");
      git("commit", "-qm", "later unrelated edit");
      const head = git("rev-parse", "HEAD");
      const observation = await recordRetainedChanges(reader, {
        scope: "fixture", repository: root, branch, baseline, enrolledAt: "2026-12-01T23:59:00Z",
        request: { receipt_id: "receipt", event_id: "event", evidence_revision: "revision", revision: 0 },
        files, observations: { day_7: null, day_30: null },
      }, new Date("2026-12-08T08:00:00Z"), signal);
      expect(observation).toMatchObject({ horizon_days: 7, retained: 1, changed: 0, unknown: 0 });
      expect(git("rev-parse", "HEAD")).toBe(head);
      expect(git("status", "--porcelain")).toBe("");
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("uses UTC day boundaries and leaves missed windows unknown", () => {
    const baseline = "2026-12-08T23:50:00Z";
    expect(observationDay(baseline, new Date("2026-12-15T00:05:00Z"))).toBe(7);
    expect(observationDay(baseline, new Date("2026-12-16T00:00:00Z"))).toBeUndefined();
    expect(observationDay(baseline, new Date("2027-01-07T13:00:00Z"))).toBe(30);
  });
});

describe("local risk signals", () => {
  it("requires two comparable weeks and counts distinct changed source files", () => {
    const selection = ["core/a.ts", "core/b.ts", "core/c.ts", "core/d.ts", "ui/a.ts", "ui/a.ts"];
    const week = ["core/a.ts", "core/b.ts", "ui/a.ts", "ui/b.ts", "ui/c.ts"];
    expect(concentrationSignal(selection, [week])).toBeUndefined();
    expect(concentrationSignal(selection, [week, week])).toMatchObject({
      module: "core", share: .8, peak: .4, elevated: true, weeks: 2
    });
  });

  it("keeps incomplete scans and external imports out of the confirmed signals", () => {
    const base: DependencySnapshot = { revision: "base", parserVersion: "test", files: new Map(), skipped: 0 };
    const head: DependencySnapshot = { ...base, revision: "head", files: new Map([
      ["src/missing.ts", [{ specifier: "./missing", reason: "missing" }]],
      ["src/external.ts", [{ specifier: "external", reason: "external" }]]
    ]) };
    expect(newUnresolvedImports(base, head)).toEqual(["src/missing.ts"]);
    expect(newUnresolvedImports(base, { ...head, skipped: 1 })).toBeUndefined();
  });
});
