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
- Second failure (during ticket 79's run), property (a) on memory-durable,
  not shrunk, failing after 1 run:

  ```text
  counterexample (shrunk 0 times, after 1 runs):
    go#1(many[16]; read; sleep 13; cancel 25; many[27]; note 4; fail),
    wait 6; kills at 0.995 of the writes
  as JSON: {"progs":[{"n":1,"steps":[{"t":"many","x":12,"xs":[16]},{"t":"read","x":6,"xs":[]},{"t":"sleep","x":13,"xs":[]},{"t":"cancel","x":25,"xs":[]},{"t":"many","x":21,"xs":[27]},{"t":"note","x":4,"xs":[]},{"t":"fail","x":0,"xs":[]}]}],"waits":[6],"kills":[0.9946941316593438]}
  why: memory-durable: the kill never fell: 1 planned, none came before
    the run settled; killed after write  of 27 (the last landed: )
  ```

  The kill was planned at 0.995 of the run's writes, very near its end, and
  "the last landed" is empty. Which earlier write count the fraction is taken
  of, and whether the loaded run wrote fewer, is the first thing to check.
  Source: the docs session's log, lines 1949 to 1951, wrapped and copied
  here because `/private/tmp` is not durable.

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
