import { describe, expect, it } from "vitest";
import { applySourcePatch } from "../project-intelligence/gitPatch";
import { buildCodeMap, dependencyPaths } from "../project-intelligence/codeMap";

const files = new Map([["src/mod.ts", "export {};\n"], ["src/main.ts", "import './mod';\n"]]);
const base = { files, paths: new Set(files.keys()), skipped: 0, occupied: new Set([...files.keys(), "src/", "link"]) };
const edit = "--- a/src/main.ts\n+++ b/src/main.ts\n@@ -1 +1 @@\n-import './mod';\n+import './next';\n";
const add = "--- /dev/null\n+++ b/src/next.ts\n@@ -0,0 +1 @@\n+export {};\n";
const del = "--- a/src/mod.ts\n+++ /dev/null\n@@ -1 +0,0 @@\n-export {};\n";

describe("local unified patch impact", () => {
  it("changes static dependency paths while retaining the base snapshot", async () => {
    const overlay = applySourcePatch(base, del + add + edit);
    expect(overlay.changed).toEqual([
      { basePath: "src/mod.ts" }, { headPath: "src/next.ts" },
      { basePath: "src/main.ts", headPath: "src/main.ts" }
    ]);
    const signal = new AbortController().signal;
    const before = await buildCodeMap("base", base, signal);
    const after = await buildCodeMap("patch", overlay.sources, signal);
    expect(dependencyPaths(before, ["src/mod.ts"]).has("src/main.ts")).toBe(true);
    expect(dependencyPaths(after, ["src/next.ts"]).has("src/main.ts")).toBe(true);
    expect(base.files.get("src/main.ts")).toBe("import './mod';\n");
  });

  it("retains missing final newline markers and CRLF content", () => {
    const source = { ...base, files: new Map([["x.rs", "one\r\ntwo"]]) };
    const patch = "--- a/x.rs\n+++ b/x.rs\n@@ -1,2 +1,2 @@\n one\r\n-two\n\\ No newline at end of file\n+three\n\\ No newline at end of file\n";
    expect(applySourcePatch(source, patch).sources.files.get("x.rs")).toBe("one\r\nthree");
  });

  it.each([
    edit.replace("-import './mod';", "-import './other';"),
    edit.replace("@@ -1 +1", "@@ -1 +2"),
    edit + edit, del.replace("-export {};", " export {};"), add.replace("src/next.ts", "src/main.ts"),
    add.replace("src/next.ts", "../next.ts"), add.replace("src/next.ts", "link/next.ts"),
    add.replace("src/next.ts", ".git/next.ts"), add.replace("src/next.ts", "file.txt"),
    add + "GIT binary patch\n", edit.slice(0, -1),
    "diff --git a/src/main.ts b/src/main.ts\nindex 1234567..7654321 100644\n" + edit,
    add.replace("+export {};", "+first\n+extra")
  ])("rejects malformed, conflicting or unavailable evidence", patch => {
    expect(() => applySourcePatch(base, patch)).toThrow();
    expect([...base.files]).toEqual([...files]);
  });
});
