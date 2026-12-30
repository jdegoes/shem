---
id: 291
title: "Cluster: after a live runner's turn is fenced in a takeover on one file, runs are left unstopped and a call never ends (ticket31)"
state: open
kind: bug
area: [provider-cluster]
assignee: ae3e45c1ff0b4a32a
created: 2026-12-28
updated: 2026-12-29
decisions: [799, 837, 867]
resolution: null
closed_by: null
---

## Problem

At ticket 118 F2's verdict run 14 (2026-12-28, the Cluster `npm test`
at width 28), `test/ticket31.ts` hung. Its runners (r0 in the test's
process, children r1 and r2) share one SQLite file. The record (kept in
`~/.shem-test-failures/test-2026-12-28T11-32-25-482Z-1HFOoU/ticket31.log`
and `/Users/john/.tmp/t126-logs/f2-land14/cluster-test.log`) shows:

- about 80 s into the test, r0 took the shards of `a3` and `a12` from
  r2, which was alive and mid-turn. r2's save was refused: "fenced:
  Shem/t27fwd/arg:{"k":"a12"} wrote ... after another runner took it
  over (the write is refused, and the entity stopped here)", and the
  same for `a3`;
- after that, five runs in r0 (r0:2b01eedc, r0:013f3cc7, r0:a9a1855c,
  r0:ddd2fd02, r0:f207a0c5) were left holding and never stopped. The
  store kept five `~fnrun/` keys (`a12`, `a16`, `a23`, `a3`, `a4`, each
  at 2) 53 s after every call ended;
- `Fwd a9.relay` never ended: "DEADLINE: Fwd a9.relay has not ended
  238 s after it began (heard r0:b0cb0d9c:1 ... :4)", answered only by
  its gate (302512 ms). r0 (`localhost:37700`, healthy) still held, as
  UNPROCESSED, the caller's `ShemCall/c-fc8e61fb-.../Open` and the
  `ShemFn/t27fwd/...|.../Run` messages of `a23`, `a12`, `a3`, `a16` and
  `a4`.

Context only, not shown to be the cause: the test's storage stalled at
its start. At 06:32:03.710, 1.4 s after r0 began listening and before
any call, r0 logged "Shard lock storage is unhealthy TimeoutError:
Operation timed out after '1s'", recovered at 06:32:04.857. The storage
probe measured a worst commit of 9150 ms, and the children logged
"database is locked" at 06:32:25. John's own PostgreSQL tests (fsync on)
loaded the disk from 06:27:45 to 06:37:59. On main the same morning,
ticket31 passed in 98 s. Unverified: whether ticket 118 F2's function
table (the code under test here, not on main yet) takes part. The title
names what the record shows; it is renamed to the cause once a trace
proves it.

## Expected

On one file, a takeover of a live runner's shards, its turn fenced,
leaves no run unstopped and every call ends: the node that takes the
shards over processes every message it then holds (decision 799:
single-node SQLite must be solid).

## Plan

- Trace the takeover: why r0 took the shards of a live r2, and why,
  after r2's turn was fenced, the runs it held next were not stopped
  and its `Open` and `Run` messages stayed unprocessed.
- Fix it, and judge it by state (each call's end, each run stopped,
  each message processed), not by a window.

## Done when

- A check fences a live runner's turn in a takeover on one file with
  calls in flight, and every run is stopped, every call ends and every
  message is processed after it, with a mutant that fails it in its own
  words.

## Log

- 2026-12-28, the fenced takeover is clean (branch tstall-6,
  `test/stall-fenced.ts`, run stall6, both attempts ok). A live
  runner's actor turn was held mid-write (the `latchWrite` test hook)
  on a shard that Effect Cluster's own hash-ring assignment gives a
  joining runner. The joiner took the shard: its reset named it, and it
  read and answered every message there. Then the held write was
  released and refused (`Fenced`), and the entity stopped. Every call
  heard one run, every run ended or stopped, and nothing was kept. So
  neither a lost message nor a lost reset happens on this path, and
  ticket31's hang was not reproduced by it. `stall-fenced` stays as the
  regression check that a fenced takeover is clean (coordinator).
- Holding every one of a runner's actor writes at once stalled every
  send of the process (stall4): ticket 305, a bug against decision 434.
- Next: ticket 31's own crash, a runner killed right after it saves a
  turn that stops a later run, made at a known save
  (`test/stall-lost.ts`: the latch holds that save, then releases it).
  If that is clean too, ticket31 itself runs in a bounded loop under
  the lock with the stall trace, stopping at the first hang (at most
  50), so a recurrence leaves a trace. The hang stays the target.
- 2026-12-28: listed on Cluster's known-fail list until this ticket is
  fixed, by their words only (decision 867): ticket31's "neither ended
  nor stopped", its kept store keys and its hang. Any other failure of
  those files holds a verdict.
- 2026-12-29: the bounded loop of ticket31 itself (t31loop2 and
  t31loop3, tstall-7 3634f62b0, with the stall trace and fsync load in
  turn 3) ran 38 runs. 34 passed, none failed or hung, and 4 gave no
  verdict (runs 8, 20, 26 and 27, each liveness's "probe too sparse").
  It was stopped at run 38, by its own PID, at the coordinator's word
  (30 or more runs with no new way), to free the lock for landings.
  The hang was not reproduced, so the ticket stays open. The
  no-verdicts are logs `/Users/john/.tmp/t127/t31loop2-nv-8` and
  `t31loop3-nv-20`, `-26` and `-27`.
- 2026-12-29, the next step (the coordinator asked: close, or name the
  one experiment left). Not closed: nothing found a cause of the hang, so
  no fix covers one. `stall-fenced` and `stall-lost` are clean, but
  they are still on tstall-7, not on main. One factor of the record is
  untried: its storage stall at the start ("Shard lock storage is
  unhealthy" 1.4 s after r0 listened, a 9150 ms commit, "database is
  locked"). The fsync load only reached 302 ms, under the 1 s shard-lock
  timeout. The one experiment left: ticket31 on current main (ticket
  118's function table now in it), with its SQLite file's writes held
  by the test hook past the 1 s shard-lock timeout right after r0
  listens, so r0 marks its shard-lock storage unhealthy and then
  recovers with calls in flight. Judged by state: every call ends, every
  run is stopped, nothing is left unprocessed. If it hangs, the trace
  names the cause. If 10 runs are clean, 291 closes on that and the 38
  runs, and lands `stall-fenced` and `stall-lost` as its regression
  checks.
