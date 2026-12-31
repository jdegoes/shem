---
id: 450
title: "Console terminal: fit.frames snapshots the Events frame before the capability probe answers"
state: closed
kind: test
area: [console-tui, tests]
assignee: console lead
created: 2026-12-31
updated: 2026-12-31
decisions: []
resolution: fixed
closed_by: null
---

## Problem

Console CI run 53014666984 (jdegoes/shem at b7f59ed), job `test
(ubuntu-24.04)`, stopped at the tui tier. One snapshot in
`test/system/tui/fit.frames.ts` failed, "Events at 80×24 in 256
colours". The status line read `events …` where the snapshot has
`events on`:

```text
-            local · events on · journal not served · writes on · updated ~~~~~~~~
+             local · events … · journal not served · writes on · updated ~~~~~~~~
```

`…` is `copy.frame.unknown`: the capability probe that ticket 197 added
to the status line had not answered yet. The test waits only for the
screen to be drawn and for "connected" (line 74), so on a slower runner
it can read the frame before the probe's answer arrives. The same race
as ticket 396, in a new place.

## Expected

The test reads the frame only after every capability on the status line
is known, so the snapshot never depends on how fast the probe answers.

## Plan

- The `until` in `fit.frames.ts` also waits until no capability reads
  `copy.frame.unknown`: not `events …`, `journal …` or `writes …`.
- Connect is the exception. The terminal only points to the web for it
  and opens no events stream, so its status line keeps `events …`, as
  its snapshot records.
- No change to src: the probe and its "…" while it is pending are
  right.

## Done when

- `fit.frames.ts` waits for the capabilities as above.
- A case in that file checks the wait against the status line CI saw:
  it holds `events …` and passes `events on`. A planted twin, the old
  wait, passes the pending frame.
- The tui tier and unit pass (decision 1126: a test file only).

## Log

- 2026-12-31: filed from CI run 53014666984. Found by the console lead.
- 2026-12-31: the first try waited on every screen, and all twelve
  Connect cases timed out at 10 s with `events …` (its steady state);
  the three 140×40 list snapshots then failed on their age column
  ("1 mi…" for "just…"), since the run took minutes longer. With Connect
  exempt, `fit.frames.ts` passes 56 of 56 (exit 0), `tsc --noEmit`
  exits 0 and unit passes 635 of 635 (exit 0). The whole tui tier runs
  with ticket 449's full run, in the same train.
- 2026-12-31: one full run on console-fair-lock at ca35502a5, the train of
  tickets 449 and 450 (decision 1126: a runner change runs everything). `npm
  test` exited 0 on every tier (unit, integration, web, tui, parity,
  acceptance), the tui tier with ticket 450's wait. `npm run properties`
  exited 0 on all eight tiers. The golem actor detail server log is in
  `code/shem-console/evidence/train-449-450/`. The properties step lost the
  lock three times at a release to runners from before this ticket, which poll
  rather than queue; the other agents then held their waiting runs so it could
  start. Closed. Ticket 451 removes the Connect exemption.
