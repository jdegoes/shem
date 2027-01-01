---
id: 207
title: "Console web: Modes, Timers, Outbox, Graph and Agent tabs (C9, C16, C18, C19)"
state: closed
kind: feature
area: [console-web]
assignee: agent (branch console-web-detail-tabs)
created: 2026-12-27
updated: 2027-01-01
decisions: [784, 915, 916, 1270, 1271, 1272, 1273]
resolution: fixed
closed_by: null
---

## Problem

Modes draws the type's modes and transitions from its definition, the current
one marked, and the actor's path as a list (`v`, for a screen reader). Timers
shows its triggers (a `Timer.Sleep` cannot be cancelled; a Golem `triggerAt`
answers `cancelled: false`). Outbox shows its undelivered wires. Graph shows its
neighbours (C18). Agent shows a harness actor's transcript and tool calls (C19),
and interrupting a running prompt opens the interrupt dialog naming the prompt,
its spend and any running tool call. Mock: `tabModes`, `tabTimers`, `tabOutbox`,
`tabGraph`, `tabAgent`. The map builds C16, C18 and C19 at step 8.

## Expected

- Each tab per G-UI; a tab a provider cannot fill says why (Cluster's timers in
  `inspect` are a gap).
- Built on Effect UI: its Logic, Commands and Queries in the host-free core, its
  view in `effect/ui/html`, served by `shem console --web`.

## Plan

- After #202. Step 2 of the map's "Order to build" for
  Timers and Outbox, step 8 for Modes, Graph and Agent (C16, C18, C19).
- Degraded state (marked on screen): a tab a provider cannot fill says why
  (Cluster's timers until #263).
- Part of #187 (the umbrella). Terminal counterpart: #351.
- Depends on: #202 (actor detail, its header, its trouble and opening on Golem).
- Gains with (works without, and adds what each brings when it lands): #216
  (Cancel, interrupt and restart: a timer's cancel), #240 (a turn journal on
  `shem dev`: the modes path from history), #249 (richer events), #263 (timers
  in `inspect`).
- Use cases it serves (`research/shem-ui-use-cases.md`), run end to end by #269:
  24, 25, 27, 37, 55, 56.
- Map items: C16, C18, C19 (`research/console-functionality.md`).
- Guide sections: "Modes tab (§4.3)"; "Timers, Outbox and Graph tabs (§4.5)";
  "Agent tab (§4.15)"; "4.3 Modes (C16)"; "4.5 Timers, Outbox, Graph (C9, C18)";
  "4.15 Agent tab (C19)" (`research/console-interaction-guide.md`).
- Reference shots (`console/mocks/shots/`): `web-27-modes.png`,
  `web-31-graph.png`, `web-32-graph-static.png`, `web-33-agent-tab.png`,
  `web-299-modes-path-list.png`.
- Mock reference: `console/mocks/web/app.js` over `console/mocks/fixture.js`
  (open `console/mocks/web/index.html` from disk; the mock chip opens its screen
  index); it is the reference for behaviour, not final pixels (decision 784).

## Done when

- **Unit:** `test/unit/actor-tabs.test.ts`: Story tests of each tab: modes and
  transitions from the definition with the path as a list (`v`); a
  `Timer.Sleep` without Cancel; the Outbox's wires; the Graph's neighbours; the
  Agent tab's transcript and the interrupt dialog naming prompt, spend and
  running tool call.
