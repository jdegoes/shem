---
id: 552
title: "Cluster's ticket27 app holds a legitimate run again forever, so its caller never hears an end"
state: closed
kind: bug
area: [shem-cluster, tests]
assignee: agent-459
created: 2027-01-01
updated: 2027-01-01
decisions: []
resolution: fixed
closed_by: agent-459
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

## Log

- 2027-01-01: agent-459: fixed in the checks, the app's hold kept.
  - `test/held-again.ts`'s `endOrHeld` is used by RAE1, RAE2 and RAE3.
    It consumes a call until it ends, or until its caller has heard
    every element of one run, in order, each once, and nothing else,
    with that run recorded as a run again of the call and `holding`.
    Such a call is cut there and judged `interrupted`, never a result.
    The verdict is told by the order of what was recorded and heard,
    with no time bound. A run again whose caller heard an earlier
    run's element is never cut, so ticket 31's and RAE1 to RAE3's use
    of the hold stands.
  - Each check prints the calls it cut.
  - New HA1 (`test/run-again-unheard.ts`, liveness phase) forces the
    shape by order. `r1` dies (SIGKILL) as its first run starts,
    recorded but before it gives anything (`T27_KILL_AT_START=1` in
    `ticket27-app.ts`). That call's caller hears only its run again.
    HA1 checks that every call is answered by its deadline, and that
    only that call is cut.
  - Fail-first: mutant `held-not-cut` (`held-again-mutants.mjs`, in
    Cluster's `test:steps`) is the check before the fix. It fails
    exactly HA1's liveness: "e3 was not answered: gated" after its run
    again's six elements. Unmutated, HA1 passes: e0 was cut at
    `r0:549fd3a0`, and every other call ended with a result.
- 2027-01-01: agent-459: landed with 505 (72ce33c5f, 4abb3e9e7) on one
  Cluster suite over both. A correction to 4abb3e9e7's message: the
  call cut in that suite, e23 at `r2:f1e0e30a`, was HA1's forced case
  (`run-again-unheard`), not RAE2's. RAE1, RAE2 and RAE3 cut none.
