---
id: 87
title: "Core's crashes properties fail under machine load"
state: closed
kind: bug
area: [core, tests]
assignee: agent (ticket 76)
created: 2026-12-17
updated: 2026-12-19
decisions: [391]
resolution: fixed
closed_by: c389f636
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

## Log

- 2026-12-19: the cause, from the kept counterexample (an agent). The
  killed run made 27 writes in all, its post-settle wait, `stopAll`
  and reads included, and its kill, planned at write
  `1 + floor(0.995 * total)` of the clean run's writes at settle, never
  fell: so the clean run had made at least 28 writes by the time it
  settled, more than the killed run made in all. Two runs of one case
  differ in their writes because settling is polled through the actor
  (`status`, the Sink's `log`), each poll a turn that writes, and a
  loaded machine polls more times before the work settles. The kill
  drawn near the end of one run's writes then lies past the other's.
  The fix (test/properties/crashes.ts, `killedRun`; on branch t87,
  merged once its runs pass): a killed run in
  which no kill fell, having made fewer writes than the first kill's
  point, ran without a crash, so the kills are drawn again over its own
  writes and it runs again (at most 3 times, each counted in the
  summary line). A kill that should have fallen (the run made the
  writes) and did not is never redrawn, and fails as before. The
  mutant (CRASHES-MUTANT, run first by the suite): a store whose kill
  never falls must fail (a) as "the kill never fell" on SQLite and
  memory-durable. Not yet run: ticket 32's suite window holds the
  machine; the 10 full runs under the standard parallel load come after
  it.
- 2026-12-19: the 10 full runs (an agent): `node test/run.mjs
  properties properties/crashes` ten times in a row at nice 19, on t87
  rebased on main ece2bc24, while another session's full `node
  test/run.mjs properties` (ticket 32's merge checkout) ran beside them,
  load average 8.3 to 9.5. All ten passed (3 oks each, CRASHES-MUTANT
  included), each about 3.7 s: 26 runs, 36 kills, 12 runs killed again
  during recovery, 14 submissions cut short, 884 to 886 store writes.
  The redraw fired 0 times in all ten (`0 kills redrawn` on every
  summary line): at this load no killed run wrote less than its clean
  run's settle, so these runs did not exercise it; the mutant is what
  checks that a missed kill is caught, and the redraw is what keeps the
  kept counterexample's case from failing. The summary-line parsing
  (item 2) was verified safe earlier: the runner counts only lines
  starting `ok -` and `not ok - ... # TODO` lines. Closed; merged to
  main.
