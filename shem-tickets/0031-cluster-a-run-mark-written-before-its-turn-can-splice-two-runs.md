---
id: 31
title: "Cluster: a run mark written before the turn it marks can splice two runs"
state: closed
kind: bug
area: [provider-cluster]
assignee: unassigned
created: 2026-12-11
updated: 2026-12-11
decisions: []
resolution: fixed
closed_by: bb63da3
---

## Problem

Found by reading the code while hunting ticket 30. A receiver of a
function call's answers (an actor that called the function, or a call's
record) keeps the run it hears under `~run/` (ticket 27). Hearing a
later run, the run it was hearing lost, it removes the mark and hears
interruption instead. `admitRun` in `code/shem-cluster/src/shem-cluster.ts`
wrote the mark at once, and the turn that applied the interruption (or
the record's head) was saved after, in a separate SQLite write. A runner
killed between the two left the mark gone and the interruption unsaved.
The later run's element, delivered again to the actor's next runner,
then found no mark and passed as the first element of a run, and the
caller heard two runs spliced: what ticket 27 fixed. A first element's
mark and an end's removal had the same order, but are harmless.

## Expected

The mark changes only once what it marks is saved. A runner killed
between the two leaves the message unanswered (both are written before
it is answered), so it is delivered again, found applied, and the mark
is written then.

## Plan

`admitRun` only decides, and returns the mark to write. The actor writes
it after its turn's save, or when the wire was applied already or makes
no turn. The record writes it after its head, or when the wire was seen
already.

## Done when

`test/ticket31.ts` runs ticket 27's cluster with only forwarding actors.
Both child runners kill themselves between a receiver's two writes on
hearing a later run, the mark's removal and the interruption's save,
whichever comes second (`T27_KILL_AT_MARK=1` in
`test/ticket27-runner.ts`), and every call is heard as one run or
interruption, by its deadline.

## Log

- 2026-12-11: before the fix, `ticket31.ts` failed in each of 4 runs
  with a spliced call (for example `Fwd a20.relay spliced runs
  r1:d2fac25f and r2:bb31ae8d`). After, it passed 7 of 7, its control
  (a runner killed between the two writes) holding in each.
- 2026-12-11: the fourth audit's fixes removed run marks: a receiver
  keeps the run it hears in its turn's own save (the host's request) or
  its record, one write, and stops a later run it hears as
  interruption, sending the call an end from its turn's outbox (marks
  also leaked when an actor interrupted a call; `test/audit4.ts` checks
  none remain). `ticket31.ts` now kills each child runner right after it
  saves such a turn, before the stop is handed over
  (`T27_KILL_AFTER_LOST=1`), and checks the same rule.
