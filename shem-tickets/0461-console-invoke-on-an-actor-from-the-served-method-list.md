---
id: 461
title: "Console: Invoke on an existing actor from Shem's served method list, on the web and in the terminal"
state: closed
kind: feature
area: [console-core, console-web, console-tui]
assignee: console-invoke-methods
created: 2026-12-31
updated: 2027-01-01
decisions: [967, 1151, 1200, 1064, 1065, 1126, 1220, 1221, 1222]
resolution: fixed
closed_by: null
---

## Problem

Ticket 459 landed on main at 784b53567 (decisions 1064 and 1065,
provisional). Shem now serves `GET /<actor>?methods` behind the
inspection gate, waking no actor, plus `shem methods <actor> [--json]`
and a read-only MCP tool `methods`. Each method carries its args,
result, emits, receives and error schemas. Golem's live check is still
pending, and handles are left to ticket 248.

The console does not use it. `c` on an existing actor still says Shem
serves no list of its methods (decision 967, `copy.writes.noMethods`).

This is the first slice of Invoke. Tickets 215 (web) and 359 (terminal)
own the whole dialog: trigger, submit, schedule, streamed answers,
held actors, What-if (#214). Here, a call to a method of an existing
actor, sent from a form drawn from the served schemas.

## Expected

- **Probe:** the capability map probes `GET /<actor>?methods`, a GET,
  so it is allowed on read-only connections (decision 985).
- **The dialog:** `c` on an existing actor (a list's focused or marked
  row of one type, or the detail) opens Invoke in ticket 208's dialog
  frame. It picks the method, then shows a form generated from the
  method's args schema, validated against that schema before send.
- **Guard:** decision 1151's text is kept: the call runs even if the
  actor changed since the view, with the view's age.
- **Answer:** the result is shown against the method's result schema,
  and an error against its error schema.
- **Without the route:** on a provider or a Shem version that does not
  serve it, decision 967's note stays. That is decided by the probe's
  answer, never by the provider's name.
- **Copy as command:** the dialog prints the equivalent `shem call`, as
  208's frame does.

## Plan

- Core (`src/core/`): the probe, a `Methods` query and its Schema, and
  schema-to-form: one form model per JSON Schema kind, shared by both
  hosts.
- Web (`src/web/`) and terminal (`src/tui/`): each draws the form in
  its own dialog frame.
- Decision 1200 said `c` opens Invoke once the route is served; this
  ticket does it.
- Tickets 215 and 359 build the rest of Invoke on this slice.

## Done when

Each check fails first, before the change:

- **Unit:** schema-to-form, property-style, over every JSON Schema kind
  the served schemas use: string, number, integer, boolean, null,
  object with required and optional fields, array, enum, const, and
  unions (`anyOf` and `oneOf`), nested to a bounded depth, with coverage
  checks over the kinds. Each generated value that validates round-trips
  through the form. A planted twin that drops optional fields fails.
- **Integration:**
  - On memory: the probe sees the route, and a call sent from the form
    returns the method's result.
  - On Cloudflare-local: the same, in its own suite with its own
    throwaway server.
  - A connection without the route keeps decision 967's note.
- **Web walk:** at 1440 and 760, `c` on an existing counter opens the
  dialog. An invalid argument is refused before send, and a valid one
  calls once and shows the result.
- **Terminal walk:** at 80×24, the same on the terminal.
- **Parity:** both hosts show the same methods, form fields and result
  for one actor.
- The guide and the website's console pages describe it.

## Log

- 2026-12-31: filed by the console lead at the coordinator's request,
  once 459 landed. Tickets 215 and 359 keep the rest of Invoke.
- 2026-12-31: built on branch `console-invoke-methods` (decisions 1220
  to 1222, provisional). `src/core/schema-form.ts` maps a JSON Schema
  to a form and validates against it. `src/core/invoke.ts` is one
  `InvokeLogic` with the dialog frame's model, drawn by
  `src/web/invoke-view.ts` and `src/tui/invoke.ts`. The probe and the
  client read `GET /<type>?methods`, and a 422's `error` is the call's
  typed failure.
- 2026-12-31: each check failed first. Plants were made with the Edit
  tool, run, then reverted.
  - **Schema-to-form:** before the nested-Either fix, the round-trip
    law failed ("every value each schema accepts round-trips", 36
    problems). The planted twin that drops optional fields fails it as
    the test asserts. Before Effect's number was one field, the new
    test failed (`expected { kind: 'Either', …}`), and so did parity.
  - **Not served:** without the `Unserved` emit, the web unit test
    (`expected { type: 'ledger', …} to equal null`), the terminal play
    (`expected null to equal 'invoke a method: Shem serves no list …'`),
    the web walk (`expected 1 to equal +0`) and the terminal walk
    (`no Invoke`) all failed.
  - **Validation:** with Review skipping validation, the core test
    (`expected 'frame' to equal 'form'`), the web unit test (no
    `[data-part="problem"]`), the play (`refused and said`), the
    terminal walk (`never the refusal`) and the web walk (time-out on
    the problem) all failed.
  - **Decision 1151's sentence:** with the sentence hidden, the two
    core frame tests, the web unit test, the play, the terminal walk
    and the web walk all failed.
  - **The answer's check:** with `checkOf` always ok, the checkOf
    test failed (`not the result schema: expected true to be false`).
  - **The guard:** with Enter kept while the frame had a guard, the new
    test failed (`expected [ 'enter', … ] to not include 'enter'`).
  - **Parity:** with the web's methods drawn in reverse, the
    order check failed (`in the same order (pay, add)`).
  - **Integration:** with the client and probe asking `?limit=1`
    instead of `?methods`, every memory and Cloudflare-local Invoke
    test failed, and so did capabilities on SQLite.
  - **Cloudflare-local:** the suite's first run failed in its own
    set-up (`Body is unusable`: it read the create's body twice). That
    was fixed before the plant above.
- 2026-12-31: the walks found two faults, now fixed:
  - **Web:** a dialog's `autofocus` takes effect only when it is shown.
    The dialog is now keyed by stage, so each stage is shown anew and
    the focus lands on the field or Run.
  - **Terminal and web:** the frame's guard (a type the connection does
    not list) was not drawn, and Enter was offered. Both hosts now say
    it, with no Run and no Enter. Unit test added.
- 2026-12-31: tier choice (decision 1126): `src/core` changed, so
  everything runs: `npm test`, then `npm run properties` separately,
  with the Cloudflare suite in "integration (full)".
- 2027-01-01: merged origin/main 97a2dc61d (ticket 225's Deploys) as
  142087274. The first `node test/run.mjs --changed origin/main` run
  exited 1. Build and unit passed (544), then integration failed 1 of
  181: `test/integration/tui/keys.test.ts`, "writes on: on a row c
  invokes a method". It expected decision 967's note (`expected null to
  equal 'invoke a method on this actor: Shem s…'`), but the fixture
  serves `?methods`, so `c` now opens Invoke on the cart. The test now
  asserts that Invoke opens on the row, with no note and nothing sent.
  The file passes 2 of 2. Per decision 1126, the affected tiers run
  again.
- 2027-01-01: merged origin/main f974fc882 first, which brings 453's
  block and 475's key hints. Conflicts were in `src/tui/views.ts` (the
  list's `Shown` beside its actors), `src/web/views.ts` (imports),
  `decision-numbers.test.ts` (both blocks kept), `code/README.md` and
  `DECISIONS.md`, where 1220 to 1222 now come after main's entries. The
  open block's planted case moved to 1240, since 1230 to 1239 is
  console-key-hints'. Unit passes 761. The write-keys and Invoke
  integration files pass, and so do the terminal and web walks.
- 2027-01-01: the second `--changed origin/main` run, on d95b031fe,
  exited 1. Build, unit, integration (252 s) and web (674 s) passed.
  The tui tier failed in `keys.frames.ts`: "never c on a row: a method,
  which Shem lists none of". The cause is the same as in the
  integration test: `c` on a counter's row now opens Invoke. The step
  now waits for Invoke's title, checks it is not New actor, and closes
  it with Esc. At the coordinator's word, the open block's planted case
  moved to 1900, since 1240 to 1249 is ticket 471's. Run directly,
  `decision-numbers.test.ts` passes 2 of 2, every TUI frames file
  passes, and parity passes 29 (1 skipped). The chain runs again.
- 2027-01-01: merged origin/main 34f24fb54 as 285890cb1, then ran each
  step as its own command, with SHEM_CONSOLE_LOCK_DIR unset and nice 18.
  - `node test/run.mjs --changed origin/main` exited 0. Build passed in
    33 s, unit in 5 s, integration in 242 s, web in 674 s, tui in 105 s
    and parity in 35 s: "every tier chosen passed: unit, integration,
    web, tui, parity". Acceptance was skipped, since no acceptance test
    reaches the change.
  - `node test/run.mjs --properties --changed origin/main`, on the same
    tree, exited 0. Unit (full budgets) passed in 5 s, web timing in
    25 s, web on Firefox in 1078 s, web on WebKit in 978 s, tui timing
    in 23 s, integration (full) in 402 s with the Cloudflare-local
    Invoke suite, golem actor detail in 63 s and web on Cluster in 33 s:
    "every tier passed".

  The golem actor detail server log is kept as
  `code/shem-console/evidence/ticket-461/golem-actor-detail-server.log.gz`.
- 2027-01-01: main moved while 461 waited to land. Ticket 439 changed
  `src/web/views.ts`, and then ticket 206 (e2b78ad8f) touched nine of
  461's src and test files. So the squash was rebased onto e2b78ad8f,
  keeping both sides of every conflict, and the plain tiers ran once on
  the merged tree (decision 1203). Properties was not rerun, since both
  sides had passed their own. `node test/run.mjs --changed
  origin/main` exited 0. Build passed in 39 s, unit in 13 s,
  integration in 251 s, web in 762 s, tui in 99 s and parity in 35 s:
  "every tier chosen passed: unit, integration, web, tui, parity".
  Acceptance was skipped, since no acceptance test reaches the change.
- 2027-01-01: rebased onto 9f6443a96 with no conflicts. On the merged
  tree, 461's src changes meet main's new code only in
  `test/integration/events.test.ts` (ticket 486). That file imports
  client.ts, console.ts, copy.ts, domain.ts, services.ts and
  web/views.ts. So only the integration tier ran again, through the
  runner (decision 1203, scoped by imports under 1127): `node
  test/run.mjs --repeat integration 1` exited 0. Build passed in 34 s
  and integration in 402 s, with 37 files passed and 4 gated files
  skipped (183 tests passed).
- 2027-01-01: closed (fixed). Every Done-when item ran: unit,
  integration on memory and Cloudflare-local, decision 967's note
  without the route, the web walk at 1440 and 760, the terminal walk at
  80×24, parity, and the docs.
- 2027-01-01: decision 1203's CI line, added by the console lead:
  Console run 53157837809 on jdegoes/shem 73a0268, the first green
  run at or after this ticket's sync 4d85979, all 8 jobs green.
