---
id: 416
title: "Console tests: the TUI gallery's refused-token check stays on \"loading\""
state: open
kind: bug
area: [console, tests]
assignee: race agent (console-races), after ticket 412
created: 2026-12-31
updated: 2026-12-31
decisions: []
resolution: null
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
