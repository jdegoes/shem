---
id: 304
title: "A sqliteStore save starved by other processes' commits fails \"database is locked\" past its busy timeout"
state: closed
kind: bug
area: [core, provider-sqlite, tests]
assignee: agent-aaa7914e7a311b36e
created: 2026-12-28
updated: 2026-12-29
decisions: [1031]
resolution: fixed
closed_by: "(#304)"
---

## Problem

Ticket 300's landing run (t300-land3, 2026-12-28) failed core's
`npm test` outside its change: `test/sqlite-store-shared.ts`'s "six
processes saving to one store file at once all succeed" saw processes
fail with "Error: database is locked". The guide says a statement that
meets another process's lock waits for it instead.

## Cause

Found by the statement that got the error, not by guessing: a stand-in
of case (2) wrapped each child's `node:sqlite` calls to name the
statement that failed and how long it had waited. Six processes saving
400 entries each to one file passed five rounds out of five on an idle
machine. With 24 processes, a stand-in for the loaded suite, one or two
in three rounds failed, each the same way: the save's upsert (`insert
into shem_actors ... on conflict(id) do update ...`), one statement in
autocommit, failed after waiting 5196 to 5202 ms. That is the whole busy
timeout: SQLite let it wait, then gave up.

So neither of the two known causes of a busy result that skips the busy
handler is the cause. The store opens no transaction of its own, so no
deferred `BEGIN` upgrades a read to a write. Its tables are made before
the others start, and no failure was in a setup statement. SQLite's busy
handler polls and keeps no queue, so one writer can be starved past its
timeout while the others go on committing.

## Expected

A statement waits until it is made while other processes hold the
lock, as the guide says.

## Done when

- `sqliteStore` tries a statement again each time one try waits out
  the busy timeout.
- `test/sqlite-store-shared.ts`'s case (2) is set by a latch, not a
  race: a holder takes the write lock until each of six savers has
  waited out its timeout once, shortened to 100 ms by a test hook.
- A mutant that brings the failure back is caught in the check's
  words.
- A statement inside a transaction is never retried, and the store
  opens no transaction but `begin immediate` (a static gate with its
  mutants), since a deferred transaction's upgrade that meets the lock
  never clears by retrying the statement.
- Two processes that each read and then write one entry both finish,
  with no write lost.

## Log

- 2026-12-28: filed from t300-land3's hold, the number reserved.
  Fixed: `retried` in `internal/launch.ts` makes every statement of
  `sqliteStore` (setup, prepare and each run, get and all) again on
  `SQLITE_BUSY`, by its error code. Each try still waits up to the busy
  timeout of 5 s, so a process stopped holding the lock now stops the
  others' statements until it resumes or dies, decision 799's limit.
  Before, they failed after 5 s. Case (2) of `sqlite-store-shared.ts`
  holds six savers past a 100 ms busy timeout (the test hook
  `shem/sqlite/testing`, which also reports each statement tried again)
  and lets go once each has waited it out. Its mutant,
  `busy-not-retried` in `sqlite-store-shared-mutants.mjs`, is in core's
  `npm test`.
- 2026-12-28 (the coordinator's condition before landing): retrying one
  statement is sound only in autocommit or at a transaction's first
  statement. Inside an open deferred transaction a BUSY on the upgrade
  never clears by retrying the statement, so two such transactions
  would retry for ever. `sqliteStore` opens no transaction: every
  statement is its own, so a BUSY means the lock was never taken and
  the next try starts afresh. `retried` now throws a BUSY when the
  connection is in a transaction (`isTransaction`), for its owner to
  roll back. `test/sqlite-begin-gate.mjs`, a static gate in core's
  `npm test`, fails on a transaction in the store's code that is not
  `begin immediate` (or `exclusive`): a plain or deferred `begin`, or a
  `savepoint`. It also fails on a `retried` that does not throw inside
  a transaction. Its `--mutants` plant each of these and a `begin
  immediate` lookalike. Case (3) of `sqlite-store-shared.ts`: two
  processes that each `load` and then `swap` one entry, 50 increments
  each, held past their timeout by the same latch, both finish with
  the count at 100. The guide states the liveness: a writer can wait as
  long as the others keep committing, and its statement is made once
  they pause.
- 2026-12-28: landing 2 held at recording mutant `busy-not-retried`.
  The mutant removed the retry and, with it, the call that says a
  statement waited out its timeout, since that call came after the
  retry decision. Case (2)'s control, that each saver waited out its
  timeout, failed first, so the mutant was caught by the control, not
  by "every process saved". `retried` now says the wait as soon as a
  BUSY is seen, then throws it inside a transaction or tries again.
  The mutant now turns only the transaction test into a throw every
  time, so the wait is still said. `sqlite-begin-gate.mjs`'s guard is
  that test (`if (open()) throw e`).
- 2026-12-29 (the coordinator's hold before landing 8): `retried` was
  an unbounded synchronous loop around a 5 s busy timeout, so a process
  whose save met another's lock froze its event loop for as long as the
  lock was held. Core's store contract writes as Effects but reads
  synchronously (ticket 156), so the coordinator chose WAL rather than
  making the reads Effects. No decision required the rollback journal.
  Ticket 57's log kept it because a `-wal` file left by a process that
  ended without closing the store would be taken up by a fresh file
  after `rm .shem/store.db`. That hazard is now refused, not avoided.
  The file is in WAL mode with `synchronous = full`, on two
  connections:
  - writes, with busy timeout 0, each try made at once and, on BUSY,
    tried again after an `Effect.sleep` of SQLite's own busy pauses (1
    to 100 ms), so no try blocks the loop for longer than its own work;
  - reads, which in WAL mode never wait on a writer, with a busy
    timeout of 500 ms for a connection rebuilding the WAL's index. That
    work is over a WAL of about 4 MiB: measured on one Mac at 1.4 to
    4.8 ms for recovery and 4 to 38 ms for the last checkpoint, and the
    bound covers it at 10 MiB/s plus one fsync.

  `receipts.removeDue` returns an Effect, and the receipts sweep runs it
  outside the output gate. Construction is `Layer.effect`, with the same
  retry, and both connections close with the store's scope, so a clean
  exit leaves no WAL. A file in memory (`:memory:`) keeps one connection
  and no WAL. A store whose file is gone while its `-wal` or `-shm`
  file is left is refused, naming them, and nothing is made or deleted.
  `sqlite-store-shared.ts` has four new cases:
  - (4): while another process holds the write lock for 1 s, saves and
    loads go on, and `monitorEventLoopDelay`'s longest pause is shorter
    than half the lock's hold (see the log, 2026-12-31);
  - (5): a Python holder takes the WAL index's write, checkpoint,
    recover and read-0 locks and unsettles its header, as recovery
    does. A load waits 100 ms for it and reads; held for 1.5 s, a load
    fails "database is locked" after 500 ms, while the lock is still
    held;
  - (6): the stale WAL is refused;
  - (7): a closed store leaves no WAL and its file is in WAL mode.

  New mutants: write-waits-in-sqlite (busy timeout 5000 on the writes,
  the synchronous wait restored), read-no-wait, read-wait-unbounded,
  stale-wal-taken and store-not-closed. Three tests that used a store
  past its scope (`launch.ts`, two in `receipt-retention.ts`) now keep
  its scope open. Decision 1031, provisional.
- 2026-12-29 (the coordinator's three points before t304-land9 reached
  the lock; that run was stopped while queued):
  1. Read-your-writes on two connections. Reads are on their own
     connection, each `get` or `all` its own transaction (it resets
     when done), and in WAL mode a read transaction starts from the
     last commit. So a read after a write's Effect has completed sees
     it. No store read in `local.ts` can see its own write still being
     tried:
     - Reads behind the output gate (`whenOpen`; no delivery runs while
       a write is pending, `run`): `hostOrThrow`'s `savedOf` and its
       `INIT` read (from `deliverToActor`, `ensure`, `create`,
       `resume`), `resume`'s `load` and `ids`, `cancel`'s
       `receipts.load`, and the start-up reads in the constructor,
       which come before any write but the one entry migration's.
     - Reads outside the gate, each behind in-memory state that goes
       only once its write has completed:
       - `created()` checks `pendingInit` first, set before the `INIT`
         write and deleted only after the first snapshot commits;
       - `attach` checks `clients` first, and an ended record leaves
         memory only after its save is made (`leaveMemory`, from
         `saveRecordLater`'s success);
       - `fnShard` checks `fnShards`, which is never dropped;
       - idle actors are let go only when the gate is open (`idle`
         re-arms while `gateClosed`);
       - `forget` runs on a refused turn (no write pending) or in a
         delivery (gate open);
       - the receipts sweep's `next` only arms a timer.
     - Inspection reads (`inspect`, `calls`, `actors`,
       `inspection.ts`) may show the entry from before a write still
       pending, whose callers have not yet been told of it.

     Case (8) checks it: five times, another process holds the write
     lock for 100 ms; a save waits for it, and a load right after the
     save's Effect completes returns the new value, the entry listed,
     and a remove likewise. Mutant `reads-stale-snapshot` keeps one read
     transaction open on the reads' connection, and case (8) must catch
     it.
  2. The read bound holds only while the WAL stays near 4 MiB. The
     store now sets `wal_autocheckpoint = 1000` explicitly, and the
     guide states the premise: checkpoints are not starved, since the
     store's reads are single statements and nothing of Shem's holds a
     read open. A long reader of your own, or an entry far larger than
     4 MiB, grows the WAL and the bound.
  3. `python3`, a test-only prerequisite, is listed in the guide's new
     Prerequisites section and in `code/README.md`. Case (5) fails
     naming it when it is missing, and never skips (checked with
     `PATH=/bin`).
- 2026-12-29 (t304-land12 held on its first real mutant run): mutant
  `write-waits-in-sqlite` was not caught by case (4)'s pause check.
  The cause: `monitorEventLoopDelay` measures a pause only from its first
  sample on, and the mutant's first save blocked in the same tick as
  `enable()`, before any sample. A probe shows it: a 500 ms block at
  once records 1.3 ms; the same block after the first sample records
  500.2 ms. Case (4) now starts its work, in both phases alike, once the
  histogram has a sample. The mutant, caught by the pause, is the check
  that fails without this.
- 2026-12-30: closes ticket 389 (two of six savers failed "database is
  locked" past main's 5 s busy timeout, f146l). Case (2)'s holder now
  keeps the lock until each saver has met it and `HOLD_PAST`, 6000 ms,
  has passed since the first did, so a save is shown to wait past 5 s
  and succeed. Mutant `retry-gives-up-at-5s` fails case (2) in 389's
  words. 304's commit now sits on ticket 389's (branch tk389), so it can
  close it.
- 2026-12-31 (decision 1049's landing, on main 87043f325): the rows,
  core's `npm test` and `npm run properties` and the website's `npm
  test`, failed in 304's own files, three ways, each fixed here:
  - core's exit-output gate and ticket 295's unfinished guard, both on
    main since 304 was written, refused `sqlite-store-shared.ts`. It
    now calls `guardUnfinished`, ends by `process.exit`, and its lock
    holders' `exited` is in the gate's `ALLOWED`: it waits only for a
    holder to be gone, and judges none of its output;
  - the batch's control of case (2) printed neither ok nor not ok: the
    check had gained ", held past 5 s" and the target still named it
    without, so nothing matched. The target names it in full;
  - case (4)'s control failed unmutated in both batch runs, 7.6 ms
    against a bound of 3.1 ms, the same work's uncontended pause plus
    one statement and 1 ms. That bound measured the machine's load, not
    the store. The check now means "never waits for the lock inside
    SQLite": the longest pause is shorter than half the lock's hold,
    500 ms. The bound is derived from the lock's hold, not tuned to
    measurements: a save waiting inside SQLite blocks the loop until the
    lock goes, at least half the hold after the first save meets it,
    which the case's control holds; a save retried outside SQLite blocks
    it for one statement. Mutant `write-waits-in-sqlite` fails it every
    time in the batch (1014 and 1040 ms). The coordinator approved the
    new meaning. The batch's exact sets are recorded from its run on this
    tree.
- 2026-12-31 (rebased onto ticket 147, main 07fe3d5f0; core's rows
  rerun, as both change `launch.ts` and `local.ts`): mutant
  `store-not-closed` failed exactly the closed case, not the six-process
  case its recorded set also named. The recording run's six-process
  case had failed its own control, "the lock was held 5999 ms after the
  first saver met it, at least 6000": a timer may end a millisecond
  before `Date.now()` says it is due. The case now sleeps again until the
  hold has passed, and `store-not-closed`'s set is the closed case alone.
- 2026-12-31 (on main, after 835eb4c68): Cluster's output-gate failed CU
  and all four CP checks, "statement has been finalized", and passed
  alone on 304's parent. Its two SQLite cases built the store with
  `Effect.provide` around a read of it, so they used it after its scope
  had closed its connections. They now build it in the case's scope,
  and the store refuses a call after its scope by name (decision 1053):
  case (9), mutant `late-use-unguarded`.
