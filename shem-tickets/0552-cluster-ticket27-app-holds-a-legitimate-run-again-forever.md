---
id: 552
title: "Cluster's ticket27 app holds a legitimate run again forever, so its caller never hears an end"
state: open
kind: bug
area: [shem-cluster, tests]
assignee: agent-459
created: 2027-01-01
updated: 2027-01-01
decisions: []
---

## Problem

`code/shem-cluster/test/ticket27-app.ts` records each run of
`t27stream` when `T27_RUNS_DB` is set. A run of a call that already
has a recorded run is a "run again". After its elements it holds
(`holding`) until it is stopped, and never ends on its own. That lets
a check see a later run that should have been stopped and was not
(ticket 31, RAE1 to RAE3).

A run again is also what a caller rightly hears when the call's first
run died with its runner before the caller heard anything of it. The
`Run` is delivered again, runs on another runner, and the caller
hears that run as its only one. The app holds it after its elements,
so the caller never hears its end. Every check that judges the
liveness of all its forwarded calls then misses.

## Evidence

505's Cluster suite on 0e842a65c (2027-01-01, load near 38, ρ 0.47,
not saturated), RAE3 in `test/run-after-refused-end.ts`:

- e23 heard `r2:d4e3362a:1` to `:6`, then nothing. Its call record was
  `count: 6`, with every element from run 2 (`#r2#`) and no end.
- The runs table had `r2:d4e3362a (again) holding`.
- The call's `Run` (shard `default:198`) was read again by r2 at
  19:20:51 UTC, just after r1 died.
- e23 was gated at 131 s, against a 67 s deadline.
- Safety held. Only liveness missed.

505's change acts only on a record that heard its end, and e23's had
none. RAE3 passed alone four times on that tree (ρ 0.70 to 0.79). The
shape needs r1 to die while a call's `Run` is read but none of its
answers has been heard, which load makes more likely.

RAE1 and RAE2 (`run-after-end.ts`, `run-after-end-keyed.ts`) watch
every forwarded call the same way. They share the exposure
(inference, not seen failing this way).

## Notes

A fix must not weaken ticket 31's check, which relies on a run again
whose earlier run was cut off mid-run holding until it is stopped.
One candidate: the app holds a run again only when no caller could
rightly hear it. That would be when an earlier run of the call has
ended, or its elements were heard. Otherwise the checks would judge
liveness only over calls whose run the app does not hold.
