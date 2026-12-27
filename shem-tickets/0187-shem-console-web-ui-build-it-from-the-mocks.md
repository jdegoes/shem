---
id: 187
title: "Shem Console web UI: build it from the mocks (umbrella)"
state: open
kind: feature
area: [console, console-web]
assignee: unassigned
created: 2026-12-27
updated: 2026-12-27
decisions: [728, 739, 746, 749, 750, 770, 784, 785, 793]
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
`research/shem-ui-use-cases.md` (75 use cases). Decisions 784 and 793 keep the
work at mocks only and say the real console's UI and UX must be better than the
mocks. These tickets plan the real web UI. Paths outside `code/` are in the
working repository (effect-ts-miami), as `decisions` are; the publishing ticket
makes them reachable from jdegoes/shem.

**Scope.** The web host, the core it shares with the terminal, the web backend,
the Shem capabilities they need and the console's commands. The TUI host
(`@effect/ui-opentui`, the drill-down stack, palette colours, 80×24) is a
separate ticket set to file once the spike settles the framework; use cases 50,
57 and 68, which need the terminal, belong to it.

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
(739, 746, 747, 749, 750, 770, 818 and the keyless-retry decision among them)
are provisional, for John to confirm; a ticket built on one rechecks it first.
The tickets are open but not started: decisions 784 and 793 hold the console at
mocks only until John lifts them.

## Expected

- `shem console --web` implements every screen, dialog, flow and state in G-UI
  and every C-number the map shows on the web, on every provider, within the
  limits the map names.
- The shots are the behavioural reference, not the final pixels: the design
  ticket makes the UI better than the mocks first (decisions 784, 793).

## Plan

- Follow the map's "Order to build": the spike; read-only screens over today's
  routes, each degrading where a capability is missing and gaining it when its
  ticket lands ("Gains with"); the developer's loop on `shem dev` (S1 there
  first); the read-only agent; the Shem capabilities as John decides their
  semantics; diagnosis; writes; then proposals and the pictures (C16, C18, C19,
  C13's charts).
- Children: #188 Console web: a design pass that makes the UI better than the
  mocks; #189 Console: spike Effect UI with the actor list, actor detail and
  live tail; #190 Console core: domain Schemas, the Shem client, commands,
  queries and the copy catalogue; #191 Console web backend: `shem console
  --web`, the local server the browser talks to; #192 Console web: threat model
  and security of the backend, the browser and the agent; #193 Console web:
  render untrusted data safely, and the State renderer sandbox (C13); #194
  Console web: component library and themes; #195 Console web: the frame (top
  bar, sidebar, panes, status bar, routing, narrow widths); #196 Console web:
  toasts, undo and notifications; #197 Console web: Connect, connections, the
  capability map and the project file (C1 to C3); #198 Console web: Overview
  (C4); #199 Console core: the query language (C6); #200 Console web: the Actors
  list, saved views and the cost notice (C5, C7, C11); #201 Console web:
  aggregates and defects by cause (C45, C46); #202 Console web: actor detail,
  its header, its trouble and opening on Golem (C12); #203 Console web: the
  State tab, the scrubber and diffs (C13, C15); #204 Console web: charts over
  turns in State (C13's charts); #205 Console web: History, turn detail, links
  to a turn, export and import (C14, C43); #206 Console web: the Invocations
  tab, sequence and waterfall (C8, C17); #207 Console web: Modes, Timers,
  Outbox, Graph and Agent tabs (C9, C16, C18, C19); #208 Console web: the dialog
  frame, confirmation, refusals, stale guard and copy as command (C37); #209
  Console web: the Retry dialog (C24); #210 Console web: the Rewind dialog
  (C25); #211 Console web: the Fork dialog and fork band (C30); #212 Console
  web: the Edit state dialog and bulk patch (C26); #213 Console web: the Repair
  dialog (C27); #214 Console web: What-if and the reach (C28); #215 Console web:
  the Invoke dialog and New actor (C23); #216 Console web: Cancel, interrupt and
  restart (C31); #217 Console web: Hold and Resume, one actor and bulk (C32);
  #218 Console web: Export, one actor and bulk; #219 Console web: the Calls
  screen and resend (C8); #220 Console web: the Timers screen (C9); #221 Console
  web: Events, the live tail (C10); #222 Console web: the bulk dialog and
  creating a job (C29); #223 Console web: the Jobs list and the job page (C29,
  C42); #224 Console web: Audit (C36); #225 Console web: Deploys and rollback
  (C20); #226 Console web: Checks (C21); #227 Console: check export and alert
  routing (C44); #228 Console web: the read-only agent panel (C33); #229 Console
  web: Explain (C22); #230 Console web: agent proposals reviewed in the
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
- Guide sections: "Conventions"; "The frame"
  (`research/console-interaction-guide.md`).

## Done when

- Every child is closed, or closed as a documented limit.
- The acceptance ticket passes.
