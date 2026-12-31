---
id: 431
title: "Console harness: tests read a printed model whose lists are cut at 20 entries"
state: closed
kind: test
area: [console, tests]
assignee: console-harness-full
created: 2026-12-31
updated: 2026-12-31
decisions: []
resolution: fixed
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
- 2026-12-31: fixed on the console-harness-full branch from main
  fb6f057bf. The web harness (`test/harness/web.ts`) still prints the
  model, screen and queries through `printable`, cut at 20 entries a
  list, for a person. Each of the three `pre` elements now also holds
  its value whole as compact JSON in a `data-json` attribute. An
  attribute is not text, so the text a test matches with
  `Locator.text` or Playwright is the printed text, as before.
  `test/harness/read.ts` reads it: `readFull` from a play's tree,
  `readFullIn` from a browser page, and `readPrinted` for the cut text.
  Every reader below goes through it.
- 2026-12-31: the sweep. Every test that reads `data-model`,
  `data-screen` or `data-queries` (a search of `test/` for the three
  names), what it checked before and after:
  - `test/unit/harness.test.ts`: `model()` read worlds of one or two
    rows, so it never met the cut. It now reads `readFull`. The planted
    case is new: a 25-row world whose 25th row (`create:00`, the oldest)
    the test reads. The full path gives 25 rows with `create:00` at
    index 24. The old cut path (`readPrinted`) gives 21 entries,
    `rows[20]` the string "… 5 more" and no 25th row, so the same read
    fails there. The case asserts both, and that the printed text
    still cuts at 20.
  - `test/integration/harness.test.ts`: "its model holds every actor
    shem actors lists", over the default seed (3 counters, 2 carts). At
    5 rows it never met the cut. Past 20 it would have failed loudly
    (the string has no `key`), not passed. It now reads the whole
    model.
  - `test/integration/query.test.ts`: the bar's screen over a 10-row
    page (`limit: "10"`), so at most 10 rows and never cut. It now
    reads the whole screen.
  - `test/integration/actors-list.test.ts`, "an actor created from the
    CLI waits behind 1 new · show while the cursor holds; n shows it":
    over the shop seed's 87 actors, so it met the cut. Its claim was
    cut. "the rows shown do not move" compared 20 rows and the string
    "… 67 more", so 67 rows went unchecked. "the new row shown" looked
    for the new key among the first 20 rows only; it passed because
    the newest row sorts first. Ticket 424's work-around (the screen
    drawn of the printed rows that are objects) is gone. The case now
    reads the whole model: all 87 rows (88 once shown) are compared,
    and the screen is drawn of every row.
  - `test/integration/live-data.test.ts`: the default seed's 5 actors
    and the carts the case creates, under 20, so never cut. `read` now
    takes the model, queries and screen whole.
  - `test/system/parity.test.ts`: unchanged. It compares what each
    host shows: the web's printed text against the terminal's frame,
    and its plants rewrite that text. It must read the printed text,
    not a test's copy. Its harness views run over 5 actors, and its
    QueryBar over a 2-row page (`QUERY_PAIR.limit`), so the cut never
    reaches what it compares. A terminal line cut to its width is left
    out of the comparison, as before.
  - `test/system/web/harness.walk.ts`: the ActorList's model over the
    gated dev's 5 actors, the cursor, EventTail's `paused` and
    ActorDetail's queries. Never cut. It now waits on and reads the
    whole JSON (`loaded`, `cursor.key`, `paused`, `tab`, the queries'
    `Success` and its `owner-`).
  - `test/system/web/core-query.walk.ts`: the bar's screen at `limit`
    2, never cut. It now reads the whole screen.
  - `test/system/web/core-routes.walk.ts`: each deep link's Console
    model fields (`link.expect`). Its lists are short, so never cut.
    It now reads the whole model.
  - `test/system/web/core-live-data.walk.ts`: LiveView's screen
    (`turn`, `indicator`, `counts`), with no list in it, so never cut.
    It now reads the whole screen.
  - Outside the ten files no other test reads the three elements. The
    terminal's harness (`test/harness/tui.ts`) prints with
    `fieldLines`, which cuts no list.
- 2026-12-31: runs on the branch: the unit harness test passes 4 of 4
  (the planted case among them). The four integration files pass (32
  passed, 1 skipped, 3 todo) and the four web walks pass (7 of 7).
- 2026-12-31: closed. Tier choice by decision 1126, from `git diff
  --name-only fb6f057bf HEAD`: `README.md`, this ticket, and test files
  only (`test/harness/read.ts` new; `test/harness/web.ts`, four
  integration files, four web walks and `test/unit/harness.test.ts`
  changed). No file under `src/`, the runner, the tiers, the vitest
  config or a package file. So the rule asks for those test files and
  unit. They ran above, and the full `npm test` on e606ceea3 exited 0
  with every tier passed, besides. `npm run properties` was started
  before decision 1126 reached this branch and was stopped by its own
  process tree at the lead's word, unfinished; the rule asks for no
  properties tier here. The website's `npm test` exited 0 (42 pages,
  0 broken links) and `markdownlint .` exited 0. Squashed onto main
  fb6f057bf.
