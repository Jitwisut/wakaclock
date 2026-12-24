# Frontend Overview

Next.js App Router app at `frontend/app` (**not** `frontend/`). React 19,
TypeScript, Tailwind v4, shadcn/ui.

## Read the nested agent docs first

[../../frontend/app/CLAUDE.md](../../frontend/app/CLAUDE.md) (auto-loaded by
Claude Code in that subtree) and
[../../frontend/app/AGENTS.md](../../frontend/app/AGENTS.md) already cover the
**template layer**: full command list, Prettier settings, Storybook location,
coverage thresholds, path alias, commit conventions. Do not restate them.

This file covers what they do not: the **product layer**, and where they are
stale.

## Product vs template

The package is literally named `shadcn-ui-kit` — it started as a purchased
admin UI kit. Two populations of code:

| Product code (this is the app) | Template code (inherited) |
| --- | --- |
| `app/dashboard/(auth)/wakaclock/**` | `components/ui/**` (~59 shadcn primitives) |
| `app/(account)/**` — login/register | `components/ui/custom/**` |
| `app/(marketing)/**` — public site | `components/theme-customizer/**` |
| `components/wakaclock/**` | most of `.storybook/stories/**` |
| `components/auth/**` | `frontend/app/docs/` scratch |
| `components/presence/**` | |
| `lib/wakaclock/**` | |

**Avoid large edits in `components/ui/`** unless upgrading vendor components.

## Route map

| Route group | Purpose |
| --- | --- |
| `app/(account)/` | `login`, `register`, shared `layout.tsx` + `auth.css` |
| `app/dashboard/(auth)/` | authenticated shell (`layout.tsx`, `error.tsx`) |
| `app/dashboard/(auth)/wakaclock/` | the product dashboard: root `page.tsx` plus `ai/`, `heartbeats/`, `insights/`, `keystrokes/`, `presence/`, `projects/` (+ `[projectId]/`), `settings/`, `time-machine/` |
| `app/(marketing)/` | pricing, docs, integrations, comparison and SEO pages |

Page-local components live in a `components/` folder **beside the page**
(e.g. `wakaclock/settings/components/api-key-panel.tsx`). Cross-page product
components live in `components/wakaclock/`.

## Shared product components

[../../frontend/app/components/wakaclock/](../../frontend/app/components/wakaclock/)

| Component | Use it for |
| --- | --- |
| `require-user.tsx` | gate any page needing a session. Waits for `hydrated` before redirecting, else every load bounces to `/login`. |
| `query-state.tsx` | **the** loading/error/empty wrapper for every panel. Do not hand-roll skeletons. |
| `page-header.tsx`, `range-picker.tsx`, `stat-tile.tsx`, `breakdown-chart.tsx`, `subscription-badge.tsx` | shared panel furniture |
| `hooks/use-wakaclock-range.ts` (outside this dir) | start/end range state persisted in the URL — every range panel uses it |
| `rpg/` | gamification widgets (`xp-bar`, `rank-badge`, `today-quest-card`), backed by `lib/wakaclock/rpg.ts` |

`components/presence/` is a **separate surface** with its own conventions: a
pixel-art theme (`presence-theme.css`, `presence-fonts.ts`) isolated from the
dashboard's shadcn tokens, SSE-driven state instead of TanStack Query, and no
`QueryState`/`useWakaclockRange`. Do not apply the normal panel pattern there,
and do not apply its conventions to a normal dashboard panel.

`components/wakaclock/analytics/` is the shared Analytics Explorer surface. Its
Timeline, Human vs AI, Projects and Heatmap routes all read one URL-backed filter
contract from `use-analytics-filters.ts` and one canonical duration response from
`GET /api/v1/dashboard/explorer`. New analytics views should preserve those URL
filters and derive duration from the canonical activity timeline rather than
summing raw heartbeat `active_seconds` independently.

`/dashboard/wakaclock/time-machine` reuses those URL filters but not
`AnalyticsFrame`: it reads `GET /api/v1/dashboard/replay` alone, so one page load
builds the canonical timeline once. All playback runs in the browser from
`lib/wakaclock/replay.ts`. The sidebar entry needs the `time_machine` capability.
GitHub events load separately from the replay, so their failure never affects it.
The page opens on City, which reads `GET /api/v1/dashboard/city`. `?view=timeline` opens
the replay. `components/wakaclock/analytics/city/city-scene.ts` is plain three.js behind
a small interface, imported only after `chooseTimeQuality` allows 3D; otherwise the module
table stands alone.
Only a project filter can apply to them; any other filter hides them with a note.

