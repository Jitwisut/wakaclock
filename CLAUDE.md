# CLAUDE.md

Index for AI agents working in this repository. Keep this file small — detail
lives in `.context/`.

## Project

Wakaclock (product name **AtoAxis**) is a hosted, WakaTime-compatible
developer time-tracking platform. Editor/CLI/browser clients send *heartbeats*
to a Rust API; the API stores them in ClickHouse and derives durations,
summaries, project analytics, AI-assistance attribution and team/org reporting,
which a Next.js dashboard renders.

More: [.context/project-overview.md](.context/project-overview.md)

## Tech Stack

- **Backend** — Rust 2021, axum 0.7, tokio, ClickHouse (primary), PostgreSQL
  (optional, Phase 10 org/billing state), utoipa for OpenAPI.
- **Frontend** — Next.js (App Router) + React 19 + TypeScript, Tailwind v4,
  shadcn/ui, TanStack Query, zustand, axios.
- **Clients** — VS Code extension (TypeScript), browser extension, Rust CLI +
  language server, AI-agent hooks.
- **Tooling** — Cargo workspace under `backend/api`, Makefile, docker-compose,
  lefthook, Netlify (frontend deploy), and GitHub Actions CI/release workflows.

## Repository Structure

| Path | What it is |
| --- | --- |
| [backend/api/](backend/api/) | Rust API server (`wakaclock-server`) — **the real Cargo workspace root** |
| [backend/api/crates/](backend/api/crates/) | `wakaclock-core`, `-ast`, `-cli`, `-ls` |
| [frontend/app/](frontend/app/) | Next.js app — **package.json lives here, not in `frontend/`** |
| [extensions/](extensions/) | VS Code, browser, desktop-tracker, ai-agents clients |
| [migrations/](migrations/), [backend/api/migrations/](backend/api/migrations/) | SQL files (see caveat in data/migrations.md) |
| [docs/](docs/) | WakaTime compatibility manifest, phase matrices |

## Essential Commands

```bash
# Backend — the live Cargo workspace is backend/api
cd backend/api && cargo run          # start API server
cd backend/api && cargo test         # all backend tests
cd backend/api && cargo clippy -- -D warnings

# Frontend — MUST run from frontend/app
cd frontend/app && npm run dev       # dev server, localhost:3000
cd frontend/app && npm run validate  # typecheck + lint:strict + tests
cd frontend/app && npm run test:run

# Infrastructure
make infra-up                        # ClickHouse, Postgres, Redis, RabbitMQ (Redpanda: make infra-kafka-up)
```

Full list and known-broken targets: [.context/commands.md](.context/commands.md)

## Critical Rules

1. **Run Rust commands in the live workspace.** There is intentionally no
   repository-root Cargo manifest; use [backend/api/Cargo.toml](backend/api/Cargo.toml)
   or the root Makefile so Cargo resolves the `backend/api/crates/*` paths.
2. **Never run `npm`/`pnpm` from `frontend/`.** There is no `package.json`
   there. Use `frontend/app/`.
3. **Do not restore or copy patterns from the removed e-commerce/gateway
   template code.** It was deleted on 2026-10-29 but still exists in Git history.
   Check [.context/dead-code.md](.context/dead-code.md), and confirm a backend
   directory is reachable via the `mod` chain before treating it as a reference
   implementation.
4. **Handlers never touch the database.** Handler → service → repository. See
   [.context/backend/overview.md](.context/backend/overview.md).
5. **Never trust a client-supplied `user_id`.** Identity comes only from
   `auth::resolve_user_id`. See [.context/backend/auth.md](.context/backend/auth.md).
6. **Every TanStack Query key must include `userId`.** See
   [.context/frontend/data-layer.md](.context/frontend/data-layer.md).
7. **Backend migrations run in code, in order, from `main.rs`.** Ordering is
   load-bearing. See [.context/data/migrations.md](.context/data/migrations.md).
8. **No secrets in committed files.** Env vars by name only:
   [.context/environment.md](.context/environment.md).
9. **Heartbeat and time-counting code is protected.** Never edit heartbeat,
   ingest, queue, activity-timeline or duration logic without first reading
   [.context/heartbeat-safety.md](.context/heartbeat-safety.md), describing the
   exact files/change/expected result to the user, and receiving explicit approval.
   The approval gate also covers related client producers, migrations, tests and
   readback semantics; do not infer permission from a plan or a bug report.
   The current counting algorithm is **LOCKED** by the owner: never change any
   value in the "Locked time-counting baseline" table there without fresh,
   explicit approval each time.
10. **Never push to `main` without explicit owner authorization for that action.**
    Owner instruction recorded 2026-10-08. A generic request to "commit and push"
    does not authorize pushing to `main`, even when it is the current branch.
    Use a task branch (`codex/` prefix for Codex-created branches) for authorized
    commits/pushes. Do not merge or update remote `main` through a PR or another
    refspec without explicit authorization either. See
    [.context/conventions.md](.context/conventions.md).
11. **Keep build storage bounded.** Owner preference recorded 2026-10-14 after
    a 441 GiB cache/worktree incident. Reuse checkouts and task targets, keep the
    smaller development/test profiles, measure substantial builds and clean up
    disposable artifacts after tasks. Review at 10 GiB per Rust target, 30 GiB
    for `.worktrees`, or 50 GiB for the repo; preserve work, evidence and active
    binaries. Read [.context/storage.md](.context/storage.md) before builds,
    worktree creation, compiler-setting changes or cache cleanup.
