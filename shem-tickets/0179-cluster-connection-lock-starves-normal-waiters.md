---
id: 179
title: "Cluster: the SQLite file's connection lock lets a normal waiter starve while Ahead waiters keep re-asking"
state: closed
kind: bug
area: [provider-cluster]
assignee: ae3e45c1ff0b4a32a
created: 2026-12-27
updated: 2026-12-27
decisions: [819]
resolution: fixed
closed_by: agent
---

## Problem

Found in ticket 176 (inside 123), outside its scope. The file's one
connection (`connectionLock` in `shem-cluster/src/shem-cluster.ts`)
gives the connection, as it comes free, to urgent work first, then to
the head of the normal queue, where `Ahead` waiters are put in front of
the rest. Effect Cluster's storage read loop is `Ahead` (`preReading`):
while another process holds the file's write lock, each of its holds
waits SQLite's busy timeout (5 s), and it asks again within about a
second of letting go, so it is always at the head when the connection
comes free. A plain normal waiter behind it is never given the
connection for as long as that goes on.

Seen in CB1 runs before 176's one close deadline (2026-12-27, logs in
`/Users/john/.tmp/t127/cb1par-c1.log`): Sharding's unregister, `delete
from cluster_runners`, asked at 0.96 s, never ran in 120 s. The close
deadline now refuses such a wait during a close; a live runner's normal
work (a store-adjacent statement, a fencing take) can still starve the
same way while the file stays busy.

## Expected (proposed law)

A waiter for the connection is given it within a bound of the work
ahead of it when it asked: `Ahead` work that asks again after it goes
behind it (or the queue ages waiters), so no waiter waits for work that
arrived after it, whatever the file does.

## Plan

1. A check: a normal waiter queued while an `Ahead` reader re-asks in a
   loop on a busy file is given the connection within the derived
   bound (the holds ahead of it when it asked).
2. Fix the queue's order (aging, or `Ahead` only over waiters that came
   after it), keeping urgent work's precedence and the lending rules
   (`test/lock-ops.ts` LO7, LO10, LO18).
3. A mutant: the current order, caught in the check's words.

## Done when

- The check passes, its mutant is caught, and `lock-ops.ts` stays green.

## Log

- 2026-12-27: filed by the coordinator's ruling during 176; assigned to
  ae3e45c1ff0b4a32a after ticket 123.
- 2026-12-27: brought into ticket 123 by the coordinator's ruling: f123g's
  full Cluster suite showed ordinary closes, no frozen file, refused at
  their 15 s deadline "waiting for the connection" (4039 lines; end-parity
  179, deploys 409), where main's (m180, 581da2db) logged none and
  completed their writes, slowly. The law, as ruled: a normal waiter is
  overtaken by at most one `Ahead` read of each runner, then by none.
  Each waiter keeps the set of runners whose reads overtook it (`Ahead`
  now names the read loop's runner, its message storage); a read goes
  ahead only of waiters its runner has not overtaken. Urgent work's rule
  is unchanged. So a normal waiter is given the connection within the
  waiters ahead of it when it asked, one read of each runner, and urgent
  work's interleaving, counted in grants. Check LO25 (`test/lock-ops.ts`):
  urgent work and a runner's read loop take turns holding the connection
  150 ms each (past a group commit's span), no other process on the file,
  and a write asks during a read; the test hook's grants, ordered by a
  sequence number the lock gives each ask and tied to the write by its
  fiber, show it overtaken by at most one read asked after it. Mutants
  in `store-law-mutants.mjs`: `ahead-overtakes-unbounded` (the order
  before) and `ahead-overtakes-by-count` (two overtakes of any runners,
  so one runner twice), both caught by LO25 in "reads of one runner's
  read loop". Closed with 123 (decision 819).
- 2026-12-27: sets123b's run of 123's files failed LO21: a read takes the
  connection twice, its plain read and then its claim, and with the
  overtakes kept by runner alone the plain read's pass spent the
  runner's one, so the claim went behind every queued write ("the claim
  committed with 6 of the 6 queued writes landed"). Each waiter now
  keeps, for each runner, the read that overtook it (`Ahead` names the
  runner and the read, one a call), and both asks of that read pass it.
  LO21 and LO25 pass alone; the mutants' edits follow the new code.
