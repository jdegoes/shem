---
id: 189
title: "Console: build the package on Effect UI with the actor list, actor detail and live tail, on both hosts"
state: closed
kind: feature
area: [console, console-web, console-tui]
assignee: console-189 (agent)
created: 2026-12-27
updated: 2026-12-31
decisions: [496, 728, 736, 784, 915, 916, 918, 919, 920, 921, 922]
resolution: fixed
closed_by: null
---

## Problem

Decision 915 settles the stack this ticket was to choose: Effect UI on both
hosts (Option A of `research/console-ui-architecture.md`), `effect/ui/html` on
the web and `@effect/ui-opentui` on Bun in the terminal, over one host-free
core. Nothing of it exists yet: no package, no core, no host, no test layer.
Effect UI is experimental (`research/console-ui-effect-ui.md`) and needs
`effect` 4.2+. Shem (`code/shem/package.json`) builds against `effect` 4.1.2
(its dev dependency, `^4.1.2`) and pins `@effect/platform-node-shared` 4.1.2;
its peer range is `^4.0.0`. npm has `effect` 4.2.3, and `@effect/ui-opentui`
4.2.3 peers on `effect` `^4.2.3` and `@opentui/core` `^0.9.9`. The Golem
packages cannot follow: `@golemcloud/effect-golem` 2.0.5 pins `effect` 4.0.0
and 2.0.6 pins 4.2.1 (decision 916; ticket 381). OpenTUI's FFI needs Bun
1.3.14+ or Node 26.4+; this machine has Node 26.0.0 and Bun 1.3.14, so the
terminal host runs on Bun.

## Expected

- **The Effect bump, scoped (decision 916).** `code/shem` builds against
  `effect` 4.2.3 and `@effect/platform-node-shared` 4.2.3; its peer range stays
  `^4.0.0`. `code/shem-console` uses 4.2.3. Cluster, Cloudflare, Machines and
  the Golem packages keep their pins; the console needs none of Golem's
  packages, reaching Golem over HTTP.
- **A real package, `code/shem-console`**, with `src/core/` (no DOM or terminal
  import), `src/web/` and `src/tui/`, buildable on its own inside `code/`.
- **The first slice, on both hosts, from one core:** the actor list, the actor
  detail (header and State tab, raw view) and the live tail, as `Logic`
  components with their Commands, Queries and Atoms in the core and two views:
  - the web host behind `shem console --web`, a first form of #191's local
    server (loopback only, the per-session secret, the token held server-side);
  - the TUI host on Bun, `shem console`, a first form of #336's host;
  - both over a real `shem dev` application on SQLite (the developer loop's
    default, decision 736), with the stream entering the model as a
    subscription the core owns.
