---
id: 28
title: "Cluster: a receiving function run again misses the elements it had already received"
state: closed
kind: bug
area: [provider-cluster]
assignee: unassigned
created: 2026-12-11
updated: 2026-12-11
decisions: [391]
resolution: fixed
closed_by: bb63da3
---

## Problem

`code/shem-cluster/README.md` says: "a receiving function run again
does not get the elements it had already received". A function call cut
off by its runner's end runs again from the start, yet on Cluster the
rerun's input stream starts after the elements the first run had taken.
On memory and SQLite, a function run again is sent every element again
(the core agent's report while fixing a third audit's finding 1). The
providers differ, and a rerun that starts from the beginning but sees
only the tail of its input computes on a different input than the
caller sent.

Unverified on a real cluster; read from the README and the core agent's
report.

## Expected

A receiving function run again gets its whole input, each element once,
from the first, on every provider, as on memory and SQLite.

## Plan

Write a test on a real cluster: a receiving function that records every
element it gets, its runner killed after it took some, and check what
the rerun receives. If it misses elements, keep the input so a rerun
reads it from the start (or show why it cannot be kept, with proof).

## Done when

A test on a real cluster, failing before the fix, shows a rerun gets its
whole input; Cluster's README and the website say so.

## Log

- 2026-12-11: opened from the core agent's report (decision 411's
  follow-up, a third audit).
- 2026-12-11: verified on a real cluster, and worse than the README
  said. `test/ticket28.ts` runs three runners on one SQLite file; twelve
  actors each call a receiving function (`t28recv`, in
  `test/ticket28-app.ts`) with eight words and ".", and it takes one
  word every 400 ms, logging each. Once a child's runs have taken three
  words, that child is SIGKILLed. Before the fix the run again got
  none of its input: the `ShemFn` entity answered each `Input` as it
  came (keeping the element only in that runner's memory), and every
  word had reached the first runner at once, so the message storage
  held them all processed. The calls whose runs were cut off (3 of 12)
  waited for ever. Now an element is answered only once the call's run
  has ended (or its caller interrupted it), so the storage delivers
  every one again, in order, to the next runner. An element reaching an
  entity no run began on within a minute is answered then: a call's
  `Run` is saved before its elements, so that call is long over. After
  the fix every call answers `w1` to `w8`, those cut off from a run
  again (5 runs cut off in the first passing run). Cluster's README
  and the website's cluster page say a run again gets its whole input.
- 2026-12-11: the fourth audit found that this fix's claim, a run again
  gets its whole input, held only in part. (1) An element stayed
  unanswered until the run ended, and Effect Cluster refuses messages to
  an entity holding 4,096 unanswered requests, so a call sent over
  4,095 elements waited for ever. (2) Each element was answered as the
  run's fiber ended, before its end was saved: a runner dying between
  the two left a `Run` delivered again with none of its input, waiting
  for ever. (3) An element reaching an entity whose `Run` had not begun
  within a minute was answered, and lost to the run that came later.
  Now each element is answered as it comes and kept in Shem's store
  (`~in/<entity>/<n>`) until the call's `Run` has its reply, which comes
  only once the run's end is handed over and the call's tombstone is
  saved; an element arriving before any run is kept while the message
  storage holds the `Run` unanswered. `test/audit4.ts` (5,000 elements;
  a run again part-way through 5,000; a run whose end is held unsaved
  across a stop), `test/audit4-end-kill.ts` (three runner processes, the
  children refusing to save a run's end and dying) and
  `test/audit4-orphan.ts` (a `Run` due 70 s after its elements) each
  failed before the change and pass after.
