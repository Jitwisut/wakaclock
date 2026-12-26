# AtoAxis — Coding Time Tracker & AI Attribution for VS Code

> **Invite-only Early Access.** This extension sends activity to the hosted AtoAxis
> service and does nothing until you add an AtoAxis API key. Keys are issued to
> Early Access members only. If you don't have one yet,
> [join the Early Access list](https://www.atoaxis.com/join?utm_source=vscode_listing&utm_medium=extension_gallery&utm_campaign=vscode_extension) first; joining is free
> and takes no payment details.

**See where your coding time goes, and how much of your code your AI agents wrote.**
AtoAxis tracks time per project, language, branch and editor, and reports the lines
written by Claude Code, Codex CLI and Gemini CLI separately from the lines you write
yourself. It speaks the WakaTime heartbeat API, so editors that already have a WakaTime
plugin can report to the same dashboard.

## Why AtoAxis

- **Your time, per project.** Coding time broken down by project, language, branch and
  editor, with today's total in the status bar.
- **AI lines kept apart from yours.** Codex session logs and opt-in hooks for Claude Code
  and Gemini CLI (Kilo Code and Kimi Code CLI in Beta). An edit that cannot be tied to a
  tool is labelled *Unattributed* instead of being guessed.
- **Keep your WakaTime setup.** Any editor with a WakaTime plugin can point its
  `api_url` at AtoAxis, and a WakaTime heartbeat export can be imported into the
  dashboard. See [Migrate from WakaTime](https://www.atoaxis.com/docs/migrate-from-wakatime).
- **Your complete history.** The single planned plan keeps your full coding history; there is
  no cheaper tier that hides older data.
- **Nothing extra to install.** The native CLI for your operating system ships inside the
  extension and is checked against a SHA-256 manifest before it runs.
- **Metadata only.** File contents, what you type, and AI prompts and responses are never
  sent. Details are under [Privacy](#privacy).

## Quick start

1. [Join Early Access](https://www.atoaxis.com/join?utm_source=vscode_listing&utm_medium=extension_gallery&utm_campaign=vscode_extension). It is free and asks for no payment
   details; API keys are issued to people on the list.
2. Install the VSIX for your operating system (see [Installation](#installation)).
3. Create an API key in the AtoAxis dashboard (Settings → API key) and run
   `AtoAxis: Set API Key` from the Command Palette.
4. That is all: AI time is read from local logs. For extra line evidence you can add
   optional hooks with `AtoAxis: Set Up AI Tracking`.

## Pricing

Joining Early Access is free. AtoAxis is planned as a paid hosted service: one plan at
$12/month or $99/year, with no free tier at launch. Nothing is charged today. See
[pricing](https://www.atoaxis.com/pricing).

## What it tracks

- Tracks coding time per file, project, branch and language
- Records keystrokes and characters added or deleted
- Emits `debugging` heartbeats for debug sessions and `building` heartbeats for tasks
- Shows today's total coding time in the status bar
- Stores your API key in VS Code secret storage, not in `settings.json`
- Sends the first edit/save/switch marker immediately, then rate-limits the same file to
  120 seconds while new activity continues
- Keeps one global activity timeline so switching files cannot count the same seconds twice
- Shows server-confirmed, offline-queued and local-buffer seconds (including seconds), and
  stops increasing as soon as activity stops

## Requirements

- VS Code 1.90 or newer
- An AtoAxis API key from your account (Early Access members only;
  [join the list](https://www.atoaxis.com/join?utm_source=vscode_listing&utm_medium=extension_gallery&utm_campaign=vscode_extension))

## Installation

The extension is not listed on the VS Code Marketplace or Open VSX yet. Install the VSIX
for your operating system with **Extensions: Install from VSIX…**. Then create an API key
in the AtoAxis dashboard (Settings → API key) and set it from the command palette:

```
> AtoAxis: Set API Key
```
The extension verifies the candidate key before replacing an existing one. If the
server is temporarily offline, it keeps the key pending and queues activity locally.
The status bar shows `AtoAxis: Connect`, `Connecting`, `Verified` or `Offline queued`.

> **Naming:** the product is AtoAxis, but the CLI binary, config directory and setting
> keys still ship under the original `wakaclock` name. Commands below are written
> exactly as you must type them.

## About the bundled CLI

AtoAxis records how long you spend coding in VS Code and breaks it down by project,
programming language, branch and editor. This extension captures editor activity,
buffers it in memory, and delegates heartbeat delivery to the `wakaclock` binary, which sends
it to the hosted AtoAxis API. The VSIX contains the native CLI for
your operating system, so no Rust toolchain, terminal process or manual binary path
is required.

## How it works

- Typing updates an in-memory buffer for the current file
- Saving flushes immediately and marks the heartbeat as a write
- A workspace-scoped filesystem receiver also watches writes made outside VS Code
  (for example Codex Desktop `apply_patch`). It coalesces atomic-save bursts and sends
  an isolated write heartbeat even when no document-change event is raised.
- Switching files flushes the file you left
- A 30-second timer checks buffers, but does not bypass the 120-second heartbeat cadence
- Resuming the same file after a gap starts a new heartbeat window; gaps over 120 seconds
  are never counted, even when the deprecated `idleMinutes` setting is 15
- CLI delivery is serialized and retains activity that arrives while a request is in flight
- The status bar refreshes after each sent heartbeat, about 2.5 minutes later for collected
  AI activity, and when the window regains focus; an idle window does not poll the server
- The status bar renders local activity immediately without
  creating a persisted or visual tail after the final event

## Supported editors

This is the only editor plugin published for AtoAxis. Other editors can still send
data: the AtoAxis heartbeat API is WakaTime-compatible, so any editor with a WakaTime
plugin can point its `api_url` at your AtoAxis server instead.

The same VSIX runs in VS Code-based editors and reports each one by name: Cursor,
Windsurf, Kiro, Qoder, Azure Data Studio, VSCodium, Antigravity and Trae. Install it
with **Extensions: Install from VSIX…**. An editor the extension does not
recognise is reported as VS Code. Older editors without the paste-edit API still track
time; only clipboard attribution is unavailable there.

## AI tracking

Setting an API key is enough. AtoAxis then reads the local logs that AI coding tools
already keep on your computer, and counts AI time from them. The first read covers
sessions that were active in the last 24 hours; edits made earlier in such a session can
be included. Only metadata is sent: times, project, model, file paths and line counts,
never prompts, code or AI responses.

Logs do not show everything. File changes made by a shell command have no line counts
without a hook, and Gemini CLI logs give file edits but no tool run times.

After account verification, VS Code reads activity on startup, on changes to local
agent logs, after coding activity and on return to the window. Codex uses session
logs without an AtoAxis hook. Shell edits without line evidence stay unattributed.

With the matching CLI and `~/.wakaclock/editor-only` marker, automatic recovery
runs in short passes initiated by VS Code. Disable the separate recovery schedule
and Codex AtoAxis plugin when switching. Queued items persist while VS Code is
closed. Reopening resumes pending work, including retries subject to server backoff.
New sessions last active over 24 hours ago may require manual review and recovery
with `wakaclock capture run --date`. Keep the original logs until verified.

Use `AtoAxis: Manage AI Log Sources` to turn a tool off. AtoAxis then stops reading its
logs, for time, line counts and token usage, and does not read that period later. Line
counts start at the end of the log when you turn a tool back on, so edits that had not
been read yet when you turned it off stay uncounted.

### Optional hooks

Hooks add before/after line evidence for file edits, and record activity while VS Code is
closed. They are available for Claude Code, Gemini CLI, Kilo Code and Kimi Code CLI
on macOS and Linux, and need `bash` and `jq`. AtoAxis installs a hook only after you choose
it, and turning off a log source does not remove a hook. Use
`wakaclock broker status --json` or `AtoAxis: Show AI Broker Status` to inspect
pending/retry/dead-letter work.

Kilo Code is installed as a managed TypeScript plugin under
`~/.config/kilo/plugin/` (one top-level entrypoint plus private helper modules);
Kimi Code CLI uses a marker-bounded Beta hook block in `~/.kimi-code/config.toml`
or the legacy `~/.kimi/config.toml`. Both adapters preserve user configuration and
remain marked scaffold until a real tool run and broker row are inspected.

The hooks send only metadata: agent/provider, optional model, file path, line deltas,
timestamp and a stable event id. Claude Code is attributed to Anthropic, Codex to
OpenAI, Gemini CLI to Google, and Kilo/Kimi preserve the provider selected for the
request. The dashboard aggregates AI lines separately from human lines and keystrokes.
Kilo inline autocomplete is not claimed as AI evidence without an explicit acceptance
event.

When an external filesystem write is received without a matching native AI sidecar,
the heartbeat remains `unknown`/`unattributed`; the receiver never guesses that a
formatter, build, human process or AI wrote the file. A matching sidecar fingerprint
and line delta means the native AI heartbeat is authoritative, so the receiver
suppresses its duplicate. Without that proof the external marker remains
`unknown`/`unattributed`.

Run `AtoAxis: Repair AI Integrations` after changing an agent installation or if an
agent reports that its hook path no longer exists. Cursor, Copilot and other IDE-only
providers are shown as unsupported until they expose an event/telemetry adapter; the
extension does not guess their identity from typing speed or code shape.

## Privacy

Heartbeats contain metadata only: file path, project, branch, detected language, line
and character counts, editor and operating system. They never contain the contents of
your files, anything you typed, or AI prompts and responses. Data is sent to the
hosted AtoAxis service at `https://api.atoaxis.com`. It is not sold, shared with
advertisers, or used to train models. See the
[privacy policy](https://www.atoaxis.com/privacy).

## Settings

| Setting                              | Default | Description                                            |
| ------------------------------------ | ------- | ------------------------------------------------------ |
| `wakaclock.cliPath`                  | `""`    | Advanced global development override; bundled CLI is used by default |
| `wakaclock.serverUrl`                | `https://api.atoaxis.com` | Advanced global server-origin override |
| `wakaclock.flushIntervalSeconds`     | `30`    | How often buffered activity is checked                  |
| `wakaclock.heartbeatRateLimitSeconds`| `120`   | Strict heartbeat/activity gap; gaps over 120s add zero |
| `wakaclock.sameFileHeartbeatMinutes` | `2`     | Deprecated alias for the rate limit                     |
| `wakaclock.idleMinutes`              | `15`    | Deprecated; strict activity timing always uses 120 seconds |
| `wakaclock.statusBarEnabled`         | `true`  | Show today's total in the status bar                    |
| `wakaclock.trackDebugSessions`       | `true`  | Emit `debugging` heartbeats                             |
| `wakaclock.trackBuildTasks`          | `true`  | Emit `building` heartbeats                              |
| `wakaclock.debugLogging`             | `false` | Verbose logging in the extension host console           |
| `wakaclock.trackClipboardActions`    | `true`  | Track metadata-only copy/paste counts; clipboard contents are never sent or stored |

## Commands

| Command                          | Description                            |
| -------------------------------- | -------------------------------------- |
| `AtoAxis: Set API Key`         | Store your API key in secret storage   |
| `AtoAxis: Clear API Key`       | Remove the stored key                  |
| `AtoAxis: Configure CLI Path`  | Point the extension at the CLI binary  |
| `AtoAxis: Manage AI Log Sources` | Turn reading an AI tool's local logs on or off |
| `AtoAxis: Set Up AI Tracking`    | Install optional hooks for detected AI CLIs |
| `AtoAxis: Show AI Tracking Status` | Show log reading and hooks for each tool |
| `AtoAxis: Repair AI Integrations` | Re-register managed AI hooks           |
| `AtoAxis: Show Today's Total`  | Display today's tracked time           |
| `AtoAxis: Send Heartbeat Now`  | Flush pending activity immediately     |
| `AtoAxis: Toggle Status Bar`   | Show or hide the status bar item       |

## Limitations

- Sends file activity only — no `app`, `domain` or `url` heartbeats
- Tracks local files only: notebooks, untitled buffers and virtual or remote file
  systems (`vscode-vfs`, Git views) are not recorded
- AI hooks currently cover Claude Code, Gemini CLI, Kilo Code and Kimi Code
  CLI; Cursor/Copilot need provider-specific adapters
- Native binaries are bundled per platform-specific VSIX; unsupported platforms are
  rejected with a clear CLI-unavailable status rather than executing an unverified file

## FAQ

**Do I need an AtoAxis account?** Yes. The extension does nothing until you add an
AtoAxis API key, and keys are currently issued to Early Access members.

**Can I use it in Cursor, Windsurf or VSCodium?** Yes. Install the VSIX with
**Extensions: Install from VSIX…**. Time tracking does not depend on the editor's AI
features. AI written by Cursor's own agent or by GitHub Copilot is not attributed yet;
see [Limitations](#limitations).

**Does it send my code?** No. Heartbeats carry metadata only; see [Privacy](#privacy).

**I already use WakaTime. Do I have to switch everything?** No. Other editors can keep
their WakaTime plugin and change only its `api_url`, and your WakaTime history can be
imported. See [Migrate from WakaTime](https://www.atoaxis.com/docs/migrate-from-wakatime).

## Links

- [Join Early Access](https://www.atoaxis.com/join?utm_source=vscode_listing&utm_medium=extension_gallery&utm_campaign=vscode_extension)
- [Pricing](https://www.atoaxis.com/pricing)
- [Getting started](https://www.atoaxis.com/docs/getting-started)
- [How coding time is calculated](https://www.atoaxis.com/docs/how-coding-time-is-calculated)
- [Migrate from WakaTime](https://www.atoaxis.com/docs/migrate-from-wakatime)
- [AI attribution and coverage](https://www.atoaxis.com/docs/ai-attribution-and-coverage)
- [Privacy](https://www.atoaxis.com/privacy) · [Terms](https://www.atoaxis.com/terms)
- [Contact](https://www.atoaxis.com/contact)
