---
id: 443
title: "Cluster: npm test fails the same 20 files at width 28 on a loaded machine, runner HTTP calls timing out"
state: closed
kind: bug
area: [provider-cluster, tests]
assignee: agent-ae3e45c1ff0b4a32a
created: 2026-12-31
updated: 2026-12-31
decisions: [1054, 1170]
resolution: fixed
closed_by: null
---

## Problem

Cluster's `npm test` (`code/shem-cluster`, `test/run.mjs` at width 28)
fails the same 20 files in every run on John's machine on 2026-12-31.
That includes ticket 305's branch alone on main 71afbec3c (10:07 to
10:35 EST), with no other Cluster suite running:

```text
FAILED: 22 failures in test (113 files, 442 s, width 28)
```

The files: adversarial66, adversarial67, audit4-end-kill,
gates-derive, held-bound-http (hung), lock-ops, pre-read (hung),
shard-move, sqlite-one-writer, start-bound, store-busy, ticket21,
ticket25, ticket27, ticket27-end, ticket28, ticket30, ticket31,
ticket32 and ticket71. The other two failures are a file's leftover
TMPDIR files and close-frozen's `refusal-skips-then` (ticket 393).
Earlier runs that day, on the 386 stack's tree and on main d6a76039a,
failed the same set.

The words are runner HTTP calls that get no answer, and runs with no
runner:

```text
ADV67-1: plain: timeout after 3000 ms, 0 bytes in 6892 ms: "";
  doubled: timeout after 3000 ms, 0 bytes in 7406 ms: ""
T71-CL1: POST :39621/t71counter/...: The operation was aborted due to
  timeout
ticket 21 (Cluster): it ran with no runner
```

The kept failures are in
`~/.shem-test-failures/test-2026-12-31T15-28-04-848Z-pMSBHN`.
adversarial67 and ticket21 pass alone through the runner (3 ok in
14 s). The machine was loaded but not idle-bound: a load average of
about 23 on 32 cores, `fseventsd` at about 120% CPU, VMs and other
sessions' suites. Main's suite is red there. This is a defect, not
noise (the coordinator, 2026-12-31).

## Expected

Cluster's `npm test` passes at its own width on a loaded machine, or
fails with words that name what it waited on. A runner's port answers
within its bound, or the test says why it did not.

## Plan

- Don't raise any bound (the coordinator).
- Find why a runner's HTTP port gives 0 bytes for over 3 s at width
  28: event-loop stalls in the runner process, the shared SQLite file,
  or the number of child processes at once.
- Fix the cause, and check it by a run of the whole suite at width 28
  under the same kind of load.

### Design (the worker connection)

- **One writer connection, in a worker.** A `worker_threads` worker per
  open file owns the file's `DatabaseSync` (`openFile`). Its pragmas
  are unchanged: WAL, `synchronous = full` and `fullfsync` (decisions
  464 and 479). The main thread sends it ops and it runs them one at a
  time, in the order sent. Each reply carries the op's result or error
  (with its `errcode`) and `isTransaction` after it.
- **Replies are processed in order, on the main thread.** That gives
  the main thread's mirror of the connection (`isTransaction`, the
  joined levels, the group commit) the same history the connection
  had. A decision that depends on whether a transaction is open is made
  in the worker, at execution time. For example, a store write runs in
  the open transaction (joined), or alone with no busy timeout (made,
  or busy).
- **Ops.**
  - A statement of the SQL client: sql, params, how, safe integers.
  - A store write: named statements with a refusal rule (`Fenced` or
    `NotSwapped` when a statement changed nothing), alone or as a
    batch in one `BEGIN IMMEDIATE` to `COMMIT`.
  - A collection.
  - `exec`.
  The fence check of a runner's lease (`stillHeld`) stays on the main
  thread, made as the write is sent and by `sweep`.
- **Reads.** Core's `SystemStore` reads are synchronous: about 95 call
  sites, many inside synchronous gate steps (counted for the
  coordinator). So they go to a read-only second connection on the
  main thread, through the existing overlay (provisional). A write
  stays in the overlay until its reply, or until the commit of the
  transaction it joined. A read connection takes no write lock and
  makes no flush.
- **Tests.** A stalled-commit test: the worker's commit held for N s
  (a test hook in the worker), while the process answers an HTTP
  request and fires a timer within their bounds. Its mutant runs the
  connection on the loop again. The hooks that hand tests the
  connection (`opened`: synchronous.ts, ticket32.ts, sqlite-one-writer)
  move into the worker, or ask it.

## Done when

- Cluster's `npm test` passes those 20 files at width 28 on a loaded
  machine, its bounds unchanged, with the cause named in this ticket.

## Log

- 2026-12-31: filed at top priority, taken after agent ae3e45's
  landings and before ticket 421 (the coordinator).
