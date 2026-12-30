---
id: 320
title: "Cluster: mid-call-bound's MCB2 call ends at its bound before its runner is killed"
state: open
kind: test
area: [provider-cluster, tests]
assignee: unassigned
created: 2026-12-29
updated: 2026-12-30
decisions: [867]
resolution: null
closed_by: null
---

## Problem

mid-call-bound's MCB2 failed "it ended before its runner was killed" in
six full Cluster runs from 2026-12-24 to 2026-12-29, five of them runs
of main as it was (in `/Users/john/.tmp/agent-a823-logs`:
`cluster-test2.log`, `cluster-base-full.log`, `dbl-base/run.log`,
`two2/base.log` and `stA2-test.log`) and the sixth ticket 142's
landing run `t142/s142n/cluster-test.log` (2026-12-29 09:31), where it
held 142's verdict as a failure outside the known-fail list. Every
other check of the call passed: it ended Unavailable, Unconfirmed, ran,
its detail naming the mid-call bound (6 s).

MCB2 starts a call that sends no element, waits up to 30 s for its
record to open, makes a probe call, and only then kills the runner. The
call's mid-call bound of 6 s runs from the start's news. So when opening
the record and the probe together take more than 6 s, the bound fires
while the runner still lives, and the call ends as the check expects,
but before the kill. Inference, not yet checked: nothing bounds the
time from the start to the kill below 6 s, so the check races its own
bound under load.

## Expected

The kill comes within a bound derived from the call's mid-call bound,
term by term (the wait for the record and the probe's lag each counted),
or the check judges the call's end against the bound from the start's
news, not against the kill; and a run where that ordering cannot be met
says so by name (a control), not as MCB2's failure.

## Plan

1. Measure, under load, the gap from the call's record opening to the
   runner's kill (the probe's lag and the kill's own time each
   recorded), in the full suite's runs.
2. Derive that gap term by term and make the test kill the runner
   within it, before the 6 s mid-call bound can fire; a run that cannot
   reach the kill within it says so by name, as a control.
3. MCB1's control, a fixed 30 s wait for the call's first element
   (`300 × sleep(100)`), derived term by term from the path the first
   element takes (the call's save, its claim, the child's run, the
   element's way back), with the storage's measured terms, as the gates
   are (`gates.ts`).
4. A child runner's log kept when its check fails, not deleted with the
   test's temp folder, and its path said in the failure: the next such
   failure shows the child's own lines.

## Log

- 2026-12-29: filed from ticket 142's landing run s142n, which held on
  it; listed in the Cluster known-fail list by its words under this
  ticket until it is fixed (decision 867).
- 2026-12-30: MCB1 failed in s314o, "the control: the call had no
  element in 30 s (it ended undefined)", at the start of a machine-wide
  storage stall (six files' processes logged the shard lock storage
  unhealthy from 23:24:35.590 to 23:24:38.441); 314's changes are not on
  its path (its function takes no input), and it passed 20 of 20 on 314
  and 20 of 20 on main. Listed under ticket 85 by its words; its bound and
  the child's log are items 3 and 4 here (the coordinator).