`/dashboard/wakaclock/agents` is Agent Universe. `components/wakaclock/agents/universe-scene.ts`
is plain three.js behind a small interface, imported only after `chooseTimeQuality` allows 3D;
otherwise the tables stand alone. Unknown cost or prompts render as "Not reported", never 0.
Live mode polls `/me/agents/live` every 20 seconds (paused in hidden tabs) only on a range that
reaches today, and overlays the result on the existing sky without changing token totals. A
live agent or project that is not on the sky is listed but not drawn; a project goes to the
shared "other" planet only when its id is in that planet's `folded_keys`. While live, the page shows the
`useDeliveryHealth` warning, since queued data arrives late.

### Cinema — default theme preset

`[data-theme-preset='cinema']` in `app/themes.css` is the dashboard default
(`lib/themes.ts` `DEFAULT_THEME`). It **replaced Motion Native** on 2026-11-07 (owner
decision); `resolvePreset()` maps a stored `motion-native` cookie to `cinema`. The other
presets, Retro Pixel 3D included, stay selectable in the theme customizer.

- Art direction "futuristic editorial cinema": cinema-black stage, graphite, warm ivory
  type, the AtoAxis green as the only accent (owner chose green over the prompt's orange),
  atmospheric blue for secondary series. Light mode is ivory paper; `--stage-*` surfaces
  (the Time Core) stay dark in both modes. 4px corners, hairline rules, no resting shadow.
- Type: Space Grotesk (display), Instrument Serif (`.cinema-serif` accents), IBM Plex Mono
  (`.cinema-label` technical labels), IBM Plex Sans Thai (text; Latin and Thai files are
  two `next/font` families). Vendored woff2 in `public/fonts` — builds never fetch fonts.
- All visual values are tokens in the preset block; the skin below restyles shadcn
  primitives by `data-slot`. CSS-module page art keeps `:global([data-theme-preset='cinema'])`
  overrides at the end of each file.
- Shell: `components/layout/dashboard-shell.tsx` is a facade — Cinema renders
  `components/layout/cinema/cinema-shell.tsx` (numbered navigation rail, slate bar with
  scene number and breadcrumb, full-screen index below `lg`), every other preset the
  classic shadcn sidebar + `SiteHeader`. Both sit in `SidebarProvider`, so the rail reuses
  the `sidebar_state` cookie and ⌘B.
- Overview (`page.native.tsx`) is composed as scenes: 01 Time Core stage, 02 The range,
  03 AI & code, 04 The record (`components/wakaclock/cinema-section.tsx`).
- **Time Core** (`components/wakaclock/time-core/`): the selected day from
  `GET /durations` as a 24-hour dial — a ring per project, an arc per grouped session, an
  exploded view, a centre spindle that is split human / both / AI **only** when
  `active_coverage === 'measured'`. `lib/wakaclock/time-core.ts` builds the one model the
  WebGL scene (React Three Fiber, lazy), the SVG fallback (no WebGL) and the accessible
  project list all render. It shares the Sessions panel's query key. Labels are plain DOM
  positioned by `LabelProjector` — drei `<Html>` breaks under React 19 on unmount.
- Motion rules: transform/opacity only; no infinite animation on an idle page, with one
  owner-approved exception: the Time Core scene may idle-rotate while on screen in a
  visible tab (it drops to on-demand rendering otherwise, and is static under reduced
  motion).
- Appearance is Light / Dark / System; the dashboard and account layouts default to System.
- Marketing pages (`app/(marketing)`, `marketing.css`) are a separate art-directed system
  and are explicitly out of scope for the Cinema redesign (owner, 2026-11-07).
- Every dashboard page shares the Cinema language through a few levers, not per-page
  forks: the page opener (`page-header.native.tsx`, scene number from
  `cinema-scene-context.tsx`), the workspace primitives (`workspace.tsx` is Cinema-only:
  ruled metric rows, widgets as ruled sections, inspector with a left rule), the native
  stat tile, and one skin rule that turns a **top-level card inside the Cinema shell's
  main** into an editorial section (top rule, no side frame); nested cards keep a box.
- Auth (`components/auth/cinema-auth-stage.tsx`) shows the Time Core over an
  **illustrative, labelled sample day** — never real data. Guest pages (reset, 404, 500)
  use `components/wakaclock/cinema-guest-frame.tsx`. Both go through `LayoutSwitch`.
- Presence keeps its own pixel-art surface by design (see below).
- WebGL tests: `@react-three/test-renderer` renders `TimeCoreWorld` without a GPU;
  intro animations advance from frame `delta`, not `clock.elapsedTime`, so they are
  testable and an on-demand canvas never skips them.

### Marketing — art direction and the Voyage Log world

The public site (`app/(marketing)`, `app/th`) was redesigned on 2026-11-14 (owner decisions):
a dusk palette (navy `#0B0F19`, warm ivory text, gold `#F2B35E` = human / primary, teal
`#4FC9BD` = AI), Space Grotesk display / Geist / Geist Mono / IBM Plex Sans Thai.
**Copy, headings, ids, links, metadata and JSON-LD are locked**: the redesign is layout,
visuals and motion only. Diff the server HTML of every route before and after any marketing
design change.

- `components/marketing/cosmos.css` is the design layer, imported last by both marketing
  layouts. It re-points the `--mkt-*` tokens and restyles; it adds no copy. Thai text gets no
  letter-spacing or text-transform. CSS-generated text uses the `content: 'x' / ''` form.
- **Signup, loading and measurement** (site review 2026-12-24): every join button uses
  `SIGNUP_PATH` (`lib/seo/site.ts`, now `/join`; `/early-access` redirects to it), so
  switching to `/register` is one constant plus the copy. Nothing covers the hero: the
  opening counter is gone. Desktop loads the 3D scene when idle and opens it only while the
  hero is on screen; phones and touch screens download it only after `PlayButton`
  (`time/play-button.tsx`, `playRequests` in `time-store.ts`). `lib/analytics.ts` counts
  `signup_click`, `signup_success`, `play_start` and `play_complete`, with consent only, and
  must never be imported by the dashboard. WakaTime prices and the date they were checked
  live in `WAKATIME` (`lib/seo/site.ts`). `public/media/dashboard-*.webp` are real screens
  with sample data and are captioned so. `/login` and `/register` read Thai from `?lang=th`
  (`components/auth/auth-copy.ts`).
- **Editor world as a desk diorama** (owner decisions 2026-11-15, branch
  `claude/editor-world`): the mounted homepage scene is `components/marketing/time/editor/`.
  One source file is a miniature model on a desk in evening lamplight: every line is a step
  of the model's base reaching down to the desk (`file-plan.ts`: lines, `lineY`/`lineZ`,
  gentle `STEP_DROP`, `deskY`, `cursorAt` — pure data). Token bars are lit clay
  (`MeshStandardMaterial` with the typing patched in via `onBeforeCompile`, plus a matching
  depth material for shadows) and type themselves in as the cursor passes. Each place is a
  bar-chart "town" (`charts.ts`: gold human, teal AI stacked — demo shapes) on a floating
  island (`island.ts`) held on a brass rod. `desk.tsx` has the desk, the lamp (a shadowed
  spot that follows the camera's view), room light, a 24-hour ring clock and a mini monitor
  at the head of the file (hero props). The "DEMO DAY" readout also shows a client-only
  coded-time counter (`codedMinutes`), never in server HTML. Full tier adds ambient occlusion
  + a gentle tilt-shift (`MiniatureLens` in `scene/time-canvas.tsx`, which then does the
  drawing and the tone mapping). **No neon**: no additive light; effects use `calm`; no
  weather; compass and minimap are one widget (cosmos.css). `TimeStill` draws the same file
  and an island chart as SVG. No text is drawn in the scene.
- **Story game on the editor world** (owner decisions 2026-11-15): two figurines
  (`editor/figures.tsx`: the developer with the gold cursor, the AI robot with the teal one)
  wait by the monitor/clock on the map, hop onto the file when the tour starts, and the
  speaker of each stop's line waves/hops. Approved dialogue lives in `editor/story.ts`
  (en/th, client-only — never in server HTML; do not reword without the owner). Hearts to
  collect (`editor/hearts.tsx`, rules in `editor/play.ts`): two per stretch on the file
  (collected as the cursor passes), one per island (tap). Tapping uses `editor/pick.tsx`: the
  canvas is under the page's layers, so a document click not on content/controls is
  raycast into the scene (`registerPick`). Towers show a demo readout, the monitor types,
  the clock spins. The room's light runs afternoon → night with the tour (`dayLight`);
  scrolling past the last stop ends the day (end card, `StoryOverlay`); "start again" resets
  hearts and typing. The spyglass iris is hidden in the editor world (cosmos.css).
  `world-mode.tsx` imports only three-free modules (`play`, `story`, `story-overlay`).
- The **Voyage Log** sea scene described next is kept on `claude/cinematic-marketing` and in
  `time/voyage/`, but is no longer mounted (ship, ocean, islands, sea life, route).
- 3D lives on the homepage only: the **Voyage Log** (`components/marketing/time/voyage/`).
  A procedural pirate ship (`hull.ts`, `rig-plan.ts`, `sails.ts`, `ship.tsx`) floats on a
  Gerstner ocean whose wave table is shared by GLSL and JS (`waves.ts`, buoyancy). The sea
  moves by an accumulated offset (`voyage.sea`), not a constant speed. Demo heartbeats drop
  as chip-log markers in the wake (`chip-log.ts`); there is one rail lantern per supported
  editor; the helm and the clock tower show today's demo ring. All data is the seeded demo,
  always labelled.
- **World mode** (`world-mode.tsx`, `world-places.ts`): when 3D runs, the homepage becomes
  an archipelago. Each place opens existing sections in a reading panel, and the far islands
  link to subpages. It only tags and hides server-rendered sections; it never moves or adds
  page copy. Hotspot labels are read from the page's headings and `NAV_LINKS`. In world mode
  the scroll hook stops driving the story and Lenis stays off. Without WebGL or with reduced
  motion it never mounts, and the page scrolls top to bottom with `TimeStill` as the visual.
- **Scroll tour** (owner decisions 2026-11-14): the page stays locked; wheel, touch and keys
  move `timeMotion.tourTarget` along `TOUR` (the map, then every place with sections, in
  page order) and the rig glides `timeMotion.tour` after it. When the input rests the tour
  locks onto the stop the gesture committed to and that place's **title card** comes up (its
  own heading plus a button); the visitor clicks to open the reading panel, which swings open
  in 3D. Input over an open panel always belongs to the panel — it never sails away; the
  voyage continues from the scene, the compass, the keys or the close button. Lenis must be
  off in world mode (`smooth-scroll.tsx` stands down when `data-world` turns on) or the
  panel cannot scroll. Each place's camera angle (`swing`, `stand`) is chosen so no
  neighbouring island blocks it: a test enforces the clearance. Islands are drawn
  `ISLAND_SCALE` larger than their plan size.
