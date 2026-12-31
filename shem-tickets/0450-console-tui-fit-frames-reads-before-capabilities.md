---
id: 450
title: "Console terminal: fit.frames snapshots the Events frame before the capability probe answers"
state: open
kind: test
area: [console-tui, tests]
assignee: console lead
created: 2026-12-31
updated: 2026-12-31
decisions: []
resolution: null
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
