---
id: 582
title: "Cluster's SR1 misses the shard's release between two looks and waits with no bound"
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

`code/shem-cluster/test/self-retake.ts` (SR1) holds back a runner's
lock operations until its lock has lapsed. It then waits for the
runner to let the shard go and take it back:

```ts
for (;;) {
  const l = lock()
  if (l === undefined) gone = true
  if (l?.address === ME && gone) break
  yield* tick
}
```

It knows the shard was let go only if one of its looks finds no lock
row. If the runner lets the shard go and takes it back between two
looks, `gone` is never set. The loop then runs with no bound, and
nothing else ends it: its progress guard (`STALLED`) comes only after
it.

## Evidence

From 505's Cluster suite, 2027-01-01, with the mutant batch's
`parked-forgotten` mutant. The output is kept in
`code/shem-cluster/evidence/ticket-582/`:
`parked-forgotten.out.gz`, and the same batch's control,
`control-sr.out.gz`.

- The harness killed the mutant run at its fixed 600 s ("timed out
  after 600000 ms"), so the mutant got no verdict. Alone on the same
  tree, it was caught exactly ("did not go on").
- The run was neither slow but progressing, nor held by the mutant.
  At 10887 ms the lock was 9 s old. The next look, at 11015 ms, found
  it held again by the same runner, 0 s old. No look in between found
  it absent.
- From then until 599166 ms, SR1 printed "let go: the lock
  localhost:28324 0 s old" and then "1 s old", in turn, about 1190
  times. That is the runner's refresh renewing the lock it held again.
  "parked" went from 1 to 0 at 330 s. It never printed "the shard
  taken back" or a "reading:" line.
- In the control, a look at 10547 ms found "the lock none", and the
  shard was taken back 21 ms later.
- The runner's stderr says its lease lapsed at 00:23:31 UTC, and "they
  are released". So the release happened; the check did not see it.

## Notes

The wait should be told by order, not by a look landing in a window:

- One way is to record that the runner let the shard go, from a mark
  the provider keeps or from the lock row's take, which differs from a
  refresh of the same row.
- Another is to judge it by the lease lapse the runner reports.

The wait also needs a progress guard, as the reading loop has. The
batch's fixed 600 s is then a guard only, never reached while the run
makes progress.

## Log

- 2027-01-01: agent-459: fixed in the check, with the signal the
  provider already gives. The lock row tells no take from a refresh: a
  refresh rewrites `acquired_at`. The shard's fencing generation
  (`shem_fence.gen`) does: the take after the lapse moves it on in the
  lock's transaction, and a refresh never does.
  - SR1's scenario is now `test/self-retake-run.ts`, run by
    `self-retake.ts` (SR1) and by the new `self-retake-order.ts` (SR2).
  - A take back is told when a look found no lock row, or when the
    runner holds the shard at a later generation than the one it held.
  - The wait is judged by progress: the row's holder and generation.
    It fails "was not seen taken back" once neither changes for
    `STALLED` (60 s), so the mutant harness's 600 s is only a guard.
  - SR2 forces the other path by order, not time. It makes no look at
    the lock row until the generation has moved, so the release and the
    take back both come between two looks.
  - Both passed through the runner. SR1 saw "the lock none", then
    generation 2 (held at 1). SR2 saw the lock first at generation 2.
  - Fail-first: mutant `no-row-only` (`self-retake-mutants.mjs`) tells
    a take back only by a row found gone, as before. It fails exactly
    SR2, "the shard was not seen taken back". `parked-forgotten` still
    fails exactly SR1, and both controls pass.
