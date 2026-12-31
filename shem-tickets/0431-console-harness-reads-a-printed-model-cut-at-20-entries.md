---
id: 431
title: "Console harness: tests read a printed model whose lists are cut at 20 entries"
state: open
kind: test
area: [console, tests]
assignee: unassigned
created: 2026-12-31
updated: 2026-12-31
decisions: []
resolution: null
closed_by: null
---

## Problem

`printable` in `code/shem-console/test/harness/logics.ts` turns a model
into JSON. Any array longer than 20 entries is cut to its first 20 plus
a string, `… n more`. The web harness (`test/harness/web.ts`) prints the
model, the screen and the queries through it into `data-model`,
`data-screen` and `data-queries`. Tests read state back from those
elements.

So a test that rebuilds state from the printed model sees at most 20
rows and a stray string. It checks less than it claims, and says
nothing about it. Ticket 424's run 2 found this (its Log, ab678dced).
`typeWant` read every row's type and met the string: "TypeError: Cannot
read properties of undefined (reading 'length')". A test that reads
only some rows would have passed while checking fewer than it named.

These files read those elements on main at 113e950c8 and are where to
look first:

- `test/unit/harness.test.ts`
- `test/integration/harness.test.ts`, `query.test.ts`,
  `actors-list.test.ts`, `live-data.test.ts`
- `test/system/parity.test.ts`
- `test/system/web/harness.walk.ts`, `core-query.walk.ts`,
  `core-routes.walk.ts`, `core-live-data.walk.ts`

## Expected

A test's `read` gets the whole model. The cut applies only to what is
printed for a person to look at.

## Plan

- Keep `printable`'s cut for the visible text. Give the harness a
  full, uncut form for tests to read, for example a second attribute
  or element holding the whole JSON, or a reader that asks the logic
  directly. Point every `read` at it.
- Sweep: list every existing test that reads a printed model, screen or
  queries, and which of them can meet a list longer than 20. Record in
  the Log what each one checked before and after. Where a test's claim
  was cut, say so.

## Done when

- **Unit** (`test/unit/harness.test.ts`): a planted 25-row model whose
  25th row the test must read. It fails on the old cut path and passes
  on the full one. A check also shows that the printed text still cuts
  at 20.
- **Integration**: the 424 case (`actors-list.test.ts`) reads its rows
  from the full model, with no work-around for the cut string.
- The sweep's list and findings are in the Log.
- All under `npm test` in `code/shem-console`.

## Log

- 2026-12-31: filed by the console's lead from the coordinator's reading
  of ticket 424's second failure.
