---
id: 505
title: "Cluster: a refused Ended write may let a run again answer a caller's record that heard its end"
state: closed
kind: bug
area: [provider-cluster]
assignee: agent-459
created: 2027-01-01
updated: 2027-01-01
decisions: []
resolution: fixed
closed_by: agent-459
---

## Problem

Found under ticket 500, unverified. A call one per key records its end
in its function's table (`Ended`) before the end goes to its caller. If
the store refuses that write (`recordThenEnd`, `src/shem-cluster.ts`),
the caller's record hears an `Unconfirmed` end, and the table still
marks the key as running at the call's entity. Suppose the runner then
dies before the call's `Run` is answered. The `Run` is delivered again,
and its claim finds the key marked at its own entity. The `Claim`
handler answers `new` for a call safe to repeat, and the call runs
again. That run's answers go to a record that holds the end and drops
them (`Complete`, `head.end`), so nothing stops it, as in ticket 477.

## Expected

A run again whose caller's record heard the end is stopped, or does not
start.

## Plan

- Refuse the table's `Ended` write once (`refuseWrite`, as CFT9 does),
  then kill the runner before the `Run` is answered. See whether the
  call runs again, and whether that run is stopped.

## Done when

- Either a test shows it cannot happen, or the run is stopped or not
  started, with a test that fails first and a mutant caught.

## Log

- 2027-01-01: filed by agent-459 from ticket 500.
- 2027-01-01: agent-459: it happens, and is fixed. RAE3
  (`test/run-after-refused-end.ts`, new) refuses every write of the
  function's table that records an end, in each process
  (`test/refuse-ended.ts`, the provider's `refuseWrite` hook, now given
  the value written; `T27_REFUSE_ENDED` in `ticket27-runner.ts`). A
  runner then kills itself right after the commit that saves a run's
  `Unconfirmed` end toward its caller's record. On main, the `Run`
  delivered again ran the call again on a survivor, and that run held
  unheard: 3 of 3 runs failed ("a run again after its caller's record
  heard its end was not stopped", e5, e8; one run failed its control
  when two ends were saved in r1's last commit, and the control now
  takes each). A caller's record now stops the run of an element that
  comes after it heard its end, or after it was collected, as it stops
  a later run (`Complete`, an `Input` end handed over before the
  element is dropped; a run already over ignores it). With the fix,
  3 of 3 runs through the runner passed, each run again stopped, and
  RAE1 and RAE2 still pass. Mutant `late-run-unstopped`
  (`run-after-end-mutants.mjs`) drops the stop; the batch catches it,
  failing exactly RAE3's liveness.
