---
id: 176
title: "Cluster: a runner's close hangs with no bound while another process holds the SQLite file's write lock, stopped"
state: closed
kind: bug
area: [provider-cluster]
assignee: ae3e45c1ff0b4a32a
created: 2026-12-27
updated: 2026-12-27
decisions: [391, 799, 819]
resolution: fixed
closed_by: agent
---

## Problem

High priority: a hang. A Cluster runner's shutdown (its layer's scope
closing) never ends while another process holds the SQLite file's
write lock and makes no progress (stopped by SIGSTOP, a debugger or a
VM's freeze). Found through `frozen-writer` at ticket 123's landing
verdict (f123b, 2026-12-27): under the mutant `lapse-by-time` the check
failed, then closed its runner with the holder still stopped, and the
close waited until the mutant harness killed it at 300 s. The test now
kills the holder before its close, which hides the product's hang.

What the code shows (`shem-cluster/src/shem-cluster.ts`, as of ticket
123), read, not yet reproduced on its own:

- The provider's finalizer (about line 3054) removes each lease key it
  holds (`store.remove(leaseKey(o))`, issued on the base gate), then
  waits for them all (`base.settled`). The protocol guard's finalizer
  (about line 712) swaps the runner's mark out of `PROTOCOL_KEY`.
- These are `Store` writes of no shard. `storeWrite` refuses one only
  once it has waited `unshardedWait()` (about line 3998), and since
  ticket 123 that is `Infinity` whenever every runner of the process
  keeps its shards for life. A frozen file then holds them for ever,
  and the close with them.
- Fenced writes do not lapse either: with untimed leases `stillHeld`
  ignores time, so a write waiting behind the frozen file is never
  refused.
- The SQL client's statements (Effect Cluster's lock release and
  unregister) are bounded: each gives up after `BUSY_TIMEOUT` (5 s).

## Expected (proposed law)

A runner's close ends within a derived bound whatever the file does: it
gives up the writes it cannot make by then, and reports what it could
not release (its lease keys, its protocol mark, its shard locks). On
one node that is safe: fencing generations already make a later
runner's takeover safe, and what the close leaves is collected as a
dead runner's is.

## Plan

1. Reproduce: a runner closed while a stopped process holds the file's
   write lock, as `frozen-writer` holds it, with nothing killed first;
   the close must end within the bound and say what it left.
2. Bound the close's writes (the provider's and the protocol guard's
   finalizers, and anything else issued on the close path): a deadline
   from the close, after which waiting writes are refused and reported.
3. A mutant: the close's writes unbounded again, caught by the check's
   words.

## Done when

- The check passes, and its mutant is caught in its words.
- `frozen-writer` needs no kill of the holder for its close to end (the
  kill may stay, for its own cleanup).

## Log

- 2026-12-27: fixed inside ticket 123's commit (decision 819), since
  123 made the hang: before it a write of no shard was refused after a
  lease. Each phase of a close runs its writes under a deadline a lease
  away (`ClosingBy`, `closeWaitOf`), refused past it (`CloseGaveUp`),
  and says what it left; the provider's close waits for its other
  waiting writes no longer than that. Check CB1 (`test/close-frozen.ts`):
  a stopped holder, nothing killed, the close ends (11.7 s at a 2 s
  phase bound) and says it left its protocol mark; mutant
  `close-unbounded` caught. `frozen-writer` no longer kills the holder
  before its close.
- 2026-12-27: per-phase deadlines did not bound the close. aaa7914's F2
  run (lapse-by-time) hit FW1's report bound with no close-gave-up line,
  dev176 timed a 75.5 s close against 45 s, and 2 of 4 CB1 runs hung
  before the provider's close began. A finalizer trace (in a separate
  worktree, a patched copy of Effect) named it: the first entity type's
  close runs Sharding's `shutdown()`, whose unregister (`delete from
  cluster_runners`) waits for the file's one connection, and Effect
  Cluster's storage read loop, `Ahead`, re-asks within a second of each
  5 s busy hold, so the delete never got it; queue waits had no
  deadline. The coordinator's ruling: one deadline for the whole close,
  in the SQL client Shem hands Effect Cluster, held in a cell the
  client captures when built (a fiber-context value never reaches loops
  forked at build). Done: `CloseCell` per runner, set by the first
  finalizer to run (`host`, `runner`, the provider); statements refused
  past it when asked, while queued (the cell's expiry) and at each try;
  store writes at their next try; `ClosingBy` and per-phase deadlines
  gone. A refusal at ask still runs the waiter's `then`, or a lender
  waiting for its connection back hung uninterruptibly (found on the
  way). CB1's bound is now the deadline plus one statement in flight
  (2 + 5 s), FW1 measures its close against 15 + 5 s. New mutants
  `forked-before-close` and `refusal-skips-then` (the skipped `then`).
  CB1 closes in about 2.0 to 3.1 s; a timer races its close and fails a
  hung one at 7 s in its own words ("the close did not end within"),
  which each mutant must be caught in; `REPORT_WITHIN` is only the
  backstop for a check that never reports. Fairness of the connection
  outside a close is ticket 179.
- 2026-12-27: f123g's full Cluster suite held: CB1's close took 12.6 s
  against 7 s. The deadline was set at the close's start and reached
  at the provider's step, and the protocol step ended within it; then
  9.3 s went to 300 lines "releasing 1 shard(s) ... failed": Effect
  Cluster releases each shard in turn, and each release, refused at
  once, still forked its statement, built and printed its error, about
  31 ms each under the suite's load (about 2 s for CB1 run alone).
  Ruling (coordinator): past the deadline a release is bookkeeping
  only, with no IO, said once per close; that is a written term of the
  bound ("bookkeeping per shard, no IO"). Done in `leased`; new mutant
  `release-per-shard-past-deadline` (a refusal per shard, each a fixed
  30 ms standing in for load), caught by CB1 in "the close did not end
  within". Its first form slept 30 ms in each release and was not
  caught (sets123b's run): Effect Cluster releases the shards together,
  so the sleeps overlapped; what held f123g's close was CPU time, which
  adds up. It now spends 30 ms of the event loop's time (a busy wait) as
  each refused statement is made, and is caught.
