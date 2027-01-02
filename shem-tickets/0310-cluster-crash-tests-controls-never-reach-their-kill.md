---
id: 310
title: "Cluster: the crash tests' controls never reach their kill point, so the run they test never happens"
state: open
kind: test
area: [provider-cluster, tests]
assignee: agent-ae3e45c1ff0b4a32a
created: 2026-12-28
updated: 2027-01-01
decisions: [867, 1092]
resolution: null
closed_by: null
---

## Problem

In the 28 full Cluster runs kept from 2026-12-24 23:57 to 2026-12-28
19:01 (in `/Users/john/.tmp`: `t126-logs`, `t127` and
`agent-a823-logs`): ticket30 failed in 28, 27 of them with "the control:
r1 did not die after refusing an actor's end (still running)".
ticket27-end's control failed with "r1 did not die at a run's end (still
running)" 10 times and "no call heard every element of its run on r1
before r1 died at a run's end" 7 times. ticket31's control failed with
"r1 never died after saving a turn that heard a later run" and "no call
ran again", and audit4-end-kill's with "no child refused a run's end" 4
times. Each test kills a runner at a chosen point; its control checks
that the point was reached, and it was not.

**Class:** pending the isolated run. Each file is run alone on an idle
machine, one build of main, right after ticket 143 lands (`iso1.sh`). A
file that fails alone is a real bug; one that passes alone is load.

## Expected

Each control reaches its kill point in every run, so each test tests the
crash it names.

## Plan

Find, per test, why the runner never reaches its kill point (the hook
not hit, or hit after the control's wait) and fix the hook or the wait.

## Done when

- No control fails in ticket30, ticket27-end, ticket31 or
  audit4-end-kill across full runs.

## Log

- 2026-12-28: filed with Cluster's converted known-fail list (decision
  867), which lists each of its ways by its words until it is fixed.
- 2026-12-30: a related way, filed as ticket 407: ticket27's control found
  no call ran on a child runner under saturated storage (t315-land16).
- 2027-01-01: the four tests' kills already go by order: ticket27-runner's
  statement hooks (`T27_KILL_*`) each match a semantic event. In the kept
  output since 12-31 (34 failures of ticket30 and ticket27-end), 33 are
  liveness ("storage saturated", or "no verdict, probe too sparse": ticket
  457's), and one is a control (ticket30's "r1 did not die after refusing
  an actor's end", 12-31 20:23): r1 met no refusal, a routing
  precondition, not the kill's timing. ticket31's 8 failures are never its
  control.
- 2027-01-01: group-crash's part, its own mechanism, done (decision 1092).
  It kills at the Nth call into `node:sqlite`, and its two timed
  workloads varied their calls with the clock: a holder let the lock go
  after 30 ms, and members were interrupted 0, 1 and 2 ms after they were
  made. About 6% of their runs went unkilled (25 of 414 and 25 of 430 on
  b307ad562's base), and the control failed on its 5% rate. Now the holder
  lets go once the workload has made `tries` refused `BEGIN`s (`held1`,
  `held2`), and each member is interrupted at a point it reaches in order
  (`INTERRUPTS`: queued, given, after its first statement, awaiting its
  group's commit; the provider's test hooks `asked` and `grouped`, new,
  with `conn` and `statement`). Four workloads (`interrupt0` to
  `interrupt3`) give each of six members each point once. A run's calls
  no longer vary with the clock (two runs of each workload made the same
  calls), the 5% rate is gone, and the coverage fails the check for any
  class not met in its workload's run with no fault. On main's provider,
  with no `asked` or `grouped` hook, it fails ("interrupt2 w4 queued was
  not met", and two more). Mutants `asked-untold` and `grouped-untold`
  (`test/group-crash-mutants.mjs`).
- 2027-01-01: Cluster's npm test and properties on it, under the
  lock. npm test failed no file it reaches: LP1 (main's fix, 2bc2f5245,
  came after its base), store-busy's SB-4 and gates-derive's GD2
  (known), ticket30 (no verdict) and ticket32's T32-10, each passing
  alone. Properties failed group-crash: every kill run of `held1` and
  `held2` was "the child hung". The lock holder, the child's own child,
  waited for a release that never came once the child was killed at a
  call, holding the file's lock and the stderr it inherited, so
  `spawnSync` waited out its 60 s. The holder now ends once its parent is
  gone, and its stderr is a pipe of its own, forwarded. Fail-first: a
  kill run (`held1` at 1, `held2` at 5) of the old child timed out at
  60 s, of the fixed one ended in 736 and 701 ms.
- 2027-01-01: the offline rows on the rebased branch passed but for
  group-crash's `interrupt1, fault at 18`: w10 answered ok and not in
  the file, `final` missing, w4, w5 and w11 refused as nested. A real
  bug, not the test's: filed and fixed as ticket 554 (decision 1184),
  on this branch before this ticket's commits. The child's fault is
  now the faithful one, 554's: the provider's hook answers a failed
  `COMMIT` from the worker, in flight, in its turn (the child's code is
  unchanged, its description says so). On 554's build `interrupt1,
  fault at 18` runs 3 of 3 alike: heard ok w9, w0, w2, w5, w10,
  refused w6 unique; rows taken, w0, w2, w4, w5, w10 and `final`.
