---
id: 636
title: "Cluster: shard-move's control found no actor's call moved to r2 at ρ 0.97, in the suite; alone it passed at ρ 0.48"
state: closed
kind: test
area: [provider-cluster, tests]
assignee: agent-a19f
created: 2027-01-02
updated: 2027-01-02
decisions: []
resolution: "Duplicate of ticket 105"
closed_by: agent-a19f
---

## Problem

In the Cluster suite at fddf6b058 (ticket 584's rebased branch, under
Cluster's lock from 04:00 on 2027-01-02, width 28), `shard-move`
failed its control:

```text
not ok - shard move: ... liveness or a control (gates: base + k ×
  7199 ms + hops × 3830 ms; probe too sparse: 1220 samples put the
  bound a commit between 5608 ms and 11651 ms (ρ's 2σ band), not known
  to a factor of 2 (ρ 0.97, h 118.7 ms, C 8.4 commits/s, ...))
  AssertionError: the control: no actor's call moved to r2
```

Its one alone run through the runner, in a tree at the same commit
with ticket 584's draft (which touches only a test hook that
`shard-move` does not set), passed in 19.7 s at ρ 0.48, C 58.5
commits/s.

Filed as held by no open ticket: ticket 123, which saw `shard-move`'s
control fail under disk load (17 calls with no element), is closed,
and no ticket's text named "no actor's call moved to r2". It is held,
though: see the log.

Kept in `code/shem-cluster/evidence/ticket-636/`:
`shard-move-suite.log.gz` (the suite's output for the file) and
`shard-move-alone.log.gz` (the alone run's).

## Unverified

- Whether r2 took no shard within the control's wait, or took shards
  whose calls had ended before the move. The output names neither.
- Whether the control's wait is a fixed time or judged by progress.
  The gates printed a probe too sparse to give a bound, which suggests
  the check had no verdict on liveness, yet it failed as a control.

## To do

- Read `test/shard-move.ts`'s control (line 107 of the built file) and
  find what it waits on. If it waits a fixed time, judge it by
  progress (r2's own lock rows), per the no-sleeps rule. If the probe
  was too sparse for a verdict, say so as a harness error, not as a
  failure.

## Log

- 2027-01-02: filed by agent-a19f, from ticket 584's Cluster suite:
  a failure in code 584's change may reach, with a cause no open
  ticket holds, which passed alone.
- 2027-01-02: closed as a duplicate of ticket 105, on the coordinator's
  direction. 509's landing (commit message) named the same failure
  under 105 ("shard-move's control at a saturated file, rho 0.93"). The
  words and the load are the same: "the control: no actor's call moved
  to r2" at ρ 0.93 in three suites earlier today (509's among them) and
  at ρ 0.97 in 584's. 105's text did not record the case, so it now
  does, with the four runs. The To do above moves to 105.
