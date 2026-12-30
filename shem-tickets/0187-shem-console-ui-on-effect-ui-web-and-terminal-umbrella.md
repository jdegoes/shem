---
id: 187
title: "Shem Console UI on Effect UI, web and terminal: build it from the mocks (umbrella)"
state: open
kind: feature
area: [console, console-web, console-tui]
assignee: unassigned
created: 2026-12-27
updated: 2026-12-30
decisions: [728, 739, 746, 749, 750, 770, 784, 785, 793, 822, 915, 916]
resolution: null
closed_by: null
---

## Problem

Shem Console exists only as mocks: a clickable static web mock
(`console/mocks/web/`), a TUI mock (`console/mocks/tui/`) and the shared fixture
both draw (`console/mocks/fixture.js`), specified by the Shem UI Canon:
`research/console-interaction-guide.md` (G-UI below),
`research/console-functionality.md` (the map: C-numbers for console features,
S-numbers for the Shem capabilities they need) and
`research/shem-ui-use-cases.md` (75 use cases). Decisions 784 and 793 kept the
work at mocks only and say the real console's UI and UX must be better than the
mocks. Decision 915 lifts the hold: John asked for the real console on Effect
UI, on the web (`effect/ui/html`, served by `shem console --web`) and in the
terminal (`@effect/ui-opentui` on Bun), over one host-free core of Logic
components, Commands, Queries and Atoms. These tickets plan both hosts. Paths
outside `code/` are in the working repository (effect-ts-miami), as `decisions`
are; the publishing ticket makes them reachable from jdegoes/shem.