- **Instruments** (`hotspot-projector.tsx` writes them every frame): the compass (progress,
  a needle to the next place, a button per stop), the spyglass iris that closes on the place
  ahead, and the tether from a landmark to its card or panel. Markers are hidden on the map
  view and at the screen edge; while sailing each place in view wears its heading.
- **The ship sails the tour** (`sailTour` in `director.tsx`, `Fleet` in `weather.tsx`): her
  berth follows the tour along a course through each stop's `mooring`, kept off the islands.
  Anything that rides with her must use `modelMatrix`, and buoyancy samples the sea at her
  berth. **Weather** is per place (`weather` in `world-places.ts`: mist, rain, aurora,
  meteors), blended along the tour.
- **Company on the voyage** (`sea-life.tsx`): the sailed route drawn on the sea
  (`voyage.reached`), dolphins at the bow while under way, a whale far off, gulls over the
  island ahead. A place's effect plays quietly on arrival (`WELCOME_LEVEL`) and in full once
  its panel is opened; opened places fly a flag (`timeMotion.visited`) and are ticked on the
  compass. The **sea chart** (`timeMotion.chart`, the button by the compass) lifts the
  camera over the whole archipelago with every place named; any scroll or jump leaves it.
- Effects and weather that hide themselves must stay in the scene until `voyage.shown`, so
  their shaders compile with the rest instead of in the frame they first appear.
