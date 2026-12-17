---
id: 87
title: "Core's crashes properties fail under machine load"
state: open
kind: bug
area: [core, tests]
assignee: unassigned
created: 2026-12-17
updated: 2026-12-17
decisions: [391]
resolution: null
closed_by: null
---

## Problem

`code/shem` `npm run properties` (the crashes suite) failed twice in full
runs under machine load, and passed alone each time. Neither run changed
core's crash paths.

- First failure: "the kill never fell", in a SQLite kill-timing case.
- Second failure (during ticket 79's run): no detail recorded.

Hypothesis (unverified): a kill timed to land mid-operation arrives after the
operation has finished when the machine is loaded, and the property treats
the missed kill as a failure instead of as an untested case.

## Expected

The crashes properties pass under load as they do alone. A kill that misses
its window must not fail the run silently or pass it vacuously: the run
either retries that case or reports it as not covered, and the coverage
checks still require every crash class to be exercised.

## Plan

Keep the failing seeds and their output; reproduce under the suite's load;
confirm the cause; make the kill timing robust (for example, a kill gated on
an observed point in the operation rather than a delay) without weakening
coverage; check it with a mutant.

## Done when

- The cause is proven and fixed, with the coverage checks intact and a
  mutant that a missed kill would have hidden.
- The crashes properties pass 10 full runs in a row under the standard
  parallel load.
