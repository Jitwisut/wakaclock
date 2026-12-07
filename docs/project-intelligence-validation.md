# Project Intelligence acceptance ledger

## Baseline

- Base: `71a364292c0d8a582bf7090828f09361fbcf7a9a`, verified against GitHub `main`.
- Task branch and isolated checkout: `codex/project-intelligence-evolution`, `.worktrees/project-intelligence-evolution`.
- Pilot validation host: macOS arm64, Git 2.54.0, Node.js 24.16.0, extension base 0.2.1.
- Dependencies installed from the extension lockfile with `npm ci --offline`. No Rust build target was created.

## M1A — Code Evolution Viewer

| Check | Status | Evidence |
| --- | --- | --- |
| Local reader returns immutable revisions and bounded read-only previews | Passed | Git fixture tests |
| Root, merge parents, pagination, linked worktree and exact rename | Passed | Git fixture tests |
| Symlink blob, submodule, LFS, binary, oversized content and missing objects | Passed | Git fixture tests |
| Extension lint, compilation and existing test suite | Passed | `npm run lint`, `npm run compile`, `npm test` (280 tests) |
| Disabled, untrusted, or remote viewer does not start Git | Passed | Mock extension host tests |
| Command available during offline activation | Passed | Extracted development VSIX, VS Code 1.146.0, isolated profile, no credentials or CLI, Internet blocked |
| Virtual document does not create edit events | Pending | Existing file-only guard confirmed in source. Verify in installed VSIX |
| Native Diff opens from the file list | Passed | Real VS Code command → revision selection → tree selection → diff, both blob contents asserted |
| Inline/side-by-side toggle | Pending | Visual verification |
| Preview p95 on reference fixtures | Pending | Measure in the installed VSIX with 100, 1,000 and 10,000 files |
| Pilot or Marketplace release | Pending | No release built or published |

### Local contract

The comparison pins full commit IDs and stores file metadata as blob IDs, tree modes, and display paths. The viewer reads text by blob ID in memory and uses the `atoaxis-revision` URI scheme. Git process output is bounded, external diff and text conversion are disabled, and transports are blocked.

The feature is off by default. Activation uses a single registration in `extensions/vscode/src/extension.ts`, before the existing credential and runtime work. The current tracker uses `isFileDocument` to restrict document capture to `file` URIs.

### Fix verification

- The owner approved the described activation integration with “แก้ไขเลย”.
- Expired preview URIs raise FileNotFound with instructions to reopen the preview. Empty Git blobs still return valid empty content.
- Escaping distinguishes literal backslashes from control-character escapes. Each blob reference retains the original path bytes as base64.
- Tests cover the full command flow in a mock host, expired documents, empty blobs, workspace changes during a comparison, and ambiguous display names.
- A real VS Code host loaded the extracted development VSIX with an isolated profile. macOS sandbox denied Internet connections and allowed Unix IPC. The test verified activation, revision selection, opening a native diff through the file list, exact before/after content, expired document rejection, and the installed file-only eligibility guard.
- This development package omits the native CLI and received the repository's existing LICENSE warning. It is a local viewer verification artifact. Marketplace packaging/signing and full tracking/journal integration remain pending.
- Private smoke evidence and the VSIX are retained in the repository owner's output/project-intelligence-m1a directory. Temporary packaging sources and VS Code profile caches were removed after the host exited.

### Remaining installed verification

Use an isolated macOS VS Code profile with the task VSIX, no AtoAxis credentials, auto-updates disabled, and networking disabled. Open a trusted fixture repository. Enable the feature from the command, choose HEAD and its parent, verify the changed file list and open the diff. Toggle between inline and side-by-side. Repeat with a merge parent, binary file and incomplete shallow history. Inspect recorded fixture activity for the absence of edit events attributed to revision documents. Verify the installed artifact includes the compiled viewer modules.

## P0 — Replay evidence contract

Baseline inspected on 2026-12-07: `origin/main` at `5a61e0e2`. PR #147 adds historical Work Session Replay. PR #148 resolves navigation from Time Machine and Agent Universe to the owner-scoped Receipt when there is one matching session.

| Source | Evidence available | Replay-to-Diff status |
| --- | --- | --- |
| Receipt operations | Opaque `event_id`, repair reference, operation revision and the page's `evidence_revision` | No Git object IDs or file paths in this response |
| Claude Code native edit hooks | Tool and file change metadata | A session context commit alone does not identify both sides of an edit |
| Codex native patch hooks | Confirmed per-file patch metadata | A session context commit alone does not identify both sides of an edit |
| Git sweep hooks for Claude Code and Codex | Frozen before/after fingerprints and paths in the local broker for eligible paired tools | Candidate source for an exact blob match; creator attribution stays as reported by the canonical event |
| Other adapters and historical observations | Depends on runtime, scopes and retained observations | Unavailable until there is positive evidence for the adapter and installed version |

