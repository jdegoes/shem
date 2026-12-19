---
id: 113
title: "Cluster: about 29 synchronous fsync'd commits per call, and bursts of slow ones stall the event loop"
state: open
kind: bug
area: [provider-cluster]
assignee: unassigned
created: 2026-12-19
updated: 2026-12-19
decisions: []
resolution: null
closed_by: null
---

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