- **Integration:** `test/integration/actor-tabs.test.ts`, against #331's
  throwaway `shem dev` SQLite app with the sample shop (its `support` harness
  actor included): each tab matches `shem inspect` and `shem timers`.
  Degraded: a Cluster form, played by #331's capability stub, says why its
  timers are missing (and under `npm run properties` on a Cluster the test
  starts through `code/shem-cluster`'s harness); a timer's Cancel is disabled
  with its reason. Gains: `describe("timer cancel")` lands with #216,
  `describe("modes path")` with #240, `describe("cluster timers")` with #263.
- **System:** `test/system/web/actor-tabs.walk.ts`: Playwright through every
  tab, the disabled Cancel's reason, and the modes list read through the
  accessibility tree as a screen reader would. Use cases 24, 25, 27, 37, 55
  and 56 are run end to end by #269; parity with #351 by #334.
- The Shem guide (`code/shem/src/shem/README.md`) and the website document it,
  per AGENTS.md.
- All under `npm test` in `code/shem-console`.

## Log

- 2027-01-01: taken on branch `console-web-detail-tabs`. Each part Shem
  does not serve is filed as its own ticket and read through one
  reader: 511 (a type's modes and transitions, `LoadModes`), 512 (the
  static graph, `LoadGraph`) and 513 (a harness's spend, `LoadSpend`).
  Decisions 1270 to 1273.
- 2027-01-01: the sample shop gets no `support` harness actor. The
  Agent tab's integration test and walk play one through #331's
  capability stub (an inspect with a harness's state, a prompt running
  and a tool call held). The lead approved this (decision 1273). So the
  integration test's "each tab matches `shem inspect`" holds for the
  order's Modes, Timers, Outbox and Graph over `shem dev`, and for
  Agent over the stub's inspect.
- 2027-01-01: the modes "from the definition" and the path from history
  are degraded states the tab says on screen (#511 and #240). The unit
  test checks the mode chain inspect shows, lit, and `v` listing it.
- 2027-01-01: fail-first. The three new tests alone, no code, on
  origin/main 289f26425 in a separate worktree, through the runner:
  `node test/run.mjs --changed origin/main`, exit 1, stopped at the
  build tier (exit 2) with 18 type errors, among them:
  - `test/unit/actor-tabs.test.ts(13,8): error TS2307: Cannot find
    module '../../src/core/actor-tabs.ts'`;
  - `test/unit/actor-tabs.test.ts(17,10): error TS2305: Module
    '"../../src/core/dialogs.ts"' has no exported member
    'interruptDialogFor'`;
  - `test/unit/actor-tabs.test.ts(18,21): error TS2724:
    '"../../src/core/keys.ts"' has no exported member named
    'actorTabKeys'`;
  - `test/integration/actor-tabs.test.ts(34,16)` and
    `test/system/web/actor-tabs.walk.ts(23,16): error TS2339: Property
    'tabs207' does not exist`.
- 2027-01-01: `--changed origin/main` on 82fba95bf (PID 92165), exit 1.
  Build, unit (616) and integration (161 passed, 11 skipped, 29 todo)
  passed, and web failed 3 of 128:
  - actor-detail.walk: the focused late timer showed no `t-late`,
    because the fit dropped the TIMER column;
  - actor-tabs.walk, at 1280 and at 760: `x` on Agent opened no dialog
    with the Interrupt title, because the web's dialog frame rebuilt
    the dialog from its write.

  Fixes: the TIMER column no longer drops, and `Dialog.names` carries
  what the Interrupt dialog names into the frame. The two files rerun
  through the runner (PID 70224) gave exit 1, with 4 of 5 passing: at
  1280 with the list open, the Timers table ran outside its card. So
  the Cancel column is now 12 cells wide, and a `Timer.Sleep` reads
  "no Cancel" with its reason as the title.
- 2027-01-01: `--changed origin/main` on the fixed tree (PID 51643),
  exit 0: unit 616, integration 161/11/29, web 123/1/4, tui, and
  parity 29/1.
- 2027-01-01: rebased onto d7f1094df (with 458). The rebase
  conflicted only in README.md, DECISIONS.md and BLOCKS; both sides
  were kept.
- 2027-01-01: `--changed origin/main` on the rebased tree (PID 6842),
  exit 0: unit 616, integration 161/11/29, web 125/1/4, tui, and
  parity 29/1. Then `--properties --changed origin/main` (PID 8496),
  exit 0: unit (full budgets), web timing, Firefox and WebKit (125/1/4
  each, with actor-tabs.walk and actor-detail.walk), tui timing,
  integration (full) 171/1/29 (with the real Cluster server case),
  golem actor detail, and web on Cluster. The website's `npm test`
  gave exit 0.
- 2027-01-01: rebased onto 9747927ef. Main's new commits touch only
  Cloudflare, Cluster and Shem tests and docs, none that 207's tests
  reach, so the runs stand (decision 1051). Closed.
- 2027-01-01: CI, added by the console lead (decision 1203): the first
  green console run after this landing is run 53188815595 on Shem
  84fd0a3 (main c4a0a0436, which has this landing), with all 8 jobs
  green, Intel properties included. It was held while the two red Intel
  Firefox runs (7c2c76a, 938d2ec) were looked into. Those reds came on
  code that this run later passed, so they are intermittent and tracked
  in ticket 549, not caused by this landing.
