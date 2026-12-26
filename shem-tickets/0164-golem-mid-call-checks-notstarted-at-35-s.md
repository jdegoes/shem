---
id: 164
title: "Golem: mid-call checks answered 503 NotStarted after about 35 s"
state: open
kind: bug
area: [provider-golem]
assignee: unassigned
created: 2026-12-26
updated: 2026-12-26
decisions: []
resolution: null
closed_by: null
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

## Done when

The cause is found and either fixed or ticketed against Golem (a
report in `~/Documents/golem-bug-reports-2026-12-16`, never sent). Then
MC-1 to MC-10 pass in the latency part without a 503 `NotStarted`, in
the latency part run on its own and in a final run. No bound is widened
to hide the delay.
