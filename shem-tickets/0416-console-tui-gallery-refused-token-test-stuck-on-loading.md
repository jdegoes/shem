---
id: 416
title: "Console tests: the TUI gallery's refused-token check stays on \"loading\""
state: closed
kind: bug
area: [console, tests]
assignee: agent
created: 2026-12-31
updated: 2026-12-31
decisions: []
resolution: fixed
closed_by: null
---

## Problem

`code/shem-console/test/integration/tui/components.test.ts`, "the
component gallery over the sample shop (#338) > a connection that
refuses the token draws the error state, with its next step, not an
empty gallery", failed once in `npm run properties`' integration
(full) tier (`SHEM_CONSOLE_FULL=1`) on 14b4e7bbc. That was ticket
197's branch, 2026-12-31.

After 1 889 ms, `OpenTuiPlay.expect(text /✘ error/).toExist()` at
line 60 found nothing: the gallery still drew "◌ loading Waiting for
the actors." The refusal had not reached the screen when the check
read it.

```text
FAIL |integration| test/integration/tui/components.test.ts > the
component gallery over the sample shop (#338) > a connection that
refuses the token draws the error state, with its next step, not an
empty gallery
Error: OpenTuiPlay.expect(text /✘ error/).toExist(): nothing matches
  <box>◌ loading Waiting for the actors.
 ❯ test/integration/tui/components.test.ts:60:90
```

The run's lines 90 to 125 are kept in
`code/shem-console/evidence/ticket-416/properties-2-lines-90-125.log`.
It is the same shape as ticket 410 (a TUI check that reads before
Shem's answer is drawn), here on the refusal path, which ticket 396's
`settledIo` and 410's fix may not cover. It is a race, not a flake.

## Expected

The check waits on the refusal's real event (the answer drawn), never
on time, and passes under load.

## Plan

- First, a planted case: a connection whose refusal comes late (held
  until after the first frame) must still end in "✘ error". It fails
  before the fix.
- Then the fix: wait on the event, with no retries and no longer
  timeouts. Record whether the gallery or the test was wrong.

## Done when

- The planted late refusal passes after the fix and fails before it,
  recorded in the Log.
- The file repeated under load passes as often as it failed before, with
  the count recorded.
- The console's `npm test` and `npm run properties` pass.

## Log

- 2026-12-31: filed from ticket 197's properties run (14b4e7bbc);
  assigned to the race agent after ticket 412.
- 2026-12-31: the test was wrong, not the gallery. The gallery's read
  is a `LoadGallery` Command; a refusal comes back as `FailedLoad`,
  which draws the error state. The check read the screen straight
  after `OpenTuiPlay.make`, whose settle gives a Command three quiet
  macrotasks, with no `settledIo`: ticket 410's shape. A planted case,
  "a refusal that comes late, after the first frame, still ends in the
  error state", holds every fetch 2.5 s. Before the fix it fails with
  CI's frame, "◌ loading Waiting for the actors." (exit 1); after it,
  the file passes 3 of 3 (exit 0). The planted case is the fix's test;
  the natural failure was not looped, at the coordinator's word.
- 2026-12-31: the sweep, and a guard so the next one cannot be
  written. `overIo` (`test/fixture/settled.ts`) makes a play over real
  I/O: it settles the first reads, follows each step with `settledIo`,
  and fails a read made while a fetch or Command is in flight ("a read
  before its I/O settled"). Every play in `test/integration` and
  `test/golem` (26 makes in 12 files) now goes through it.
  `test/unit/plays-over-io.test.ts` fails on a play made any other way
  there. It exempts only `test/integration/settled.test.ts`, which
  reads mid-flight on purpose. A loading frame is still checkable:
  `overIo(make, { first: "in-flight" })` and `inFlight(play)` give the
  unguarded play, and a case in `settled.test.ts` reads "Loading
  actors" that way while the guarded read fails.
- 2026-12-31: the hit list. An audit run of the integration tier
  (`SHEM_CONSOLE_PLAY_AUDIT=1`, the plays settled only where their
  tests settle, and `SHEM_CONSOLE_LATE_MS=300`, every fetch held 300
  ms) failed only the gallery's refused-token read and its planted
  twin, out of 121 passing cases. Every other read already waited, on
  `settledIo` or by polling the drawn state. The terminal's frame
  walks (`test/system/tui/*.frames.ts`) poll the rendered frame until
  it shows what they check, a wait on the drawn state, so they are
  covered.
- 2026-12-31: the web walks. The same audit in the walk helper's
  `launch` held every page's fetch answers 300 ms and recorded each
  one-shot read from a walk file made while the page was busy (a
  region `aria-busy`, a fetch unanswered, a stream not open). Of its
  19 sites, four were real: `page.content()` read for the token's
  absence before the page's reads and streams were done, in
  `first-slice.walk.ts`, `fixture.walk.ts`, `core-live-data.walk.ts`
  and `harness.walk.ts`. An absence read mid-load proves nothing.
  Each now waits on the page's own signal first (`quiet`, ticket 411,
  exported with its drawn root as a parameter, over `trackedPage`'s
  tracking). On the harness's pages `quiet` first never returned: they
  follow events straight from Shem over fetch (`application/x-ndjson`),
  whose body never ends, and the tracking counted them as unanswered.
  A followed stream now counts until it answers, as an EventSource
  counts until it opens. The four walks and the helper's own planted
  cases (`walk.walk.ts`) then passed, 14 of 14. The rest are covered:
  - reads inside a polling loop (`backend.walk.ts:75`,
    `core-live-data.walk.ts:24`);
  - reads after a wait on the state they read (`harness.walk.ts:25`
    and `:57`);
  - reads of what the route fixes, after the heading is drawn
    (`first-slice.walk.ts:76` to `:82`);
  - files' own settle helpers (`frame.walk.ts:18`,
    `overview.walk.ts:35`);
  - `overview.walk.ts`'s loading case (lines 46 to 48, 118 and 119),
    which holds the counts on purpose and reads the loading card.
  Playwright's `expect` and `waitFor` wait for their state, so they
  are not one-shot reads. `shop.walk.ts` (ticket 414, merged after the
  audit) reads only after `waitFor` or `waitForFunction` on what it
  reads, and its other reads write a failure's message.
- 2026-12-31: no test over a real server asserted a loading or
  connecting frame besides `settled.test.ts` and the web Overview's
  loading case. Handed on as ticket 417.
- 2026-12-31: the combined `npm run properties` for tickets 415, 416
  and 202 on main `72aeda789` exited 0 on all seven tiers: unit (full
  budgets), web timing, web on Firefox, web on WebKit, tui timing,
  integration (full) and golem actor detail. Its throwaway Golem
  server's log is kept in
  `code/shem-console/evidence/ticket-202/golem-actor-detail-server-72aeda789.log.gz`.
