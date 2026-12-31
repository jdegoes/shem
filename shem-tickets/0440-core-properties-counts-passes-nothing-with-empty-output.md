---
id: 440
title: "Core: the properties/counts suite once ran 0 checks and printed nothing, where its manifest says 2"
state: open
kind: test
area: [core, tests]
assignee: unassigned
created: 2026-12-31
updated: 2026-12-31
decisions: [289]
resolution: null
closed_by: null
---

## Problem

Core's `npm run properties`, run once on ticket 146's rebased branch
(t146-r1231, fee8204b6, on main d6a76039a, 2026-12-31 09:11 EST),
failed one suite (its runner's line wrapped here):

```text
[run] ---- properties/counts: FAILED: 0 passed, the manifest says 2
  (14.8 s, CPU 1.1 s, longest silence 14.8 s) ----
not ok - properties/counts: 0 passed, the manifest says 2
```

Its kept output is empty (0 bytes):

```text
~/.shem-test-failures/properties-2026-12-31T14-11-22-798Z-gy9ufP/
  properties_counts.log
```

It holds no ok, no not ok, no coverage lines and no error.
The suite (`code/shem/test/properties/counts.ts`, the element counts
across a reload) printed nothing for its whole 14.8 s and ended. Its
manifest entry expects 2 oks in about 41.6 s. Ticket 146 does not
reach it: its only core change is two protocol tables in
`internal/history.ts`. The same run's other 45 suites passed, apart
from A3's known TODO (ticket 115). The machine was loaded at the
time: another tree's Cluster `npm test` and properties ran beside it.

Not investigated (the coordinator, 2026-12-31): whether the process
crashed, was killed, or exited 0 early, and why nothing it wrote was
kept.

## Expected

A suite that ends without its oks says why: its exit code or signal
and its last output (stderr included) are kept and shown. A suite
does not end silently with nothing run.

## Plan

- Find how counts.ts can end with no output: an early exit, a crash
  whose stderr is not kept, or a kill.
- Make the runner keep and show a suite's exit code, signal and
  stderr when it ends short of its manifest's oks.

## Done when

- The cause is named, from a reproduction or the runner's record.
- A suite ending with no checks run shows its exit code or signal and
  its stderr, checked by a test.

## Log

- 2026-12-31: filed from ticket 146's landing rows (agent ae3e45).
