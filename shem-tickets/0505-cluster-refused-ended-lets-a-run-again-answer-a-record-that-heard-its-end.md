---
id: 505
title: "Cluster: a refused Ended write may let a run again answer a caller's record that heard its end"
state: open
kind: bug
area: [provider-cluster]
assignee: unassigned
created: 2027-01-01
updated: 2027-01-01
decisions: []
resolution: null
closed_by: null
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
