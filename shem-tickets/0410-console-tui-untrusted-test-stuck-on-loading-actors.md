---
id: 410
title: "Console TUI: the untrusted-text integration test sits on \"Loading actors…\" on CI"
state: open
kind: bug
area: [console-tui, tests]
assignee: unassigned
created: 2026-12-31
updated: 2026-12-31
decisions: []
resolution: null
closed_by: null
---

## Problem

Console run 52898459322 on jdegoes/shem (commit 8b87fcd, tickets 336
to 338 on main) failed `npm test` on macos-15-intel only. The other
three runners passed, and so did the next run on macos-15-intel
(52901396621, c121fec). The failing test was
`test/integration/tui/untrusted.test.ts`, "a connection named with
every class, from the project's file, opens escaped through the host's
start" (3164 ms):

```text
Error: OpenTuiPlay.expect(text /5 actors/).toExist(): nothing matches; elements:
  <box>0 actorsLoading actors…
  <text>0 actors
  <text>Loading actors…
```

Run 52902814117 (7e3d567, decision 954 on main) failed the same test,
with the same elements, on macos-15 (337 s into the integration tier),
while macos-15-intel passed. So it is not one runner's.

The list never left "Loading actors…". That is the symptom ticket 396
fixed, where tests now wait on real IO with `settledIo`. So the likely
cause is a path that `settledIo` doesn't cover: the host's start, a
connection from the project's file, or the first list read. Until it is
shown otherwise, this is a race, not a slow machine.

## Expected

The test waits on the real event that fills the list, never on time,
and passes under load.

## Plan

- Reproduce it locally under the load that triggered it: CPU throttling
  (for example `nice -n 19` with a second `npm test` beside it), or the
  test repeated in a loop beside a second run, until it fails.
- Find the wait that doesn't cover the list's first read, and fix the
  race. Add no retries and lengthen no timeouts.

## Done when

- The failure reproduces locally, recorded in the Log with its command.
  After the fix it does not, over the same number of repeats.
- A test, or a planted case, shows the uncovered path waited on.
- The console's `npm test` and `npm run properties` pass, and so does
  a Console CI run on all four runners.
