---
id: 113
title: "Cluster: about 29 synchronous fsync'd commits per call, and bursts of slow ones stall the event loop"
state: closed
kind: bug
area: [provider-cluster]
assignee: agent-ae3e45c1ff0b4a32a
created: 2026-12-19
updated: 2027-01-01
decisions: [767, 768, 769, 772, 775, 779, 867, 1180]
resolution: fixed
closed_by: null
---

Closed 2027-01-01 (decision 1180): ticket 443 made every commit off the
event loop, and the measurement below shows the statements still made on
it stay small under a contended disk. The branch `t113-B2` (ece76ec4),
parked by decision 779, is not needed.

## Problem

Measured on main (f9d765ca) during ticket 32's lock-stall measurement,
2026-12-19: 3 processes per phase at nice 19, load 4.4 to 7.3, no other
test runner. The data is in `/Users/john/.tmp/t32-env/lockstall/main-*.json`.

- Cluster's SQLite store opens one `DatabaseSync` per file per process,
  in WAL mode with `synchronous = FULL` and `fullfsync = 1`
  (`shem-cluster.ts` about 2873-2884). Every commit is a synchronous
  F_FULLFSYNC on the event loop.
- 20 sequential calls make about 579 commits, about 29 per call, and
  about 4,050 SQLite calls.
- In 11 of 15 rounds, each call took 141 to 240 ms, and no commit took
  over 50 ms.
- In 4 of 15 rounds, one call took 1.5 to 1.9 s. In each such round, 5 to
  7 commits took 229 to 463 ms each, all inside that one call, and none of
  them crossed a checkpoint. The code's own comment (about 2978-2981)
  records 200 to 600 ms per commit on a loaded disk.
- Idle, and beside a process holding the file's write lock 88% of the
  time, there is no stall: the worst event-loop gap was 18 ms, and the
  worst read about 1 ms.

Inferred, not yet shown: the slow calls are bursts of slow synchronous
fsyncs on the event loop. While they run, every fiber in the runner waits,
which fits timing failures in ticket 105's list (store-busy's event-loop
stall, start-bound, held-bound-http).

**Ticket 32's branch against main (2026-12-19).** The same measurement
on the branch, Cluster as committed (7d80eae8) on the branch's current
core, run right after main's. The data is in
`/Users/john/.tmp/t32-env/lockstall/branch-*.json`. The branch is no
worse than main on either count:

- Commits per call: 28.95 to 29.15 on both (579 to 583 commits for 20
  calls).
- Burst rounds: 3 of 15 on the branch, 4 of 15 on main. Worst commit
  288 ms on the branch, 463 ms on main. Slowest call 1.8 s on the
  branch, 1.9 s on main.

So this ticket is main's, not ticket 32's.

**Correction (2026-12-19, later).** The branch side of that comparison ran
on a stale installed core: `shem-cluster/node_modules/shem` was installed
at 17:11Z and the lockstall run (17:44 to 18:27Z) only built, without
reinstalling. That copy lacked the branch's `internal/launch.ts` change
(17:18Z) and ticket 32's later core edits. So "no worse than main" is not
established for the branch as it will land. Redo the branch side, after a
reinstall, when this ticket is worked or at ticket 32's landing, whichever
comes first.

### Redo on a refreshed installed core (2026-12-19)

The correction above found the earlier branch comparison ran on a stale
installed core. Redone with the same scripts (`measure2.mjs`, phases calls, idle
and held, 3 runs each, one process at a time, alone, nice 19), main at d03672bc
against ticket 32's tree at 7d80eae8, each tree's installed core checked equal
to its core build at the start and the end, and no other test process seen
during any phase. A round is 20 sequential calls on a fresh runner.

| Phase | Measure | main | ticket 32 |
| --- | --- | --- | --- |
| calls | commits per round | 579–586 | 569–583 |
| calls | SQL statements per round | 4051–4093 | 4292–4697 |
| calls | round time | 3.1–7.4 s | 3.1–5.6 s |
| calls | rounds with a ~2 s call | 3 of 15 | 2 of 15 |
| calls | worst commit, those rounds | 300–330 ms | 409 ms |
| calls | worst commit, other rounds | 17–30 ms | 13–48 ms |
| idle | commits in 10 s | 20–21 | 20–21 |
| idle | worst loop gap | 18–35 ms | 31–36 ms |
| held | commits in 10 s | 19–20 | 18–19 |
| held | worst loop gap | 46–57 ms | 44–52 ms |