Use the authenticated Replay operation as the anchor. A local reader must positively link the current operation to one retained pair in the current account and repository, recheck the operation revision, and require all referenced blobs to be present locally. For Git-backed fingerprints, check the file relation and exact Git objects. Abort, conflicts, missing content, expired or corrected operations, and ambiguous identity return an unavailable state. The viewer can still compare revisions explicitly selected by the user. Source, paths, blob IDs, native session IDs, and checkpoint contents stay on the machine in the linked flow. No exact adapter tuple has passed the linked flow yet.

## P1 candidate — installed development verification

- VS Code 1.148.0, macOS arm64, isolated profile, IP networking denied, development VSIX extracted and launched with the extension test host. Candidate SHA-256: `b2fe3af03a8a74e85299cf69404409e5ec4b341c8b53761295983d2ea129df6e`.
- Opened the native diff using **AtoAxis: Open Revision Diff**. The test switched the configuration side-by-side → inline → side-by-side and verified the immutable texts in each setting. Visual inspection of the rendered modes remains pending.
- An isolated CLI fixture enabled editor capture without implementing delivery. The installed editor journal recorded the positive-control edit to a regular file and no edits for the revision preview. Live native CLI interoperability remains pending.
- In the same extension host, Git comparison plus both preview blob reads took p95 **21 ms**, **15 ms**, and **24 ms** for 100, 1,000, and 10,000 changed source files, respectively. Each size used 20 measured repeats after one warm-up, small text blobs and the local warm filesystem cache. This measurement ends before UI rendering.
- The packaged TypeScript and Rust parsers each resolved a known path in a committed fixture. Code Map reads up to 1,000 source files and 8 MiB of Git blob data at a pinned revision. It shows regular relative TS/JS imports and conventional Rust module declarations. Dynamic imports, Rust configurations, ambiguous paths and unresolved imports are shown explicitly. The viewer includes a text-based impact preview across the selected revisions.
- Extension typecheck, compilation, and all 307 Vitest tests passed, including before/after impact paths, Rust module declarations, and Git object isolation.
- This VSIX has no bundled native CLI. Production packaging, pilot verification, City navigation and expanded graph resolution remain pending.

### P1 Code Map and Change Impact fixes — 2026-12-07

- Built from the `codex/project-intelligence-roadmap` working tree at base commit `5a61e0e2c8dbfbe7ab0ea575b218a36f2d08cd4a`. The SHA-256 of `project-intelligence-p1-fixed.dev.vsix` is `4e14c8c2d74bcac2940ee36ea113420c3f11f2451412f872c2dbf1c67ba20b15`. The audit directory at `output/project-intelligence-p1/audit-2026-12-07/` in the primary checkout contains the artifact, source checksums, compiler output, memory measurements and smoke test results.
- Six regression cases reproduced the five issues before the changes. Typecheck, compilation and all **319 tests across 35 files** passed after the changes. The suite covers missing and truncated Git blob responses, deleted, renamed and added source paths, committed TypeScript resolution, Rust module ownership, and grammar load retry, concurrency and cancellation.
- Installed the VSIX in an isolated VS Code **1.149.0** macOS arm64 test host with IP networking denied. Selected revisions and entries in the native Quick Pick. Code Map showed **Incomplete scan · 1 skipped**, Change Impact traced `consumer.ts → removed.ts` in the base revision, and Code Map matched the paths reported by TypeScript **5.9.3** (`./model.js → model.ts`) and rustc **1.96.0** (`mod child → src/group/main/child.rs`).
- In a separate Node **24.16.0** process, 100 repeated Rust Code Map builds reduced grammar loads from **100 to 1** and external memory after forced GC from **125.5 MiB to 34.0 MiB** at round 100. The fixed run measured 33.9, 34.0 and 34.0 MiB at rounds 10, 50 and 100.

## Subsequent milestones

M2 has historical Replay and Receipt navigation. Verified Replay-to-Diff, Pulse and the Mission Control shell remain open. M3 Memory and Story, M4 sharing and M5 Insights remain open. M6 has a local static impact preview; integrated Mission Control and pilot acceptance remain open.