- **Opening effects** (`place-fx.tsx`, `placeFx`/`fxBurst` in `state.ts`): opening a place
  plays that place's own effect (pulse rings, whirling clock hand, twin light columns, sky
  lanterns, sparks, pages, flares, coins, fireflies). Only the open place draws anything.
- **Staged mount** (`time-canvas.tsx`): the scene mounts a part at a time, compiles shaders
  with `compileAsync` and draws nothing until then, so the page never freezes while the
  scene appears. Do not go back to mounting it all in one frame.
- The Code Universe scene (`time/scene/core.tsx`, `galaxy.tsx`, `tunnel.tsx`, `atmosphere.tsx`)
  is committed but no longer mounted.

### Layouts are per theme — Cinema only

Owner rule (2026-11-04): a theme redesign must not change the other presets. The rebuilt
page compositions render **only** for `cinema`; every other preset (Retro Pixel 3D
included) keeps the layout it had before the theme redesigns.

- Each redesigned module is split: `<name>.native.tsx` (Cinema layout — the suffix
  predates the rename), `<name>.classic.tsx` (the original layout) and a facade at
  `<name>.tsx` that renders one through `components/wakaclock/layout-switch.tsx` (reads
  `useActivePreset()`). Changed CSS modules have a `<name>.classic.module.css` twin. Import
  the facade path from other code so test mocks keep applying; only `analytics-filter-bar`
  is imported per variant because its props differ.