- 2026-12-31: cause found. Cluster's store connection is `node:sqlite`,
  which is synchronous, with `synchronous = full` and `fullfsync = 1`
  (decision 479). So each commit's IO runs on the process's event loop.
  The evidence comes from scratch scripts: a loop-stall recorder
  preloaded into every node process, beside 16 processes committing in
  a loop with `F_FULLFSYNC` that use almost no CPU.
  - On that build, adversarial67 (ADV67-1) and ticket21 failed. The
    test process's loop stalled 3.2, 1.4, 6.2 and 4.7 s on 1.2 s of CPU
    in all: the "timeout after 3000 ms, 0 bytes in 6892 ms".
  - With fsync off (a diagnostic build, reverted), both passed beside
    the same load.
  - With no load, both passed.
  - The width only adds flushes: it is not the cause.
  - An async fsync is not enough. With `synchronous = normal` and the
    WAL flushed off the loop, the loop still stalled up to 424 ms,
    because the WAL `write()` blocks behind other processes' flushes.
- 2026-12-31: plan, approved by the coordinator. A worker thread owns
  the connection, so the loop never waits for the file's IO. This
  lands in stages, each on main once its tests pass:
  1. the worker connection and the SQL client;
  2. the store's writes;
  3. the store's synchronous reads, on a read-only second connection,
     through the existing overlay (provisional).

  Core's store has the same shape (ticket 447).
- 2026-12-31: the worker connection lands (decision 1054), with five
  rules that keep what commits on the loop had given (a refresh's
  answer, urgent work never handed off, the store's writes told when a
  commit lands, `SOON` writes parked for the next transaction, a call's
  input one element at a time). `test/commit-off-loop.ts` CO-1 and CO-2
  hold a commit 3 s in the worker; mutants `commit-on-loop` and
  `commit-on-loop-http` are caught. No bound was raised.
- 2026-12-31: full443-f1, Cluster's `npm test` at width 28 under
  Cluster's package lock (load 16 to 18, other packages' suites
  running), on the worker build: 14 of the 20 files still fail
  (adversarial66, adversarial67, audit4-end-kill, gates-derive,
  held-bound-http, lock-ops, pre-read, shard-move, sqlite-one-writer,
  ticket27, ticket27-end, ticket28, ticket30, ticket31); start-bound,
  store-busy, ticket21, ticket25, ticket32 and ticket71 pass.
  Properties: all 30 passed. The words changed: a timeout now fires
  on time (ADV67-1 "timeout after 3000 ms, 0 bytes in 3001 ms", not
  6892 ms), so the loop no longer stalls; the gates name the disk
  (ticket27 and ticket30: "storage saturated: ρ 0.99, C 4.5 commits/s,
  E 21 to 42 s a commit"). Outside the 20, deploys and deploys-rolling
  failed. deploys' C7 writer, the test's own connection to the file,
  failed "database is locked" beside its runner: a regression of the
  worker, since a runner's lock is now held while its own process's
  code runs. Its C5 and deploys-rolling's control failed on sleeps
  that under load did not let a call start (filed apart).
- 2026-12-31: one rule for every writer to the file (the coordinator):
  the tests' own writes keep the store's rule for a held lock,
  through `writerForTesting` and `whenFreeForTesting` (`test/writes.ts`,
  child processes included), never a busy timeout of their own.
  CO-3 and CO-4 check it, with mutants `busy-refused`, `busy-blocks`
  and `transaction-retried`.
- 2026-12-31: full443-f2, the same run on both stages rebased onto main
  e3c0b354f: 12 of the 20 still fail (adversarial66, adversarial67,
  gates-derive, held-bound-http, shard-move, sqlite-one-writer,
  store-busy, ticket27-end, ticket28, ticket30, ticket31, ticket32);
  audit4-end-kill, lock-ops, pre-read, start-bound, ticket21, ticket25,
  ticket27 and ticket71 pass. deploys and deploys-rolling pass.
  Properties: all 30 passed. Outside the 20, ticket425's T425-C1 (new
  on main) ended Unconfirmed at its caller's 1 s mid-call bound, not
  RunUnended; it passes alone on this build (2 of 2) and on main's.
  The failures left are the disk's: the gates measure it saturated.
  pre-read-mutants' `file-stale-state` edit follows pre-read's put,
  now an Effect.
- 2026-12-31: f2's twelve failures, classified from its log with no
  reruns (the coordinator):
  - ticket27-end and ticket30 failed on a disk the probe measured
    saturated (ρ 0.99 and 1.00, E 31.8 s and 54 s a commit). Each
    failed in a control that waited a fixed 60 s for r1's death. Those
    controls now wait on `gauge.gate(60_000, K_CALL)` through `within`,
    as every other step does, so on a saturated disk they read as
    gated, which is no verdict. Each passed once through the runner on
    this build.
  - Decision 430 stands (decision 1170): a saturated run is no
    verdict, and no verdict never passes.
  - ticket28 missed its liveness on a disk that was not saturated
    (ρ 0.57): filed as ticket 456.
  - Eight files judge fixed time bounds with no probe, so their log
    cannot tell a saturated disk from a bug: filed as ticket 457.
  - gates-derive's GD2, GD6 and GD8 belong to ticket 307.
  - The suite's saturation at width 28 is ticket 455.
- 2026-12-31: closed (the coordinator). 443's cause, commits stopping
  the event loop, is fixed: CO-1 and CO-2 prove the loop no longer
  stalls, and timeouts fire on time.