**Scope.** The core both hosts share, the web host and its backend, the
terminal host (`@effect/ui-opentui` on Bun, the drill-down stack, palette
colours, 80×24; area `console-tui`), the Shem capabilities they need, the
console's commands and the test layers. The terminal's tickets share the core
tickets rather than duplicating them; use cases 50, 57 and 68, which need the
terminal, belong to its acceptance ticket (#380).

**Tests.** Every UI ticket's Done when names automated tests, by file, at three
tiers (decision 915), all run by `npm test` in `code/shem-console`, on
`@effect/vitest` under Node and on `bun test` where OpenTUI's FFI needs Bun
(decision 916):

- **unit** (`test/unit/`, `test/unit/tui/`): Effect UI Story and Play tests and
  `Story.check` on the core's Logic, `OpenTuiPlay` on the terminal's views, and
  pure functions (#330);
- **integration** (`test/integration/`, `test/integration/tui/`): the real Shem
  client, through the core (and the web backend), against a throwaway `shem
  dev` SQLite app the test starts, seeded with the sample shop and its incident
  (#331, #270);
- **system**: a Playwright walk of the real `shem console --web`
  (`test/system/web/`, #332), a frame or Play test of the real TUI on Bun
  (`test/system/tui/`, #333), cross-host parity (#334) and the use cases end
  to end (#269, #380). CI runs them (#335).

The Shem-side tickets (#240 to #265) name their own unit, integration and
property tests in Shem's packages.

**Can the implementation lift the mock's components?** Partly, and less than its
file layout suggests.

- **Liftable as a first version:** `kit/kit.css`'s tokens and fonts (three
  status colours, sage, rose and gold, plus clay for the accent and live; the
  fonts' licence files ship with them).
- **Reference, not a first version:** `web/app.css`. Its first part (layout,
  tables, dialogs, the agent panel, the light theme) shows the structure, but
  from its round 4 section on (about line 758) it is a stack of per-round
  patches tuned to particular shots and fixture strings, with mock-only rules
  (`.mockrow`, `.mockchip`, `.mockpanel`, "clears the mock chip"), glyphs from
  system fonts through `local()`, and `app.js`'s class names throughout.
- **Liftable as a shape, not a body:** the fixture's models. The parameterised
  `dialogs` table (`fixture.js` 6490 to 6881, with the refusals and session-job
  dialogs at 7054 to 7062, decision 749) is the closest to reusable, though it
  carries story defaults. The job chip, `causeCtx`, `copy`, `cli`, `F.hint` and
  `F.conn` give the contract between core and hosts (decisions 746, 750, 770),
  but their bodies name story connections, actors and digests (`F.jobChip`
  branches on `golem`, `local`, `staging` and `cluster`; `cli` is literal story
  commands; `copy` sentences name `pay`). They are rewritten as core functions
  over live data.
- **Reference only:** `web/app.js`'s renderers (`chip`, `kbd`, `wbtn`, `dlg`,
  `typedConfirm`, `sparkline`, `crumbs`, `topbar`, `sidebar`, `statusbar`,
  `palette`, `toastHtml`, a `view*` per screen, a `tab*` per actor tab, a
  `dialog*` per dialog) and its controller logic (`dialogFor` decides which
  dialog and variant opens). They are one 4 000-line file that re-renders
  through `innerHTML` with a hand-written `esc()` that does not escape `'`: a
  guide to behaviour and markup, not to rendering, focus, safety or performance.
  Controller logic becomes core commands.

**Mock-only, never shipped:** the fixture's data, scenes, seeded generator,
`F.after`, `F.variants` and scene clocks; the mock chip and screen index; the
simulated store (the session's write log in the URL's `done` and in
`sessionStorage`: `OP_KINDS`, `doneHas`, `modelOf`, `heldNow`, decision 739);
the canned agent (`askAgent`, `ANSWER_MODE`, `matchQuestion`, `F.answers`);
`frameClock`; the provider simulations (`invokeOutcome`, `golemOutcome`,
`retryNow`, `storeTurn`); and the "prod data" tag on staging. The mock's checks
split: those that hold the canon to itself (`guide.mjs`, `usecases.mjs`,
`decisions.mjs`) stay with the canon; those that test behaviour (`walk.mjs`,
`parity.mjs`, `commands.mjs`, `lint-literals.mjs`) get real counterparts, and
`invariants.mjs`'s laws move to the sample application's seeding and the
acceptance tests.

**Provisional ground.** Many of the console decisions these tickets rest on
(739, 746, 747, 749, 750, 770, 818 and 822 among them)
are provisional, for John to confirm; a ticket built on one rechecks it first.
Decision 915 lifted the mocks-only hold of decisions 784 and 793, so the
tickets can start, #189 first.

## Expected

- `shem console --web` and `shem console` (the terminal, on Bun) implement every
  screen, dialog, flow and state in G-UI and every C-number the map shows on
  each host, on every provider, within the limits the map names, on Effect UI
  from one core.
- The shots are the behavioural reference, not the final pixels: the design
  ticket makes the UI better than the mocks first (decisions 784, 793).

## Plan

- Follow the map's "Order to build": #189 (the package, the Effect bump and the
  first slice on both hosts) and the test layers (#330 to #335); read-only
  screens over today's
  routes, each degrading where a capability is missing and gaining it when its
  ticket lands ("Gains with"); the developer's loop on `shem dev` (S1 there
  first); the read-only agent; the Shem capabilities as John decides their
  semantics; diagnosis; writes; then proposals and the pictures (C16, C18, C19,
  C13's charts).
- Children: #188 Console web: a design pass that makes the UI better than the
  mocks; #189 Console: build the package on Effect UI with the actor list, actor
  detail and live tail, on both hosts; #190 Console core: domain Schemas, the
  Shem client, commands, queries and the copy catalogue; #191 Console web
  backend: `shem console --web`, the local server the browser talks to; #192
  Console web: threat model and security of the backend, the browser and the
  agent; #193 Console web: render untrusted data safely, and the State renderer
  sandbox (C13); #194 Console web: component library and themes; #195 Console
  web: the frame (top bar, sidebar, panes, status bar, routing, narrow widths);
  #196 Console web: toasts, undo and notifications; #197 Console web: Connect,
  connections, the capability map and the project file (C1 to C3); #198 Console
  web: Overview (C4); #199 Console core: the query language (C6); #200 Console
  web: the Actors list, saved views and the cost notice (C5, C7, C11); #201
  Console web: aggregates and defects by cause (C45, C46); #202 Console web:
  actor detail, its header, its trouble and opening on Golem (C12); #203 Console
  web: the State tab, the scrubber and diffs (C13, C15); #204 Console web:
  charts over turns in State (C13's charts); #205 Console web: History, turn
  detail, links to a turn, export and import (C14, C43); #206 Console web: the
  Invocations tab, sequence and waterfall (C8, C17); #207 Console web: Modes,
  Timers, Outbox, Graph and Agent tabs (C9, C16, C18, C19); #208 Console web:
  the dialog frame, confirmation, refusals, stale guard and copy as command
  (C37); #209 Console web: the Retry dialog (C24); #210 Console web: the Rewind
  dialog (C25); #211 Console web: the Fork dialog and fork band (C30); #212
  Console web: the Edit state dialog and bulk patch (C26); #213 Console web: the
  Repair dialog (C27); #214 Console web: What-if and the reach (C28); #215
  Console web: the Invoke dialog and New actor (C23); #216 Console web: Cancel,
  interrupt and restart (C31); #217 Console web: Hold and Resume, one actor and
  bulk (C32); #218 Console web: Export, one actor and bulk; #219 Console web:
  the Calls screen and resend (C8); #220 Console web: the Timers screen (C9);
  #221 Console web: Events, the live tail (C10); #222 Console web: the bulk
  dialog and creating a job (C29); #223 Console web: the Jobs list and the job
  page (C29, C42); #224 Console web: Audit (C36); #225 Console web: Deploys and
  rollback (C20); #226 Console web: Checks (C21); #227 Console: check export and
  alert routing (C44); #228 Console web: the read-only agent panel (C33); #229
  Console web: Explain (C22); #230 Console web: agent proposals reviewed in the
  operation's dialog (C33); #231 Console: agent guardrails, redaction and
  consent (C34); #232 Console web: the palette and the keys overlay (C38, C39);
  #233 Console web: Settings and permissions (C35, C3); #234 Console web:
  Runners (C47); #235 Console web: loading, live, stale, writes-off,
  unsupported, error and empty states (C40); #236 Console web: accessibility
  (C41); #237 Console web: performance budgets; #238 Console web: browser
  support, locale, time zones, telemetry and error reporting; #239 Console:
  versioning between console, backend, job service and Shem; #240 Shem: a turn
  journal on `shem dev` (S1, first step); #241 Shem: the turn journal on every
  provider, its format settled (S1); #242 Shem: an operator turn that sets state
  (S2); #243 Shem: repair an actor whose snapshot does not decode (S2r); #244
  Shem: rewind an actor to turn N (S3); #245 Shem: retry a defect attempt,
  submitted, under the attempt's key (S4); #246 Shem: fork an actor from turn N
  (S5); #247 Shem: interrupt an invocation from outside (S6); #248 Shem: serve
  an implementation's state Schema (S7); #249 Shem: richer events (S8); #250
  Shem: actor status, with the code revision (S9); #251 Shem: server-side
  queries over actors and calls (S10); #252 Shem: roles on verifiers, and an
  audit record of every write (S11); #253 Shem: a route listing what a provider
  serves (S12); #254 Shem: hold and resume an actor (S13); #255 Shem: remove an
  actor (S14); #256 Shem: MCP tools for history, cancel, timers cancel and
  rollback (S15); #257 Shem: should a retry of a keyless attempt keep its
  requests by key? (S16); #258 Shem: serve each actor's code revision (S17);
  #259 Shem: list the runners serving an application, with their leases (for
  C47); #260 Shem: a Schema annotation for derived values (for Edit and bulk
  patch); #261 Golem: read an agent's revision and queued update without an
  inspect; #262 Cluster: serve `events` (the console's live tail); #263 Cluster:
  timers in `inspect`; #264 Cloudflare: a live tail without `--wrangler`; #265
  Golem: a live tail across actors; #266 Console: the job service, `shem console
  serve` (C42); #267 Console: the `shem console` commands and their MCP tools;
  #268 Console: the test suite, porting the mock's behaviour checks; #269
  Console: acceptance, the use cases end to end on the web; #270 Console: the
  sample shop application and its incident, for tests and docs; #271 Console:
  documentation in the Shem guide and on the website; #272 Console: make the
  canon reachable from jdegoes/shem; #273 Console: packaging, the Effect
  version, and release; #274 Console: the operator's identity in audit, jobs and
  answers; #275 Console core: live data, refresh after writes, and polling
  budgets (C40, C11); #276 Console core: session state, its storage and two
  tabs; #277 Console core: the checks engine (C21).
- Test layers: #330 Console tests: the core's unit harness (Story, Play,
  `Story.check`); #331 Console tests: the integration fixture, a throwaway `shem
  dev` SQLite app with the sample shop and its incident; #332 Console web tests:
  system walks of the real UI with Playwright; #333 Console TUI tests: frames
  and Play of the real TUI on Bun; #334 Console tests: cross-host parity on the
  real UI; #335 Console tests: CI through `npm test` and `npm run properties`.
- The terminal host (area `console-tui`): #336 the host on Bun, `shem console`
  and its Shem client; #337 render untrusted data safely in the terminal; #338
  the component set and palette-index themes; #339 the frame; #340 keys, focus
  and Esc; #341 the terminal's limits (80×24, narrow widths, 16 colours,
  `NO_COLOR`, glyphs, C41); #342 command-line messages, toasts, undo and
  notifications; #343 Connect (C1 to C3); #344 Overview (C4); #345 the Actors
  list, the query bar, saved views and the cost notice (C5, C6, C7, C11); #346
  aggregates and defects by cause (C45, C46); #347 actor detail (C12); #348 the
  State tab, the scrubber and diffs (C13, C15); #349 History, turn
  detail, links, export and import (C14, C43); #350 the Invocations tab,
  sequence and waterfall (C8, C17); #351 Modes, Timers, Outbox, Graph and Agent
  tabs (C9, C16, C18, C19); #352 the dialog frame (C37); #353 Retry (C24); #354
  Rewind and undo (C25); #355 Fork (C30); #356 Edit state and bulk patch (C26);
  #357 Repair (C27); #358 What-if and the reach (C28); #359 Invoke and New actor
  (C23); #360 Cancel, interrupt and restart (C31); #361 Hold and Resume (C32);
  #362 Export; #363 Calls and resend (C8); #364 Timers (C9); #365 Events, the
  live tail (C10); #366 the bulk dialog and creating a job (C29); #367 Jobs
  (C29, C42); #368 Audit (C36); #369 Deploys and rollback (C20); #370 Checks
  (C21, C44); #371 the agent pane (C33, C34); #372 Explain (C22); #373 agent
  proposals (C33); #374 the palette and the keys overlay (C38, C39); #375
  Settings and permissions (C35, C3, C34, C44); #376 Runners (C47); #377 the
  states (C40); #378 performance budgets in the terminal; #379 packaging on Bun
  and release; #380 acceptance in the terminal (use cases 50, 57, 68 and the
  Flows); #382 charts over turns in State (C13's charts).
- Outside the console: #381 Golem: move the Golem packages to `effect-golem`
  2.0.6 and `effect` 4.2 (decision 916 keeps Golem on its pin until then; no
  console ticket waits on it).
- Guide sections: "Conventions"; "The frame"
  (`research/console-interaction-guide.md`).

## Done when

- Every child is closed, or closed as a documented limit.
- The acceptance tickets pass: #269 on the web, #380 in the terminal, with
  cross-host parity (#334) green.
- `npm test` and `npm run properties` in `code/shem-console` run every tier
  (unit, integration, system) in CI (#335).