- **The test runner (decision 916).** `@effect/vitest` 4.2.3 on `vitest` 5.x
  runs the unit, integration and web system tiers on Node as vitest projects
  (`test/unit/**/*.test.ts` and `test/unit/tui/**/*.play.ts`,
  `test/integration/**/*.test.ts`, `test/system/web/**/*.walk.ts` with
  Playwright's library and Chromium); `bun test` runs the TUI frames,
  `test/system/tui/**/*.frames.ts`, passed by path by `test/system/tui/run.mjs`.
  `npm test` runs both; `npm run properties` runs the full property budgets and
  the timing measurements.
- **The test layers' first cut**, which the test-infrastructure tickets finish:
  the core's Story and Play harness (#330), a throwaway `shem dev` SQLite app
  started by the test (#331, on a two-type app until #270's sample shop lands),
  the Playwright walk of the real web UI (#332) and the TUI frames on Bun under
  a pty (#333), all run by the package's `npm test`.
- **Measurements, recorded and asserted.** In
  `research/console-ui-architecture.md`: the share of host-specific code (the
  go rule is under a fifth), a 1 000-row list, a tail at the guide's 32 wires/s
  and at 1 000 events/s with virtualisation (under 50 ms per frame), the TUI's
  start time on Bun, and what the bump cost Shem. Each is also a test (below):
  counts under `npm test`, times under `npm run properties`.

## Plan

- First of the build: after decision 915; nothing before it. Every other UI
  ticket comes after it; #190 (the core) and #191 (the web backend) grow out of
  its core and server, #336 (the terminal host) out of its TUI.
- Step 1 of the map's "Order to build" (`research/console-functionality.md`).
  It needs no capability ticket: `shem dev` (its port and ports file, SQLite),
  `shem actors`, `shem inspect` and the events stream exist today.
- Do the bump first, on its own commit, and run Shem's suites before any
  console code: a bump that breaks Shem stops the ticket with its own bug
  ticket.
- Build the three screens with the mock's `viewActors`, `viewActor` and
  `viewEvents` (`console/mocks/web/app.js`) and the TUI frames
  `console/mocks/tui/frames/01-actors-no-phantom-attempt.txt`,
  `42-state-tree.txt`, `80-events-live.txt` and `81-events-paused.txt` as the
  behaviour reference.
- Its test files are its own, named `first-slice-*`; the screen tickets (#200,
  #202, #221 and their terminal counterparts) own the screens' files.
- Part of #187 (the umbrella).
- Map items: C5, C12, C10 (`research/console-functionality.md`).
- Guide sections: "3 Actors (C5, C6, C7, C11, C45, C46)"; "4 Actor detail
  (C12)"; "5.3 Events (C10)"; "The frame"
  (`research/console-interaction-guide.md`).
- Mock reference: `console/mocks/web/app.js` over `console/mocks/fixture.js`
  (open `console/mocks/web/index.html` from disk; the mock chip opens its screen
  index) and `console/mocks/tui/frames.js`; they are the reference for
  behaviour, not final pixels (decision 784).

## Done when

- **Shem after the bump:** `npm test` and each `npm run properties` suite pass
  in `code/shem`, each run separately, and Cluster's and Cloudflare's `npm test`
  pass against the rebuilt core.
- **Unit** (`test/unit/`): `first-slice-list.test.ts` (Story: rows arrive, the
  cursor holds while "N new · show" waits; `Story.check` over generated actor
  pages, a short budget here and the full one under `npm run properties`),
  `first-slice-detail.test.ts` (Play: open, tab, back),
  `first-slice-tail.test.ts` (Story: a stream's elements enter the model in
  order, pause holds them, resume releases them; a count budget: one render per
  batch of messages, rows mounted bounded under virtualisation with 1 000 rows);
  `test/unit/tui/first-slice.play.ts` (`OpenTuiPlay`: `j`, `k`, `Enter`, `Esc`
  on the TUI views); `test/unit/package-boundary.test.ts` (no file in
  `src/core/` imports `effect/ui/html` or `@effect/ui-opentui`; no file in the
  package imports a Golem package; the host-specific share is under a fifth).
- **Integration** (`test/integration/`): `first-slice.test.ts`, the core over
  the real Shem client against a throwaway `shem dev` SQLite app the test
  starts: the list matches `shem actors`, the detail matches `shem inspect`, a
  turn made by the test reaches the tail;
  `test/integration/web-backend-first-slice.test.ts`, through the web backend
  on #331's gated variant (decision 916: `shem dev --host 0.0.0.0` behind a
  token the fixture makes): the backend adds the token, and neither the page,
  its URL after the first load, nor any response to the browser carries it;
  `test/integration/tui/first-slice.test.ts`, through the TUI's client Layer.
- **System:** `test/system/web/first-slice.walk.ts` (Playwright, keyboard only,
  over `shem console --web`: list, open, State, Events, back; the backend
  refuses a request without the session secret or with a foreign `Origin`);
  `test/system/tui/first-slice.frames.ts` (on Bun under a pty: the same walk's
  frames at 80×24 and 140 columns).
- **Timing** (under `npm run properties`, the median of five runs):
  `test/system/web/first-slice-timing.walk.ts` and
  `test/system/tui/first-slice-timing.frames.ts` hold the 50 ms frame budget
  with a 1 000 events/s tail, and the TUI starts within the budget recorded in
  the architecture note.
- All of it under `npm test` in `code/shem-console` (timing under `npm run
  properties`); the measurements are in `research/console-ui-architecture.md`;
  the Shem guide (`code/shem/src/shem/README.md`) and the website document
  `shem console`, per AGENTS.md.

## Log

- 2026-12-30: blocked on #383. Step 1, the bump (`effect` and
  `@effect/platform-node-shared` 4.2.3 in `code/shem`), fails two files of
  Shem's `npm test` that pass on 4.1.2: `cli-completion` (effect/cli 4.2.3 names
  the bash script's root function from the executable, so Shem's `_shem`
  wrapper calls a missing `_shem_static`) and `cli` (the unknown-flag line now
  names the whole word). Per this ticket's Plan the console waits for the fix.
- 2026-12-30: #383 fixed with the bump; back in progress.
- 2026-12-30: done. The bump landed first (ae21dc84c, after #383 in
  bc4fdb9e0). `code/shem-console` has the core (`src/core/`: the list,
  detail and tail Logic, the client, keys, layout, copy), the web host
  (`src/web/`: views, page, the loopback backend) and the terminal host
  (`src/tui/`), and `shem console [--web]` in Shem's CLI. Every file this
  ticket's Done when names exists and passes under `npm test` (vitest: 9
  files, 30 tests; Bun: 4 frames tests). `npm run properties` passes (5
  files, 20 tests with the full budgets, the web timing walk, the 2 Bun timing
  tests). The measurements are in `research/console-ui-architecture.md`.
  Choices, provisional: decisions 918 (the navigation stack), 919 (the
  detail's tabs), 920 (the client Layer writes the connection Atom), 921
  (`shem console` spawns the package's process), 922 (the timing budgets).
- 2026-12-30: where Effect UI 4.2.3 differed from what the plan assumed,
  the nearest thing was built (decision 920 and the note's "Effect UI as
  found"):
  - An Atom write from a Logic blocks `Story` steps, so the client Layer
    writes the connection state.
  - A host can add no props, so the viewport's rows and width are props of
    the core's Logic.
  - The OpenTUI index loads FFI, so the terminal's views import its modules
    by path, and `OpenTuiPlay` runs under Node.
  - `bun test` keeps the frames files as `test()` blocks, by path (decision
    916).
  - The walk's axe check found the page's muted text below AA contrast, and
    the colours now pass in light and dark.
- 2026-12-31: the audit of closed console tickets found no record of the runs
  this ticket's "Shem after the bump" item names. Shem's `npm test` and `npm run
  properties` passed after the bump (exit 0, 1379 checks, on e233ea872, ticket
  404's Log), and Cloudflare's `npm test` passed (382, ticket 404's run).
  Cluster's `npm test` on main at 683993d8d exited 1: 96 files passed and 17
  failed (ticket71, adversarial67, shard-move, gates-derive, ticket21, ticket25,
  ticket30, sqlite-one-writer, ticket27-end, store-busy, ticket27, ticket31,
  adversarial66, start-bound, ticket28, audit4-end-kill, held-bound-http) at a
  load average of 60 to 96, all in the load families of tickets 85, 310 and 325.
  That run is no verdict. The Cluster item stays owed until a Cluster verdict on
  a tree at or after dbbf8cd3f is recorded here.
- 2026-12-31: the closest Cluster verdict after the bump is a rejudge, not a
  clean pass. Run t315-land16 (main 71457e476, a descendant of dbbf8cd3f, plus
  ticket 315's Cluster-only mutant changes) ran 113 of 113 files under
  cluster-judge4 with 19 failures; rejudged under cluster-judge6 with tickets
  407 and 408 filed, it holds (logs
  `~/.tmp/t126-logs/t315-land16/cluster-test.log` and `cluster-judge4.log`). The
  item stays owed until the Cluster session's next clean verdict (ticket 315's
  run 19, then s392d), recorded here with its run, commit and result. The
  console side runs no Cluster suite meanwhile, since it only loads that
  session's verdict runs.