12. **Keep the repository clean.** No versioned copies, build output, archives or
    files over 5 MB; stage explicit paths, never `git add -A`. Read
    [.context/repo-hygiene.md](.context/repo-hygiene.md) before adding files,
    assets or dependencies.

## Context Routing — MANDATORY

`.context/**` is not auto-loaded. These are **triggers, not suggestions**: when
a trigger matches the task, Read the listed file **before** writing code, not
after. If a file you read contradicts your plan, the file wins — it was written
from verified repository state.

### Always, before the first edit of a session

- Touching **anything** under `backend/api/src/` →
  [.context/dead-code.md](.context/dead-code.md) first. The old uncompiled
  template trees were removed, but do not use a directory as a reference
  implementation until you have confirmed it is live.
- A task mentioning **heartbeat, duration, timing, activity, ingest, queue,
  timeline, active time, or WakaTime-compatible counting** → read
  [.context/heartbeat-safety.md](.context/heartbeat-safety.md) first. Its
  approval gate is mandatory even when the requested change sounds small.

### Backend triggers

| If the task involves | Read BEFORE starting |
| --- | --- |
| Adding or changing an HTTP endpoint | [.context/workflows/adding-endpoint.md](.context/workflows/adding-endpoint.md) |
| Any handler, service, or repository code | [.context/backend/overview.md](.context/backend/overview.md) |
| Routing, request shapes, response/error format | [.context/backend/api-routes.md](.context/backend/api-routes.md) |
| Login, API keys, tokens, sessions, roles, permissions, OAuth, SCIM | [.context/backend/auth.md](.context/backend/auth.md) |
| SQL, a new table or column, ClickHouse or Postgres | [.context/data/overview.md](.context/data/overview.md) + [.context/data/migrations.md](.context/data/migrations.md) |
| `wakaclock-core`, `-ast`, `-cli`, `-ls`, or the heartbeat wire format | [.context/backend/crates.md](.context/backend/crates.md) |

### Frontend triggers

| If the task involves | Read BEFORE starting |
| --- | --- |
| Adding or changing a dashboard panel or page | [.context/workflows/adding-dashboard-panel.md](.context/workflows/adding-dashboard-panel.md) |
| Any file under `frontend/app/` | [.context/frontend/overview.md](.context/frontend/overview.md) — it lists where [frontend/app/CLAUDE.md](frontend/app/CLAUDE.md) is stale (zustand, env vars) |
| Data fetching, TanStack Query, the API client, session or login state | [.context/frontend/data-layer.md](.context/frontend/data-layer.md) |

### Cross-cutting triggers

| If the task involves | Read BEFORE starting |
| --- | --- |
| Running, building, or testing anything | [.context/commands.md](.context/commands.md) — several Makefile targets are broken |
| Builds/tests, worktrees, compiler flags, disk usage or cache cleanup | [.context/storage.md](.context/storage.md) — storage budgets and safe artifact lifecycle |
| Adding a config value or env var | [.context/environment.md](.context/environment.md) |
| Naming, style, error handling, or "what is the convention here" | [.context/conventions.md](.context/conventions.md) — never present a Recommended Convention as an existing rule |
| The VS Code / browser / desktop / AI-agent clients | [.context/extensions/overview.md](.context/extensions/overview.md) |
| AI hooks or transcript sync (ChatGPT/Codex, Claude Code, Antigravity) | [.context/extensions/ai-hooks-safety.md](.context/extensions/ai-hooks-safety.md) + [.context/heartbeat-safety.md](.context/heartbeat-safety.md) |
| Sync status alerts, capture/delivery build/install, or daemon error recovery | [.context/workflows/capture-sync-runbook.md](.context/workflows/capture-sync-runbook.md) + [.context/heartbeat-safety.md](.context/heartbeat-safety.md) |
| A bug, failure, or "why is this not working" | [.context/workflows/debugging.md](.context/workflows/debugging.md) |
| Heartbeat producers, timing, duration, activity timeline, ingest or queues | [.context/heartbeat-safety.md](.context/heartbeat-safety.md) |
| Explaining the system, or a change spanning ≥2 layers | [.context/architecture.md](.context/architecture.md) |
| Product behaviour, domain terms, WakaTime compatibility | [.context/project-overview.md](.context/project-overview.md) |

### Enforcement

Two mechanisms back this routing up, so it does not rely on judgement alone:

- **Skills** (`.claude/skills/`) — `wakaclock-endpoint`, `wakaclock-panel`,
  `wakaclock-debug` load automatically when a task matches their description,
  and carry the non-negotiable rules inline plus a pointer to the full workflow.
- **PreToolUse hooks** (`.claude/settings.json`, scripts in `.claude/hooks/`) —
  ask for confirmation before editing a file in an unreachable backend tree, and
  before running `cargo` outside the live workspace, `npm`/`pnpm` outside a
  `package.json` directory, or a known-broken Makefile target.

A hook prompt is a signal to stop and read the file it names, not an obstacle to
click past.

### Loading rules

- Read the **specific** file the trigger names. Do not preload `.context/` wholesale.
- Two triggers matching means read both.
- No trigger matching means proceed — do not go hunting.
- Re-read a file if the task returns to its topic after a long detour.

Nested agent docs exist at [frontend/app/CLAUDE.md](frontend/app/CLAUDE.md) and
[frontend/app/AGENTS.md](frontend/app/AGENTS.md); Claude Code auto-loads the
former in that subtree. They describe the **shadcn template layer** and are
stale in places — [.context/frontend/overview.md](.context/frontend/overview.md)
says where.
