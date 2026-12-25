# Repository instructions

Read [CLAUDE.md](CLAUDE.md) before working in this repository. It is the shared
project index, including context routing, protected code and Git rules.

## Repository hygiene — owner request recorded 2026-12-22

No versioned copies, build output, archives or files over 5 MB. Stage explicit paths,
never `git add -A`. Read [.context/repo-hygiene.md](.context/repo-hygiene.md) before
adding files, assets or dependencies.

## Local evidence and branch cleanup

Read [.context/repo-hygiene.md](.context/repo-hygiene.md) before adding assets or dependencies. Keep local reports and business material out of Git. Check linked worktrees and compare rebased changes with `git cherry main <branch>` before removing a local branch.

## Build storage — owner preference recorded 2026-10-14

The owner does not want build caches and abandoned worktrees to grow unchecked.
Read [.context/storage.md](.context/storage.md) before building, testing,
creating a worktree, changing compiler flags or cleaning generated files.

- Reuse a suitable checkout and build directory; do not create a new worktree or
  target directory for every command or test run.
- Keep the repository's space-saving development/test profiles. Do not silently
  enable incremental compilation or full debug symbols.
- Measure the affected build directories before and after substantial builds.
  Review at 10 GiB per Rust target, 30 GiB for `.worktrees`, or 50 GiB for the
  repository. These are review thresholds, not an automatic filesystem quota.
- Finish tasks by cleaning up their disposable caches, including targets outside
  the repository. Preserve evidence, executable binaries still needed, source,
  uncommitted work, dependencies and other tasks' active build directories.
- Never delete a cache while a compiler or dev server uses it. Coordinate build
  locks and detach a verified stale cache before removal if builds may restart.
- Never remove a whole worktree without preserving its work and checking ownership.

The full policy and the 441 GiB incident are recorded in the storage context.

## AI hooks (ChatGPT/Codex, Claude Code, Antigravity) — owner rule recorded 2026-12-08

Read [.context/extensions/ai-hooks-safety.md](.context/extensions/ai-hooks-safety.md)
(together with [.context/heartbeat-safety.md](.context/heartbeat-safety.md)) before
editing hooks, parsers, or transcript sync paths for AI agents.

- **Non-regression across all 3 core agents:** hooks and detection for **ChatGPT/Codex
  (`codex`)**, **Claude Code (`claude-code`)**, and **Antigravity (`antigravity`)** must
  all keep working as before — editing one must never break, drop, or double-count
  another.
- Keep hooks working with each real host contract (for Antigravity: `~/.gemini/config/hooks.json`
  under `"atoaxis-native-activity"`, grouped `PostToolUse` with `matcher`, flat
  `PostInvocation`/`Stop`, no `PreToolUse`, `{}`-only stdout, macOS `/usr/bin/python3`
  3.9+ compatibility, JSON-decoded `tool_calls[].args`, cross-surface `.gemini/`
  artifact filtering, and bounded live sync in `capture_service.rs`).
- If host behavior changes and the documented pattern stops working, inspect the real
  local host contract/schema and implement a working alternative within the repo's
  privacy and [.context/heartbeat-safety.md](.context/heartbeat-safety.md) approval rules —
  never leave tracking silently broken.
- Before closing any task that edits these hooks or AI tracking features, verify that
  all 3 agents (`codex`, `claude-code`, `antigravity`) still detect properly end-to-end
  (unit/conformance tests + clippy + live hook smoke test + live transcript sync +
  ClickHouse/server readback) and report actual results.

## Capture, Delivery & Sync Status Runbook — owner rule recorded 2026-12-09

Read [.context/workflows/capture-sync-runbook.md](.context/workflows/capture-sync-runbook.md)
before building/installing `wakaclock` CLI or `wakaclock-server` services, draining
transcript backlogs, or troubleshooting red/orange **Sync status** alerts.

- Follow the build/install sequence (backup before replacing `~/.local/bin/wakaclock`
  or server binary, shared `CARGO_TARGET_DIR`, `plutil -replace ProgramArguments -json`,
  poll `launchctl print` after `bootout` before `bootstrap`, reload `capture` +
  `delivery`, and remember `localhost:3000` `next dev` serves primary checkout `main`).
- Diagnose Sync status alerts from real local evidence (`capture status`, `capture.db`,
  `queue.db`, `GET /api/v2/me/delivery-status`) and fix root causes without weakening
  conflict checks, spool validation, or deleting unbacked-up data.
- Always complete end-to-end verification (tests + clippy + rustfmt + live `14/14`
  observed stages `< 300s` + 3-agent non-regression + rollback command) before closing.