- To change a page for Cinema, edit the `.native` file; for the other presets, the
  `.classic` file. Do not restyle a shared component in a way every preset sees unless the
  owner asks for that.
- Tests run twice (Vitest projects `cinema` and `classic`; `test/setup-classic.ts` forces
  the classic layout). `*.native.test.tsx` / `*.classic.test.tsx` hold checks that apply
  to one layout only.

### Settings shell and 3D tilt — Teams page

`components/wakaclock/settings-shell.tsx` is a settings-style split view (section list
beside a content pane; a push-style stack below `md`). `components/wakaclock/tilt-3d.tsx`
leans a surface toward the mouse on springs (mouse only; flat for touch, focus inside
and reduced motion). `/dashboard/wakaclock/teams` is the only user so far.

- Owner direction (2026-11-03): match the active theme preset — no decorative icons,
  no gradients. Build these surfaces from theme tokens and shadcn primitives (`Card`,
  `Input`, `NativeSelect`, `DropdownMenu`) so presets such as `retro-pixel` style them.
- A macOS-style "glass" theme layer existed briefly (commit `f63f4ec`) and was removed at
  the owner's request; the owner may still want it later as an optional theme preset.
- The Teams page keeps `?org=&section=` in the URL via the native History API, so
  navigation stays client-side and browser back works.

## State management — Existing Convention

- **Server state:** TanStack Query. See [data-layer.md](data-layer.md).
- **Session state:** React Context + `useReducer` in
  [../../frontend/app/lib/wakaclock/user-store.tsx](../../frontend/app/lib/wakaclock/user-store.tsx).
- **Forms:** react-hook-form + zod.

### Zustand is forbidden

[../../frontend/app/eslint.config.mjs](../../frontend/app/eslint.config.mjs)
sets `no-restricted-imports` to **error** on `zustand`:
*"Zustand is forbidden in this repo; use React Context + useReducer instead."*

The dependency was removed on 2026-12-22. Never add a zustand store.

## Where the existing docs are stale

Flag these rather than trusting them:

1. Zustand — forbidden by lint and no longer installed (above).
2. Env vars — the docs list `DATABASE_URL`, `AUTH_SECRET`, `ARCJET_KEY`; the
   variable the product actually needs is `NEXT_PUBLIC_WAKACLOCK_API_URL`.
   See [../environment.md](../environment.md).
3. `proxy.ts` redirect behaviour and the "8 theme presets" description predate
   the wakaclock dashboard — verify against
   [../../frontend/app/proxy.ts](../../frontend/app/proxy.ts) before relying on it.
4. Package manager is ambiguous — [../commands.md](../commands.md).

## In-flight work

The auth surface is mid-refactor in the working tree: `app/(account)/`,
`components/auth/` and `test/auth-screen.test.tsx` are untracked, while
`components/wakaclock/auth-panel.tsx` and the `login/v1|v2`, `register/v1|v2`
pages are deleted. Read the working tree, not the last commit, and expect
churn here.

## Styling

Tailwind v4 + CSS custom properties in `app/themes.css` / `app/globals.css`.
`app/(account)/auth.css` is route-group scoped. Use `cn()` from `@/lib/utils`.
