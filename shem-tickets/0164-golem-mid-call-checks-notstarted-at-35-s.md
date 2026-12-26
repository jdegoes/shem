---
id: 164
title: "Golem: mid-call checks answered 503 NotStarted after about 35 s"
state: closed
kind: bug
area: [provider-golem, tests, docs, website]
assignee: agent
created: 2026-12-26
updated: 2026-12-26
decisions: [808]
resolution: fixed
closed_by: agent
---

## Problem

In the latency part, a mid-call check's router call of a function is
sometimes answered 503 `Unavailable` (`NotStarted`, "Golem did not
start an agent the call needs in time; it did not run") about 35 s
after it was sent, so the check never sees the behaviour it was written
for. Seen on main and on branches, a different check each time:

- lm2, latency alone on origin/main 1d5cee28 (2026-12-25): MC-1
  (`fnfreeze`) and MC-3 (`fnsleep`), after 35,096 ms.
- fl7 (2026-12-25) and fl9 (f110c78e, 2026-12-26): MC-5 (`fnvia`),
  after 35,136 ms and 35,133 ms.
- fl8 (b6fef729): MC-5's `fnvia` was never answered at all, and the
  script crashed on an uncaught TimeoutError at 168 s. `mid-call.mjs`
  now judges an unanswered request as status 0 (`answerOf`), so this
  shows as a failure instead of a crash.
- A1's final run (ticket 118 stage 5 A1, its verdict on main 485d9bc3,
  2026-12-26): MC-7's router call of `sleeper.nap`, whose actor waits
  80 s for its own call of `fnsleep`, was never answered ("answered 0
  after 168002 ms: no answer: TimeoutError"); MC-1 to MC-6 and MC-8 to
  MC-10 passed. This is the second instance of the shape fl8 showed
  without A1: a caller never answered when its callee sleeps past the
  mid-call bound (fl8 a function's caller, MC-5; here an actor's,
  MC-7). A1 changes nothing on that path: the call carries no
  idempotency key, so neither A1's `keyed` marking nor the `outside`
  handling it removed ever applies, and the actor's call of `fnsleep` is
  a function call no Golem code intercepted (the coordinator's ruling,
  A1 landed with it).

It is intermittent: cf4 (cc16733c, 2026-12-26) passed every MC check.
Decision 802's landing (f110c78e) was allowed with this failure (the
coordinator's ruling after lm2), as it fails on main too. This ticket
owns it.

## Where 35 s comes from (from the source, `src/shem-golem.ts`)

It is not `FIRST_START` (60 s). A router is an ephemeral caller: its
first-start bound is its request's deadline (decision 706), not a
durable caller's `FIRST_START`.

- The router's request deadline is its start plus `REQUEST_BUDGET`,
  40 s (`const REST_TIMEOUT = 10_000, REQUEST_BUDGET = 40_000`; the
  deadline is set as `Date.now() + REQUEST_BUDGET`).
- A function call on a new worker runs through `runFenced(name, worker,
  inbox, wire, deadline - FENCE_RESERVE, deadline, ...)`, where
  `FENCE_RESERVE` is 5 s.
- `runFenced` waits for the worker to begin the run (`fence` with
  `as: "look"`) until `by` = deadline − 5 s = 35 s. If it has not begun
  by then, it stops waiting on the send and refuses the run in the
  inbox (`fence` with `as: "refuse"`) by the deadline. A refusal that
  gets an answer gives `ran: false`, which the router answers as 503
  `NotStarted`.

So Shem gives up on purpose at 35 s, by design. The open question is
why the worker had not begun the run within 35 s.

## Open questions

1. Did Golem start the worker's invocation late, or never? Read the
   worker's oplog for the call's handle: when the run's invocation was
   queued, when it started, and whether it found the refusal. The
   router's marks (`run: not begun, refused` or `... its fence
   unanswered`) name the outcome on its side.
2. Was the worker the claim gave the call busy? Hypothesis, unverified:
   the pool claim gave the call a worker still busy with another
   check's call. MC-1's `fnfreeze` holds its worker for 108 s, and the
   mid-call checks run side by side, so a run queued behind a frozen
   invocation would not begin within 35 s. If so, the defect is in the
   claim (a slot given while its worker is busy) or in the checks'
   sharing of a pool, not in Golem.
3. If the worker was idle, measure Golem's time from the run's trigger
   to its start under the latency part's load (load average about 3 to
   4 on 32 cores in fl9), against the 35 s Shem allows.

## Evidence (kept outside the repository)

`/Users/john/.tmp/t127/notstarted-evidence/`, 246 MB:

- `fl9.log`, with fl9's latency server run in `fl9-latency/`
  (`server.log.gz`, `progress.log`, `load.log`, `rss.log`).
- `lm2.log`: MC-1 and MC-3 on main.
- `fl7.out`.
- `fl8-lat-server.log`: the server log of the run where `fnvia` was
  never answered.

`/Users/john/.tmp/t118-evidence/a1-mc7/`, 13 MB: A1's latency server
run where MC-7 was never answered (`server.log.gz`, which holds no
agent output, `progress.log`, `load.log`, `rss.log`) and the run's
`golem.log` (MC-7 at its line 16203).

## Cause (r164b, 2026-12-26, on main 241b94df)

Reproduced in the latency part (r164b; four solo mid-call runs all
passed). The full oplog dump is in
`/Users/john/.tmp/t127/evidence-164/r164b-latency-oplogs-full`.

- await-watch's user case runs `fnawaithang` on
  `ShemFunction("w-3-5-0")`. The function awaits a Golem promise of its
  own, which Shem cannot see. Its caller leaves, and the run is
  interrupted. Its code ends: the span closes at 12:30:32.715 (entry
  2814), and its last word frees its slot (`wDone`). But Golem does not
  finish an invocation while an await it started is pending (G52,
  already in the bug package). The worker is `Suspend`ed at 12:30:35.738
  (entry 2815) and never finishes.
- The claim agent `wpool-3-5` gives the freed slot, with the same
  worker, to MC-7's `fnsleep` run (the actor `sleeper.nap`'s call). The
  run is queued behind the open invocation at 12:30:51.946
  (`PendingAgentInvocation`, entry 2816) and never starts.
- A run sent from an actor is cut only at `WORKER_BEGIN`. At
  12:33:52.626 the claim agent ends it `Unavailable` `NotStarted`, 180 s
  after its claim. mid-call waited a fixed `FREEZE + 60_000`, 168 s, so
  it heard no answer.

So Shem freed a slot on its run's code's end, not on its invocation's.
A function that breaks the guide's rule on its own promises poisoned
the next call given its worker.

## The 503 `NotStarted` instances, checked against this cause

A router's call not begun is fenced at 35 s (`REQUEST_BUDGET` less
`FENCE_RESERVE`), so a router's call given that worker answers 503
`NotStarted` at 35 s. A call from a worker or an actor is cut at
`WORKER_BEGIN` instead, and mid-call heard no answer. The claim agent
of a router's call is its handle's SHA-256 (first 8 hex digits) mod 8,
and the router names the handle `http-<x-shem-test-handle>`.

- lm2 (MC-1 and MC-3, 35,096 ms): await-watch left `w-3-6-0`, slot 0 of
  `wpool-3-6`. MC-1's handle and MC-3's (chosen to share MC-1's
  bucket) both hash to `wpool-3-6`, whose first free slot is slot 0.
  **Fits.**
- fl9 (MC-5, 35,133 ms): await-watch left `w-3-2-0`, and its run ended
  at 05:34:15. MC-5's `fnvia` handle, `http-mc-1798262984-via-1`,
  hashes to `wpool-3-2`. Golem's log has one fire-and-forget invoke of
  `w-3-2-0` after the user's run, at 05:34:21.31: mid-call's batch, sent
  at 05:34:21. **Fits.**
- fl8 (MC-5 never answered): await-watch left `w-3-1-0` (its
  `fnawaithang` run at 02:04:46). Golem's log has one invoke of it after
  that run, at 02:05:11.87, 0.6 s after mid-call's `fnvia` requests, and
  it never ran. A call from a worker is cut only at `WORKER_BEGIN`,
  after the 168 s timeout. **Fits.**
- A1's final run (MC-7 never answered,
  `/Users/john/.tmp/t118-evidence/a1-mc7/`): await-watch left
  `w-3-7-0`, and its run ended at 11:52:14. One invoke of it came at
  11:52:21, mid-call's batch, and it never ran. **Fits.**
- fl7 (MC-5, 35,136 ms): only its summary was kept, so it cannot be
  checked. It has the same check, delay and order as fl9's.

Every instance that can be checked fits this one cause. No instance
contradicts it.

## Fix (decision 808)

- **A slot is freed for a new claim only when its worker's invocation
  has ended.** A slot freed by `wDone`, or whose call the claim agent's
  watch ended by name, is marked `closing`. A claim reads its worker's
  metadata and takes the slot only if Golem says the worker is idle or
  gone. Otherwise it passes the slot by.
- **The fallback for an invocation that provably cannot end.** Past
  `WORKER_CLOSE` (60 s), the worker is left, named in ShemLog
  `worker-left`, and the slot moves to a fresh name, as a retirement
  does. A left worker is never deleted (decision 503). The bound is one
  agent per run that leaves its invocation open, which only a function
  breaking the guide's rule does.
- **Shem's cancel already ends the run.** The run's code observes the
  interrupt, completes its own promises (`awaitOwn`, `releaseOwn`) and
  returns. What it cannot complete is the function's own promise. That
  is G52, already reported to the Golem team, and no new report is
  needed.
- **The check.** `await-watch-reuse` (`scripts/await-watch.mjs`, the
  latency part) causes the condition on purpose:
  1. Before the cases, 64 `fnsleep` calls, one per worker in the pool,
     make every worker.
  2. After the user case leaves its worker suspended, 64 more calls go
     out at once, so every slot is claimed.
  3. Each must answer 200 within `REQUEST_BUDGET` + 1 s, and the left
     worker's oplog must have no invocation after the user's run.
  - Mutant `closing-ignored` (the claim ignores `closing`): a call is
    given to the left worker, queues behind it, and is fenced 503.
- **mid-call's timeouts** are derived from the source (`src-bounds.mjs`)
  for each path:
  - a router's call begins within `REQUEST_BUDGET`;
  - a run sent from a worker or an actor waits up to `FIRST_START` for
    a worker, then up to `WORKER_BEGIN` to begin, plus `WATCH_PACE`;
  - an actor's agent is found within `FIRST_START`;
  - then the run takes its own time, plus `SLACK`.

  The check now sees Shem's own answer, never a timeout of its own
  first. It says progress while it waits (`sayWhileQuiet`).

## Done when

The cause is found and either fixed or ticketed against Golem (a
report in `~/Documents/golem-bug-reports-2026-12-16`, never sent). Then
MC-1 to MC-10 pass in the latency part without a 503 `NotStarted`, in
the latency part run on its own and in a final run. No bound is widened
to hide the delay.