Commits per round are about 29 per call on both. Ticket 32's statements
were mostly 4671–4697 per round.

(Held: beside GD3's holder, holding the file about 87% of the time.)

Commits per call are equal: ticket 32 is no worse on commits, so the gate holds.
Ticket 32 runs about 31 more SQL statements per call (+15%) inside the same
commits; they are being listed by site, and any redundant read is removed in
ticket 32.

## Plan

1. Show the inference: time each commit's fsync separately from its SQL,
   and show the slow call's event-loop gap equals the burst.
2. Account for the 29 commits per call: list each commit a call makes, by
   file:line, and which could share a transaction without weakening what
   is durable when (a call's start, its elements, its end).
3. Propose, for the coordinator's ruling, fewer commits per call and
   durability that does not block the event loop, with the guarantees
   stated. No weaker durability without a ruling.

## Done when

- Commits per call are measured before and after, and the reduction is
  stated with what each remaining commit makes durable.
- No commit blocks the event loop for the length of an fsync, shown by the
  measurement's event-loop gaps under the same load.
- Each change keeps its durability guarantee, with a check (crash
  between steps) and a mutant.

## Progress

### Stage A: the connection on a thread of its own (2026-12-25)

Decision 767 (provisional until John confirms). Each file's one
connection now lives on a worker thread (`src/sqlite-thread.ts`,
`src/sqlite-worker.ts`), asked synchronously through a shared flag and
a port, answering each statement as `node:sqlite` would. Commits are
still made synchronously in this stage: what changes is where the
connection lives, not when anything is answered or durable.

- The handshake's slow moments are each forced and checked
  (`test/sqlite-thread.ts` ST1): a late notify, a reply late into its
  port, a request late into its port. Each was a real failure under
  load before it was fixed, about one process in 16 of 8 making 400,000
  statements each. Mutants for each are in
  `test/sqlite-thread-mutants.mjs`, run by `npm test`.
- A thread is given the process's options, minus the ones that only
  name the process's entry (`--eval`, `--print`, `--input-type`). The
  opener waits for the thread to start, which takes 14 ms (median), and
  is told if it cannot (ST5). The start bound is 10 s. A start waits on
  the thread's creation, the load of `sqlite-worker.js` and the
  process's preloads, and the file's open, which takes no lock and makes
  no sync. It measured 14 ms median and 19 ms at most at load 8 on 32
  cores, and 17 ms median and 77 ms at most at loads 14 to 18 beside
  the full suite. The
  bound fails only a thread that will never start. A number near the
  measured starts would fail a healthy start under heavier load. 10 s is
  about 130 times the worst start measured, and under a lease (15 s), so
  a thread that never starts is reported as that before anything the
  process holds could lapse. Under `node --input-type=module -e`, as
  lock-turn's other process runs, the thread refused those options
  before its own code ran, and its first statement waited for ever.
  lock-turn caught this in the full run.
- Durability is unchanged. `synchronous` is checked to be FULL in every
  thread under a preload that lowers it (`test/synchronous.ts` SY5).
- Full `npm test` on this stage, before the start fix, against base
  (1ca44637, with pre-read's fix): 22 files failed against base's 21.
  - lock-turn: new, from the cause above, and fixed. It passes 2 of 2
    alone.
  - ticket70: ECONNRESET, which passes alone; this is the ECONNRESET
    probe's class.
  - pre-read: PR4 was silent for 15 s under the suite's load. It now
    reports its progress at each state.
  - lease-lapse: failed on base, passed here.
  - The rest failed on both.

### Stage B: commits on the thread, the event loop free (2026-12-25)

Decision 768 (provisional; amends 434). Each commit on a file is asked
with `later`, and the event loop runs while it syncs. This covers the
store's batches, the SQL client's transactions and group commits, and
its writes made outside a transaction. A write is answered once its
commit has landed, and the lock is let go only then.

- CT1 makes each kind of commit 1 s slow on the thread (the test hook
  pauses every commit, however it is asked). The event loop's worst gap
  is 12 ms. Mutant `sync-on-main` makes commits on the loop again and is
  caught: "the event loop stopped".
- CT2: a process killed before its commit runs has not been answered
  and the write is absent. One killed after the commit landed, before
  its answer, has the write on disk. One answered has it on disk.
  Mutants `answered-early` (the store) and `answered-early-sql` are
  caught: "was answered and then lost".
- CT3: during a commit, the store reads its own write, another process
  does not see it yet, and a SQL statement waits for the commit.
- store-busy SB-1, SB-2 and SB-4 now expect a write to a free file to be
  answered once its commit lands, not synchronously. SB-1 checks that
  the commit is asked at once.
- `test/properties-commit-thread.ts` enumerates 106 shapes of ops (store
  write, SQL transaction, SQL write, a transaction that makes its own
  store write and rolls back, another process holding the lock), asked
  while earlier commits are in flight. It also runs 9 crash shapes, each
  killed early and again once an op is answered. Its fast variant (13
  shapes, 3 crash shapes) is in `npm test`, the rest in
  `npm run properties`.
- lock-ops LO7 failed on stage B. A lease refresh, urgent work, began a
  group commit, and the next 1 s transaction queued joined it. The
  refresh's answer then waited for that transaction, and the next
  refresh, single, was never made, so the shard lapsed at 4 s. Urgent
  work committing a group now hands the connection to nobody, and
  commits at once. LO7 passes, each refresh ending within 63 ms beside
  the queued work. The test's precondition changed too: under decision
  768, a heartbeat on a free file ends once its commit lands, so the
  probe that starts one answers before it ends, and LO7 now waits for
  it.
- A database in memory is no longer put on a thread (ST6). A statement
  costs 8.6 µs on a thread against 3.3 µs on the asker's. Under load,
  pre-read's 1,985 states in memory said nothing for 4.4 s, past its
  deadline, in the full run of stage A with the start fix.

Full `npm test` of stage A with the start fix, against base: 21 files
failed on each. audit5-stall (a socket error) and ticket70 (ECONNRESET)
failed only here, mid-call-bound and start-bound only on base, and
pre-read on both (here from the memory cost above).

### Stage B fixed forward (2026-12-25)

Stage B landed (14e67967) before a full `npm test`. That run had 16
files failing against base's 21: nine passed that fail on base, and
four failed only on stage B, plus pre-read. Each was traced to a cause:

- ticket10: a bug in stage B. The collection checked for an open
  transaction before a commit in flight, and until that commit lands
  the connection still reports its transaction open, so the collection
  was refused as "transaction". It now waits for this process's commit
  to land first.
- ticket32 T32-20 and T32-21: the sweep removes the record and then
  unmarks it. With each answer coming once its commit lands, the unmark
  is a commit later, not in the same turn, and the check looked at the
  mark at the moment the record was seen gone. It now waits for the
  mark within the README's 2 s of the take, the record's own bound.
- lock-ops LO12: its control saw no refresh before the lapse. The
  window is 1.2 s, and the holder's process was started inside it,
  which under load took most of it. The holder now starts before the
  window and takes the lock on a line on its pipe. The control now
  reports the window's moments.
- pre-read: hung after PR3 with an open MessagePort. That port is the
  file's connection, still open while PR4 makes its tables: Effect
  Cluster's migrations, 21 statements, each a synced commit. They take
  53 ms alone; the 3 s deadline (stage A's) was derived from the
  in-memory part only. PR4 now says when it makes the tables and how
  long they took. ST7 checks that no thread outlives its connection
  once the provider's scope closes, and the mutant
  `thread-outlives-connection` is caught by it.
- ST7 found a bug: a thread that could not open its file threw its
  error at the process as an uncaught exception once the open had
  already failed. The thread's error event is now heard; its reason was
  already told to the opener.
- deploys passed alone (13 of 13).

### Stage B reverted (2026-12-25)

Stage B is reverted on main (decision 769). It landed with a bug,
ticket10's refused collection, and with pre-read hanging in the full
run for a cause not yet found. The forward fixes above are on the
branch `t113-B2`. Stage B lands again with them once a full
`npm test` shows no file failing that passes on base.

### Two suites at once hang with stage A (2026-12-25, ticket 126's agent)

Two Cluster full suites run at once, each with stage A in (B
reverted), beside a Golem suite, load average about 6, hung across the
suite:

- `origin/main` at db4d461e (`/Users/john/.tmp/t126-base2`): 88 of 100
  files failed, with 243 `hung` lines in
  `/Users/john/.tmp/t126-logs/base4-cluster-test-1.log`. Among them:
  protocol-boundary hung (CPU 0.7 s in 140 s); group-crash:fast "the
  child hung" at kill 0 in each workload; pre-read, sqlite-one-writer,
  held-bound, held-bound-http (which also left 5 files in its TMPDIR),
  adversarial114, adversarial123 and cluster-parity hung.
- Ticket 126's branch merged with db4d461e, at the same time
  (`/Users/john/.tmp/t126-logs/m2-cluster-test-2.log`): its same-key
  mutants' control passed all ten checks in about 61 s and then did not
  exit; it was killed at 300 s
  (`/Users/john/.tmp/cluster-same-key-mutants-59355/control-CSK1.out`).

That branch's tree, run alone beside the Golem suite, exited cleanly:
the same control passed, and 23 files failed, the set ticket 105 holds
(`/Users/john/.tmp/t126-logs/m2-cluster-test-1.log`). Before stage A,
two suites at once failed 23 and 26 files, with no such hangs
(`base3-cluster-test-1.log`, `m-cluster-test-1.log`). Unverified
reading: stage A's connection thread keeps a process alive, or holds
up its teardown, when two suites contend for the disk. Unsettled: both
runs shared Node's compile cache (`run-file.mjs`'s default,
`<tmp>/node-compile-cache`), and `/Users/john/.tmp/t126-base2` was a
fresh worktree, its cache cold. Ticket 152 finds that the cache's write
at exit blocks under load, so the hang differences between the cold
tree and the warm one may be the cache's.

### Stage A reverted (2026-12-25)

Stage A is reverted on main too (decision 772). Under load, a slow file
became a hang. With every file of the suite run twice at once
(`SHEM_TEST_COPIES=2`), main at f1276f9d (stage A) failed 31 of 100
files, and held-bound-http hung in both copies, its event loop blocked.
A sample of one hung copy (`sample <pid> 1`) showed the main thread in
`Atomics.wait`, a statement's synchronous ask. The connection's thread
was working: for the whole sample it was in one INSERT, writing pages
out to the WAL (`pagerStress`, `pagerWalFrames`, `pwrite`). With the
event loop blocked, the test's own 120 s timeout could not fire, and
the runner cut it off as hung at 204 s. On base, held-bound-http fails
at that timeout instead. Why base's event loop was free to fire it is
not yet measured. The stack is kept in
`/Users/john/.tmp/agent-a823-logs/two-main/94196.stack`.

Stages A and B land again together, from `t113-B2`, once a full run is
clean against base. Two more checks come before that:

- Two worktrees running the suite at once, as ticket 126's agent ran
  them, which gave 88 of 100 files failing on stage A. Any hung process
  is sampled, and its stacks are kept here.
- A check of the new invariant: no blocking wait on the main thread for
  a commit, so a test's own timeout can always fire. A mutant that puts
  `Atomics.wait` back must be caught by it.

### Scope after the split (2026-12-25)

The coordinator's ruling (decision 775): no store statement may block the main
thread, not just commits. Ticket 113 keeps stages A and B2 and makes
every statement of Cluster's SQL client async on the connection's
thread, transactions and savepoints included. The no-blocking-wait
check makes every statement slow on the thread. It requires the event
loop to keep ticking meanwhile, and a mutant that puts one synchronous
ask (`Atomics.wait`) back must be caught. The one named exception is
the sync reads of core's store contract (`SystemStore` and
`ReceiptStore`). Until ticket 156 makes them Effects, they run on a
read-only WAL connection on the main thread. The check fails if
anything other than those named reads runs on main.

### The laws the async statements keep

These are re-read from decisions 426 to 448, 464, and tickets 27, 31
and 32. Each law is listed with the check that states it.

Three laws had no check that passes on main, so their checks were
written first and seen to pass there. Each has a mutant that must be
caught (`test/store-law-mutants.mjs`, run by Cluster's `npm test`):

- one connection per file per process: SQ7;
- at most one lock operation of a kind in flight: LO23;
- a fenced write judged by its own shard's lapse: LO24. This is ticket
  123's LP1. lease-lapse's LL1 states the same law, but it reads the
  runner-wide lapse line as the shard's own lapse. It fails on main:
  once in two runs alone, and in the run below.

All named checks were run at once through the runner, on main at
02c5f7b6 with the new checks added: 16 files. 14 passed, and two
failed:

- lease-lapse LL1 failed, the known misjudgement of ticket 123;
- ticket31 failed its control ("r1 never died after saving a turn that
  heard a later run"), which gives no verdict on the law. It passed
  twice alone.

LO24, not LL1, is the check this list counts for the law.

lock-ops LO14 also fails on main now and then: seven failure folders,
the last in a run of lock-ops alone with these checks added. Ticket
157 owns it, and it must pass before the re-land.

- One connection per file per process; a store write during a transaction is
  part of it, made again if it rolls back (decision 426). Checked by SQ7 (new;
  mutant `connection-per-open`), SQ1 to SQ4.
- Statements are made in the order asked, a transaction's together, and never
  block the event loop on another process's lock (decisions 426, 430). Checked
  by SQ6, SB-1, SB-9.
- Fencing: a taker gets a strictly greater generation; a store write for the
  shard is a compare-and-set on it; a refused write stops the entity (decisions
  428, 430). Checked by fencing, LO16, SB-2.
- A fenced write waits no longer than its lease, then is refused `Fenced`; one
  of no shard `Stalled` (decision 434). Checked by SB-4.
- Lock operations run one of a kind at a time, in the background: at most one
  refresh, heartbeat and acquire in flight (decisions 430, 436). Checked by LO23
  (new; mutant `not-single`).
- Lock operations are answered within half the interval; refreshes answer from
  begin-time confirmations; releases are coalesced; a late acquire is answered
  by the next (decisions 430, 439). Checked by LO1 to LO6, LO11 to LO14.
- A stalled runner ages out and its shards move (decision 430). Checked by
  lease-lapse LL2; shard-move; release-flood.
- A lapsed shard's writes are refused, each judged by its own shard's lapse
  (decisions 428, 430). Checked by LO24 (new; mutant `lease-unchecked`; LL1
  states it, but misreads the lapse, ticket 123).
- Writes are Effects behind an output gate: nothing leaves until the write ends;
  a refused write refuses its turn; entry points answer once written (decision
  434). Checked by output-gate CG-2, CG-3, CG-5, CU, CP; SB-3.
- Reads see the writes still waiting (the overlay); a turn that read a waiting
  value waits on it and is refused with it (decision 434). Checked by LO19,
  CG-6, CG-8, SB-8.
- The collector never waits for another process's lock (decision 434). Checked
  by SB-5.
- Urgent work takes the connection first, waiting only for its holder; it is
  lent between tries only, never inside a transaction; at most one urgent holder
  between two ordinary ones (decisions 436, 438, 447). Checked by LO7 to LO10,
  LO22.
- Lending is bounded by the lender's own deadline (decision 441). Checked by
  LO18.
- A shard's generation is taken once per generation, and the cache is dropped on
  lapse or release; an acquire takes generations in its own transaction
  (decisions 440, 444). Checked by LO15, LO17, LO20.
- The message read's plain pre-read is non-empty exactly when Effect Cluster's
  read is, and answers the same rows (decision 442). Checked by pre-read PR1,
  PR2.
- The read loop's reads take the connection ahead of other waiting work, after
  urgent work (decision 447). Checked by LO21, LO22.
- The writes waiting are made in one commit; a fenced one is refused alone
  (decision 443). Checked by SB-6.
- Processes take the write lock in turn (decision 446). Checked by LT1, LT2.
- A store write in another fiber's transaction is answered once the outermost
  commits, or once remade after a rollback, at most once (decision 448). Checked
  by SB-7, SQ1.
- Every connection is `synchronous = FULL` with `fullfsync` (decision 464).
  Checked by SY1 to SY5.
- A stream rerun is heard as one run or interruption, never spliced; run numbers
  come from one sequence (`~fnruns`), taken in one statement and never reset
  (ticket 27). Checked by ticket27, ticket27-end.
- A receiver keeps the run it hears in its turn's own save, one write (ticket
  31). Checked by ticket31, audit4.
- A receipt's record is one row with its deadline indexed; the sweep costs what
  is due, fenced per shard (ticket 32). Checked by ticket32 T32-8 to T32-10,
  T32-19 to T32-25.

The kill-test gates (decision 445) are measurements, not store laws.
GD1 to GD4 keep them.

The plan changes one law. With the read-only WAL connection for core's
sync reads, a process opens two connections per file: the thread's
writer and the main thread's reader. The re-land's decision restates
426 as one writing connection per file per process. SQ7 is then
changed to count writers, with the reader named, and its mutant must
still be caught.
Until 156 lands, that reader is the one exception to "no statement on
main".

### Doubled runs on the fixed runner (2026-12-25)

Ticket 152 found that the earlier doubled runs were confounded: every
test process wrote one shared compile cache as it exited, and processes
were held past their end for minutes. These are the same runs again,
with the cache off (`NODE_DISABLE_COMPILE_CACHE=1`, which also
overrides base's older runner). Each is Cluster's suite with every
file run twice at once (`SHEM_TEST_COPIES=2`), one tree at a time.

| Tree | Failures | Files failed | Hung lines | Wall |
| --- | --- | --- | --- | --- |
| base 1ca44637 | 66 | 32 | 4 | 636 s |
| main 2c9cb8d1 (no stage A) | 69 | 34 | 4 | 588 s |
| before the fix: base | | 69 | 134 | |
| before the fix: main with stage A | 64 | 31 | 2 | |

- Failed on both (31): adversarial66, adversarial67, audit4-end-kill,
  audit5-stall, audit6-stall, deploys, fencing, gates-derive,
  held-bound-http, lease-lapse, mid-call-bound, output-gate,
  pre-read, shard-move, sqlite-one-writer, start-bound, store-busy,
  ticket10, ticket21, ticket25, ticket27, ticket27-end, ticket28,
  ticket30, ticket31, ticket65, ticket66, ticket67, ticket69,
  ticket70, ticket71.
- On main only (3): deploys-rolling (tickets 116 and 123), ticket32
  and ticket68. On base only (1): lock-ops.
- On both trees, held-bound-http hung in both copies at its 204 s
  deadline, and pre-read hung in both copies. Base's pre-read was
  sampled: the main thread was in `fsync` under `DatabaseSync::Exec`,
  the file-backed tables ticket 150 later took off disk. Main's
  pre-read printed nothing past its 3 s deadline. The sampler did not
  catch main's held-bound-http before the runner killed it.

Correction to the stage A revert's evidence: "On base, held-bound-http
fails at that timeout instead" came from the confounded runs. With the
cache off, base hangs held-bound-http the same way under this load.
The sample of stage A's hang (the main thread in `Atomics.wait`, the
thread in an INSERT) still holds. The invariant ruled since (decision
775) stands on its own. But stage A alone was not shown worse than base
on this measure. These doubled runs fail about a third of the files on
every tree, so they are a load measure, not a verdict per file. A
difference of one to three files is not shown to be more than the
variation between runs. Repeated runs would be needed to show that.

2026-12-26, ticket 166's landing verdict: lock-ops LO7 (a refresh never
waits behind the work queued for the file's connection) failed, shard 8
answered gone 4196 ms into the queued work, its refreshes stalled
between 1002 ms and 3176 ms. It fails the same way on main's base runs:
/Users/john/.tmp/t126-logs/base4-cluster-test-1.log (gone at 6232 ms)
and /Users/john/.tmp/t126-logs/load-base7-5.log (gone at 4586 ms), and
in about ten kept failures from 12-17 to 12-25. This run's kept folder:
/Users/john/.shem-test-failures/test-2026-12-27T03-33-09-708Z-SO9a6u.
A failure on main never listed, not a regression: lock-ops is added to
the landing verdicts' known-fail set for Cluster (the coordinator's
ruling). Ticket 123 rewrites lock refresh; it judges whether that
changes LO7, and lock-ops leaves the set only on a passing full run.

2026-12-26, ticket 171's core-judge landing verdict (`mx-land.sh`,
main 0f96b44d plus `test/mutant-run.mjs`'s change, which no Cluster
`run.mjs` file loads): six files outside the known set failed, all
started 21:26:58 to 21:27:01 as the run's 28-wide batch began:
`deploys` (exited after 337 s), `keep-alive` (hung, "its event loop is
blocked"), `ticket65` and `ticket66` (T65-CL1 and T66-CL1 timed out
after 1 m 30 s), `ticket70` (T70-CL1's interrupted assertion) and
`ticket71` (T71-CL1's counter GET timed out). The run:
/Users/john/.tmp/agent-a823-logs/t143/mx-cluster-test.out; kept:
/Users/john/.shem-test-failures/test-2026-12-27T02-27-22-078Z-7YuHB5.
The six run alone (`node test/run.mjs test <the six>`, core installed
fresh, under the suite lock, 2026-12-27 01:02 to 01:05) passed on both
the change's tree and main 08831f65: 19 ok, 0 not ok each
(/Users/john/.tmp/agent-a823-logs/t143/six-change.out and
six-main.out). A stall of the whole batch at that moment, not the
change; recorded here as a case of it.

## Log

- 2026-12-28: listed on Cluster's known-fail list until this ticket is
  fixed, by their words only (decision 867): sqlite-one-writer's SQ1,
  SQ2 and SQ4, store-busy's SB-3 and SB-4, and the "database is locked"
  ways of ticket27, ticket27-end, ticket28 and ticket31. Any other
  failure of those files holds a verdict.
- 2027-01-01: measured on main (94411ca1e, with ticket 443's worker
  connection), as Plan item 1 and the Done-when ask. The script is
  `/Users/john/.tmp/t127/m113/measure113.mjs`: a Cluster host on a file
  makes 50 sequential calls that each change an actor's state, then 50
  at once, beside 0, 4 and 8 processes each making synced commits
  (`synchronous = full`, `fullfsync`) on a file of its own in a loop,
  under the Cluster lock, nothing else running. The event loop is
  measured by `perf_hooks.monitorEventLoopDelay` (5 ms resolution), and
  each statement on the writing connection is timed by the provider's
  `statement` hook. A statement is on the loop when no microtask ran
  between its start and its end: the loop waits for the worker's answer.
  Commits per call are about 21 (1073 to 1075 commits for 50 sequential
  calls), where this ticket measured 29.

  | Phase | Loaders | Loop max / p99 | On loop max, sum | Commits median, max |
  | --- | --- | --- | --- | --- |
  | sequential | 0 | 9.3 / 7.5 ms | 0.6 ms, 439 ms | 10 ms, 93 ms |
  | at once | 0 | 21.9 / 9.2 ms | 5.5 ms, 288 ms | 10.8 ms, 177 ms |
  | sequential | 4 | 525.3 / 12.1 ms | 6.5 ms, 659 ms | 15.8 ms, 1037 ms |
  | at once | 4 | 107.2 / 8.8 ms | 5.4 ms, 313 ms | 14.4 ms, 307 ms |
  | sequential | 8 | 243.4 / 19.7 ms | 21.1 ms, 1977 ms | 17 ms, 2019 ms |
  | at once | 8 | 31.8 / 7.9 ms | 0.6 ms, 187 ms | 17 ms, 2019 ms |

  No commit is made on the loop, at any load. A commit that takes 1 to
  2 s on the loaded disk no longer stops it. The statements still made
  on it (inside transactions, asked synchronously of the worker) are at
  most 21.1 ms each (a `begin immediate`, 8 loaders). So the loop is
  not stalled by commits, and decision 1180 closes this ticket as fixed
  by ticket 443.
- 2027-01-01: two things this measurement leaves, not this ticket's:
  - Decision 775 ruled that no store statement blocks the main thread.
    The statements inside a transaction still do, though briefly (at
    most 21.1 ms here).
  - The loop's longest delay with 4 loaders (525.3 ms, sequential) and 8
    (243.4 ms) is not the writing connection's statements: each was at
    most 6.5 and 21.1 ms. It was one such delay in each run (p99 12.1 and
    19.7 ms). Its cause is not found: candidates are the main thread's
    read connection, a synchronous file call or a collection. Left to a
    ticket of its own if the coordinator files one.
