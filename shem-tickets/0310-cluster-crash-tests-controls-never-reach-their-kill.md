---
id: 310
title: "Cluster: the crash tests' controls never reach their kill point, so the run they test never happens"
state: closed
kind: test
area: [provider-cluster, tests]
assignee: agent-ae3e45c1ff0b4a32a
created: 2026-12-28
updated: 2027-01-02
decisions: [867, 1092, 1411]
resolution: "fixed: ticket30 checks, before any call, that a call's actor is on a shard r1 holds, a harness error if none; the controls' waits are gates since ticket 443"
closed_by: agent-ae3e45c1ff0b4a32a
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

- ticket30's routing precondition is found, and its control forces it:
  by a latch, or by a check that it holds before the test goes on,
  failing as a harness error that names it. So the control cannot pass
  or fail by the luck of routing (the coordinator, 2027-01-02; before,
  "no control fails ... across full runs", a close by the failure not
  showing).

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
- 2027-01-02: group-crash's part landed on main (7962a1df3 to
  2bdfce192, after ticket 554's 66c55496f). In that landing's Cluster
  npm test no control of the four failed: ticket27 and ticket27-end
  failed on liveness ("no verdict, probe too sparse", ticket 593's,
  fixed by decision 1404); ticket30, ticket31 and audit4-end-kill
  passed.
- 2027-01-02: ticket30's precondition, found by reading the test and
  measuring it. r1's hook (`T27_KILL_AFTER_REPLY`, `ticket27-runner.ts`)
  refuses the `Complete` an actor it hosts sends to its caller's
  `ShemCall`, so the kill point needs at least one of the 24 calls'
  actors on a shard r1 holds. Once the runners share the shards, a probe
  of the owners put 9 of the 24 on r1 in one run and 7 in the next: the
  route held, but nothing made sure of it. Every kept control failure
  (147, in the agents' logs to 12-31 15:22) is the form from before
  ticket 443 ("still running": a fixed wait); in the newest kept one the
  storage was saturated (ρ 1.00, E 54 s a commit) and r1's log shows
  only that it listened, so no call reached it in the wait. None is kept
  since 443 made the wait a gate (12-31 15:42). This log's earlier
  reading of one as a routing miss was an inference the logs do not
  bear out.
- 2027-01-02: fixed (decision 1411). Once the shards are shared and
  before any call, ticket30 counts the calls' actors on r1's shards and
  prints them; none is a harness error naming it ("the harness: none of
  the 24 calls' actors is on a shard r1 ... holds"). Through the runner,
  ok, both its checks ("7 of the 24 calls' actors are on r1's
  shards"). Fail-first: the built check pointed at an address that holds
  no shard fails with the harness error. Evidence in `code/shem-cluster/evidence/ticket-310/`:
  the probe, the check's run, the fail-first, and the pre-443 failure
  under saturated storage.
