---
id: 478
title: "Cluster: a runner whose writing connection is gone keeps its shards while its process lives"
state: closed
kind: bug
area: [provider-cluster]
assignee: agent-ae3e45c1ff0b4a32a
created: 2026-12-31
updated: 2027-01-01
decisions: [1078]
resolution: fixed
closed_by: agent-ae3e45c1ff0b4a32a
---

## Problem

Ticket 474 makes a file's writing connection gone when its worker does
not answer a call in time: every later call on it fails at once, naming
it. The store then fails, and so does every lock operation of a runner
on that file. Nothing hangs, and no call is given a stale answer.

But the runner's shards do not move. On one node a runner's life is its
process's (ticket 123): another runner judges it by its process id and
start time, not by its lock rows' age. A runner whose connection is
gone cannot write again, so it cannot release its shards or remove its
identity row, and its process lives on. Every other runner judges it
alive and never takes its shards. Its entities stay unreachable until
the process ends.

Ticket 474's plan asked that "another takes its shards within the
lease". That assumed a time lease, which decision 123's judge by process
replaced. So it is split out here: it needs a choice, not just a fix.

## Options

1. Stop the runner, then release its shards and its identity row
   through a fresh writing connection (a new worker), made off the loop.
   If that write commits, the shards move at once. If the file stays
   too busy for it, the shards stay held, as for any live runner on a
   busy file (ticket 123).
2. Reopen the writing connection and keep the runner: a worker that
   failed to answer is one fault, not the process's.
3. Judge a runner dead when its process lives but its lock rows are
   past the lease. This undoes ticket 123: a slow file is judged a dead
   runner again.

Provisional default: option 1. It keeps ticket 123's rule, and ends
the runner whose store failed, as ticket 474 asked.

## Done when

A runner whose connection is gone stops. Another runner holds its
shards once the release commits. A fail-first
two-process test checks this, a mutant is caught, and the guide says
what follows a gone connection.

## Log

- 2026-12-31: filed from ticket 474, whose runner clause conflicts with
  ticket 123's life by process.
- 2027-01-01: fixed on option 1, decision 1078 (provisional). The runner
  stops, and its locks, registration and identity are deleted through a
  fresh connection. `test/gone-runner.ts` GR-1: another runner took the
  shard 578 ms after the connection was gone, the process alive. The
  mutant `gone-unheard` (the behaviour before) is caught, as are
  `locks-kept` and `registration-kept`.
- 2027-01-01: GR-1 is judged by progress, not by a wall bound. Under
  the suite's load its 30 s bound on the take failed (the file busy),
  though it passed alone. Now the runner must say it stops, then that
  its release is made; the file must then hold none of its rows; and
  the other runner must then take the shard. Each wait has a guard
  only. Measured alone: the release 309 ms after the connection was
  gone, the take 574 ms after. The mutants expect "did not stop" and
  "still in the file", each caught by GR-1 exactly.
- 2027-01-01: rebased onto ticket 488's first part, which discards a
  connection whose `ROLLBACK` failed and opens a fresh one. Discarding
  stops the old worker, and its end would have been heard by `onGone`,
  stopping the runner and releasing its shards for a connection that was
  renewed. The renewable connection now hears only the connection in
  use, never one it discarded. `test/rollback-failed.ts` checks that a
  discarded connection is not heard as gone (RF-1 to RF-3), and its
  mutant `discard-heard-as-gone` is caught by RF-1 to RF-3.
- 2027-01-01: rebased onto main's head (with ticket 457's CB1), GR-1
  failed through the runner: "c did not stop once its connection was
  gone". The fault was the test's. The child (`test/fencing-runner.ts`)
  made its connection gone by the `stall` hook and took any error as
  gone. Since ticket 443 a commit of its own may be in flight then, and
  the call is refused at once ("database is locked"), the connection
  left as it was. The child now counts only a call whose wait ended
  ("its connection is gone") and asks again at the next look otherwise.
  Fail-first: with a commit put in flight just before its first try
  (`holdCommit(1)` in the built child), the old child gives that same
  failure, and the fixed one passes.
